import type { InstructionBlock } from "../contracts/mako-layer.js"
import { HostFailureError } from "../contracts/provider-failure.js"
import { errorMessage, type FailureBoundary } from "../base/error-message.js"
import type { UUID } from "node:crypto"
import type { PromptDeliveryEvidence } from "../contracts/prompt-delivery.js"

/** One Mako operation and one durably recorded attempt; not a native deduplication guarantee. */
export interface PromptDispatch {
  operationId: string
  attemptId: UUID
  /** What Mako shows for the prompt, where the harness is sent other words (a review's, a goal's, Mako's notes); its stream keeps both. */
  shown?: string
  /**
   * When Mako drew the prompt, where it drew it now: before what the harness
   * says while the prompt is prepared and sent, which the view draws after it.
   */
  shownAt?: number
  /** Current blocks for a native per-turn instruction slot. Never journaled as message text. */
  turnInstructions?: readonly InstructionBlock[]
  /** Records what became of the attempt. `submitted` is the handoff, and throws when it's refused (`handOff`). */
  report(evidence: Exclude<PromptDeliveryEvidence, { kind: "prepared" }>): void
}

/**
 * A harness at work on a turn when a message reached it: one it started itself (a notice of background work, say)
 * between the host's look and the send. Thrown before anything is sent, so the message waits for that turn and goes
 * after it, whatever the session reads by the time the refusal is handled: such a turn can end at once.
 */
export class TurnInProgressError extends HostFailureError {
  constructor(harness: string) {
    super("unknown", `${harness} is already working`)
    this.name = "TurnInProgressError"
  }
}

/**
 * The handoff refused (`handOff`): nothing was sent. `stopped`: a Stop reached the message while it was prepared.
 * `superseded`: a newer attempt or owner has the conversation. `unsaved`: the journal couldn't record it as sent.
 * `withdrawn`: a message Mako sent by itself no longer holds, as what made it says (`ConversationChildren.admits`).
 */
export class HandoffRefused extends HostFailureError {
  /** `refold`: a note it was to carry no longer holds, so it goes again, worked out without that note. */
  readonly why: "stopped" | "superseded" | "unsaved" | "withdrawn" | "refold"
  constructor(why: HandoffRefused["why"], options?: ErrorOptions) {
    super("unknown", why === "stopped" ? "Stopped before it was sent" : why === "superseded" ? "Another send of this conversation took its place" : why === "withdrawn" ? "What it was sent for no longer holds" : why === "refold" ? "A note it was to carry no longer holds, so it goes again without it" : "Mako couldn't save this message as sent, so it wasn't sent", options)
    this.name = "HandoffRefused"
    this.why = why
  }
}

/**
 * A driver's last step before its transport call, in the same synchronous step as that call and ahead of any change
 * of its own: the attempt is written as submitted, and only once that write holds and the attempt is still Mako's to
 * send does the driver go on. Otherwise it throws `HandoffRefused` with nothing sent, the attempt refused, so a
 * journal that still reads `prepared` proves the harness never had it (`PromptDelivery.gated`).
 */
export function handOff(dispatch: PromptDispatch, evidence: Extract<PromptDeliveryEvidence, { kind: "submitted" }>): void {
  preparePrompt(dispatch, () => dispatch.report(evidence))
}

/** Only preparation before the native send can prove that no input was delivered. */
export function preparePrompt<Value>(
  dispatch: PromptDispatch,
  prepare: () => Value
): Value {
  try {
    return prepare()
  } catch (error) {
    return refusePrompt(dispatch, { error })
  }
}

/** Keep asynchronous input/settings preparation separate from the final synchronous send guard. */
export async function preparePromptAsync<Value>(
  dispatch: PromptDispatch,
  prepare: () => Promise<Value>
): Promise<Value> {
  try {
    return await prepare()
  } catch (error) {
    return refusePrompt(dispatch, { error })
  }
}

function refusePrompt(
  dispatch: PromptDispatch,
  boundary: FailureBoundary
): never {
  dispatch.report({
    kind: "not-accepted",
    source: "preflight",
    reason: errorMessage(boundary),
  })
  throw boundary.error
}
