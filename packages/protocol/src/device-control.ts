import { z } from "zod"
import { problemType, type Actor, type Operation, type Reply, type Target } from "./envelope.js"
import { DeviceCallAuthSchema } from "./device-trust.js"
import { Payload } from "./payload.js"
import { PROTOCOL_VERSION } from "./version.js"

/**
 * A cloud Thread using the person's devices (link version 38, `DEVICE_CONTROL_LINK_VERSION`). A Thread on a device
 * reaches another device's host over the account's link as that device (`mako:control-remote`); a cloud machine has no
 * device's sign-in, so the account does it for the machine, on the machine's own credential, and nothing more:
 *
 * - **The devices.** The machine reads the account's devices that run Threads (`machineDevicesPath`): each by its ID,
 *   name, kind and platform, and whether its link is up now, as a device's own list says them.
 * - **One operation.** The machine posts one of its Thread's control operations on a device (`machineDeviceControlPath`,
 *   `DeviceControlCall`): the device, who calls (the Thread, as its person reads it, and the access the person gave
 *   it), and the command. The account passes it on only for the cloud Thread the machine's credential runs, only to a
 *   device of the same account whose link is up and agreed this version, as one host call under the account's own actor
 *   for that cloud Thread (`DEVICE_CONTROL_OP`), which no device's connection can name. The device's host decides the
 *   rest: whether it takes calls from the cloud at all (its own switch, in Settings › Devices), and that only a Thread
 *   at full access acts. Its answer is the account's answer.
 *
 * A machine opting into receipts can recover the disposition of a call. No command or answer is kept on the way.
 */

/** Where a cloud machine's host reads the account's devices that run Threads, on the machine's credential. */
export function machineDevicesPath(machine: string): string {
  return `/v1/machines/${encodeURIComponent(machine)}/devices`
}

/** Where a cloud machine's host posts one of its Thread's control operations on one of the account's devices. */
export function machineDeviceControlPath(machine: string): string {
  return `/v1/machines/${encodeURIComponent(machine)}/devices/control`
}

/** The most devices one answer lists: far past the computers one person keeps. */
export const MACHINE_DEVICES_LISTED = 64

/** One of the account's devices that run Threads, as a cloud machine reads it. */
export const MachineDeviceSchema = z.lazy(() => z.object({
  id: z.string().min(1).max(200),
  name: z.string().min(1).max(200),
  kind: z.enum(["desktop", "runtime"]),
  platform: z.string().max(40).optional(),
  createdAt: z.string().max(40).optional(),
  lastSeenAt: z.string().max(40).optional(),
  /** Its runtime link as the account holds it: up or not since `at`, and whether it said it was going quiet. */
  link: z.object({ up: z.boolean(), at: z.string().max(40), quiet: z.boolean() }).strict().optional(),
  /** Whether its link agreed `DEVICE_CONTROL_LINK_VERSION`: a device whose Mako is older can't be used from the cloud. */
  takes: z.boolean().optional(),
  /** Only for a reader asking for receipts. A peer is named only when it can try waking this device. */
  operations: z.boolean().optional(),
  /** Set only for a run whose binding and the device’s API consent both allow this device. */
  apiRuns: z.literal(true).optional(),
  wakePeer: z.uuid().optional(),
}).strict())
export type MachineDevice = z.infer<typeof MachineDeviceSchema>

/** The account's answer to a machine's read of its devices. */
export const MachineDevicesAnswerSchema = z.lazy(() => z.object({ devices: z.array(MachineDeviceSchema).max(MACHINE_DEVICES_LISTED) }).strict())
export type MachineDevicesAnswer = z.infer<typeof MachineDevicesAnswerSchema>

/**
 * The most of a call's JSON text: a batch of a transfer's pieces, 8 MiB of bytes as base64 (`DEVICE_TRANSFER_BATCH_BYTES`),
 * and what names them. A larger file or folder crosses as many calls.
 */
export const DEVICE_CONTROL_BYTES = 12 * 1024 * 1024

/** The most raw bytes one call carries of a transfer: what `DEVICE_CONTROL_BYTES` holds as base64 with room to spare. */
export const DEVICE_TRANSFER_BATCH_BYTES = 8 * 1024 * 1024

/** The access tiers a caller may say it runs at, as a host names them; only `full` acts on a device. */
export const DEVICE_CALLER_TIERS = ["plan", "chat", "ask", "edits", "auto", "full", "deny"] as const

/**
 * Who calls, as the machine's host stamps it from its own Thread: never wider than the person gave that Thread. `auth`
 * and `hybrid` are the grant, runner certificate and signed request the device checks (`device-trust.ts`,
 * `CarriedAuth`): `auth` P-256 alone, `hybrid` with ML-DSA-65 beside it. A device from before grants drops both unread,
 * as it drops anything a caller adds, and one from before hybrid signatures drops `hybrid`.
 */
export const DeviceCallerSchema = z.lazy(() => z.object({
  thread: z.string().min(1).max(200),
  label: z.string().max(200),
  tier: z.enum(DEVICE_CALLER_TIERS),
  auth: DeviceCallAuthSchema.optional(),
  hybrid: DeviceCallAuthSchema.optional(),
}).strict())
export type DeviceCaller = z.infer<typeof DeviceCallerSchema>

/** Older machines read strict answers. A new one asks for the extra fields on device lists and saved turns. */
export const DEVICE_OPERATIONS_HEADER = "x-mako-device-operations"
/** Older readers reject unfamiliar effects. Opt into generation-bound certificates and MCP receipts separately. */
export const DEVICE_MCP_HEADER = "x-mako-device-mcp"
export const DEVICE_MCP_BYTES = 64 * 1024
export const DEVICE_MCP_CHECK_PATH = "/v1/devices/trust/mcp"
export const DEVICE_OPERATION_MS = 24 * 60 * 60_000

/** Only the irreversible step of a transfer gets a receipt. Its plan is disposable. */
export const DeviceEffectSchema = z.enum(["exec", "files", "net-open", "xfer-commit", "dispatch", "page", "native", "computer", "mcp-call"])
export const DeviceOperationIdSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
/** A desktop checks the admitted attempt on its own connection. No arguments or login cross this path. */
export const DeviceMcpCheckSchema = z.lazy(() => z.object({
  thread: z.string().min(1).max(200),
  apex: z.string().min(1).max(200).optional(),
  runtime: z.string().regex(/^m-[a-f0-9]{16}\.g[1-9][0-9]{0,15}$/),
  id: DeviceOperationIdSchema,
  key: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
}).strict())
export type DeviceMcpCheck = z.infer<typeof DeviceMcpCheckSchema>

export const DeviceTicketSchema = z.lazy(() => z.object({
  id: DeviceOperationIdSchema,
  device: z.string().min(1).max(200),
  expires: z.number().int().positive(),
  /** A digest of the caller’s key, separate from the random receipt ID. */
  key: DeviceOperationIdSchema.optional(),
  turn: z.object({ conversation: z.uuid(), request: z.string().min(1).max(200) }).strict().optional(),
}).strict())
export type DeviceTicket = z.infer<typeof DeviceTicketSchema>

/** A distinct outer action means a device predating receipts cannot execute the enclosed command by mistake. */
export const TicketedCommandSchema = z.lazy(() => z.object({
  action: z.literal("device-call"),
  ticket: DeviceTicketSchema,
  command: z.record(z.string(), z.json()),
}).strict())

/** No arguments, key, grant, path, label or output go into a save. Answered only means the host returned success. */
export const DeviceReceiptSchema = z.lazy(() => z.object({
  device: z.uuid(),
  id: DeviceOperationIdSchema,
  action: DeviceEffectSchema,
  state: z.enum(["unknown", "answered", "unsent"]),
}).strict())
export type DeviceReceipt = z.infer<typeof DeviceReceiptSchema>
export const DEVICE_RECEIPTS_PER_TURN = 32

/** One control operation of a cloud Thread on one of the account's devices. */
export const DeviceControlCallSchema = z.lazy(() => z.object({
  device: z.string().min(1).max(200),
  caller: DeviceCallerSchema,
  command: z.looseObject({ action: z.string().min(1).max(64) }),
}).strict())
export type DeviceControlCall = z.infer<typeof DeviceControlCallSchema>

/** Whether a call's JSON text fits the most a call is. */
export function deviceControlFits(json: string): boolean {
  return new TextEncoder().encode(json).byteLength <= DEVICE_CONTROL_BYTES
}

/**
 * Why the account didn't pass a call on, or what became of it: `forbidden`, the machine runs no Thread of this
 * account, or the device isn't the account's; `offline`, the device isn't connected; `unsupported`, its Mako is from
 * before it took a call from the cloud; `lost`, it went and no answer came, so whether it ran isn't known (look before
 * repeating it); `failed`, its host answered with a failure, said in `why` (a refusal of its own included: switched
 * off for the cloud, or the Thread below full access); `invalid` and `too-large`, it isn't a call.
 */
export const DeviceControlRefusalSchema = z.enum(["forbidden", "offline", "unsupported", "lost", "failed", "invalid", "too-large"])
export type DeviceControlRefusal = z.infer<typeof DeviceControlRefusalSchema>

/** The account's answer: the device's host's own value, or why not. */
export const DeviceControlAnswerSchema = z.lazy(() => z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), value: z.json().optional() }).strict(),
  z.object({ ok: z.literal(false), reason: DeviceControlRefusalSchema, why: z.string().max(2_000).optional() }).strict(),
]))
export type DeviceControlAnswer = z.infer<typeof DeviceControlAnswerSchema>

/** The host call a relayed operation is delivered as: `mako:control-remote`, its two arguments the caller and the command. */
export const DEVICE_CONTROL_OP = "host.control-remote"

/** A relayed call as the account sends it to the device: one host call under the account's own actor for the cloud Thread. */
export function deviceControlOperation(call: DeviceControlCall, options: { id: string; target: Target; actor: Actor; correlationId: string }): Operation {
  return {
    v: PROTOCOL_VERSION,
    id: options.id,
    op: DEVICE_CONTROL_OP,
    target: options.target,
    input: Payload.encoded(JSON.stringify({ args: [{ kind: "value", value: call.caller }, { kind: "value", value: call.command }] })),
    correlationId: options.correlationId,
    actor: options.actor,
    attempt: 1,
  }
}

/**
 * The device's host's reply as the account answers the machine: its value, or why not. A device that isn't connected is
 * `offline`; one whose host has no such call is `unsupported`; a failure the host itself answered (`failed`: its call
 * threw, a refusal of its own included) is `failed`, with the host's own sentence, whatever outcome it was sent with; a
 * failure whose outcome isn't known otherwise (the link or the host went) is `lost`.
 */
export function deviceControlReply(reply: Reply | undefined): DeviceControlAnswer {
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
