import { mkdirSync } from "node:fs"
import { dirname } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import { DEVICE_OPERATION_MS, type DeviceTicket } from "@mako/protocol/device-control"
import { callDigest } from "@mako/protocol/device-trust"
import type { SecretSealer } from "../base/secrets.js"
import type { JsonValue } from "../contracts/json.js"

const OpenedSchema = z.lazy(() => z.json())
const HeldSchema = z.lazy(() => z.object({ digest: z.string(), answered: z.number(), sealed: z.string().nullable(), until: z.number() }))
const UNKNOWN = "The device may have acted. Its outcome is unknown. Check the result without repeating the operation."
const UNAVAILABLE = "The device already answered this call. Its result is no longer available. Do not run it again."

/**
 * The primary key is the decision to act. Commit it before calling anything that can change the world, even
 * across competing hosts. An interrupted writer leaves an uncertain claim. Only a fresh ID can start new work.
 * Keep user keys spent even after discarding the sealed answer. Random tickets expire before their claims do.
 */
export class DeviceOperations {
  readonly #path: string
  readonly #sealer?: SecretSealer
  readonly #running = new Map<string, Promise<JsonValue>>()
  #opened?: DatabaseSync

  constructor(path: string, sealer?: SecretSealer) {
    this.#path = path
    this.#sealer = sealer
  }

  #db(): DatabaseSync {
    if (this.#opened) return this.#opened
    mkdirSync(dirname(this.#path), { recursive: true, mode: 0o700 })
    const db = new DatabaseSync(this.#path)
    db.exec(`PRAGMA busy_timeout=2000;
      PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS operations (
        scope TEXT PRIMARY KEY, digest TEXT NOT NULL, keyed INTEGER NOT NULL,
        until INTEGER NOT NULL, answered INTEGER NOT NULL DEFAULT 0, sealed TEXT
      );
      CREATE TABLE IF NOT EXISTS mcp_shares (id TEXT PRIMARY KEY, owner TEXT NOT NULL, scope TEXT UNIQUE NOT NULL, sealed TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS receipts (id TEXT PRIMARY KEY, scope TEXT NOT NULL, until INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS receipt_expiry ON receipts(until);
      CREATE INDEX IF NOT EXISTS expiry ON operations(until) WHERE keyed=0 OR sealed IS NOT NULL;`)
    this.#opened = db
    return db
  }

  close(): void {
    this.#opened?.close()
    this.#opened = undefined
  }

  /** Sharing and withdrawal use the same local encryption and cross-host visibility as answers. */
  async shares(owner: string, scope?: string) {
    const rows = this.#db().prepare("SELECT id,scope,sealed FROM mcp_shares WHERE owner=? AND (? IS NULL OR scope=?)").all(owner, scope ?? null, scope ?? null)
    return Promise.all(rows.map(async (row) => {
      const id = String(row.id)
      const value = await this.#sealer?.open(String(row.sealed), `device-share/v1/${owner}/${row.scope}/${id}`)
      if (!value) throw new Error("Could not open the device’s MCP shares.")
      return { id, scope: String(row.scope), value }
    }))
  }

  async share(owner: string, scope: string, id: string, value: string): Promise<void> {
    if (this.#sealer?.format !== "aes-256-gcm") throw new Error("This device needs secure storage to share tools.")
    const sealed = await this.#sealer.seal(value, `device-share/v1/${owner}/${scope}/${id}`)
    const added = this.#db().prepare("INSERT OR IGNORE INTO mcp_shares SELECT ?,?,?,? WHERE (SELECT count(*) FROM mcp_shares WHERE owner=?)<64")
      .run(id, owner, scope, sealed, owner)
    if (!added.changes) throw new Error("Refresh the list and remove an existing share first.")
  }

  hasShare(id: string): boolean {
    return !!this.#db().prepare("SELECT 1 FROM mcp_shares WHERE id=?").get(id)
  }

  withdraw(owner: string, id: string): void {
    this.#db().prepare("DELETE FROM mcp_shares WHERE owner=? AND id=?").run(owner, id)
  }

  async receipt(identity: string, action: string, id: string): Promise<"answered" | "unknown"> {
    const scope = await callDigest([identity, action, id])
    const row = this.#db().prepare("SELECT answered FROM receipts JOIN operations USING(scope) WHERE id=? AND receipts.until>?").get(scope, Date.now())
    return row?.answered === 1 ? "answered" : "unknown"
  }

  async run(identity: string, action: string, ticket: DeviceTicket, digest: string, execute: () => Promise<JsonValue>): Promise<JsonValue> {
    const id = await callDigest([identity, action, ticket.id])
    const scope = await callDigest([identity, action, ticket.key ? "key" : "once", ticket.key ?? ticket.id])
    const db = this.#db()
    const now = Date.now()
    db.prepare("DELETE FROM receipts WHERE until<=?").run(now)
    db.prepare("DELETE FROM operations WHERE keyed=0 AND until<=?").run(now)
    db.prepare("UPDATE operations SET sealed=NULL WHERE sealed IS NOT NULL AND until<=?").run(now)
    if (ticket.expires <= now || ticket.expires > now + DEVICE_OPERATION_MS) throw new Error("The device call expired before it started.")
    const claimed = db.prepare("INSERT OR IGNORE INTO operations(scope,digest,keyed,until) VALUES(?,?,?,?)")
      .run(scope, digest, Number(!!ticket.key), now + DEVICE_OPERATION_MS)
    const context = `device-operation/v1/${scope}/${digest}`
    const remember = () => {
      db.prepare("INSERT OR IGNORE INTO receipts(id,scope,until) VALUES(?,?,?)").run(id, scope, now + DEVICE_OPERATION_MS)
    }
    if (!claimed.changes) {
      const held = HeldSchema.parse(db.prepare("SELECT * FROM operations WHERE scope=?").get(scope))
      if (held.digest !== digest) throw new Error("That device key already names a different request. Nothing new ran.")
      remember()
      const running = this.#running.get(scope)
      if (running) return running
      if (!held.answered) throw new Error(UNKNOWN)
      if (!held.sealed || !this.#sealer || held.until <= now) throw new Error(UNAVAILABLE)
      const opened = await this.#sealer.open(held.sealed, context).catch(() => undefined)
      if (!opened) throw new Error(UNAVAILABLE)
      return OpenedSchema.parse(JSON.parse(opened))
    }
    remember()
    const work = execute().then(async (value) => {
      const answer = ticket.key ? JSON.stringify(value) : undefined
      const sealed = answer && answer.length <= 2 * 1024 * 1024 && this.#sealer?.format === "aes-256-gcm"
        ? await this.#sealer.seal(answer, context).catch(() => null) : null
      db.prepare("UPDATE operations SET answered=1, sealed=? WHERE scope=?").run(sealed, scope)
      return value
    })
    this.#running.set(scope, work)
    try {
      return await work
    } finally {
      this.#running.delete(scope)
    }
  }
}
