import { stoppingSignal } from "../base/host-stopping.js"
import { onWindows } from "../base/platform.js"
import { windowsTaskkill } from "../base/system-tools.js"
import { execFile, spawn } from "node:child_process"
import { getPriority } from "node:os"
import { promisify } from "node:util"
import { z } from "zod"
import { preferKilledForMemory } from "../base/memory-kills.js"
import { AwakeClock, type AwakeClockOptions } from "../base/awake-clock.js"

/** How long a stopped step's process group has between SIGTERM and SIGKILL. */
const GROUP_STOP_GRACE_MS = 5000

/** After SIGKILL, how long to wait for the group to be reaped before giving up on it. */
const GROUP_REAP_MS = 5000

export interface GroupRunOptions {
  cwd: string
  env: NodeJS.ProcessEnv
  /** `inherit` shows the step in the terminal; `pipe` hands its output to `output`. */
  stdio: "inherit" | "pipe"
  output?: (stream: "stdout" | "stderr", text: string) => void
  /** Stops the step's whole process group when it aborts. */
  signal?: AbortSignal
  /**
   * Stops it the same way once the machine has been awake this long while it ran (`AwakeClock`): a Mac asleep on
   * battery wakes for seconds a quarter hour, and a limit that counted its sleep stopped a step that had barely run.
   */
  timeoutMs?: number
  /** The clock the limit is counted on; a test's moves by hand. */
  clock?: AwakeClockOptions
  /** `GROUP_STOP_GRACE_MS` unless a test shortens it. */
  graceMs?: number
  /**
   * The niceness the step runs at (0 to 19, higher yields more), whatever the host's own (`niceIncrement`): it starts
   * under `nice`, so its first process has it before it runs and everything it starts inherits it (set after the
   * spawn, a process it forked at once kept the host's). A build Mako makes by itself yields to the person's work this
   * way. Windows has no niceness: it's ignored there.
   */
  niceness?: number
}

interface GroupRunResult {
  /** The step's exit code; null when a signal ended it. */
  code: number | null
  /** Why it was stopped, or null when it ended by itself. */
  stopped: "aborted" | "timeout" | null
  /** How long the machine slept while it ran. */
  sleptMs: number
  /** How long it had been awake since it last printed anything (`stdio: "pipe"`), as it ended. */
  quietMs: number
}

const errnoSchema = z.lazy(() => z.object({ code: z.string() }))
const run = promisify(execFile)

/**
 * Whether the process table shows nothing alive in group `group`. macOS answers EPERM for a group of only zombies, the
 * last member gone and not yet reaped, as it does for a live member Mako may not signal, so EPERM alone says neither. A
 * table that can't be read shows nothing, and the group counts as alive.
 */
async function groupHoldsNothingAlive(group: number): Promise<boolean> {
  const table = await run("ps", ["-A", "-o", "pgid=,stat="], { maxBuffer: 16 * 1024 * 1024, timeout: 5_000 }).catch(() => undefined)
  if (!table) return false
  return table.stdout.split("\n").every((row) => {
    const [pgid, stat] = row.trim().split(/\s+/)
    return Number(pgid) !== group || stat?.startsWith("Z") === true
  })
}

/**
 * `signalGroup` on Windows, which has no process groups: `kill(-pid)` there names no process, so it stopped nothing and
 * a stopped step ran on. A stop ends the step and every process under it at once (`taskkill /T /F`; a console program
 * hears no SIGTERM), while the step is there to find them by; a look asks only whether the step itself is.
 */
function signalTree(pid: number, name: NodeJS.Signals | 0, failed: (error: Error) => void): boolean {
  if (name === 0) {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  // taskkill answers 128 for a step already gone; only one still there makes its failure the stop's.
  void run(windowsTaskkill(), ["/PID", String(pid), "/T", "/F"], { timeout: 5_000, windowsHide: true }).catch(() => {
    if (signalTree(pid, 0, failed)) failed(new Error(`taskkill could not end the step's process tree (pid ${pid})`))
  })
  return true
}

/**
 * How much nicer than the host (`current`) a step starts so that it runs at `niceness`. `nice -n` adds to the niceness
 * it inherits, so a host started at -10 (as CI's macOS runner starts its jobs) ran a step meant for 7 at -3, ahead of
 * the person's own apps at 0, which is the opposite of yielding to them. A host already that nice or nicer runs the
 * step at its own niceness: only root may lower one.
 */
export function niceIncrement(niceness: number, current: number): number {
  return Math.max(0, niceness - current)
}

/**
 * Runs a build step (npm install, npm run build, packaging) in a process
 * group of its own, and stops the whole group when `signal` aborts or
 * `timeoutMs` passes: SIGTERM, then SIGKILL after `graceMs`.
 *
 * Signalling only the step's own pid stopped npm and left what it had
 * started (install scripts, the compile) writing node_modules and dist; a
 * second run then installed over the first. A stopped step therefore
 * settles only once nothing in its group is left, so whatever runs next
 * never overlaps it. Settings › Maintenance and `npm run update:local` both run
 * their steps through this.
 */
export async function runProcessGroup(command: string, args: string[], options: GroupRunOptions): Promise<GroupRunResult> {
  options = { ...options, signal: stoppingSignal(options.signal) }
  options.signal?.throwIfAborted()
  const grace = options.graceMs ?? GROUP_STOP_GRACE_MS
  const increment = options.niceness && !onWindows() ? niceIncrement(options.niceness, getPriority()) : 0
  const child = spawn(increment ? "/usr/bin/nice" : command, increment ? ["-n", String(increment), command, ...args] : args, {
    cwd: options.cwd,
    env: options.env,
    stdio: options.stdio === "inherit" ? "inherit" : ["ignore", "pipe", "pipe"],
    detached: true,
    // Windows gives a detached child a console window of its own; a build step shows none.
    windowsHide: true,
  })
  // A build that fills the memory is ended before the host that runs it (`CHILD_OOM_SCORE`).
  preferKilledForMemory(child.pid)
  const clock = new AwakeClock(options.clock)
  let printedAt = 0
  const output = (stream: "stdout" | "stderr", text: string) => {
    printedAt = clock.awakeMs
    options.output?.(stream, text)
  }
  child.stdout?.setEncoding("utf8").on("data", (text: string) => output("stdout", text))
  child.stderr?.setEncoding("utf8").on("data", (text: string) => output("stderr", text))
  let failure: Error | null = null
  /** A stop this group refused: nothing but its being gone settles that, a look at it being allowed included. */
  let denied: Error | null = null
  /** Whether the last look at the group was answered EPERM: of a live member, or of only zombies (`groupHoldsNothingAlive`). */
  let unclear = false
  /** Signals the group; false once nothing in it is left. */
  const signalGroup = (name: NodeJS.Signals | 0): boolean => {
    if (!child.pid) return false
    if (onWindows()) return signalTree(child.pid, name, (error) => { failure ??= error })
    try {
      process.kill(-child.pid, name)
      return true
    } catch (error) {
      const code = errnoSchema.safeParse(error).data?.code
      const raised = error instanceof Error ? error : new Error(String(error))
      if (code === "EPERM") {
        if (name === 0) unclear = true
        else denied ??= raised
        return true
      }
      if (code !== "ESRCH") failure ??= raised
      return false
    }
  }
  /** Whether the group has anything left, an unclear answer settled by the process table. */
  const present = async (): Promise<boolean> => {
    unclear = false
    if (!signalGroup(0)) return false
    return !unclear || !(await groupHoldsNothingAlive(child.pid!))
  }
  let stopped: GroupRunResult["stopped"] = null
  let killAt = 0
  // A step that ignores SIGTERM never exits by itself, so the SIGKILL is due whether or not it has.
  let force: ReturnType<typeof setTimeout> | undefined
  const stop = (reason: "aborted" | "timeout") => {
    if (stopped) return
    stopped = reason
    killAt = Date.now() + grace
    signalGroup("SIGTERM")
    force = setTimeout(() => signalGroup("SIGKILL"), grace)
  }
  if (options.timeoutMs !== undefined) clock.after(options.timeoutMs, () => stop("timeout"))
  const abort = () => stop("aborted")
  options.signal?.addEventListener("abort", abort, { once: true })
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject)
      child.once("close", resolve)
    })
    if (stopped) {
      // The step itself is gone; what it started may not be. Wait for its
      // group to empty, with SIGKILL at the grace for whatever is still there.
      const gone = async (until: number) => {
        while ((await present()) && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 25))
        return !(await present())
      }
      if (!(await gone(killAt))) {
        signalGroup("SIGKILL")
        await gone(Date.now() + GROUP_REAP_MS)
      }
      // Something outlived the stop, so the step's end is no end of its work.
      if (await present()) failure ??= denied ?? new Error("The step's process group outlived its kill")
    }
    if (failure) throw failure
    return { code, stopped, sleptMs: clock.sleptMs, quietMs: clock.awakeMs - printedAt }
  } finally {
    clock.stop()
    clearTimeout(force)
    options.signal?.removeEventListener("abort", abort)
  }
}
