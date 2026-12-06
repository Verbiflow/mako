import { HostFailureError } from "../contracts/provider-failure.js"
import type { ProviderFailureEvidence } from "../contracts/provider-failure-evidence.js"
import { hostSpawnTree, closeHostChild, endHostChildWithParent } from "../base/host-command.js"
import type { ChildProcess, ChildProcessWithoutNullStreams, SpawnOptions } from "node:child_process"
import type { EventEmitter } from "node:events"
import { statSync } from "node:fs"
import { hostWarn } from "../base/host-log.js"
import { hostStopping } from "../base/host-stopping.js"
import { oomKills } from "../base/memory-kills.js"
import { errorMessage } from "../base/error-message.js"
import { onWindows } from "../base/platform.js"
import { signalProcessTree } from "../base/process-tree.js"
import { trackProviderPid, untrackProviderPid } from "../base/provider-children.js"
import { endChildInput } from "@mako/sessions/child-input"

/**
 * A provider was asked to start in a folder that is gone. Node reports that
 * spawn as ENOENT against the executable, which read as "Claude Code is not
 * installed" for a binary that was there, every two minutes, for a
 * worktree an e2e test had deleted.
 */
export class MissingWorkingDirectoryError extends HostFailureError {
  readonly cwd: string

  constructor(cwd: string) {
    super("missing-folder", `The folder ${cwd} no longer exists. Open this in a folder that exists.`)
    this.name = "MissingWorkingDirectoryError"
    this.cwd = cwd
  }
}

export function workingDirectoryExists(cwd: string): boolean {
  return statSync(cwd, { throwIfNoEntry: false })?.isDirectory() ?? false
}

export type ProviderSpawnOptions = Omit<SpawnOptions, "stdio" | "cwd"> & { cwd?: string }

/**
 * Starts a provider's process: the harness CLI, app-server, SDK child or
 * discovery probe. Every harness launches through here, so a missing folder
 * fails the same way for each of them, naming the folder, a long-lived
 * process is recorded for reaping from the moment it exists, and what it
 * leaves behind when it exits (its pipes, its process group) is ended.
 */
export function spawnProviderProcess(
  command: string,
  args: readonly string[],
  options: ProviderSpawnOptions,
  tracked?: { kind: string; owner: string; session?: string | null }
): ChildProcessWithoutNullStreams {
  if (options.cwd !== undefined && !workingDirectoryExists(options.cwd))
    throw new MissingWorkingDirectoryError(options.cwd)
  // Its whole tree is the host's: on Windows in a job that ends with it, or with a host that is killed.
  const child = hostSpawnTree(command, args, { ...options, stdio: ["pipe", "pipe", "pipe"] })
  endHostChildWithParent(child)
  watchMemoryKill(child)
  const pid = child.pid
  if (tracked && pid) trackProviderPid({ pid, executable: child.spawnfile, ...tracked })
  // The runner owns the single exit listener, leaving an SDK room for its own.
  child.once("close", () => {
    if (tracked && pid) void closeHostChild(child).then(() => untrackProviderPid(pid), () => {})
  })
  return child
}

/** The kill count (`oomKills`) when each provider process started, on Linux, where the kernel counts them. */
const killsAtStart = new WeakMap<EventEmitter, { child: ChildProcess; before: number }>()
/** What `killedForMemory` found for a process that has exited, so it's read and logged once. */
const memoryKills = new WeakMap<EventEmitter, boolean>()

/** Notes the kill count as a provider process starts. No listener: the runner's exit listener stays the only one. */
function watchMemoryKill(child: ChildProcess): void {
  const before = oomKills()
  if (before !== undefined) killsAtStart.set(child, { child, before })
}

/**
 * Whether Linux's out-of-memory killer ended this provider process: it exited on a SIGKILL that Mako didn't send,
 * while the count of such kills where the host's children run went up since it started (`oomKills`). Read when a
 * harness hears of the exit, so a later kill elsewhere can't count. The kernel names no process to an unprivileged
 * reader, so a SIGKILL from elsewhere in the same window, rare beside the kernel's, would read as one too.
 */
export function killedForMemory(process: EventEmitter | undefined): boolean {
  const started = process && killsAtStart.get(process)
  if (!started) return false
  const known = memoryKills.get(started.child)
  if (known !== undefined) return known
  const { child, before } = started
  if (child.signalCode === null) return false
  const after = child.signalCode === "SIGKILL" && !child.killed && !ending.has(child) && !hostStopping()?.signal.aborted ? oomKills() : undefined
  const killed = after !== undefined && after > before
  memoryKills.set(child, killed)
  if (killed) hostWarn("provider", "Linux ended a provider process when this machine ran out of memory", { pid: child.pid ?? "", kills: after - before })
  return killed
}

/**
 * `killedForMemory` for what may hear of a process's end before Node emits its exit (an SDK's stream that closed with
 * it, the same moment): waits for the exit, `graceMs` at most, and only for a process it watches.
 */
export async function endedForMemory(child: ChildProcess | undefined, graceMs = EXIT_SEEN_MS): Promise<boolean> {
  if (!child || !killsAtStart.has(child)) return false
  if (child.exitCode === null && child.signalCode === null)
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer)
        child.off("exit", done)
        resolve()
      }
      const timer = setTimeout(done, graceMs)
      child.once("exit", done)
    })
  return killedForMemory(child)
}

/**
 * What a session says of a provider process Linux ended for memory, in place of its exit's own words or its stderr: its
 * row's headline is the kind's (`describeProviderFailure`), these words its Details.
 */
export const MEMORY_KILL = {
  message: "Linux stopped the agent's process because this machine ran out of memory (SIGKILL)",
  evidence: { kind: "out-of-memory", source: "host" },
} as const satisfies { message: string; evidence: ProviderFailureEvidence }

/** Whether the process has exited as far as Node has seen, or never started; until then it is this one's unreaped child. */
export function providerProcessGone(child: ChildProcess): boolean {
  return child.pid === undefined || child.exitCode !== null || child.signalCode !== null
}

/** How ending a provider process came out: Node saw it exit, or it was still there a grace after SIGKILL and may still write. */
export type ProviderProcessEnd = "exited" | "outlived"

/** A close that couldn't prove its process gone. Whoever holds the process's place keeps it, and a later close tries again. */
export class ProviderProcessOutlivedError extends HostFailureError {
  readonly pid: number | undefined

  constructor(pid: number | undefined) {
    super("resume-failed", `A provider process${pid ? ` (pid ${pid})` : ""} is still running after Mako tried to end it.`)
    this.name = "ProviderProcessOutlivedError"
    this.pid = pid
  }
}

const ending = new WeakMap<ChildProcess, Promise<ProviderProcessEnd>>()

/**
 * Ends a provider process this host spawned, and says how that came out: `first` asks it to go (its input closed, or
 * SIGTERM), then SIGTERM if it hasn't, then SIGKILL, a grace apart; a process still there a grace after SIGKILL is
 * warned of and no longer waited for, which is `outlived`, not `exited`. Every signal goes through the process's own
 * handle and only before Node has seen it exit, while it is this process's unreaped child and its pid can't be
 * another's. A second call joins the first while it runs; one after `outlived` starts over. Never rejects, so it can
 * run in the background; what holds a place on this process uses `closeProviderProcess`.
 */
export function endProviderProcess(child: ChildProcess, first: "input" | "SIGTERM" = "SIGTERM", graceMs = END_GRACE_MS): Promise<ProviderProcessEnd> {
  const already = ending.get(child)
  if (already) return already
  const ended = new Promise<ProviderProcessEnd>((resolve) => {
    if (providerProcessGone(child)) return resolve("exited")
    const timers: ReturnType<typeof setTimeout>[] = []
    const done = (end: ProviderProcessEnd) => {
      for (const timer of timers) clearTimeout(timer)
      child.off("exit", exited)
      child.off("error", failed)
      resolve(end)
    }
    const exited = () => done("exited")
    const failed = () => { if (providerProcessGone(child)) done("exited") }
    child.once("exit", exited)
    child.on("error", failed)
    const signal = (name: NodeJS.Signals) => {
      if (providerProcessGone(child)) return
      // Windows ends only the process Node holds: a `.cmd` launcher's shell, leaving the program it ran. Its tree ends
      // here while the process is still there to find it by (Node holds its handle, so its pid is no other's).
      if (onWindows() && child.pid) signalProcessTree(child.pid, name)
      else child.kill(name)
    }
    if (first === "input") endChildInput(child)
    else signal("SIGTERM")
    const harder: NodeJS.Signals[] = first === "input" ? ["SIGTERM", "SIGKILL"] : ["SIGKILL"]
    harder.forEach((name, step) => timers.push(setTimeout(() => signal(name), graceMs * (step + 1))))
    timers.push(setTimeout(() => {
      hostWarn("provider", "a provider process outlived SIGKILL; no longer waiting for it", { pid: child.pid ?? "" })
      ending.delete(child)
      done("outlived")
    }, graceMs * (harder.length + 1)))
  })
  ending.set(child, ended)
  return ended
}

/** `endProviderProcess` for what holds a place on the process: resolves only once it's gone, and rejects when it can't say so. */
export async function closeProviderProcess(child: ChildProcess, first: "input" | "SIGTERM" = "SIGTERM", graceMs = END_GRACE_MS): Promise<void> {
  if (await endProviderProcess(child, first, graceMs) === "outlived") throw new ProviderProcessOutlivedError(child.pid)
  // The provider itself has ended, so nothing of it writes its session any more: what it left in its process group (a
  // tool's helper, a server a command started) is reaped from here on and never holds the session. A cleanup that
  // failed refused the close, so a Fin whose harness had run out couldn't move to another one (2026-11-30).
  await closeHostChild(child).catch((error: Error) => {
    hostWarn("provider", "a provider's process ended, and what it left behind is still being ended", { pid: child.pid ?? "", error: errorMessage({ error }) })
    reapLater(child, 1)
  })
}

/** Ends what an ended provider left in its group, again a little later; a few tries, each in the log when it fails. */
function reapLater(child: ChildProcess, attempt: number): void {
  const timer = setTimeout(() => {
    void closeHostChild(child).catch((error: Error) => {
      if (attempt < REAP_ATTEMPTS) reapLater(child, attempt + 1)
      else hostWarn("provider", "an ended provider's leftover processes couldn't be ended", { pid: child.pid ?? "", attempts: attempt, error: errorMessage({ error }) })
    })
  }, REAP_RETRY_MS * attempt)
  timer.unref()
}

const REAP_RETRY_MS = 5_000
const REAP_ATTEMPTS = 3

/** How long a stream that ended waits to see its process's exit, which comes within milliseconds of it. */
const EXIT_SEEN_MS = 500

/** How long a provider gets to end at each request before the next, harder one. */
const END_GRACE_MS = 2_000
