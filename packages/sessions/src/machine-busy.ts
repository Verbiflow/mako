import { availableParallelism, cpus } from "node:os"

/**
 * More than this share of the cores kept busy by other work, and work that can wait (the whole history's upload) does:
 * the host's measure of a machine too busy to time code on (`BUSY_SHARE` in its machine-load), read here without it.
 */
export const OTHERS_BUSY_SHARE = 0.5
/** A reading spans at least this long: a shorter one reads a burst of a few ms as the whole Mac's load. */
const READING_MS = 5_000

type Reading = { busy: number; total: number; own: number; at: number }

function read(now: number): Reading {
  let busy = 0
  let total = 0
  for (const { times } of cpus()) {
    const working = times.user + times.nice + times.sys + times.irq
    busy += working
    total += working + times.idle
  }
  const usage = process.cpuUsage()
  return { busy, total, own: (usage.user + usage.system) / 1_000, at: now }
}

/**
 * Whether other work kept this machine's cores busy since the last reading: the cores' busy time, less this process's
 * own, over at least `READING_MS`. Not the load average, which counts every thread that wanted a core however briefly:
 * a 14-core Mac's stood at 18 with 5 cores idle. Asked more often than that, it answers as it last read.
 */
export function otherWorkBusy(share = OTHERS_BUSY_SHARE, now: () => number = () => performance.now()): () => boolean {
  let last = read(now())
  let busy = false
  return () => {
    const at = now()
    if (at - last.at < READING_MS) return busy
    const next = read(at)
    const cores = availableParallelism()
    const elapsed = next.total - last.total
    const all = elapsed > 0 ? ((next.busy - last.busy) / elapsed) * cores : 0
    const own = (next.own - last.own) / Math.max(1, next.at - last.at)
    busy = all - own > cores * share
    last = next
    return busy
  }
}
