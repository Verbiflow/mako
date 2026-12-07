import type { DatabaseSync, SQLInputValue, StatementSync } from "node:sqlite"
import { z } from "zod"
import { WorkspaceSnapshotSchema } from "../contracts/workspace-snapshots.js"
import { SnapshotRecordSchema, type SnapshotRecord } from "./snapshot-retention.js"

const RowSchema = z.lazy(() => z.object({ value: z.string() }))
const GenerationSchema = z.lazy(() => z.object({ n: z.number() }))

/**
 * The catalog's generation: a count every write to `snapshots` or `groups` moves, by whatever connection, process or
 * build makes it (SQLite runs the triggers for every writer). The copy says which generation it holds; a writer of
 * this host says which generation its write began on and ended at, so the copy knows its own writes from anyone
 * else's.
 */
export function catalogGeneration(db: DatabaseSync): void {
  db.exec("CREATE TABLE IF NOT EXISTS catalog_generation (id INTEGER PRIMARY KEY CHECK (id = 1), n INTEGER NOT NULL); INSERT OR IGNORE INTO catalog_generation VALUES (1, 0)")
  for (const table of ["snapshots", "groups"]) {
    // A catalog without one of its tables (a test's) has nothing there to count.
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)) continue
    for (const event of ["INSERT", "UPDATE", "DELETE"])
      db.exec(`CREATE TRIGGER IF NOT EXISTS ${table}_${event.toLowerCase()}_generation AFTER ${event} ON ${table} BEGIN UPDATE catalog_generation SET n = n + 1 WHERE id = 1; END`)
  }
}
export const GENERATION_READ = "SELECT n FROM catalog_generation WHERE id = 1"
export const readGeneration = (db: DatabaseSync) => GenerationSchema.parse(db.prepare(GENERATION_READ).get()).n

/** A write the catalog hands its writer: its statements, run in one transaction. */
export interface CatalogWrite { statements: { sql: string; values: SQLInputValue[] }[] }

/**
 * Where the catalog's writes are committed, off the host's thread (`SnapshotCatalogWriter`): each in order, in one
 * transaction, as durable as the store's connection makes them, answered with the generations it began on and ended at.
 */
export interface CatalogWriter {
  write(write: CatalogWrite): Promise<{ before: number; after: number }>
}

/** A checkpoint of a workspace of several repositories: one of each, by its folder in the workspace. */
export const SnapshotGroupSchema = WorkspaceSnapshotSchema.extend({
  parts: z.array(z.object({ path: z.string().min(1), id: z.string().uuid() })).min(1).max(64),
})
export type SnapshotGroup = z.infer<typeof SnapshotGroupSchema>

/** Each scope's records, newest first, as `ORDER BY createdAt DESC, id DESC` reads them. */
const newestFirst = (left: SnapshotRecord, right: SnapshotRecord) =>
  right.createdAt - left.createdAt || (right.id < left.id ? -1 : right.id > left.id ? 1 : 0)

/**
 * The checkpoint catalog (`snapshots` and `groups` in `snapshots.sqlite`) parsed once and kept in memory.
 *
 * The rewind budget read and parsed every record (19,000 on one Mac, 10 MB of JSON) several times a pass and a pass
 * ran at every capture while the store was over budget: a quarter of the host's thread on 2026-11-30. Every write of
 * this host goes through here and updates the copy in place. A write by anyone else moves the catalog's generation
 * (`catalogGeneration`) past the one the copy holds, which drops the copy; the next read parses it again.
 *
 * With a `writer`, writes are committed off the host's thread (on 2026-12-03 a capture's write held it 50 to 90 ms with
 * `synchronous=FULL`): the copy takes each at once, so what the host reads next has it, and the write's promise settles
 * once it's on the disk, so a caller orders what it does to the checkpoint's folder after it. Without one, each is
 * committed here.
 */
export class SnapshotCatalog {
  readonly #db: DatabaseSync
  readonly #generation: StatementSync
  readonly #writer: CatalogWriter | undefined
  /** The generation the copy holds, its own writes in flight aside. */
  #seen = -1
  /** This host's writes handed to the writer and not yet answered. */
  #inflight = 0
  /** The copy may lack what's on disk once the writes in flight settle: dropped then. */
  #stale = false
  #records: Map<string, SnapshotRecord> | undefined
  #list: SnapshotRecord[] | undefined
  #scopes: Map<string, SnapshotRecord[]> | undefined
  #groups: Map<string, SnapshotGroup> | undefined
  /** For each id, the part lists of the groups it's in or is. */
  #edges: Map<string, string[][]> | undefined
  /** Records a field of their own holds (`retiring`, `retainUntil`), until the first `retainUntil` to pass. */
  #holds: { ids: string[]; until: number } | undefined

  constructor(db: DatabaseSync, writer?: CatalogWriter) {
    this.#db = db
    this.#writer = writer
    catalogGeneration(db)
    this.#generation = db.prepare(GENERATION_READ)
  }

  #stamp(): number {
    return GenerationSchema.parse(this.#generation.get()).n
  }

  #drop(): void {
    this.#records = undefined
    this.#groups = undefined
    this.#derived()
  }

  /** What's computed from the records and groups. */
  #derived(): void {
    this.#list = undefined
    this.#scopes = undefined
    this.#edges = undefined
    this.#holds = undefined
  }

  /**
   * What's computed from the records, after `previous` became `next` (either absent for an insert or a delete). A
   * scope's list is replaced, never changed in place, so one a caller holds stays as it read it.
   */
  #changed(previous: SnapshotRecord | undefined, next: SnapshotRecord | undefined): void {
    this.#list = undefined
    this.#holds = undefined
    const scopes = this.#scopes
    if (!scopes) return
    if (previous) {
      const list = (scopes.get(previous.scope) ?? []).filter((record) => record.id !== previous.id)
      if (list.length) scopes.set(previous.scope, list)
      else scopes.delete(previous.scope)
    }
    if (next) scopes.set(next.scope, [...scopes.get(next.scope) ?? [], next].sort(newestFirst))
  }

  #fresh(): void {
    // Writes of this host's in flight: the copy has them already, and their answers say whether anyone else wrote.
    if (this.#inflight) return
    const stamp = this.#stamp()
    if (stamp === this.#seen) return
    this.#drop()
    this.#seen = stamp
  }

  #map(): Map<string, SnapshotRecord> {
    this.#fresh()
    if (!this.#records) {
      // Read while this host's writes are in flight, it may lack them: read again once they've settled.
      if (this.#inflight) this.#stale = true
      const records = new Map<string, SnapshotRecord>()
      for (const row of this.#db.prepare("SELECT value FROM snapshots").iterate()) {
        const record = SnapshotRecordSchema.parse(JSON.parse(RowSchema.parse(row).value))
        records.set(record.id, record)
      }
      this.#records = records
    }
    return this.#records
  }

  records(): readonly SnapshotRecord[] {
    const records = this.#map()
    this.#list ??= [...records.values()]
    return this.#list
  }

  record(id: string): SnapshotRecord | undefined {
    return this.#map().get(id)
  }

  /** One workspace's records, newest first. */
  scope(scope: string): readonly SnapshotRecord[] {
    const records = this.#map()
    if (!this.#scopes) {
      const scopes = new Map<string, SnapshotRecord[]>()
      for (const record of records.values()) {
        const list = scopes.get(record.scope)
        if (list) list.push(record)
        else scopes.set(record.scope, [record])
      }
      for (const list of scopes.values()) list.sort(newestFirst)
      this.#scopes = scopes
    }
    return this.#scopes.get(scope) ?? []
  }

  /** The workspaces that have records. */
  scopes(): Iterable<string> {
    this.scope("")
    return this.#scopes!.keys()
  }

  #groupMap(): Map<string, SnapshotGroup> {
    this.#fresh()
    if (!this.#groups) {
      if (this.#inflight) this.#stale = true
      const groups = new Map<string, SnapshotGroup>()
      for (const row of this.#db.prepare("SELECT value FROM groups").iterate()) {
        const group = SnapshotGroupSchema.parse(JSON.parse(RowSchema.parse(row).value))
        groups.set(group.id, group)
      }
      this.#groups = groups
    }
    return this.#groups
  }

  #edgeMap(): Map<string, string[][]> {
    const groups = this.#groupMap()
    if (!this.#edges) {
      const edges = new Map<string, string[][]>()
      const add = (id: string, parts: string[]) => {
        const list = edges.get(id)
        if (list) list.push(parts)
        else edges.set(id, [parts])
      }
      for (const group of groups.values()) {
        const parts = group.parts.map((part) => part.id)
        add(group.id, parts)
        for (const part of parts) add(part, parts)
      }
      this.#edges = edges
    }
    return this.#edges
  }

  /** The ids, with every part of each group among them. */
  expand(ids: readonly string[]): Set<string> {
    const groups = this.#groupMap(), expanded = new Set(ids)
    for (const id of ids) for (const part of groups.get(id)?.parts ?? []) expanded.add(part.id)
    return expanded
  }

  /**
   * What the budget may not evict: records retiring or kept for a preview, every record of a workspace `active` says
   * is in use, the `restoring` ids, and every checkpoint grouped with one of them.
   */
  held(active: (scope: string) => boolean, restoring: Iterable<string>, now = Date.now()): Set<string> {
    const records = this.#map()
    if (!this.#holds || this.#holds.until <= now) {
      const ids: string[] = []
      let until = Number.POSITIVE_INFINITY
      for (const record of records.values()) {
        const retainUntil = record.retainUntil ?? 0
        if (record.retiring || retainUntil > now) ids.push(record.id)
        if (retainUntil > now) until = Math.min(until, retainUntil)
      }
      this.#holds = { ids, until }
    }
    const held = new Set(this.#holds.ids)
    for (const id of restoring) held.add(id)
    for (const scope of this.scopes()) if (active(scope)) for (const record of this.scope(scope)) held.add(record.id)
    const edges = this.#edgeMap(), queue = [...held]
    for (let index = 0; index < queue.length; index++) for (const parts of edges.get(queue[index]!) ?? []) for (const part of parts) {
      if (!held.has(part)) { held.add(part); queue.push(part) }
    }
    return held
  }

  /**
   * One write, applied to the copy with `apply` at once. Committed here, or handed to the writer and settled once it's
   * on the disk; when anyone else changed the catalog meanwhile, the copy is dropped and read again when next asked.
   */
  #write(sql: string, values: SQLInputValue[], apply: () => void): Promise<void> {
    this.#fresh()
    const writer = this.#writer
    if (!writer) {
      const before = this.#seen
      const changed = Number(this.#db.prepare(sql).run(...values).changes)
      apply()
      const after = this.#stamp()
      // The generation moved by more than this write's rows: another's came between the copy's look and this write.
      if (after - before > changed) this.#drop()
      this.#seen = after
      return Promise.resolve()
    }
    // Read in first, so the write goes into the copy as it stands, and what's read before it settles has it.
    this.#map()
    this.#groupMap()
    apply()
    this.#inflight += 1
    return writer.write({ statements: [{ sql, values }] }).then(({ before, after }) => {
      if (before !== this.#seen) this.#stale = true
      this.#seen = after
    }, (error: Error) => {
      this.#stale = true
      throw error
    }).finally(() => {
      this.#inflight -= 1
      if (this.#inflight || !this.#stale) return
      this.#stale = false
      this.#drop()
    })
  }

  /** The copy holds what a read would: the record as written, parsed, so nothing a caller changes after reaches it. */
  insert(record: SnapshotRecord): Promise<void> {
    const value = JSON.stringify(record)
    return this.#write("INSERT INTO snapshots VALUES (?, ?)", [record.id, value], () => this.#set(value))
  }

  /** Writes the record anew; one no longer in the catalog stays gone. */
  update(record: SnapshotRecord): Promise<void> {
    const value = JSON.stringify(record)
    return this.#write("UPDATE snapshots SET value=? WHERE id=?", [value, record.id], () => {
      if (this.#records?.has(record.id)) this.#set(value)
    })
  }

  delete(id: string): Promise<void> {
    return this.#write("DELETE FROM snapshots WHERE id=?", [id], () => {
      const previous = this.#records?.get(id)
      if (!previous) return
      this.#records!.delete(id)
      this.#changed(previous, undefined)
    })
  }

  #set(value: string): void {
    if (!this.#records) return
    const record = SnapshotRecordSchema.parse(JSON.parse(value))
    const previous = this.#records.get(record.id)
    this.#records.set(record.id, record)
    this.#changed(previous, record)
  }

  saveGroup(group: SnapshotGroup): Promise<void> {
    const value = JSON.stringify(group)
    return this.#write("INSERT OR REPLACE INTO groups VALUES (?, ?)", [group.id, value], () => {
      if (!this.#groups) return
      this.#groups.set(group.id, SnapshotGroupSchema.parse(JSON.parse(value)))
      this.#edges = undefined
    })
  }

  deleteGroup(id: string): Promise<void> {
    return this.#write("DELETE FROM groups WHERE id=?", [id], () => {
      if (this.#groups?.delete(id)) this.#edges = undefined
    })
  }

  /** A write to a table the copy doesn't hold (`restores`): it leaves the copy as it is. */
  other(sql: string, ...values: SQLInputValue[]): Promise<void> {
    return this.#write(sql, values, () => {})
  }
}
