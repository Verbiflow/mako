import { hostProbe } from "./host-command.js"
import { onMac } from "./platform.js"

/**
 * The machine's last sleep, as its system recorded it: when it went to sleep and when it last woke, in wall-clock ms.
 *
 * A Mac's monotonic clock (`performance.now`, `process.hrtime`) and every `setTimeout` run on through its sleep, so the
 * host can't tell a sleep from a long stretch awake by comparing them with the wall clock, as it can on Linux, where
 * the monotonic clock stops. macOS keeps the last sleep's start and end (`kern.sleeptime`, `kern.waketime`), and a
 * DarkWake (the few seconds a Mac asleep on battery wakes every quarter hour) is a wake there too.
 */
export interface MachineSleep {
  sleptAt: number
  wokeAt: number
}

/** Answers the machine's last sleep, or undefined where it isn't recorded (Linux, Windows) or couldn't be read. */
export type LastSleep = () => Promise<MachineSleep | undefined>

/** `sysctl -n kern.sleeptime kern.waketime`: two `{ sec = …, usec = … }` lines; a Mac that never slept reads zero. */
export function parseMachineSleep(text: string): MachineSleep | undefined {
  const times = [...text.matchAll(/\{\s*sec\s*=\s*(\d+),\s*usec\s*=\s*(\d+)\s*\}/g)].map(([, sec, usec]) => Number(sec) * 1000 + Math.floor(Number(usec) / 1000))
  const [sleptAt, wokeAt] = times
  if (sleptAt === undefined || wokeAt === undefined || !sleptAt || !wokeAt || wokeAt < sleptAt) return undefined
  return { sleptAt, wokeAt }
}

/** This machine's last sleep (`parseMachineSleep`), read off the host's loop by its probe child; undefined off a Mac. */
export const readLastSleep: LastSleep = async () => {
  if (!onMac()) return undefined
  const read = await hostProbe("/usr/sbin/sysctl", ["-n", "kern.sleeptime", "kern.waketime"], { timeout: 5_000 }).catch(() => undefined)
  return read && parseMachineSleep(read.stdout)
}

/** How long of the stretch since `since` (wall-clock ms) the machine spent in its last sleep: 0 when it woke before. */
export function sleptSince(sleep: MachineSleep | undefined, since: number): number {
  if (!sleep || sleep.wokeAt <= since) return 0
  return sleep.wokeAt - Math.max(sleep.sleptAt, since)
}
