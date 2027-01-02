import { randomUUID } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { mkdir } from "node:fs/promises"
import { Socket } from "node:net"
import { dirname, join } from "node:path"
import { createInterface } from "node:readline"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import {
  Payload,
  PROTOCOL_VERSION,
  RuntimeRefusedError,
  RuntimeThreads,
  decodeOperation,
  encodeReply,
  problem,
  problemType,
  runtimeLinkOverSocket,
  type GatewayFrame,
  type LiveForm,
  type LocalSeqStore,
  type MediaHandler,
  type Problem,
  type Reply,
  type RuntimeLink,
  type ServedRuntime,
} from "@mako/protocol"
import { z } from "zod"
import { errorMessage } from "../base/error-message.js"
import { heavy } from "../base/heavy-packages.js"
import { followHostLog, hostLog, hostWarn, type HostLogLine } from "../base/host-log.js"
import { cpuBetween, describeCpu, describeThreads, sampleCpu, type CpuSample } from "./process-cpu.js"
import { HostProfiler } from "./host-profile.js"
import type { CloudAccountSignIn, CloudSignIn, CloudSignInInstall, CloudWantedAccount } from "../contracts/cloud-sign-ins.js"
import type { GitHubPerson } from "../contracts/github-person.js"
import { AgentMessageSchema, DESKTOP_AGENT_OLDER, DESKTOP_OFF, MACHINE_AGENT_PROTOCOL, type AgentMessage, type MachineDesktopAnswer, type ArtifactCapState, type CarriedFile, type HostMessage, type MachineRuntimeState, type MachineRefresh, type PreparedSetup } from "../contracts/machine-agent.js"
import type { RuntimeEvent, RuntimeEventChannel } from "../contracts/runtime-value.js"
import { sampledTrace } from "../contracts/correlation.js"
import { operationFields, replyFields } from "../contracts/gateway-host-calls.js"
import { OperationLog, CarriedOperations, gatewayCompactLine, gatewayEventLine, hostOperationHandler, type DirectSink, type HostInvoke, PortRelay, serveHostThroughGateway, SshRelay } from "../transport/index.js"
import { appPorts } from "./app-ports.js"
import { CloudLink, type CloudLinkEnding, type CloudLinkState } from "./cloud-link.js"
import { ACTIVITY_HEARTBEAT_MS } from "@mako/protocol"
import { MACHINE_RESTORE_TRIES, MachineRestoreStepSchema, machineRestorePath, type MachineRestoreFailure } from "@mako/protocol/saves"
import type { LifecycleWork } from "../contracts/app-lifecycle.js"
/** The gateway a machine works through: where, as which machine, with which credential. */
export type MachineGatewayLink = { gatewayUrl: string; machine: string; credential: string }

type Link = Extract<AgentMessage, { type: "link" }>
type SignIns = Extract<AgentMessage, { type: "sign-ins" }>

export type MachineRuntimeOptions = {
  /** The agent's end: a socket carrying a JSON message per line each way. */
  agent: NodeJS.ReadWriteStream
  /** The machine's signed files and nothing else (`readSignedFile`): what a phone's transcript draws its media from (`PortRelay`). */
  signedFiles?: (request: Request) => Promise<Response>
  invoke: HostInvoke
  version: string
  build: string
  /** Where the numbers reserved for each Thread's events are kept, so a restarted host never reuses one. */
  dataRoot: string
  /**
   * Writes the sign-ins the agent gave where each harness reads them, secret files kept in `secrets`.
   * `accounts`: those its Thread is pinned to, by name (protocol 14). `wanted` asks the agent for them: now, and at
   * each of its reads after.
   */
  installSignIns(signIns: readonly CloudSignIn[], secrets: string, accounts: readonly CloudAccountSignIn[] | undefined, wanted: (accounts: CloudWantedAccount[]) => void): Promise<CloudSignInInstall[]>
  /**
   * Makes the folder the agent prepared the one every caller's tabs open in.
   * `folder`: on a slot, the folder moves name for it (`SlotFolders`).
   */
  openWorkspace(path: string, folder?: string): Promise<void>
  /** The project's carried files the agent placed in the checkout, each with the variables it defines; never a value. */
  carriedFiles?(files: readonly CarriedFile[]): void
  /**
   * The agent couldn't make the Thread's folder: why, said by whatever needs the folder later (`problem`, with the step
   * and the path; `reason`, the agent's words alone).
   */
  workspaceFailed?(problem: string, reason: string): void
  /**
   * What a start does first in a folder, done ahead: a project base's, before its snapshot, with the recipe's setup
   * (`setup`: the account's version to run, else the committed one); answers what the setup did.
   */
  prepareFolder(path: string, setup?: { version?: number; recipe?: unknown }): Promise<PreparedSetup | void>
  /** Runs the recipe's refresh in the workspace (`why`: it opened, or the machine woke); undefined for a recipe with none. */
  refresh?(path: string, why: string): Promise<MachineRefresh | undefined>
  /** What `harness`'s start runs first, run ahead as the machine boots; undefined for a harness without it. */
  prefetchStart(harness: string): Promise<{ answered: boolean; stopped: boolean; ms: number; readMiB: number; readMs: number } | undefined>
  /** What `harness`'s start asks its service first, asked once its sign-in is installed; undefined for a harness without it. */
  prefetchSignedIn(harness: string): Promise<{ ms: number } | undefined>
  /** What the host is working on, as its lifecycle lists it: what the machine reports, so its Thread keeps it running. */
  work(): LifecycleWork[]
  /**
   * What tells the account's list of its Sessions, and relays a watched conversation's live updates
   * (`SessionPublisher`, which composition makes): reported on its link at the publisher's change and reconcile deadlines
   * (`reportSessions`), and told what's watched there.
   */
  sessions?: SessionPublishing | undefined
  /** The live streams its Threads' clients watch, such as a preview's video, once the host's core has loaded. */
  media(): MediaHandler | undefined
  /** The gateway the machine works through, as its agent linked it: what keeps its records and recipes in step. Null once silenced. */
  linked?(link: MachineGatewayLink | null): Promise<void>
  /**
   * The link went on after a pause with nothing renewed (a wake, or the agent's same link again): a request the pause
   * lost must not hold up the next, so the account's preferences stop waiting for it (`PreferenceStore.resumed`).
   */
  resumed?(): void
  /**
   * Restores the Thread's save of an earlier generation (`restoreSave`), before this generation's runtime connects;
   * answers what it restored, or undefined when there was nothing to.
   */
  restore?(link: MachineGatewayLink, generation: number): Promise<{ from: number; ms: number } | undefined>
  /**
   * Tells the Thread's object that the restore failed `MACHINE_RESTORE_TRIES` times and this machine won't connect
   * (`machineRestorePath`): answers whether it heard. Its object fails the move rather than make another machine.
   */
  restoreFailed?(link: MachineGatewayLink, failure: MachineRestoreFailure): Promise<boolean>
  /** Test override for `RESTORE_BACKOFF_MS` and `RESTORE_TELL_MS`, the waits between restore tries and between tells. */
  restoreBackoffMs?: readonly number[]
  /** The machine tracker (`MachineSaves`): told whether anything works, and asked for a save a turn's end waits for. */
  saves?: { working(busy: boolean): void; settle(why: string): Promise<void> }
  /** The machine's recordings and artifacts against their caps (`MachineArtifacts`), once the core has loaded. */
  artifacts?(): ArtifactCapState | undefined
  /** Every process's CPU time so far (`/proc`); undefined off Linux. Tests give their own. */
  sampleCpu?: () => Promise<CpuSample | undefined>
  /** Whether to profile the host's own JavaScript while a launch runs (`MAKO_LAUNCH_PROFILE=1`); off unless asked. */
  profileHost?: boolean
  now?: () => number
}

/** What the machine asks of the publisher of its Sessions (`SessionPublisher`). */
export type SessionPublishing = {
  report(current: { link: RuntimeLink; served: Pick<ServedRuntime, "version" | "sessions" | "live" | "ephemeral"> } | undefined): void
  /** The link is up and served: watched conversations go out on it at once, not from the next report. */
  linked(current: { link: RuntimeLink; served: Pick<ServedRuntime, "version" | "sessions" | "live" | "ephemeral"> }): void
  watch(link: RuntimeLink, conversations: readonly string[], after?: Readonly<Record<string, number>>, forms?: Readonly<Record<string, LiveForm>>): void
  /** Where the device's direct watchers are (`DirectSink`), or none: a Mac's and a Linux machine's, never a cloud machine's. */
  direct?(sink: DirectSink | undefined, recheckReaders?: () => void): void
  /** Whether `conversation` may be read elsewhere now: false once it's no longer published from here (unpublished, archived). */
  published?(conversation: string): boolean
}

/** A stream's frames come as often as its acks; they change nothing the agent hears about. */
const MEDIA_FRAMES: ReadonlySet<GatewayFrame["type"]> = new Set(["media-watch", "media-ack", "media-unwatch", "port-open", "port-socket", "ssh-open"])

/**
 * Host-wide readings about this machine's own harnesses and accounts. No client of a cloud Thread reads them (the
 * desktop follows its conversations' batches), and they come every few minutes whether or not anything works, so
 * they don't go into the Thread's stream.
 */
const MACHINE_ONLY_EVENTS: ReadonlySet<string> = new Set(["account-usage", "account-usage-spent", "account-catalog", "account-cooldown", "harness-profile", "harness-descriptors", "runtime-updates"])

/**
 * Passing state: what a reader takes in the moment and is worth nothing after, sent as often as it changes. A Thread's
 * stream is its log, every event numbered and kept in its object's storage, so none of these goes into it:
 * - `tool-steps`, a running `mako-computer` js call's steps, up to four times a second while it runs;
 * - `view-hint`, a window's hint to look at a view again (the apps one goes to a watched conversation's watchers as
 *   passing state of its own, `conversation-app-hint`, which never comes here);
 * - `file-changed`, the file a window's viewer holds changed on disk;
 * - `control-pointer`, where the agent's pointer goes next on a watched tab, a few times a second while it acts.
 * They reach a Thread's readers as passing state instead (`passing`). `control-activity` is passing too, but a Mac reads a machine's from its
 * Thread's stream for that Thread's control previews (`CloudConversations`), so it stays there until a Thread's
 * stream carries passing state outside its log.
 */
export const PASSING_EVENTS: ReadonlySet<string> = new Set(["tool-steps", "view-hint", "file-changed", "control-pointer"])

/** How long a move's arrival waits for the agent to place the store's carried files again before it goes on without. */
const CARRIED_REFRESH_MS = 20_000
/** How long a pull request waits to hear whether it goes as its person: one ask of the account, which takes well under a second. */
const PERSON_REFRESH_MS = 15_000
/** The longest an agent's computer use waits for the machine's desktop to start: a cold machine took 2.4 s (2026-12-04). */
const DESKTOP_START_MS = 30_000
/** How long a host that hasn't heard its agent's desktop yet waits for it before taking the agent for an older one. */
const DESKTOP_HEARD_MS = 3_000
/** A clock that moved this much more than the timer that read it was asleep: the machine was paused, or copied. */
const RESUMED_GAP_MS = 3_000
/** Between tries of a restore that failed, `MACHINE_RESTORE_TRIES` in all: well inside the 2 minutes a silent machine has. */
const RESTORE_BACKOFF_MS = [1_000, 2_000, 5_000, 10_000]
/** Between tries of telling the Thread's object that the restore failed, while it can't be reached. */
const RESTORE_TELL_MS = [1_000, 5_000, 15_000, 30_000]
const TICK_MS = 1_000
const REPORT_MS = 200
/** The longest a link waits on the workspace opening: past it, the machine answers from its home instead of not at all. */
const LINK_WAIT_MS = 30_000
/** Scopes a start's timeline shows every line of; of any other scope, only warnings and errors. */
const TIMELINE_SCOPES = new Set(["machine", "packages", "loop"])
/** A field longer than this is cut on its way to the agent, whose log keeps a few hundred lines. */
const TIMELINE_FIELD_CHARS = 300

/** Whether a line belongs on a start's timeline (`npm run timeline`): each launch phase as it ends, never as it starts. */
function onTimeline(line: HostLogLine): boolean {
  if (line.level !== "info") return true
  if (line.scope === "provider-startup") return line.fields?.state !== "started"
  return TIMELINE_SCOPES.has(line.scope)
}

/**
 * The Thread's object told the restore failed (`machineRestorePath`): true once it took it, false from a gateway that
 * doesn't know the route; a network failure or a 5xx throws, to be tried again.
 */
export async function tellRestoreFailed(link: MachineGatewayLink, failure: MachineRestoreFailure): Promise<boolean> {
  const { fetch: fetchWith } = await heavy.undici.load("telling the Thread a restore failed")
  const response = await fetchWith(new URL(machineRestorePath(link.machine), link.gatewayUrl), {
    method: "PUT",
    headers: { authorization: `Bearer ${link.credential}`, "content-type": "application/json" },
    body: JSON.stringify(failure),
    signal: AbortSignal.timeout(15_000),
  })
  await response.body?.cancel()
  if (response.ok) return true
  if (response.status === 404 || response.status === 405) return false
  throw new Error(`the cloud answered ${response.status}`)
}

/** How long a held call waits for placement. A checkout cannot safely run at the deadline. */
export const BORROW_HOLD_MS = 90_000

/** Both steps can clean the checkout or verify its files while a carried file is being linked and excluded from Git. */
function appliesCheckout(channel: string): boolean {
  return channel === "mako:move-stage" || channel === "mako:move-arrive"
}

/** Reads, move coordination and a session opened without a first message can run during placement. */
function goesOnWhilePlacing(channel: string, args: readonly unknown[], reads: ReadonlySet<string>): boolean {
  if (appliesCheckout(channel)) return false
  if (reads.has(channel) || channel.startsWith("mako:move-")) return true
  if (channel !== "mako:live-start") return false
  const options = LiveStartPeekSchema.safeParse(args[2])
  return options.success && options.data.initialRequest === undefined
}

/** Of a start's options, whether it sends a first message. */
const LiveStartPeekSchema = z.lazy(() => z.object({ initialRequest: z.unknown().optional() }).loose())

/**
 * The host on a cloud machine, served to its Thread's object as the machine's runtime (`m-<16 hex>.g<generation>`).
 * The agent says which runtime to be and with which credential; the host connects, answers the Thread's operations
 * through the same dispatcher as its socket, and sends every event its clients would see as the Thread's events,
 * numbered and kept until the Thread has them on disk. A new link from the agent replaces the old; an unlink silences
 * it until the next.
 *
 * Waking is fast on purpose: a connection from before a pause is dead, so a clock that jumped, or the agent saying
 * so, reconnects at once rather than at the next missed ping.
 */
export class MachineRuntime {
  readonly #options: MachineRuntimeOptions
  readonly #now: () => number
  readonly #numbers: FileNumbers
  #link: Link | undefined
  #threads: RuntimeThreads | undefined
  /** The operations the agent carried as the machine woke, each run once whichever way it came (`#carriedOperation`). */
  readonly #carriedLog = new OperationLog("machine")
  readonly #handleCarried: ReturnType<typeof hostOperationHandler>
  readonly #carriedOperations = new CarriedOperations()
  #cloud: CloudLink | undefined
  #served: ServedRuntime | undefined
  #state: MachineRuntimeState
  #report: NodeJS.Timeout | undefined
  #tick: NodeJS.Timeout | undefined
  #lastTick: number
  #stopped = false
  /** While its agent places what the Thread borrows (`borrow-placing` until `borrow-placed`): what a held call waits for. */
  #placing: { done: Promise<void>; end(): void; since: number } | undefined
  #unfollow: (() => void) | undefined
  /** A move's arrival waiting for the agent to place the carried files again, by its request's id. */
  readonly #carriedAsked = new Map<string, (answer: { files: CarriedFile[]; problem?: string } | undefined) => void>()
  readonly #personAsked = new Map<string, (person: GitHubPerson) => void>()
  /** The desktop as the agent last said (protocol 15); none from an agent that predates desktops. */
  #desktop: Extract<AgentMessage, { type: "desktop" }> | undefined
  #desktopHeard: () => void = () => {}
  readonly #desktopFirst = new Promise<void>((resolve) => (this.#desktopHeard = resolve))
  readonly #desktopAsked = new Map<string, (said: Extract<AgentMessage, { type: "desktop" }>) => void>()
  /** One install at a time; sign-ins that arrive during one are installed after it, the newest only. */
  #installing: Promise<void> | undefined
  /** The harness the machine was asked to run a start ahead for, and the installs its signed-in stage last ran after. */
  #ahead: string | undefined
  /** Each harness launch running, by its CPU sample at its start and whether it profiles the host. */
  readonly #launches = new Map<string, { cpu: Promise<CpuSample | undefined>; profiling: Promise<boolean> }>()
  readonly #profiler = new HostProfiler()
  #warmedAfter: readonly CloudSignInInstall[] | undefined
  #nextSignIns: SignIns | undefined
  /** The workspace opened or opening, so the agent saying it again doesn't open it again. */
  #workspace: string | undefined
  /** While it opens, a link waits, so the Thread's first call runs in the workspace rather than the home folder. */
  #opening: Promise<void> | undefined
  #heldLink: Link | undefined
  /** What this machine last told its Thread of its work, on which link and for which Threads, and when. */
  #activity: { served: ServedRuntime; claims: string; busy: boolean; at: number } | undefined
  /** The save a turn's end waits for before idle is said, and whether it has landed since the work last ran. */
  #idleSaving: Promise<void> | undefined
  #idleSaved = false
  /** The runtime restoring its Thread's save, which connects once that's done. */
  #restoring: string | undefined
  /** The link the served runtime runs on: what's watched belongs to it. */
  #servedLink: RuntimeLink | undefined
  /** Where the machine's SSH server listens on the loopback, as the agent said; every link's streams reach it. */
  #sshPort: number | undefined
  readonly #ssh = new SshRelay({ port: () => this.#sshPort })
  /** A watch that comes before the core has loaded ends; its viewer asks again when the agent next acts. */
  readonly #media: MediaHandler = {
    watch: (stream, threadId, request, sender) => {
      const media = this.#options.media()
      if (media) return media.watch(stream, threadId, request, sender)
      sender.end(problem("unavailable", "The machine's host is still starting", randomUUID(), "not-applied", { status: 503 }))
    },
    acked: (stream, received) => this.#options.media()?.acked(stream, received),
    unwatched: (stream) => this.#options.media()?.unwatched(stream),
  }

  constructor(options: MachineRuntimeOptions) {
    this.#options = options
    this.#handleCarried = hostOperationHandler({ invoke: options.invoke, route: "carried" })
    this.#now = options.now ?? Date.now
    this.#numbers = new FileNumbers(join(options.dataRoot, "cloud", "machine-numbers.json"))
    this.#state = { link: "none", since: this.#iso(), enrolls: 0, threads: [], events: { emitted: 0, invalidated: 0, dropped: 0 }, resumes: 0, signIns: [] }
    this.#lastTick = this.#now()
  }

  start(): void {
    this.#unfollow = followHostLog((line) => {
      this.#launchCpu(line)
      this.#toTimeline(line)
    })
    const lines = createInterface({ input: this.#options.agent, crlfDelay: Infinity })
    lines.on("line", (line) => this.#fromAgent(line))
    lines.on("close", () => {
      // The agent went: it starts the host again with a fresh channel, so this one has nothing left to do.
      if (!this.#stopped) hostWarn("machine", "the agent's channel closed")
    })
    this.#options.agent.on("error", (error: Error) => hostWarn("machine", "the agent's channel failed", { error: error.message }))
    this.#send({ type: "hello", protocol: MACHINE_AGENT_PROTOCOL, pid: process.pid, version: this.#options.version, build: this.#options.build })
    this.#tick = setInterval(() => this.#watchClock(), TICK_MS)
    this.#tick.unref()
  }

  /**
   * What a call of the gateway's waits for before it runs: undefined at once, unless the agent is still placing what
   * the Thread borrows and the call may apply a checkout or start a turn (`goesOnWhilePlacing`); then until it's placed, or `BORROW_HOLD_MS`.
   */
  held(channel: string, args: readonly unknown[], reads: ReadonlySet<string>): Promise<void> | undefined {
    const placing = this.#placing
    if (!placing || goesOnWhilePlacing(channel, args, reads)) return undefined
    const began = this.#now()
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => {
        if (appliesCheckout(channel)) return reject(new Error("The machine is still placing this Thread’s files. The checkout hasn’t started."))
        hostWarn("machine", "what the Thread borrows wasn't placed in time; the call goes on", { channel, waitedMs: BORROW_HOLD_MS })
        resolve()
      }, BORROW_HOLD_MS)
      timer.unref()
    })
    return Promise.race([placing.done, late]).finally(() => {
      clearTimeout(timer)
      hostLog("machine", "a call waited for what the Thread borrows", { channel, ms: this.#now() - began })
    })
  }

  stop(): void {
    this.#stopped = true
    this.#unfollow?.()
    clearInterval(this.#tick)
    clearTimeout(this.#report)
    this.#cloud?.stop()
    this.#cloud = undefined
    this.#served = undefined
    this.#options.sessions?.report(undefined)
  }

  /**
   * Passing state for the Threads this runtime runs (`PASSING_EVENTS`, routed by its conversation): to each Thread's
   * readers now, as a `passing` frame its object relays and never logs (link version 28). A gateway on an older link
   * gets none, and the Thread's readers see the running call without its steps.
   */
  passing(event: RuntimeEvent): void {
    const threads = this.#threads
    if (!threads) return
    const line = gatewayEventLine("event", event)
    if (line.fit !== "whole") return
    const payload = Payload.encoded(line.text)
    for (const { threadId } of threads.claims()) threads.passing(threadId, payload, event.trace)
  }

  /**
   * One of the host's events, as every client of its socket gets it, for the Threads this runtime runs. A live
   * batch too large to send becomes the notice that its history changed, which readers answer by reading it.
   */
  event(channel: RuntimeEventChannel, event: RuntimeEvent): void {
    const threads = this.#threads
    if (!threads) return
    // Named on the event as the host emits it, so a stream's batches are never parsed to find out.
    if (event.type !== undefined && (MACHINE_ONLY_EVENTS.has(event.type) || PASSING_EVENTS.has(event.type))) return
    const claims = threads.claims()
    if (!claims.length) return
    const line = gatewayEventLine(channel, event)
    if (line.fit === "too-large") {
      this.#state.events.dropped += 1
      hostWarn("machine", "an event too large for the Thread wasn't sent", { type: line.type, bytes: line.bytes })
      return this.#changed()
    }
    if (line.fit === "reread") this.#state.events.invalidated += 1
    const payload = Payload.encoded(line.text)
    const compactLine = gatewayCompactLine(event)
    const compact = compactLine === undefined ? undefined : Payload.encoded(compactLine)
    // A sampled update's trace rides as the event's correlation ID, which the Thread logs and gives each reader.
    for (const { threadId } of claims) threads.emit(threadId, payload, event.trace, compact)
    const trace = sampledTrace(event.trace)
    if (trace) hostLog("sync", "traced update sent", { trace })
    this.#state.events.emitted += 1
    this.#changed()
  }

  #fromAgent(line: string): void {
    if (!line.trim()) return
    let message: AgentMessage
    try {
      message = AgentMessageSchema.parse(JSON.parse(line))
    } catch (error) {
      hostWarn("machine", "the agent sent something that isn't a message", { error: error instanceof Error ? error.message : String(error) })
      return
    }
    switch (message.type) {
      case "link":
        if (this.#opening) {
          this.#heldLink = message
          return
        }
        return this.#linkTo(message)
      case "unlink":
        this.#heldLink = undefined
        return this.#unlink(message.reason)
      case "wake":
        hostLog("machine", "the agent says the machine woke; connecting again now")
        return this.#woke()
      case "inspect":
        return this.#publish()
      case "sign-ins":
        return this.#install(message)
      case "workspace":
        return this.#openWorkspace(message.path, message.folder)
      case "borrow-placing": {
        if (this.#placing) return
        let end = () => {}
        const done = new Promise<void>((resolve) => (end = resolve))
        this.#placing = { done, end, since: this.#now() }
        hostLog("machine", "linked while what the Thread borrows is placed; checkouts and turns wait for it")
        return
      }
      case "borrow-placed": {
        const placing = this.#placing
        this.#placing = undefined
        placing?.end()
        if (placing) hostLog("machine", "what the Thread borrows is placed", { ms: this.#now() - placing.since })
        return
      }
      case "workspace-failed": {
        const problem = `the agent's ${message.step} failed${message.path ? ` for ${message.path}` : ""}: ${message.reason}`
        hostWarn("machine", "the Thread's folder wasn't made", { step: message.step, reason: message.reason })
        return this.#options.workspaceFailed?.(problem, message.reason)
      }
      case "prepare":
        return void this.#prepare(message.path, message.setup)
      case "prefetch":
        return void this.#prefetch(message.harness)
      case "carried-files":
        return this.#carried(message)
      case "carried":
        return void this.#carriedOperation(message)
      case "github-person": {
        const answer = this.#personAsked.get(message.answers)
        this.#personAsked.delete(message.answers)
        return answer?.(message.person)
      }
      case "ssh":
        hostLog("machine", "the machine serves SSH", { port: message.port })
        this.#sshPort = message.port
        return
      case "desktop": {
        this.#desktop = message
        this.#desktopHeard()
        if (!message.answers) return
        const answer = this.#desktopAsked.get(message.answers)
        this.#desktopAsked.delete(message.answers)
        return answer?.(message)
      }
    }
  }

  /**
   * An operation the Thread handed the agent as the machine woke, ahead of the link (protocol 16): run as the link runs
   * one, refused as fenced unless this runtime runs the Thread under that generation, and once, by its id, whichever of
   * the agent and the link brings it first (`CarriedOperations`). A host with no Thread yet (before its first link)
   * refuses it as not applied, and the link brings it.
   */
  async #carriedOperation(message: Extract<AgentMessage, { type: "carried" }>): Promise<void> {
    let reply: Reply
    let operationId = message.id
    try {
      const operation = decodeOperation(message.operation)
      operationId = operation.id
      const current = this.#threads?.generation(message.threadId)
      if (operation.target.kind !== "thread" || operation.target.threadId !== message.threadId || current !== message.generation) {
        reply = { v: PROTOCOL_VERSION, id: operation.id, ok: false, problem: problem("fenced", "This runtime doesn't run the Thread under that generation", operation.correlationId, "not-applied", { status: 409, generation: current ?? 0 }) }
        this.#carriedLog.warn("refused operation", { ...operationFields(operation), ...replyFields(reply), stage: "receive", route: "carried" })
      } else reply = await this.#carriedOperations.run(operation, this.#handleCarried)
    } catch {
      this.#carriedLog.warn("a carried operation couldn't be read", { route: "carried", stage: "receive", outcome: "refused", reason: "bad-request" })
      reply = { v: PROTOCOL_VERSION, id: operationId, ok: false, problem: problem("bad-request", "The carried operation couldn't be read", operationId, "not-applied", { status: 400 }) }
    }
    this.#send({ type: "carried-reply", id: message.id, reply: encodeReply(reply) })
  }

  async #prefetch(harness: string): Promise<void> {
    this.#ahead = harness
    this.#warmSignedIn()
    const outcome = await this.#options.prefetchStart(harness).catch((error: Error) => {
      hostWarn("machine", "a start wasn't run ahead", { harness, error: error.message })
      return undefined
    })
    if (outcome) hostLog("machine", "a start was run ahead", { harness, ms: outcome.ms, answered: outcome.answered, stopped: outcome.stopped, readMiB: outcome.readMiB, readMs: outcome.readMs })
  }

  /**
   * The signed-in stage of the start run ahead, once both are known: the harness it was asked for and its sign-in
   * installed, whichever comes first. Again after a later install, which may be another account.
   */
  #warmSignedIn(): void {
    const harness = this.#ahead
    const installs = this.#state.signIns
    if (!harness || installs === this.#warmedAfter || !installs.some((install) => install.harness === harness && install.status === "installed")) return
    this.#warmedAfter = installs
    void this.#options.prefetchSignedIn(harness).then((outcome) => {
      if (outcome) hostLog("machine", "a start's sign-in stage was run ahead", { harness, ms: outcome.ms })
    }, (error: Error) => hostWarn("machine", "a start's sign-in stage wasn't run ahead", { harness, error: error.message }))
  }

  /**
   * What used the machine's CPU while each harness launch ran, said once it ends: a start that's slow on a copy and
   * quick on an idle one is slow for what ran beside it, which no phase of its own names.
   */
  #launchCpu(line: HostLogLine): void {
    const fields = line.fields
    if (line.scope !== "provider-startup" || fields?.phase !== "launch") return
    const key = `${String(fields.provider)}:${String(fields.attempt)}`
    const sample = this.#options.sampleCpu ?? sampleCpu
    if (fields.state === "started") {
      // The host's own share taken apart by file, for one launch at a time.
      const profiling = this.#options.profileHost ? this.#profiler.start().catch(() => false) : Promise.resolve(false)
      this.#launches.set(key, { cpu: sample().catch(() => undefined), profiling })
      return
    }
    const launch = this.#launches.get(key)
    this.#launches.delete(key)
    if (!launch) return
    void Promise.all([launch.cpu, sample().catch(() => undefined), launch.profiling.then((on) => (on ? this.#profiler.stop() : undefined))]).then(([start, end, host]) => {
      if (!start || !end) return
      hostLog("machine", "cpu while a harness started", {
        harness: String(fields.provider),
        conversation: String(fields.conversation).slice(0, 8),
        cpu: describeCpu(cpuBetween(start, end)),
        threads: describeThreads(cpuBetween(start, end)) || undefined,
        host: host?.length ? host.map((entry) => `${entry.file} ${entry.seconds.toFixed(2)} s`).join(", ") : undefined,
      })
    })
  }

  /** A line of the host's for the agent's log, when it's one a start's timeline shows and the channel can take it. */
  #toTimeline(line: HostLogLine): void {
    // A broken channel's own warning would come back here.
    if (this.#stopped || !this.#options.agent.writable || !onTimeline(line)) return
    const fields: Record<string, string | number | boolean | null> = {}
    for (const [key, value] of Object.entries(line.fields ?? {})) {
      if (value === undefined) continue
      const text = String(value)
      fields[key] = text.length > TIMELINE_FIELD_CHARS ? `${text.slice(0, TIMELINE_FIELD_CHARS)}…` : value
    }
    this.#send({ type: "log", at: new Date(this.#now()).toISOString(), level: line.level, scope: line.scope, message: line.message, fields })
  }

  async #prepare(path: string, given?: { version?: number; recipe?: unknown }): Promise<void> {
    const began = performance.now()
    let setup: PreparedSetup | undefined
    const ok = await this.#options.prepareFolder(path, given).then((done) => {
      setup = done ?? undefined
      return true
    }, (error: Error) => {
      hostWarn("machine", "the folder wasn't prepared; its start does it", { path, error: error.message })
      return false
    })
    const ms = Math.round(performance.now() - began)
    if (ok) hostLog("machine", "folder prepared", { path, ms, setup: setup ? `${setup.source}${setup.version ? ` ${setup.version}` : ""} ${setup.ok ? "passed" : "failed"} in ${setup.ms} ms` : undefined })
    const prepared: Extract<HostMessage, { type: "prepared" }> = { type: "prepared", path, ms, ok }
    if (setup) prepared.setup = setup
    this.#send(prepared)
  }

  /** The recipe's refresh in the workspace, said in the machine's state; a failure is said there and in the log, never retried here. */
  #refresh(path: string, why: string): void {
    const refresh = this.#options.refresh
    if (!refresh) return
    void refresh(path, why).then((done) => {
      if (!done) return
      this.#state.refresh = done
      if (done.ok) hostLog("machine", "the recipe's refresh ran", { path, why, ms: done.ms })
      else hostWarn("machine", "the recipe's refresh failed", { path, why, ms: done.ms, failed: done.failed })
      this.#publish()
    }, (error: Error) => hostWarn("machine", "the recipe's refresh didn't run", { path, why, error: error.message }))
  }

  #openWorkspace(path: string, folder?: string): void {
    if (this.#workspace === path) return
    this.#workspace = path
    const settled = (status: "opened" | "failed", reason?: string) => {
      if (this.#workspace !== path) return
      if (status === "failed") this.#workspace = undefined
      const workspace: NonNullable<MachineRuntimeState["workspace"]> = { path, status, at: this.#iso() }
      if (reason) workspace.reason = reason
      this.#state.workspace = workspace
      if (status === "opened") {
        hostLog("machine", "workspace opened", { path })
        this.#refresh(path, "the workspace opened")
      }
      else hostWarn("machine", "the workspace didn't open", { path, reason })
      this.#publish()
    }
    const opened = this.#options.openWorkspace(path, folder).then(() => settled("opened"), (error: Error) => settled("failed", error.message))
    let timer: NodeJS.Timeout | undefined
    const waited = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        hostWarn("machine", "the workspace is still opening; linking without waiting", { path, waitedMs: LINK_WAIT_MS })
        resolve()
      }, LINK_WAIT_MS)
      timer.unref()
    })
    const opening = Promise.race([opened, waited]).finally(() => {
      clearTimeout(timer)
      if (this.#opening !== opening) return
      this.#opening = undefined
      const held = this.#heldLink
      this.#heldLink = undefined
      if (held) this.#linkTo(held)
    })
    this.#opening = opening
  }

  #install(message: SignIns): void {
    this.#nextSignIns = message
    if (this.#installing) return
    const next = async () => {
      while (this.#nextSignIns) {
        const { signIns, secrets, accounts } = this.#nextSignIns
        this.#nextSignIns = undefined
        const installed = await this.#options.installSignIns(signIns, secrets, accounts, (wanted) => this.#send({ type: "sign-ins-wanted", accounts: wanted })).catch((error: Error): CloudSignInInstall[] =>
          signIns.map((signIn) => ({ harness: signIn.harness, status: "failed", at: this.#iso(), reason: error.message })),
        )
        this.#state.signIns = installed
        const failed = installed.filter((install) => install.status === "failed")
        hostLog("machine", "sign-ins installed", { installed: installed.length - failed.length, failed: failed.map((install) => install.harness).join(",") || "none" })
        this.#publish()
        this.#warmSignedIn()
      }
    }
    this.#installing = next().finally(() => (this.#installing = undefined))
  }

  /**
   * The agent says the machine woke: the link is asked whether its connection survived the pause, or replaced, and once
   * it's back the state says so (`lastWake`), which is what the agent holds the wake's chores for.
   */
  #woke(): void {
    // Restoring too, before the link connects: a preferences read the restore made may be the one the pause lost.
    this.#options.resumed?.()
    const cloud = this.#cloud
    if (!cloud) return
    const at = this.#now()
    void cloud.reconnect().then((how) => {
      if (this.#cloud !== cloud) return
      const ms = this.#now() - at
      this.#state.lastWake = { at: new Date(at).toISOString(), how, ms }
      hostLog("machine", "the link is back after the wake", { how, ms })
      this.#publish()
    })
  }

  #linkTo(link: Link): void {
    const current = this.#link
    // Restoring as this runtime: a renewed credential is kept for the link it connects with once it's done.
    if (current && sameRuntime(current, link) && this.#restoring === link.runtimeId) {
      if (current.credential === link.credential) return this.#options.resumed?.()
      this.#link = link
      void this.#options.linked?.({ gatewayUrl: link.gatewayUrl, machine: link.machine, credential: link.credential }).catch((error: Error) => hostWarn("machine", "the gateway's link wasn't taken", { error: error.message }))
      return
    }
    if (current && sameRuntime(current, link) && this.#cloud) {
      if (current.credential === link.credential) {
        this.#options.resumed?.()
        return this.#cloud.wake()
      }
      // The agent renewed the machine's credential: the connection goes on, and its next one, the records and the
      // recipes use the new credential.
      this.#link = link
      hostLog("machine", "credential renewed", { runtimeId: link.runtimeId })
      void this.#options.linked?.({ gatewayUrl: link.gatewayUrl, machine: link.machine, credential: link.credential }).catch((error: Error) => hostWarn("machine", "the gateway's link wasn't taken", { error: error.message }))
      return
    }
    this.#cloud?.stop()
    // Another runtime's events are another generation's: nothing the old one owed would be recorded.
    if (current?.runtimeId !== link.runtimeId) {
      this.#threads = new RuntimeThreads({
        numbers: this.#numbers,
        log: (message, fields) => hostLog("machine", message, fields),
        onLost: (threadId, count) => hostWarn("machine", "a Thread's events waited too long and were given up", { threadId, count }),
      })
      this.#state.enrolls = 0
      delete this.#state.lastEnrolledAt
      delete this.#state.lastEnding
    }
    const fresh = current?.runtimeId !== link.runtimeId
    this.#link = link
    delete this.#state.unlinked
    this.#state.runtimeId = link.runtimeId
    this.#state.machine = link.machine
    this.#state.generation = link.generation
    if (fresh && this.#options.restore && link.generation > 1) {
      // A new generation restores its Thread's save before it speaks: its records' link first, which the restore reads.
      // A Thread's first machine (generation 1) has nothing before it to restore, so it asks nothing.
      this.#setLink("connecting")
      void this.#restoreThenConnect(link)
      return
    }
    this.#connect(link)
  }

  /**
   * The Thread's save of an earlier generation restored, then the link. Never skipped, since a machine that spoke for
   * the Thread without it would work on a checkout that isn't the Thread's. Tried `MACHINE_RESTORE_TRIES` times: a
   * save that still can't be restored fails the same way on every machine, so this one says so to the Thread's object
   * (`#restoreFailed`), which fails the move, and never connects.
   */
  async #restoreThenConnect(link: Link): Promise<void> {
    const gateway = { gatewayUrl: link.gatewayUrl, machine: link.machine, credential: link.credential }
    const restore = this.#options.restore
    if (!restore) return this.#connect(link)
    this.#restoring = link.runtimeId
    const restored = await this.#restoreWith(restore, link, gateway).finally(() => {
      if (this.#restoring === link.runtimeId) this.#restoring = undefined
    })
    const current = this.#link
    if (this.#stopped || !current || !sameRuntime(current, link)) return
    if (!restored) return this.#restoreFailed(link)
    this.#connect(current, true)
  }

  /** Whether the save was restored, or there was none to restore; false once every try failed, or the link moved on. */
  async #restoreWith(restore: NonNullable<MachineRuntimeOptions["restore"]>, link: Link, gateway: MachineGatewayLink): Promise<boolean> {
    await this.#options.linked?.(gateway).catch((error: Error) => hostWarn("machine", "the gateway's link wasn't taken", { error: error.message }))
    for (let attempt = 1; ; attempt++) {
      const current = this.#link
      if (this.#stopped || !current || !sameRuntime(current, link)) return false
      const failed = this.#state.restore?.failed
      this.#state.restore = { state: "restoring", at: this.#iso(), attempts: attempt }
      if (failed) this.#state.restore.failed = failed
      this.#publish()
      try {
        const restored = await restore({ ...gateway, credential: current.credential }, link.generation)
        this.#state.restore = restored ? { state: "restored", at: this.#iso(), attempts: attempt, from: restored.from, ms: restored.ms } : { state: "none", at: this.#iso(), attempts: attempt }
        return true
      } catch (error) {
        const failed = errorMessage({ error }).slice(0, 500)
        if (attempt >= MACHINE_RESTORE_TRIES) {
          const step = MachineRestoreStepSchema.safeParse(error instanceof Error && "step" in error ? error.step : undefined).data
          this.#state.restore = { state: "failed", at: this.#iso(), attempts: attempt, failed, ...step && { step } }
          hostWarn("machine", "the Thread's save couldn't be restored; this machine won't speak for it", { runtimeId: link.runtimeId, attempts: attempt, step: step ?? "unknown", error: failed })
          this.#publish()
          return false
        }
        this.#state.restore = { state: "restoring", at: this.#iso(), attempts: attempt, failed }
        hostWarn("machine", "the Thread's save wasn't restored; trying again before this machine speaks", { runtimeId: link.runtimeId, attempt, error: failed })
        await this.#restorePause(RESTORE_BACKOFF_MS, attempt)
      }
    }
  }

  /**
   * Every try of the restore failed: the Thread's object hears it once, with the last try's error, and fails the move
   * instead of replacing this machine with another that would fail the same way. Told again only while it can't be
   * reached; a gateway that doesn't know the route (404) replaces the machine as before.
   */
  async #restoreFailed(link: Link): Promise<void> {
    const tell = this.#options.restoreFailed ?? tellRestoreFailed
    const restore = this.#state.restore
    if (restore?.state !== "failed") return
    const step = MachineRestoreStepSchema.safeParse(restore.step).data
    const failure: MachineRestoreFailure = { generation: link.generation, tries: restore.attempts, error: restore.failed ?? "the restore failed", ...step && { step } }
    for (let attempt = 1; ; attempt++) {
      const current = this.#link
      if (this.#stopped || !current || !sameRuntime(current, link)) return
      const told = await tell({ gatewayUrl: current.gatewayUrl, machine: current.machine, credential: current.credential }, failure)
        .catch((error: Error) => (hostWarn("machine", "the Thread's object wasn't told the restore failed", { runtimeId: link.runtimeId, attempt, error: error.message }), undefined))
      if (told !== undefined) {
        if (told && this.#state.restore === restore) this.#state.restore = { ...restore, told: true }
        hostLog("machine", told ? "the Thread's object heard the restore failed" : "the Thread's object doesn't take a failed restore; it replaces this machine", { runtimeId: link.runtimeId })
        return this.#publish()
      }
      await this.#restorePause(RESTORE_TELL_MS, attempt)
    }
  }

  #restorePause(waits: readonly number[], attempt: number): Promise<void> {
    const ms = this.#options.restoreBackoffMs ?? waits
    return new Promise((resolve) => setTimeout(resolve, ms[Math.min(attempt - 1, ms.length - 1)]).unref())
  }

  /** Connects as `link`'s runtime. `told`: the records' link was given already, by a restore. */
  #connect(link: Link, told = false): void {
    hostLog("machine", "linking", { runtimeId: link.runtimeId, gateway: new URL(link.gatewayUrl).host })
    const url = new URL(`/v1/runtimes/${encodeURIComponent(link.runtimeId)}/connect`, link.gatewayUrl)
    const threads = this.#threads!
    const cloud = new CloudLink({
      name: "machine runtime",
      url,
      token: async () => {
        const now = this.#link
        if (!now || !sameRuntime(now, link)) throw new Error("This runtime was replaced")
        return now.credential
      },
      refused: () => {},
      attach: (socket, end) => this.#attach(link, threads, socket, end),
      removed: () => this.#unlink("the gateway refused this runtime"),
      onState: (state) => this.#setLink(state),
      signedIn: () => this.#link !== undefined && sameRuntime(this.#link, link),
      log: (message, fields) => hostLog("machine", message, fields),
    })
    this.#cloud = cloud
    this.#setLink("connecting")
    cloud.start()
    // Its records and its project's recipe are kept where its Thread's are, under the same credential.
    if (!told) void this.#options.linked?.({ gatewayUrl: link.gatewayUrl, machine: link.machine, credential: link.credential }).catch((error: Error) => hostWarn("machine", "the gateway's link wasn't taken", { error: error.message }))
  }

  #attach(link: Link, threads: RuntimeThreads, socket: WebSocket, end: (ending: CloudLinkEnding) => void) {
    const runtimeLink = runtimeLinkOverSocket(socket)
    let closed = false
    let serving: ServedRuntime | undefined
    const onFrame = (frame: GatewayFrame) => {
      if (frame.type === "assign" || frame.type === "fence") {
        hostLog("machine", frame.type === "assign" ? "runs a Thread" : "fenced from a Thread", { threadId: frame.threadId, generation: frame.generation })
        // After the outbox has taken it, so the state says what it now runs.
        queueMicrotask(() => this.#publish())
      } else if (frame.type === "borrow") this.#send({ type: "borrow", threadId: frame.threadId, seq: frame.seq, push: frame.push })
      else if (frame.type !== "operation" && !MEDIA_FRAMES.has(frame.type)) this.#changed()
    }
    // A phone reaches this machine's Threads' apps and signed files through the same link, as it does a Mac's.
    const ports = new PortRelay({ allowed: () => appPorts(this.#options.invoke), signedFiles: this.#options.signedFiles, webSockets: () => heavy.ws.load("a WebSocket from another device to a Thread's app") })
    serveHostThroughGateway(runtimeLink, { runtimeId: link.runtimeId, build: this.#options.build, threads, invoke: this.#options.invoke, carried: this.#carriedOperations, media: this.#media, ports, ssh: this.#ssh, onFrame, watch: (conversations, after, forms) => this.#options.sessions?.watch(runtimeLink, conversations, after, forms) }).then(
      (served) => {
        if (closed) return served.close()
        serving = served
        this.#served = served
        this.#servedLink = runtimeLink
        this.#options.sessions?.linked({ link: runtimeLink, served })
        this.#state.enrolls += 1
        this.#state.lastEnrolledAt = this.#iso()
        hostLog("machine", "enrolled", { runtimeId: link.runtimeId, claims: threads.claims().length, enrolls: this.#state.enrolls })
        this.#changed()
        void served.ended.then((problem) => {
          if (this.#served === served) {
            this.#served = undefined
            this.#options.sessions?.report(undefined)
          }
          this.#state.lastEnding = problem ? describe(problem) : "the connection closed"
          this.#changed()
          end(endingOf(problem))
        })
      },
      (error: Error) => {
        this.#state.lastEnding = error instanceof RuntimeRefusedError ? describe(error.problem) : error.message
        hostWarn("machine", "enrolment failed", { runtimeId: link.runtimeId, ending: this.#state.lastEnding })
        this.#changed()
        end(error instanceof RuntimeRefusedError ? endingOf(error.problem) : "lost")
      }
    )
    return {
      close: () => {
        closed = true
        if (serving && this.#served === serving) {
          this.#served = undefined
          this.#options.sessions?.report(undefined)
        }
        runtimeLink.close()
      },
    }
  }

  #unlink(reason: string): void {
    hostWarn("machine", "silenced", { reason, runtimeId: this.#link?.runtimeId })
    this.#cloud?.stop()
    this.#cloud = undefined
    this.#served = undefined
    this.#options.sessions?.report(undefined)
    this.#link = undefined
    this.#threads = undefined
    this.#state.unlinked = reason
    this.#setLink("silent")
    void this.#options.linked?.(null).catch(() => undefined)
  }

  /**
   * Tells the Thread whether this machine is working: what keeps it running. Busy is anything the lifecycle lists
   * that isn't only waiting on a person (a question or an approval survives a pause). Said when it changes, when the
   * link or the Threads it runs change, and while busy every `ACTIVITY_HEARTBEAT_MS`, so a turn that streams nothing
   * still keeps its machine. A gateway that hears no heartbeat takes the machine as idle.
   */
  #reportActivity(now: number): void {
    const served = this.#served
    if (!served) return
    const claims = served.claims().map((claim) => `${claim.threadId}:${claim.generation}`).join(",")
    if (!claims) return
    const working = this.#options.work().filter((item) => item.status !== "waiting")
    const busy = working.length > 0
    const saves = this.#options.saves
    saves?.working(busy)
    const last = this.#activity
    if (busy) this.#idleSaved = false
    else if (last?.busy && saves && !this.#idleSaved) {
      // Idle is said once the turn's save has landed: a Thread whose machine says it's idle has a save as new as its
      // last change, which a planned move to another machine counts on.
      if (!this.#idleSaving) this.#idleSaving = saves.settle("a turn ended").catch(() => undefined).finally(() => {
        this.#idleSaving = undefined
        this.#idleSaved = true
      })
      return
    }
    const due = !last || last.served !== served || last.claims !== claims || last.busy !== busy || (busy && now - last.at >= ACTIVITY_HEARTBEAT_MS)
    if (!due) return
    const work = working.map((item) => `${item.provider || "Mako"} ${item.status}: ${item.title}`)
    if (!served.activity(busy, work)) return
    if (last?.busy !== busy) hostLog("machine", busy ? "working" : "idle", { work: work.join("; ") || "none" })
    this.#activity = { served, claims, busy, at: now }
  }

  /**
   * Reports the Sessions this machine owns on the link it serves now, when its publisher's change or reconcile
   * deadline is due. The machine's activity heartbeat has its own clock.
   */
  reportSessions(): void {
    const served = this.#served
    this.#options.sessions?.report(served && this.#servedLink ? { link: this.#servedLink, served } : undefined)
  }

  #watchClock(): void {
    const now = this.#now()
    this.#reportActivity(now)
    const gapMs = now - this.#lastTick - TICK_MS
    this.#lastTick = now
    if (gapMs < RESUMED_GAP_MS) return
    this.#state.resumes += 1
    this.#state.lastResume = { at: this.#iso(), gapMs }
    hostLog("machine", "the clock jumped; the machine was paused or copied", { gapMs })
    // Woken from a pause, its checkout is brought current again; a copy that's silenced instead never runs a turn there.
    if (this.#workspace && this.#state.workspace?.status === "opened") this.#refresh(this.#workspace, "the machine woke")
    // The agent checks which: a copy is silenced, a machine that woke is told to connect.
    this.#send({ type: "resumed", gapMs })
    this.#changed()
  }

  #setLink(link: CloudLinkState | "none" | "silent"): void {
    if (this.#state.link === link) return
    this.#state.link = link
    this.#state.since = this.#iso()
    this.#publish()
  }

  #changed(): void {
    if (this.#report) return
    this.#report = setTimeout(() => this.#publish(), REPORT_MS)
    this.#report.unref()
  }

  #publish(): void {
    clearTimeout(this.#report)
    this.#report = undefined
    this.#state.threads = this.#threads?.stats() ?? []
    const artifacts = this.#options.artifacts?.()
    if (artifacts) this.#state.artifacts = artifacts
    this.#send({ type: "state", state: this.#state })
  }

  /** The host loaded what every start loads (`warm` in the agent's protocol), in `ms`. */
  warmed(ms: number, loaded: string[]): void {
    hostLog("machine", "warm: what every start loads is loaded", { ms, loaded: loaded.join(",") })
    this.#send({ type: "warm", ms, loaded })
  }

  #carried(message: Extract<AgentMessage, { type: "carried-files" }>): void {
    this.#state.carried = { files: message.files, at: this.#iso(), ...message.problem !== undefined && { problem: message.problem } }
    hostLog("machine", "carried files placed by the agent", { paths: message.files.map((file) => file.path).join(",") || "none", ...message.problem !== undefined && { problem: message.problem } })
    this.#options.carriedFiles?.(message.files)
    if (message.answers === undefined) return
    const answer = this.#carriedAsked.get(message.answers)
    this.#carriedAsked.delete(message.answers)
    answer?.({ files: message.files, ...message.problem !== undefined && { problem: message.problem } })
  }

  /**
   * Asks the agent to place the project's carried files from the account's store again, as a move arrives, and waits
   * for it: the files then are what the person's Mac last sent. Undefined from an agent that can't be asked, or past
   * `CARRIED_REFRESH_MS`, when the checkout keeps what the machine started with.
   */
  refreshCarried(): Promise<{ files: CarriedFile[]; problem?: string } | undefined> {
    if (this.#stopped || !this.#options.agent.writable) return Promise.resolve(undefined)
    const id = randomUUID()
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#carriedAsked.delete(id)
        hostWarn("machine", "the agent didn't place the carried files again in time; the checkout keeps what it has", { waitedMs: CARRIED_REFRESH_MS })
        resolve(undefined)
      }, CARRIED_REFRESH_MS)
      timer.unref()
      this.#carriedAsked.set(id, (answer) => {
        clearTimeout(timer)
        resolve(answer)
      })
      this.#send({ type: "carried-files-refresh", id })
    })
  }

  /**
   * Whether the machine's pull requests go as its person, asked of the account now (`github-person-refresh`), so one
   * the person turned on or off just before is what the next pull request uses. An agent that can't answer, or doesn't
   * in time, is `unknown`: a pull request never goes as the App because nobody said otherwise.
   */
  githubPerson(): Promise<GitHubPerson> {
    const unknown = (problem: string): GitHubPerson => ({ state: "unknown", problem })
    if (this.#stopped || !this.#options.agent.writable) return Promise.resolve(unknown("This machine's agent can't be asked whether to open pull requests as you."))
    const id = randomUUID()
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#personAsked.delete(id)
        hostWarn("machine", "the agent didn't say in time whether pull requests open as the person", { waitedMs: PERSON_REFRESH_MS })
        resolve(unknown("This machine's agent didn't say in time whether to open pull requests as you."))
      }, PERSON_REFRESH_MS)
      timer.unref()
      this.#personAsked.set(id, (person) => {
        clearTimeout(timer)
        hostLog("machine", "pull requests open as", person.state === "on" ? { state: person.state, login: person.login } : { state: person.state })
        resolve(person)
      })
      this.#send({ type: "github-person-refresh", id })
    })
  }

  /**
   * The machine's desktop for its agents' computer use: its environment once the agent says it runs, started now if it
   * didn't (`started`), or why there's none, in one line. Asked at each first use, so a Thread whose person turned its
   * Desktop switch off since is refused from then on.
   */
  async desktop(): Promise<MachineDesktopAnswer> {
    if (this.#stopped || !this.#options.agent.writable) return { refused: "This cloud machine's agent can't be reached to start a desktop." }
    // An agent says how its desktop stands right after the host's hello: one that hasn't yet, soon after, may still.
    if (!this.#desktop) await Promise.race([this.#desktopFirst, new Promise((resolve) => setTimeout(resolve, DESKTOP_HEARD_MS).unref())])
    if (!this.#desktop) return { refused: DESKTOP_AGENT_OLDER }
    const id = randomUUID()
    const asked = this.#now()
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#desktopAsked.delete(id)
        hostWarn("machine", "the agent didn't start the desktop in time", { waitedMs: DESKTOP_START_MS })
        resolve({ refused: `This cloud machine's desktop didn't start within ${DESKTOP_START_MS / 1000} s. Computer use asks for it again next time.` })
      }, DESKTOP_START_MS)
      timer.unref()
      this.#desktopAsked.set(id, (said) => {
        clearTimeout(timer)
        const waitedMs = this.#now() - asked
        if (said.state === "running" && said.display) {
          const started = said.ms !== undefined
          hostLog("machine", started ? "the machine's desktop started for computer use" : "the machine's desktop runs", { display: said.display, waitedMs, ...(said.ms !== undefined && { ms: said.ms }) })
          return resolve({ env: { DISPLAY: said.display, ...(said.bus && { DBUS_SESSION_BUS_ADDRESS: said.bus }) }, started, ms: said.ms ?? 0 })
        }
        hostLog("machine", "no desktop for computer use", { state: said.state, ...(said.reason && { reason: said.reason }) })
        if (said.state === "off") return resolve({ refused: DESKTOP_OFF })
        if (said.state === "unavailable") return resolve({ refused: `This cloud machine has no desktop: ${said.reason ?? "its image carries none"}.` })
        resolve({ refused: `This cloud machine's desktop didn't start: ${said.reason ?? "its agent didn't say why"}. Computer use asks for it again next time.` })
      })
      this.#send({ type: "desktop-start", id })
    })
  }

  /** Asks the agent to make the Thread's folder again, after it said it couldn't; false while the agent can't hear. */
  retryWorkspace(): boolean {
    if (this.#stopped || !this.#options.agent.writable) return false
    this.#send({ type: "workspace-retry" })
    return true
  }

  #send(message: HostMessage): void {
    if (this.#stopped && message.type !== "state") return
    this.#options.agent.write(`${JSON.stringify(message)}\n`)
  }

  #iso(): string {
    return new Date(this.#now()).toISOString()
  }
}

/** The agent's channel, if this host was started by a machine's agent. */
export function machineAgentChannel(fd: number): Socket {
  return new Socket({ fd, readable: true, writable: true })
}

/** How a refusal ends the link: a credential the gateway no longer takes is fetched again, anything else reconnects. */
function endingOf(problem: Problem | undefined): CloudLinkEnding {
  return problem && problemType(problem) === "unauthorized" ? "expired" : "lost"
}

function describe(reason: Problem): string {
  return reason.detail ? `${problemType(reason)}: ${reason.detail}` : `${problemType(reason)}: ${reason.title}`
}

/** The numbers reserved for each Thread's events, in one small file written as each block is reserved. */
class FileNumbers implements LocalSeqStore {
  readonly #path: string
  readonly #reserved = new Map<string, number>()
  /** Where a Thread never reserved for starts: 0, or the clock when the file couldn't be read. */
  readonly #floor: number
  #writing: Promise<void> = Promise.resolve()

  constructor(path: string) {
    this.#path = path
    let floor = 0
    if (existsSync(path)) {
      try {
        const stored = z.record(z.string(), z.number().int().nonnegative()).parse(JSON.parse(readFileSync(path, "utf8")))
        for (const [key, value] of Object.entries(stored)) this.#reserved.set(key, value)
      } catch (error) {
        // Numbering from 1 again could reuse a number already sent, which the Thread would take for a repeat.
        floor = Math.floor(Date.now() / 1_000) * 1_000
        hostWarn("machine", "the reserved numbers couldn't be read; numbering from the clock", { error: String(error), floor })
      }
    }
    this.#floor = floor
  }

  reserved(threadId: string, generation: number): number {
    return this.#reserved.get(`${threadId}:${generation}`) ?? this.#floor
  }

  reserve(threadId: string, generation: number, upTo: number): Promise<void> {
    this.#reserved.set(`${threadId}:${generation}`, upTo)
    // Only the newest few: a machine runs one Thread, under a generation or two in its life.
    while (this.#reserved.size > 32) this.#reserved.delete(this.#reserved.keys().next().value!)
    const text = JSON.stringify(Object.fromEntries(this.#reserved))
    const write = this.#writing.then(async () => {
      await mkdir(dirname(this.#path), { recursive: true, mode: 0o700 })
      await writeFileAtomically(this.#path, text, { mode: 0o600 })
    })
    this.#writing = write.catch(() => {})
    return write
  }
}

/** The same runtime of the same gateway: a link with another credential for it is a renewal, not another runtime. */
function sameRuntime(left: Link, right: Link): boolean {
  return left.runtimeId === right.runtimeId && left.gatewayUrl === right.gatewayUrl && left.machine === right.machine && left.generation === right.generation
}
