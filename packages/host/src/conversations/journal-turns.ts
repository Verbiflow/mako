import { DatabaseSync } from "node:sqlite"
import { z } from "zod"

/**
 * The journal reads behind a Thread's searchable words (`journal-words.ts`), on their own so the worker that runs them
 * loads SQLite and nothing of the host's.
 */

/** Turns a Thread's searchable words come from, newest first. */
const TURNS = 20
/** What the reader hands back of each prompt and reply, before masking: enough that a secret near the cut is still whole. */
const RAW_CHARS = 2_400

/** A prompt or reply block, as far as its words go. */
const TextBlockSchema = z.lazy(() => z.object({ text: z.string() }))
/** A text's growth is kept as the JSON string streamed after it (`appendValue`); a tool's as an object, left out. */
const TextGrowthSchema = z.lazy(() => z.string())
const ValueRowSchema = z.lazy(() => z.object({ value: z.string() }))
const IdRowSchema = z.lazy(() => z.object({ id: z.int() }))
const ReplyRowSchema = z.lazy(() => z.object({ id: z.int(), value: z.string() }))

/** What `value` holds as JSON, as `schema` reads it; undefined for a row that isn't. */
function parsedAs<T>(schema: z.ZodType<T>, value: string): T | undefined {
  try {
    return schema.safeParse(JSON.parse(value)).data
  } catch {
    return undefined
  }
}

/** A block's words, from its row as SQLite gives it back. */
function textOf(value: string | undefined): string | undefined {
  return value === undefined ? undefined : parsedAs(TextBlockSchema, value)?.text
}

/** A text block's words with the streamed parts appended after it was written (`applyAppend`). */
function appended(db: DatabaseSync, id: number, text: string): string {
  let whole = text
  for (const row of db.prepare("SELECT value FROM block_appends WHERE block_id = ? ORDER BY sequence").all(id)) {
    if (whole.length >= RAW_CHARS) break
    // A malformed append is left out of the words, never the reason the rest go missing.
    const value = ValueRowSchema.safeParse(row).data?.value
    whole += (value === undefined ? undefined : parsedAs(TextGrowthSchema, value)) ?? ""
  }
  return whole
}

function hasTable(db: DatabaseSync, name: string): boolean {
  return Boolean(db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?").get(name))
}

/**
 * A journal's prompts and final replies, newest turn first, unmasked: read in the reader's worker. Read-only and
 * bounded: the newest turns through the journal's turn index, each turn's last text block found from the end of the
 * turn. Undefined when the journal can't be read; nothing here ever writes to it.
 */
export function journalTurns(path: string): string[] | undefined {
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(path, { readOnly: true })
    if (!hasTable(db, "blocks")) return undefined
    // The turn index is newer than many journals, and some hold only harness turns: walk back from the end then,
    // which stops at the twentieth prompt. A block's serialized type is its first key.
    const ids = (rows: readonly unknown[]) => rows.flatMap(row => IdRowSchema.safeParse(row).data?.id ?? [])
    let users = hasTable(db, "turn_index")
      ? ids(db.prepare("SELECT id FROM turn_index WHERE type = 'user' AND steering = 0 ORDER BY id DESC LIMIT ?").all(TURNS))
      : []
    if (!users.length) {
      users = ids(db.prepare("SELECT id FROM blocks WHERE instr(substr(value, 1, 16), '\"type\":\"user\"') > 0 ORDER BY id DESC LIMIT ?").all(TURNS))
    }
    const block = db.prepare("SELECT value FROM blocks WHERE id = ?")
    const reply = db.prepare("SELECT id, value FROM blocks WHERE id > ? AND id < ? AND instr(substr(value, 1, 16), '\"type\":\"text\"') > 0 ORDER BY id DESC LIMIT 1")
    const parts: string[] = []
    let end = Number.MAX_SAFE_INTEGER
    for (const id of users) {
      const asked = textOf(ValueRowSchema.safeParse(block.get(id)).data?.value)
      const answer = reply.get(id, end)
      const replied = ReplyRowSchema.safeParse(answer).data
      const said = replied && appended(db, replied.id, textOf(replied.value) ?? "")
      end = id
      for (const part of [asked, said]) if (part?.trim()) parts.push(part.slice(0, RAW_CHARS))
    }
    return parts
  } catch {
    return undefined
  } finally {
    db?.close()
  }
}
