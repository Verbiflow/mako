import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, isAbsolute, join, resolve } from "node:path"
import { z } from "zod"
import { deviceFamily, deviceHealth } from "../contracts/account-devices.js"
import { ACCESS_TIER_NAMES, type AccessTier } from "../contracts/access.js"
import { RuntimeDisconnectedError } from "../contracts/host-connection.js"
import type { JsonObject, JsonValue } from "../contracts/json.js"

/*
 * Mako Control on the person's other devices (`control.devices()`, `control.device(name)`). The program runs where
 * `control` runs; only its operations cross, each a host call to the device's host over the account's link
 * (`mako:control-remote`), stamped with the calling Thread. On that device each calling Thread has a control session
 * of its own, so state holds across calls as it does here. An offline device answers at once.
 */

/** Who calls from another device: its Thread, as its person reads it, and the access the person gave that Thread. */
export const RemoteCallerSchema = z.lazy(() => z.object({ thread: z.string().min(1).max(200), label: z.string().max(200), tier: z.enum(ACCESS_TIER_NAMES) }))
export type RemoteCaller = z.infer<typeof RemoteCallerSchema>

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
/** A calling Thread's session on this device closes after this long unused. */
const REMOTE_IDLE_MS = 10 * 60_000

/** Control actions that only look: served whatever the caller's access. The rest act, and need full access. */
const LOOKS = new Set(["status", "help", "capabilities", "targets", "observe", "events", "capture", "appshot"])

/** What a calling Thread may do here: look always; act (input, commands, files written, recordings) only at full access. */
export function remoteRefusal(caller: RemoteCaller, action: string, device: string): string | undefined {
  if (LOOKS.has(action) || caller.tier === "full") return undefined
  return `${device} lets a Thread on another device look at it, and act only with full access: ${caller.label} runs at ${caller.tier}. Ask the person to give it full access, or start a Fin there (place: device:${device}).`
}

/** A path as the person writes it on that device: `~` is its home. */
function onDevice(path: string): string {
  return path === "~" ? homedir() : path.startsWith("~/") ? join(homedir(), path.slice(2)) : resolve(path)
}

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

const InlineFileSchema = z.object({ name: z.string(), bytes: z.number(), data: z.string() })
const FileMovedSchema = z.object({ path: z.string(), bytes: z.number() })
const JsonObjectSchema = z.record(z.string(), z.json())

/** Every forwarded command names its action, as a program's call does. */
const ActionSchema = z.looseObject({ action: z.string().min(1).max(64) })

/** A recording's receipt, as far as what comes back with it reads it: the files it wrote on that device. */
const ReceiptFilesSchema = z.looseObject({ video: z.string().optional(), timeline: z.string().optional() })

/** What a device sent back inline with a receipt, to be written here. */
const ArtifactsSchema = z.looseObject({ artifacts: z.record(z.string(), z.object({ name: z.string(), data: z.string() })) })

const FilesSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("get"), path: z.string().min(1).max(4096) }),
  z.object({ op: z.literal("put"), path: z.string().min(1).max(4096), name: z.string().max(400), data: z.string() }),
])

/** The session work a remote caller's commands run in: one control session per calling device and Thread. */
export interface RemoteSessions {
  start(binding: string): Promise<void>
  running(binding: string): boolean
  call(binding: string, command: JsonObject, signal: AbortSignal): Promise<JsonValue>
  stop(binding: string): Promise<void>
}

/** This device's side: runs another device's Thread's operations in a session of its own, and its files. */
export class RemoteControlHost {
  readonly #sessions: RemoteSessions
  readonly #device: () => string
  readonly #idle = new Map<string, NodeJS.Timeout>()

  constructor(sessions: RemoteSessions, device: () => string) {
    this.#sessions = sessions
    this.#device = device
  }

  async run(via: string, caller: RemoteCaller, command: JsonObject, signal: AbortSignal): Promise<JsonValue> {
    const action = ActionSchema.parse(command).action
    const refused = remoteRefusal(caller, action === "files" ? (command.op === "get" ? "observe" : "files") : action, this.#device())
    if (refused) throw new Error(refused)
    if (action === "files") return this.#files(FilesSchema.parse(command))
    const binding = `remote:${via}:${caller.thread}`
    if (!this.#sessions.running(binding)) await this.#sessions.start(binding)
    this.#touch(binding)
    const value = await this.#sessions.call(binding, command, signal)
    return withArtifacts(value)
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

  #touch(binding: string): void {
    clearTimeout(this.#idle.get(binding))
    const timer = setTimeout(() => {
      this.#idle.delete(binding)
      void this.#sessions.stop(binding).catch(() => undefined)
    }, REMOTE_IDLE_MS)
    timer.unref()
    this.#idle.set(binding, timer)
  }

  close(): void {
    for (const timer of this.#idle.values()) clearTimeout(timer)
    this.#idle.clear()
  }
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
  /** Where the calling Thread's files go (its data folder): what comes back from a device lands there. */
  dataDir(conversationId: string): string | undefined
  /** Since when the account's stream has held a device quiet (`device-quiet`); undefined while it hasn't, or unheard. */
  quietSince?(deviceId: string): string | undefined
  now?(): number
}

/** A device as `control.devices()` lists it. */
export interface ListedDevice {
  name: string
  kind: string
  online: boolean
  you?: true
  lastSeen?: string
}

const ago = (ms: number) => ms < 3_600_000 ? `${Math.max(1, Math.round(ms / 60_000))}m` : ms < 86_400_000 ? `${Math.round(ms / 3_600_000)}h` : `${Math.round(ms / 86_400_000)}d`

/** This device's side as a caller: lists the account's devices and sends a Thread's operations to one. */
export class RemoteControl {
  readonly #deps: RemoteControlDeps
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
        ...(device.id === current && { you: true as const }),
        ...(device.id !== current && health.state !== "online" && Number.isFinite(seen) && { lastSeen: ago(now - seen) }),
      }
    })
    return [...listed.filter((device) => device.you), ...listed.filter((device) => !device.you)]
  }

  /** One operation on device `name` for `conversationId`'s Thread; `files` moves a file between it and this Thread. */
  async call(conversationId: string, name: string, command: JsonObject, signal: AbortSignal): Promise<JsonValue> {
    const caller = this.#deps.caller(conversationId)
    if (!caller) throw new Error("Only a Thread here reaches your other devices.")
    const now = this.#now()
    const named = ({ devices, current }: { devices: readonly AccountDevice[]; current: string }) => devices.find((each) => each.id !== current && each.name.toLowerCase() === name.toLowerCase())
    // The kept list serves a device it names as online; any other answer is the account's word now.
    let listed = this.#kept && now - this.#kept.at < DEVICES_FRESH_MS ? await this.#kept.listed.catch(() => undefined) : undefined
    const keptDevice = listed && named(listed)
    if (!listed || !keptDevice || this.#health(keptDevice, false, now).state !== "online") listed = await this.#fresh()
    const { devices, current } = listed
    const device = named(listed)
    if (name === "here" || devices.find((each) => each.id === current)?.name.toLowerCase() === name.toLowerCase()) throw new Error(`${name} is this device: use control itself.`)
    if (!device) throw new Error(`No device named ${name} on your account. control.devices() lists them: ${devices.filter((each) => each.id !== current).map((each) => each.name).join(", ") || "none but this one"}.`)
    const health = this.#health(device, false, now)
    if (health.state !== "online") {
      const seen = health.state === "quiet" ? health.since : Date.parse(device.lastSeenAt ?? "")
      throw new Error(`${device.name} is offline${Number.isFinite(seen) ? ` (last seen ${ago(now - seen)} ago)` : ""}; it can't be woken remotely. Choose another device, or start a Fin for it with place: device:${device.name}, which waits for it.`)
    }
    if (command.action === "files") return this.#files(conversationId, device, caller, command, signal)
    const value = await this.#send(device, [caller, command], signal)
    return this.#landed(conversationId, device.name, value)
  }

  /**
   * One operation to `device`, held to `REMOTE_CONTROL_MS` and to the caller's own cancel, its failures in the device's
   * words: the link's own say "this cloud Thread", which a device isn't.
   */
  async #send(device: AccountDevice, args: readonly JsonValue[], signal: AbortSignal): Promise<JsonValue> {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(REMOTE_CONTROL_MS)])
    const unconfirmed = `whether it ran there isn't known: look (observe, status) before repeating it.`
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

  async #files(conversationId: string, device: AccountDevice, caller: RemoteCaller, command: JsonObject, signal: AbortSignal): Promise<JsonValue> {
    const here = this.#deps.dataDir(conversationId)
    if (!here) throw new Error("This Thread has no data folder here to bring files into.")
    if (command.op === "get") {
      const got = InlineFileSchema.parse(await this.#send(device, [caller, { action: "files", op: "get", path: String(command.path) }], signal))
      const path = join(here, "devices", safeName(device.name), safeName(got.name))
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, Buffer.from(got.data, "base64"))
      return { path, bytes: got.bytes }
    }
    const local = String(command.local)
    const source = isAbsolute(local) ? local : join(here, local)
    const file = inline(source)
    return FileMovedSchema.parse(await this.#send(device, [caller, { action: "files", op: "put", path: String(command.path), name: file.name, data: file.data }], signal))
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
