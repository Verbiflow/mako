import { hostWarn } from "../base/host-log.js"
import { LOG_FOLD_MS, LogFold } from "../base/log-fold.js"
import { AdmissionRefusedError, CloudRecoveryError, HostCallTimeoutError, OwnerUnavailableError, RuntimeDisconnectedError } from "../contracts/host-connection.js"
import type { FailureBoundary } from "../contracts/error-message.js"

/** How long the same failure of the same channel is folded into one line, its repeats counted. */
export const FAILED_CALL_FOLD_MS = LOG_FOLD_MS

/** Failure messages and error names can contain arguments supplied by a remote caller. */
export function failedCallWords({ error }: FailureBoundary) {
  if (error instanceof CloudRecoveryError) return { reason: "recovery", unconfirmed: error.unconfirmed }
  if (error instanceof HostCallTimeoutError) return { reason: "timeout", unconfirmed: error.unconfirmed }
  if (error instanceof RuntimeDisconnectedError)
    return { reason: error instanceof OwnerUnavailableError ? "owner-unavailable" : "disconnected", unconfirmed: error.unconfirmed }
  return { reason: error instanceof AdmissionRefusedError ? "refused" : "failed" }
}

/** A retrying window leaves one line per kind of failure, with its repeats counted. */
export class FailedCalls {
  readonly #fold: LogFold

  constructor(now: () => number = Date.now) {
    this.#fold = new LogFold(now, FAILED_CALL_FOLD_MS)
  }

  note(channel: string, failure: FailureBoundary): void {
    const words = failedCallWords(failure)
    const said = this.#fold.say(`${channel}\0${words.reason}\0${words.unconfirmed}`)
    if (said) hostWarn("methods", "a call failed", { channel, ...words, ...(said.repeats && { repeats: said.repeats }) })
  }
}
