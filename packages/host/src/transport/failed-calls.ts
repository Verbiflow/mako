import { hostWarn } from "../base/host-log.js"
import { LOG_FOLD_MS, LogFold } from "../base/log-fold.js"
import { errorMessage, type FailureBoundary } from "../contracts/error-message.js"

/** How long the same failure of the same channel is folded into one line, its repeats counted. */
export const FAILED_CALL_FOLD_MS = LOG_FOLD_MS

/** What a failed call is said with in the host's log: what kind of error it threw, and its first line. */
export interface FailedCallWords {
  error: string
  reason: string
}

/** The kind and first line of what a call threw, as the host's log keeps them. */
export function failedCallWords(failure: FailureBoundary): FailedCallWords {
  const first = errorMessage(failure).split("\n", 1)[0] ?? ""
  return { error: failure.error instanceof Error ? failure.error.name : "thrown", reason: first.length > 300 ? `${first.slice(0, 299)}…` : first }
}

/**
 * What the host answered a call with when it failed, kept in the host's log: the words a window shows (or hides) are
 * the host's, and until now nothing counted them. The same failure of the same channel is said once a minute at most,
 * with how many times it came meanwhile, so a window retrying a broken read doesn't fill the log.
 */
export class FailedCalls {
  readonly #fold: LogFold

  constructor(now: () => number = Date.now) {
    this.#fold = new LogFold(now, FAILED_CALL_FOLD_MS)
  }

  note(channel: string, failure: FailureBoundary): void {
    const words = failedCallWords(failure)
    const said = this.#fold.say(`${channel}\0${words.reason}`)
    if (said) hostWarn("methods", "a call failed", { channel, ...words, ...(said.repeats && { repeats: said.repeats }) })
  }
}
