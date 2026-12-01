import type { DatabaseSync, SQLInputValue, StatementSync } from "node:sqlite"
import { z } from "zod"
import { WorkspaceSnapshotSchema } from "../contracts/workspace-snapshots.js"
import { SnapshotRecordSchema, type SnapshotRecord } from "./snapshot-retention.js"

const RowSchema = z.object({ value: z.string() })
const VersionSchema = z.object({ data_version: z.number() })
const ChangesSchema = z.object({ changes: z.number() })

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
 * this host goes through here and updates the copy in place. A write by another connection (another host on the same
 * store, a test) moves SQLite's `data_version`, and any other write on this one moves `total_changes()`; either drops
 * the copy, which the next read parses again.
 */
export class SnapshotCatalog {
  readonly #db: DatabaseSync
  readonly #version: StatementSync
  readonly #changes: StatementSync
  #seen = ""
  #records: Map<string, SnapshotRecord> | undefined
  #list: SnapshotRecord[] | undefined
  #scopes: Map<string, SnapshotRecord[]> | undefined
  #groups: Map<string, SnapshotGroup> | undefined
  /** For each id, the part lists of the groups it's in or is. */
  #edges: Map<string, string[][]> | undefined
  /** Records a field of their own holds (`retiring`, `retainUntil`), until the first `retainUntil` to pass. */
  #holds: { ids: string[]; until: number } | undefined

  constructor(db: DatabaseSync) {
    this.#db = db
    this.#version = db.prepare("PRAGMA data_version")
    this.#changes = db.prepare("SELECT total_changes() AS changes")
  }

  #stamp(): string {
    return `${VersionSchema.parse(this.#version.get()).data_version}:${ChangesSchema.parse(this.#changes.get()).changes}`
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
    const stamp = this.#stamp()
    if (stamp === this.#seen) return
    this.#drop()
    this.#seen = stamp
  }

  #map(): Map<string, SnapshotRecord> {
    this.#fresh()
    if (!this.#records) {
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
   * Runs one write of this connection and applies it to the copy with `apply`. When something else changed the
   * catalog since it was last read, the copy is dropped instead and read again when next asked.
   */
  #write(sql: string, values: SQLInputValue[], apply: () => void): void {
    this.#fresh()
    const before = this.#seen.split(":")[0]
    this.#db.prepare(sql).run(...values)
    apply()
    const stamp = this.#stamp()
    if (stamp.split(":")[0] !== before) this.#drop()
    this.#seen = stamp
  }

  /** The copy holds what a read would: the record as written, parsed, so nothing a caller changes after reaches it. */
  insert(record: SnapshotRecord): void {
    const value = JSON.stringify(record)
    this.#write("INSERT INTO snapshots VALUES (?, ?)", [record.id, value], () => this.#set(value))
  }

  /** Writes the record anew; one no longer in the catalog stays gone. */
  update(record: SnapshotRecord): void {
    const value = JSON.stringify(record)
    this.#write("UPDATE snapshots SET value=? WHERE id=?", [value, record.id], () => {
      if (this.#records?.has(record.id)) this.#set(value)
    })
  }

  delete(id: string): void {
    this.#write("DELETE FROM snapshots WHERE id=?", [id], () => {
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

  saveGroup(group: SnapshotGroup): void {
    const value = JSON.stringify(group)
    this.#write("INSERT OR REPLACE INTO groups VALUES (?, ?)", [group.id, value], () => {
      if (!this.#groups) return
      this.#groups.set(group.id, SnapshotGroupSchema.parse(JSON.parse(value)))
      this.#edges = undefined
    })
  }

  deleteGroup(id: string): void {
    this.#write("DELETE FROM groups WHERE id=?", [id], () => {
      if (this.#groups?.delete(id)) this.#edges = undefined
    })
  }

  /** A write to a table the copy doesn't hold (`restores`): it leaves the copy as it is. */
  other(sql: string, ...values: SQLInputValue[]): void {
    this.#write(sql, values, () => {})
  }
}
