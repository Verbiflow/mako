import { z } from "zod"
import { problemType, type Actor, type Operation, type Reply, type Target } from "./envelope.js"
import { Payload } from "./payload.js"
import { callDigest } from "./device-trust.js"
import { treeNoticeEdgeKey, treeEdgeNoticeKey, type TreeEdge } from "./tree-notices.js"
import { PROTOCOL_VERSION } from "./version.js"

/**
 * An Apex that runs in the cloud, served as one on a device is (link version 37, `APEX_CLOUD_CONTROL_LINK_VERSION`). A
 * cloud machine has no device's sign-in: it can't read the account's list of Sessions, and it can't call another
 * device's host. So the account does both for it, on the machine's own credential, and nothing more:
 *
 * - **Peers.** The machine reads the account's deliberate Apexes (`machineApexesPath`), the same facts a device reads
 *   from its list (`AccountApexListing`), so the Apex it runs can write to another by name and knows who handles what.
 * - **Its Fins on devices.** The machine posts one of its Apex's operations on a Fin it placed on a device
 *   (`machineFinCallPath`, `ApexFinCall`): a list, a read, a message, an answer or a stop. The account holds it to that
 *   Apex's own tree (`apexFinCallScoped`): the Apex's Session runs on this machine's cloud Thread, as its list has it,
 *   and the account has a record of that Fin, on that device, under that Apex (`TreeEdge`). Anything else is
 *   `forbidden`. It then sends the call to that device's host as one host call (`APEX_FIN_CALL_OP`), under its own actor
 *   for the Apex's Thread, which no device's connection can name, and answers with the host's answer.
 * - **Its Fins in the cloud.** A Fin the machine reserved and started in the cloud (`machineCloudFinsPath`) runs on a
 *   cloud Thread's machine of its own, which the machine places it on, and then asks of, through the account
 *   (`machineCloudFinCallPath`, `ApexCloudFinCall`): what it offers, the start, a start called off, and then the same
 *   list, read, message, answer and stop. The account holds it to a Fin this machine reserved, and to its caller's
 *   Session running here, says where the caller is (its cloud Thread, in the caller and in a start's or a cancel's
 *   `parent`), and sends it as one host call to that Fin's machine (`APEX_CLOUD_FIN_CALL_OP`), under its own actor for
 *   the Apex's Thread, which a cloud machine hears from the account alone.
 * - **Their records.** The machine ends and keeps its Apex's records of Fins (`machineTreeEdgesPath`), as the device
 *   that owned the Session did, on the same rule: only the owner of a record's Apex's Session asks (`decideTreeEdge`).
 *
 * A call is as repeatable as the operation it carries: each is settled on the Fin's device by its own key
 * (`clientKey`, a stop of a stopped Fin stopping nothing), so an answer lost on the way is asked again as it was.
 */

/** Where a cloud machine's host reads the account's deliberate Apexes, on the machine's credential. */
export function machineApexesPath(machine: string): string {
  return `/v1/machines/${encodeURIComponent(machine)}/apexes`
}

/** Where a cloud machine's host posts its Apex's operation on a Fin it placed on a device. */
export function machineFinCallPath(machine: string): string {
  return `/v1/machines/${encodeURIComponent(machine)}/fins`
}

/** Where a cloud machine's host keeps or ends the account's records of its Apex's Fins (a `TreeEdgeAsk`). */
export function machineTreeEdgesPath(machine: string): string {
  return `/v1/machines/${encodeURIComponent(machine)}/tree/edges`
}

/** The most Apexes one answer lists: far past the deliberate Apexes one person keeps. */
export const ACCOUNT_APEXES_LISTED = 256

/**
 * One of the account's deliberate Apexes, as a cloud machine reads it: its Session (mail's address), its Thread, its
 * name and whole description (`ListedApex.description`, else its first line), where it runs (a device by its ID and
 * name, or the cloud), since when that device has been quiet, whether it's at work, and its project folder.
 */
export const AccountApexListingSchema = z.lazy(() => z.object({
  session: z.uuid(),
  thread: z.uuid(),
  name: z.string().min(1).max(200),
  description: z.string().max(1_000).optional(),
  place: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("device"), device: z.uuid(), name: z.string().min(1).max(200).optional() }).strict(),
    z.object({ kind: z.literal("cloud") }).strict(),
  ]),
  quietSince: z.number().int().nonnegative().optional(),
  working: z.boolean().optional(),
  folder: z.string().max(1_024).optional(),
}).strict())
export type AccountApexListing = z.infer<typeof AccountApexListingSchema>

/** The account's answer to a machine's read of its Apexes. */
export const AccountApexesAnswerSchema = z.lazy(() => z.object({ apexes: z.array(AccountApexListingSchema).max(ACCOUNT_APEXES_LISTED) }).strict())
export type AccountApexesAnswer = z.infer<typeof AccountApexesAnswerSchema>

/** The operations a cloud Apex asks of a Fin it placed on a device: the same host calls a device's Apex makes there. */
export const APEX_FIN_CHANNELS = ["mako:agents-list", "mako:agents-read", "mako:agents-send", "mako:agents-answer", "mako:agents-stop"] as const
export const ApexFinChannelSchema = z.enum(APEX_FIN_CHANNELS)
export type ApexFinChannel = z.infer<typeof ApexFinChannelSchema>

/** The most of a call's JSON text: a message's text is at most 4,000 characters, and nothing else in a call is long. */
export const APEX_FIN_CALL_BYTES = 64 * 1024

/**
 * One operation of a cloud Apex on a Fin it placed on a device: the Fin's device and Thread there (`child`, as its
 * Apex's record names it), the host call, and its two arguments as a device's Apex sends them (`ApexCaller`, then the
 * operation's input). The caller names the Apex's Thread and Session, which the account holds to its own list; its
 * `device` is the account's to say (`APEX_CLOUD_CALLER_DEVICE`), never the machine's.
 */
export const ApexFinCallSchema = z.lazy(() => z.object({
  device: z.uuid(),
  child: z.uuid(),
  channel: ApexFinChannelSchema,
  caller: z.looseObject({ kind: z.literal("apex"), thread: z.uuid(), session: z.uuid() }),
  input: z.record(z.string(), z.json()),
}).strict())
export type ApexFinCall = z.infer<typeof ApexFinCallSchema>

/**
 * What the account stamps as a relayed caller's device: the cloud Thread the Apex runs in. A host reads a relayed
 * caller's device as nothing but where it came from: what it may act on is what the account held it to.
 */
export function apexCloudCaller(call: ApexFinCall, cloudThread: string): ApexFinCall["caller"] {
  return { ...call.caller, device: cloudThread }
}

/**
 * Why the account didn't pass a call on, or what became of it: `forbidden`, the call isn't this Apex's on a Fin of its
 * own tree's records; `offline`, the Fin's device isn't connected; `unsupported`, its Mako is from before it took a
 * relayed call; `lost`, it went and no answer came, so whether it was done isn't known (ask again with the same key);
 * `failed`, its host answered with a failure, said in `why`; `invalid` and `too-large`, it isn't a call.
 */
export const ApexFinCallRefusalSchema = z.enum(["forbidden", "offline", "unsupported", "lost", "failed", "invalid", "too-large"])
export type ApexFinCallRefusal = z.infer<typeof ApexFinCallRefusalSchema>

/** The account's answer: the Fin's host's own value, or why not. */
export const ApexFinCallAnswerSchema = z.lazy(() => z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), value: z.json().optional() }).strict(),
  z.object({ ok: z.literal(false), reason: ApexFinCallRefusalSchema, why: z.string().max(2_000).optional() }).strict(),
]))
export type ApexFinCallAnswer = z.infer<typeof ApexFinCallAnswerSchema>

/** Whether a call's JSON text fits the most a call is. */
export function apexFinCallFits(json: string): boolean {
  return new TextEncoder().encode(json).byteLength <= APEX_FIN_CALL_BYTES
}

/**
 * Whether the account passes a call on, from the records it keeps for the caller's Session (`records`, that Session's
 * alone, standing or ending): one names the Fin (`child`), on the call's device, under the caller's Thread and Session.
 * The input must name no other Fin than that one, so a call can't reach a sibling, a Fin of another tree, or one the
 * account has no record of. Whether the caller's Session is the poster's is the account's list's word, read before.
 */
export function apexFinCallScoped(call: ApexFinCall, records: readonly TreeEdge[]): boolean {
  const key = treeNoticeEdgeKey(call.device, { parent: { thread: call.caller.thread, session: call.caller.session }, child: call.child })
  if (!records.some((edge) => treeEdgeNoticeKey(edge) === key)) return false
  const named = [call.input.to, call.input.child].filter((each) => each !== undefined)
  return named.every((each) => each === call.child)
}

/**
 * What a relayed call's digest covers (`@mako/protocol/device-trust`): the Fin, the operation and its input, as both
 * ends read them, so a request signed for one call carries no other.
 */
export function apexFinCallDigest(call: Pick<ApexFinCall, "channel" | "child" | "input">): Promise<string> {
  return callDigest({ channel: call.channel, child: call.child, input: call.input })
}

/** The host call a relayed operation is delivered as: `mako:apex-fin-call`, its one argument the call. */
export const APEX_FIN_CALL_OP = "host.apex-fin-call"

/** A relayed call as the account sends it to the Fin's device: one host call under the account's own actor. */
export function apexFinCallOperation(call: ApexFinCall, options: { id: string; target: Target; actor: Actor; correlationId: string }): Operation {
  return {
    v: PROTOCOL_VERSION,
    id: options.id,
    op: APEX_FIN_CALL_OP,
    target: options.target,
    input: Payload.encoded(JSON.stringify({ args: [{ kind: "value", value: call }] })),
    correlationId: options.correlationId,
    actor: options.actor,
    attempt: 1,
    repeatable: true,
  }
}

/**
 * The Fin's host's reply as the account answers the machine: its value, or why not. A device that isn't connected is
 * `offline`; one whose host has no such call is `unsupported`; a failure the host itself answered (`failed`: its call
 * threw) is `failed`, with the host's own sentence, whatever outcome it was sent with; a failure whose outcome isn't
 * known otherwise (the link or the host went) is `lost`.
 */
export function apexFinCallReply(reply: Reply | undefined): ApexFinCallAnswer {
  if (!reply) return { ok: false, reason: "lost" }
  if (reply.ok) {
    if (reply.value === undefined) return { ok: true }
    try {
      return { ok: true, value: reply.value.decode() }
    } catch {
      return { ok: false, reason: "failed", why: "Its host answered something that isn't JSON." }
    }
  }
  const { outcome, detail, title } = reply.problem
  const type = problemType(reply.problem)
  const why = (detail ?? title).slice(0, 2_000)
  if (type === "owner-unavailable" && outcome === "not-applied") return { ok: false, reason: "offline", why }
  if (type === "not-found") return { ok: false, reason: "unsupported", why }
  // A host's thrown error goes out as `failed` with outcome `unknown` (`hostFailure`): it answered, so its sentence is the answer.
  if (type === "failed") return { ok: false, reason: "failed", why }
  if (outcome === "unknown") return { ok: false, reason: "lost", why }
  if (type === "forbidden") return { ok: false, reason: "forbidden", why }
  return { ok: false, reason: "failed", why }
}

/** Where a cloud machine's host posts its Apex's operation on a Fin it placed in the cloud (`ApexCloudFinCall`). */
export function machineCloudFinCallPath(machine: string): string {
  return `/v1/machines/${encodeURIComponent(machine)}/cloud-fins/call`
}

/**
 * The operations a cloud Apex asks of a Fin's machine in the cloud: what it offers and the start itself (placed as a
 * device's Apex places one), a start called off, and then what it asks of a Fin on a device.
 */
export const APEX_CLOUD_FIN_CHANNELS = ["mako:agents-capabilities", "mako:agents-place", "mako:agents-cancel", ...APEX_FIN_CHANNELS] as const
export const ApexCloudFinChannelSchema = z.enum(APEX_CLOUD_FIN_CHANNELS)
export type ApexCloudFinChannel = z.infer<typeof ApexCloudFinChannelSchema>

/** The most of a cloud call's JSON text: a start carries its brief, its rules and its committed source's manifest. */
export const APEX_CLOUD_FIN_CALL_BYTES = 1024 * 1024

/** A cloud Thread's ID, as the account names one (`t-` and 16 hex digits). */
export const CloudThreadIdSchema = z.string().regex(/^t-[0-9a-f]{16}$/)

/**
 * One operation of a cloud Apex on a Fin in the cloud: the Fin's cloud Thread (`cloud`), the host call, the Apex as its
 * caller (none for a look at what the machine offers), and the call's input. `child`, the Fin's Thread there, names the Fin a list, read, message, answer or stop is
 * about, as `ApexFinCall`'s does; what it offers, a start and a cancel name none (a start's and a cancel's `parent` is
 * the caller). The caller's `device`, and a start's or a cancel's `parent.device`, are the account's to say.
 */
export const ApexCloudFinCallSchema = z.lazy(() => z.object({
  cloud: CloudThreadIdSchema,
  child: z.uuid().optional(),
  channel: ApexCloudFinChannelSchema,
  caller: z.looseObject({ kind: z.literal("apex"), thread: z.uuid(), session: z.uuid() }).optional(),
  input: z.record(z.string(), z.json()),
}).strict()
  .refine((call) => (call.child !== undefined) === APEX_FIN_CHANNELS.some((each) => each === call.channel), { message: "child names the Fin a list, read, message, answer or stop is about, and only those" })
  .refine((call) => (call.caller === undefined) === (call.channel === "mako:agents-capabilities"), { message: "every call but a look at what the machine offers names its caller" }))
export type ApexCloudFinCall = z.infer<typeof ApexCloudFinCallSchema>

/** Whether a cloud call's JSON text fits the most one is. */
export function apexCloudFinCallFits(json: string): boolean {
  return new TextEncoder().encode(json).byteLength <= APEX_CLOUD_FIN_CALL_BYTES
}

/** A start's or a cancel's `parent`, as an object whatever else it holds. */
const ParentObjectSchema = z.lazy(() => z.looseObject({}))

/**
 * A cloud call as the Fin's machine hears it: the caller's device, and a start's or a cancel's `parent.device`, are the
 * cloud Thread the account says the Apex runs in; a start or a cancel whose `parent` isn't the caller's Thread and
 * Session is the account's to refuse before this.
 */
export function apexCloudFinCallStamped(call: ApexCloudFinCall, cloudThread: string): ApexCloudFinCall {
  const parent = ParentObjectSchema.safeParse(call.input.parent).data
  const stamped = parent ? { ...call.input, parent: { ...parent, device: cloudThread } } : call.input
  return { ...call, ...(call.caller && { caller: { ...call.caller, device: cloudThread } }), input: call.channel === "mako:agents-place" || call.channel === "mako:agents-cancel" ? stamped : call.input }
}

/** The host call a relayed cloud operation is delivered as: `mako:apex-cloud-fin-call`, its one argument the call. */
export const APEX_CLOUD_FIN_CALL_OP = "host.apex-cloud-fin-call"

