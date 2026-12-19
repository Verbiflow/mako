import { statSync } from "node:fs"
import { basename } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import { EntrySchema, type Entry } from "./entries.js"
import type { ThreadRef } from "./format.js"

/**
 * A Mako Thread's journal as a reading copy's source (`ReadingCopies`), for a journal-backed Session whose harness
 * keeps no file this device can read (gone with its harness's own cleanup, or never kept here): the entries the desk
 * draws for it, read-only, so another device reads the Thread with this one off. A Session with a native file keeps
 * its copy from that file, unchanged.
 *
 * Its entries are the journal's history base, then its own blocks past what the base covers, each text with the parts
 * streamed into it after it was written. A tool call's streamed growth isn't replayed: a copy shows the call as it was
 * first written. Display only, as every copy: nothing in it runs or authorizes anything.
 */
export const JOURNAL_COPY_TRANSLATOR = "mako-journal-1"

const JOURNAL_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.sqlite$/i

/** Whether `path` names a Mako journal (`<conversation>.sqlite`) rather than a harness's file. */
export function isJournalPath(path: string): boolean {
  return JOURNAL_NAME.test(basename(path))
}

/** A journal's stamp: its file and its write-ahead log, so a commit not yet checkpointed still changes it. */
export function journalStamp(path: string): string | null {
  try {
    const file = statSync(path)
    const log = statSync(`${path}-wal`, { throwIfNoEntry: false })
    return `journal:${file.size}:${file.mtimeMs}:${log?.size ?? 0}:${log?.mtimeMs ?? 0}`
  } catch {
    return null
  }
}

/** What the journal's metadata row says of its Session, and how many of its blocks the base covers. */
const MetadataSchema = z.lazy(() => z.object({
  session: z.object({ harness: z.string().min(1), nativeId: z.string().min(1), cwd: z.string().optional() }),
  baseCoveredBlocks: z.int().nonnegative().optional(),
}))
/** The base row: its entries kept a row each (`entryRows` of them), or whole in the row by an earlier build. */
const BaseSchema = z.lazy(() => z.union([
  z.object({ entryRows: z.int().nonnegative() }),
  z.object({ entries: z.array(EntrySchema) }),
]).nullable())
const ValueRowSchema = z.lazy(() => z.object({ value: z.string() }))
const BlockRowSchema = z.lazy(() => z.object({ id: z.int(), value: z.string() }))
const CountRowSchema = z.lazy(() => z.object({ n: z.int().nonnegative() }))
const IdRowSchema = z.lazy(() => z.object({ id: z.int() }))
/** A text's growth is kept as the JSON string streamed after it; a tool's as an object, which a copy leaves out. */
const TextGrowthSchema = z.lazy(() => z.string())

function hasTable(db: DatabaseSync, name: string): boolean {
  return Boolean(db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?").get(name))
}

function entryOf(text: string): Entry {
  return EntrySchema.parse(JSON.parse(text))
}

/** A journal-backed Session's copy source: the Session it names, its entries a slice at a time, and what closes it. */
export interface JournalCopySource {
  ref: ThreadRef
  view: { total: number; translator: string; json(start: number, end: number): Promise<Uint8Array[]> }
  release: () => void
}

/**
 * A journal's entries as a copy reads them: how many, and a slice at a time as JSON bytes, read by their rows' IDs so a
 * journal of hundreds of MB is never in memory whole. Each entry goes through `hide` (the values this device holds,
 * masked) before it's written. Open until `release`; null for a journal that doesn't name its Session.
 */
export function journalCopySource(path: string, hide: (entry: Entry) => Entry = entry => entry): JournalCopySource | null {
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(path, { readOnly: true })
    const open = db
    if (!hasTable(open, "blocks") || !hasTable(open, "metadata")) throw new Error("not a journal")
    const metadata = MetadataSchema.parse(JSON.parse(ValueRowSchema.parse(open.prepare("SELECT value FROM metadata WHERE id = 1").get()).value))
    const covered = metadata.baseCoveredBlocks ?? 0
    const baseRow = hasTable(open, "base") ? ValueRowSchema.safeParse(open.prepare("SELECT value FROM base WHERE id = 1").get()).data : undefined
    const base = baseRow ? BaseSchema.parse(JSON.parse(baseRow.value)) : null
    const whole = base && "entries" in base ? base.entries : undefined
    const based = base && "entryRows" in base ? (hasTable(open, "base_entries") ? base.entryRows : 0) : whole?.length ?? 0
    const blocks = CountRowSchema.parse(open.prepare("SELECT count(*) AS n FROM blocks WHERE id >= ?").get(covered)).n
    const baseRows = based && !whole ? open.prepare("SELECT value FROM base_entries WHERE id >= ? AND id < ? ORDER BY id") : undefined
    const firstBlock = open.prepare("SELECT id FROM blocks WHERE id >= ? ORDER BY id LIMIT 1 OFFSET ?")
    const blockRows = open.prepare("SELECT id, value FROM blocks WHERE id >= ? ORDER BY id LIMIT ?")
    const appendRows = hasTable(open, "block_appends") ? open.prepare("SELECT value FROM block_appends WHERE block_id = ? ORDER BY sequence") : undefined
    const grown = (id: number, entry: Entry): Entry => {
      if (!appendRows || (entry.type !== "text" && entry.type !== "thinking")) return entry
      let text = entry.text
      for (const part of appendRows.all(id)) {
        const growth = TextGrowthSchema.safeParse(JSON.parse(ValueRowSchema.parse(part).value))
        if (growth.success) text += growth.data
      }
      return text === entry.text ? entry : { ...entry, text }
    }
    const encode = (entry: Entry) => Buffer.from(JSON.stringify(hide(entry)))
    const view = {
      total: based + blocks,
      translator: JOURNAL_COPY_TRANSLATOR,
      json: async (start: number, end: number) => {
        const out: Uint8Array[] = []
        if (start < based) {
          if (whole) for (const entry of whole.slice(start, Math.min(end, based))) out.push(encode(entry))
          else for (const row of baseRows?.all(start, Math.min(end, based)) ?? []) out.push(encode(entryOf(ValueRowSchema.parse(row).value)))
        }
        if (end > based) {
          const from = Math.max(start, based)
          const first = IdRowSchema.safeParse(firstBlock.get(covered, from - based)).data
          for (const row of first ? blockRows.all(first.id, end - from) : []) {
            const block = BlockRowSchema.parse(row)
            out.push(encode(grown(block.id, entryOf(block.value))))
          }
        }
        return out
      },
    }
    const { harness, nativeId, cwd } = metadata.session
    return { ref: { harness, nativeId, path, ...cwd && { cwd } }, view, release: () => open.close() }
  } catch {
    db?.close()
    return null
  }
}
