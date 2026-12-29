import { z } from "zod"
import { GATEWAY_CLIENT, MACHINE_CLIENT, accountCall, type SocketCall } from "../base/host-client.js"
import { hostLog } from "../base/host-log.js"
import { SESSION_PROOF_VARIABLE } from "../contracts/agent-tools.js"
import { SESSION_VARIABLE } from "../contracts/thread-identity.js"
import { hostCallReplay } from "../contracts/host-call-policy.js"

/**
 * Who made a host call, as far as the host can tell, for the one line each call that changes something leaves in its
 * log, and for refusing what only a lead may do to a caller that only claims to be one.
 *
 * - `desk`: this computer's socket with no Session named: the app's windows, or a command run as the person.
 * - `session`: a Thread's agent, by the Session its call names. Through the socket it's verified only when the call
 *   carries that Session's proof (`SessionProofs`) and the Session still runs here: anyone on the socket can name any
 *   Session. A call the host's own code makes (a Thread's tools, bound to its conversation) is its own word.
 * - `apex`: an Apex on another device acting through the account for the Fins it placed here.
 * - `device`, `machine`, `account`: through the gateway, as it stamped the call (`gatewayClientId`); the account's
 *   relay of a public API key's run is said as `api key`.
 */
export type Caller =
  | { kind: "desk" }
  | { kind: "session"; session: string; verified: boolean }
  | { kind: "apex"; device: string }
  | { kind: "device"; client: string; device: string }
  | { kind: "machine" }
  | { kind: "account" }

/**
 * What a Session's lead does to it, or an Apex does with its tree: answering for it, stopping it, moving it, settling
 * its report, and an Apex's own acts. An unverified claim can't make these: on 2026-12-08 any shell could name its
 * Apex's Session and stop or answer for that Apex's other Fins.
 */
export const LEAD_ONLY: ReadonlySet<string> = new Set(["mako:agents-answer", "mako:agents-stop", "mako:agents-move", "mako:agents-settle", "mako:apex-act"])

const AgentCallerSchema = z.lazy(() => z.object({ kind: z.literal("agent"), session: z.string().min(1) }).loose())
const ApexCallerSchema = z.lazy(() => z.object({ kind: z.literal("apex"), device: z.string() }).loose())

/** Whether a Session's proof is its own, and whether it still runs here (not archived, not deleted). */
export interface CallerProofs {
  verify(session: string, proof: string | undefined): boolean
  live(session: string): boolean
}

/** Who made a call with `args`, from `client`, through the socket (`socket`, with what it carried) or not. */
export function callerOf(args: readonly unknown[], client: string, socket: SocketCall | undefined, proofs: CallerProofs | undefined): Caller {
  const named = AgentCallerSchema.safeParse(args[0]).data
  if (named) {
    // A table given no proofs (a test's own) takes a claim as every table did before proofs.
    const proved = socket === undefined || proofs === undefined || (proofs.verify(named.session, socket.sessionProof) && proofs.live(named.session))
    return { kind: "session", session: named.session, verified: proved }
  }
  const apex = ApexCallerSchema.safeParse(args[0]).data
  if (apex) return { kind: "apex", device: apex.device }
  if (!client.startsWith(GATEWAY_CLIENT)) return { kind: "desk" }
  if (accountCall(client) !== undefined) return { kind: "account" }
  if (client.startsWith(MACHINE_CLIENT)) return { kind: "machine" }
  const [kind = "client", device = ""] = client.slice(GATEWAY_CLIENT.length).split(":")
  return { kind: "device", client: kind, device }
}

/** A caller in a log line's words: never a proof, never a value. */
export function callerWords(caller: Caller, channel: string): string {
  switch (caller.kind) {
    case "desk": return "desk"
    case "session": return caller.verified ? "session verified" : "session unverified"
    case "apex": return "apex"
    case "device": return caller.client === "web" ? "web" : caller.client === "desktop" ? "desktop" : "device"
    case "machine": return "cloud machine"
    // The account relays a public API key's run as its own call (`mako:api-run-*`).
    case "account": return channel.startsWith("mako:api-run-") ? "api key" : "account"
  }
}

/**
 * Session context and decisions about the account that owns local work stay on this computer's desk.
 */
export const LOCAL_ONLY: ReadonlySet<string> = new Set(["mako:saved-worktree", "mako:project-sync", "mako:project-hints", "mako:project-link", "mako:project-here", "mako:project-mail", "mako:project-staging", "mako:model-trace", "mako:review-sessions", "mako:confirm-sessions", "mako:reading-settings"])

/** Why `caller` may not make this call, or undefined to let it run. */
export function callerRefusal(channel: string, caller: Caller, client: string): string | undefined {
  if (LOCAL_ONLY.has(channel) && caller.kind !== "desk") {
    if (channel === "mako:project-mail") return "Only this computer’s desk can allow project messaging."
    if (channel === "mako:project-here") return "Only this computer’s desk can open a local copy of a project."
    if (channel !== "mako:model-trace") return "Only this computer’s desk can review local Sessions."
    return "What the model saw stays on the computer that runs the session: open this Thread in Mako there to read it."
  }
  if (caller.kind !== "session" || caller.verified || client.startsWith(GATEWAY_CLIENT) || !LEAD_ONLY.has(channel)) return undefined
  return `This call names Session ${caller.session} (${SESSION_VARIABLE}) without its proof (${SESSION_PROOF_VARIABLE}), so it can't do what only that Session may do. Run it from that Thread's own tools or its shell, which carry both.`
}

/**
 * Calls that change only what a window looks at: as many a second as a preview draws
 * or the person moves, each a line would bury the rest, and none is anything anyone asks who did.
 */
const PASSING = /^mako:(control-preview|control-video|screen-view-read|(watch|unwatch)-file|usage-shown|thread-watched)|-(follow|unfollow)$/

/** Whether a call changes something, and so leaves its line: every call but a declared read or a passing one. */
export function callChanges(channel: string): boolean {
  return hostCallReplay(channel) !== "read" && !PASSING.test(channel)
}

/** How a call ended, as its line says it: done, refused by its answer (`{ refused }`) or before it ran, or failed. */
export type CallOutcome = "done" | "refused" | "failed"

/** An answer that refuses, as every door's do (`AgentRefused`, `ApexActResult`'s refusals). */
export const RefusedAnswerSchema = z.lazy(() => z.looseObject({ refused: z.string() }))

/** The one line a call that changes something leaves: its method, its caller and how it ended. */
export function noteCall(channel: string, caller: Caller, outcome: CallOutcome, correlationId: string | undefined): void {
  hostLog("calls", "a call changed something", { method: channel, caller: callerWords(caller, channel), outcome, ...(correlationId && { correlationId }) })
}
