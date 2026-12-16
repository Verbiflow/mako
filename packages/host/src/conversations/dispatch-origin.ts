import { createHash } from "node:crypto"
import type { DispatchOrigin } from "../contracts/prompt-delivery.js"
import type { SessionId, ThreadId } from "../contracts/thread-identity.js"
import type { Dependencies } from "./live-runtime.js"

interface SignedInDevice {
  origin: string
  account: string
  device: string
}

export interface DispatchHost {
  kind: DispatchOrigin["kind"]
  system: DispatchOrigin["system"]
  signedIn?: SignedInDevice
}

/** Only comparable within this Session and account. Names and paths can change or collide. */
function deviceRef({ origin, account, device }: SignedInDevice, session: SessionId): string | undefined {
  if (!origin || !account || !device) return undefined
  return createHash("sha256").update(JSON.stringify(["mako-dispatch-device-v1", origin, account, device, session])).digest("hex")
}

/** Read synchronously at handoff. Missing evidence must never keep a prompt from going. */
export function captureDispatchOrigin(
  { threads, dispatchHost }: Pick<Dependencies, "threads" | "dispatchHost">, conversation: string, generation?: number
): DispatchOrigin | undefined {
  if (!threads || !generation || !dispatchHost) return undefined
  try {
    const session = threads.journalPlacement(conversation)?.session
    if (!session) return undefined
    const execution = threads.execution(session)
    if (execution?.state !== "here" || execution.generation !== generation) return undefined
    const { kind, system, signedIn } = dispatchHost()
    const ref = kind === "device" && signedIn && deviceRef(signedIn, session)
    return { session, kind, system, ...ref && { deviceRef: ref } }
  } catch {
    return undefined
  }
}

/** The caller's current identity, sampled again after checking a peer. Never journal this. */
export interface DispatchCaller extends SignedInDevice {
  thread: ThreadId
  session: SessionId
  generation: number
  revision: number
}

export function matchesDispatch(origin: DispatchOrigin, current: SignedInDevice, device: string): boolean {
  return !!origin.deviceRef && deviceRef({ ...current, device }, origin.session) === origin.deviceRef
}
