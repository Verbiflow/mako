import { createHash, randomBytes } from "node:crypto"
import { createWriteStream, existsSync } from "node:fs"
import { chmod, copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { dirname, join } from "node:path"
import type { ChildProcess } from "node:child_process"
import { z } from "zod"
import { hostSpawn } from "../base/host-command.js"
import type { HostLogFields } from "../base/host-log.js"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import type { Capability } from "@mako/protocol/borrow"

/**
 * Cloud Threads placed on this machine, a Linux machine of the person's own set up as one of their devices: each in a
 * slot, a folder of its own under `~/.mako-host/slots/<id>`, run by the same machine agent a cloud machine runs, in
 * its no-root mode (`MAKO_AGENT_SLOT`), as the person's user. The agent enrolls with the gateway, clones the Thread's
 * repository into the slot and starts a host of its own from this machine's install, with a data root of its own, so
 * a slot's Thread never shares this host's sessions, sign-ins or store. The gateway reaches a slot only through this
 * host (`mako:machine-slot-*`, its `DeviceProvider`): opened, read, paused (the agent stops; its files stay), resumed,
 * closed (its folder goes), and its agent's port called on the loopback.
 *
 * The agent is the gateway's: sent once by its sha256 (`take`), kept under `~/.mako-host/slot-agents/<sha256>`, and
 * checked against that hash before it's kept, and each slot's start logs the hash it runs.
 *
 * Whether this machine takes Threads is the person's (`set`, Settings › Devices' "Run cloud Threads here"): on by
 * default where Mako set the machine up (`byDefault`), off elsewhere until they turn it on. Turned off, it opens no
 * slot; what runs goes on until it's moved back or closed. Its host says which in every advertise (`capability`).
 */

/** What a cloud machine's agent listens on (`AGENT_PORT` in the gateway's compute contract): the one port a slot serves. */
export const SLOT_AGENT_PORT = 7070
/** A device holds this many running slots at most: its person's machine runs their own work too (`DEVICE_CAPABILITIES`). */
export const SLOTS_RUNNING_MAX = 4
/** Closed slots whose logs are kept (`slot-logs/`). */
const SLOT_LOGS_KEPT = 10
/** How long a starting agent has to answer on its port. */
const AGENT_READY_MS = 15_000
/** How long a stopping agent has to stop its host and leave before it's killed. */
const AGENT_STOP_MS = 20_000
/** The agent's files: a few, each small (the cloud's is about 200 KB in all). */
const AGENT_FILES_MAX = 64
const AGENT_BYTES_MAX = 4 * 1024 * 1024
const AGENT_FILE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/
const SHA256 = /^[0-9a-f]{64}$/
const SLOT_ID = /^s-[0-9a-f]{16}$/
const DEPLOYMENT = /^[a-z0-9][a-z0-9-]{0,62}$/
/** A request's and an answer's body, base64, at most this many bytes. */
const FETCH_BYTES_MAX = 8 * 1024 * 1024

const SizeSchema = z.lazy(() => z.object({ vcpu: z.number().positive().max(256), memoryMiB: z.number().int().positive().max(1_048_576) }).strict())
const LabelsSchema = z.lazy(() => z.record(z.string().max(128), z.string().max(512)).refine((labels) => Object.keys(labels).length <= 64))

export const SlotAgentSchema = z.lazy(() => z.object({
  sha256: z.string().regex(SHA256),
  files: z.array(z.object({ name: z.string().regex(AGENT_FILE), base64: z.string().max(AGENT_BYTES_MAX * 2), executable: z.boolean().optional() }).strict()).min(1).max(AGENT_FILES_MAX),
}).strict())
export type SlotAgent = z.infer<typeof SlotAgentSchema>

export const SlotOpenSchema = z.lazy(() => z.object({
  deployment: z.string().regex(DEPLOYMENT),
  key: z.object({ machine: z.string().min(1).max(128), generation: z.number().int().nonnegative() }).strict(),
  image: z.string().min(1).max(128),
  size: SizeSchema,
  labels: LabelsSchema,
  /** The agent's sha256, kept here already (`take`). */
  agent: z.string().regex(SHA256),
}).strict())
export type SlotOpen = z.infer<typeof SlotOpenSchema>

export const SlotRefSchema = z.object({ deployment: z.string().regex(DEPLOYMENT), id: z.string().regex(SLOT_ID) }).strict()
export type SlotRef = z.infer<typeof SlotRefSchema>

export const SlotFetchSchema = SlotRefSchema.extend({
  port: z.number().int(),
  method: z.enum(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]),
  /** The path and query, as the agent reads them. */
  path: z.string().regex(/^\/[^\s#]*$/).max(4_096),
  headers: z.record(z.string().max(256), z.string().max(8_192)).optional(),
  body: z.string().max(FETCH_BYTES_MAX * 2).optional(),
}).strict()
export type SlotFetch = z.infer<typeof SlotFetchSchema>

/** A slot as the gateway reads it (its `DeviceSlot`). */
export type DeviceSlot = {
  id: string
  labels: Record<string, string>
  image: string
  size: { vcpu: number; memoryMiB: number }
  state: "running" | "paused" | "stopped" | "gone"
  startedAt?: string
}

export type SlotAnswer = { status: number; headers: Record<string, string>; body: string }

/** What a listening socket says of where it listens: its port. */
const AddressSchema = z.lazy(() => z.object({ port: z.number().int().positive() }))

/** What a slot keeps of itself, beside its agent's folders: `slot.json`. */
const SlotRecordSchema = z.lazy(() => z.object({
  id: z.string().regex(SLOT_ID),
  deployment: z.string().regex(DEPLOYMENT),
  key: z.object({ machine: z.string(), generation: z.number().int() }),
  image: z.string(),
  size: SizeSchema,
  labels: z.record(z.string(), z.string()),
  agent: z.string().regex(SHA256),
  /**
   * What the gateway last asked: running, or paused; `spare`, a slot kept warm for the next one the gateway opens (its
   * agent started, its host loaded), none of the gateway's yet. A slot that ran when this host stopped runs again as it starts.
   */
  want: z.enum(["running", "paused", "spare"]),
  port: z.number().int().positive(),
  startedAt: z.string().optional(),
}))
type SlotRecord = z.infer<typeof SlotRecordSchema>

/** What a host that runs slots says in its `advertise`: that it does, and whether the person has it on (`on`). */
export const CLOUD_THREADS_CAPABILITY = "cloud-threads"

/** The person's choice, kept beside the slots: absent, the machine's default. */
const SettingSchema = z.lazy(() => z.object({ on: z.boolean() }).strict())

/** The person's choice as a machine answers it: on now, and whether that's its default. */
export const SlotsSettingSchema = z.lazy(() => z.object({ on: z.boolean(), byDefault: z.boolean() }).strict())
export type SlotsSetting = z.infer<typeof SlotsSettingSchema>

export interface DeviceSlotsDeps {
  /** Whether this machine takes Threads until the person says otherwise: Mako set it up (`MAKO_DEVICE_SLOTS=1`). */
  byDefault?: boolean
  /** `~/.mako-host`: slots go under `slots/`, agents under `slot-agents/`. */
  home: string
  /** This machine's host install, which each slot's agent starts its host from (`MAKO_AGENT_HOST_ROOT`). */
  hostRoot: string
  /** Node, as this host runs. */
  node?: string
  /** Starts a slot's agent; Node on its `agent.mjs` by default. */
  spawn?(file: string, args: string[], options: { env: NodeJS.ProcessEnv; log: string }): ChildProcess
  /** A free loopback port; asked of the system by default. */
  freePort?(): Promise<number>
  fetch?: typeof globalThis.fetch
  now?(): number
  log?(message: string, fields?: HostLogFields): void
}

/** The slots this machine runs, under `home/slots`. */
export class DeviceSlots {
  readonly #deps: DeviceSlotsDeps
  readonly #root: string
  readonly #agents: string
  readonly #running = new Map<string, ChildProcess>()
  /** One change at a time per slot: an open, pause, resume or close waits for the one before. */
  readonly #turns = new Map<string, Promise<unknown>>()
  #opening: Promise<unknown> = Promise.resolve()
  /** The spare being made (`#spareSoon`), one at a time. */
  #sparing: Promise<void> = Promise.resolve()
  /** The person's choice as last read or set: undefined, the default. */
  #chosen: boolean | undefined

  constructor(deps: DeviceSlotsDeps) {
    this.#deps = deps
    this.#root = join(deps.home, "slots")
    this.#agents = join(deps.home, "slot-agents")
  }

  /** Reads the person's choice, kept across restarts. */
  async load(): Promise<void> {
    const text = await readFile(this.#settingFile(), "utf8").catch(() => undefined)
    const parsed = text === undefined ? undefined : SettingSchema.safeParse(JSON.parse(text))
    this.#chosen = parsed?.success ? parsed.data.on : undefined
  }

  /** Whether this machine takes Threads now. */
  get on(): boolean {
    return this.#chosen ?? this.#deps.byDefault === true
  }

  setting(): SlotsSetting {
    return { on: this.on, byDefault: this.#deps.byDefault === true }
  }

  /** The person turns taking Threads on or off here; kept, so it holds across restarts. Off, no slot is kept warm. */
  async set(on: boolean): Promise<SlotsSetting> {
    await mkdir(this.#deps.home, { recursive: true, mode: 0o700 })
    await writeFileAtomically(this.#settingFile(), JSON.stringify({ on }), { mode: 0o600 })
    this.#chosen = on
    if (!on) for (const record of await this.#records()) if (record.want === "spare") await this.#closeSpare(record.id)
    this.#deps.log?.(on ? "this machine takes cloud Threads" : "this machine takes no cloud Threads", {})
    return this.setting()
  }

  /** What this host's advertise says of it (`CLOUD_THREADS_CAPABILITY`): the gateway places a Thread here only while it says on. */
  capability(): Capability {
    return { capability: CLOUD_THREADS_CAPABILITY, version: "1", attributes: { on: this.on ? "yes" : "no" } }
  }

  #settingFile(): string {
    return join(this.#deps.home, "slots-setting.json")
  }

  /** Whether the agent with this sha256 is kept here. */
  has(sha256: string): boolean {
    return SHA256.test(sha256) && existsSync(join(this.#agents, sha256, "agent.mjs"))
  }

  /** Keeps the gateway's agent, once its files hash to what it said: the hash of each name, NUL, its bytes, NUL, in order of name. */
  async take(input: SlotAgent): Promise<{ sha256: string; kept: boolean }> {
    const agent = SlotAgentSchema.parse(input)
    if (this.has(agent.sha256)) return { sha256: agent.sha256, kept: false }
    const files = agent.files.map((file) => ({ ...file, bytes: Buffer.from(file.base64, "base64") })).sort(byName)
    if (files.reduce((sum, file) => sum + file.bytes.length, 0) > AGENT_BYTES_MAX) throw new Error("The machine agent is larger than a slot takes.")
    if (new Set(files.map((file) => file.name)).size !== files.length) throw new Error("The machine agent names a file twice.")
    if (!files.some((file) => file.name === "agent.mjs")) throw new Error("The machine agent has no agent.mjs.")
    const found = agentHash(files)
    if (found !== agent.sha256) throw new Error(`The machine agent's files hash to ${found}, not ${agent.sha256}.`)
    await mkdir(this.#agents, { recursive: true, mode: 0o700 })
    const staging = join(this.#agents, `${agent.sha256}.taking-${randomBytes(4).toString("hex")}`)
    await mkdir(staging, { mode: 0o700 })
    try {
      for (const file of files) await writeFile(join(staging, file.name), file.bytes, { mode: file.executable ? 0o700 : 0o600 })
      // Another take of the same agent may have won: it's the same files.
      if (!this.has(agent.sha256)) await rename(staging, join(this.#agents, agent.sha256)).catch((error: Error) => {
        if (!this.has(agent.sha256)) throw error
      })
    } finally {
      await rm(staging, { recursive: true, force: true })
    }
    this.#deps.log?.("a machine agent kept for slots", { agent: agent.sha256.slice(0, 12), files: files.length })
    return { sha256: agent.sha256, kept: true }
  }

  /**
   * Opens a slot for the gateway's machine `key`: its folder made, its agent started and answering. Opened again for
   * the same machine and generation, it answers the slot it opened, so a gateway's retry makes one slot.
   */
  async open(input: SlotOpen): Promise<DeviceSlot> {
    const request = SlotOpenSchema.parse(input)
    const opened = this.#opening.then(async () => {
      const records = await this.#records()
      const same = records.find((record) => record.deployment === request.deployment && record.key.machine === request.key.machine && record.key.generation === request.key.generation)
      // The gateway asked again: the slot it opened, started again only if it should run and doesn't.
      if (same) return this.#turn(same.id, async () => (same.want === "running" ? this.#start(same) : undefined)).then(() => this.#slotOf(same.id, request.deployment))
      if (!this.on) throw new Error("This machine doesn't run cloud Threads now: its person turned it off.")
      if (!this.has(request.agent)) throw new Error("This machine doesn't have the slot's agent yet: send it first.")
      const running = records.filter((record) => record.want === "running").length
      if (running >= SLOTS_RUNNING_MAX) throw new Error(`This machine runs ${SLOTS_RUNNING_MAX} cloud Threads already.`)
      const asked = { deployment: request.deployment, key: request.key, image: request.image, size: request.size, labels: request.labels, agent: request.agent, want: "running" as const }
      // The slot kept warm for it, its agent running the same build: taken as it is, its host loaded already.
      const kept = records.find((record) => record.want === "spare" && record.deployment === request.deployment && record.agent === request.agent)
      const taken = kept && await this.#take(kept.id, asked)
      if (taken) {
        this.#deps.log?.("a slot opened from the one kept warm", { slot: taken.id, deployment: taken.deployment, machine: taken.key.machine, generation: taken.key.generation })
        this.#spareSoon(request.deployment, request.agent)
        return this.#slotOf(taken.id, request.deployment)
      }
      const record: SlotRecord = { id: `s-${randomBytes(8).toString("hex")}`, ...asked, port: await this.#freePort() }
      await mkdir(this.#folder(record.id), { recursive: true, mode: 0o700 })
      await chmod(this.#root, 0o700)
      await this.#write(record)
      this.#deps.log?.("a slot opened", { slot: record.id, deployment: record.deployment, machine: record.key.machine, generation: record.key.generation })
      await this.#turn(record.id, () => this.#start(record))
      this.#spareSoon(request.deployment, request.agent)
      return this.#slotOf(record.id, request.deployment)
    })
    this.#opening = opened.catch(() => undefined)
    const slot = await opened
    if (!slot) throw new Error("The slot closed as it opened.")
    return slot
  }

  /** The deployment's slots: another deployment's are never named, nor one kept warm, which is no machine's yet. */
  async list(deployment: string): Promise<DeviceSlot[]> {
    const records = (await this.#records()).filter((record) => record.deployment === deployment && record.want !== "spare")
    return records.map((record) => this.#shown(record))
  }

  async status(input: SlotRef): Promise<DeviceSlot | null> {
    const ref = SlotRefSchema.parse(input)
    return (await this.#slotOf(ref.id, ref.deployment)) ?? null
  }

  /** Stops the slot's agent, which stops its host first; its folder stays, so a resume goes on from its files. */
  async pause(input: SlotRef): Promise<DeviceSlot> {
    const ref = SlotRefSchema.parse(input)
    return this.#turn(ref.id, async () => {
      const record = await this.#mine(ref)
      await this.#write({ ...record, want: "paused" })
      await this.#stop(record.id)
      this.#deps.log?.("a slot paused", { slot: record.id })
      return this.#shown({ ...record, want: "paused" })
    })
  }

  async resume(input: SlotRef): Promise<DeviceSlot> {
    const ref = SlotRefSchema.parse(input)
    return this.#turn(ref.id, async () => {
      const record = await this.#mine(ref)
      const running = (await this.#records()).filter((other) => other.want === "running" && other.id !== record.id).length
      if (record.want !== "running" && running >= SLOTS_RUNNING_MAX) throw new Error(`This machine runs ${SLOTS_RUNNING_MAX} cloud Threads already.`)
      const resumed = { ...record, want: "running" as const }
      await this.#write(resumed)
      await this.#start(resumed)
      this.#deps.log?.("a slot resumed", { slot: record.id })
      return (await this.#slotOf(record.id, ref.deployment))!
    })
  }

  /** Stops the slot and removes its folder: the Thread's clone and everything its agent kept. Closing a closed one does nothing. */
  async close(input: SlotRef): Promise<void> {
    const ref = SlotRefSchema.parse(input)
    await this.#turn(ref.id, async () => {
      const record = await this.#read(ref.id)
      if (!record || record.deployment !== ref.deployment) return
      await this.#stop(record.id)
      await this.#keepLogs(record.id)
      await rm(this.#folder(record.id), { recursive: true, force: true })
      this.#deps.log?.("a slot closed", { slot: record.id })
    })
  }

  /** A call of the slot's agent on its port, which listens on this machine's loopback alone. */
  async fetch(input: SlotFetch): Promise<SlotAnswer> {
    const request = SlotFetchSchema.parse(input)
    if (request.port !== SLOT_AGENT_PORT) throw new Error(`A slot serves its agent's port (${SLOT_AGENT_PORT}) alone.`)
    const record = await this.#mine(request)
    if (!this.#running.has(record.id)) throw new Error("The slot isn't running.")
    const body = request.body === undefined ? undefined : Buffer.from(request.body, "base64")
    if (body && body.length > FETCH_BYTES_MAX) throw new Error("The request is larger than a slot takes.")
    const init: RequestInit = { method: request.method, headers: request.headers, signal: AbortSignal.timeout(60_000) }
    if (body && request.method !== "GET" && request.method !== "HEAD") init.body = body
    const response = await (this.#deps.fetch ?? fetch)(`http://127.0.0.1:${record.port}${request.path}`, init)
    const bytes = Buffer.from(await response.arrayBuffer())
    if (bytes.length > FETCH_BYTES_MAX) throw new Error("The slot's answer is larger than the gateway takes.")
    const headers: Record<string, string> = {}
    response.headers.forEach((value, name) => (headers[name] = value))
    return { status: response.status, headers, body: bytes.toString("base64") }
  }

  /** As this host starts: every slot the gateway left running runs again; one whose agent this host lost is said in the log. */
  async restore(): Promise<void> {
    for (const record of await this.#records()) {
      if (record.want === "paused") continue
      // One kept warm only while the person has Threads on here.
      if (record.want === "spare" && !this.on) {
        await this.#closeSpare(record.id)
        continue
      }
      await this.#turn(record.id, () => this.#start(record)).catch((error: Error) => this.#deps.log?.("a slot didn't start again", { slot: record.id, error: error.message }))
    }
  }

  /** As this host stops: each slot's agent stops its host and leaves; they start again with this host. */
  async stop(): Promise<void> {
    await Promise.all([...this.#running.keys()].map((id) => this.#stop(id)))
  }

  #folder(id: string): string {
    return join(this.#root, id)
  }

  /**
   * A slot kept warm for the deployment's next machine, made in the background once one is taken (`open`): its agent
   * started, which starts and loads its host, so the next open takes it as it is. One at most, only while the person
   * has Threads on here, and never past the running limit. Never fails anything: a spare that doesn't start goes.
   */
  #spareSoon(deployment: string, agent: string): void {
    this.#sparing = this.#sparing.then(async () => {
      if (!this.on || !this.has(agent)) return
      const records = await this.#records()
      if (records.some((record) => record.want === "spare" && record.deployment === deployment && record.agent === agent)) return
      for (const stale of records.filter((record) => record.want === "spare")) await this.#closeSpare(stale.id)
      if (records.filter((record) => record.want === "running").length >= SLOTS_RUNNING_MAX) return
      const spare: SlotRecord = { id: `s-${randomBytes(8).toString("hex")}`, deployment, key: { machine: "spare", generation: 0 }, image: "spare", size: { vcpu: 1, memoryMiB: 1 }, labels: {}, agent, want: "spare", port: await this.#freePort() }
      await mkdir(this.#folder(spare.id), { recursive: true, mode: 0o700 })
      await this.#write(spare)
      await this.#turn(spare.id, () => this.#start(spare))
      this.#deps.log?.("a slot kept warm", { slot: spare.id, deployment })
    }).catch((error: Error) => this.#deps.log?.("a slot couldn't be kept warm", { error: error.message }))
  }

  /**
   * The slot kept warm, made the gateway's machine in its own turn: after the start that made it, which writes its
   * record once its agent answers. Taken before that, the start wrote it back to a spare, and a slot running a Thread
   * went uncounted against the limit, unlisted, and open to the next machine's open. Undefined when it's no spare by
   * then, or its agent didn't start.
   */
  async #take(id: string, asked: Omit<SlotRecord, "id" | "port" | "startedAt">): Promise<SlotRecord | undefined> {
    return this.#turn(id, async () => {
      const spare = await this.#read(id)
      if (spare?.want !== "spare" || !this.#running.has(id)) return undefined
      const taken: SlotRecord = { ...spare, ...asked }
      await this.#write(taken)
      return taken
    })
  }

  /** Stops a slot kept warm and removes it, if it's still one when its turn comes: an open may have taken it. */
  async #closeSpare(id: string): Promise<void> {
    await this.#turn(id, async () => {
      if ((await this.#read(id))?.want !== "spare") return
      await this.#stop(id)
      await rm(this.#folder(id), { recursive: true, force: true })
    })
  }

  /** Waits for the spare being made, if one is: for tests and a host that stops. */
  async settled(): Promise<void> {
    await this.#sparing
  }

  /**
   * A closed slot's agent and host logs, kept under `slot-logs/<id>` (the newest `SLOT_LOGS_KEPT`), so what it did can
   * be read after its folder is gone. Never fails the close.
   */
  async #keepLogs(id: string): Promise<void> {
    const kept = join(this.#deps.home, "slot-logs")
    try {
      await mkdir(join(kept, id), { recursive: true, mode: 0o700 })
      for (const [from, name] of [[join(this.#folder(id), "agent.log"), "agent.log"], [join(this.#folder(id), "data", "logs", "host.log"), "host.log"]] as const)
        await copyFile(from, join(kept, id, name)).catch(() => undefined)
      const all = await readdir(kept)
      const dated = await Promise.all(all.map(async (name) => ({ name, at: (await stat(join(kept, name)).catch(() => undefined))?.mtimeMs ?? 0 })))
      for (const old of dated.sort((left, right) => right.at - left.at).slice(SLOT_LOGS_KEPT)) await rm(join(kept, old.name), { recursive: true, force: true })
    } catch (error) {
      this.#deps.log?.("a closed slot's logs weren't kept", { slot: id, error: error instanceof Error ? error.message : String(error) })
    }
  }

  async #turn<Value>(id: string, work: () => Promise<Value>): Promise<Value> {
    const before = this.#turns.get(id) ?? Promise.resolve()
    const mine = before.then(work, work)
    const settled = mine.catch(() => undefined)
    this.#turns.set(id, settled)
    void settled.then(() => this.#turns.get(id) === settled && this.#turns.delete(id))
    return mine
  }

  /**
   * The device's copy of the repository a slot last ran (`repos/<owner>/<repo>.git`, whole, most recently brought up
   * to date), which a slot kept warm clones ahead (`MAKO_AGENT_PRECLONE`). Undefined while the device has none.
   */
  async #lastCopy(): Promise<string | undefined> {
    const repos = join(this.#deps.home, "repos")
    const owners: string[] = await readdir(repos).catch(() => [])
    let latest: { path: string; at: number } | undefined
    for (const owner of owners) {
      const names: string[] = await readdir(join(repos, owner)).catch(() => [])
      for (const name of names.filter((each) => each.endsWith(".git"))) {
        const path = join(repos, owner, name)
        if (!existsSync(join(path, "mako-ready"))) continue
        const times = await Promise.all(["FETCH_HEAD", "mako-ready"].map((file) => stat(join(path, file)).then((found) => found.mtimeMs, () => 0)))
        const at = Math.max(...times)
        if (!latest || at > latest.at) latest = { path, at }
      }
    }
    return latest?.path
  }

  async #start(record: SlotRecord): Promise<void> {
    if (this.#running.has(record.id)) return
    const agent = join(this.#agents, record.agent, "agent.mjs")
    if (!existsSync(agent)) throw new Error("This machine doesn't have the slot's agent.")
    const folder = this.#folder(record.id)
    let port = record.port
    if (!(await portFree(port))) {
      port = await this.#freePort()
      await this.#write({ ...record, port })
    }
    const node = this.#deps.node ?? process.execPath
    const env: NodeJS.ProcessEnv = {
      HOME: process.env.HOME,
      USER: process.env.USER,
      LANG: process.env.LANG,
      PATH: [dirname(node), ...(process.env.PATH ?? "/usr/bin:/bin").split(":")].join(":"),
      MAKO_AGENT_SLOT: folder,
      MAKO_AGENT_HOST_ROOT: this.#deps.hostRoot,
      MAKO_AGENT_PORT: String(port),
      // The device's copies of repositories, which a slot clones by reference to and keeps up to date for the next.
      MAKO_AGENT_REPOS: join(this.#deps.home, "repos"),
    }
    // A slot kept warm clones ahead the repository its device last ran, from the device's copy.
    const copy = record.want === "spare" ? await this.#lastCopy() : undefined
    if (copy) env.MAKO_AGENT_PRECLONE = copy
    const log = join(folder, "agent.log")
    const child = this.#deps.spawn ? this.#deps.spawn(agent, [], { env, log }) : spawnAgent(node, agent, env, log)
    this.#running.set(record.id, child)
    child.once("exit", (code, signal) => {
      if (this.#running.get(record.id) !== child) return
      this.#running.delete(record.id)
      this.#deps.log?.("a slot's agent left", { slot: record.id, exit: code ?? signal ?? undefined })
    })
    const deadline = (this.#deps.now ?? Date.now)() + AGENT_READY_MS
    for (;;) {
      if (child.exitCode !== null || child.signalCode !== null) throw new Error(`The slot's agent left as it started (${child.exitCode ?? child.signalCode}); see ${log}.`)
      const answered = await (this.#deps.fetch ?? fetch)(`http://127.0.0.1:${port}/state`, { signal: AbortSignal.timeout(2_000) }).then((response) => response.ok, () => false)
      if (answered) break
      if ((this.#deps.now ?? Date.now)() > deadline) {
        await this.#stop(record.id)
        throw new Error(`The slot's agent didn't answer within ${AGENT_READY_MS / 1000} s; see ${log}.`)
      }
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    await this.#write({ ...record, port, startedAt: new Date((this.#deps.now ?? Date.now)()).toISOString() })
    this.#deps.log?.("a slot's agent started", { slot: record.id, agent: record.agent, port })
  }

  async #stop(id: string): Promise<void> {
    const child = this.#running.get(id)
    if (!child) return
    this.#running.delete(id)
    if (child.exitCode !== null || child.signalCode !== null) return
    const left = new Promise<void>((resolve) => child.once("exit", () => resolve()))
    child.kill("SIGTERM")
    const timer = setTimeout(() => child.kill("SIGKILL"), AGENT_STOP_MS)
    await left
    clearTimeout(timer)
  }

  async #freePort(): Promise<number> {
    if (this.#deps.freePort) return this.#deps.freePort()
    const taken = new Set((await this.#records()).map((record) => record.port))
    for (;;) {
      const port = await systemPort()
      if (!taken.has(port)) return port
    }
  }

  #shown(record: SlotRecord): DeviceSlot {
    const running = this.#running.has(record.id)
    const state = running ? "running" : record.want === "paused" ? "paused" : "stopped"
    const slot: DeviceSlot = { id: record.id, labels: record.labels, image: record.image, size: record.size, state }
    if (running && record.startedAt) slot.startedAt = record.startedAt
    return slot
  }

  async #slotOf(id: string, deployment: string): Promise<DeviceSlot | undefined> {
    const record = await this.#read(id)
    return record && record.deployment === deployment && record.want !== "spare" ? this.#shown(record) : undefined
  }

  async #mine(ref: SlotRef): Promise<SlotRecord> {
    const record = await this.#read(ref.id)
    if (!record || record.deployment !== ref.deployment || record.want === "spare") throw new Error("No such slot on this machine.")
    return record
  }

  async #read(id: string): Promise<SlotRecord | undefined> {
    if (!SLOT_ID.test(id)) return undefined
    const text = await readFile(join(this.#folder(id), "slot.json"), "utf8").catch(() => undefined)
    if (text === undefined) return undefined
    const parsed = SlotRecordSchema.safeParse(JSON.parse(text))
    return parsed.success && parsed.data.id === id ? parsed.data : undefined
  }

  async #records(): Promise<SlotRecord[]> {
    const names: string[] = await readdir(this.#root).catch(() => [])
    const records = await Promise.all(names.filter((name) => SLOT_ID.test(name)).map((name) => this.#read(name)))
    return records.filter((record): record is SlotRecord => record !== undefined)
  }

  async #write(record: SlotRecord): Promise<void> {
    await writeFileAtomically(join(this.#folder(record.id), "slot.json"), JSON.stringify(record), { mode: 0o600 })
  }
}

/** Names in the order of their UTF-16 code units, the same wherever it's sorted (never a locale's). */
const byName = (left: { name: string }, right: { name: string }): number => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0)

/** The sha256 the gateway names an agent by: each file's name, NUL, its bytes, NUL, in order of name's code units. */
export function agentHash(files: ReadonlyArray<{ name: string; bytes: Uint8Array }>): string {
  const hash = createHash("sha256")
  for (const file of [...files].sort(byName)) hash.update(file.name).update("\0").update(file.bytes).update("\0")
  return hash.digest("hex")
}

function spawnAgent(node: string, agent: string, env: NodeJS.ProcessEnv, log: string): ChildProcess {
  const out = createWriteStream(log, { flags: "a", mode: 0o600 })
  const child = hostSpawn(node, [agent], { env, cwd: dirname(log), stdio: ["ignore", "pipe", "pipe"] })
  child.stdout?.pipe(out, { end: false })
  child.stderr?.pipe(out, { end: false })
  child.once("exit", () => out.end())
  return child
}

function systemPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const port = AddressSchema.safeParse(server.address()).data?.port
      server.close(() => (port ? resolve(port) : reject(new Error("no port"))))
    })
  })
}

function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer()
    server.once("error", () => resolve(false))
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)))
  })
}
