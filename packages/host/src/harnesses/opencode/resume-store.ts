import { createHash } from "node:crypto"
import { realpathSync } from "node:fs"
import { isAbsolute } from "node:path"
import type { DatabaseSync, StatementSync } from "node:sqlite"
import type { NativeStores } from "@mako/sessions/read-only-sqlite"
import type { NativeResumeRecord } from "../native-continuation.js"
import type { NativeTurnOutcome } from "../native-turn.js"
import { z } from "zod"

const TurnInput = z.lazy(() => z.object({ seq: z.number() }))
const TurnRow = z.lazy(() => z.object({ type: z.string(), data: z.string() }))
const TurnAnswer = z.lazy(() => z.object({ finish: z.string().optional(), error: z.unknown().optional(), retry: z.unknown().optional() }))

export type OpenCodeResumeRecord =
  | { kind: "available"; checkpoint: string; generation: "v2" }
  | Extract<NativeResumeRecord, { kind: "unavailable" }>

export function openCodeRecordLocator(path: string): { database: string; nativeId: string; v2: boolean } | null {
  const split = path.lastIndexOf("#")
  if (split < 1) return null
  const database = path.slice(0, split)
  if (!isAbsolute(database)) return null
  const fragment = path.slice(split + 1)
  const v2 = fragment.startsWith("v2:")
  try {
    const nativeId = decodeURIComponent(v2 ? fragment.slice(3) : fragment)
    return /^[\w-]{1,200}$/.test(nativeId) ? { database, nativeId, v2 } : null
  } catch { return null }
}

type SessionStore =
  | { kind: "supported"; sessionTable: string; tables: Set<unknown> }
  | Extract<NativeResumeRecord, { kind: "unavailable" }>

const CONTENT_TABLES = ["session_message"]

function sessionStore(db: DatabaseSync, target: { v2: boolean }, database: string): SessionStore {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name))
  const sessionTable = target.v2 ? "session_v2" : "session"
  // The unmarked locator in a mixed database names the legacy session table.
  const legacy = !target.v2 && tables.has("message") && tables.has("part") && !database.endsWith("opencode-next.db")
  if (legacy) return { kind: "unavailable", reason: "OpenCode v1 sessions are no longer supported for continuation. Saved history remains available." }
  if (!tables.has(sessionTable) || CONTENT_TABLES.some(table => !tables.has(table)))
    return { kind: "unavailable", reason: "This OpenCode native store layout is not supported by the recovery reader." }
  return { kind: "supported", sessionTable, tables }
}

/** Worker-only: whether this locator's store holds the session's row, whatever state the session is in. */
export function openCodeStoreHolds(stores: NativeStores, path: string, nativeId: string): boolean {
  const target = openCodeRecordLocator(path)
  if (!target || target.nativeId !== nativeId) return false
  let db: DatabaseSync | undefined
  try {
    const database = realpathSync(target.database)
    db = stores.open(database)
    db.exec("PRAGMA busy_timeout=100")
    const store = sessionStore(db, target, database)
    return store.kind === "supported" && Boolean(db.prepare(`SELECT 1 FROM ${store.sessionTable} WHERE id=?`).get(nativeId))
  } catch {
    return false
  } finally {
    db?.close()
  }
}

/**
 * Worker-only: whether the session's history through the turn `runId`, and
 * the `steers` user messages sent into it, holds reasoning OpenCode Console
 * sealed for it. Console refuses that reasoning in any other session
 * ("reasoning `encrypted_content` was not issued to this caller"), a copy
 * made by OpenCode's own fork included (`opencode run --fork`, 2.0.1), while
 * the session it was issued to goes on.
 */
export function openCodeHistorySealed(stores: NativeStores, path: string, nativeId: string, runId: string, steers = 0): boolean {
  const target = openCodeRecordLocator(path)
  if (!target?.v2 || target.nativeId !== nativeId) return false
  let db: DatabaseSync | undefined
  try {
    db = stores.open(realpathSync(target.database))
    db.exec("PRAGMA busy_timeout=100")
    // OpenCode 2.4 keeps an assistant message's parts in `session_part`, its `content` left empty.
    const parts = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_part'").get()
      ? `OR EXISTS (SELECT 1 FROM session_part part WHERE part.message_id = message.id
          AND json_extract(part.data, '$.state.reasoningEncryptedContent') <> '')`
      : ""
    return Boolean(db.prepare(`SELECT 1 FROM session_message message
      WHERE message.session_id = ?1 AND message.type = 'assistant'
        AND message.seq < coalesce((SELECT later.seq FROM session_message later
          WHERE later.session_id = ?1 AND later.type = 'user'
            AND later.seq > (SELECT turn.seq FROM session_message turn WHERE turn.session_id = ?1 AND turn.id = ?2)
          ORDER BY later.seq LIMIT 1 OFFSET ?3), 9e18)
        AND json_extract(message.data, '$.model.providerID') = 'opencode'
        AND (EXISTS (SELECT 1 FROM json_each(message.data, '$.content') part
          WHERE json_extract(part.value, '$.state.reasoningEncryptedContent') <> '') ${parts})
      LIMIT 1`).get(nativeId, runId, steers))
  } catch {
    return false
  } finally {
    db?.close()
  }
}

/** Worker-only, one SQLite snapshot: the accepted inbox ID is the stored input's primary key. */
export function readOpenCodeTurn(stores: NativeStores, path: string, nativeId: string, runId: string): NativeTurnOutcome {
  const unknown = { kind: "unknown" as const, reason: "The native source was read, but this input has no unambiguous outcome." }
  const unavailable = { kind: "unavailable" as const, reason: "The exact native input and its outcome could not be verified." }
  const target = openCodeRecordLocator(path)
  if (!target || target.nativeId !== nativeId) return unavailable
  let db: DatabaseSync | undefined
  try {
    db = stores.open(realpathSync(target.database))
    db.exec("PRAGMA busy_timeout=100; BEGIN")
    const admitted = admit(db, target, target.database, nativeId)
    if (admitted.kind !== "admitted") return unavailable
    if (admitted.session["revert"]) return unknown
    const input = TurnInput.safeParse(db.prepare("SELECT seq FROM session_message WHERE session_id=? AND id=? AND type='user'").get(nativeId, runId)).data
    if (!input) return unknown
    let completed = false
    for (const value of db.prepare("SELECT type, data FROM session_message WHERE session_id=? AND seq>? ORDER BY seq").iterate(nativeId, input.seq)) {
      const row = TurnRow.safeParse(value).data
      if (!row) return unknown
      if (row.type === "user" || row.type === "idle") return unknown
      if (row.type !== "assistant") continue
      const data = TurnAnswer.safeParse(JSON.parse(row.data)).data
      if (!data) return unknown
      if (data["error"] || data["retry"]) return unknown
      const finish = data["finish"]
      if (finish !== undefined && !["stop", "end_turn", "end-turn", "tool-calls"].includes(String(finish))) return unknown
      completed = finish === "stop" || finish === "end_turn" || finish === "end-turn"
    }
    return { kind: completed ? "completed" : "unfinished" }
  } catch { return unavailable }
  finally { if (db) { if (db.isTransaction) db.exec("ROLLBACK"); db.close() } }
}

export type OpenCodeOpening = { kind: "opens" } | Extract<NativeResumeRecord, { kind: "unavailable" }>

type Admitted =
  | { kind: "admitted"; sessionTable: string; session: NonNullable<ReturnType<StatementSync["get"]>> }
  | Extract<NativeResumeRecord, { kind: "unavailable" }>

/** Whether a session can be loaded at all: its layout is one this build reads, its row is there, and no native input waits in it. */
function admit(db: DatabaseSync, target: { v2: boolean }, database: string, nativeId: string): Admitted {
  const store = sessionStore(db, target, database)
  if (store.kind === "unavailable") return store
  const { sessionTable, tables } = store
  const session = db.prepare(`SELECT * FROM ${sessionTable} WHERE id=?`).get(nativeId)
  if (!session)
    return { kind: "unavailable", reason: "The OpenCode session is missing from its native database." }
  // Loading can wake already-admitted native inputs. Do not disguise that as
  // a harmless replay of history or resend them through Mako's queue.
  for (const table of ["session_pending", "session_inbox"]) {
    if (tables.has(table) && db.prepare(`SELECT 1 FROM ${table} WHERE session_id=? LIMIT 1`).get(nativeId))
      return { kind: "unavailable", reason: "OpenCode still has native inputs awaiting execution. Their recovery must be reconciled before reconnecting." }
  }
  return { kind: "admitted", sessionTable, session }
}

/** Worker-only: whether the session can be opened, read without hashing its history, which opening has no use for. */
export function openCodeSessionOpens(stores: NativeStores, path: string, nativeId: string): OpenCodeOpening {
  const target = openCodeRecordLocator(path)
  if (!target || target.nativeId !== nativeId)
    return { kind: "unavailable", reason: "The saved OpenCode source does not match its native session ID." }
  let db: DatabaseSync | undefined
  try {
    const database = realpathSync(target.database)
    db = stores.open(database)
    db.exec("PRAGMA busy_timeout=100; BEGIN")
    const admitted = admit(db, target, database, nativeId)
    return admitted.kind === "admitted" ? { kind: "opens" } : admitted
  } catch {
    return { kind: "unavailable", reason: "The OpenCode native record could not be read consistently." }
  } finally {
    if (db) { if (db.isTransaction) db.exec("ROLLBACK"); db.close() }
  }
}

/** Worker-only: fingerprint one native record in a consistent read transaction. */
export function readOpenCodeResumeRecord(stores: NativeStores, path: string, nativeId: string): OpenCodeResumeRecord {
  const target = openCodeRecordLocator(path)
  if (!target || target.nativeId !== nativeId)
    return { kind: "unavailable", reason: "The saved OpenCode source does not match its native session ID." }
  let db: DatabaseSync | undefined
  try {
    const database = realpathSync(target.database)
    db = stores.open(database)
    db.exec("PRAGMA busy_timeout=100; BEGIN")
    const admitted = admit(db, target, database, nativeId)
    if (admitted.kind === "unavailable") return admitted
    const { sessionTable, session } = admitted
    const hash = createHash("sha256")
    hash.update(JSON.stringify(["opencode-record-v1", sessionTable, session]) + "\n")
    for (const table of CONTENT_TABLES) {
      hash.update(table + "\n")
      for (const row of db.prepare(`SELECT * FROM ${table} WHERE session_id=? ORDER BY id`).iterate(nativeId))
        hash.update(JSON.stringify(row) + "\n")
    }
    return { kind: "available", checkpoint: hash.digest("hex"), generation: "v2" }
  } catch {
    return { kind: "unavailable", reason: "The OpenCode native record could not be read consistently." }
  } finally {
    if (db) { if (db.isTransaction) db.exec("ROLLBACK"); db.close() }
  }
}
