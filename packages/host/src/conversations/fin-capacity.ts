import type { CloudFinStatus } from "@mako/protocol/cloud-fins"
import type { CloudFinLimits } from "../contracts/fin-tuning.js"
/**
 * How many Fins a machine runs at once: decided here for each machine, by itself, and never set by anyone.
 *
 * Its usual number (`deviceCapacity`) comes from its hardware and what a Fin costs there. A thinking Fin waits on its
 * model and costs little; what costs is the builds and test suites it runs. So each Fin is charged its light cost
 * (cores and memory outside builds) beside room for a few builds at a time, and the cores its builds take on average,
 * after a reserve for the person's own work:
 *
 *   usual = floor(min((cores − reserve − builds·buildCores) / finCores,
 *                     (cores − reserve) / (finCores + buildShare·buildCores),
 *                     (memory − reserve − builds·buildMemory) / finMemory))
 *
 * What the machine has left now lowers it (`roomNow`), whoever holds the rest: the Fins at work, the person's own
 * Threads and apps, warm providers and builds all read the same in free memory. `CapacityGovernor` moves the number
 * there a step at a time, so no one reading takes it down. Everything here is pure: the host feeds it readings and a
 * clock.
 */

const GB = 1024 ** 3

/** A machine as capacity reads it. `headless`: nobody works at it, so the reserve for the person is small. */
export interface FinHardware {
  cores: number
  memoryBytes: number
  headless?: boolean
}

/** What one Fin costs on a machine: its light cost outside builds, and what one build or test run takes at its peak. */
export interface FinCost {
  cores: number
  memoryBytes: number
  buildCores: number
  buildMemoryBytes: number
  /** The share of its time at work a Fin has a build or a test run going. */
  buildShare: number
}

/**
 * Before a machine has measured its own Fins: measured 2026-11-03 on a 14-core Mac, where the average Fin's processes
 * held 0.35 GB (the largest 1.8 GB) and one building Fin took 6 cores at its peak while idle ones took none. Its 0.35
 * core is an average with builds in it, so it counts no share of them apart.
 */
export const PRIOR_COST: FinCost = { cores: 0.35, memoryBytes: 0.8 * GB, buildCores: 6, buildMemoryBytes: 3 * GB, buildShare: 0 }

/** The most Fins one machine is given, however large: what one host has been run with. */
export const DEVICE_CEILING = 64
/** The most builds capacity keeps room for at once. */
const BUILDS_MOST = 4

/** A machine's usual number, with what it's based on. */
export interface DeviceCapacity {
  atOnce: number
  /** The bound each resource sets, before the ceiling. */
  cpu: number
  memory: number
  /** Builds it keeps room for at once. */
  builds: number
  reserve: { cores: number; memoryBytes: number }
  cost: FinCost
  /** In the person's words: "14 cores, 36 GB · a Fin ≈ 0.35 core, 0.8 GB · room for 1 build". */
  why: string
}

/** What's kept for the person's own work: a seventh of the cores (at least two) and a fifth of memory (at least 4 GB); a sixteenth and a tenth on a headless machine. */
export function reserveOf(hardware: FinHardware): DeviceCapacity["reserve"] {
  return hardware.headless
    ? { cores: Math.max(0.5, hardware.cores / 16), memoryBytes: Math.max(GB, hardware.memoryBytes / 10) }
    : { cores: Math.max(2, hardware.cores / 7), memoryBytes: Math.max(4 * GB, hardware.memoryBytes / 5) }
}

export function deviceCapacity(hardware: FinHardware, cost: FinCost = PRIOR_COST, ceiling = DEVICE_CEILING): DeviceCapacity {
  const reserve = reserveOf(hardware)
  const cores = Math.max(0, hardware.cores - reserve.cores)
  const memory = Math.max(0, hardware.memoryBytes - reserve.memoryBytes)
  // A build takes at most half of what's left, so a small machine keeps room for its Fins too.
  const buildCores = Math.min(cost.buildCores, cores / 2)
  const buildMemory = Math.min(cost.buildMemoryBytes, memory / 2)
  const builds = Math.max(1, Math.min(BUILDS_MOST, Math.floor(cores / (2 * Math.max(buildCores, 0.01)))))
  // A build is charged a core at least: many short compiler processes read lower than they ran (`FinCostSampler`).
  const average = cost.cores + cost.buildShare * Math.max(1, buildCores)
  const cpu = Math.min((cores - builds * buildCores) / Math.max(cost.cores, 0.01), cores / Math.max(average, 0.01))
  const mem = (memory - builds * buildMemory) / Math.max(cost.memoryBytes, 1)
  const atOnce = Math.max(1, Math.min(ceiling, Math.floor(Math.min(cpu, mem))))
  const shown = { ...cost, buildCores, buildMemoryBytes: buildMemory }
  return { atOnce, cpu, memory: mem, builds, reserve, cost: shown, why: capacityWhy(hardware, shown, builds) }
}

function capacityWhy(hardware: FinHardware, cost: FinCost, builds: number): string {
  return `${trim(hardware.cores)} cores, ${Math.round(hardware.memoryBytes / GB)} GB · a Fin ≈ ${trim(cost.cores)} core, ${trim(cost.memoryBytes / GB)} GB · room for ${builds} ${builds === 1 ? "build" : "builds"}`
}

const trim = (value: number) => String(Math.round(value * 100) / 100)

/** What one look at a machine says of its room. What can't be read there is absent, and lowers nothing. */
export interface MachineLook {
  /** Fins at work there as it was read. */
  working: number
  /** Memory the system could give apps now. */
  freeBytes?: number
  /** What the system itself says of its memory. */
  memory?: "warning" | "critical"
  /** Cores busy, whoever keeps them so. */
  busyCores?: number
  /** The machine is hot enough to slow its CPU. */
  hot?: boolean
  /** Free space where worktrees are made. */
  diskFreeBytes?: number
}

/** What lowers a machine's number, in the words a refused or waiting start says. */
const LOWERED_WORDS = {
  memory: "little memory left",
  pressure: "memory pressure",
  cpu: "busy cores",
  hot: "heat",
  disk: "little disk space left",
} as const
type Lowers = keyof typeof LOWERED_WORDS

/** Left free on the disk, and what one more Fin's worktree and builds may take of the rest. */
const DISK_KEPT_BYTES = 5 * GB
const DISK_FIN_BYTES = GB

/** What's left free past the Fins and the builds, so the system never compresses or swaps to fit one more. */
export function memoryKept(totalBytes: number): number {
  return Math.max(GB, totalBytes / 16)
}

/** The Fins a machine has room for at one look, and what holds it under its usual number. */
interface Room {
  atOnce: number
  by?: Lowers
}

/**
 * How many Fins a machine has room for at one look, at most its usual number, and what holds it there.
 *
 * Free memory and disk are counted: those at work, and as many more as what's left fits. A Fin that starts takes what
 * it was counted for, so its own start doesn't move the number. A look that finds less left than is kept allows fewer
 * than are at work, down to half of them, and those keep going. The rest are shares of the usual number: the system's
 * own warning of memory halves it and its critical level quarters it, since what's free then is only free by
 * compressing or swapping; cores with none of the reserve idle, or heat, take it to half, never lower, since a Fin that
 * thinks needs next to no CPU.
 */
export function roomNow(base: DeviceCapacity, hardware: FinHardware, look: MachineLook): Room {
  let room: Room = { atOnce: base.atOnce }
  const bound = (by: Lowers, atOnce: number) => {
    const held = Math.max(1, atOnce)
    if (held < room.atOnce) room = { atOnce: held, by }
  }
  const beside = (free: number, each: number) => Math.max(Math.ceil(look.working / 2), look.working + Math.floor(free / each))
  if (look.freeBytes !== undefined) bound("memory", beside(look.freeBytes - memoryKept(hardware.memoryBytes), Math.max(base.cost.memoryBytes, GB / 8)))
  if (look.diskFreeBytes !== undefined) bound("disk", beside(look.diskFreeBytes - DISK_KEPT_BYTES, DISK_FIN_BYTES))
  if (look.memory) bound("pressure", Math.ceil(base.atOnce / (look.memory === "critical" ? 4 : 2)))
  if (look.busyCores !== undefined) {
    const idle = Math.max(0, hardware.cores - look.busyCores)
    bound("cpu", Math.ceil(base.atOnce * (1 - Math.max(0, 1 - idle / base.reserve.cores) / 2)))
  }
  if (look.hot) bound("hot", Math.ceil(base.atOnce / 2))
  return room
}

/** The engine's time between looks while a Fin is at work, which every step below is counted in. */
const LOOK_MS = 10_000
/** In one look's time the number keeps this much at least: more than half, so one reading leaves a machine of two its two. */
const FALL = 0.55
/** And rises by a sixth of its usual at most, so it's back within a minute. */
const RISE = 1 / 6
/** Busy cores are averaged, a reading's weight halving over this: a type check that fills the CPU for a while moves little. */
const CPU_HALF_MS = 60_000
/** With no look for this long nothing was at work to look for, and what the last one said is no longer so. */
const STALE_MS = 60_000
/** A shortage this young may pass by itself: what a machine took within it is what it's expected to take again (`Allowed.lately`). */
const PASSING_MS = 2 * 60_000

/**
 * Moves a machine's number toward what each look finds room for (`roomNow`): down fast and up a little slower, by the
 * time that passed and never by how many starts looked, so a burst of them reading the machine together moves it no
 * further than one. It bounds new starts only; Fins at work are never stopped.
 */
export class CapacityGovernor {
  #level: number | undefined
  #at: number | undefined
  #busy: number | undefined
  /** What held the number at the last look, or before it began coming back. */
  #by: Lowers | undefined
  #easing = false
  /** The number after each look of the last `PASSING_MS`, and what the last look found room for. */
  #recent: Array<{ at: number; atOnce: number }> = []
  #room = 0

  look(now: number, base: DeviceCapacity, hardware: FinHardware, look: MachineLook): void {
    const since = this.#at === undefined ? LOOK_MS : Math.max(0, now - this.#at)
    const looks = since / LOOK_MS
    if (look.busyCores !== undefined) {
      const kept = this.#busy === undefined ? 0.5 : Math.pow(0.5, since / CPU_HALF_MS)
      this.#busy = (this.#busy ?? 0) * kept + look.busyCores * (1 - kept)
    }
    const room = roomNow(base, hardware, { ...look, ...(this.#busy !== undefined && { busyCores: this.#busy }) })
    // After a long time without a look the first counts as one, not as all the looks there might have been.
    if (this.#level === undefined || since >= STALE_MS) this.#recent = [{ at: now, atOnce: base.atOnce }]
    const from = Math.min(base.atOnce, this.#level === undefined || since >= STALE_MS ? base.atOnce : this.#level)
    this.#level = room.atOnce < from
      ? Math.max(room.atOnce, from * Math.pow(FALL, Math.min(1, looks)))
      : Math.min(room.atOnce, from + Math.max(1, base.atOnce * RISE) * looks)
    this.#at = now
    this.#by = room.by ?? this.#by
    this.#easing = this.#level < room.atOnce
    this.#room = room.atOnce
    this.#recent = [...this.#recent.filter((each) => now - each.at < PASSING_MS), { at: now, atOnce: Math.ceil(this.#level - 1e-9) }]
  }

  /** The number in force at `now`, and while it's under the machine's usual one, why. */
  allow(now: number, base: DeviceCapacity): Allowed {
    const fresh = this.#at !== undefined && now - this.#at < STALE_MS
    const atOnce = fresh && this.#level !== undefined ? Math.max(1, Math.min(base.atOnce, Math.ceil(this.#level - 1e-9))) : base.atOnce
    if (atOnce >= base.atOnce || !this.#by) return { atOnce }
    const lately = Math.min(base.atOnce, Math.max(this.#room, ...this.#recent.filter((each) => now - each.at < PASSING_MS).map((each) => each.atOnce)))
    return { atOnce, lowered: { why: this.#easing ? `recovering from ${LOWERED_WORDS[this.#by]}` : LOWERED_WORDS[this.#by], lately } }
  }
}

/**
 * What the governor allows: the number, and while it's lower than the machine's own, why. `lately`: the most it took in
 * the last two minutes, or has room for again while the number climbs back, so a dip reads apart from a shortage that lasts.
 */
interface Allowed {
  atOnce: number
  lowered?: { why: string; lately: number }
}

/**
 * The cloud's Fins at once: each runs in a sandbox of its own (or `finsPerSandbox` in a bigger one), so the bound is
 * the sandboxes the person's plan runs at once and those their daily spend ceiling still pays for an hour of.
 */
interface CloudCapacityInput {
  planSandboxes?: number
  finsPerSandbox?: number
  sandboxCentsPerHour?: number
  runningSandboxes?: number
  dailySpendCents?: number
  spentTodayCents?: number
}

export function cloudCapacity(input: CloudCapacityInput): number | undefined {
  const per = Math.max(1, input.finsPerSandbox ?? 1)
  const running = input.runningSandboxes ?? 0
  let sandboxes = input.planSandboxes
  if (input.dailySpendCents !== undefined && input.sandboxCentsPerHour) {
    const left = input.dailySpendCents - (input.spentTodayCents ?? 0)
    const paid = Math.max(0, Math.floor(left / input.sandboxCentsPerHour))
    sandboxes = Math.min(sandboxes ?? Number.POSITIVE_INFINITY, paid)
    if (sandboxes < running) sandboxes = running
  }
  return sandboxes === undefined || !Number.isFinite(sandboxes) ? undefined : sandboxes * per
}

/**
 * A visible estimate only: account reserve/claim, never this reading, authorizes paid allocation. A reading from an
 * earlier day (UTC, as the account counts them) holds none of today's spend: the ceiling starts over at midnight UTC,
 * whether or not the reading after it has arrived.
 */
export function cloudFinLimits(status: CloudFinStatus | null | undefined, now = Date.now()): CloudFinLimits {
  if (!status || status.unavailable) return { atOnce: 0, unavailable: status?.unavailable ?? "unavailable" }
  const today = status.day >= new Date(now).toISOString().slice(0, 10)
  const spent = today ? status.spentTodayCents : 0
  const reserved = today ? status.reservedTodayCents : 0
  return {
    atOnce: cloudCapacity({ ...status, spentTodayCents: (spent ?? 0) + reserved }),
    running: status.runningSandboxes,
    dailySpendCents: status.dailySpendCents,
    spentTodayCents: spent,
    reservedTodayCents: reserved,
  }
}
