import type { ReplyFacts } from "@mako/sessions/entries"

/**
 * A journal's reply index: a line for each block that isn't a prompt or a turn its harness began (the turn index has
 * those) and that changes where a reply opens or ends, as the one reply rule reads it (`replyRole`, `continuesReply`,
 * `endsReply`): a marker, a provider's retries, an unread record line, or one naming its model or carrying the turn's
 * usage. Every other block draws on in the reply before it. A cold reader finds where the reply a page begins inside
 * of opened from these few lines (`ColdJournal.replyOpened`), never by reading back through a long reply's rows: in
 * a journal's live blocks they are markers alone, about one for every five turns.
 *
 * Written with its block, in the same transaction, as the turn index is, by the host and by its writer's thread. It
 * holds every block through the revision in `progress` row 3, which only a build that writes it writes: a commit by an
 * older build moves row 1 alone, and the index is built again: with the turn index from a walk where that isn't whole
 * either (`buildTurnIndex`), else alone by a reader thread after the cold open that found it so (`buildReplyIndex`).
 */
export const REPLY_INDEX_TABLE = "CREATE TABLE IF NOT EXISTS reply_index (id INTEGER PRIMARY KEY, type TEXT NOT NULL, model INTEGER NOT NULL, usage INTEGER NOT NULL, retries INTEGER NOT NULL)"
export const REPLY_INDEX_PUT = "INSERT OR REPLACE INTO reply_index VALUES (?, ?, ?, ?, ?)"
export const REPLY_INDEX_DROP = "DELETE FROM reply_index WHERE id=?"
export const REPLY_INDEX_THROUGH = "INSERT OR REPLACE INTO progress VALUES (3, ?)"

export type ReplyIndexRow = [type: string, model: number, usage: number, retries: number]

/** A block's line of the reply index, as SQLite reads the same of its row (`REPLY_ROWS`); null for one that has none. */
export function replyRowOf(block: ReplyFacts): ReplyIndexRow | null {
  if (block.type === "user" || block.type === "provider-turn") return null
  const model = block.model !== undefined && block.model !== null ? 1 : 0
  const usage = block.usage !== undefined && block.usage !== null ? 1 : 0
  const retries = block.retries !== undefined && block.retries !== null ? 1 : 0
  if (block.type !== "event" && block.type !== "unread" && !model && !usage) return null
  return [block.type, model, usage, retries]
}

/** What a line of the reply index says of its block, as `replyRole` and the rest read it. */
export function replyFactsOf(type: string, model: number, usage: number, retries: number): ReplyFacts {
  return { type, ...model && { model: true }, ...usage && { usage: true }, ...retries && { retries: true } }
}
