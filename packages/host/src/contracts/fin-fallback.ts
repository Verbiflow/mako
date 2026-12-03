import { resetWords } from "./account-usage.js"
import { hitWords } from "./limit-window.js"
import { switchesAccounts, type AccountContinuation } from "./several-accounts.js"

export type { AccountContinuation } from "./several-accounts.js"

/**
 * Where a Fin goes on when its harness's account is at its limit, built from
 * the person's own setup and the same on every harness: their other accounts
 * of that harness in their order, which keep its harness and model; then their
 * model connections the harness's declared routes take for the Fin's model
 * family; then their next harness in Settings › Models order, on the model
 * they use there. A step at its limit, unread, above the Fin's access, on a
 * connection turned off, or already run on in this turn is never taken.
 * Settings › Fins' switch off is today's rule: a Fin that named no harness
 * starts on the next harness, and nothing moves mid-run.
 */

/** One of the harness's accounts as the order reads it, in the person's order (Settings › Agents & accounts). */
export interface FallbackAccount {
  /** Its name in Settings › Agents & accounts; `default` is the CLI's own login. */
  name: string
  /** As the person knows it: its email, else its name (Mako's own names are random ids). */
  label: string
  /** The one the harness's launches use now. */
  active: boolean
  /** At its limit now, and until when (`null`: its reading names no reset). */
  spent?: { until: number | null }
  /** Its reading failed: it may be as spent, so nothing moves to it. */
  unread?: boolean
  /** Signed out, missing or being removed: nothing starts on it. */
  unusable?: boolean
}

/** One of the person's model connections as the Fin's harness sees it. */
export interface FallbackConnection {
  id: string
  name: string
  enabled: boolean
  /** Whether the harness's declared routes take it (`routeAccepted`). */
  accepted: boolean
  /** What it serves: the endpoint's id, and the id the harness lists it under. */
  models: readonly { id: string; harnessModel: string }[]
}

/** One of the person's harnesses, in their order (Settings › Models). */
export interface FallbackHarness {
  harness: string
  /** It offers a mode at or below the Fin's access (`childMode`). */
  fits: boolean
  /** It's signed in here: its catalog lists models. */
  signedIn: boolean
  /** Its account in use is at its limit. */
  spent: boolean
}

export interface FallbackInput {
  /** Where the Fin is: its harness, the account it runs on and its model. */
  from: { harness: string; account?: string; model?: string }
  /** At a Fin's start, or mid-run after its turn failed on the limit. */
  when: "start" | "mid-run"
  /** Settings › Models: "When a model runs out, continue with the next". */
  on: boolean
  /** `from.harness`'s accounts, in the person's order. */
  accounts: readonly FallbackAccount[]
  /** What `from.harness` declares (`AccountContinuation`): any but `unsupported` offers its other accounts, resumed or handed the conversation. */
  continuation?: AccountContinuation
  connections: readonly FallbackConnection[]
  harnesses: readonly FallbackHarness[]
  /** The places this Fin already ran on in this turn (`placeKey`): never moved back to. */
  visited?: readonly string[]
}

/** A step the Fin can take: another account of its harness, a connection's model on it, or the person's next harness. */
export type FallbackStep =
  | { why: "account"; harness: string; account: string; label: string }
  | { why: "connection"; harness: string; connection: string; connectionName: string; model: string }
  | { why: "harness"; harness: string }

/** A place a Fin runs on, as visited sets key it: a harness, on an account or through a connection. */
export function placeKey(place: { harness: string; account?: string; connection?: string }): string {
  return place.connection ? `${place.harness}@${place.connection}` : place.account ? `${place.harness}:${place.account}` : place.harness
}

export function stepKey(step: FallbackStep): string {
  return step.why === "account" ? placeKey({ harness: step.harness, account: step.account })
    : step.why === "connection" ? placeKey({ harness: step.harness, connection: step.connection })
      : placeKey({ harness: step.harness })
}

/** The steps the person's setup offers, best first; empty when there's nowhere to go. */
export function fallbackOrder(input: FallbackInput): FallbackStep[] {
  const visited = new Set(input.visited ?? [])
  const { from } = input
  const steps: FallbackStep[] = []
  if (input.on) {
    // Another account of the harness, at a start or mid-run: its session resumes there where the harness can, and is
    // handed the conversation where it can't. Only a harness with no other account to go to is passed over.
    if (switchesAccounts(input.continuation))
      for (const account of input.accounts) {
        if (account.name === (from.account ?? input.accounts.find((each) => each.active)?.name)) continue
        if (account.spent || account.unread || account.unusable) continue
        steps.push({ why: "account", harness: from.harness, account: account.name, label: account.label })
      }
    const family = from.model ? modelFamily(from.model) : undefined
    if (family)
      for (const connection of input.connections) {
        if (!connection.enabled || !connection.accepted) continue
        const model = connection.models.find((each) => modelFamily(each.id) === family && each.harnessModel !== from.model)
        if (model) steps.push({ why: "connection", harness: from.harness, connection: connection.id, connectionName: connection.name, model: model.harnessModel })
      }
  }
  if (input.on || input.when === "start")
    for (const harness of input.harnesses)
      if (harness.harness !== from.harness && harness.fits && harness.signedIn && !harness.spent) steps.push({ why: "harness", harness: harness.harness })
  return steps.filter((step) => !visited.has(stepKey(step)))
}

/**
 * The steps the person's setup has that are closed now only because each is at its limit or this turn ran on it
 * already: what "out of accounts" names. Empty when the setup has nowhere else at all, which is no reason to stop.
 */
export function fallbackSpent(input: FallbackInput): FallbackStep[] {
  const open: FallbackInput = {
    ...input,
    accounts: input.accounts.map(({ name, label, active, unread, unusable }) => ({ name, label, active, ...(unread && { unread }), ...(unusable && { unusable }) })),
    harnesses: input.harnesses.map((harness) => ({ ...harness, spent: false })),
    visited: [],
  }
  const taken = new Set(fallbackOrder(input).map(stepKey))
  return fallbackOrder(open).filter((step) => !taken.has(stepKey(step)))
}

/** The words a model's id names its family by, most specific first. */
const FAMILIES: readonly [RegExp, string][] = [
  [/claude|opus|sonnet|haiku/, "claude"],
  [/gpt|codex|^o\d/, "gpt"],
  [/gemini|gemma/, "gemini"],
  [/grok/, "grok"],
  [/llama/, "llama"],
  [/qwen/, "qwen"],
  [/deepseek/, "deepseek"],
  [/mistral|codestral|devstral/, "mistral"],
  [/kimi/, "kimi"],
  [/glm/, "glm"],
]

/** The family a model belongs to ("claude", "gpt"), read from its id wherever its provider put it; undefined when none is known. */
export function modelFamily(model: string): string | undefined {
  const name = model.toLowerCase().split("/").at(-1) ?? ""
  return FAMILIES.find(([words]) => words.test(name))?.[1]
}

/** A move as the Fin's row, strip, transcript and its Apex's digest say it: where it went, and why. */
export interface FinMove {
  step: FallbackStep
  /** The harness it left and the account there that is at its limit, as the person reads it. */
  from: { harness: string; account?: string }
  until?: number
  /** The limit it hit, where its reading or cooldown named it ("5-hour limit", "weekly limit", "Opus limit"; `limitWindowName`). */
  window?: string
}

/** How a click's line begins: "Continued on work@example.com". Every move at a limit is the person's (`docs/multiple-accounts.md`). */
export const CONTINUED_ON = "Continued on "

/** A move in words: where it went ("Continued on work@example.com") and who chose it, and why ("you chose it when personal hit its 5-hour limit"). */
export interface MovedWords {
  to: string
  why: string
}

export function movedWords(move: FinMove, label: (harness: string) => string, now: number): MovedWords {
  const { step, from } = move
  const until = move.until === undefined ? "" : ` until ${resetWords(move.until, now)}`
  const spent = step.harness === from.harness ? from.account ?? `${label(from.harness)}'s account` : from.account ? `${label(from.harness)} (${from.account})` : label(from.harness)
  return { to: `${CONTINUED_ON}${placeWords(step, from.harness, label)}`, why: move.window ? `you chose it when ${hitWords(spent, move.window)}` : `you chose it when ${spent} ran out${until && `,${until}`}` }
}

/**
 * Where a step goes, as a button and a line say it: another account of the same harness by the account alone
 * ("work@example.com"), one elsewhere with its harness, a connection's model on its harness, or the next harness.
 */
export function placeWords(step: FallbackStep, fromHarness: string, label: (harness: string) => string): string {
  if (step.why === "account") return step.harness === fromHarness ? step.label : `${label(step.harness)} (${step.label})`
  return step.why === "connection" ? `${step.connectionName} on ${label(step.harness)}` : label(step.harness)
}

/** How a waited-out limit's line begins, so a transcript knows it for the line saying what came of the limit. */
export const WAITED_UNTIL = "Waited until "

/** A waited-out limit's line: its label and why. */
export interface WaitedWords {
  label: string
  detail: string
}

/**
 * A limit waited out, in words: "Waited until 3:10 PM PST" and why, "the usage limit reset". The one line a Thread's
 * transcript keeps once a held message goes at its reset, as a move keeps "Moved to …": nothing is asked, before or
 * after. Its day too when the wait began on another (`since`).
 */
export function waitedWords(until: number, since: number): WaitedWords {
  return { label: `${WAITED_UNTIL}${resetWords(until, since)}`, detail: "the usage limit reset" }
}

/** "Continued on work@example.com: you chose it when personal ran out, until 3:10 PM PST", as a Fin's row, strip and its Apex's digest say it. */
export function movedLine(move: FinMove, label: (harness: string) => string, now: number): string {
  const words = movedWords(move, label, now)
  return `${words.to}: ${words.why}`
}

/** "Out of accounts until 3:10 PM PST: personal and work": a Fin with no step left, stopped. Its time first, so a cut line keeps it. */
export function outOfAccountsLine(from: { harness: string; account?: string }, spent: readonly FallbackStep[], label: (harness: string) => string, until: number | undefined, now: number): string {
  const names = [from.account ?? label(from.harness), ...spent.map((step) => step.why === "account" ? (step.harness === from.harness ? step.label : `${label(step.harness)} (${step.label})`) : step.why === "connection" ? step.connectionName : label(step.harness))]
  const unique = [...new Set(names)]
  const listed = unique.length > 1 ? `${unique.slice(0, -1).join(", ")} and ${unique.at(-1)}` : unique[0]!
  const reset = until === undefined ? "" : ` until ${resetWords(until, now)}`
  return `Out of accounts${reset}: ${listed}`
}

/** What one notice says of a limit, for a whole tree: what ran out, until when, what moved where and what stopped or waits. */
export interface LimitFacts {
  harness: string
  account?: string
  until?: number
  /** The limit it hit, where its reading or cooldown named it ("5-hour limit"; `limitWindowName`). */
  window?: string
  /** Where the Apex itself went, when it did. */
  apex?: string
  /** Where each Fin went, as the person reads it ("Claude Code"), and what stopped with nowhere to go. */
  moved: readonly string[]
  stopped: number
  /** Fins that wait for the reset, counted from the list the notice's rows draw (`noticeWaits`). */
  paused?: number
  /** Fins' reports waiting for an Apex that can't run yet. */
  waiting: number
}

const LIMIT_ASK = "limit:"

/**
 * The episode's key: one notice per account and reset, however many Fins it stopped. The reset to its minute: a
 * harness's words name it to the second and its account's reading to the millisecond, and on 2026-11-30 the Apex's
 * move read 13:00:00.978 where its Fins' read 13:00:00, which said the one episode as a second notice.
 */
export function limitNoticeId(facts: Pick<LimitFacts, "harness" | "account" | "until">, now: number): string {
  return `${LIMIT_ASK}${facts.harness}:${facts.account ?? ""}:${facts.until === undefined ? new Date(now).toDateString() : Math.round(facts.until / RESET_MINUTE) * RESET_MINUTE}`
}

const RESET_MINUTE = 60_000

/**
 * The episode a reading of a limit belongs to: a kept notice's, for the same account and a reset `sameReset` takes as
 * its own, else the reading's own (`limitNoticeId`). Rounding alone can't make two readings one: either side of a half
 * minute, 13:00:29.500 from a harness's words and 13:00:30.478 from its account round to two minutes.
 */
export function episodeId(kept: readonly { id: string; until?: number }[], facts: Pick<LimitFacts, "harness" | "account" | "until">, now: number): string {
  const own = limitNoticeId(facts, now)
  if (facts.until === undefined) return own
  return kept.find((notice) => notice.until !== undefined && sameReset(notice.until, facts.until) && limitNoticeId({ ...facts, until: notice.until }, now) === notice.id)?.id ?? own
}

/** Whether two readings name the one reset (`limitNoticeId`): within a minute of each other, or both none. */
export function sameReset(a: number | undefined, b: number | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined && Math.abs(a - b) < RESET_MINUTE)
}

/** Whether an ask's id is a limit's notice, which asks nothing: "Got it" says it was seen. */
export const isLimitAsk = (id: string) => id.startsWith(LIMIT_ASK)

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** A notice in two parts: who is out until when, as a transcript's line heads it, and the window it hit and what that did to the tree. */
export interface LimitNoticeWords {
  ran: string
  did: string
}

const NOTICE_JOIN = " · "

/**
 * "personal is out until Sun 12:00 AM PST" and "it hit its 5-hour limit · you continued 3 Fins on Claude Code · 2 Fins
 * wait": the tree's notice as the person's tree reads it (`LimitNoticeRow`), the account by its own name.
 */
export function limitNoticeWords(facts: LimitFacts, label: (harness: string) => string, now: number): LimitNoticeWords {
  const who = facts.account ?? label(facts.harness)
  const by = new Map<string, number>()
  for (const to of facts.moved) by.set(to, (by.get(to) ?? 0) + 1)
  return {
    ran: `${who} is out${facts.until === undefined ? "" : ` until ${resetWords(facts.until, now)}`}`,
    did: [
      ...(facts.window ? [hitWords("it", facts.window)] : []),
      ...(facts.apex ? [`you continued this Thread ${by.has(facts.apex) ? `and ${count(by.get(facts.apex)!, "Fin", "Fins")} ` : ""}on ${facts.apex}`] : []),
      ...[...by].filter(([to]) => to !== facts.apex).map(([to, n]) => `you continued ${count(n, "Fin", "Fins")} on ${to}`),
      ...(facts.stopped ? [`${count(facts.stopped, "Fin has", "Fins have")} nowhere to go`] : []),
      ...(facts.paused ? [count(facts.paused, "Fin waits", "Fins wait")] : []),
      ...(facts.waiting ? [count(facts.waiting, "report waits for the Thread that started it", "reports wait for the Threads that started them")] : []),
    ].join(NOTICE_JOIN),
  }
}

/** One line of those, fixed once said, since a notice is said again whenever its row's line changes. */
export function limitNoticeLine(words: LimitNoticeWords): string {
  return [words.ran, words.did].filter(Boolean).join(NOTICE_JOIN)
}
