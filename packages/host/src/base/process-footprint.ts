import { readFile } from "node:fs/promises"
import { mapLimit } from "@mako/protocol/map-limit"
import { belowAgents } from "./background-priority.js"
import { FOOTPRINT_SCRIPT } from "./probe-programs.js"
import { hostProbe } from "./host-command.js"
import { onLinux, onMac, onWindows } from "./platform.js"
import { windowsProcessRows } from "./windows-machine.js"

/** What one process holds of the machine's memory now, and the most it has held since it started. */
export interface ProcessFootprint {
  bytes: number
  peakBytes: number
}

/** `rusage_info_v4`: `ri_phys_footprint` and `ri_lifetime_max_phys_footprint`, after the 16-byte uuid. */
const PHYS_FOOTPRINT_AT = 72
const LIFETIME_MAX_AT = 240
/** Pids per `osascript`: well inside the argument limit, and one call reads them all in about 50 ms. */
const MAC_BATCH = 2_000
const READ_MS = 5_000
/** Linux reads one file per process; a few at once. */
const LINUX_PARALLEL = 8

/**
 * Each process's physical footprint: what it holds that no other process shares, counted once. Resident size counts a
 * shared binary or framework again in every process that maps it (a fresh Claude CLI is about 100 MB resident and
 * 35 MB footprint), so a sum of resident sizes over a process tree reads two or three times what the tree costs.
 *
 * - macOS: `proc_pid_rusage(RUSAGE_INFO_V4)`'s `ri_phys_footprint`, what `footprint` and Activity Monitor show
 *   (dirty private memory plus what's compressed), and its lifetime peak; all pids in one `osascript` call.
 * - Linux: `smaps_rollup`'s `Pss`, each shared page divided among the processes that map it. There is no peak of it,
 *   so the peak is the reading.
 * - Windows: its private bytes, which count what was written to the page file as well as what's in memory. There is
 *   no peak of them here, so the peak is the reading.
 *
 * A process it can't read (gone, or another user's) is left out, so a caller falls back to its resident size.
 */
export async function physicalFootprints(pids: readonly number[]): Promise<Map<number, ProcessFootprint>> {
  const wanted = [...new Set(pids.filter((pid) => Number.isInteger(pid) && pid > 0))]
  if (!wanted.length) return new Map()
  if (onMac()) return macFootprints(wanted)
  if (onLinux()) return linuxFootprints(wanted)
  if (onWindows()) return windowsFootprints(new Set(wanted))
  return new Map()
}

async function macFootprints(pids: number[]): Promise<Map<number, ProcessFootprint>> {
  const found = new Map<number, ProcessFootprint>()
  for (let at = 0; at < pids.length; at += MAC_BATCH) {
    const [command, args] = belowAgents("/usr/bin/osascript", ["-l", "JavaScript", "-e", FOOTPRINT_SCRIPT, ...pids.slice(at, at + MAC_BATCH).map(String)])
    const stdout = await hostProbe(command, args, { timeout: READ_MS }).then((result) => result.stdout, () => "")
    for (const [pid, footprint] of macRecords(stdout)) found.set(pid, footprint)
  }
  return found
}

/** `FOOTPRINT_SCRIPT`'s lines, `<pid> <base64 rusage_info_v4>`, read. */
export function macRecords(stdout: string): Map<number, ProcessFootprint> {
  const found = new Map<number, ProcessFootprint>()
  for (const line of stdout.split("\n")) {
    const match = /^(\d+) ([A-Za-z0-9+/=]+)$/.exec(line.trim())
    if (!match) continue
    const record = Buffer.from(match[2]!, "base64")
    if (record.length < LIFETIME_MAX_AT + 8) continue
    const bytes = Number(record.readBigUInt64LE(PHYS_FOOTPRINT_AT))
    const peak = Number(record.readBigUInt64LE(LIFETIME_MAX_AT))
    found.set(Number(match[1]), { bytes, peakBytes: Math.max(bytes, peak) })
  }
  return found
}

async function windowsFootprints(pids: ReadonlySet<number>): Promise<Map<number, ProcessFootprint>> {
  const rows = await windowsProcessRows() ?? []
  return new Map(rows.flatMap(({ pid, privateBytes }) => pids.has(pid) ? [[pid, { bytes: privateBytes, peakBytes: privateBytes }]] : []))
}

async function linuxFootprints(pids: number[]): Promise<Map<number, ProcessFootprint>> {
  const found = new Map<number, ProcessFootprint>()
  await mapLimit(pids, LINUX_PARALLEL, async (pid) => {
    const bytes = pssBytes(await readFile(`/proc/${pid}/smaps_rollup`, "utf8").catch(() => ""))
    if (bytes !== undefined) found.set(pid, { bytes, peakBytes: bytes })
  })
  return found
}

/** `smaps_rollup`'s `Pss:` line, in bytes. */
export function pssBytes(text: string): number | undefined {
  const kb = Number(/^Pss:\s+(\d+) kB/m.exec(text)?.[1] ?? Number.NaN)
  return Number.isFinite(kb) ? kb * 1024 : undefined
}
