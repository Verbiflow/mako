import type { FailureBoundary } from "../contracts/error-message.js"

/**
 * How a call to the cloud failed, for a caller that decides what may cure it: `unreachable` (no answer, or none in
 * time) can be cured by the link answering again; `refused` (a 4xx) and `failed` (a 5xx) by the cloud changing; and
 * `unreadable` (an answer this build can't read) only by the cloud or this build changing.
 */
export type CloudFailure = "unreachable" | "refused" | "failed" | "unreadable"

export class CloudAccountError extends Error {
  readonly failure: CloudFailure

  constructor(message: string, failure: CloudFailure = "refused") {
    super(message)
    this.name = "CloudAccountError"
    this.failure = failure
  }
}

/** The kind of a call's failure. Anything else a call throws, such as a network's error, came with no answer. */
export function cloudFailure({ error }: FailureBoundary): CloudFailure {
  return error instanceof CloudAccountError ? error.failure : "unreachable"
}
