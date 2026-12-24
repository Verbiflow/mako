import { isUtf8 } from "node:buffer"
import { createHash } from "node:crypto"
import type { DatabaseSync } from "node:sqlite"
import { EntrySchema } from "@mako/sessions/entries"
import { ThreadRefSchema } from "@mako/sessions/thread-schema"
import { z } from "zod"
import { RANGE_LAYOUT } from "./journal-append-ranges.js"
import { BASE_HEADER_LAYOUT } from "./journal-base-header.js"

/** These rows stay in place. A restore must leave even their order and unknown fields intact. */
const RETAINED = [
  "metadata", "options", "progress", "base", "requests", "request_order", "prompted",
  "harness_turns", "block_appends", "turn_index", "log", "activity",
] as const

const Header = z.lazy(() => z.object({
  ref: ThreadRefSchema, start: z.int().nonnegative(), total: z.int().nonnegative(), hasEarlier: z.boolean(),
  entryRows: z.int().nonnegative(), entries: z.never().optional(),
}).nullable())

/**
 * Hash the stored UTF-8, including fields a decoder would drop. Each row is framed by its
 * index and byte length. Read one at a time, including when a journal spans many turns.
 */
function entries(db: DatabaseSync, table: "blocks" | "base_entries") {
  const columns = db.prepare(`PRAGMA table_xinfo(${table})`).all()
  if (columns.length !== 2 || columns[0].name !== "id" || columns[1].name !== "value")
    throw new Error("Unknown journal entry columns")
  const hash = createHash("sha256").update(table)
  let rows = 0
  let bytes = 0
  for (const row of db.prepare(`SELECT id, typeof(value) AS type, CAST(value AS BLOB) AS data FROM ${table} ORDER BY id`).iterate()) {
    const data = row.data
    if (row.id !== rows || row.type !== "text" || !(data instanceof Uint8Array) || !isUtf8(data))
      throw new Error("Incomplete journal entries")
    EntrySchema.parse(JSON.parse(Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString()))
    hash.update(`:${rows}:${data.byteLength}:`).update(data)
    rows++
    bytes += data.byteLength
  }
  return { rows, bytes, sha256: hash.digest("hex") }
}

/**
 * A journal holding every table this build knows, as it knows them, and tables it doesn't: a later build's (as
 * `reply_index` is to a build from before it), which this one reads around but can't vouch for in a manifest.
 */
export class NewerJournalLayout extends Error {
  constructor() {
    super("A later build's journal layout")
  }
}

/** A local comparison only. The binding and retained row digests must stay on the owner. */
export function coldJournalManifest(db: DatabaseSync, binding: string, revision: number) {
  const schema = db.prepare("SELECT type, name, sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY name").all()
  // The reply index (`REPLY_INDEX_TABLE`) is a later build's: a journal holds it or not, and its rows stay in place too.
  const replies = schema.some(row => row.type === "table" && row.name === "reply_index")
  const kept: readonly string[] = replies ? [...RETAINED, "reply_index"] : RETAINED
  const tables = new Set<string>([...kept, "blocks", "base_entries"])
  // The optional range table is empty after settlement. Permit only its
  // exact layout and cleanup triggers and include them in the schema digest.
  // The base row's header (`base_header`) is permitted whole or not at all, and its rows stay in place like the base's.
  const ranges = schema.filter(row => RANGE_LAYOUT.some(sql => row.sql === sql))
  const headers = schema.filter(row => BASE_HEADER_LAYOUT.some(sql => row.sql === sql))
  const ordinary = schema.filter(row => !ranges.includes(row) && !headers.includes(row))
  const holds = (rows: typeof ordinary) => rows.length === tables.size && rows.every(row => row.type === "table" && tables.has(String(row.name))) &&
    (!ranges.length || (ranges.length === RANGE_LAYOUT.length && !db.prepare("SELECT 1 FROM block_append_ranges LIMIT 1").get())) &&
    (!headers.length || headers.length === BASE_HEADER_LAYOUT.length)
  if (!holds(ordinary)) {
    // Every table this build knows, as it knows them, and some it doesn't: a later build's.
    const later = ordinary.filter(row => row.type === "table" && !tables.has(String(row.name)))
    if (later.length && holds(ordinary.filter(row => !later.includes(row)))) throw new NewerJournalLayout()
    throw new Error("Unknown journal layout")
  }
  const header = Header.parse(JSON.parse(String(db.prepare("SELECT value FROM base WHERE id=1").get()?.value)))
  const retained = createHash("sha256").update(JSON.stringify(schema))
  for (const table of headers.length ? [...kept, "base_header"] : kept) {
    retained.update(table)
    for (const row of db.prepare(`SELECT rowid AS position, * FROM ${table} ORDER BY rowid`).iterate())
      retained.update(JSON.stringify(row))
  }
  const base = entries(db, "base_entries")
  if (base.rows !== (header?.entryRows ?? 0)) throw new Error("Incomplete or staged journal base")
  return { version: 1 as const, binding, revision, retained: retained.digest("hex"), base, blocks: entries(db, "blocks") }
}

export type ColdJournalManifest = ReturnType<typeof coldJournalManifest>
