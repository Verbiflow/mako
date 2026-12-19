import { ScanOptions as ScratchScan } from "./device-transfer-scratch.js"
import { NativeScreenshotOptionsSchema, ScratchCopy, ScratchList, ScratchPage, WindowControlTargetSchema } from "@mako/control/control"
import { copyScratch, ScratchEndpoint, type Estimate, type ScratchProgress } from "./device-transfer-copy.js"
import { mapLimit } from "@mako/protocol/map-limit"
import { setTimeout as delay } from "node:timers/promises"
import { untilStopped } from "../base/host-stopping.js"
import { randomUUID } from "node:crypto"
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { basename, dirname, isAbsolute, join, win32 } from "node:path"
import { z } from "zod"
import type { DeviceOperations } from "./device-operations.js"
import { DEVICE_OPERATION_MS, DEVICE_TRANSFER_BATCH_BYTES, DeviceEffectSchema, DeviceOperationIdSchema, TicketedCommandSchema, type DeviceTicket } from "@mako/protocol/device-control"
import { callDigest, capabilityOf, DeviceCallAuthSchema, type CarriedAuth, type Grant } from "@mako/protocol/device-trust"
import { nameOf } from "../base/path-style.js"
import { deviceFamily, deviceHealth } from "../contracts/account-devices.js"
import { ACCESS_TIER_NAMES, type AccessTier } from "../contracts/access.js"
import { RuntimeDisconnectedError } from "../contracts/host-connection.js"
import type { JsonObject, JsonValue } from "../contracts/json.js"
import { DeviceMcpShares } from "./device-mcp.js"
import { DeviceMcpAnswer, DeviceMcpCommand, type DeviceMcp } from "../contracts/device-mcp.js"
import type { DeviceAuditEntry } from "../contracts/device-access.js"
import { maskSecrets, type DeviceAccess } from "./device-access.js"
import { DeviceJobs, onDevice } from "./device-exec.js"
import type { CloudTool, ApprovalCall, ApprovalOutcome, TrustCheck, TrustOutcome } from "./device-trust.js"
import { awsCopyNote, COPY_DEFAULT_MS, COPY_MOST_MS, CredentialCopySchema, exportCredential, exportSite, SiteCopySchema, SiteSchema, type Vault } from "./device-secrets.js"
import { EntriesSchema, pageOf, type Entry, type TransferStore } from "./device-transfer.js"
import { MAX_ENTRIES, MAX_PIECES } from "./device-transfer-manifest.js"
import { Forwards, TunnelEnds } from "./device-tunnel.js"

/*
 * Mako Control on the person's other devices (`control.devices()`, `control.device(name)`). The program runs where
 * `control` runs; only its operations cross, each a host call to the device's host over the account's link
 * (`mako:control-remote`), stamped with the calling Thread. On that device each calling Thread has a control session
 * of its own, so state holds across calls as it does here. An offline device answers at once.
 */

/**
 * Who calls from another device: its Thread, as its person reads it, and the access the person gave that Thread; and
 * what this device checks its grant by (`auth`, P-256 alone, and `hybrid`, with ML-DSA-65: `CarriedAuth` in
 * `@mako/protocol/device-trust`), which a caller from before grants lacks.
 */
export const RemoteCallerSchema = z.lazy(() => z.object({ thread: z.string().min(1).max(200), label: z.string().max(200), tier: z.enum(ACCESS_TIER_NAMES), auth: DeviceCallAuthSchema.optional(), hybrid: DeviceCallAuthSchema.optional() }))
export type RemoteCaller = z.infer<typeof RemoteCallerSchema>

/** What a call's digest covers: who calls (without what it carries to be checked) and the command, as both ends read them. */
export function remoteCallDigest(caller: Pick<RemoteCaller, "thread" | "label" | "tier">, command: JsonObject): Promise<string> {
  return callDigest({ caller: { thread: caller.thread, label: caller.label, tier: caller.tier }, command })
}

/** At most what one file, recording or screenshot carries between devices, inline. */
export const REMOTE_FILE_BYTES = 12 * 1024 * 1024
/** How long one remote operation may take before the caller hears it timed out. */
export const REMOTE_CONTROL_MS = 60_000
/**
 * How long the account's list of devices answers an operation's lookup of its device: the list is a round trip to the
 * account (about 130 ms there, 350 at its p95), and every operation on a device looked it up again before it went.
 * `list()` always reads it fresh; a device the kept list doesn't name, or says is offline, is read fresh too.
 */
const DEVICES_FRESH_MS = 30_000
/** How often a Thread's wait on the person's answer to one of its calls reads where it stands on that device. */
const ASK_POLL_MS = 10_000
/** A wait on an ask stops reading past this: the device keeps an ask answerable ten minutes. */
const ASK_WATCH_MS = 11 * 60_000
const ApprovalStateSchema = z.lazy(() => z.object({ state: z.enum(["waiting", "allowed", "denied", "gone"]) }))
/** How a Thread's wait hears the person's answer to its call. */
function answeredWords(device: string, state: "allowed" | "denied" | "gone"): string {
  if (state === "allowed") return `the person on ${device} allowed it: make the same call again`
  if (state === "denied") return `the person on ${device} didn't allow it, so it didn't run`
  return `the ask on ${device} ended without an answer: make the call again to ask once more`
}
/** A calling Thread's session on this device closes after this long unused. */
const REMOTE_IDLE_MS = 10 * 60_000

// Only these reads can finish without leaving a target, recording or input state behind.
// The worker validates the individual options. Even a screenshot must stay inline.
const ObserverRead = z.lazy(() => z.union([
  z.object({ action: z.literal("status") }).strict(),
  z.object({ action: z.literal("targets"), kind: z.literal("apps"), all: z.boolean().optional() }).strict(),
  z.object({ action: z.literal("targets"), kind: z.literal("windows"), pid: z.number().int().positive() }).strict(),
  z.object({ action: z.enum(["observe", "appshot"]), target: WindowControlTargetSchema }).catchall(z.json()),
  z.object({ action: z.literal("capture"), target: WindowControlTargetSchema, options: NativeScreenshotOptionsSchema.refine(options => options.screenshot_out_file === undefined) }).strict(),
]))
const ObserverCall = z.lazy(() => z.object({ action: z.literal("device-call"), observer: ObserverRead }).strict())

/** Control actions that only look: served whatever the caller's access. The rest act. */
const LOOKS = new Set(["status", "help", "capabilities", "targets", "observe", "events", "capture", "appshot", "approval", "device-receipt"])

/**
 * The steps of what a call already started here: a command's reads, input and stop, a transfer's pages, pieces and
 * commit, a connection's bytes. Each acts only on what its own Thread's call opened (its job, its plan, its tunnel),
 * which that call's access let through, so none asks again.
 */
const SCRATCH_STEPS = ["xfer-range", "xfer-verify", "xfer-estimate", "xfer-stage"]
const STEPS = new Set(["exec-read", "exec-write", "exec-stop", "xfer-page", "xfer-get", "xfer-entries", "xfer-put", ...SCRATCH_STEPS, "xfer-commit", "net-read", "net-write", "net-close"])

/** What a call of `action` does here: look, take a step of what its Thread started, or act anew. */
export function remoteKind(action: string, command: JsonObject): "look" | "step" | "act" {
  if (action === "files") return command.op === "get" ? "look" : "act"
  return LOOKS.has(action) ? "look" : STEPS.has(action) ? "step" : "act"
}

function deviceEffect(command: JsonObject): boolean {
  return DeviceEffectSchema.safeParse(command.action).success && (command.action !== "files" || command.op === "put")
}

/** Why a call that acts goes no further without the person, from a Thread below full access on a device that can't ask. */
export function remoteRefusal(caller: RemoteCaller, device: string): string {
  return `${device} lets a Thread on another device look at it, and act only with full access: ${caller.label} runs at ${caller.tier}. Ask the person to give it full access, or start a Fin there (place: device:${device}).`
}

/** The agent's reason on a call that acts, as its card shows it. */
const ReasonSchema = z.string().trim().min(3).max(500)
/** The calls that say why below full access (`d.run`, `d.start`, `d.pull`, `d.push`); others' cards show none given. */
const SAYS_WHY = new Set(["exec", "xfer-manifest", "xfer-plan"])

/** A command without the reason it carried for its card: what runs, as a device before reasons reads it. */
function withoutReason(command: JsonObject): JsonObject {
  return "reason" in command ? Object.fromEntries(Object.entries(command).filter(([key]) => key !== "reason")) : command
}
/** An ask's ID, as a Thread's wait reads it (`approval`). */
const ApprovalLookSchema = z.lazy(() => z.object({ action: z.literal("approval"), ask: z.string().min(1).max(200) }).strict())

/** A file carried between devices whole: its name, its size and its bytes as base64. */
export type InlineFile = {
  name: string
  bytes: number
  data: string
}

/** A file read whole, inline, refused past `REMOTE_FILE_BYTES`. */
function inline(path: string): InlineFile {
  const size = statSync(path).size
  if (size > REMOTE_FILE_BYTES) throw new Error(`${path} is ${Math.round(size / 1024 / 1024)} MB; at most ${REMOTE_FILE_BYTES / 1024 / 1024} MB goes between devices at once.`)
  return { name: basename(path), bytes: size, data: readFileSync(path).toString("base64") }
}

const InlineFileSchema = z.lazy(() => z.object({ name: z.string(), bytes: z.number(), data: z.string() }))
const FileMovedSchema = z.lazy(() => z.object({ path: z.string(), bytes: z.number() }))
const WakeTargetSchema = z.lazy(() => z.uuid())
const JsonObjectSchema = z.lazy(() => z.record(z.string(), z.json()))

/** Every forwarded command names its action, as a program's call does. */
const ActionSchema = z.lazy(() => z.looseObject({ action: z.string().min(1).max(64) }))

/** A recording's receipt, as far as what comes back with it reads it: the files it wrote on that device. */
const ReceiptFilesSchema = z.lazy(() => z.looseObject({ video: z.string().optional(), timeline: z.string().optional() }))

/** What a device sent back inline with a receipt, to be written here. */
const ArtifactsSchema = z.lazy(() => z.looseObject({ artifacts: z.record(z.string(), z.object({ name: z.string(), data: z.string() })) }))

const FilesSchema = z.lazy(() => z.discriminatedUnion("op", [
  z.object({ op: z.literal("get"), path: z.string().min(1).max(4096) }),
  z.object({ op: z.literal("put"), path: z.string().min(1).max(4096), name: z.string().max(400), data: z.string() }),
]))

/** The session work a remote caller's commands run in: one control session per calling device and Thread. */
export interface RemoteSessions {
  start(binding: string): Promise<void>
  running(binding: string): boolean
  /** A private session for one read. An uncertain read keeps its exact launch until ordinary expiry. */
  observe?(binding: string, command: JsonObject, signal: AbortSignal, check: CheckAccess, uncertain: (current: () => boolean) => void): Promise<JsonValue>
  call(binding: string, command: JsonObject, signal: AbortSignal): Promise<JsonValue>
  stop(binding: string): Promise<void>
}

/** What `RemoteControlHost` runs besides control sessions: transfers, the switch and the audit. Each absent is refused. */
export interface RemoteHostParts {
  /** The pieces this device keeps and reads for transfers (`TransferStore`). */
  store?: TransferStore
  /** The person's switch for Threads elsewhere, and the audit of what they did here (`DeviceAccess`). */
  access?: DeviceAccess
  operations?: DeviceOperations
  mcp?: DeviceMcp
  wakePeer?(device: string): Promise<void>
  /**
   * Each call's grant, checked under the person's protection mode, and each call of a Thread below full access that
   * acts, asked of the person (`DeviceTrustHost`); without it such a call is refused.
   */
  trust?: {
    check(call: TrustCheck): Promise<TrustOutcome>
    approve(call: ApprovalCall): Promise<ApprovalOutcome>
    operationAllowed?(grant: Grant): boolean
    pairedCaller?(device: string, key: string): boolean
    cloudToolAllowed?(tool: CloudTool): boolean
    cloudToolCurrent?(tool: CloudTool, id: string): Promise<boolean>
    deviceToolCaller?(device: string, key: string, thread: string, apex?: string): string | undefined
    operationIdentity?(): Promise<{ env: string; account: string; device: string } | undefined>
    asked(id: string): "waiting" | "allowed" | "denied" | "gone"
  }
}

const XferManifestSchema = z.lazy(() => z.object({ action: z.literal("xfer-manifest"), path: z.string().min(1).max(4096), exclude: z.array(z.string().max(255)).max(64).optional() }).strict())
const XferPageSchema = z.lazy(() => z.object({ action: z.literal("xfer-page"), id: z.string().min(1).max(64), cursor: z.number().int().min(0) }).strict())
const XferGetSchema = z.lazy(() => z.object({ action: z.literal("xfer-get"), hashes: z.array(z.string().regex(/^[0-9a-f]{64}$/)).max(4096) }).strict())
const XferPlanSchema = z.lazy(() => z.object({ action: z.literal("xfer-plan"), dest: z.string().min(1).max(4096), replace: z.boolean().optional() }).strict())
const XferEntriesSchema = z.lazy(() => z.object({ action: z.literal("xfer-entries"), id: z.string().min(1).max(64), entries: EntriesSchema }).strict())
const XferPutSchema = z.lazy(() => z.object({ action: z.literal("xfer-put"), pieces: z.array(z.tuple([z.string().regex(/^[0-9a-f]{64}$/), z.string()])).max(4096) }).strict())
const XferCommitSchema = z.lazy(() => z.object({ action: z.literal("xfer-commit"), id: z.string().min(1).max(64) }).strict())

/** The actions this device's host answers itself, never a control session: commands, transfers, connections. */
const HOST_ACTIONS = new Set(["wake-peer", "approval", "files", "exec", "exec-read", "exec-write", "exec-stop", "xfer-manifest", "xfer-page", "xfer-get", "xfer-plan", "xfer-entries", "xfer-put", ...SCRATCH_STEPS, "xfer-commit", "net-open", "net-read", "net-write", "net-close", "secret-cookies", "secret-credential"])

/**
 * The actions whose every call is written down. The rest are the steps of one the audit already has (a command's
 * reads, a transfer's pieces, a connection's bytes), or only look at Mako itself (`status`, `help`).
 */
const UNAUDITED = new Set(["status", "help", "exec-read", "exec-write", "xfer-page", "xfer-get", "xfer-plan", "xfer-entries", "xfer-put", ...SCRATCH_STEPS, "net-read", "net-write"])

/** What of a command its audit line reads; anything else it holds is passed over. */
const AskedSchema = z.lazy(() => z.object({
  action: z.string(),
  cmd: z.string().optional().catch(undefined),
  op: z.string().optional().catch(undefined),
  path: z.string().optional().catch(undefined),
  dest: z.string().optional().catch(undefined),
  host: z.string().optional().catch(undefined),
  port: z.number().optional().catch(undefined),
  kind: z.string().optional().catch(undefined),
  site: z.string().optional().catch(undefined),
  aws: z.string().optional().catch(undefined),
  gh: z.string().optional().catch(undefined),
  operation: z.looseObject({ kind: z.string(), language: z.string().optional(), source: z.string().optional() }).optional().catch(undefined),
}))

/** The folder a command runs in, as its card shows it: a command's own `cwd`, or a shell's. */
const CwdSchema = z.lazy(() => z.object({ cwd: z.string().max(4096).optional().catch(undefined), operation: z.looseObject({ cwd: z.string().max(4096).optional().catch(undefined) }).optional().catch(undefined) }))
function cwdOf(command: JsonObject): { cwd?: string } {
  const read = CwdSchema.safeParse(command).data
  const cwd = read?.cwd ?? read?.operation?.cwd
  return cwd ? { cwd } : {}
}

/** The transfer a step names: a read's manifest or a write's plan, by its ID. */
const StepIdSchema = z.lazy(() => z.object({ id: z.string().min(1).max(64) }))

/** What an audit line says a call asked: a command line with its secrets masked, a path, a place on the network. */
function asked(command: JsonObject): string | undefined {
  const said = AskedSchema.safeParse(command).data
  if (!said) return undefined
  switch (said.action) {
    case "wake-peer": return "Wake another device on this network"
    case "exec": return said.cmd && maskSecrets(said.cmd)
    case "files": return `${said.op ?? ""} ${said.path ?? ""}`.trim().slice(0, 300)
    case "xfer-manifest": return `read ${said.path ?? ""}`.slice(0, 300)
    case "xfer-plan": return `write ${said.dest ?? ""}`.slice(0, 300)
    case "xfer-commit": return undefined
    case "net-open": return `${said.host ?? "127.0.0.1"}:${said.port ?? ""}`
    case "secret-cookies": return `copied cookies and local storage of ${said.site ?? "?"}`
    case "secret-credential": return said.aws !== undefined ? `copied AWS profile ${said.aws}` : `copied GitHub token for ${said.gh ?? "?"}`
    case "dispatch": {
      const operation = said.operation
      if (!operation) return undefined
      return operation.kind === "command" && operation.source ? `${operation.language ?? "shell"}: ${maskSecrets(operation.source)}` : operation.kind
    }
    default: return said.kind
  }
}

type Transfer = {
  scratch?: ScratchEndpoint
  account?: string
  tier?: AccessTier
  binding: string
  direction: "read" | "write"
  sizes: Map<string, number>
  count: number
  grant?: Grant
  what?: string
  at: number
}

type CheckAccess = (effect?: boolean) => Promise<void>

/** This device's side: runs another place's Thread's operations here, under the person's switch, and writes each down. */
export class RemoteControlHost {
  readonly #sessions: RemoteSessions
  readonly #device: () => string
  readonly mcp: DeviceMcpShares
  readonly #parts: RemoteHostParts
  readonly #jobs = new DeviceJobs()
  readonly #tunnels = new TunnelEnds()
  readonly #idle = new Map<string, NodeJS.Timeout>()
  /** Only the hashes offered by a read or requested by a write belong to the approved transfer. */
  readonly #transfers = new Map<string, Transfer>()

  constructor(sessions: RemoteSessions, device: () => string, parts: RemoteHostParts = {}) {
    this.#sessions = sessions
    this.#device = device
    this.#parts = parts
    this.mcp = new DeviceMcpShares(parts)
  }

  get verifiesDevices(): boolean {
    return !!this.#parts.trust?.pairedCaller
  }

  /**
   * One operation of `caller`'s, which came `via` another device (`desktop:<id>`) or the account for a cloud Thread
   * (`cloud:<id>`): refused while the person's switch is off or the Thread's access doesn't reach it, otherwise run,
   * and written down either way.
   */
  async run(via: string, caller: RemoteCaller, wire: JsonObject, signal: AbortSignal): Promise<JsonValue> {
    const enclosed = wire.action === "device-call" ? TicketedCommandSchema.parse(wire) : undefined
    const command = enclosed?.command ?? wire
    const action = ActionSchema.parse(command).action
    const ticket = enclosed?.ticket
    const deviceTool = action === "mcp-call" || (action === "device-receipt" && command.effect === "mcp-call")
    const mcp = deviceTool ? DeviceMcpCommand.safeParse(action === "mcp-call" ? command : command.request).data : undefined
    const opening = action === "xfer-plan" || action === "xfer-manifest"
    // Older receivers reject ticketed reads here, before touching or starting a persistent session.
    const read = ticket && !opening && !deviceEffect(command)
    const observation = read && !ticket.key && !ticket.turn ? ObserverRead.safeParse(command).data : undefined
    if (read && !observation) throw new Error("This call cannot carry a device ticket.")
    if (ticket && ticket.expires <= Date.now()) throw new Error("The device call expired before it started.")
    const began = performance.now()
    const from: DeviceAuditEntry["from"] = via.startsWith("cloud:") ? "cloud" : "device"
    let trusted: TrustOutcome | undefined
    let approval: DeviceAuditEntry["approval"]
    const audit = (outcome: DeviceAuditEntry["outcome"], extra: { why?: string; bytes?: number; what?: string } = {}) => {
      // A call that ran though enforce would have refused it is written down whatever it was.
      if (UNAUDITED.has(action) && outcome === "done" && !(trusted?.run && trusted.trust === "would-refuse")) return
      const what = extra.what ?? (mcp ? `${mcp.server} / ${mcp.tool}` : asked(command))
      const grant = trusted?.grant
      const trust = trusted ? (trusted.run ? trusted.trust : "refused") : undefined
      this.#parts.access?.record({
        at: new Date().toISOString(),
        from,
        via: via.slice(via.indexOf(":") + 1),
        thread: caller.thread,
        label: caller.label,
        tier: caller.tier,
        action: action === "files" ? `files-${String(command.op)}` : action,
        ...(what && { what }),
        outcome,
        ...(extra.why && { why: extra.why.slice(0, 300) }),
        ms: Math.round(performance.now() - began),
        ...(extra.bytes !== undefined && { bytes: extra.bytes }),
        ...(trust && { trust }),
        ...(approval && { approval }),
        ...(trusted?.refusal && { refusal: trusted.refusal }),
        ...(grant && { grant: grant.id, scope: `${grant.scope.kind === "apex" ? "Apex" : "Thread"} ${grant.scope.label}`.slice(0, 200) }),
      })
    }
    const setting = await this.#parts.access?.setting()
    if (setting && !setting.elsewhere) {
      const why = `${this.#device()} doesn't take calls from Threads elsewhere: the person turned that off in Settings › Devices there. Nothing ran.`
      audit("refused", { why: "switched off" })
      throw new Error(why)
    }
    const binding = `remote:${via}:${caller.thread}`
    const kind = remoteKind(action, command)
    const step = kind === "step" && action.startsWith("xfer-")
    const auth = caller.hybrid ?? caller.auth
    const issuer = auth?.cert.issuer
    const cloudTool = deviceTool && from === "cloud"
    const signedTool = cloudTool
      ? issuer?.kind === "platform" && via === `cloud:${caller.thread}` && caller.label === caller.thread && caller.tier === "ask"
        && ticket?.turn && ticket.device === auth?.req.device && auth.cert.thread === caller.thread
      : issuer?.kind === "device" && via === `desktop:${issuer.device}` && issuer.device !== ticket?.device && !(caller.auth && caller.hybrid)
    if (deviceTool && (!mcp || (action === "mcp-call" && !ticket?.key) || !setting || !this.#parts.mcp || !this.#parts.operations
      || !this.#parts.trust?.operationIdentity || !signedTool
      || ["deny", "chat", "plan"].includes(caller.tier))) {
      audit("refused", { why: "invalid device tool request" })
      throw new Error("A shared MCP tool requires a signed, keyed call from a paired desktop or a verified cloud Thread.")
    }
    const needs = deviceTool || action === "device-receipt" ? undefined : capabilityOf(action, command)
    let digest: Promise<string> | undefined
    const digestOf = () => (digest ??= remoteCallDigest(caller, wire))
    // Below full access, the person allows each call that acts here, as it is: once its grant and request checked out.
    const perCall = kind === "act" && caller.tier !== "full"
    const reason = ReasonSchema.safeParse(command.reason).data
    if (perCall && !this.#parts.trust) {
      audit("refused", { why: `access ${caller.tier}` })
      throw new Error(remoteRefusal(caller, this.#device()))
    }
    if (perCall && !reason && SAYS_WHY.has(action)) {
      audit("refused", { why: "no reason" })
      throw new Error(`The device asks its person before a Thread below full access acts there, and their card shows why: say it in reason, as d.run({cmd, reason: "…"}), and call it again.`)
    }
    if (this.#parts.trust) {
      trusted = await this.#parts.trust.check({
        via,
        thread: caller.thread,
        label: caller.label,
        carried: { ...(caller.auth && { auth: caller.auth }), ...(caller.hybrid && { hybrid: caller.hybrid }) },
        action: enclosed ? "device-call" : action,
        needs,
        digest: digestOf,
        ...(perCall && { perCall }),
        ...(deviceTool && { deviceTool }),
      })
      if (!trusted.run) {
        audit("refused", { why: trusted.why })
        throw new Error(`${this.#device()} refused it (${trusted.refusal}): ${trusted.why}`)
      }
    }
    const account = observation && ticket ? await this.#deviceAccount(ticket.device)
      : (step || opening) && this.#parts.trust?.operationIdentity ? await this.#deviceAccount() : undefined
    const transfer = step ? this.#ownStep(binding, action, command, account, caller.tier) : undefined
    if (step && !transfer) {
      audit("refused", { why: "not its own" })
      throw new Error(`That ${action.replace(/-.*/, "")} isn't one ${caller.label} started here.`)
    }
    const grant = trusted?.run && trusted.trust !== "would-refuse" ? trusted.grant : undefined
    let shared: Awaited<ReturnType<DeviceMcpShares["resolve"]>>
    if (deviceTool) {
      if (mcp && auth && trusted?.run && trusted.trust === "free") {
        if (cloudTool && trusted.cloudTool && ticket) {
          const { sender, owner, expires } = trusted.cloudTool
          shared = await this.mcp.resolve({ owner, cloud: sender, thread: sender.thread }, sender.thread, mcp, expires, false, signal, ticket.id).catch(() => undefined)
        } else if (!cloudTool && issuer?.kind === "device") {
          const owner = await callDigest([auth.cert.env, auth.cert.account, auth.req.device])
          const sender = { owner, device: issuer.device, key: issuer.key, thread: caller.thread, apex: auth.req.apex }
          shared = await this.mcp.resolve(sender, caller.label, mcp, auth.cert.expires, !ticket, signal).catch(() => undefined)
        }
      }
      if (!shared) {
        audit("refused", { why: "no matching device tool share" })
        throw new Error("This device has no matching MCP share for that Thread, connection, tool and input. Nothing ran.")
      }
    }
    if (perCall && this.#parts.trust) {
      const what = mcp ? `MCP ${mcp.server} / ${mcp.tool} ${JSON.stringify(mcp.args)}` : asked(command) ?? action
      const decided = await this.#parts.trust.approve({
        via, thread: caller.thread, label: caller.label, needs: needs ?? "computer",
        call: { action: action === "files" ? "files-put" : action, what, ...cwdOf(command), reason: reason ?? "No reason given." },
        // A forward opens one connection there at a time, each the same call: allowed once, the forward goes on.
        ...(action === "net-open" ? { same: `net-open ${asked(command)}`, lasting: true } : { same: ticket ? await remoteCallDigest(caller, { command, ...(shared && { connection: shared.identity }), ...(ticket.key && { key: ticket.key }) }) : await digestOf() }),
      })
      if (!decided.run) {
        approval = decided.waiting ? "waiting" : "denied"
        audit("refused", { why: decided.why })
        throw new Error(decided.waiting
          ? `Waiting for the person on ${decided.waiting.device} to allow it: they're asked with this call as it is. Call wait with on: [{device: ${JSON.stringify(decided.waiting.device)}, ask: "${decided.waiting.ask}"}] and end your turn; once they allow it, make the same call again.`
          : `${decided.why} Nothing ran on the device.`)
      }
      approval = decided.by
    }
    // A fresh signature on a step cannot revive a plan opened under a revoked grant.
    const checkPair = () => {
      if (from === "device" && issuer?.kind === "device" && this.#parts.trust?.pairedCaller?.(issuer.device, issuer.key) === false)
        throw new Error("The computers are no longer verified together.")
    }
    const check = async (effect = false) => {
      if (shared) await shared.check(effect)
      if (account && account !== await this.#deviceAccount()) throw new Error("The device account changed.")
      if ((await this.#parts.access?.setting())?.elsewhere === false) throw new Error("This device stopped taking calls from elsewhere.")
      for (const held of [transfer?.grant, grant]) {
        if (held && this.#parts.trust?.operationAllowed?.(held) === false) throw new Error("The device grant expired or was revoked.")
      }
      checkPair()
      signal.throwIfAborted()
    }
    try {
      checkPair()
      if (observation && ticket) {
        const observer = `observer:${await callDigest([account, via, caller.thread])}`
        const verify = async () => {
          await check()
          if (ticket.expires <= Date.now()) throw new Error("The observer expired.")
        }
        await verify()
        if (!this.#sessions.observe) throw new Error("This device cannot start an observer.")
        const value = await this.#sessions.observe(observer, observation, signal, verify, current => this.#touch(observer, current))
        await check()
        audit("done")
        return value
      }
      this.#touch(binding)
      if (step || opening || action === "exec" || action.startsWith("exec-")) await check()
      const runs = shared ? { ...command, connection: shared.identity } : withoutReason(command)
      const execute = () => {
        if (shared) return shared.run(check)
        if (transfer?.scratch) return transfer.scratch.run(runs, check)
        if (opening && runs.scratch) return this.#scratch(binding, runs, check, caller.tier, account, grant)
        return HOST_ACTIONS.has(action) ? this.#hostAction(binding, action, runs, signal, check, grant, account, caller.tier) : this.#session(binding, runs, signal, check)
      }
      const value = ticket || action === "device-receipt"
        ? await this.#operation(via, caller, action, runs, ticket, opening, execute, check, shared, transfer?.scratch)
        : await execute()
      if (shared || opening || (step && action !== "xfer-commit") || action === "exec" || action === "exec-read") await check(cloudTool)
      audit("done", { ...(action === "xfer-commit" && { what: this.#transfers.get(String(command.id))?.what }), ...sizeOf(action, value) })
      return value
    } catch (error) {
      audit("failed", { why: ticket ? "device operation failed" : error instanceof Error ? error.message : String(error) })
      throw error
    } finally {
      if (action === "xfer-commit") this.#forgetTransfer(String(command.id))
    }
  }

  async #operation(via: string, caller: RemoteCaller, action: string, command: JsonObject, ticket: DeviceTicket | undefined, opening: boolean, execute: () => Promise<JsonValue>, check: CheckAccess, shared?: Awaited<ReturnType<DeviceMcpShares["resolve"]>>, scratch?: ScratchEndpoint): Promise<JsonValue> {
    const operations = this.#parts.operations
    const facts = await this.#parts.trust?.operationIdentity?.()
    if (!operations || !facts || (ticket && ticket.device !== facts.device)) throw new Error("Cannot verify the device for this operation.")
    if (shared && shared.owner !== await callDigest([facts.env, facts.account, facts.device])) throw new Error("The device account changed.")
    const identity = await callDigest([facts.env, facts.account, facts.device, via, caller.thread])
    if (!ticket) {
      const id = DeviceOperationIdSchema.parse(command.id)
      return { state: await operations.receipt(identity, DeviceEffectSchema.parse(command.effect), shared ? await shared.receipt(id) : id) }
    }
    const plan = action === "xfer-commit" ? scratch?.take(check) ?? this.#parts.store?.takePlan(XferCommitSchema.parse(command).id, check) : undefined
    const digest = await callDigest(plan?.content ?? command)
    // A local approval may have taken minutes. Check the switch, grant and deadline again before claiming.
    await check(!!shared)
    if (ticket.expires <= Date.now()) throw new Error("The device call expired before it started.")
    // Bind receipt lookups to this share and request, but keep the operation key spent across re-sharing.
    const claim = shared ? { ...ticket, id: await shared.receipt(ticket.id) } : ticket
    return opening ? execute() : operations.run(identity, action, claim, digest, plan?.write ?? execute)
  }

  async #session(binding: string, command: JsonObject, signal: AbortSignal, check: CheckAccess): Promise<JsonValue> {
    signal.throwIfAborted()
    if (!this.#sessions.running(binding)) await this.#sessions.start(binding)
    // The switch or grant can change while the receiving worker starts.
    await check()
    return withArtifacts(await this.#sessions.call(binding, command, signal))
  }

  async #deviceAccount(device?: string) {
    const facts = await this.#parts.trust?.operationIdentity?.()
    if (!facts || (device && device !== facts.device)) throw new Error("Cannot verify the device account.")
    return callDigest([facts.env, facts.account, facts.device])
  }

  async #scratch(binding: string, command: JsonObject, check: CheckAccess, tier: AccessTier, account?: string, grant?: Grant) {
    const store = this.#parts.store
    if (!store) throw new Error("This device does not support scratch transfers.")
    const scratch = new ScratchEndpoint(store, JSON.stringify([account, binding, grant?.id]), tier)
    const answer = await scratch.run(command, check)
    const read = command.action === "xfer-manifest"
    if (read && !ScratchScan.parse(command.scratch).select) return answer
    this.#keepTransfer(scratch.id, {
      binding, account, tier, scratch, grant, direction: read ? "read" : "write", at: Date.now(),
      sizes: new Map(), count: read ? ScratchPage.parse(answer).count : 0, what: asked(command),
    })
    return answer
  }

  /**
   * Whether a step goes on with its own Thread's work: a command's and a connection's are kept by the Thread already
   * (`DeviceJobs`, `TunnelEnds`), a transfer's by the ID its read or write was given here.
   */
  #ownStep(binding: string, action: string, command: JsonObject, account: string | undefined, tier: AccessTier): Transfer | undefined {
    const direction = action === "xfer-get" || action === "xfer-page" || action === "xfer-range" ? "read" : "write"
    const now = Date.now()
    const id = StepIdSchema.safeParse(command).data?.id
    const pieces = action === "xfer-put" ? XferPutSchema.parse(command).pieces : undefined
    const hashes = action === "xfer-get" ? XferGetSchema.parse(command).hashes : pieces?.map(([hash]) => hash)
    let revoked = false
    for (const [key, transfer] of this.#transfers) {
      if (now - transfer.at > REMOTE_IDLE_MS) {
        this.#forgetTransfer(key)
        continue
      }
      if (transfer.binding !== binding || transfer.direction !== direction) continue
      if (transfer.account !== account || transfer.tier !== tier || (transfer.scratch && hashes)) continue
      if (hashes ? !hashes.every((hash) => transfer.sizes.has(hash)) : key !== id) continue
      if (transfer.grant && this.#parts.trust?.operationAllowed?.(transfer.grant) === false) {
        revoked = true
        this.#forgetTransfer(key)
        continue
      }
      if (hashes) {
        const size = hashes.reduce((sum, hash) => sum + transfer.sizes.get(hash)!, 0)
        if (!hashes.length || size > DEVICE_TRANSFER_BATCH_BYTES || new Set(hashes).size !== hashes.length
          || pieces?.some(([hash, data]) => data.length !== 4 * Math.ceil(transfer.sizes.get(hash)! / 3))) {
          throw new Error("Invalid device transfer batch.")
        }
      }
      transfer.at = now
      return transfer
    }
    if (revoked) throw new Error("The device grant expired or was revoked.")
    return undefined
  }

  /** A warm pull needs no follow-up call. Bound its retained pages and approvals even on a busy session. */
  #keepTransfer(id: string, current: Transfer): void {
    const prior = [...this.#transfers].filter(([, held]) => held.binding === current.binding && held.direction === current.direction)
    let pieces = current.sizes.size
    let entries = current.count
    prior.reverse().sort((a, b) => b[1].at - a[1].at)
    for (const [index, [key, held]] of prior.entries()) {
      pieces += held.sizes.size
      entries += held.count
      if (index >= 31 || pieces > 2 * MAX_PIECES || entries > 2 * MAX_ENTRIES || Date.now() - held.at > REMOTE_IDLE_MS) this.#forgetTransfer(key)
    }
    this.#transfers.set(id, current)
  }

  #forgetTransfer(id: string): void {
    this.#transfers.delete(id)
    this.#parts.store?.forget(id)
  }

  async #hostAction(binding: string, action: string, command: JsonObject, signal: AbortSignal, check: CheckAccess, grant?: Grant, account?: string, tier?: AccessTier): Promise<JsonValue> {
    switch (action) {
      case "wake-peer": {
        if (!this.#parts.wakePeer) throw new Error("This device cannot send a wake.")
        await this.#parts.wakePeer(WakeTargetSchema.parse(command.device))
        return { sent: true }
      }
      case "approval": {
        const ask = ApprovalLookSchema.parse(command).ask
        return { ask, state: this.#parts.trust?.asked(ask) ?? "gone" }
      }
      case "files": return this.#files(FilesSchema.parse(command))
      case "exec": return this.#jobs.start(binding, command, signal)
      case "exec-read": return this.#jobs.read(binding, command, signal)
      case "exec-write": return this.#jobs.write(binding, command)
      case "exec-stop": return this.#jobs.stop(binding, command)
      case "net-open": return this.#tunnels.open(binding, command)
      case "net-read": return this.#tunnels.read(binding, command, signal)
      case "net-write": return this.#tunnels.write(binding, command)
      case "net-close": return this.#tunnels.shut(binding, command)
      // A sign-in copied to the caller's vault: only what the person's browser or CLI gives, never written down here.
      case "secret-cookies": return exportSite(command, (each) => this.#session(binding, each, signal, check))
      case "secret-credential": return exportCredential(command)
    }
    const store = this.#parts.store
    if (!store) throw new Error(`${this.#device()} doesn't move folders yet: update Mako there.`)
    switch (action) {
      case "xfer-manifest": {
        const asked = XferManifestSchema.parse(command)
        const manifest = await store.manifest(onDevice(asked.path), asked.exclude)
        try {
          await check()
        } catch (error) {
          store.forget(manifest.id)
          throw error
        }
        const sizes = new Map<string, number>()
        for (const entry of manifest.entries) if (entry.kind === "file") for (const [hash, size] of entry.pieces) sizes.set(hash, size)
        const page = store.page(manifest.id, 0)
        this.#keepTransfer(manifest.id, { binding, account, tier, direction: "read", sizes, count: manifest.entries.length, grant, at: Date.now() })
        if (page.next === undefined) store.forget(manifest.id)
        return { id: manifest.id, single: manifest.single, bytes: manifest.bytes, count: manifest.entries.length, entries: page.entries, ...(page.next !== undefined && { next: page.next }) }
      }
      case "xfer-page": {
        const asked = XferPageSchema.parse(command)
        const page = store.page(asked.id, asked.cursor)
        return { entries: page.entries, ...(page.next !== undefined && { next: page.next }) }
      }
      case "xfer-get": {
        const { pieces, missing } = await readBatch(store, XferGetSchema.parse(command).hashes)
        return { pieces, ...(missing.length && { missing }) }
      }
      case "xfer-plan": {
        const asked = XferPlanSchema.parse(command)
        const dest = onDevice(asked.dest)
        const id = await store.plan(dest, { replace: asked.replace ?? false })
        this.#keepTransfer(id, { binding, account, tier, direction: "write", sizes: new Map(), count: 0, grant, what: `write ${dest}`, at: Date.now() })
        return { id }
      }
      case "xfer-entries": {
        const asked = XferEntriesSchema.parse(command)
        const missing = await store.planEntries(asked.id, asked.entries)
        const transfer = this.#transfers.get(asked.id)
        const needed = new Set(missing)
        if (!transfer) throw new Error("The device transfer expired.")
        transfer.count += asked.entries.length
        for (const entry of asked.entries) if (entry.kind === "file") {
          for (const [hash, size] of entry.pieces) if (needed.has(hash)) transfer.sizes.set(hash, size)
        }
        return { missing }
      }
      case "xfer-put": {
        const { pieces } = XferPutSchema.parse(command)
        await mapLimit(pieces, 4, async ([hash, data]) => {
          await store.put(hash, Buffer.from(data, "base64"))
        })
        return { kept: pieces.length }
      }
      case "xfer-commit": return store.takePlan(XferCommitSchema.parse(command).id, check).write()
    }
    throw new Error(`No such action here: ${action}.`)
  }

  #files(files: z.infer<typeof FilesSchema>): JsonValue {
    const path = onDevice(files.path)
    if (files.op === "get") return inline(path)
    const bytes = Buffer.from(files.data, "base64")
    if (bytes.length > REMOTE_FILE_BYTES) throw new Error(`At most ${REMOTE_FILE_BYTES / 1024 / 1024} MB goes between devices at once.`)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, bytes)
    return { path, bytes: bytes.length }
  }

  #touch(binding: string, current?: () => boolean): void {
    clearTimeout(this.#idle.get(binding))
    const timer = setTimeout(() => {
      this.#idle.delete(binding)
      if (current && !current()) return
      // A command runs on unread: its Thread may come back to it later. Connections close as their own idle says.
      this.#tunnels.closeOwner(binding)
      for (const [id, transfer] of this.#transfers) if (transfer.binding === binding) this.#forgetTransfer(id)
      if (this.#sessions.running(binding)) void this.#sessions.stop(binding).catch(() => undefined)
    }, REMOTE_IDLE_MS)
    timer.unref()
    this.#idle.set(binding, timer)
  }

  close(): void {
    for (const timer of this.#idle.values()) clearTimeout(timer)
    this.#idle.clear()
    for (const id of this.#transfers.keys()) this.#forgetTransfer(id)
    this.#parts.operations?.close()
    this.#jobs.close()
    this.#tunnels.close()
  }
}

/** How much a call carried, for its audit line: a file's or a transfer's bytes. */
function sizeOf(action: string, value: JsonValue): { bytes?: number } {
  const bytes = SizedSchema.safeParse(value).data?.bytes
  return (action === "files" || action === "xfer-commit" || action === "xfer-manifest") && bytes !== undefined ? { bytes } : {}
}

/** A finished recording's video and timeline come back with it, inline: they're written on that device. */
function withArtifacts(value: JsonValue): JsonValue {
  const receipt = ReceiptFilesSchema.safeParse(value)
  if (!receipt.success) return value
  const artifacts: JsonObject = {}
  for (const field of ["video", "timeline"] as const) {
    const path = receipt.data[field]
    if (path === undefined || !isAbsolute(path)) continue
    try {
      artifacts[field] = inline(path)
    } catch {
      // Too large or gone: the receipt keeps the path on that device, for files.get.
    }
  }
  return Object.keys(artifacts).length ? { ...receipt.data, artifacts } : value
}

/** One of the account's devices as the host's account reads it (`CloudAccount.devices`). */
export interface AccountDevice {
  id: string
  name: string
  kind?: string
  platform?: string
  lastSeenAt?: string
  createdAt?: string
  /** Its runtime link as the account holds it (`CloudDevice.link`), from a cloud that says it. */
  link?: { up: boolean; at: string; quiet: boolean }
  /** Whether its person turned on "Accept API runs" for it (`CloudDevice.apiRuns`), from a cloud that says it. */
  apiRuns?: boolean
  operations?: boolean
  wakePeer?: string
}

/**
 * A device's health from what the account says of it: quiet since the account's stream said so (`quietSince`), else
 * online while it was heard from in the last minutes. Its record's `lastSeenAt` alone called a Mac asleep for nine
 * minutes online.
 */
const healthOf = (device: AccountDevice, current: boolean, now: number, quietSince?: string) => deviceHealth({ createdAt: device.createdAt ?? "", lastSeenAt: device.lastSeenAt ?? "", ...(device.link && { link: device.link }) }, { current, now, quietSince })

/** What the calling host reads to reach the person's other devices. */
export interface RemoteControlDeps {
  /** The account's devices and which is this one (`CloudAccount.devices`). */
  devices(): Promise<{ devices: readonly AccountDevice[]; current: string }>
  /** One host call to a device's host over the account's link (`PlaceLink.call`). */
  call(device: AccountDevice, channel: "mako:control-remote", args: readonly JsonValue[], signal: AbortSignal): Promise<JsonValue>
  /** The calling conversation's Thread, as its person reads it, and its access. */
  caller(conversationId: string): RemoteCaller | undefined
  cloudToolThread?(): Promise<string | undefined>
  activeRequest?(conversationId: string): string | null
  wake?(device: string, conversationId: string): Promise<void>
  /**
   * Why the calling Thread may not reach `device` because it's a public API run's tree, read fresh: a device its key
   * doesn't name, or one that doesn't accept API runs. Undefined where it may, and for every other Thread.
   */
  apiRunRefusal?(conversationId: string, device: AccountDevice): Promise<string | undefined>
  /**
   * What a call to `device` carries for its grant to be checked (`@mako/protocol/device-trust`): the grant, a runner's
   * certificate and the request signed for this call. None from a host that can't sign one, as before grants.
   */
  authorize?(conversationId: string, device: AccountDevice, caller: RemoteCaller, command: JsonObject, tool?: boolean): Promise<CarriedAuth | undefined>
  /** Where the calling Thread's files go (its data folder): what comes back from a device lands there. */
  dataDir(conversationId: string): string | undefined
  /** Since when the account's stream has held a device quiet (`device-quiet`); undefined while it hasn't, or unheard. */
  quietSince?(deviceId: string): string | undefined
  /** The pieces this host keeps for transfers: a folder pulled or pushed is read and written through it. */
  store?: TransferStore
  /** Where copies of a device's sign-ins are kept for this host's Threads (`Vault`): a cloud machine's, in memory. */
  vault?: Vault
  /** How long a transfer's call waits before answering where it stands (`TRANSFER_WAIT_MS`); a test's is short. */
  transferWaitMs?: number
  now?(): number
}

/** How long a pull, a push or `transfer` waits for the transfer before answering where it stands: inside a program's minute. */
const TRANSFER_WAIT_MS = 40_000
/** The longest one transfer may run. */
const TRANSFER_MOST_MS = 6 * 3_600_000
/** A finished transfer's answer is kept this long for a `transfer` that asks after it. */
const TRANSFER_KEPT_MS = 30 * 60_000
/** Where a transfer stands while it runs: its size once its manifest is read, and the bytes that crossed so far. */
type Progress = ScratchProgress
type HeldTransfer = { cancel: AbortController; owner: string; what: string; began: number; progress: Progress; done: Promise<Moved>; moved?: Moved; failed?: string }
const CookiesAskSchema = z.lazy(() => z.object({ action: z.literal("cookies"), site: SiteSchema, browser: z.string().max(200).optional(), ttlMinutes: z.number().int().positive().optional() }).strict())
const CredentialAskSchema = z.lazy(() => z.object({ action: z.literal("credential"), aws: z.string().max(64).optional(), gh: z.string().max(253).optional(), ttlMinutes: z.number().int().positive().optional() }).strict()
  .refine((asked) => (asked.aws === undefined) !== (asked.gh === undefined)))
const ForgetSchema = z.lazy(() => z.object({ action: z.literal("forget"), name: z.string().max(300).optional() }).strict())
/** A copy's time to live: an hour unless asked, at most eight. */
const copyMs = (minutes: number | undefined) => {
  const asked = minutes === undefined ? COPY_DEFAULT_MS : minutes * 60_000
  return asked <= COPY_MOST_MS ? asked : COPY_MOST_MS
}
const TransferAskSchema = z.lazy(() => z.object({ action: z.literal("transfer"), transfer: z.string().min(1).max(64), cancel: z.boolean().optional() }))
/** A command runs at most a day on a device (`JOB_MOST_MS`): one heard running longer ago than that has ended there. */
const JOB_LEFT_MS = 24 * 3_600_000
/** A command line as a note names it: its first `max` characters. */
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text)
/** What a device's answer to `exec` or `exec-read` says of its command: whether it still runs. */
const JobStandingSchema = z.lazy(() => z.object({ job: z.string(), running: z.boolean() }))
/** The job an `exec-stop` names. */
const JobNamedSchema = z.lazy(() => z.object({ job: z.string() }))
/** A command a Thread started on a device and hasn't seen end: what it ran, where, and when. */
type StartedJob = { device: string; cmd: string; at: number }


/** How many of a transfer's calls are on their way at once: the link's round trip is hidden behind the others'. */
const TRANSFER_CALLS_AT_ONCE = 4

/** Why, for the person's card on the device, when the Thread is below full access. */
const ReasonOptionSchema = z.string().max(500).optional()
const PullSchema = z.lazy(() => z.object({ action: z.literal("pull"), path: z.string().min(1).max(4096), local: z.string().max(4096).optional(), exclude: z.array(z.string().max(255)).max(64).optional(), replace: z.boolean().optional(), reason: ReasonOptionSchema }).strict())
const PushSchema = z.lazy(() => z.object({ action: z.literal("push"), local: z.string().min(1).max(4096), path: z.string().min(1).max(4096), exclude: z.array(z.string().max(255)).max(64).optional(), replace: z.boolean().optional(), reason: ReasonOptionSchema }).strict())
const ForwardSchema = z.lazy(() => z.object({ action: z.literal("forward"), port: z.number().int().min(1).max(65_535), host: z.string().min(1).max(253).optional(), listen: z.number().int().min(1).max(65_535).optional(), reason: ReasonOptionSchema }).strict())
const UnforwardSchema = z.lazy(() => z.object({ action: z.literal("unforward"), local: z.number().int().min(1).max(65_535) }).strict())
const ManifestAnswerSchema = z.lazy(() => z.object({ id: z.string(), single: z.boolean(), bytes: z.number(), count: z.number(), entries: EntriesSchema, next: z.number().optional() }))
const PageAnswerSchema = z.lazy(() => z.object({ entries: EntriesSchema, next: z.number().optional() }))
const GotSchema = z.lazy(() => z.object({ pieces: z.array(z.tuple([z.string(), z.string()])).max(4096), missing: z.array(z.string()).max(4096).optional() }))
const KeptSchema = z.lazy(() => z.object({ kept: z.number().int() }))
const PlannedSchema = z.lazy(() => z.object({ id: z.string() }))
const MissingSchema = z.lazy(() => z.object({ missing: z.array(z.string()) }))
const CommittedSchema = z.lazy(() => z.object({ files: z.number(), bytes: z.number(), removed: z.number() }))
/** What a call's answer says it carried, for its audit line. */
const SizedSchema = z.lazy(() => z.object({ bytes: z.number() }))

/** A page can contain thousands of small files. Read a few at a time in both directions. */
async function readBatch(store: TransferStore, hashes: string[]) {
  const pieces: Array<[string, string]> = []
  const missing: string[] = []
  let bytes = 0
  await mapLimit(hashes, 4, async (hash) => {
    const piece = await store.read(hash)
    if (!piece) missing.push(hash)
    else {
      bytes += piece.length
      pieces.push([hash, piece.toString("base64")])
    }
  })
  return { pieces, missing, bytes }
}

/** Pieces grouped into calls of at most `DEVICE_TRANSFER_BATCH_BYTES` each. */
function batches(pieces: ReadonlyArray<readonly [string, number]>): string[][] {
  const out: string[][] = []
  let current: string[] = []
  let size = 0
  for (const [hash, bytes] of pieces) {
    if (current.length && (size + bytes > DEVICE_TRANSFER_BATCH_BYTES || current.length >= 4096)) {
      out.push(current)
      current = []
      size = 0
    }
    current.push(hash)
    size += bytes
  }
  if (current.length) out.push(current)
  return out
}

/** A transfer's account: what it moved, what it didn't need to, and how fast. */
export type Moved = { scratch?: Estimate; path: string; files: number; bytes: number; sent: number; reused: number; written: number; removed: number; ms: number; mbps: number; wireMbps: number }

const mbps = (bytes: number, ms: number) => Math.round((bytes * 8) / 1_000_000 / Math.max(ms / 1000, 0.001) * 10) / 10

/** A device as `control.devices()` lists it. */
export interface ListedDevice {
  name: string
  kind: string
  online: boolean
  operations?: boolean
  wakeable?: boolean
  you?: true
  lastSeen?: string
}

type Delivery = { observer?: boolean; key?: string; expires?: number; request?: string }
const DeviceOptions = z.lazy(() => z.object({
  key: z.string().min(1).max(200).optional(),
  waitFor: z.number().int().positive().max(DEVICE_OPERATION_MS).optional(),
}))

const ago = (ms: number) => ms < 3_600_000 ? `${Math.max(1, Math.round(ms / 60_000))}m` : ms < 86_400_000 ? `${Math.round(ms / 3_600_000)}h` : `${Math.round(ms / 86_400_000)}d`

/** This device's side as a caller: lists the account's devices and sends a Thread's operations to one. */
export class RemoteControl {
  readonly #deps: RemoteControlDeps
  readonly #forwards = new Forwards()
  readonly #transfers = new Map<string, HeldTransfer>()
  /** The asks Threads' waits read where they stand (`watchAsk`), by Thread, device and ask. */
  readonly #watching = new Set<string>()
  /** Commands each Thread started on a device and last heard still running (`exec`, `exec-read`), by Thread and job. */
  readonly #started = new Map<string, Map<string, StartedJob>>()
  #kept: { at: number; listed: Promise<{ devices: readonly AccountDevice[]; current: string }> } | undefined

  constructor(deps: RemoteControlDeps) {
    this.#deps = deps
  }

  #health(device: AccountDevice, current: boolean, now: number) {
    return healthOf(device, current, now, current ? undefined : this.#deps.quietSince?.(device.id))
  }

  #now(): number {
    return this.#deps.now?.() ?? Date.now()
  }

  /** The account's devices, read now, and kept for the operations that follow (`DEVICES_FRESH_MS`). */
  #fresh(): Promise<{ devices: readonly AccountDevice[]; current: string }> {
    const listed = this.#deps.devices()
    const kept = { at: this.#now(), listed }
    this.#kept = kept
    listed.catch(() => {
      if (this.#kept === kept) this.#kept = undefined
    })
    return listed
  }

  async list(): Promise<ListedDevice[]> {
    const { devices, current } = await this.#fresh()
    const now = this.#now()
    const listed = devices.filter((device) => device.kind === "desktop" || device.kind === "runtime").map((device): ListedDevice => {
      const health = this.#health(device, device.id === current, now)
      const seen = health.state === "quiet" ? health.since : Date.parse(device.lastSeenAt ?? "")
      return {
        name: device.id === current ? "here" : device.name,
        kind: deviceFamily(device.kind ?? "desktop") === "machine" ? (device.platform ?? "machine") : (device.platform ?? "mac"),
        online: device.id === current || health.state === "online",
        ...(device.operations !== undefined && { operations: device.operations, wakeable: !!device.wakePeer }),
        ...(device.id === current && { you: true as const }),
        ...(device.id !== current && health.state !== "online" && Number.isFinite(seen) && { lastSeen: ago(now - seen) }),
      }
    })
    return [...listed.filter((device) => device.you), ...listed.filter((device) => !device.you)]
  }

  /**
   * A pull or push runs on in this host whatever becomes of the call that started it: a Thread's program has a minute
   * a cell, and a large folder takes longer. The call answers its result once it's done within `TRANSFER_WAIT_MS`, or
   * where it stands (`running`, with its ID); `transfer` waits on it again, and a transfer cut short is begun again by
   * the same pull or push, whose pieces already here don't cross again.
   */
  #transfer(conversationId: string, what: string, run: (within: AbortSignal, progress: Progress) => Promise<Moved>): Promise<JsonValue> {
    const id = randomUUID()
    const progress: Progress = { bytes: 0, sent: 0 }
    const began = performance.now()
    const cancel = new AbortController()
    const held: HeldTransfer = { cancel, owner: conversationId, what, began, progress, done: run(AbortSignal.any([cancel.signal, AbortSignal.timeout(TRANSFER_MOST_MS)]), progress) }
    void (async () => {
      try {
        held.moved = await held.done
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error)
        held.failed = progress.completed === undefined ? why
          : `${why} Confirmed ${progress.completed} files and ${progress.verified} verified bytes. Preview the selection to check what arrived before continuing.`
      } finally {
        setTimeout(() => this.#transfers.delete(id), TRANSFER_KEPT_MS).unref()
      }
    })()
    this.#transfers.set(id, held)
    return this.#awaitTransfer(conversationId, id)
  }

  async #awaitTransfer(conversationId: string, id: string, cancel = false): Promise<JsonValue> {
    const held = this.#transfers.get(id)
    if (!held || held.owner !== conversationId) throw new Error("No such transfer of this Thread's here: it ended long ago, or never began. Pull or push again; what already arrived won't cross again.")
    if (cancel) {
      held.cancel.abort()
      return { stopping: !held.moved && !held.failed }
    }
    const wait = new AbortController()
    try {
      await Promise.race([held.done.catch(() => undefined), delay(this.#deps.transferWaitMs ?? TRANSFER_WAIT_MS, undefined, { signal: wait.signal })])
    } finally {
      wait.abort()
    }
    if (held.failed) throw new Error(held.failed)
    if (held.moved) return held.moved
    return { running: true, transfer: id, what: held.what, ...held.progress, ms: Math.round(performance.now() - held.began) }
  }

  /** The forwards `conversationId`'s Thread holds here, to any device; `unforward` closes one by its local port. */
  forwards(conversationId: string, command: JsonObject): JsonValue {
    if (command.action === "unforward") return { closed: this.#forwards.closeLocal(conversationId, UnforwardSchema.parse(command).local) }
    return this.#forwards.list(conversationId)
  }

  close(): void {
    for (const held of this.#transfers.values()) held.cancel.abort()
    this.#forwards.close()
    void this.#deps.vault?.wipe()
  }

  #vaultOr(): Vault {
    if (!this.#deps.vault) throw new Error("Copying a sign-in is for a Thread in the cloud. Here, run the work on that device instead: d.run({cmd}) or its browser through d.openTab.")
    return this.#deps.vault
  }

  #local(conversationId: string, path: string): string {
    if (isAbsolute(path)) return path
    const here = this.#deps.dataDir(conversationId)
    if (!here) throw new Error("This Thread has no data folder here: name an absolute path.")
    return join(here, path)
  }

  /** A file or folder on the device into `local` here (its name in this Thread's data folder by default), by content. */
  async #pull(conversationId: string, asked: z.infer<typeof PullSchema>, platform: string | undefined, send: (command: JsonObject) => Promise<JsonValue>, progress: Progress, check: CheckAccess): Promise<Moved> {
    const store = this.#deps.store
    if (!store) throw new Error("This host doesn't move folders.")
    const began = performance.now()
    // A Windows relative path has no drive letter to tell a Mac which separator the source uses.
    const name = /^win(dows|32)/i.test(platform ?? "") ? win32.basename(asked.path) : nameOf(asked.path)
    if (asked.local === undefined && (!name || name === "." || name === ".." || basename(name) !== name))
      throw new Error("Give this pull a local destination. The source has no usable filename here.")
    const local = this.#local(conversationId, asked.local ?? name)
    // Index existing content while the other side cuts the source and answers over the link.
    const [answer, plan] = await Promise.allSettled([
      send({ action: "xfer-manifest", path: asked.path, ...(asked.exclude && { exclude: asked.exclude }), ...(asked.reason && { reason: asked.reason }) }),
      store.plan(local, { replace: asked.replace ?? false }),
    ])
    if (plan.status === "rejected") throw plan.reason
    const id = plan.value
    const sizes = new Map<string, number>()
    const missing = new Set<string>()
    let count = 0
    let files = 0
    let bytes = 0
    try {
      if (answer.status === "rejected") throw answer.reason
      const first = ManifestAnswerSchema.parse(answer.value)
      progress.bytes = first.bytes
      let page: { entries: Entry[]; next?: number } = first
      for (;;) {
        for (const hash of await store.planEntries(id, page.entries)) missing.add(hash)
        for (const entry of page.entries) if (entry.kind === "file") {
          files++
          bytes += entry.size
          for (const [hash, size] of entry.pieces) sizes.set(hash, size)
        }
        count += page.entries.length
        if (page.next === undefined) break
        if (page.next !== count || !page.entries.length || count >= first.count) throw new Error("The next transfer page is out of sequence.")
        page = PageAnswerSchema.parse(await send({ action: "xfer-page", id: first.id, cursor: page.next }))
      }
      if (count !== first.count || bytes !== first.bytes || first.single !== (count === 1 && first.entries[0]?.path === "")) throw new Error("The transfer manifest is incomplete.")
      const needed = [...missing].map((hash) => [hash, sizes.get(hash)!] as const)
      let sent = 0
      await mapLimit(batches(needed), TRANSFER_CALLS_AT_ONCE, async (hashes) => {
        const got = GotSchema.parse(await send({ action: "xfer-get", hashes }))
        if (got.missing?.length) throw new Error(`${asked.path} changed on the device while it was read (${got.missing.length} pieces gone): pull it again.`)
        const requested = new Set(hashes)
        if (got.pieces.some(([hash]) => !requested.delete(hash)) || requested.size) throw new Error("The device returned a different set of pieces than requested.")
        await mapLimit(got.pieces, 4, async ([hash, data]) => {
          if (data.length !== 4 * Math.ceil(sizes.get(hash)! / 3)) throw new Error("Unexpected transfer piece length.")
          const bytes = Buffer.from(data, "base64")
          await store.put(hash, bytes)
          sent += bytes.byteLength
          progress.sent = sent
        })
      })
      const written = await store.takePlan(id, check).write()
      const ms = Math.round(performance.now() - began)
      return { path: local, files, bytes, sent, reused: bytes - sent, written: written.files, removed: written.removed, ms, mbps: mbps(bytes, ms), wireMbps: mbps(sent, ms) }
    } finally {
      store.forget(id)
    }
  }

  /** A file or folder here (`local`, in this Thread's data folder when relative) to `path` on the device, by content. */
  async #push(conversationId: string, asked: z.infer<typeof PushSchema>, send: (command: JsonObject) => Promise<JsonValue>, progress: Progress): Promise<Moved> {
    const store = this.#deps.store
    if (!store) throw new Error("This host doesn't move folders.")
    const began = performance.now()
    const manifest = await store.manifest(this.#local(conversationId, asked.local), asked.exclude)
    store.forget(manifest.id)
    progress.bytes = manifest.bytes
    const { id } = PlannedSchema.parse(await send({ action: "xfer-plan", dest: asked.path, ...(asked.replace && { replace: true }), ...(asked.reason && { reason: asked.reason }) }))
    const missing = new Set<string>()
    for (let cursor: number | undefined = 0; cursor !== undefined;) {
      const page = pageOf(manifest.entries, cursor)
      for (const hash of MissingSchema.parse(await send({ action: "xfer-entries", id, entries: page.entries })).missing) missing.add(hash)
      cursor = page.next
    }
    const sizes = new Map<string, number>()
    for (const entry of manifest.entries) if (entry.kind === "file") for (const [hash, size] of entry.pieces) sizes.set(hash, size)
    let sent = 0
    for (const hash of missing) if (!sizes.has(hash)) throw new Error("The device requested a piece outside this transfer.")
    await mapLimit(batches([...missing].map((hash) => [hash, sizes.get(hash)!] as const)), TRANSFER_CALLS_AT_ONCE, async (hashes) => {
      const { pieces, missing, bytes } = await readBatch(store, hashes)
      if (missing.length) throw new Error(`${asked.local} changed here while it was sent: push it again.`)
      if (KeptSchema.parse(await send({ action: "xfer-put", pieces })).kept !== pieces.length) throw new Error("The device did not confirm the full transfer batch.")
      sent += bytes
      progress.sent = sent
    })
    const written = CommittedSchema.parse(await send({ action: "xfer-commit", id }))
    const ms = Math.round(performance.now() - began)
    return { path: asked.path, files: manifest.entries.filter((entry) => entry.kind === "file").length, bytes: manifest.bytes, sent, reused: manifest.bytes - sent, written: written.files, removed: written.removed, ms, mbps: mbps(manifest.bytes, ms), wireMbps: mbps(sent, ms) }
  }

  /** One operation on device `name` for `conversationId`'s Thread; `files` moves a file between it and this Thread. */
  /**
   * A Thread's wait on the person's answer to one of its calls on device `name` (the `approval` look): read now, then
   * every few seconds until it's answered or gone, `onEnd` told how, once. False when no such ask waits there.
   */
  async watchAsk(conversationId: string, name: string, ask: string, onEnd: (words: string) => void): Promise<boolean> {
    const key = `${conversationId}\0${name}\0${ask}`
    if (this.#watching.has(key)) return true
    const read = async () => ApprovalStateSchema.parse(await this.call(conversationId, name, { action: "approval", ask }, AbortSignal.timeout(REMOTE_CONTROL_MS))).state
    const first = await read().catch(() => undefined)
    if (first === undefined || first === "gone") return false
    if (first !== "waiting") {
      queueMicrotask(() => onEnd(answeredWords(name, first)))
      return true
    }
    const ends = this.#now() + ASK_WATCH_MS
    const stop = () => {
      clearInterval(timer)
      this.#watching.delete(key)
    }
    const timer = setInterval(() => {
      void read().catch(() => undefined).then((read) => {
        // Past its time an ask is gone, whatever a device that can't be reached would say.
        const state = this.#now() > ends && (read === undefined || read === "waiting") ? "gone" : read
        if (!this.#watching.has(key) || state === undefined || state === "waiting") return
        stop()
        onEnd(answeredWords(name, state))
      })
    }, ASK_POLL_MS)
    timer.unref()
    this.#watching.add(key)
    return true
  }

  async call(conversationId: string, name: string, input: JsonObject, signal: AbortSignal): Promise<JsonValue> {
    signal.throwIfAborted()
    const eligible = input.action === "mcp-call" || input.action === "exec" || input.action === "push" || input.action === "pull" || input.action === "net-open" || (input.action === "files" && input.op === "put")
    // The SDK can request a single read, never supply a ticket or choose a binding.
    const observer = input.action === "device-call" ? ObserverCall.safeParse(input).data?.observer : undefined
    if ((input.action === "device-call" && !observer) || input.action === "wake-peer") throw new Error("This is a host operation.")
    const { key, waitFor } = eligible ? DeviceOptions.parse(input) : {}
    if (input.action === "pull" && key) throw new Error("A pull has no device write to key.")
    const request = this.#deps.activeRequest?.(conversationId) ?? undefined
    const delivery: Delivery = { observer: !!observer, key, request, expires: waitFor && this.#now() + waitFor }
    const command = eligible ? Object.fromEntries(Object.entries(structuredClone(input)).filter(([field]) => field !== "key" && field !== "waitFor")) : input
    if (input.action === "mcp-call" && (!key?.trim() || waitFor || !DeviceMcpCommand.safeParse(command).success))
      throw new Error("Name a shared MCP server and tool, its simple arguments, a reason and a unique non-secret key.")
    const within = waitFor ? AbortSignal.any([signal, AbortSignal.timeout(waitFor)]) : signal
    return this.#call(conversationId, name, observer ?? command, signal, within, delivery)
  }

  async #call(conversationId: string, name: string, command: JsonObject, signal: AbortSignal, within: AbortSignal, delivery: Delivery): Promise<JsonValue> {
    const caller = this.#deps.caller(conversationId)
    if (!caller) throw new Error("Only a Thread here reaches your other devices.")
    if (command.action === "forwards" || command.action === "unforward") return this.forwards(conversationId, command)
    if (command.action === "transfer") {
      const { transfer, cancel } = TransferAskSchema.parse(command)
      return this.#awaitTransfer(conversationId, transfer, cancel)
    }
    // A device's values come only to this host's vault, never into a Thread's program.
    if (String(command.action).startsWith("secret-")) throw new Error("Copy a sign-in with d.cookies(site) or d.credential(...): its values go to this machine's vault, never into a program.")
    if (command.action === "copies") return this.#deps.vault?.list(conversationId) ?? []
    if (command.action === "forget") return { forgot: await this.#deps.vault?.forget(conversationId, ForgetSchema.parse(command).name) ?? 0 }
    const now = this.#now()
    const named = ({ devices, current }: { devices: readonly AccountDevice[]; current: string }) => {
      const matches = devices.filter((each) => each.id !== current && each.name.toLowerCase() === name.toLowerCase())
      if (matches.length > 1) throw new Error(`More than one device is named ${name}. Give them distinct names before calling one. Nothing ran.`)
      return matches[0]
    }
    // The kept list serves a device it names as online; any other answer is the account's word now.
    let listed = !delivery.expires && this.#kept && now - this.#kept.at < DEVICES_FRESH_MS ? await this.#kept.listed.catch(() => undefined) : undefined
    const keptDevice = listed && named(listed)
    if (!listed || !keptDevice || this.#health(keptDevice, false, now).state !== "online") listed = await untilStopped(this.#fresh(), within)
    const { devices, current } = listed
    let device = named(listed)
    if (command.action === "mcp-call" && !name.trim()) throw new Error("A device MCP call requires a named peer.")
    if (name === "here" || devices.find((each) => each.id === current)?.name.toLowerCase() === name.toLowerCase()) throw new Error(`${name} is this device: use control itself.`)
    if (!device) throw new Error(`No device named ${name} on your account. control.devices() lists them: ${devices.filter((each) => each.id !== current).map((each) => each.name).join(", ") || "none but this one"}.`)
    // An API run's tree reaches only devices its key names that accept API runs, whatever its access.
    const bound = await untilStopped(Promise.resolve(this.#deps.apiRunRefusal?.(conversationId, device)), within)
    within.throwIfAborted()
    if (bound) throw new Error(bound)
    const offline = (target: AccountDevice) => target.link?.up === false || this.#health(target, false, this.#now()).state !== "online"
    if (delivery.expires && offline(device)) {
      const target = device.id
      const peer = devices.find((each) => each.id === device?.wakePeer)
      // Wake at most once. A missed packet is harmless. No command waits on a peer or in the account.
      if (this.#deps.wake) void this.#deps.wake(target, conversationId).catch(() => undefined)
      else if (peer?.operations && !await untilStopped(Promise.resolve(this.#deps.apiRunRefusal?.(conversationId, peer)), within))
        void this.#send(conversationId, peer, caller, { action: "wake-peer", device: target, reason: "Wake the device this Thread is waiting for." }, within).catch(() => undefined)
      try {
        while (offline(device)) {
          const remaining = delivery.expires - this.#now()
          if (remaining <= 0) throw new Error("The device wait expired.")
          await delay(Math.min(1_000, Math.max(50, remaining / 4)), undefined, { signal: within })
          const fresh = await untilStopped(this.#fresh(), within)
          const next = named(fresh)
          if (!next || next.id !== target) throw new Error("That device changed or left the account. Nothing ran.")
          device = next
        }
      } catch (error) {
        if (within.aborted && !signal.aborted) throw new Error("The device wait expired. Nothing ran.", { cause: error })
        throw error
      }
    }
    const health = this.#health(device, false, this.#now())
    if (health.state !== "online") {
      const seen = health.state === "quiet" ? health.since : Date.parse(device.lastSeenAt ?? "")
      throw new Error(`${device.name} is offline${Number.isFinite(seen) ? ` (last seen ${ago(now - seen)} ago)` : ""}; it can't be woken remotely. Choose another device, or start a Fin for it with place: device:${device.name}, which waits for it.`)
    }
    within.throwIfAborted()
    const ready = device
    const send = (asked: JsonObject, active = signal) => this.#send(conversationId, ready, caller, asked, active, delivery)
    switch (command.action) {
      case "mcp-call": {
        const result = DeviceMcpAnswer.safeParse(await send(command))
        if (!result.success) throw new Error("The device returned no safe MCP answer. Check the outcome without repeating the operation.")
        return result.data
      }
      case "files": return this.#files(conversationId, device, caller, command, signal, delivery)
      case "scratch-list":
      case "scratch": {
        const store = this.#deps.store
        if (!store) throw new Error("This host does not support scratch transfers.")
        const local = new ScratchEndpoint(store, JSON.stringify([current, ready.id, caller.thread, conversationId]), caller.tier)
        const localPath = (path: string) => {
          if (!isAbsolute(path) && path.split(/[\\/]/).includes("..")) throw new Error("Choose a path inside this Thread’s folder or name an absolute path.")
          return this.#local(conversationId, path)
        }
        const check = async (active: AbortSignal) => {
          active.throwIfAborted()
          this.#checkCaller(conversationId, caller, delivery)
        }
        const { action, ...options } = command
        if (action === "scratch-list") {
          const { direction, path, reason, ...scratch } = ScratchList.parse(options)
          const request = { action: "xfer-manifest", path, scratch, ...(reason && { reason }) }
          const page = direction === "pull" ? await send(request) : await local.run({ action: request.action, path: localPath(path), scratch }, () => check(signal))
          return ScratchPage.parse(page)
        }
        const asked = ScratchCopy.parse(options)
        asked.local = localPath(asked.local)
        return this.#transfer(conversationId, `scratch ${asked.direction} ${asked.path}`, (active, progress) => {
          const guard = () => check(active)
          const here = (each: JsonObject) => local.run(withoutReason(each), guard)
          const there = (each: JsonObject) => send(each, active)
          return copyScratch(asked, asked.direction === "pull" ? there : here, asked.direction === "pull" ? here : there, guard, progress)
        })
      }
      case "pull": {
        const asked = PullSchema.parse(command)
        return this.#transfer(conversationId, `pull ${asked.path}`, (within, progress) => this.#pull(conversationId, asked, device.platform, (each) => send(each, within), progress, async () => {
          within.throwIfAborted()
          this.#checkCaller(conversationId, caller, delivery)
        }))
      }
      case "push": {
        const asked = PushSchema.parse(command)
        return this.#transfer(conversationId, `push ${asked.local}`, (within, progress) => this.#push(conversationId, asked, (each) => send(each, within), progress))
      }
      case "cookies": {
        const vault = this.#vaultOr()
        const asked = CookiesAskSchema.parse(command)
        const copy = SiteCopySchema.parse(await send({ action: "secret-cookies", site: asked.site, ...(asked.browser && { browser: asked.browser }) }))
        return vault.keepSite(conversationId, device.name, copy, copyMs(asked.ttlMinutes))
      }
      case "credential": {
        const vault = this.#vaultOr()
        // Unknown keys may themselves contain a secret. Never repeat parser details to the caller.
        const asked = CredentialAskSchema.safeParse(command).data
        if (!asked) throw new Error("Choose one AWS profile or GitHub host, with an optional positive whole number of minutes. For another CLI, use d.run on the signed-in device or environment_variables by name in a fresh shell here.")
        // Where the account's cloud access gives this Thread an AWS role, that's how it reaches AWS: nothing is asked of the device.
        const note = asked.aws !== undefined ? await awsCopyNote() : undefined
        const copy = CredentialCopySchema.parse(await send({ action: "secret-credential", ...(asked.aws !== undefined ? { aws: asked.aws } : { gh: asked.gh ?? "" }) }))
        return vault.keepCredential(conversationId, device.name, copy, copyMs(asked.ttlMinutes), note)
      }
      case "forward": {
        const asked = ForwardSchema.parse(command)
        // A connection lives past the cell that opened the forward: its calls are held only by their own deadline.
        // Each connection opens its own end there, and says why as the forward did.
        return this.#forwards.open(conversationId, device.name, { host: asked.host ?? "127.0.0.1", port: asked.port }, asked.listen, (each) => send(each.action === "net-open" && asked.reason ? { ...each, reason: asked.reason } : each, new AbortController().signal))
      }
    }
    const value = await send(command)
    this.#heard(conversationId, device.name, command, value)
    return this.#landed(conversationId, device.name, value)
  }

  /** Follows what a Thread's commands on devices said of themselves: started, still running, ended or stopped. */
  #heard(conversationId: string, device: string, command: JsonObject, value: JsonValue): void {
    if (command.action !== "exec" && command.action !== "exec-read" && command.action !== "exec-stop") return
    const jobs = this.#started.get(conversationId) ?? new Map<string, StartedJob>()
    const stopped = command.action === "exec-stop" ? JobNamedSchema.safeParse(command).data?.job : undefined
    const standing = JobStandingSchema.safeParse(value).data
    if (stopped) jobs.delete(stopped)
    else if (standing && !standing.running) jobs.delete(standing.job)
    else if (standing && command.action === "exec") jobs.set(standing.job, { device, cmd: maskSecrets(String(command.cmd ?? "")), at: this.#now() })
    if (jobs.size) this.#started.set(conversationId, jobs)
    else this.#started.delete(conversationId)
  }

  /**
   * What `conversationId`'s Thread left running on devices: each pull or push still under way, and each command it
   * started that it last heard running, at most a day old (`JOB_LEFT_MS`). Read as its turn ends.
   */
  left(conversationId: string): { key: string; words: string }[] {
    const now = this.#now()
    const work: { key: string; words: string }[] = []
    for (const [id, held] of this.#transfers)
      if (held.owner === conversationId && !held.moved && !held.failed) work.push({ key: `transfer:${id}`, words: `the ${held.what} (d.transfer("${id}") waits on it)` })
    const jobs = this.#started.get(conversationId)
    for (const [job, started] of jobs ?? []) {
      if (now - started.at > JOB_LEFT_MS) {
        jobs!.delete(job)
        continue
      }
      work.push({ key: `job:${job}`, words: `\`${clip(started.cmd, 80)}\` on ${started.device} (its job's wait() follows it to its end)` })
    }
    if (jobs && !jobs.size) this.#started.delete(conversationId)
    return work
  }

  #checkCaller(conversationId: string, caller: RemoteCaller, delivery: Delivery): void {
    const current = this.#deps.caller(conversationId)
    if (current?.thread !== caller.thread || current.tier !== caller.tier || (delivery.expires && delivery.request && delivery.request !== this.#deps.activeRequest?.(conversationId)))
      throw new Error("The Thread or its access changed. Nothing ran.")
    if (delivery.expires && delivery.expires <= this.#now()) throw new Error("The device wait expired. Nothing ran.")
  }

  /**
   * One operation to `device`, held to `REMOTE_CONTROL_MS` and to the caller's own cancel, its failures in the device's
   * words: the link's own say "this cloud Thread", which a device isn't.
   */
  async #send(conversationId: string, device: AccountDevice, caller: RemoteCaller, asked: JsonObject, signal: AbortSignal, delivery: Delivery = {}): Promise<JsonValue> {
    // A tool call binds its reason even at full access. Older actions omit it there for compatibility.
    const plain = caller.tier === "full" && asked.action !== "mcp-call" ? withoutReason(asked) : asked
    const opening = asked.action === "xfer-plan" || asked.action === "xfer-manifest"
    const effect = deviceEffect(plain)
    const cloudTool = plain.action === "mcp-call" && this.#deps.cloudToolThread
    let signed = caller
    if (cloudTool) {
      const thread = await untilStopped(cloudTool(), signal)
      if (!thread || !delivery.request || ["deny", "chat", "plan"].includes(caller.tier)) throw new Error("A shared MCP tool needs an active, certified cloud turn.")
      // Never use the journal ID, title or access tier as the cloud Thread's authority on the receiving device.
      signed = { thread, label: thread, tier: "ask" }
    }
    const protect = delivery.observer || (opening && delivery.expires) || (effect && (device.operations || delivery.key || delivery.expires))
    let command = plain
    const admission = delivery.expires && protect
      ? AbortSignal.any([signal, AbortSignal.timeout(Math.max(0, delivery.expires - this.#now()))]) : signal
    if (protect) {
      if (device.operations === false) throw new Error(delivery.observer ? "Update Mako on that device before using an observer." : "Update Mako on that device before using a key or waiting for it.")
      const bound = await untilStopped(Promise.resolve(this.#deps.apiRunRefusal?.(conversationId, device)), admission)
      if (bound) throw new Error(bound)
      const id = await callDigest(["operation", randomUUID()])
      const ticket: DeviceTicket = {
        id, device: device.id,
        ...(delivery.key && effect && { key: await callDigest(["key", signed.thread, device.id, delivery.key]) }),
        expires: delivery.expires ?? this.#now() + REMOTE_CONTROL_MS,
        ...(delivery.request && effect && { turn: { conversation: conversationId, request: delivery.request } }),
      }
      command = { action: "device-call", ticket, command: plain }
    }
    // What the device checks the call's grant by: signed here, for this one call, never kept.
    const auth = await untilStopped(Promise.resolve(this.#deps.authorize?.(conversationId, device, signed, command, !!cloudTool)), admission)
    admission.throwIfAborted()
    if (plain.action === "mcp-call" && (auth?.hybrid ?? auth?.auth)?.cert.issuer.kind !== (cloudTool ? "platform" : "device")) throw new Error("A shared MCP tool needs a certified caller.")
    if (cloudTool && delivery.request !== this.#deps.activeRequest?.(conversationId)) throw new Error("The cloud turn changed. Nothing ran.")
    // Device lookup and signing can outlive a turn, including one the person stopped.
    const input = plain.action === "dispatch" || plain.action === "native" || plain.action === "page"
    if ((input || delivery.observer) && delivery.request && delivery.request !== this.#deps.activeRequest?.(conversationId))
      throw new Error("The calling turn ended. No input was sent to the device.")
    if (input || protect || String(plain.action).startsWith("xfer-")) {
      this.#checkCaller(conversationId, caller, delivery)
    }
    const args: readonly JsonValue[] = [auth ? { ...signed, ...auth } : signed, command]
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(REMOTE_CONTROL_MS)])
    const unconfirmed = delivery.key ? "the outcome is unknown. Use only the same key and request to recover it. Never start it again with another key." : `whether it ran there isn't known: look (observe, status) before repeating it.`
    let stop: (() => void) | undefined
    const stopped = new Promise<never>((_, fail) => {
      const abort = () => fail(new Error(signal.aborted ? `Cancelled before ${device.name} answered; ${unconfirmed}` : `${device.name} didn't answer within ${REMOTE_CONTROL_MS / 1000} s; ${unconfirmed}`))
      if (deadline.aborted) return abort()
      deadline.addEventListener("abort", abort, { once: true })
      stop = () => deadline.removeEventListener("abort", abort)
    })
    try {
      return await Promise.race([this.#deps.call(device, "mako:control-remote", args, deadline), stopped])
    } catch (error) {
      if (!(error instanceof RuntimeDisconnectedError)) throw error
      this.#kept = undefined
      if (!error.unconfirmed) throw new Error(`${device.name} isn't connected to your account now (asleep, offline or Mako closed there), so nothing ran. Choose another device, or start a Fin for it with place: device:${device.name}, which waits for it.`, { cause: error })
      throw new Error(`${device.name}'s connection dropped before it answered; ${unconfirmed}`, { cause: error })
    } finally {
      stop?.()
      stopped.catch(() => undefined)
    }
  }

  async #files(conversationId: string, device: AccountDevice, caller: RemoteCaller, command: JsonObject, signal: AbortSignal, delivery: Delivery): Promise<JsonValue> {
    const here = this.#deps.dataDir(conversationId)
    if (!here) throw new Error("This Thread has no data folder here to bring files into.")
    if (command.op === "get") {
      const got = InlineFileSchema.parse(await this.#send(conversationId, device, caller, { action: "files", op: "get", path: String(command.path) }, signal))
      const path = join(here, "devices", safeName(device.name), safeName(got.name))
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, Buffer.from(got.data, "base64"))
      return { path, bytes: got.bytes }
    }
    const local = String(command.local)
    const source = isAbsolute(local) ? local : join(here, local)
    const file = inline(source)
    return FileMovedSchema.parse(await this.#send(conversationId, device, caller, { action: "files", op: "put", path: String(command.path), name: file.name, data: file.data }, signal, delivery))
  }

  /** What came back inline (a recording's video and timeline) is written into this Thread's data folder, its path there. */
  #landed(conversationId: string, device: string, value: JsonValue): JsonValue {
    const carried = ArtifactsSchema.safeParse(value)
    if (!carried.success) return value
    const here = this.#deps.dataDir(conversationId)
    const { artifacts, ...rest } = carried.data
    if (!here) return JsonObjectSchema.parse(rest)
    const out: JsonObject = JsonObjectSchema.parse(rest)
    for (const [field, file] of Object.entries(artifacts)) {
      const path = join(here, "devices", safeName(device), safeName(file.name))
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, Buffer.from(file.data, "base64"))
      out[field] = path
    }
    return out
  }
}

/** A device's or file's name as one path segment here. */
function safeName(name: string): string {
  return name.replace(/[^\w.-]+/g, "-").replace(/^\.+/, "").slice(0, 120) || "file"
}

/** The access a Thread's session runs at, as the caller stamps it; never wider than the person gave. */
export function remoteTier(tier: AccessTier | undefined): RemoteCaller["tier"] {
  return tier ?? "ask"
}
