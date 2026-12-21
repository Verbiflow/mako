import type { FinHardware } from "@mako/host/conversations/fin-capacity"
import type { FinAtWork, FinCostReading } from "@mako/host/conversations/fin-cost-sampler"
import type { MacReading } from "@mako/host/conversations/mac-capacity"

/**
 * Machines over time, for the number of Fins they run at once (`test-fin-capacity.ts`): each trace says what else the
 * machine holds and how many Fins are wanted, and `replay` closes the loop. A Fin starts only when the number under
 * test has room for it, takes its memory and cores as a real one does, builds for some of its time and ends, so a
 * number that lets too many start runs the machine out of memory here too.
 */
const GB = 1024 ** 3
export const LOOK_S = 10

export interface Trace {
  name: string
  hardware: FinHardware
  /** Memory and cores everything but the Fins takes, at `s` seconds: the person's apps, their own Threads, warm providers. */
  other(s: number): { memoryGb: number; cores: number }
  /** Fins wanted at once at `s`: those past the number wait. */
  wanted(s: number): number
  /** One Fin's memory while it thinks, and what its builds take. */
  fin: { memoryGb: number; buildGb: number; buildCores: number }
  /** Builds going at once among `working` Fins at `s`. */
  builds(s: number, working: number): number
  minutes: number
  diskGb?: number
  /** A Mac's swap file, whose free space runs low each time it's about to make another. */
  swapFreeGb?(s: number): number
}

export interface Point {
  s: number
  number: number
  working: number
  waiting: number
  freeGb: number
}

/** The number under test, as the engine drives it. */
export interface NumberUnderTest {
  observe(working: number, mix: Readonly<Record<string, number>>, fins?: readonly { conversation: string; harness: string }[]): Promise<void>
  atOnce(): number
}

/** What a Fin that waits on its model takes of a core, as measured on a 14-core Mac. */
const THINKING_CORES = 0.06
/** How long a Fin works before it ends, in looks: 20 minutes. */
const FIN_LOOKS = 120

export async function replay(trace: Trace, make: (machine: { read(): Promise<MacReading>; now(): number; sampler: { sample(fins: readonly FinAtWork[]): Promise<FinCostReading[]> } }) => NumberUnderTest): Promise<Point[]> {
  let s = 0
  let reading: MacReading = { cores: trace.hardware.cores, memoryBytes: trace.hardware.memoryBytes }
  let builds = 0
  // Each Fin's processes as they'd be measured: those building, then those that only think.
  const sample = async (fins: readonly FinAtWork[]): Promise<FinCostReading[]> => fins.map(({ harness }, at) => at < builds
    ? { harness, cores: trace.fin.buildCores, memoryBytes: (trace.fin.memoryGb + trace.fin.buildGb) * GB, build: true }
    : { harness, cores: THINKING_CORES, memoryBytes: trace.fin.memoryGb * GB })
  const number = make({ read: async () => reading, now: () => s * 1000, sampler: { sample } })
  const ends: number[] = []
  const points: Point[] = []
  const total = trace.hardware.memoryBytes / GB
  for (; s <= trace.minutes * 60; s += LOOK_S) {
    while (ends.length && (ends[0]! <= s || ends.length > trace.wanted(s) + 40)) ends.shift()
    const other = trace.other(s)
    builds = trace.builds(s, ends.length)
    const freeGb = Math.max(0, total - other.memoryGb - ends.length * trace.fin.memoryGb - builds * trace.fin.buildGb)
    const share = freeGb / total
    reading = {
      cores: trace.hardware.cores,
      memoryBytes: trace.hardware.memoryBytes,
      freeBytes: freeGb * GB,
      busyCores: Math.min(trace.hardware.cores, other.cores + ends.length * THINKING_CORES + builds * trace.fin.buildCores),
      memoryPressure: share < 0.05 ? "critical" : share < 0.12 ? "warning" : "normal",
      diskFreeBytes: (trace.diskGb ?? 200) * GB,
      ...(trace.swapFreeGb && { swapFreeBytes: trace.swapFreeGb(s) * GB }),
    }
    await number.observe(ends.length, { claude: ends.length }, ends.map((_, at) => ({ conversation: String(at), harness: "claude" })))
    const atOnce = number.atOnce()
    while (ends.length < Math.min(atOnce, trace.wanted(s))) ends.push(s + FIN_LOOKS * LOOK_S)
    points.push({ s, number: atOnce, working: ends.length, waiting: Math.max(0, trace.wanted(s) - ends.length), freeGb })
  }
  return points
}

const MAC: FinHardware = { cores: 14, memoryBytes: 36 * GB }
const LIGHT = { memoryGb: 0.35, buildGb: 3, buildCores: 4 }
const quiet = () => ({ memoryGb: 10, cores: 1.5 })
const between = (s: number, from: number, to: number) => s >= from * 60 && s < to * 60

export const TRACES: readonly Trace[] = [
  { name: "idle Mac", hardware: MAC, other: quiet, wanted: () => 0, fin: LIGHT, builds: () => 0, minutes: 20 },
  // Its swap file runs near full and grows, over and over, while the system says memory is normal.
  {
    name: "many thinking Fins, swap file growing", hardware: MAC, other: () => ({ memoryGb: 14, cores: 2 }), wanted: () => 12, fin: LIGHT, builds: () => 0, minutes: 40,
    swapFreeGb: (s) => 1 - ((s / 60) % 8) / 8,
  },
  // Two or three type checks at a time, minutes long, with room to spare.
  { name: "several builds", hardware: MAC, other: () => ({ memoryGb: 12, cores: 2 }), wanted: () => 14, fin: LIGHT, builds: (s, working) => Math.min(working, between(s, 5, 9) ? 3 : between(s, 14, 20) ? 2 : between(s, 26, 29) ? 3 : 0), minutes: 40 },
  // The person opens something that takes nearly all that's left for two minutes.
  { name: "a memory spike", hardware: MAC, other: (s) => ({ memoryGb: between(s, 10, 12) ? 31 : 12, cores: between(s, 10, 12) ? 6 : 2 }), wanted: () => 16, fin: LIGHT, builds: () => 0, minutes: 30 },
  // One reading short of memory, and nothing after it.
  { name: "one short reading", hardware: MAC, other: (s) => ({ memoryGb: s === 600 ? 34 : 12, cores: 2 }), wanted: () => 6, fin: LIGHT, builds: () => 0, minutes: 20 },
  // The person's own work fills the machine, and stays.
  { name: "memory short for good", hardware: MAC, other: (s) => ({ memoryGb: s < 300 ? 12 : 34, cores: 4 }), wanted: () => 20, fin: LIGHT, builds: () => 0, minutes: 40 },
  { name: "a small 8 GB machine", hardware: { cores: 8, memoryBytes: 8 * GB }, other: () => ({ memoryGb: 4.2, cores: 1 }), wanted: () => 8, fin: { memoryGb: 0.35, buildGb: 1.5, buildCores: 3 }, builds: (s, working) => Math.min(working, between(s, 10, 13) ? 1 : 0), minutes: 40 },
  { name: "a headless Linux box", hardware: { cores: 32, memoryBytes: 64 * GB, headless: true }, other: () => ({ memoryGb: 2, cores: 0.5 }), wanted: () => 60, fin: LIGHT, builds: (s, working) => Math.min(working, between(s, 5, 15) ? 6 : 2), minutes: 40 },
]
