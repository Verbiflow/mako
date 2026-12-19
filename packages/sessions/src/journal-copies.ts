import { statSync } from "node:fs"
import { basename } from "node:path"
import { DatabaseSync } from "node:sqlite"
import type { ThreadRef } from "./format.js"

/**
 * A Mako Thread's journal as a reading copy's source (`ReadingCopies`), for a journal-backed Session whose harness
 * keeps no file this device can read (gone with its harness's own cleanup, or never kept here): the entries the desk
 * draws for it, read-only, so another device reads the Thread with this one off. A Session with a native file keeps
 * its copy from that file, unchanged.
 *
 * Its entries are the journal's history base, then its own blocks past what the base covers, each with the parts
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
    const log = (() => { try { return statSync(`${path}-wal`) } catch { return undefined } })()
    return `journal:${file.size}:${file.mtimeMs}:${log?.size ?? 0}:${log?.mtimeMs ?? 0}`
  } catch {
    return null
  }
}

type Value = Record<string, unknown>

function parsed(text: unknown): Value | undefined {
  try {
    const value: unknown = JSON.parse(String(text))
    return value && typeof value === "object" && !Array.isArray(value) ? value as Value : undefined
  } catch {
    return undefined
  }
}

function hasTable(db: DatabaseSync, name: string): boolean {
  return Boolean(db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?").get(name))
}

/**
 * A journal's entries as a copy reads them: how many, and a slice at a time as JSON bytes, read by their rows' IDs so a
 * journal of hundreds of MB is never in memory whole. Each entry goes through `hide` (the values this device holds,
 * masked) before it's written. Open until `release`; null for a journal that doesn't name its Session.
 */
export function journalCopySource(path: string, hide: <T>(value: T) => T = value => value): {
  ref: ThreadRef
  view: { total: number; translator: string; json(start: number, end: number): Promise<Uint8Array[]> }
  release: () => void
} | null {
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(path, { readOnly: true })
    if (!hasTable(db, "blocks") || !hasTable(db, "metadata")) throw new Error("not a journal")
    const metadata = parsed(db.prepare("SELECT value FROM metadata WHERE id = 1").get()?.value)
    const session = metadata?.session as Value | undefined
    const harness = typeof session?.harness === "string" ? session.harness : undefined
    const nativeId = typeof session?.nativeId === "string" ? session.nativeId : undefined
    if (!harness || !nativeId) throw new Error("no Session")
    const covered = typeof metadata?.baseCoveredBlocks === "number" ? metadata.baseCoveredBlocks : 0
    // A base is kept an entry a row (its row says how many), or whole in its row by an earlier build.
    const base = hasTable(db, "base") ? parsed(db.prepare("SELECT value FROM base WHERE id = 1").get()?.value) : undefined
    const whole = Array.isArray(base?.entries) ? (base.entries as unknown[]).filter((entry): entry is Value => Boolean(entry) && typeof entry === "object" && !Array.isArray(entry)) : undefined
    const based = typeof base?.entryRows === "number" && hasTable(db, "base_entries") ? base.entryRows : whole?.length ?? 0
    const blocks = Number(db.prepare("SELECT count(*) AS n FROM blocks WHERE id >= ?").get(covered)?.n ?? 0)
    const appended = hasTable(db, "block_appends")
    const open = db
    const baseRows = based && !whole ? open.prepare("SELECT value FROM base_entries WHERE id >= ? AND id < ? ORDER BY id") : undefined
    const firstBlock = open.prepare("SELECT id FROM blocks WHERE id >= ? ORDER BY id LIMIT 1 OFFSET ?")
    const blockRows = open.prepare("SELECT id, value FROM blocks WHERE id >= ? ORDER BY id LIMIT ?")
    const appendRows = appended ? open.prepare("SELECT value FROM block_appends WHERE block_id = ? ORDER BY sequence") : undefined
    const encode = (entry: Value) => Buffer.from(JSON.stringify(hide(entry)))
    const view = {
      total: based + blocks,
      translator: JOURNAL_COPY_TRANSLATOR,
      json: async (start: number, end: number) => {
        const out: Uint8Array[] = []
        if (start < based) {
          if (whole) for (const entry of whole.slice(start, Math.min(end, based))) out.push(encode(entry))
          else for (const row of baseRows?.all(start, Math.min(end, based)) ?? []) out.push(encode(parsed(row.value) ?? {}))
        }
        if (end > based) {
          const from = Math.max(start, based) - based
          const first = firstBlock.get(covered, from)
          for (const row of first ? blockRows.all(Number(first.id), end - Math.max(start, based)) : []) {
            const entry = parsed(row.value) ?? {}
            if (appendRows && typeof entry.text === "string") {
              for (const part of appendRows.all(Number(row.id))) {
                const payload = parsed(part.value)?.payload as Value | undefined
                if (payload?.kind === "text" && typeof payload.text === "string") entry.text += payload.text
              }
            }
            out.push(encode(entry))
          }
        }
        return out
      },
    }
    const cwd = typeof session?.cwd === "string" ? session.cwd : undefined
    return { ref: { harness, nativeId, path, ...cwd && { cwd } }, view, release: () => open.close() }
  } catch {
    db?.close()
    return null
  }
}
