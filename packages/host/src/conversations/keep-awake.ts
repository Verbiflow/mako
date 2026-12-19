import { hostSpawn } from "../base/host-command.js"
import type { ChildProcessWithoutNullStreams } from "node:child_process"
import { mkdir, readFile, stat } from "node:fs/promises"
import { dirname, join } from "node:path"
import type { EventEmitter } from "node:events"
import { createInterface } from "node:readline"
import { z } from "zod"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { hostLog, hostWarn } from "../base/host-log.js"
import { trackProviderChild } from "../base/provider-children.js"
import type { HostEvent } from "../contracts/host-events-boot.js"
import { KEEP_AWAKE_BATTERY_FLOOR, type KeepAwakeHold, type KeepAwakeSettings, type KeepAwakeState } from "../contracts/keep-awake.js"
import type { LiveBatch } from "../contracts/live-conversations.js"
import { endChildInput, writeChildInput } from "@mako/sessions/child-input"

const SettingsFileSchema = z.lazy(() => z.object({ version: z.literal(1), on: z.boolean(), lidClosed: z.boolean() }))
const DEFAULTS: KeepAwakeSettings = { on: true, lidClosed: false }
/** Batches that can change whether an agent works arrive in bursts as a turn starts or ends: one count for each burst. */
const COALESCE_MS = 150
/** How long the helper stays, holding nothing, after the last agent stops: a Fin's next turn doesn't start it again. */
const LINGER_MS = 60_000
/** How long the helper has to say it's ready and where the power comes from. */
const READY_MS = 5_000

/** What `KeepAwake` uses of the helper's process. */
export type PowerHelper = Pick<ChildProcessWithoutNullStreams, "stdin" | "stdout" | "stderr"> & Pick<EventEmitter, "once">

/** Where this Mac's power comes from, as the helper last said; `percent` is -1 when the charge can't be read. */
export type PowerSource = { kind: "ac" } | { kind: "battery"; percent: number }

export type KeepAwakeOptions = {
  /** Where the person's choice is kept: `<data root>/keep-awake.json`. */
  file: string
  /** The helper's path (`sleepWatchHelper`); undefined where there is none. */
  helper(): Promise<string | undefined>
  /** How many of this Mac's Threads have an agent at work now (`workingThreads`, `ownWork`). */
  working(): number
  /**
   * How many sessions this Mac serves another place's Thread under a lease now (`LentHere`): a simulator a cloud
   * Thread drives is work this Mac does, and sleeping mid-lease would end it.
   */
  serving?(): number
  /** What every window shows changed. */
  changed(state: KeepAwakeState): void
  /** How a test starts the helper; the real one by default. */
  spawn?(path: string, args: readonly string[]): PowerHelper
  lingerMs?: number
  coalesceMs?: number
}

/**
 * What to hold for this many agents at work, by the person's choice and the power: idle sleep held off while any
 * works; with the lid closed too only when they chose it and the Mac is on power (macOS takes that hold only on
 * power); nothing on a battery below the floor, which is said rather than held.
 */
export function keepAwakeHold(settings: KeepAwakeSettings, agents: number, power: PowerSource | undefined): Exclude<KeepAwakeHold, { kind: "failed" }> {
  if (!settings.on || agents === 0) return { kind: "rest" }
  if (power?.kind === "battery" && power.percent >= 0 && power.percent < KEEP_AWAKE_BATTERY_FLOOR) {
    return { kind: "low-battery", agents, percent: power.percent, floor: KEEP_AWAKE_BATTERY_FLOOR }
  }
  return { kind: settings.lidClosed && power?.kind === "ac" ? "lid" : "idle", agents }
}

type WorkBatch = Pick<LiveBatch, "session" | "requests" | "requestChanges" | "permissions" | "nativeAgents" | "sessionChanges" | "sessionCleared">

/** Whether a batch can change whether its conversation's agent works: its status, requests, approvals, background work or subagents. */
export function mayChangeWork(batch: WorkBatch): boolean {
  if (batch.session || batch.requests || batch.requestChanges || batch.permissions || batch.nativeAgents) return true
  const changes = batch.sessionChanges
  if (changes && ("status" in changes || "backgroundTasks" in changes)) return true
  return batch.sessionCleared?.includes("backgroundTasks") === true
}

/** The assertion's name in `pmset -g assertions`. */
/**
 * Whether a host event can change who works, so it's counted now and not at the minute's recount: a batch that says
 * so, or a sign-out, of the account or of an agent. A sign-out ends no hold itself: a local agent it didn't stop still
 * works, and that's what the hold follows.
 */
export function recountsWork(event: { type: "live-batch"; batch: WorkBatch } | { type: Exclude<HostEvent["type"], "live-batch"> }): boolean {
  if (event.type === "live-batch") return mayChangeWork(event.batch)
  return event.type === "cloud-account" || event.type === "cloud-sign-ins"
}

/** The assertion's name while it holds for a device that woke this one, with no agent at work. */
export const WOKEN_ASSERTION = "Mako: woken from another device"

export function assertionName(agents: number): string {
  return `Mako: ${agents} ${agents === 1 ? "agent" : "agents"} working`
}

/**
 * Keeps this Mac awake while its agents work. A power assertion, held by the native helper
 * (`native/sleep-watch-macos`, run with `--keep-awake`), keeps idle sleep off from the moment an agent here starts
 * working until the moment none does; the person can let it hold a closed lid too, on power. The helper runs only
 * while agents work (and a minute after, holding nothing), and an assertion never outlives it, so a host that's gone
 * holds nothing.
 *
 * It follows the live batches that can change who works (`mayChangeWork`), counted once per burst, and the helper's
 * word on the power source; its owner's recount each minute catches what no batch says and tries again after a
 * failure. A hold is shown only once the helper says it holds: anything else is `failed`, never a claim.
 */
export class KeepAwake {
  readonly #options: KeepAwakeOptions
  #settings: KeepAwakeSettings | undefined
  #hold: KeepAwakeHold = { kind: "rest" }
  #child: PowerHelper | undefined
  #ready: Promise<boolean> | undefined
  #power: PowerSource | undefined
  /** What the helper was last told to hold, as `hold <kind> <name>`, or undefined when it holds nothing. */
  #told: string | undefined
  /** The hold that line asks for, shown once the helper says `holding`. */
  #asked: Extract<KeepAwakeHold, { kind: "idle" | "lid" }> | undefined
  #running: Promise<void> = Promise.resolve()
  #coalesce: ReturnType<typeof setTimeout> | undefined
  #linger: ReturnType<typeof setTimeout> | undefined
  /** There's no helper (`sleepWatchHelper`); it isn't looked for again until Mako restarts. */
  #noHelper = false
  /** Each recount is an attempt; the first that failed, while nothing has held since. */
  #attempt = 0
  #firstFailed: number | undefined
  #stopped = false
  /** Until when idle sleep is held for a device that woke this one (`holdFor`), with no agent at work; 0 for none. */
  #wokenUntil = 0
  #wokenTimer: ReturnType<typeof setTimeout> | undefined

  constructor(options: KeepAwakeOptions) {
    this.#options = options
  }

  /** Something that may change who works happened: counted once the burst settles. */
  changed(): void {
    if (this.#stopped || this.#coalesce) return
    this.#coalesce = setTimeout(() => {
      this.#coalesce = undefined
      void this.refresh()
    }, this.#options.coalesceMs ?? COALESCE_MS)
    this.#coalesce.unref?.()
  }

  /** Counts the agents at work now and holds, or lets go, to match. One at a time, in order. */
  refresh(): Promise<void> {
    const run = this.#running.then(() => this.#refresh())
    this.#running = run.catch((error: Error) => hostWarn("keep-awake", "keeping this device awake failed", { error: error.message }))
    return this.#running
  }

  async state(): Promise<KeepAwakeState> {
    return { settings: await this.#readSettings(), hold: this.#hold }
  }

  async set(change: Partial<KeepAwakeSettings>): Promise<KeepAwakeState> {
    const settings = { ...(await this.#readSettings()), ...change }
    this.#settings = settings
    await mkdir(dirname(this.#options.file), { recursive: true })
    await writeFileAtomically(this.#options.file, JSON.stringify(SettingsFileSchema.parse({ version: 1, ...settings })), { mode: 0o600 })
    await this.refresh()
    const state = await this.state()
    this.#options.changed(state)
    return state
  }

  /**
   * Holds idle sleep off for `ms` whatever works, after another of the person's devices woke this one
   * (`@mako/protocol/wake`): a Mac woken by a magic packet goes back to sleep within a minute unless something holds it,
   * and the person who pressed Wake is about to send it work. It's said as no hold of agents: windows show none.
   */
  holdFor(ms: number): void {
    if (this.#stopped) return
    this.#wokenUntil = Math.max(this.#wokenUntil, Date.now() + ms)
    clearTimeout(this.#wokenTimer)
    this.#wokenTimer = setTimeout(() => void this.refresh(), this.#wokenUntil - Date.now() + 50)
    this.#wokenTimer.unref?.()
    void this.refresh()
  }

  stop(): void {
    this.#stopped = true
    clearTimeout(this.#wokenTimer)
    clearTimeout(this.#coalesce)
    clearTimeout(this.#linger)
    this.#end()
  }

  async #refresh(): Promise<void> {
    if (this.#stopped) return
    this.#attempt += 1
    const settings = await this.#readSettings()
    if (this.#stopped) return
    const agents = settings.on ? this.#options.working() + (this.#options.serving?.() ?? 0) : 0
    const woken = this.#wokenUntil > Date.now()
    if (agents === 0 && woken) {
      // Woken by another device: held, but said to windows as no agents' hold.
      clearTimeout(this.#linger)
      this.#linger = undefined
      this.#asked = undefined
      if (await this.#start()) this.#tell(`hold idle ${WOKEN_ASSERTION}`)
      this.#publish({ kind: "rest" })
      return
    }
    if (agents === 0) {
      this.#asked = undefined
      this.#tell(undefined)
      this.#lingerThenEnd()
      this.#publish({ kind: "rest" })
      return
    }
    clearTimeout(this.#linger)
    this.#linger = undefined
    const started = await this.#start()
    if (this.#stopped) return
    if (!started) {
      this.#publish({ kind: "failed", agents })
      return
    }
    const hold = keepAwakeHold(settings, agents, this.#power)
    const holding = hold.kind === "idle" || hold.kind === "lid"
    this.#asked = holding ? hold : undefined
    this.#tell(holding ? `hold ${hold.kind} ${assertionName(agents)}` : undefined)
    if (!holding) this.#publish(hold)
  }

  /** Tells the helper what to hold, only when that changed. */
  #tell(line: string | undefined): void {
    if (line === this.#told) return
    const child = this.#child
    if (!child || child.stdin.destroyed) {
      this.#told = undefined
      return
    }
    // A helper gone as it's written to ends as `exit` says.
    writeChildInput(child, `${line ?? "release"}\n`).catch(() => {})
    this.#told = line
  }

  #publish(said: KeepAwakeHold): void {
    // A failure is said as news only once a later recount failed too (`again`): the next recount, within the minute,
    // usually holds, and a window says nothing of a failure it put right by itself.
    let hold = said
    if (said.kind === "failed") {
      this.#firstFailed ??= this.#attempt
      hold = { ...said, ...(this.#attempt > this.#firstFailed && { again: true }) }
    } else this.#firstFailed = undefined
    const before = this.#hold
    this.#hold = hold
    if (JSON.stringify(before) === JSON.stringify(hold)) return
    if (hold.kind !== before.kind) {
      if (hold.kind === "idle" || hold.kind === "lid") hostLog("keep-awake", "keeping this device awake", { agents: hold.agents, lid: hold.kind === "lid" })
      else if (hold.kind === "low-battery") hostWarn("keep-awake", "the battery is low: this device may sleep while agents work", { percent: hold.percent })
      else if (hold.kind === "failed") hostWarn("keep-awake", "nothing is held: this device may sleep while agents work", { agents: hold.agents })
      else hostLog("keep-awake", "this device may sleep again")
    }
    void this.state().then((state) => this.#options.changed(state))
  }

  /** The helper, started if it isn't running, ready once it said where the power comes from. False when there's none. */
  async #start(): Promise<boolean> {
    if (this.#ready) return this.#ready
    if (this.#noHelper) return false
    const helper = await this.#options.helper().catch(() => undefined)
    // Stopped while it looked: a helper started now would hold what nothing is left to release.
    if (this.#stopped) return false
    if (!helper) {
      this.#noHelper = true
      return false
    }
    const child = (this.#options.spawn ?? spawnHelper)(helper, ["--keep-awake"])
    this.#child = child
    this.#told = undefined
    child.stderr.on("data", (chunk: Buffer) => hostWarn("keep-awake", "the power helper said", { text: chunk.toString("utf8").trim().slice(0, 500) }))
    this.#ready = new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), READY_MS)
      timer.unref?.()
      createInterface({ input: child.stdout }).on("line", (line) => {
        if (this.#child === child && this.#heard(line)) {
          clearTimeout(timer)
          resolve(true)
        }
      })
      child.once("exit", () => {
        clearTimeout(timer)
        resolve(false)
      })
      child.once("error", (error: Error) => {
        hostWarn("keep-awake", "the power helper couldn't start", { error: error.message })
        clearTimeout(timer)
        resolve(false)
      })
    })
    child.once("exit", (code: number | null) => this.#exited(child, code))
    const ready = await this.#ready
    if (!ready) this.#end()
    return ready
  }

  /** One line from the helper; true once it said where the power comes from. */
  #heard(line: string): boolean {
    const [word, kind, percent] = line.trim().split(" ")
    if (word === "holding" && this.#asked) this.#publish(this.#asked)
    if (word === "failed") {
      hostWarn("keep-awake", "macOS refused to keep this Mac awake", { code: kind ?? "" })
      this.#told = undefined
      if (this.#asked) this.#publish({ kind: "failed", agents: this.#asked.agents })
    }
    if (word !== "power") return false
    const known = this.#power !== undefined
    this.#power = kind === "battery" ? { kind: "battery", percent: Number(percent ?? -1) } : { kind: "ac" }
    if (known) void this.refresh()
    return true
  }

  #exited(child: PowerHelper, code: number | null): void {
    if (this.#child !== child) return
    this.#child = undefined
    this.#ready = undefined
    this.#told = undefined
    this.#power = undefined
    if (this.#stopped || this.#hold.kind === "rest") return
    hostWarn("keep-awake", "the power helper exited while agents work; the next recount starts it again", { code: code ?? "signal" })
    this.#publish({ kind: "failed", agents: this.#hold.agents })
  }

  #lingerThenEnd(): void {
    if (!this.#child || this.#linger) return
    this.#linger = setTimeout(() => {
      this.#linger = undefined
      this.#end()
    }, this.#options.lingerMs ?? LINGER_MS)
    this.#linger.unref?.()
  }

  /** Ends the helper; whatever it held goes with it. */
  #end(): void {
    const child = this.#child
    this.#child = undefined
    this.#ready = undefined
    this.#told = undefined
    this.#power = undefined
    if (child) endChildInput(child)
  }

  async #readSettings(): Promise<KeepAwakeSettings> {
    if (this.#settings) return this.#settings
    const saved = SettingsFileSchema.safeParse(JSON.parse(await readFile(this.#options.file, "utf8").catch(() => "null")))
    this.#settings = saved.success ? { on: saved.data.on, lidClosed: saved.data.lidClosed } : DEFAULTS
    return this.#settings
  }
}

function spawnHelper(path: string, args: readonly string[]): PowerHelper {
  const child = hostSpawn(path, args, { stdio: ["pipe", "pipe", "pipe"] })
  trackProviderChild(child, { kind: "keep-awake", owner: "host" })
  return child
}

/**
 * Windows's power helper: the installed app's own executable, run as an app with `--keep-awake`
 * (`electron/keep-awake-electron.ts`), holding Electron's `powerSaveBlocker` and speaking the Mac helper's lines. Only a
 * packaged install has one: a checkout's Electron needs the checkout's path to start, which the helper's arguments
 * don't carry.
 */
export async function windowsKeepAwakeHelper(environment: { appRoot: string; appName: string; packaged: boolean }): Promise<string | undefined> {
  if (!environment.packaged) return undefined
  const executable = join(dirname(dirname(environment.appRoot)), `${environment.appName}.exe`)
  return (await stat(executable).catch(() => undefined)) ? executable : undefined
}
