import { availableParallelism, totalmem } from "node:os"
import { onLinux } from "../base/platform.js"
import type { FinCapacityReading } from "../contracts/fin-tuning.js"
import { CapacityGovernor, deviceCapacity, reserveOf, type FinHardware, type PressureReading } from "./fin-capacity.js"
import type { FinCostModel } from "./fin-cost.js"
import type { FinAtWork, FinCostReading } from "./fin-cost-sampler.js"
import { DISK_FREE_LEAST, SWAP_FREE_LEAST, type MacReading } from "./mac-capacity.js"
import type { WarmReading } from "./warm-limit.js"

/** How long a reading of what Fins took stands when none comes after it: a few of the engine's looks. It says nothing of now past that. */
const SAMPLE_FRESH_MS = 30_000

export interface FinCapacityDeps {
  /** This machine's load and pressure (`MacCapacity`). */
  read(): Promise<MacReading>
  costs: FinCostModel
  /** The person's own number for this device (Settings › Models); undefined: its capacity. */
  own(): number | undefined
  /** `MAKO_FIN_SLOTS`: a test's host sets the number whatever the machine. */
  fixed?: number
  /** What each Fin at work here costs, read from its processes (`FinCostSampler`); the cost model learns from it. */
  sampler?: { sample(fins: readonly FinAtWork[]): Promise<FinCostReading[] | undefined> }
  hardware?(): FinHardware
  now?(): number
}

/** What the build lane reads of this machine besides its free memory (`FinCapacity.buildReading`). */
export interface BuildReading {
  /** One build's peak, as measured here. */
  peakBytes: number
  /** The builds capacity keeps room for. */
  slots: number
  totalBytes: number
  /** A reading in the last half minute found memory short. */
  pressed: boolean
}

/**
 * This device's Fins at once (`fin-capacity.ts`): its hardware and what a Fin costs here set the number, the governor
 * lowers it under sustained pressure, and the person's own number replaces both. A shortage caps either number.
 * The engine calls `observe` as it looks at what waits, with the Fins at work and their harnesses.
 */
export class FinCapacity {
  readonly #deps: FinCapacityDeps
  readonly #governor = new CapacityGovernor()
  #mix: Record<string, number> = {}
  /** The last process sample also covers builds outside the managed app slots. */
  #sample = { cores: 0, at: 0, extraBytes: 0 }
  #pressure: string | undefined
  #allowed: number | undefined
  #busyCores: number | undefined
  #pressedNow = false
  // An average can outlast the remaining swap or disk. Let one Fin make progress and open one more
  // place per healthy interval, even when several starts share the same machine reading.
  #shortage: { limit: number; at: number; why: string } | undefined
  /** The Fins at work at the last look, and when memory was last read short: what the warm providers' number reads (`warm`). */
  #working = 0
  #memoryPressedAt: number | undefined
  readonly #listeners = new Set<() => void>()
  readonly #memoryListeners = new Set<() => void>()

  constructor(deps: FinCapacityDeps) {
    this.#deps = deps
  }

  /** `fins`, the Fins at work here by conversation, when this look should also read what they cost. */
  async observe(working: number, mix: Readonly<Record<string, number>>, fins?: readonly FinAtWork[]): Promise<void> {
    const before = { fins: this.atOnce(), builds: this.builds() }
    this.#mix = { ...mix }
    // The whole process table is read only while there's a Fin in it to measure.
    if (fins?.length && this.#deps.sampler) {
      const readings = await this.#deps.sampler.sample(fins).catch(() => undefined)
      if (readings) {
        let cores = 0
        let extraBytes = 0
        for (const reading of readings) {
          cores += reading.cores
          // Each Fin already has an ordinary memory allowance. Count only the excess against
          // the shared build reserve, including tools we cannot recognize by executable name.
          extraBytes += Math.max(0, reading.memoryBytes - this.#deps.costs.of(reading.harness).memoryBytes)
          this.#deps.costs.add(reading)
        }
        this.#sample = { cores, extraBytes, at: this.#now() }
      }
    }
    const reading = await this.#deps.read().catch(() => undefined)
    if (!working) this.#sample = { cores: 0, at: 0, extraBytes: 0 }
    const fresh = working > 0 && this.#now() - this.#sample.at < SAMPLE_FRESH_MS
    const finCores = fresh ? this.#sample.cores : 0
    let memoryShort = false
    if (reading) {
      const pressure = pressureOf(reading, finCores, this.#hardware())
      memoryShort = pressure.memory === true
      const now = this.#now()
      // Build slots cover app checks. A compiler started by a harness shell can consume their entire
      // memory reserve before the OS reports pressure. Count its process tree in that case too.
      const base = this.#base()
      const building = fresh && this.#sample.extraBytes > base.builds * base.cost.buildMemoryBytes
      if (pressure.memory || pressure.disk || building) {
        this.#shortage = { limit: 1, at: now, why: pressure.memory ? "memory pressure" : pressure.disk ? "low disk space" : "builds using the memory reserve" }
      } else if (this.#shortage && now - this.#shortage.at >= 10_000) {
        this.#shortage.at = now
        this.#shortage.why = "recovering from pressure"
        this.#shortage.limit += 1
        if (this.#shortage.limit >= Math.max(base.atOnce, this.#deps.own() ?? 0)) this.#shortage = undefined
      }
      this.#governor.read(now, pressure)
      this.#busyCores = reading.busyCores
      this.#pressedNow = Object.values(pressure).some(Boolean)
    }
    this.#working = working
    this.#deps.costs.save()
    this.#allow()
    if (this.atOnce() > before.fins || this.builds() > before.builds) this.changed()
    this.#memoryRead(memoryShort)
  }

  /**
   * Reads the machine for memory pressure alone, for the warm providers' number while no Fin is at work to have the
   * engine look (`observe`): the governor's averages, the cost model and the Fins' number are left as they were.
   */
  async look(): Promise<void> {
    const reading = await this.#deps.read().catch(() => undefined)
    if (reading) this.#memoryRead(pressureOf(reading, 0, this.#hardware()).memory === true)
  }

  /**
   * What the number of idle providers kept warm reads (`warmLimit`): this machine, what a provider's processes hold
   * here, the Fins at work at the last look and when memory was last read short.
   */
  warm(): WarmReading {
    return {
      hardware: this.#hardware(),
      providerBytes: this.#deps.costs.cost().memoryBytes,
      working: this.#working,
      ...(this.#memoryPressedAt !== undefined && { pressedAt: this.#memoryPressedAt }),
    }
  }

  /**
   * Hears every reading that finds the machine short of memory, as it is read and not once the governor's average
   * holds: idle providers are let go at once, since closing one costs a later wake and nothing that runs.
   */
  subscribeMemoryPressure(listener: () => void): () => void {
    this.#memoryListeners.add(listener)
    return () => this.#memoryListeners.delete(listener)
  }

  #memoryRead(pressed: boolean): void {
    if (!pressed) return
    this.#memoryPressedAt = this.#now()
    for (const listener of this.#memoryListeners) listener()
  }

  /**
   * Builds that run at once (`BuildSlots`): the room capacity keeps for them, and one more while nothing presses on the
   * machine and its idle cores leave a build's room, so an idle machine isn't held to one.
   */
  builds(): number {
    if (this.#shortage) return 1
    const base = this.#base()
    const hardware = this.#hardware()
    const idle = !this.#pressedNow && this.#busyCores !== undefined && this.#busyCores + base.cost.buildCores <= hardware.cores - reserveOf(hardware).cores
    return base.builds + (idle ? 1 : 0)
  }

  /**
   * What the build lane reads of this machine besides its free memory (`BuildRoom`): one build's peak as it was measured
   * here, the builds capacity keeps room for, its memory, and whether a reading in the last half minute found memory
   * short.
   */
  buildReading(): BuildReading {
    const pressed = this.#memoryPressedAt !== undefined && this.#now() - this.#memoryPressedAt < SAMPLE_FRESH_MS
    return { peakBytes: this.#base().cost.buildMemoryBytes, slots: this.builds(), totalBytes: this.#hardware().memoryBytes, pressed }
  }

  /** Hears each time this device may take more than before: what waits for it goes then, not at the next look. */
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  /** The number may be higher: it rose here, or the person changed theirs. */
  changed(): void {
    for (const listener of this.#listeners) listener()
  }

  /** The number in force now. */
  atOnce(): number {
    if (this.#deps.fixed !== undefined) return this.#deps.fixed
    const limit = this.#deps.own() ?? this.#allowed ?? this.#allow()
    return this.#shortage ? Math.min(limit, this.#shortage.limit) : limit
  }

  /**
   * While this device takes fewer Fins than usual (the person's own number, else what its hardware gives), that number
   * and why it's lower now, as a refused start says them; undefined while it takes its usual number.
   */
  lowered(): { normal: number; why: string } | undefined {
    if (this.#deps.fixed !== undefined) return undefined
    const normal = this.#deps.own() ?? this.#base().atOnce
    if (this.atOnce() >= normal) return undefined
    const why = this.#shortage
      ? this.#shortage.why === "recovering from pressure"
        ? "it is recovering from memory pressure and takes one more every 10 seconds while the machine stays healthy"
        : `${this.#shortage.why}; it takes one more every 10 seconds once that clears`
      : `${this.#pressure?.replace(/^\d+ now, not \d+: /, "") ?? "pressure on the machine"}; it takes one more each minute once that has eased for 5 minutes`
    return { normal, why }
  }

  reading(): FinCapacityReading {
    const base = this.#base()
    const allowed = this.#allowed ?? this.#allow()
    return {
      atOnce: this.atOnce(),
      auto: this.#shortage ? Math.min(allowed, this.#shortage.limit) : allowed,
      why: base.why,
      ...(this.#shortage ? { pressure: this.#shortage.why } : this.#pressure && allowed < base.atOnce && { pressure: this.#pressure }),
      measured: this.#deps.costs.measured(),
    }
  }

  #allow(): number {
    const base = this.#base()
    const allowed = this.#governor.allow(this.#now(), base.atOnce)
    this.#allowed = allowed.atOnce
    this.#pressure = allowed.why
    return allowed.atOnce
  }

  #base() {
    return deviceCapacity(this.#hardware(), this.#deps.costs.cost(Object.keys(this.#mix).length ? this.#mix : undefined))
  }

  #hardware(): FinHardware {
    return this.#deps.hardware?.() ?? { cores: availableParallelism(), memoryBytes: totalmem(), ...(headless() && { headless: true }) }
  }

  #now(): number {
    return this.#deps.now?.() ?? Date.now()
  }
}

/**
 * What presses on the machine now, from one reading and the cores `finCores` its Fins' own processes were measured to
 * take. The person's own work is the busy cores those don't account for, and it presses only while it leaves fewer idle
 * cores than their reserve: idle cores are room, whoever keeps the rest busy, and a count of Fins says nothing of what
 * they take, since most of them wait on their models.
 */
export function pressureOf(reading: MacReading, finCores: number, hardware: FinHardware): PressureReading {
  const busy = reading.busyCores
  const reserve = reserveOf(hardware).cores
  return {
    memory: reading.memoryPressure === true || (reading.swapFreeBytes !== undefined && reading.swapFreeBytes < SWAP_FREE_LEAST),
    thermal: reading.hot === true,
    person: busy !== undefined && busy - finCores > reserve && hardware.cores - busy < reserve,
    disk: reading.diskFreeBytes !== undefined && reading.diskFreeBytes < DISK_FREE_LEAST,
  }
}

/** A machine nobody sits at: Linux without a display. A Mac always has its person. */
function headless(): boolean {
  return onLinux() && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY
}
