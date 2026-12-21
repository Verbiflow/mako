import { hostProbe } from "../base/host-command.js"
import { statfs } from "node:fs/promises"
import { availableParallelism, homedir, totalmem } from "node:os"
import { coresBusy, cpuTicks, freeMemory, memoryPressure, type CpuTicks, type MemoryPressure } from "../base/machine-load.js"
import { onMac } from "../base/platform.js"

/** What this Mac has and what's at work on it, as a Fin's start reads it (`macLoad`). */
export interface MacReading {
  cores: number
  memoryBytes: number
  /**
   * Cores busy on average since the last reading, the person's own work and every Fin's alike; the rest are idle
   * (`coresBusy`). Undefined until CPU time has passed to measure: no time spent says nothing, not that it's idle.
   */
  busyCores?: number
  /** Memory the system could give apps now (`freeMemory`), whoever holds the rest; undefined where it can't be read. */
  freeBytes?: number
  /** Swap still free in the files made so far; undefined where it can't be read. */
  swapFreeBytes?: number
  /** Free space where worktrees are made; undefined where it can't be read. */
  diskFreeBytes?: number
  /** What the system itself says of its memory (`memoryPressure`): normal where it says nothing. */
  memoryPressure?: MemoryPressure
  /** The CPU is slowed for heat (macOS's CPU speed limit under 100); undefined where it can't be read. */
  hot?: boolean
}

/**
 * How this Mac stands as a Fin starts: a warning, never a reason it waits. How many run at once is the
 * machine's own number (`FinCapacity`); a busy Mac says so in the start's answer, so its Apex runs heavy work one at a time.
 */
export interface MacLoad {
  /** In the person's words: "14 cores, 36 GB, 3 cores busy". */
  why: string
  /** Set while its idle cores or memory leave no room for another Fin, or it's out of swap or disk. */
  busy?: true
}

/**
 * The idle cores a Fin wants to start into. Measured 2026-11-03 on a 14-core Mac: 13 Fins at work, with the builds and
 * tests they ran, held the 1-minute load at 26.8, and one Fin building took 6 cores at its peak while idle ones took none.
 */
const FIN_LOAD = 2
/** A working Fin's memory: the largest Fin's processes held 1.8 GB that day and the average 0.35 GB. */
const FIN_MEMORY = 1024 ** 3
/** What the person keeps for their own apps whatever Fins want: a seventh of the cores, at least two, and 4 GB. */
const PERSON_CORES = (cores: number) => Math.max(2, cores / 7)
const PERSON_MEMORY = 4 * 1024 ** 3
/** Below these the Mac is short whatever its load: of swap once its disk is too (`swapSpent`), and of room for worktrees. */
const SWAP_FREE_LEAST = 300 * 1024 ** 2
const DISK_FREE_LEAST = 10 * 1024 ** 3

const GB = (bytes: number) => Math.round(bytes / 1024 ** 3)

/**
 * Whether the machine is out of swap. macOS makes another swap file whenever the ones it has fill up, so little free
 * swap is every growing Mac's ordinary state: it's out only when its disk has no room for the next file either.
 */
export function swapSpent(reading: Pick<MacReading, "swapFreeBytes" | "diskFreeBytes">): boolean {
  return reading.swapFreeBytes !== undefined && reading.swapFreeBytes < SWAP_FREE_LEAST && reading.diskFreeBytes !== undefined && reading.diskFreeBytes < DISK_FREE_LEAST
}

/**
 * Whether this Mac is busy: its idle cores, past the person's, have no room for another Fin at `FIN_LOAD`, or the Fins
 * at work take its memory, a Fin's `FIN_MEMORY` each, or it's swapping or short of disk. An idle core is room whatever
 * keeps the others busy.
 */
export function macLoad(reading: MacReading, working: number): MacLoad {
  const busy = reading.busyCores
  const full = busy !== undefined && reading.cores - busy - PERSON_CORES(reading.cores) < FIN_LOAD
  const memory = Math.floor((reading.memoryBytes - PERSON_MEMORY) / FIN_MEMORY)
  const short = swapSpent(reading) ? "it's out of swap"
    : reading.diskFreeBytes !== undefined && reading.diskFreeBytes < DISK_FREE_LEAST ? `it has ${GB(reading.diskFreeBytes)} GB of disk free`
    : undefined
  const parts = [`${reading.cores} cores`, `${GB(reading.memoryBytes)} GB`, ...busy !== undefined && busy >= 1 ? [`${Math.round(busy)} cores busy`] : [], ...short ? [short] : []]
  const load: MacLoad = { why: parts.join(", ") }
  if (short || full || working >= memory) load.busy = true
  return load
}

/** Reads this Mac for `macLoad`, at most every `READ_EVERY_MS`: a burst of starts reads it once. */
export class MacCapacity {
  #last: { at: number; reading: MacReading } | undefined
  #reading: Promise<MacReading> | undefined
  readonly #folder: string
  readonly #now: () => number
  readonly #ticks: () => CpuTicks
  #ticksThen: CpuTicks

  constructor(options: { folder?: string; now?: () => number; ticks?: () => CpuTicks } = {}) {
    this.#folder = options.folder ?? homedir()
    this.#now = options.now ?? Date.now
    this.#ticks = options.ticks ?? cpuTicks
    this.#ticksThen = this.#ticks()
  }

  read(): Promise<MacReading> {
    const now = this.#now()
    if (this.#last && now - this.#last.at < READ_EVERY_MS) return Promise.resolve(this.#last.reading)
    // One at a time: a read beside this one would find no CPU time spent since it.
    this.#reading ??= this.#read(now).finally(() => {
      this.#reading = undefined
    })
    return this.#reading
  }

  async #read(now: number): Promise<MacReading> {
    const ticks = this.#ticks()
    const cores = availableParallelism()
    const passed = ticks.total > this.#ticksThen.total
    const busyCores = passed ? coresBusy(this.#ticksThen, ticks, cores) : this.#last?.reading.busyCores
    if (passed) this.#ticksThen = ticks
    const [memory, swapFreeBytes, diskFreeBytes, pressure, hot] = await Promise.all([freeMemory().catch(() => undefined), swapFree(), statfs(this.#folder).then((stats) => stats.bavail * stats.bsize, () => undefined), memoryPressure(), throttled()])
    const reading: MacReading = {
      cores,
      memoryBytes: totalmem(),
      ...busyCores !== undefined && { busyCores },
      memoryPressure: pressure,
      ...memory && { freeBytes: memory.freeBytes },
      ...swapFreeBytes !== undefined && { swapFreeBytes },
      ...diskFreeBytes !== undefined && { diskFreeBytes },
      ...hot !== undefined && { hot },
    }
    this.#last = { at: now, reading }
    return reading
  }
}

const READ_EVERY_MS = 5_000

/** The Fins at once `MAKO_FIN_SLOTS` sets in place of the machine's own number, a whole number of at least one: a test's host. */
export function finSlots(): number | undefined {
  const set = Number(process.env.MAKO_FIN_SLOTS)
  return Number.isInteger(set) && set >= 1 ? set : undefined
}


/** macOS's free swap (`sysctl vm.swapusage`: "total = 5120.00M  used = 4208.94M  free = 911.06M"); undefined elsewhere. */
async function swapFree(): Promise<number | undefined> {
  if (!onMac()) return undefined
  const said = await hostProbe("/usr/sbin/sysctl", ["-n", "vm.swapusage"], { timeout: 2_000 }).then((out) => out.stdout, () => "")
  return swapFreeOf(said)
}

/**
 * The free swap `vm.swapusage` says. Undefined when it says none is allocated ("total = 0.00M"): macOS makes its swap
 * file when it first needs one, so a Mac that has never swapped reads free = 0, which is the opposite of out of swap.
 */
export function swapFreeOf(said: string): number | undefined {
  const size = (word: string) => {
    const found = new RegExp(`${word} = ([\\d.]+)([KMG])`).exec(said)
    if (!found) return undefined
    const unit = found[2] === "G" ? 1024 ** 3 : found[2] === "M" ? 1024 ** 2 : 1024
    return Number(found[1]) * unit
  }
  const free = size("free")
  return free === undefined || size("total") === 0 ? undefined : free
}

/** Whether macOS slows the CPU for heat (`pmset -g therm`: "CPU_Speed_Limit = 100"); undefined elsewhere. */
async function throttled(): Promise<boolean | undefined> {
  if (!onMac()) return undefined
  const said = await hostProbe("/usr/bin/pmset", ["-g", "therm"], { timeout: 2_000 }).then((out) => out.stdout, () => "")
  const limit = /CPU_Speed_Limit\s*=\s*(\d+)/.exec(said)
  return limit ? Number(limit[1]) < 100 : undefined
}
