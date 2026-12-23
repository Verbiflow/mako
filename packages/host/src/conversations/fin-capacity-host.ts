import { availableParallelism, totalmem } from "node:os"
import { onLinux } from "../base/platform.js"
import type { FinCapacityReading } from "../contracts/fin-tuning.js"
import { CapacityGovernor, deviceCapacity, memoryKept, reserveOf, type FinHardware, type MachineLook } from "./fin-capacity.js"
import type { FinCostModel } from "./fin-cost.js"
import type { FinAtWork, FinCostReading } from "./fin-cost-sampler.js"
import { swapSpent, type MacReading } from "./mac-capacity.js"
import type { WarmReading } from "./warm-limit.js"

/** How long a reading of short memory holds the next build when none comes after it: a few of the engine's looks. */
const PRESSED_FRESH_MS = 30_000

interface FinCapacityDeps {
  /** This machine's load, memory and disk (`MacCapacity`), never its processes. */
  read(): Promise<MacReading>
  costs: FinCostModel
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
 * This device's Fins at once (`fin-capacity.ts`): its hardware and what a Fin costs here set its usual number, and what
 * the machine has left now lowers it (`CapacityGovernor`). Nobody sets it. The engine calls `observe` as it looks at
 * what waits, with the Fins at work and their harnesses.
 */
export class FinCapacity {
  readonly #deps: FinCapacityDeps
  readonly #governor = new CapacityGovernor()
  #mix: Record<string, number> = {}
  #busyCores: number | undefined
  /** The last look found the machine short: builds go one at a time until one finds it isn't. */
  #tight = false
  /** The Fins at work at the last look, and when memory was last read short: what the warm providers' number reads (`warm`). */
  #working = 0
  #memoryPressedAt: number | undefined
  readonly #listeners = new Set<() => void>()
  readonly #memoryListeners = new Set<() => void>()

  constructor(deps: FinCapacityDeps) {
    this.#deps = deps
  }

  /** This machine as it reads now, for what else asks as a start is admitted: a burst of starts reads it once. */
  read(): Promise<MacReading> {
    return this.#deps.read()
  }

  /**
   * One look at the machine, with the Fins at work here and their harnesses. `fins`, each by conversation, when this look
   * should also read what they cost: only the engine's own does, so no start waits for the process table.
   */
  async observe(working: number, mix: Readonly<Record<string, number>>, fins?: readonly FinAtWork[]): Promise<void> {
    const before = { fins: this.atOnce(), builds: this.builds() }
    this.#mix = { ...mix }
    // The whole process table is read only while there's a Fin in it to measure.
    const costs = fins?.length ? await this.#deps.sampler?.sample(fins).catch(() => undefined) : undefined
    for (const cost of costs ?? []) this.#deps.costs.add(cost)
    const reading = await this.#deps.read().catch(() => undefined)
    if (reading) {
      const memory = memoryShort(reading)
      const hardware = this.#hardware()
      this.#governor.look(this.#now(), this.#base(), hardware, {
        working,
        ...(memory && { memory }),
        ...(reading.freeBytes !== undefined && { freeBytes: reading.freeBytes }),
        ...(reading.busyCores !== undefined && { busyCores: reading.busyCores }),
        ...(reading.hot && { hot: true }),
        ...(reading.diskFreeBytes !== undefined && { diskFreeBytes: reading.diskFreeBytes }),
      })
      this.#busyCores = reading.busyCores
      this.#tight = memory !== undefined || (reading.freeBytes !== undefined && reading.freeBytes < memoryKept(hardware.memoryBytes))
    }
    this.#working = working
    // Not awaited: a busy disk holds the write, never this look; a failed one is tried again at the next look.
    void this.#deps.costs.save().catch(() => undefined)
    if (this.atOnce() > before.fins || this.builds() > before.builds) for (const listener of this.#listeners) listener()
    if (reading) this.#memoryRead(memoryShort(reading) !== undefined)
  }

  /**
   * Reads the machine for memory pressure alone, for the warm providers' number while no Fin is at work to have the
   * engine look (`observe`): the cost model and the Fins' number are left as they were.
   */
  async look(): Promise<void> {
    const reading = await this.#deps.read().catch(() => undefined)
    if (reading) this.#memoryRead(memoryShort(reading) !== undefined)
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
   * Hears every reading that finds the machine short of memory, as it is read: idle providers are let go at once, since closing one costs a later wake and nothing that runs.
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
   * Builds that run at once (`BuildSlots`): the room capacity keeps for them, and one more while the machine's idle cores
   * leave a build's room, so an idle machine isn't held to one; one while its memory is short.
   */
  builds(): number {
    if (this.#tight) return 1
    const base = this.#base()
    const hardware = this.#hardware()
    const idle = this.#busyCores !== undefined && this.#busyCores + base.cost.buildCores <= hardware.cores - reserveOf(hardware).cores
    return base.builds + (idle ? 1 : 0)
  }

  /**
   * What the build lane reads of this machine besides its free memory (`BuildRoom`): one build's peak as it was measured
   * here, the builds capacity keeps room for, its memory, and whether a reading in the last half minute found memory
   * short.
   */
  buildReading(): BuildReading {
    const pressed = this.#memoryPressedAt !== undefined && this.#now() - this.#memoryPressedAt < PRESSED_FRESH_MS
    return { peakBytes: this.#base().cost.buildMemoryBytes, slots: this.builds(), totalBytes: this.#hardware().memoryBytes, pressed }
  }

  /** Hears each time this device may take more than before: what waits for it goes then, not at the next look. */
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  /** The number in force now. */
  atOnce(): number {
    return this.#deps.fixed ?? this.#governor.allow(this.#now(), this.#base()).atOnce
  }

  /** While this device takes fewer Fins than usual: its usual number, why, and what it took a moment ago (`Allowed.lately`). */
  lowered(): { normal: number; why: string; lately: number } | undefined {
    if (this.#deps.fixed !== undefined) return undefined
    const base = this.#base()
    const { lowered } = this.#governor.allow(this.#now(), base)
    return lowered && { normal: base.atOnce, ...lowered }
  }

  reading(): FinCapacityReading {
    const lowered = this.lowered()
    return { atOnce: this.atOnce(), why: this.#base().why, ...(lowered && { usual: lowered.normal, pressure: lowered.why }), measured: this.#deps.costs.measured() }
  }

  #base() {
    return deviceCapacity(this.#hardware(), this.#deps.costs.cost(this.#mix))
  }

  #hardware(): FinHardware {
    return this.#deps.hardware?.() ?? { cores: availableParallelism(), memoryBytes: memoryHere(), ...(headless() && { headless: true }) }
  }

  #now(): number {
    return this.#deps.now?.() ?? Date.now()
  }
}

/** How short of memory a reading says the machine is: the system's own word, or its swap and disk both spent. */
function memoryShort(reading: MacReading): MachineLook["memory"] {
  if (swapSpent(reading)) return "critical"
  return reading.memoryPressure === "normal" ? undefined : reading.memoryPressure
}

/** The memory this host may use: the machine's, or what its container was given of it. */
function memoryHere(): number {
  const given = process.constrainedMemory()
  return given > 0 ? Math.min(given, totalmem()) : totalmem()
}

/** A machine nobody sits at: Linux without a display. A Mac always has its person. */
function headless(): boolean {
  return onLinux() && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY
}
