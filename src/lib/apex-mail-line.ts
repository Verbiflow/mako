import { sentStateWords, sentTitle, type MailWords } from "@mako/host/contracts/apex-mail-words"
import type { BetweenRow } from "@mako/host/contracts/apexes"
import type { ApexSent } from "@mako/host/contracts/children"

/**
 * What the lines between Apexes say (`apex-mail-line.tsx`), apart from the component so `test-apex-mail-line.ts`
 * reads them without a window. `time` is how the line writes a time of day (`formatTime`).
 */

/** The recipient's divider: "From Mobile · handoff", or "From Backend · sent back by you" for a task the person sent back here. */
export function mailTitle(words: Pick<MailWords, "from" | "kind" | "back">): string {
  return words.back ? `From ${words.from} · sent back by you` : `From ${words.from} · ${words.kind}`
}

/**
 * Whether the recipient's line offers Reply and "Send it back to Mobile": only to a handoff's recipient, never for one
 * the person already sent back here, and only while its host still holds the message (`row`, coming in).
 */
export function mailActions(words: Pick<MailWords, "kind" | "back">, row: Pick<BetweenRow, "way"> | undefined, conversation: string | undefined, request: string | undefined): boolean {
  return words.kind === "handoff" && !words.back && row?.way === "in" && Boolean(conversation) && Boolean(request)
}

/** "You sent it back to Mobile · 10:12": the recipient's line once the person sent the task back. */
export function sentBackWords(from: string, at: number, time: (at: number) => string): string {
  return `You sent it back to ${from} · ${time(at)}`
}

/** What the sender's line shows: its divider, its first words quoted, where it stands, and the Thread Open opens. */
export interface SentLine {
  title: string
  said: string | undefined
  state: string | undefined
  /** The recipient's conversation on this device, which "Open <name>" opens. */
  open: string | undefined
  name: string
}

/**
 * The sender's line for a message it sent another Apex: named as the host's Between Apexes row names the peer, else as
 * the person's Apexes name it (`named`), else as the call did; where it stands only once the host has a row for it.
 */
export function sentLine(sent: ApexSent, row: Pick<BetweenRow, "peer" | "state" | "answeredAt" | "kind" | "held" | "sentBack" | "conversation"> | undefined, named: string | undefined, now: number, time: (at: number) => string): SentLine {
  const name = row?.peer ?? named ?? sent.to
  const first = sent.text?.split("\n", 1)[0]
  const state = row ? (row.sentBack !== undefined ? `You sent it back here · ${time(row.sentBack)}` : sentStateWords(row, now)) : undefined
  return { title: sentTitle(sent.kind, name), said: first ? `“${clipped(first, 120)}”` : undefined, state, open: row?.conversation, name }
}

/** Words cut at the last whole word within `max` characters, with an ellipsis when they were cut. */
export function clipped(words: string, max: number): string {
  if (words.length <= max) return words
  const cut = words.slice(0, max)
  return `${cut.slice(0, cut.lastIndexOf(" ") > max / 2 ? cut.lastIndexOf(" ") : max).trimEnd()}…`
}
