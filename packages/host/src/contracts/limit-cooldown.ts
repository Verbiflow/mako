import { usageLimitWords } from "./provider-failure.js"
import type { ProviderFailureEvidence } from "./provider-failure-evidence.js"

/**
 * What Mako knows of when an account, or one model on it, can run again after a harness refused it on a limit
 * (`docs/multiple-accounts.md`, Cooldowns). Kept free of the host so the renderer and the host read it alike.
 *
 * - **A known reset wins**: a refusal or a reading that names one is waited for, once.
 * - **No reset: step back**, `COOLDOWN_STEPS_MS`, the last repeating, one step per window however many refusals
 *   come in it.
 * - **Never shorten a set wait**: only evidence of room (a reading below its limit, a turn that ran) ends it early.
 * - **A throttle is not a plan limit**: a 429 from tokens or requests per minute, or a reset under five minutes away,
 *   is waited out on the delivery steps and doesn't take the account out, unless it outlives `THROTTLE_OUTLIVES_MS`.
 * - **Account and model apart**: a window with a `scope` stops only the model it names (`scopeCovers`).
 */

/** A plan's limit, which takes the account (or the model it names) out until it resets; or a passing throttle. */
export type LimitKind = "plan" | "throttle"

/** The waits of a plan's limit that names no reset: a minute, then five, fifteen, half an hour, one, two and four hours, the last repeating. */
export const COOLDOWN_STEPS_MS = [60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000, 60 * 60_000, 2 * 60 * 60_000, 4 * 60 * 60_000] as const

/**
 * The line between a throttle and a plan's limit: a reset closer than this is a rate per minute or so, one further is
 * a window of the plan. A throttle still refusing this long after it began is taken as the plan's.
 */
export const THROTTLE_OUTLIVES_MS = 5 * 60_000

/** The wait of a plan's `step` (from 1) with no reset: the steps, the last repeating. */
export function cooldownStep(step: number): number {
  return COOLDOWN_STEPS_MS[Math.min(Math.max(step, 1), COOLDOWN_STEPS_MS.length) - 1]!
}

/**
 * Which limit a refusal is. A native word for the plan's limit (`native-limit`: Codex's `usageLimitExceeded`, a usage
 * limit event, OpenCode's quota), the words of a usage limit, or a reset five minutes away or more say the plan's. A
 * bare 429, "rate limited", "too many requests", or a reset sooner than that say a throttle.
 */
export function limitKind(message: string | undefined, now: number, resetsAt?: number, evidence?: ProviderFailureEvidence): LimitKind {
  if (evidence?.kind === "rate-limited" && evidence.source === "native-limit") return "plan"
  if (usageLimitWords(message)) return "plan"
  if (resetsAt !== undefined && resetsAt - now >= THROTTLE_OUTLIVES_MS) return "plan"
  return "throttle"
}

/** The words of a scope or a model id, lowercased: "Gemini 3 Pro · Requests" → ["gemini", "3", "pro"]. Only a scope's group, before " · ", names models. */
function words(text: string): string[] {
  return (text.split(" · ")[0] ?? "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
}

/**
 * Whether a window's `scope` limits `model`: each word of the scope is a word of the model's id ("Opus" limits
 * `claude-opus-4-5`, "GPT-5.3-Codex-Spark" limits `gpt-5.3-codex-spark`). A window with no scope limits every model of
 * the account; a scoped one with no model known limits nothing of it, since a turn on another model has room.
 */
export function scopeCovers(scope: string | undefined, model: string | undefined): boolean {
  if (!scope) return true
  if (!model) return false
  const of = new Set(words(model.split("/").at(-1) ?? model))
  const named = words(scope)
  return named.length > 0 && named.every((word) => of.has(word))
}

/** A live turn's end, as the host's spend watch tells it: whose, how it ended and, failed, whether on a rate limit and with what. */
export interface TurnEnd {
  conversation: string
  status: string
  limited?: boolean
  error?: string
  evidence?: ProviderFailureEvidence
}

/** What a cooldown is about: the whole account, or one model on it. */
export type CooldownScope = "account" | `model:${string}`

/**
 * One account's (or one of its model's) cooldown, as `HarnessAccounts` keeps it for every Thread on the account.
 * `until` is a reset a refusal or a reading named; `next` is when it's tried again (the reset, or the step's end);
 * `step` counts the steps taken without a reset, one per window (`steppedAt` is when the window began).
 */
export interface Cooldown {
  harness: string
  account: string
  scope: CooldownScope
  kind: LimitKind
  since: number
  until?: number
  next: number
  step: number
  steppedAt: number
  /** The last refusal: a reading must be newer to end it. */
  refusedAt: number
  /**
   * What the account's reading said at the last refusal: whether it showed the limit spent, and the resets it named
   * still ahead. A later reading shows room back only against this: below the limit where it showed it spent, or past
   * a reset it named where it showed room it didn't have (a reading that lags the harness's refusal).
   */
  seen?: { spent: boolean; resets: number[] }
  /** The limit it is, as the reading at a refusal named it ("5-hour limit", `spentWindowName`); absent in a build before it. */
  window?: string
}

/** A refusal as a cooldown reads it. */
export interface Refusal {
  harness: string
  account: string
  scope: CooldownScope
  kind: LimitKind
  at: number
  resetsAt?: number
  seen?: Cooldown["seen"]
  window?: string
}

/**
 * The cooldown after `refusal`, from `previous` (undefined: none, or one that ended). A known reset is kept, and only
 * a later one replaces it once it has passed; without one, the step goes on one, unless the refusal came inside the
 * current step's window, which already counts it. A throttle never steps: it's tried again on the delivery steps.
 */
export function cooledDown(previous: Cooldown | undefined, refusal: Refusal): Cooldown {
  const { at } = refusal
  // A throttle on an account the plan's limit already holds says nothing new: the plan's wait stands.
  if (refusal.kind === "throttle" && previous?.kind === "plan" && (previous.until ?? previous.next) > at) return previous
  const live = previous && previous.kind === refusal.kind ? previous : undefined
  const reset = refusal.resetsAt !== undefined && refusal.resetsAt > at ? refusal.resetsAt : undefined
  const until = live?.until !== undefined && live.until > at ? live.until : reset !== undefined && (live?.until === undefined || reset > live.until) ? reset : undefined
  const window = refusal.window ?? live?.window
  const base = { harness: refusal.harness, account: refusal.account, scope: refusal.scope, kind: refusal.kind, since: live?.since ?? at, refusedAt: at, ...(refusal.seen && { seen: refusal.seen }), ...(window && { window }) }
  if (until !== undefined) return { ...base, until, next: until, step: live?.step ?? 0, steppedAt: live?.steppedAt ?? at }
  if (refusal.kind === "throttle") return { ...base, next: reset ?? at, step: 0, steppedAt: at }
  // Inside the window of the step already taken, this refusal is that step's: several Threads refused at once are one.
  if (live && live.until === undefined && live.step > 0 && at < live.next) return { ...live, refusedAt: at, ...(refusal.seen && { seen: refusal.seen }), ...(window && { window }) }
  const step = (live?.step ?? 0) + 1
  return { ...base, next: at + cooldownStep(step), step, steppedAt: at }
}

/** Whether `cooldown` still holds at `now`: a plan's until it's tried again or its reset passes. A throttle never takes the account out. */
export function coolingDown(cooldown: Cooldown | undefined, now: number): cooldown is Cooldown {
  return cooldown !== undefined && cooldown.kind === "plan" && (cooldown.until ?? cooldown.next) > now
}

/** How a cooldown reads to the person: out until its reset, or out with the time Mako looks again. */
export type CooldownReading =
  | { state: "out"; until: number }
  | { state: "checking"; next: number }
  | { state: "throttled"; next: number }

export function cooldownReading(cooldown: Cooldown | undefined, now: number): CooldownReading | undefined {
  if (!cooldown) return undefined
  if (cooldown.kind === "throttle") return cooldown.next > now ? { state: "throttled", next: cooldown.next } : undefined
  if (cooldown.until !== undefined) return cooldown.until > now ? { state: "out", until: cooldown.until } : undefined
  return { state: "checking", next: cooldown.next }
}
