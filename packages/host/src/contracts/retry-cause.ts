import { z } from "zod"

/**
 * Why a message that didn't reach its harness waits and goes again by itself (`RequestRetry.cause`,
 * `delivery-retry.ts`): its service at capacity or rate-limited, failed on its side, the network dropped, it went quiet
 * starting, another program was seen with its session open, Mako couldn't yet confirm the session it reopened was the
one it saved (`verifying`), or this Mac's keychain couldn't be read for its sign-in (locked, or a keychain dialog left
open). Each clears without anyone doing anything.
 */
export const RETRY_CAUSES = ["rate-limited", "provider-unavailable", "network", "launch-stalled", "busy", "keychain", "verifying"] as const
export type RetryCause = (typeof RETRY_CAUSES)[number]

/**
 * Causes older builds don't know, each saved as one they read, with the exact one beside it (`exactCause`), as
 * failure kinds are (`savedFailure`): an older build's schema has no `keychain`, and a row it can't read is a
 * conversation it can't open. It waits the message out as a start that went quiet, which also goes again by itself.
 */
const NEWER_CAUSES = ["keychain", "verifying"] as const satisfies readonly RetryCause[]
type NewerCause = (typeof NEWER_CAUSES)[number]
const OLDER_CAUSE_READING = { keychain: "launch-stalled", verifying: "launch-stalled" } as const satisfies Record<NewerCause, Exclude<RetryCause, NewerCause>>
const newerCause = (cause: string): cause is NewerCause => NEWER_CAUSES.some((newer) => newer === cause)

/** The causes older builds don't know, as they're written in JSON: text without one needs no walk (`olderReadable`). */
export const NEWER_CAUSE_TEXT = NEWER_CAUSES.map((cause) => `"cause":${JSON.stringify(cause)}`)

/** A cause as a journal row or another device's build keeps it: a newer one as the one every build reads, the exact one beside it. */
export function savedCause(cause: RetryCause): { cause: RetryCause; exactCause?: NewerCause } {
  return newerCause(cause) ? { cause: OLDER_CAUSE_READING[cause], exactCause: cause } : { cause }
}

/** A saved cause read back: its exact one when this build knows it, else the one every build reads. */
export function readCause(cause: RetryCause, exactCause: string | undefined): RetryCause {
  return RETRY_CAUSES.find((known) => known === exactCause) ?? cause
}

/** A retry as a journal row keeps it (`savedCause`). */
export function savedRetry<Retry extends { cause: RetryCause }>(retry: Retry): Omit<Retry, "cause"> & { cause: RetryCause; exactCause?: NewerCause } {
  return { ...retry, ...savedCause(retry.cause) }
}

/** A saved retry with its exact cause back (`readCause`), `exactCause` gone. */
export function readRetry<Retry extends { cause: RetryCause; exactCause?: string | undefined }>({ exactCause, ...retry }: Retry): Omit<Retry, "exactCause"> {
  return { ...retry, cause: readCause(retry.cause, exactCause) }
}

/** An object revived from JSON that is a retry with a cause older builds don't know (`olderReadable`). */
export const NewerRetrySchema = z.lazy(() => z.looseObject({ cause: z.enum(NEWER_CAUSES), attempt: z.number(), since: z.number(), exactCause: z.undefined().optional() }))
/** An object revived from JSON that is a retry sent with its exact cause beside the one every build reads (`exactReadable`). */
export const SentRetrySchema = z.lazy(() => z.looseObject({ cause: z.enum(RETRY_CAUSES), attempt: z.number(), since: z.number(), exactCause: z.string() }))
