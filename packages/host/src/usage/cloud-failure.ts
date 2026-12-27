import type { FailureBoundary } from "../contracts/error-message.js"

/**
 * How a call to the cloud failed, for a caller that decides what may cure it:
 * - `unreachable`: no answer, or none in time (a timeout here, or a 408, 504 or a proxy's 522/524 there). Cured by the
 *   cloud answering again.
 * - `busy`: the cloud said to try later (425, 429, 503). Cured the same way.
 * - `failed`: any other 5xx, the cloud's own failure. Cured by its server working again.
 * - `refused`: any other 4xx, a refusal of this request. Cured only by a change: a new link, a sign-in, a relist.
 * - `unreadable`: an answer this build can't read. Cured only by the cloud or this build changing.
 */
export type CloudFailure = "unreachable" | "busy" | "failed" | "refused" | "unreadable"

export class CloudAccountError extends Error {
  readonly failure: CloudFailure
  /** A busy cloud's own word on when to ask again (`Retry-After`), in ms from when it answered. */
  readonly retryAfterMs: number | undefined
  /** The answer's status, for a call the cloud answered. */
  readonly status: number | undefined

  constructor(message: string, failure: CloudFailure = "refused", retryAfterMs?: number, status?: number) {
    super(message)
    this.name = "CloudAccountError"
    this.failure = failure
    this.retryAfterMs = retryAfterMs
    this.status = status
  }
}

/** The account a call was for was signed out or switched while it went: no failure of the cloud's. */
export class SignedOut extends Error {}

const DAY = "(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)"
const MONTH = "(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)"
const TIME = "\\d{2}:\\d{2}:\\d{2}"
/** HTTP's dates (RFC 9110, section 5.6.7): its own form, and the two older ones a recipient still takes. */
const HTTP_DATE = new RegExp(`^(?:${DAY}, \\d{2} ${MONTH} \\d{4} ${TIME} GMT|(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day, \\d{2}-${MONTH}-\\d{2} ${TIME} GMT|${DAY} ${MONTH} [ \\d]\\d ${TIME} \\d{4})$`)
/**
 * When a busy answer says to ask again (RFC 9110, section 10.2.3): whole seconds, or one of HTTP's dates. Anything else
 * is none: a lax reader takes "1.5" or "-1" for a date long past, and asks again at once. A date already past is now.
 * How long a wait to hold to is the caller's to say.
 */
export function retryAfterMs(header: string | null, now = Date.now()): number | undefined {
  if (header === null) return undefined
  const value = header.trim()
  // An older form's date carries no zone: HTTP's are all GMT.
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : HTTP_DATE.test(value) ? Date.parse(value.endsWith("GMT") ? value : `${value} GMT`) - now : Number.NaN
  if (!Number.isFinite(ms)) return undefined
  return Math.max(0, ms)
}

/** A call's failure by its answer's status: transient ones apart, as they cure themselves. */
export function answeredFailure(status: number): CloudFailure {
  if (status === 408 || status === 504 || status === 522 || status === 524) return "unreachable"
  if (status === 425 || status === 429 || status === 503) return "busy"
  return status >= 500 ? "failed" : "refused"
}

/** What a failure of each kind says when the cloud's answer gives no words of its own. */
export const FAILURE_WORDS = {
  unreachable: "The Mako cloud didn't answer in time.",
  busy: "The Mako cloud is busy just now.",
  failed: "The Mako cloud couldn't do that just now.",
  refused: "The Mako cloud refused that.",
  unreadable: "This version of Mako can't read the Mako cloud's answer.",
} satisfies Record<CloudFailure, string>

/**
 * The kind of a call's failure, or undefined for a sign-out or switch while it went. Anything else a call throws, such
 * as a network's error, came with no answer.
 */
export function cloudFailure({ error }: FailureBoundary): CloudFailure | undefined {
  if (error instanceof SignedOut) return undefined
  if (error instanceof CloudAccountError) return error.failure
  // An answer a schema read throws on, as a token's refresh reads its own.
  return error instanceof Error && error.name === "ZodError" ? "unreadable" : "unreachable"
}

/** When a failure's own answer said to ask again, in ms from when it answered; undefined when it didn't say. */
export function failureRetryAfterMs({ error }: FailureBoundary): number | undefined {
  return error instanceof CloudAccountError ? error.retryAfterMs : undefined
}

/**
 * Whether the cloud can't take the request as it's written (a 400), so asking the same again gets the same answer. Any
 * other refusal may be cured from outside it: a sign-in, a plan, a repository's access.
 */
export function malformedForCloud({ error }: FailureBoundary): boolean {
  return error instanceof CloudAccountError && error.status === 400
}
