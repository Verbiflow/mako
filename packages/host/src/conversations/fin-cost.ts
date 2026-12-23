import { readFileSync } from "node:fs"
import { mkdir } from "node:fs/promises"
import { dirname } from "node:path"
import { z } from "zod"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { PRIOR_COST, type FinCost } from "./fin-capacity.js"

/** One reading of a working Fin's processes: the cores they used over the reading's window and the memory they hold. */
interface FinCostSample {
  harness: string
  cores: number
  /** Their physical footprint (`FinCostSampler`). */
  memoryBytes: number
  /** Their resident sizes summed, which version 1 of the file measured: the ratio of the two moves its estimates once. */
  residentBytes?: number
  /** A build or test run held the window (a known build process, or more than `BUILD_CORES`). */
  build?: boolean
}

/** A window past this many cores is a build's, whatever its processes are named. */
const BUILD_CORES = 1.5
/** Readings before a harness's own estimate counts in full; until then it's blended with `PRIOR_COST`. */
const TRUSTED_AFTER = 60
/** The Fins' worth of this machine's own history that `cost` weighs beside the harnesses at work now. */
const HISTORY_FINS = 6
/** How far each reading moves an estimate: about a few days of readings at one every 10 s while Fins work. */
const STEP = 0.002

const Estimate = z.lazy(() => z.object({ value: z.number(), scale: z.number().nonnegative() }))
type Estimate = z.infer<typeof Estimate>
/** `resident`: its memory estimates are still version 1's resident sizes, until a reading gives the ratio to move them by. */
const HarnessCost = z.lazy(() => z.object({ light: z.number().int().nonnegative(), builds: z.number().int().nonnegative(), cores: Estimate, memory: Estimate, buildCores: Estimate, buildMemory: Estimate, resident: z.literal(true).optional() }))
type HarnessCost = z.infer<typeof HarnessCost>
/**
 * Version 1 measured memory as a tree's resident sizes summed, which count a shared binary in every process; version 2
 * as its physical footprint. A version 1 file's harnesses keep their counts and core estimates, and their memory
 * estimates are scaled once by the first reading's footprint over its resident sum (`add`).
 */
const Stored = z.lazy(() => z.object({ version: z.union([z.literal(1), z.literal(2)]), harnesses: z.record(z.string(), HarnessCost.optional().catch(undefined)) }))
/** The least share of resident size a footprint is taken to be when scaling: a reading lower than this is a fluke. */
const LEAST_FOOTPRINT_SHARE = 0.1

/**
 * What a Fin costs on this machine, per harness (`fin-capacity.ts`): the 75th percentile of its light cores and
 * memory, and the median peak of its builds, each a streaming quantile that moves a little with every reading, so it
 * follows the machine over days and never a single minute. A harness it hasn't read enough of is blended with
 * `PRIOR_COST`; one it never read is the prior. Kept in one file on this machine.
 */
export class FinCostModel {
  readonly #file: string | undefined
  #harnesses = new Map<string, HarnessCost>()
  #dirty = false
  /** The write under way, which a save asked for meanwhile follows once it's done. */
  #saving: Promise<void> | undefined

  constructor(file?: string) {
    this.#file = file
    if (!file) return
    try {
      const stored = Stored.parse(JSON.parse(readFileSync(file, "utf8")))
      for (const [harness, cost] of Object.entries(stored.harnesses)) if (cost) this.#harnesses.set(harness, stored.version === 1 ? { ...cost, resident: true } : cost)
      this.#dirty = stored.version === 1
    } catch {
      // A missing or unreadable file starts from the prior.
    }
  }

  add(sample: FinCostSample): void {
    if (!Number.isFinite(sample.cores) || !Number.isFinite(sample.memoryBytes) || sample.cores < 0 || sample.memoryBytes < 0) return
    const held = this.#harnesses.get(sample.harness) ?? fresh()
    if (held.resident && sample.residentBytes && sample.residentBytes > 0) {
      const share = Math.min(1, Math.max(LEAST_FOOTPRINT_SHARE, sample.memoryBytes / sample.residentBytes))
      held.memory = scaled(held.memory, share)
      held.buildMemory = scaled(held.buildMemory, share)
      delete held.resident
    }
    const build = sample.build || sample.cores > BUILD_CORES
    if (build) {
      held.builds += 1
      held.buildCores = moved(held.buildCores, sample.cores, 0.5, held.builds)
      held.buildMemory = moved(held.buildMemory, sample.memoryBytes, 0.5, held.builds)
    } else {
      held.light += 1
      held.cores = moved(held.cores, sample.cores, 0.75, held.light)
      held.memory = moved(held.memory, sample.memoryBytes, 0.75, held.light)
    }
    this.#harnesses.set(sample.harness, held)
    this.#dirty = true
  }

  /**
   * What a Fin costs here: each harness weighted by its Fins at work (`mix`) and, as `HISTORY_FINS` more, by its share
   * of every reading this machine took. The history is what the next Fin likely runs on, and it steadies the number:
   * by the mix alone, one Fin of a heavy harness ending doubled a Mac's number and the next one starting halved it.
   */
  cost(mix: Readonly<Record<string, number>> = {}): FinCost {
    const read = [...this.#harnesses.values()].reduce((sum, held) => sum + held.light + held.builds, 0)
    const weights = new Map(Object.entries(mix).filter(([, weight]) => weight > 0))
    for (const [harness, held] of this.#harnesses) if (read) weights.set(harness, (weights.get(harness) ?? 0) + (HISTORY_FINS * (held.light + held.builds)) / read)
    const total = [...weights.values()].reduce((sum, weight) => sum + weight, 0)
    if (!total) return PRIOR_COST
    const sum: FinCost = { cores: 0, memoryBytes: 0, buildCores: 0, buildMemoryBytes: 0, buildShare: 0 }
    for (const [harness, weight] of weights) {
      const one = this.of(harness)
      sum.cores += (one.cores * weight) / total
      sum.memoryBytes += (one.memoryBytes * weight) / total
      sum.buildCores += (one.buildCores * weight) / total
      sum.buildMemoryBytes += (one.buildMemoryBytes * weight) / total
      sum.buildShare += (one.buildShare * weight) / total
    }
    return sum
  }

  /** One harness's cost here, blended with the prior until it has `TRUSTED_AFTER` readings of each kind. */
  of(harness: string): FinCost {
    const held = this.#harnesses.get(harness)
    if (!held) return PRIOR_COST
    const light = Math.min(1, held.light / TRUSTED_AFTER)
    const builds = Math.min(1, held.builds / TRUSTED_AFTER)
    const blend = (own: number, prior: number, trust: number) => own * trust + prior * (1 - trust)
    return {
      cores: blend(held.cores.value, PRIOR_COST.cores, light),
      memoryBytes: blend(held.memory.value, PRIOR_COST.memoryBytes, light),
      buildCores: blend(held.buildCores.value, PRIOR_COST.buildCores, builds),
      buildMemoryBytes: blend(held.buildMemory.value, PRIOR_COST.buildMemoryBytes, builds),
      buildShare: blend(held.builds / Math.max(1, held.light + held.builds), PRIOR_COST.buildShare, light),
    }
  }

  /** Whether any harness's own readings count yet: until then the capacity is the prior's, and Settings says so. */
  measured(): boolean {
    return [...this.#harnesses.values()].some((held) => held.light >= TRUSTED_AFTER / 2)
  }

  /**
   * Writes what changed since the last save, off the host's thread; nothing without a file. One write at a time, and
   * a save asked for during it writes once more after: written in place on each of the engine's looks, one write held
   * the host's loop for 12 s while its disk was busy with a load run's journals.
   */
  save(): Promise<void> {
    const file = this.#file
    if (!file || !this.#dirty) return this.#saving ?? Promise.resolve()
    if (this.#saving) return this.#saving.then(() => this.save())
    this.#dirty = false
    const text = `${JSON.stringify({ version: 2, harnesses: Object.fromEntries(this.#harnesses) })}\n`
    const saving = this.#write(file, text).finally(() => {
      if (this.#saving === saving) this.#saving = undefined
    })
    this.#saving = saving
    return saving
  }

  async #write(file: string, text: string): Promise<void> {
    try {
      await mkdir(dirname(file), { recursive: true })
      await writeFileAtomically(file, text)
    } catch (error) {
      // Unwritten: the next save writes it.
      this.#dirty = true
      throw error
    }
  }
}

function fresh(): HarnessCost {
  return {
    light: 0,
    builds: 0,
    cores: { value: PRIOR_COST.cores, scale: PRIOR_COST.cores },
    memory: { value: PRIOR_COST.memoryBytes, scale: PRIOR_COST.memoryBytes },
    buildCores: { value: PRIOR_COST.buildCores, scale: PRIOR_COST.buildCores },
    buildMemory: { value: PRIOR_COST.buildMemoryBytes, scale: PRIOR_COST.buildMemoryBytes },
  }
}

function scaled(estimate: Estimate, share: number): Estimate {
  return { value: estimate.value * share, scale: estimate.scale * share }
}

/**
 * A streaming quantile: the estimate steps toward `quantile` of the readings by a share of their spread, larger
 * for its first readings so a new machine learns quickly, then `STEP`, so no run of readings swings it.
 */
function moved(estimate: Estimate, reading: number, quantile: number, count: number): Estimate {
  const rate = Math.max(STEP, 1 / (count + 1))
  const scale = estimate.scale + rate * (Math.abs(reading - estimate.value) - estimate.scale)
  const step = rate * Math.max(scale, 1e-6) * (reading > estimate.value ? quantile : quantile - 1) * 4
  return { value: Math.max(0, estimate.value + step), scale }
}
