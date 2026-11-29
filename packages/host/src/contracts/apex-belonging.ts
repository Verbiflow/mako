import type { NativeAgent } from "./native-agents.js"

/**
 * Which Apex a Thread of its own belongs to, and where an Apex's latest work is when it isn't in the Apex itself.
 *
 * On 2026-11-28 the person's phone showed their Apex "Thread Environments and Cloud" as it was: their last message on
 * Nov 17, a Fin's report on Nov 19, nothing since. All their work on it for ten days had gone to a Claude Code session
 * in a terminal, which Mako listed as a Thread of its own named after its first exchange, with nothing linking the two
 * and nothing saying the Apex had gone quiet. So:
 *
 * - A Thread of its own that the router (`contracts/routing.ts`) clearly places under an Apex is offered to it, in one
 *   line with one action, "Part of <Apex>": filing it makes it one of the Apex's Fins, history and all (a captured
 *   session is followed as a linked run), and Undo puts it back. Dismissed, it isn't offered again.
 * - An Apex says when it was last worked: the person's last message to it, or a Fin of it starting, never a Fin's
 *   report waking it or another device reading it (`apexWorkedAt`).
 * - When a Thread the router places under it was worked in since, the Apex's Overview says so: "Latest work on this is
 *   in <Thread>", with Open and the same one action.
 */

/** A Thread of its own the router clearly places under an Apex (`mako:apex-belongs`): which, and why, in its words. */
export interface ApexBelongs {
  /** The Apex's Thread. */
  apex: string
  /** The Apex's name, as its row says it. */
  name: string
  /** The router's reason, at most twelve words. */
  why: string
}

/** A Thread placed under an Apex by the router and worked in since the Apex was (`mako:apex-elsewhere`). */
export interface ApexElsewhere {
  thread: string
  /** Its name, as every device shows it (`threadName`). */
  title: string
  harness: string
  /** When the person last worked in it, ms. */
  workedAt: number
  /** A conversation of it this host can open, when it has one. */
  conversation?: string
  /** It's a session a terminal or another app runs, which a link follows (`mako:live-capture` opens it). */
  capture?: string
}

/** What filing a Thread under an Apex did, or why it didn't. */
export type ApexFiled =
  | { filed: true; apex: string; name: string; thread: string; fin: string }
  | { refused: string; why: string }

/** What taking a filed Thread back out did: it's a Thread of its own again, or why not. */
export type ApexUnfiled = { unfiled: true; thread: string } | { refused: string; why: string }

/** The calls, each `mako:apex-<verb>`. */
export const BELONGING_CALLS = {
  /** `(thread)`: the Apex a Thread of its own belongs to, or null. One utility-model call at most, kept. */
  belongs: "mako:apex-belongs",
  /** `(apex)`: Threads placed under it and worked in since it was, newest first. */
  elsewhere: "mako:apex-elsewhere",
  /** `(thread, apex)`: the person files a Thread under an Apex. */
  file: "mako:apex-file",
  /** `(thread)`: the person takes a Thread they filed back out (Undo). */
  unfile: "mako:apex-unfile",
  /** `(thread)`: the person says a Thread isn't the Apex's: it isn't offered again. */
  dismiss: "mako:apex-belongs-dismiss",
} as const

/** The one line a Thread's offer says. */
export function partOfWords(name: string): string {
  return `Part of ${name}?`
}

/** What an Apex's Overview says of work on it elsewhere. */
export function elsewhereWords(title: string): string {
  return `Latest work on this is in ${title}`
}

/**
 * When the person last worked an Apex: their last message to it (`promptedAt`, from any device), or a Fin of it
 * starting, whichever is later. Never its journal's last write: a Fin's report wakes it, and another device reading it
 * rewrites it, and neither is work the person did. Undefined while neither is known.
 */
export function apexWorkedAt(promptedAt: number | undefined, fins: readonly Pick<NativeAgent, "startedAt">[]): number | undefined {
  let latest = promptedAt
  for (const fin of fins) {
    const started = fin.startedAt
    if (started !== undefined && (latest === undefined || started > latest)) latest = started
  }
  return latest
}

/** How quiet an Apex is before its Overview says when it was last worked: a day. */
export const QUIET_APEX_MS = 24 * 60 * 60_000

/** "Last worked Nov 17", "Last worked 3 hours ago": what an Apex's Overview says once it's been quiet a while. */
export function workedWords(at: number, now: number): string {
  const ago = now - at
  if (ago < 60 * 60_000) return "Last worked just now"
  if (ago < QUIET_APEX_MS) {
    const hours = Math.round(ago / (60 * 60_000))
    return `Last worked ${hours} hour${hours === 1 ? "" : "s"} ago`
  }
  const date = new Date(at)
  const sameYear = date.getFullYear() === new Date(now).getFullYear()
  return `Last worked ${date.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(!sameYear && { year: "numeric" }) })}`
}
