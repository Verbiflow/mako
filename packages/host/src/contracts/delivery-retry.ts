import type { ProviderFailureEvidence } from "./provider-failure-evidence.js"
import type { LiveRequest } from "./live-conversations.js"
import { resetWords } from "./account-usage.js"
import { limitReset } from "./limit-reset.js"
import { cooldownStep, limitKind, THROTTLE_OUTLIVES_MS, type LimitKind } from "./limit-cooldown.js"
import { permanentFailure, type ProviderFailureKind } from "./provider-failure.js"
import { nativeVerificationPending } from "./native-verification-message.js"

import type { RetryCause } from "./retry-cause.js"
import { localWords } from "@mako/protocol/computer-words"
export type { RetryCause } from "./retry-cause.js"

/** A held message's next attempt (`LiveRequest.retry`): when, which one, since when it has waited, and why. */
export interface RequestRetry {
  at: number
  attempt: number
  since: number
  cause: RetryCause
  /** The harness's own words for the last failure, for Details. */
  reason: string
  /** When its usage limit says it resets: it goes then, not on the steps, however many days off that is. */
  until?: number
  /**
   * A rate limit's kind (`limitKind`): a plan's waits for its reset, or steps back on `COOLDOWN_STEPS_MS` with none,
   * and never gives up; a throttle goes on the delivery steps until it outlives `THROTTLE_OUTLIVES_MS`, then is the
   * plan's. Absent on an older build's row, which reads as the plan's.
   */
  limit?: LimitKind
  /** The plan's steps taken with no reset, from 1 (`cooldownStep`). */
  step?: number
  /**
   * The person's own time from the limit card's Wait menu ("in 1 hour", "tomorrow morning"): it goes then, and nothing
   * sends it sooner, not an early reset (`roomBack`) nor a refusal's next attempt, only their own Try now. `planned` is
   * Mako's time it replaced, which choosing "at the reset" puts back (`retimed`).
   */
  chosen?: number
  planned?: number
}

/**
 * `retry` with the person's choice of when it goes (`LimitWaitUntil`): at `at`, never before a reset its limit named
 * (as a queued message's "at" edit, `QueuedPromptEdit`), and never sooner than chosen, replacing any choice before it;
 * or at the reset, Mako's own time again (the one the first choice replaced, or the reset with its margin).
 */
export function retimed(retry: RequestRetry, until: { kind: "reset" } | { kind: "at"; at: number }, now: number): RequestRetry {
  const own: RequestRetry = { ...retry }
  delete own.chosen
  delete own.planned
  const mako = retry.planned ?? retry.at
  const reset = retry.until !== undefined && retry.until > now ? retry.until + RESET_MARGIN_MS : undefined
  if (until.kind === "reset") return { ...own, at: reset ?? mako }
  const at = Math.max(until.at, reset ?? 0)
  return { ...own, at, chosen: at, planned: mako }
}

/** The waits between attempts, the last repeating: a limit that names no reset is tried every ten minutes until it clears. */
export const RETRY_STEPS_MS = [10_000, 30_000, 60_000, 120_000, 300_000, 600_000] as const

/**
 * The waits for a keychain that couldn't be read, the last repeating: a minute at most, so a message goes within about
 * one once the keychain reads again. Polling is what tells: macOS posts no unlock a host process can hear without
 * native code, and the dialog that held the keychain on 2026-12-11 had no unlock to post. Each attempt costs one
 * `security` read, shared by every conversation waiting on the same sign-in (`CredentialRevisions`).
 */
export const KEYCHAIN_STEPS_MS = [10_000, 30_000, 60_000] as const

/**
 * The waits for a session another program was seen holding, the last repeating: that holder is usually a harness
 * process closing as the person moves back to Mako, and once Mako waits for its own process to close before it looks
 * (`ownProcessesClosed`), what it sees is never its own. Ten seconds first held every such message a full step after the
 * holder had let go (18 holds on one Mac, nearly all clearing at exactly the first retry).
 */
export const BUSY_STEPS_MS = [2_000, 5_000, 10_000, 30_000, 60_000] as const

/**
 * The waits for a reopened session Mako couldn't confirm yet (`NativeVerificationPendingError`), the last repeating: the
 * evidence it waits for (the turn a crash cut, the context the runtime reports) is read again in seconds, and minutes
 * between reads held messages for up to 41 minutes when nothing was wrong.
 */
export const VERIFYING_STEPS_MS = [2_000, 5_000, 15_000, 30_000, 60_000] as const

/**
 * Whether a retry waits on this host's own reading of a session (who holds it, whether it reopened as saved, whether
 * its start answered), not on something outside it: a restart or the person's Send now reads that again at once rather
 * than keeping its time. An older build put an unanswered ownership check on ten-minute steps, and the build after it
 * kept that time: a Windows PC's message waited nine minutes past an update whose first check answered in 29 ms.
 */
export function readsAgainAtOnce(cause: RetryCause): boolean {
  return cause === "busy" || cause === "verifying" || cause === "launch-stalled"
}

const STEPS_MS = {
  "rate-limited": RETRY_STEPS_MS,
  "provider-unavailable": RETRY_STEPS_MS,
  network: RETRY_STEPS_MS,
  "launch-stalled": RETRY_STEPS_MS,
  busy: BUSY_STEPS_MS,
  keychain: KEYCHAIN_STEPS_MS,
  verifying: VERIFYING_STEPS_MS,
} as const satisfies Record<RetryCause, readonly number[]>

/**
 * How long each cause is waited out before Mako stops and the message fails with its card. A plan's limit is never
 * given up on: it lifts at its reset, and until then the message waits with the person's one-click ways on above the
 * composer (a throttle outliving its few minutes becomes the plan's, `THROTTLE_OUTLIVES_MS`). A service, a network or
 * a start that stays broken an hour is something the person should hear about; a session open elsewhere for half an
 * hour is theirs, not a passing hold.
 */
export const GIVE_UP_MS = {
  "rate-limited": Number.POSITIVE_INFINITY,
  "provider-unavailable": 60 * 60_000,
  network: 60 * 60_000,
  "launch-stalled": 60 * 60_000,
  busy: 30 * 60_000,
  verifying: 60 * 60_000,
  // A Mac locked overnight unlocks in the morning: its Fins carry on then, however long that is.
  keychain: Number.POSITIVE_INFINITY,
} as const satisfies Record<RetryCause, number>

/** The cause a failure is waited out for, or undefined when it's one the person must act on. */
export function retryCause(kind: ProviderFailureKind, busy: boolean): RetryCause | undefined {
  if (busy) return "busy"
  switch (kind) {
    case "rate-limited":
    case "provider-unavailable":
    case "network":
    case "launch-stalled":
      return kind
    case "keychain-locked":
      return "keychain"
    default:
      return undefined
  }
}

/**
 * The cause a failure in `message` is waited out for: none when anything in it is a cause the person must fix,
 * whatever transient words wrap it (`permanentFailure`: "API error: 400 … unknown model" is a setting, not an outage).
 */
export function transientCause(message: string, kind: ProviderFailureKind, busy: boolean, evidence?: ProviderFailureEvidence): RetryCause | undefined {
  if (busy) return "busy"
  if (nativeVerificationPending(message)) return "verifying"
  if (evidence?.kind === kind && evidence.source !== "provider-text") return retryCause(kind, false)
  return permanentFailure(message) ? undefined : retryCause(kind, false)
}

/** Past a limit's reset by this much: its clock is the harness's, and the first try after it shouldn't race it. */
export const RESET_MARGIN_MS = 30_000

/**
 * The attempt after `previous` for `cause`, or undefined when Mako stops waiting (`GIVE_UP_MS`) and the message fails.
 * A limit whose words say when it resets (`limitReset`) goes once, then, rather than knocking until it does. That reset
 * is read once and stands while it's ahead: words such as "Try again in 3 hours" read later every time, so reading
 * them again before it would renew it forever, and a wait already set is never shortened. Refused again once it has
 * passed, a fresh refusal's later reset is waited for in turn. A plan's limit with no reset steps back on
 * `COOLDOWN_STEPS_MS`; a throttle (`limitKind`) goes on the delivery steps until it outlives its few minutes.
 * `evidence`: the refusal's own (a native word for a plan's limit says it's the plan's whatever its text).
 */
export function nextRetry(previous: RequestRetry | undefined, cause: RetryCause, reason: string, now: number, resetsAt?: number, evidence?: ProviderFailureEvidence): RequestRetry | undefined {
  const since = previous?.since ?? now
  const kept = previous?.until
  const fresh = cause === "rate-limited" ? resetsAt ?? limitReset(reason, now) : undefined
  const reset = kept !== undefined && (kept > now || fresh === undefined || fresh <= kept) ? kept : fresh
  // A throttle is timed from its own first refusal, not from an outage before it.
  const limit = cause === "rate-limited" ? retryLimit(previous, reason, now, previous?.cause === "rate-limited" ? since : now, fresh, evidence) : undefined
  if (limit !== "plan" && now - (reset ?? since) >= GIVE_UP_MS[cause]) return undefined
  const attempt = (previous?.attempt ?? 0) + 1
  // The plan's steps count only waits with no reset ahead: one for a reset doesn't use a step up.
  const stepped = previous?.cause === "rate-limited" && previous.limit !== "throttle" ? previous.step ?? 0 : 0
  const planStep = limit !== "plan" ? undefined : reset !== undefined && reset > now ? (stepped || undefined) : stepped + 1
  const steps = STEPS_MS[cause]
  const wait = limit === "plan" ? cooldownStep(planStep ?? 1) : steps[Math.min(attempt, steps.length) - 1]!
  const at = cause === "rate-limited" && reset !== undefined && reset > now ? reset + RESET_MARGIN_MS : now + wait
  // A time the person chose that's still ahead stands: their Try now went sooner, and was refused.
  const chosen = previous?.chosen !== undefined && previous.chosen > now ? previous.chosen : undefined
  return {
    at: chosen !== undefined ? Math.max(at, chosen) : at,
    ...(chosen !== undefined && { chosen, planned: at }),
    attempt, since, cause, reason: reason.slice(0, 2_000),
    ...(reset !== undefined && { until: reset }),
    ...(limit && { limit }),
    ...(planStep !== undefined && { step: planStep }),
  }
}

/** A rate limit's kind for its next attempt: a plan's stays the plan's, and a throttle that has outlived its few minutes becomes one. */
function retryLimit(previous: RequestRetry | undefined, reason: string, now: number, since: number, resetsAt: number | undefined, evidence: ProviderFailureEvidence | undefined): LimitKind {
  // An older build's row says no kind: it was waited out as a limit, and goes on as the plan's.
  if (previous?.cause === "rate-limited" && previous.limit !== "throttle") return "plan"
  if (now - since >= THROTTLE_OUTLIVES_MS) return "plan"
  return limitKind(reason, now, resetsAt, evidence)
}

/** An ambiguous authentication failure gets a sign-in check once its service retry budget is spent; not proof of sign-out. */
export function failureAfterRetry(kind: ProviderFailureKind, evidence: ProviderFailureEvidence | undefined, retry: RequestRetry | undefined, now: number): ProviderFailureKind {
  return kind === "provider-unavailable" && evidence?.kind === "provider-unavailable" && evidence.source === "unconfirmed-auth" &&
    retry?.cause === "provider-unavailable" && now - retry.since >= GIVE_UP_MS["provider-unavailable"] ? "sign-in-check" : kind
}

/** A digest of Fins' news no model answered: only an answer proves it was heard, and its reports already read as heard. */
export function unheardDigest(request: Pick<LiveRequest, "digest">): boolean {
  return request.digest !== undefined && !request.digest.heard
}

/** What says how one attempt at a digest went, rather than what the digest is. */
const DIGEST_ATTEMPT = ["sentAt", "heard", "resting", "nextTry"] as const

/**
 * What a digest carries to the row that goes on from it: all of it but how this attempt went. Named by what it leaves
 * out, so whatever a digest comes to hold goes on with it.
 */
export function carriedDigest(digest: NonNullable<LiveRequest["digest"]>): NonNullable<LiveRequest["digest"]> {
  const carried = { ...digest }
  for (const field of DIGEST_ATTEMPT) delete carried[field]
  return carried
}

/** How often a resting digest tries by itself: an Apex silent after its limit cleared is what this exists to prevent. */
export const RESTING_TRY_MS = 60 * 60_000

/**
 * `request` where Mako stops retrying: never the reports. An unheard digest rests and goes with the next turn that can
 * run, on any harness; one a limit holds also tries by itself, once an hour for its Thread, since nothing else may come
 * along once the limit clears. Anything else, undefined, fails as ever.
 */
export function resting(request: LiveRequest, cause: RetryCause | undefined, now: number): LiveRequest | undefined {
  if (!unheardDigest(request)) return undefined
  const { digest } = request
  return { ...request, status: "held", retry: undefined, digest: { ...digest!, resting: true, ...(cause === "rate-limited" ? { nextTry: now + RESTING_TRY_MS } : { nextTry: undefined }) } }
}

/**
 * What a failure leaves of `request`, waiting: its next attempt, or a digest at rest. A digest resting stays resting,
 * since a retry from nothing would start the budget again; undefined when it fails.
 */
export function waitsAgain(request: LiveRequest, cause: RetryCause | undefined, reason: string, now: number, resetsAt?: number, evidence?: ProviderFailureEvidence): LiveRequest | undefined {
  const retry = cause && !request.digest?.resting ? nextRetry(request.retry, cause, reason, now, resetsAt, evidence) : undefined
  // An Apex's digest of its Fins' news waits for a limit as long as a limit was ever waited for, then rests: it goes with
  // the next turn that can run, on any harness, and tries by itself hourly (`resting`). A message the person reads
  // waits on, with the one-click ways on above the composer.
  if (retry && unheardDigest(request) && retry.cause === "rate-limited" && now - (retry.until ?? retry.since) >= DIGEST_LIMIT_REST_MS) return resting(request, cause, now)
  return retry ? { ...request, status: "held", retry } : resting(request, cause, now)
}

/** How long a digest of Fins' news waits on a limit before it rests (`waitsAgain`). */
export const DIGEST_LIMIT_REST_MS = 6 * 60 * 60_000

/**
 * The queued messages a failure left, held to go again (`nextRetry`), or
 * undefined when Mako stops waiting for one of them, so they fail together
 * as before.
 */
export function holdForRetry(requests: readonly LiveRequest[], cause: RetryCause, reason: string, now: number, evidence?: ProviderFailureEvidence): LiveRequest[] | undefined {
  const next = new Map<string, LiveRequest>()
  for (const request of requests) {
    if (request.status !== "queued") continue
    const held = waitsAgain(request, cause, reason, now, undefined, evidence)
    if (!held) return undefined
    next.set(request.id, held)
  }
  if (!next.size) return undefined
  return requests.map((request) => next.get(request.id) ?? request)
}

/** Whether `after` holds a message to go again that `before` had queued: the failure between them is waited out. */
export function retriesBegun(before: readonly LiveRequest[], after: readonly LiveRequest[]): boolean {
  const queued = new Set(before.filter((request) => request.status === "queued").map((request) => request.id))
  return after.some((request) => queued.has(request.id) && request.status === "held" && request.retry !== undefined)
}

/** Whether its next attempt is the one its reset was waited for; past that, it goes on the steps, each with its own time. */
export function waitsForReset(retry: Pick<RequestRetry, "at" | "until">): boolean {
  return retry.until !== undefined && retry.at <= retry.until + RESET_MARGIN_MS
}

/** The queue row's line for a message that goes again by itself: what holds it, in the harness's name. */
export function retryWords(retry: Pick<RequestRetry, "cause" | "until" | "limit"> & { reason?: string }, harness: string, now = Date.now()): string {
  switch (retry.cause) {
    case "rate-limited":
      if (retry.until !== undefined && retry.until > now) return `${harness} is at its usage limit until ${resetWords(retry.until, now)}`
      return retry.limit === "throttle" ? `${harness} is rate-limited for a moment` : retry.limit === "plan" ? `${harness} is at its usage limit` : `${harness} is at capacity or its usage limit`
    case "provider-unavailable":
      return `${harness}'s service failed on its side`
    case "network":
      return `the connection to ${harness} dropped`
    case "launch-stalled":
      if (retry.reason && nativeVerificationPending(retry.reason))
        return `Mako couldn’t verify that ${harness} can resume this session`
      return `${harness} went quiet while starting`
    case "busy":
      return `another program has this ${harness} session open`
    case "verifying":
      return `Mako is confirming ${harness} reopened this session as it was saved`
    case "keychain":
      return localWords(`this Mac's keychain is locked or showing a dialog, so ${harness}'s sign-in can't be read yet`)
  }
}

/**
 * A Stop's latch, kept on each request it found waiting or being sent (`LiveRequest.pause`): whatever comes back for
 * one later (a refusal, a retry, a time) leaves it held as the Stop's pause, never to go by itself, until a deliberate
 * resume clears the mark. `requests` itself when nothing changes.
 */
export function latchedByStop(requests: LiveRequest[]): LiveRequest[] {
  const loose = (request: LiveRequest) => request.pause === "stop" && (request.status === "queued" || (request.status === "held" && (request.retry !== undefined || request.wake !== undefined)))
  if (!requests.some(loose)) return requests
  return requests.map((request) => loose(request) ? { ...request, status: "held" as const, retry: undefined, wake: undefined } : request)
}
