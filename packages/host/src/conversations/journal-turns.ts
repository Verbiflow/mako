import { DatabaseSync } from "node:sqlite"

/**
 * The journal reads behind a Thread's searchable words (`journal-words.ts`), on their own so the worker that runs them
 * loads SQLite and nothing of the host's.
 */

/** Turns a Thread's searchable words come from, newest first. */
const TURNS = 20
/** What the reader hands back of each prompt and reply, before masking: enough that a secret near the cut is still whole. */
const RAW_CHARS = 2_400

function textOf(value: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(value)
    const text = parsed && typeof parsed === "object" ? (parsed as { text?: unknown }).text : undefined
    return typeof text === "string" ? text : undefined
  } catch {
    return undefined
  }
}

/** A text block's words with the streamed parts appended after it was written (`applyAppend`). */
function appended(db: DatabaseSync, id: number, text: string): string {
  let whole = text
  for (const row of db.prepare("SELECT value FROM block_appends WHERE block_id = ? ORDER BY sequence").all(id)) {
    if (whole.length >= RAW_CHARS) break
    try {
      const part: unknown = JSON.parse(String(row.value))
      const payload = part && typeof part === "object" ? (part as { payload?: { kind?: unknown; text?: unknown } }).payload : undefined
      if (payload?.kind === "text" && typeof payload.text === "string") whole += payload.text
    } catch {
      // A malformed append is left out of the words, never the reason the rest go missing.
    }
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
    let users = hasTable(db, "turn_index")
      ? db.prepare("SELECT id FROM turn_index WHERE type = 'user' AND steering = 0 ORDER BY id DESC LIMIT ?").all(TURNS).map(row => Number(row.id))
      : []
    if (!users.length) {
      users = db.prepare("SELECT id FROM blocks WHERE instr(substr(value, 1, 16), '\"type\":\"user\"') > 0 ORDER BY id DESC LIMIT ?")
        .all(TURNS).map(row => Number(row.id))
    }
    const block = db.prepare("SELECT value FROM blocks WHERE id = ?")
    const reply = db.prepare("SELECT id, value FROM blocks WHERE id > ? AND id < ? AND instr(substr(value, 1, 16), '\"type\":\"text\"') > 0 ORDER BY id DESC LIMIT 1")
    const parts: string[] = []
    let end = Number.MAX_SAFE_INTEGER
    for (const id of users) {
      const prompt = block.get(id)
      const asked = prompt ? textOf(String(prompt.value)) : undefined
      const answer = reply.get(id, end)
      const said = answer ? appended(db, Number(answer.id), textOf(String(answer.value)) ?? "") : undefined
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
