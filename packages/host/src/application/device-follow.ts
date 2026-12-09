import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { dirname } from "node:path"
import { z } from "zod"
import { compareMakoVersions } from "../contracts/account-devices.js"
import type { JsonValue } from "../contracts/json.js"
import type { MachineSetup } from "../contracts/machine-setups.js"
import { DeviceFollowedSchema, PlaceUpdateSchema, PlaceVersionSchema, type DeviceFollowState, type DeviceFollowed, type PlaceUpdate, type PlaceVersion } from "../contracts/place-update.js"
import { errorMessage } from "../base/error-message.js"
import { localWords } from "@mako/protocol/computer-words"
import type { HostLogFields } from "../base/host-log.js"

/**
 * The person's other devices brought along to this Mac's Mako with nobody pressing Update (docs/device-network.md § 4):
 * as this host starts on a new build, as a device comes back online, and every half hour as a backstop.
 *
 * - A machine this Mac set up over SSH (`machines.json`) runs this Mac's own host build: when the build it runs differs
 *   from the one this Mac would send, it's set up again from here (`MachineSetups.again`), which waits for its turns to
 *   end before the new build takes over there. Only the Mac that set a machine up does this.
 * - Any other device is asked over the account (`mako:place-update`): it looks for its own update and installs it once
 *   its turns end. A device that says it runs this Mac's build or a newer release is left alone.
 *
 * Nothing storms or loops: one device at a time; each device is brought to or asked for each build of this Mac once
 * (`target`), and asked again only while it says its update is under way; a try that fails waits longer each time
 * (`RETRY_MS`); a device asleep or off is left until the account says it's back. Two Macs asking each other ask once
 * per build each, and a device answers what its own updater says, so neither installs what it already has.
 */

/** A device as the account lists it, as much as following it reads. */
export interface FollowedDevice {
  id: string
  name: string
  kind?: string
  appVersion?: string | null
  lastSeenAt?: string
  link?: { up: boolean } | undefined
}

/** This host's own Mako: its version and the build that tells it apart from another of that version. */
export interface FollowSelf {
  version: string
  build?: string | undefined
}

/** The machines this Mac set up over SSH, as `MachineSetups` reaches them. */
export interface FollowMachines {
  /** The devices this Mac set up (`machines.json`). */
  known(): Promise<string[]>
  /** The build this Mac would send a machine now (`packedBuild`); undefined where it has none to send. */
  build(): Promise<string | undefined>
  /**
   * The build the machine runs, and the one laid out beside it that it moves to once its turns end, read over SSH;
   * undefined where it can't be read.
   */
  running(device: string): Promise<{ build?: string; staged?: string } | undefined>
  /** Sets the machine up again from this Mac's build, as its Update does; undefined for one this Mac didn't set up. */
  again(device: string, name: string): Promise<MachineSetup | undefined>
  settled(id: string): Promise<MachineSetup | undefined>
  stop(id: string): void
}

export interface DeviceFollowDeps {
  self(): FollowSelf
  /** The account's devices and which is this one; undefined while signed out. */
  devices(): Promise<{ devices: readonly FollowedDevice[]; current: string } | undefined>
  machines?: FollowMachines | undefined
  /** A call to another device's host over the account (`placeLink`). */
  call(device: string, channel: string, args: JsonValue[]): Promise<JsonValue | undefined>
  /** Where what was tried is kept, so a restart on the same build doesn't ask again. */
  file: string
  changed(state: DeviceFollowState): void
  log(message: string, fields?: HostLogFields): void
  now?(): number
}

/** How long a failed try waits before the next, by how many failed in a row: then six hours each. */
export const RETRY_MS = [5 * 60_000, 15 * 60_000, 60 * 60_000, 6 * 60 * 60_000] as const
/** A device still updating is looked at again this often: its row says when it's done. */
export const UPDATING_EVERY_MS = 60_000
/** The backstop: every device looked at this often, whatever was heard. */
export const SWEEP_EVERY_MS = 30 * 60_000
/** Longer than this said updating with nothing changing, it's asked again as a try that didn't land. */
const UPDATING_FOR_MS = 2 * 60 * 60_000

const StateFileSchema = z.lazy(() => z.object({ devices: z.record(z.string(), DeviceFollowedSchema.and(z.object({ tries: z.number().optional() }))) }))
type Kept = DeviceFollowed & { tries?: number }

/** The key one build of this Mac is asked for by: its version and its build. */
export function selfTarget(self: FollowSelf): string {
  return self.build ? `${self.version}+${self.build}` : self.version
}

/** Whether a device the account says is there is, by its link or, from a cloud without one, a record seen lately. */
export function followedOnline(device: FollowedDevice, now: number): boolean {
  if (device.link) return device.link.up
  const seen = device.lastSeenAt ? Date.parse(device.lastSeenAt) : Number.NaN
  return Number.isFinite(seen) && now - seen < 10 * 60_000
}

/**
 * Whether `them`, as a device says it, already runs this Mac's Mako or a newer one: the same build, or a release at
 * least as new. Undefined where the two can't be ordered (a checkout's version against a release, or two checkouts'
 * builds), which is asked once per build: the device's own updater says whether it has anything newer.
 */
export function runsAsNew(them: { version?: string | null | undefined; build?: string | undefined }, self: FollowSelf): boolean | undefined {
  if (them.build && self.build && them.build === self.build) return true
  const compared = compareMakoVersions(them.version, self.version)
  return compared === undefined ? undefined : compared >= 0
}

/** The device's own answer to `mako:place-update`, as a followed state. */
function answered(update: PlaceUpdate): DeviceFollowed["state"] {
  if (update.kind === "checking" || update.kind === "downloading" || update.kind === "installing") return "updating"
  if (update.kind === "current") return "current"
  if (update.kind === "unsupported") return "unsupported"
  return "retrying"
}

export class DeviceFollow {
  readonly #deps: DeviceFollowDeps
  #kept: Record<string, Kept> = {}
  #loaded: Promise<void> | undefined
  #sweeping: Promise<void> | undefined
  /** Devices heard of while a sweep ran, swept once it ends; `all` for every device. */
  #again: Set<string> | "all" | undefined
  #lastSweep = 0

  constructor(deps: DeviceFollowDeps) {
    this.#deps = deps
  }

  #now(): number {
    return this.#deps.now?.() ?? Date.now()
  }

  /** What's known of each device, for a window's rows (`mako:device-follow`). */
  state(): DeviceFollowState {
    return { devices: Object.fromEntries(Object.entries(this.#kept).map(([device, kept]) => [device, DeviceFollowedSchema.parse(kept)])) }
  }

  /** The version each device said it runs, where it said: the account's record of it is the one it joined with. */
  versions(): ReadonlyMap<string, string> {
    return new Map(Object.entries(this.#kept).flatMap(([device, kept]) => (kept.version ? [[device, kept.version] as const] : [])))
  }

  /**
   * Looks at `devices` (every device, by default) and brings each along that's behind. A call while a sweep runs is
   * swept once it ends, so a device that came back during one isn't missed nor swept twice at once.
   */
  sweep(devices?: readonly string[]): Promise<void> {
    if (this.#sweeping) {
      if (!devices) this.#again = "all"
      else if (this.#again !== "all") this.#again = new Set([...(this.#again ?? []), ...devices])
      return this.#sweeping
    }
    const run = (async () => {
      await this.#load()
      await this.#sweepOnce(devices ? new Set(devices) : undefined)
    })()
      .catch((error: Error) => this.#deps.log("a sweep of the account's devices stopped", { error: errorMessage({ error }) }))
      .finally(() => {
        this.#sweeping = undefined
        const again = this.#again
        this.#again = undefined
        if (again) void this.sweep(again === "all" ? undefined : [...again])
      })
    this.#sweeping = run
    return run
  }

  /**
   * The minute's tick: every device on the backstop's half hour, else those whose update is under way or whose next
   * try is due. Cheap when nothing is: no call leaves this host.
   */
  tick(): void {
    const now = this.#now()
    if (now - this.#lastSweep >= SWEEP_EVERY_MS) {
      void this.sweep()
      return
    }
    const due = Object.entries(this.#kept).filter(([, kept]) => (kept.state === "updating" && now - kept.at >= UPDATING_EVERY_MS) || (kept.state === "retrying" && (kept.retryAt ?? 0) <= now)).map(([device]) => device)
    if (due.length) void this.sweep(due)
  }

  async #load(): Promise<void> {
    this.#loaded ??= readFile(this.#deps.file, "utf8")
      .then((text) => {
        this.#kept = StateFileSchema.safeParse(JSON.parse(text)).data?.devices ?? {}
      })
      .catch(() => undefined)
    await this.#loaded
  }

  async #save(): Promise<void> {
    await mkdir(dirname(this.#deps.file), { recursive: true })
    await writeFile(`${this.#deps.file}.part`, `${JSON.stringify({ devices: this.#kept }, null, 2)}\n`)
    await rename(`${this.#deps.file}.part`, this.#deps.file)
  }

  async #put(device: string, kept: Omit<Kept, "at">): Promise<void> {
    const before = this.#kept[device]
    const next: Kept = { ...kept, at: this.#now() }
    this.#kept[device] = next
    if (before?.state !== next.state || before.target !== next.target || before.version !== next.version) this.#deps.log("device followed", { device, how: next.how, state: next.state, ...(next.version && { version: next.version }), ...(next.why && { why: next.why }) })
    this.#deps.changed(this.state())
    await this.#save().catch((error: Error) => this.#deps.log("what devices were asked wasn't kept", { error: errorMessage({ error }) }))
  }

  /** A failed try, tried again by itself later, longer each time. */
  async #failed(device: string, kept: Omit<Kept, "at" | "state" | "retryAt" | "tries">, why: string): Promise<void> {
    const before = this.#kept[device]
    const tries = before?.target === kept.target && before.state === "retrying" ? (before.tries ?? 1) + 1 : 1
    const wait = RETRY_MS[Math.min(tries, RETRY_MS.length) - 1]!
    await this.#put(device, { ...kept, state: "retrying", why, tries, retryAt: this.#now() + wait })
  }

  async #sweepOnce(only: ReadonlySet<string> | undefined): Promise<void> {
    if (!only) this.#lastSweep = this.#now()
    const listed = await this.#deps.devices()
    if (!listed) return
    const setUp = new Set((await this.#deps.machines?.known().catch(() => [])) ?? [])
    // Devices that left the account aren't followed any more.
    const present = new Set(listed.devices.map((device) => device.id))
    for (const device of Object.keys(this.#kept)) if (!present.has(device)) delete this.#kept[device]
    let build: string | undefined | null = null
    for (const device of listed.devices) {
      if (device.id === listed.current || (only && !only.has(device.id))) continue
      // Only what runs Mako's host updates: a Mac and a machine of the person's, not a terminal or a browser.
      if (device.kind !== undefined && device.kind !== "desktop" && device.kind !== "runtime") continue
      try {
        if (setUp.has(device.id) && this.#deps.machines) {
          if (build === null) build = await this.#deps.machines.build().catch(() => undefined)
          await this.#followMachine(device, this.#deps.machines, build)
        } else await this.#followAsked(device)
      } catch (error) {
        this.#deps.log("a device wasn't brought along", { device: device.id, error: errorMessage({ error }) })
      }
    }
  }

  /** A machine this Mac set up over SSH: set up again from this Mac's build when the one it runs differs. */
  async #followMachine(device: FollowedDevice, machines: FollowMachines, target: string | undefined): Promise<void> {
    const kept = this.#kept[device.id]
    const version = device.appVersion ?? undefined
    const base = { how: "ssh" as const, ...(version && { version }) }
    if (!target) {
      // Nothing to send from here (a Mac with no build of its host): nothing to bring it to.
      if (kept?.state !== "unsupported") await this.#put(device.id, { ...base, state: "unsupported", why: localWords("This Mac has no build of Mako's host to send.") })
      return
    }
    if (kept?.target === target && kept.state === "current") return
    if (kept?.target === target && kept.state === "retrying" && (kept.retryAt ?? 0) > this.#now()) return
    if (!followedOnline(device, this.#now())) {
      // Asleep or off: one known to be behind (it was being brought along) waits to be; one never looked at waits unsaid.
      if (kept && kept.state !== "waiting" && kept.state !== "unsupported" && (kept.target !== target || kept.state !== "current")) await this.#put(device.id, { ...base, target, state: "waiting", ...kept.build && { build: kept.build } })
      return
    }
    const probe = await machines.running(device.id).catch(() => undefined)
    // Laid out already and waiting for its turns to end: it moves by itself, nothing to send again.
    if (await this.#landed(device.id, base, target, probe)) return
    const setup = await machines.again(device.id, device.name)
    if (!setup) return
    await this.#put(device.id, { ...base, target, ...probe?.build && { build: probe.build }, state: "updating", setup: setup.id })
    const settled = await machines.settled(setup.id)
    const step = settled?.state
    if (step?.step === "ready") {
      // A machine's host may keep running its build until its turns end: it's Up to date once it runs this one.
      const after = await machines.running(device.id).catch(() => undefined)
      if (!(await this.#landed(device.id, base, target, after))) await this.#put(device.id, { ...base, target, build: target, state: "current" })
      return
    }
    if (step?.step === "approve") {
      // Its join wants the person's approval: that's theirs to give, from its row, never opened from here unasked.
      machines.stop(setup.id)
      await this.#failed(device.id, { ...base, target }, `${device.name} has to be signed in again: Sign ${device.name} in again on its row.`)
      return
    }
    await this.#failed(device.id, { ...base, target }, step?.step === "failed" ? step.message : "Its setup stopped.")
  }

  /** Whether the probe says the machine runs `target` (Up to date) or has it laid out for once its turns end (Updating…). */
  async #landed(device: string, base: { how: "ssh"; version?: string }, target: string, probe: { build?: string; staged?: string } | undefined): Promise<boolean> {
    if (probe?.build === target) {
      await this.#put(device, { ...base, target, build: target, state: "current" })
      return true
    }
    if (probe?.staged !== target) return false
    const kept = this.#kept[device]
    await this.#put(device, { ...base, target, ...probe.build && { build: probe.build }, state: "updating", since: kept?.state === "updating" && kept.since ? kept.since : this.#now() })
    return true
  }

  /** Any other device: asked over the account to update itself, once per build of this Mac, unless it's as new. */
  async #followAsked(device: FollowedDevice): Promise<void> {
    const self = this.#deps.self()
    const target = selfTarget(self)
    const kept = this.#kept[device.id]
    if (!followedOnline(device, this.#now())) {
      // Asleep or off: one known to be behind (it was being brought along) waits to be; one never looked at waits unsaid.
      if (kept && (kept.state === "updating" || kept.state === "retrying" || (kept.target !== target && kept.state === "current"))) await this.#put(device.id, { how: "asked", target, state: "waiting", ...kept.version && { version: kept.version } })
      return
    }
    // Its own word on what it runs: the account's is what it joined with. An older host doesn't know the call.
    const live = await this.#deps
      .call(device.id, "mako:place-version", [])
      .then((answer): PlaceVersion | undefined => PlaceVersionSchema.safeParse(answer).data)
      .catch(() => undefined)
    const version = live?.version ?? device.appVersion ?? undefined
    const said = { how: "asked" as const, target, ...(version && { version }), ...(live?.build && { build: live.build }) }
    if (runsAsNew({ version, build: live?.build }, self)) {
      await this.#put(device.id, { ...said, state: "current" })
      return
    }
    // It was updating and now runs another build or version: it installed.
    if (kept?.state === "updating" && kept.target === target && ((live?.build && kept.build && live.build !== kept.build) || (version && kept.version && version !== kept.version))) {
      await this.#put(device.id, { ...said, state: "current" })
      return
    }
    if (live?.update && answered(live.update) === "updating") {
      await this.#put(device.id, { ...said, state: "updating", update: live.update })
      return
    }
    if (kept?.target === target) {
      if (kept.state === "current" || kept.state === "unsupported") return
      if (kept.state === "retrying" && (kept.retryAt ?? 0) > this.#now()) return
      if (kept.state === "updating" && this.#now() - (kept.since ?? kept.at) < UPDATING_FOR_MS && !live) return
    }
    let update: PlaceUpdate
    try {
      update = PlaceUpdateSchema.parse(await this.#deps.call(device.id, "mako:place-update", []))
    } catch (error) {
      await this.#failed(device.id, said, errorMessage({ error }))
      return
    }
    const state = answered(update)
    if (state === "retrying") {
      await this.#failed(device.id, { ...said, update }, update.kind === "failed" ? update.why : "Its update didn't start.")
      return
    }
    const since = state === "updating" ? (kept?.state === "updating" && kept.target === target ? (kept.since ?? kept.at) : this.#now()) : undefined
    await this.#put(device.id, { ...said, state, update, ...(since !== undefined && { since }), ...(update.kind === "unsupported" && { why: update.why }) })
  }
}
