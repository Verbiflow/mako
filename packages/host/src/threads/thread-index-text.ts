import type { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import { drivePath } from "@mako/protocol/local-folder"
import { THREAD_INDEX_TEXT_CHARS } from "../contracts/thread-index.js"

/**
 * What the Thread index keeps of one journal (`docs/thread-index.md`): the session's facts and a capped excerpt of what
 * was said, the person's prompts and the agent's final replies, read through the journal's turn index so a journal of
 * thousands of tool calls is read a few rows a turn, never whole. Masking is the host's (`maskWritten`), after this.
 */
export interface JournalExcerpt {
  title?: string
  harness?: string
  folder?: string
  createdAt?: number
  activityAt?: number
  /** Turns the journal holds, read or not. */
  turns: number
  text: string
}

/** The opening prompt's share of the excerpt, then the newest reply's; older turns fill what's left, newest first. */
const FIRST_PROMPT_CHARS = 600
const NEWEST_REPLY_CHARS = 800
const REPLY_CHARS = 400
const PROMPT_CHARS = 200
/** Blocks read back from a turn's end for its final reply, at most: past them the turn has no reply worth the reads. */
const REPLY_LOOKBACK = 64

// A folder a harness reported in the extended spelling (`\\?\C:\…`) is indexed in the plain one, as the catalog lists it.
const FactsSchema = z.lazy(() => z.object({
  title: z.string().nullable(), harness: z.string().nullable(), cwd: z.string().overwrite(drivePath).nullable(), created: z.union([z.number(), z.string().transform((iso) => Date.parse(iso))]).nullable(),
}))
const IdSchema = z.lazy(() => z.object({ id: z.number().int() }))
const BlockSchema = z.lazy(() => z.object({ type: z.string().nullable(), text: z.string().nullable() }))
const AtSchema = z.lazy(() => z.object({ at: z.number().nullable() }))
const TableSchema = z.lazy(() => z.object({ name: z.string() }))

function tables(db: DatabaseSync): Set<string> {
  return new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => TableSchema.parse(row).name))
}

function time(value: number | null | undefined): number | undefined {
  return value !== null && value !== undefined && Number.isFinite(value) && value > 0 ? value : undefined
}

/** Runs of whitespace as one space, so an excerpt spends its characters on words. */
export function squeezed(text: string, chars: number): string {
  const flat = text.replace(/\s+/g, " ").trim()
  return flat.length > chars ? flat.slice(0, chars) : flat
}

/** The excerpt of the journal `db` holds. */
export function journalExcerpt(db: DatabaseSync): JournalExcerpt {
  const have = tables(db)
  const facts = have.has("metadata") ? FactsSchema.safeParse(db.prepare(`SELECT json_extract(value, '$.session.title') AS title,
      json_extract(value, '$.session.harness') AS harness, json_extract(value, '$.session.cwd') AS cwd,
      json_extract(value, '$.session.createdAt') AS created FROM metadata WHERE id = 1`).get()).data : undefined
  const moved = have.has("activity") ? AtSchema.safeParse(db.prepare("SELECT at FROM activity WHERE id = 1").get()).data?.at : undefined
  const prompted = have.has("prompted") ? AtSchema.safeParse(db.prepare("SELECT max(at) AS at FROM prompted").get()).data?.at : undefined
  const activityAt = Math.max(time(moved) ?? 0, time(prompted) ?? 0) || undefined
  const base = {
    ...facts?.title && { title: facts.title },
    ...facts?.harness && { harness: facts.harness },
    ...facts?.cwd && { folder: facts.cwd },
    ...time(facts?.created) !== undefined && { createdAt: time(facts?.created) },
    ...activityAt !== undefined && { activityAt },
  }
  if (!have.has("blocks")) return { ...base, turns: 0, text: "" }
  // The person's prompts begin turns; a steer is a word in someone else's turn, often a Fin's report, and isn't one.
  const indexed = have.has("turn_index") && db.prepare("SELECT 1 FROM turn_index LIMIT 1").get() !== undefined
  const starts = (indexed
    ? db.prepare("SELECT id FROM turn_index WHERE type = 'user' AND steering = 0 ORDER BY id").all()
    : db.prepare("SELECT id FROM blocks WHERE json_extract(value, '$.type') = 'user' AND json_extract(value, '$.steeringFor') IS NULL ORDER BY id").all()
  ).map((row) => IdSchema.parse(row).id)
  if (!starts.length) return { ...base, turns: 0, text: "" }
  const block = db.prepare("SELECT json_extract(value, '$.type') AS type, json_extract(value, '$.text') AS text FROM blocks WHERE id = ?")
  const backwards = db.prepare(`SELECT json_extract(value, '$.type') AS type, json_extract(value, '$.text') AS text FROM blocks
    WHERE id > ? AND id < ? ORDER BY id DESC LIMIT ${REPLY_LOOKBACK}`)
  const prompt = (at: number) => BlockSchema.safeParse(block.get(starts[at]!)).data?.text ?? ""
  const reply = (at: number) => {
    for (const row of backwards.iterate(starts[at]!, starts[at + 1] ?? Number.MAX_SAFE_INTEGER)) {
      const read = BlockSchema.safeParse(row).data
      if (read?.type === "text" && read.text?.trim()) return read.text
    }
    return ""
  }
  const parts: string[] = []
  let left = THREAD_INDEX_TEXT_CHARS
  const take = (text: string, chars: number) => {
    const piece = squeezed(text, Math.min(chars, left))
    if (!piece) return
    parts.push(piece)
    left -= piece.length + 1
  }
  take(prompt(0), FIRST_PROMPT_CHARS)
  const last = starts.length - 1
  take(reply(last), NEWEST_REPLY_CHARS)
  if (last > 0) take(prompt(last), PROMPT_CHARS)
  for (let at = last - 1; at >= 0 && left > 0; at -= 1) {
    take(reply(at), REPLY_CHARS)
    if (at > 0) take(prompt(at), PROMPT_CHARS)
  }
  return { ...base, turns: starts.length, text: parts.join("\n") }
}
