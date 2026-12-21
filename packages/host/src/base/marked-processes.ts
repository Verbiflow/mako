import { hostProbe } from "./host-command.js"
import { readdir, readFile, readlink } from "node:fs/promises"
import { onLinux, onMac } from "./platform.js"
import { lineageOf, processTable } from "./process-lineage.js"


/** A process whose environment names a value, as `markedProcesses` finds it. */
export interface MarkedProcess {
  pid: number
  value: string
}

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

/**
 * This user's processes whose environment sets `variable`, with its value: on
 * macOS from `ps -E`, which shows the environment of a process its user owns
 * and no other's, except one of Apple's own programs (`/bin/sleep`), and on
 * Linux from `/proc/<pid>/environ`, readable the same way. Elsewhere none.
 * `probe` runs `ps`, for a caller that asks as its host stops.
 */
export async function markedProcesses(variable: string, signal: AbortSignal, probe: typeof hostProbe = hostProbe): Promise<MarkedProcess[]> {
  if (!NAME.test(variable)) throw new Error(`${variable} is not an environment variable's name`)
  if (onMac()) {
    const { stdout } = await probe("ps", ["-x", "-E", "-ww", "-o", "pid=,command="], { maxBuffer: 64 * 1024 * 1024, timeout: 5_000, signal })
    const marked = new RegExp(`(?:^|\\s)${variable}=(\\S+)`)
    const found: MarkedProcess[] = []
    for (const line of stdout.split("\n")) {
      if (!line.includes(variable)) continue
      const pid = Number(/^\s*(\d+)/.exec(line)?.[1])
      const value = marked.exec(line)?.[1]
      if (Number.isSafeInteger(pid) && value) found.push({ pid, value })
    }
    return found
  }
  if (!onLinux()) return []
  const prefix = `${variable}=`
  const found: MarkedProcess[] = []
  for (const name of await readdir("/proc")) {
    if (!/^\d+$/.test(name)) continue
    const environ = await readFile(`/proc/${name}/environ`, { encoding: "utf8", signal }).catch(() => "")
    const value = environ.split("\0").find((entry) => entry.startsWith(prefix))?.slice(prefix.length)
    if (value) found.push({ pid: Number(name), value })
  }
  return found
}

/** Each process's working folder, for those it can be read of. */
export async function processFolders(pids: readonly number[], signal: AbortSignal): Promise<Map<number, string>> {
  const folders = new Map<number, string>()
  if (!pids.length) return folders
  if (onLinux()) {
    for (const pid of pids) {
      const folder = await readlink(`/proc/${pid}/cwd`).catch(() => undefined)
      if (folder) folders.set(pid, folder)
    }
    return folders
  }
  if (!onMac()) return folders
  const { stdout } = await hostProbe("/usr/sbin/lsof", ["-nP", "-a", "-d", "cwd", "-Fpn", "-p", pids.join(",")], { maxBuffer: 1024 * 1024, timeout: 3_000, signal })
    .catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? "" }))
  let pid: number | undefined
  for (const line of stdout.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1))
    else if (line.startsWith("n") && pid !== undefined) folders.set(pid, line.slice(1))
  }
  return folders
}

/** The processes holding `file` open, among `pids`. */
export async function processesHolding(file: string, pids: readonly number[], signal: AbortSignal): Promise<Set<number>> {
  const holding = new Set<number>()
  if (!pids.length || !(onMac() || onLinux())) return holding
  const { stdout } = await hostProbe("lsof", ["-nP", "-a", "-Fp", "-p", pids.join(","), "--", file], { maxBuffer: 1024 * 1024, timeout: 3_000, signal })
    .catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? "" }))
  for (const line of stdout.split("\n")) if (line.startsWith("p")) holding.add(Number(line.slice(1)))
  return holding
}

/** A process the host started for a conversation (`ProviderChildren`), and the Session it runs as. */
export interface OwnedProcess {
  pid: number
  /** The Session its conversation runs, which its descendants' `MAKO_SESSION_ID` names. */
  session: string
}

/**
 * The processes descending from, or sharing a group with, a process the host started for a Session (`owned`), each
 * marked with that Session, as `MAKO_SESSION_ID` marks them: what an agent's shell started, read by lineage
 * (`lineageOf`). Where the environment can't be read (macOS shows none of its own programs' to `ps -E`), this is how a run a Thread's shell started is found. The nearest owner wins.
 */
export async function lineageMarked(owned: readonly OwnedProcess[], signal: AbortSignal): Promise<MarkedProcess[]> {
  if (!owned.length || !(onMac() || onLinux())) return []
  const sessions = new Map(owned.map((each) => [each.pid, each.session]))
  const table = await processTable(signal)
  const found: MarkedProcess[] = []
  for (const pid of table.keys()) {
    const owner = lineageOf(pid, table).find((each) => sessions.has(each))
    if (owner !== undefined) found.push({ pid, value: sessions.get(owner)! })
  }
  return found
}

/**
 * The marked processes both ways: by environment where it reads (`markedProcesses`), and by lineage from the host's
 * own (`lineageMarked`); a process both find keeps its environment's word.
 */
export async function markedOrOwned(variable: string, owned: readonly OwnedProcess[], signal: AbortSignal): Promise<MarkedProcess[]> {
  const [marked, lineage] = await Promise.all([markedProcesses(variable, signal).catch(() => []), lineageMarked(owned, signal)])
  const seen = new Set(marked.map((each) => each.pid))
  return [...marked, ...lineage.filter((each) => !seen.has(each.pid))]
}
