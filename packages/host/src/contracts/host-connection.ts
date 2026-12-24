import type { FailureBoundary } from "./error-message.js"

/**
 * One wording for "the shared host went away mid-call".
 *
 * The host says it when it closes with requests still pending, the client says
 * it when the socket drops under a call, and the renderer matches on it so a
 * refresh that failed for this reason rides the reconnect banner instead of
 * raising a second alarm. Kept free of imports so both sides can share it.
 */
/** The host closed with this call already dispatched; its outcome is unknown. */
export const HOST_RESTARTING_CODE = "host-restarting"
/** The call reached a host that had already begun closing; nothing ran. */
export const HOST_CLOSED_CODE = "host-closed"
export const HOST_RECONNECTING_MESSAGE =
  "The connection to Mako's shared host was interrupted. This window reconnects on its own."
export const HOST_CALL_UNCONFIRMED_MESSAGE = `${HOST_RECONNECTING_MESSAGE} The last action was not confirmed; check its result before repeating it.`
/**
 * The same, for a cloud Thread: what was asked hasn't reached it yet, and goes on by itself. The person reads it only
 * where a toast is the answer (a stop, a mode); a message or a start keeps waiting quietly, as on a reconnect.
 */
export const CLOUD_RECONNECTING_MESSAGE = "Reconnecting to this cloud Thread. It carries on by itself."
export const CLOUD_CALL_UNCONFIRMED_MESSAGE = `${CLOUD_RECONNECTING_MESSAGE} Check that your last action went through before repeating it.`
/**
 * The reconnect banner. Messages and agent commands carry ids the host
 * settles once, so a client re-issues them when the host is back; a commit, a
 * push or shell input has no such receipt and is left to the user.
 */
export const HOST_OUTAGE_MESSAGE =
  "Reconnecting to the shared Mako host. Messages and agent commands sent meanwhile are delivered once it is back; commits, pushes and shell input are not repeated."

/** The parent can supply the missing Session identity once its device is back. */
export const FIN_SESSION_UNAVAILABLE = "This device has no verified copy of this Fin yet."

export function isHostReconnectingError(error: Error): boolean {
  const issue = hostInterruption(error)
  if (issue) return issue.interruption !== "timeout"
  return error.message.includes(HOST_RECONNECTING_MESSAGE) || error.message.includes(CLOUD_RECONNECTING_MESSAGE) ||
    // An older owning host or Electron IPC may still supply the old wording.
    error.message.includes("Mako's shared host is restarting. This window reconnects on its own.")
}

/** Delivery state survives forwarding; a peer outage does not disconnect the UI's own host. */
export class RuntimeDisconnectedError extends Error {
  readonly code = "host-disconnected"
  readonly unconfirmed: boolean
  readonly conversationId?: string
  /** `message`: what the person reads, where the host that didn't answer isn't this Mac's (a cloud Thread's). */
  constructor(unconfirmed: boolean, conversationId?: string, message?: string) {
    super(message ?? (unconfirmed ? HOST_CALL_UNCONFIRMED_MESSAGE : HOST_RECONNECTING_MESSAGE))
    this.name = "RuntimeDisconnectedError"
    this.unconfirmed = unconfirmed
    this.conversationId = conversationId
  }
}

const HOST_CALL_SLOW_MESSAGE = "Mako's shared host is busy and didn't answer in time. Try again in a moment."
export const HOST_CALL_SLOW_UNCONFIRMED_MESSAGE =
  "Mako's shared host is busy and hasn't answered yet. The last action was not confirmed; check its result before repeating it."

/**
 * A call the host took but didn't answer before its deadline. The host is slow, not gone: whether it is still there
 * is the event stream's to say, so this never raises the reconnect banner and is never repeated by itself.
 * `unconfirmed`: a mutation whose outcome is unknown.
 */
export class HostCallTimeoutError extends Error {
  readonly code = "host-call-timeout"
  readonly unconfirmed: boolean
  constructor(unconfirmed: boolean) {
    super(unconfirmed ? HOST_CALL_SLOW_UNCONFIRMED_MESSAGE : HOST_CALL_SLOW_MESSAGE)
    this.name = "HostCallTimeoutError"
    this.unconfirmed = unconfirmed
  }
}

/**
 * The host a call was for isn't connected: another device's runtime that's off or asleep, as the cloud says when it
 * refuses the call unapplied (`owner-unavailable`). A disconnect like any other to whoever doesn't ask; a reader that
 * can answer from elsewhere (the account's copy of a Session) tells it from its own connection's loss.
 */
export class OwnerUnavailableError extends RuntimeDisconnectedError {
  constructor(unconfirmed: boolean, conversationId?: string, message?: string) {
    super(unconfirmed, conversationId, message)
    this.name = "OwnerUnavailableError"
  }
}

/** A business rule rejected this particular input before admission. An unexpected handler error cannot say that. */
export class AdmissionRefusedError extends Error {}

export const PEER_WORKSPACE_CHANGED = "The remote workspace changed. Reopen the Thread from the sidebar."
export const PEER_FILES_DENIED = "Check file access in Settings → Devices on the computer running this Thread."
/**
 * The owner won't save this worktree for another device while the Thread stays where it is: it shares its worktree,
 * or the checkout is not one a copy can carry. Asking again changes nothing until the placement does, so a device
 * holds the answer. Older owners send `PEER_WORKSPACE_CHANGED` instead, and older devices just try again later.
 */
export const PEER_COPY_REFUSED = "This Thread's worktree can't be saved on another device where it is now."

/**
 * A read of another device's conversation refused because this computer couldn't read the account's list again after
 * it missed an update (a repair). The host names the conversation to its windows once a read of the list completes
 * (`live-listed` with `ownerBack`), and a window asks again then what it was refused this way, and nothing else.
 */
export const UNREPAIRED_READ = "This computer couldn't read the account's Threads again after it missed an update, so it can't confirm this Session yet. Open it again once it's connected."

/** Whether `message` is the refusal `UNREPAIRED_READ`, as it reaches a window (after Electron's own words, if any). */
export function unrepairedRead(message: string): boolean {
  return message.endsWith(UNREPAIRED_READ)
}

/** Older owners and Electron return just the refusal sentence. Never infer a loss of sharing from a timeout. */
export const PEER_REFUSALS = {
  sharing: "This conversation is no longer shared by this device.",
  placement: "The devices disagree about where this conversation runs.",
}

export type PeerRefusal = keyof typeof PEER_REFUSALS

export function peerReadRefusal(message: string): PeerRefusal | undefined {
  if (message.endsWith(PEER_REFUSALS.sharing)) return "sharing"
  if (message.endsWith(PEER_REFUSALS.placement) ||
      message.endsWith("This conversation moved. Open it again from its Thread.")) return "placement"
}

/** A cloud Thread needs explicit recovery. This is neither a sleeping device nor a transient disconnect. */
export class CloudRecoveryError extends Error {
  readonly interruption = "held"
  readonly unconfirmed: boolean
  readonly conversationId?: string
  constructor(unconfirmed: boolean, conversationId?: string) {
    super(unconfirmed ? "This cloud Thread needs recovery. The last action wasn’t confirmed." : "This cloud Thread needs recovery.")
    this.unconfirmed = unconfirmed
    this.conversationId = conversationId
  }
}

export type RecoveryHold = Pick<CloudRecoveryError, "interruption" | "unconfirmed" | "message">

/** Context isolation strips custom properties from Error. The preload rejects with the same fields as data. */
export function recoveryHold({ error }: FailureBoundary): CloudRecoveryError | undefined {
  if (error instanceof CloudRecoveryError) return error
  if (error instanceof Object && "interruption" in error && error.interruption === "held" &&
      "unconfirmed" in error && (error.unconfirmed === true || error.unconfirmed === false))
    return new CloudRecoveryError(error.unconfirmed)
  return undefined
}

/** The desktop passes a failed call as data. Throwing it across IPC would lose delivery state and print the
 * class name. The isolated page receives only Error.message, so each pair has a distinct, complete sentence. */
export type HostInterruption = { interruption: "timeout" | "host" | "device" | "cloud"; unconfirmed: boolean }

const words = {
  timeout: [HOST_CALL_SLOW_MESSAGE, HOST_CALL_SLOW_UNCONFIRMED_MESSAGE],
  host: [HOST_RECONNECTING_MESSAGE, HOST_CALL_UNCONFIRMED_MESSAGE],
  device: ["The device running this Thread is offline.", "The device running this Thread didn't confirm the last action. Check its result before repeating it."],
  cloud: [CLOUD_RECONNECTING_MESSAGE, CLOUD_CALL_UNCONFIRMED_MESSAGE],
} as const

export function interruptionWords({ interruption, unconfirmed }: HostInterruption): string {
  return words[interruption][unconfirmed ? 1 : 0]
}

export function hostInterruption(error: Error): HostInterruption | undefined {
  if (error instanceof HostCallTimeoutError) return { interruption: "timeout", unconfirmed: error.unconfirmed }
  if (error instanceof OwnerUnavailableError) return { interruption: "device", unconfirmed: error.unconfirmed }
  if (error instanceof RuntimeDisconnectedError)
    return { interruption: error.message.startsWith(CLOUD_RECONNECTING_MESSAGE) ? "cloud" : "host", unconfirmed: error.unconfirmed }
  if (!(error instanceof Error)) return undefined
  const message = error.message.replace(/^(?:HostCallTimeoutError|OwnerUnavailableError|RuntimeDisconnectedError): /, "")
  for (const interruption of ["host", "cloud", "device", "timeout"] as const) {
    const index = words[interruption].findIndex(word => word === message)
    if (index !== -1) return { interruption, unconfirmed: index === 1 }
  }
  return undefined
}

/** Only known connection failures of encoded calls take this route. Handler refusals keep their own errors. */
export function interruptedAnswer(error: Error): HostInterruption | RecoveryHold {
  if (error instanceof CloudRecoveryError)
    return { interruption: "held", unconfirmed: error.unconfirmed, message: error.message }
  const issue = hostInterruption(error)
  if (issue) return issue
  throw error
}
