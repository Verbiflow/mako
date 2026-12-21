import type { ChildProcess } from "node:child_process"
import { hostCommand, hostProbe, ranInJob } from "./host-command.js"
import { hostStopping } from "./host-stopping.js"
import { readFile, readlink, realpath } from "node:fs/promises"
import { basename, isAbsolute } from "node:path"
import { onLinux, onMac, onWindows } from "./platform.js"
import { windowsPowerShell } from "./system-tools.js"
import { windowsProcessRows } from "./windows-machine.js"

const run = hostCommand
const START_TOLERANCE_MS = 30_000
/**
 * How far a start read here (`processStartedAt`) may sit from a moment the host took itself, at a spawn or its own
 * start. The reading is whole seconds: Linux's is the boot time and the process's ticks, each truncated, so it runs up
 * to 2 s before the real start, and the moment taken comes a little after it. At 1.5 s about one launch in eight read
 * as another process on Linux: a child's identity was never taken, a reap dropped a child the host had spawned, and
 * a live host's holds could read as a stale one's (#635).
 */
export const START_READING_TOLERANCE_MS = 3_000
/** The kernel's clock ticks per second in /proc: USER_HZ, 100 on every architecture Node runs Linux on. */
const USER_HZ = 100

/**
 * When `pid` started, to the second, as `ps -o lstart` reports it: on Linux
 * read from /proc as ps itself computes it (boot time plus the process's
 * start in ticks, truncated to seconds), which spares the host a child
 * process on each launch and liveness check. `fresh` is for Windows, whose
 * reading may be up to a second old (`windowsProcess`).
 */
export async function processStartedAt(
  pid: number,
  signal: AbortSignal,
  fresh = false
): Promise<number> {
  if (onLinux()) {
    const [stat, system] = await Promise.all([readFile(`/proc/${pid}/stat`, { encoding: "utf8", signal }), readFile("/proc/stat", { encoding: "utf8", signal })])
    // The command name in parentheses may hold spaces; the start time is the 20th field after it.
    const ticks = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19])
    const bootSeconds = Number(/^btime (\d+)$/m.exec(system)?.[1])
    if (!Number.isSafeInteger(ticks) || !Number.isSafeInteger(bootSeconds))
      throw new Error("Process start time is unreadable")
    return (bootSeconds + Math.floor(ticks / USER_HZ)) * 1_000
  }
  if (onWindows()) return (await windowsProcess(pid, signal, fresh)).startedAt
  // Batched with every other pid asked about this turn, in the host's probe child.
  const probes = hostStopping()?.probes
  if (probes) return probes.startedAt(pid, signal)
  const { stdout } = await run("ps", ["-p", String(pid), "-o", "lstart="], {
    maxBuffer: 4_096,
    timeout: 1_500,
    signal,
  })
  const actual = Date.parse(stdout.trim())
  if (!Number.isFinite(actual))
    throw new Error("Process start time is unreadable")
  return actual
}

async function processExecutables(
  pid: number,
  signal: AbortSignal
): Promise<string[]> {
  if (onLinux()) return [await readlink(`/proc/${pid}/exe`)]
  if (onMac()) {
    const { stdout } = await hostProbe(
      "/usr/sbin/lsof",
      ["-nP", "-a", "-p", String(pid), "-d", "txt", "-Fn"],
      { maxBuffer: 64_000, timeout: 1_500, signal }
    )
    return stdout
      .split("\n")
      .filter((line) => line.startsWith("n"))
      .map((line) => line.slice(1))
  }
  if (onWindows()) return [(await windowsProcess(pid, signal)).executable]
  throw new Error("Process executable identity is unavailable on this platform")
}

/** A process on Windows: when it started, and its program by its whole path, empty where that can't be read. */
interface WindowsIdentity {
  startedAt: number
  executable: string
}

/**
 * A process's start and executable on Windows, which has no `/proc`, `ps` or `lsof`: read together, in one look, from
 * the host's reader (`windowsProcessRows`), whose one list answers every pid asked about in a second. A PowerShell each
 * was a third of a second of processor time, and a host with three Claude sessions open started one for each about
 * every ten seconds. Outside a host, or without its helper, CIM's `Win32_Process` through Windows PowerShell says the same.
 * `fresh` never takes a list from before the ask, for a caller about to end the process or to record it.
 */
async function windowsProcess(pid: number, signal: AbortSignal, fresh = false): Promise<WindowsIdentity> {
  let rows = await windowsProcessRows(fresh)
  // One missing from a list a moment old may have started since.
  if (rows && !fresh && !rows.some((row) => row.pid === pid)) rows = await windowsProcessRows(true)
  signal.throwIfAborted()
  if (rows) {
    const row = rows.find((candidate) => candidate.pid === pid)
    if (!row || row.startedMs <= 0) throw new Error("Process start time is unreadable")
    return { startedAt: row.startedMs, executable: isAbsolute(row.executable) ? row.executable : "" }
  }
  const script = `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${Math.trunc(pid)}"; if ($p) { [Console]::Out.Write([string]([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds() + "|" + $p.ExecutablePath) }`
  const { stdout } = await run(windowsPowerShell(), ["-NoProfile", "-NonInteractive", "-Command", script], { maxBuffer: 16_384, timeout: 10_000, signal, windowsHide: true })
  const cut = stdout.indexOf("|")
  const startedAt = Number(stdout.slice(0, cut))
  if (cut < 0 || !Number.isSafeInteger(startedAt) || startedAt <= 0) throw new Error("Process start time is unreadable")
  return { startedAt, executable: stdout.slice(cut + 1).trim() }
}

/**
 * Whether the process `pid` names itself is the program the host launched as `child` (`hostSpawnTree`): `child` itself,
 * or on Windows, where `child` is the job helper, the one process the helper started. While `child` runs, Windows
 * can't give its pid to another process, so a process whose parent is that pid is the helper's own child.
 */
export async function isLaunchedProgram(child: ChildProcess, pid: number, signal?: AbortSignal): Promise<boolean> {
  if (pid === child.pid) return true
  if (!child.pid || !ranInJob(child) || child.exitCode !== null || child.signalCode !== null) return false
  const script = `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${Math.trunc(pid)}"; if ($p) { [Console]::Out.Write([string]$p.ParentProcessId) }`
  const { stdout } = await run(windowsPowerShell(), ["-NoProfile", "-NonInteractive", "-Command", script], { maxBuffer: 1_024, timeout: 10_000, windowsHide: true, ...(signal && { signal }) })
  return Number(stdout.trim()) === child.pid
}

/** Bracket the executable read so a recycled PID cannot acquire an old record. */
export async function observeProcessIdentity(pid: number, signal: AbortSignal) {
  if (onWindows()) {
    // One look reads both, so no recycled pid can come between them.
    const { startedAt, executable } = await windowsProcess(pid, signal, true)
    if (!executable) throw new Error("Process executable identity is not ready")
    return { startedAt, executable: await realpath(executable).catch(() => executable) }
  }
  if (!onMac() && !onLinux())
    throw new Error(
      "Process executable identity is unavailable on this platform"
    )
  const startedAt = await processStartedAt(pid, signal)
  const executable = (await processExecutables(pid, signal))[0]
  if (!executable || basename(executable) === "env")
    throw new Error("Process executable identity is not ready")
  if ((await processStartedAt(pid, signal)) !== startedAt)
    throw new Error("Process identity changed during observation")
  return {
    startedAt,
    executable: await realpath(executable).catch(() => executable),
  }
}

export function processStartMatches(
  expected: number | string | undefined,
  actual: number,
  toleranceMs = START_TOLERANCE_MS
): boolean {
  if (expected === undefined) return true
  const numeric = Object.prototype.toString.call(expected) === "[object Number]"
  const parsed = numeric
    ? Number(expected) < 1_000_000_000_000
      ? Number(expected) * 1_000
      : Number(expected)
    : Date.parse(String(expected))
  return Number.isFinite(parsed) && Math.abs(parsed - actual) <= toleranceMs
}

export async function processIdentityMatches({
  pid,
  startedAt,
  signal,
  exact = false,
  toleranceMs,
}: {
  pid: number
  startedAt?: number | string
  signal: AbortSignal
  exact?: boolean
  toleranceMs?: number
}): Promise<boolean> {
  try {
    process.kill(pid, 0)
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : undefined
    if (code === "ESRCH") return false
    // Another user's process (a recycled PID) refuses the signal, but its
    // start time is still readable and settles whether it is the recorded one.
    if (code !== "EPERM" || startedAt === undefined) throw error
  }
  if (startedAt === undefined) return true
  // The host's own running child: its pid can't have been reused while the host holds it, and its start was read
  // once as it was spawned. Most of the pids a harness's registry names on a busy Mac are these.
  const own = hostStopping()?.spawnedAt?.(pid)
  if (own !== undefined)
    return processStartMatches(startedAt, own, toleranceMs ?? (exact ? 0 : START_TOLERANCE_MS))
  let actual: number
  try {
    actual = await processStartedAt(pid, signal)
  } catch (error) {
    // A process that exited after the signal check has no start time to read: it isn't the recorded one.
    if (!processExists(pid)) return false
    throw error
  }
  return processStartMatches(
    startedAt,
    actual,
    toleranceMs ?? (exact ? 0 : START_TOLERANCE_MS)
  )
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return !(error instanceof Error && "code" in error && error.code === "ESRCH")
  }
}

function executableMatches(expected: string, actual: string): boolean {
  // Windows' paths name a file in any case.
  if (onWindows()) [expected, actual] = [expected.toLowerCase(), actual.toLowerCase()]
  return isAbsolute(expected)
    ? actual === expected
    : basename(actual) === basename(expected)
}

/**
 * Resolve executable identity independently of argv. Node's `process.title`
 * overwrites both `ps command` and `ps comm` on macOS, so either field can
 * make an orphan look unrelated to the executable Mako actually spawned.
 */
export async function processExecutableMatches({
  pid,
  executable,
  signal,
}: {
  pid: number
  executable: string
  signal: AbortSignal
}): Promise<boolean> {
  const expected = await realpath(executable).catch(() => executable)
  if (onLinux() || onMac() || onWindows()) {
    try {
      return (await processExecutables(pid, signal)).some((executable) =>
        executableMatches(expected, executable)
      )
    } catch {
      return false
    }
  }
  throw new Error("Process executable identity is unavailable on this platform")
}
