import { z } from "zod"
import { AdmissionRefusedError } from "./host-connection.js"
import type { JsonValue } from "./json.js"
import { decodeRuntimeArgs } from "./runtime.js"
import { decodeRuntimeValue, type EncodedValue } from "./runtime-value.js"

/**
 * A message or a steer whose answer was lost on its way, sent again by the host that sent it once the link is back
 * (`mako:live-resend`). Only the host process the first went to may take it: that one holds every message and steer
 * it took, in memory, and answers a repeat of one by its id as it answered the first (`LiveConversations.submit`,
 * `LiveActions.submit`). Any other host refuses it unread, as `unproven`: a cloud machine restored from a save, a
 * host started again, or one the Thread moved to may lack the first's receipt, so taking it could apply it twice.
 * The sender then follows the first by its receipt, as it did before (`receiptOnlyOnLoss`).
 *
 * `epoch`: the host's `LiveConversations.epoch` the sender knew before the first went, which a new process draws anew.
 */
export const resentOnLoss: ReadonlySet<string> = new Set(["mako:live-prompt", "mako:live-action"])
export type ResentChannel = "mako:live-prompt" | "mako:live-action"
/** The first call's arguments as a call carries them (`runtimeArgs`), so one it left out stays out. */
export type ResentArgument = { kind: "absent" } | { kind: "value"; value: JsonValue }

export const LiveResentSchema = z.lazy(() => z.discriminatedUnion("kind", [
  /** The host took it, or had: what it answers the call with. */
  z.object({ kind: z.literal("taken"), value: z.unknown() }),
  /** The host refused it before taking it, and why: the first never reached it either. */
  z.object({ kind: z.literal("refused"), reason: z.string() }),
  /** Another host than the one the first went to: it can't say the first never reached a host before it. */
  z.object({ kind: z.literal("unproven") }),
]))
export type LiveResent = z.infer<typeof LiveResentSchema>

/**
 * The owner's side: `own`, its `LiveConversations.epoch`. A resend for another process, or whose arguments name another
 * conversation than it, is unproven, unread; one for this process goes in as the first did (`call`, the sender's own
 * call, checked as that), and a refusal before it was taken says why. `call` answers undefined for a conversation
 * another host owns by the time it's routed: unproven too. A refusal is the first's word only where the owner holds
 * nothing under its id (`took`): one it took can still be refused now (a rewind under way, or taken as a steer), and
 * that refusal says nothing of the first, so it's unproven and the sender reads its receipt.
 */
export async function takeResent(own: string, id: string, epoch: string, carried: ResentArgument[], call: (args: unknown[]) => Promise<EncodedValue | undefined>,
  took: (requestId: string) => boolean): Promise<LiveResent> {
  const args = decodeRuntimeArgs(carried)
  if (epoch !== own || args[0] !== id) return { kind: "unproven" }
  try {
    const value = await call(args)
    return value === undefined ? { kind: "unproven" } : { kind: "taken", value: decodeRuntimeValue(value) }
  } catch (error) {
    if (!(error instanceof AdmissionRefusedError)) throw error
    return ResentIdsSchema.parse(args[1]).some(took) ? { kind: "unproven" } : { kind: "refused", reason: error.message }
  }
}

/**
 * The ids a resent message or steer is kept under, from its second argument: a message's request id; a steer's own, and
 * the message it may become. The call already checked them, so anything else names none.
 */
const ResentIdsSchema = z.lazy(() => z.union([
  z.string().transform((id) => [id]),
  z.object({ id: z.string(), requestId: z.string().optional() }).transform(({ id, requestId }) => requestId === undefined ? [id] : [id, requestId]),
]).catch([]))
