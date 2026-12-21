import { hostProbe } from "../base/host-command.js"
import { physicalFootprints, type ProcessFootprint } from "../base/process-footprint.js"
import type { JournalWriterFootprint, MakoFootprint, MakoProcess, RescanFootprint, WatchFootprint } from "../contracts/mako-footprint.js"
import type { MethodTable } from "../base/methods.js"
import { onWindows } from "../base/platform.js"
import { windowsProcessRows, type WindowsProcessRow } from "../base/windows-machine.js"


export interface ProcessRow {
  pid: number
  ppid: number
  rssKb: number
  cpuPercent: number
  cpuSeconds: number
  command: string
}

/** What Mako's own daemons call themselves (`process.title`). */
const TITLES = new Map([
  ["mako-syncd", "sync daemon"],
  ["mako-sleep-watch", "sleep watch"],
  ["mako-file-events", "file events"],
])

/** What Chromium's `--type` names a helper of the app. */
const HELPER_TYPES = new Map([
  ["renderer", "window"],
  ["gpu-process", "graphics"],
  ["utility", "utility"],
])

/** `ps`'s cumulative CPU time, `[[dd-]hh:]mm:ss.cc`, in seconds. */
export function cpuTime(text: string): number {
  const [days, clock] = text.includes("-") ? text.split("-") : ["0", text]
  const parts = (clock ?? "").split(":").map(Number).reverse()
  const seconds = (parts[0] ?? 0) + (parts[1] ?? 0) * 60 + (parts[2] ?? 0) * 3600 + Number(days) * 86_400
  return Number.isFinite(seconds) ? Math.round(seconds * 10) / 10 : 0
}

export function processRows(stdout: string): ProcessRow[] {
  const rows: ProcessRow[] = []
  for (const line of stdout.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s+(\S+)\s+(.*)$/.exec(line)
    if (!match) continue
    rows.push({ pid: Number(match[1]), ppid: Number(match[2]), rssKb: Number(match[3]), cpuPercent: Number(match[4]), cpuSeconds: cpuTime(match[5]!), command: match[6]! })
  }
  return rows
}

type HostPlace = { pid: number; ppid: number; inApp: boolean }

function childrenOf(rows: readonly ProcessRow[]): Map<number, ProcessRow[]> {
  const children = new Map<number, ProcessRow[]>()
  for (const row of rows) {
    const siblings = children.get(row.ppid)
    if (siblings) siblings.push(row)
    else children.set(row.ppid, [row])
  }
  return children
}

/** The pids `makoProcesses` counts: the app and its helpers, the host and everything under it. */
export function makoPids(rows: readonly ProcessRow[], host: HostPlace): number[] {
  const children = childrenOf(rows)
  const pids = new Set(host.inApp && rows.some((row) => row.pid === host.ppid) ? [host.ppid, ...(children.get(host.ppid) ?? []).map((row) => row.pid)] : [])
  const stack = [host.pid]
  while (stack.length) {
    const pid = stack.pop()!
    if (pids.has(pid) && pid !== host.pid) continue
    pids.add(pid)
    for (const child of children.get(pid) ?? []) stack.push(child.pid)
  }
  return [...pids]
}

/**
 * Mako's processes in a process table: the app that runs this host, its
 * helpers, the host and the children it runs for itself (named daemons, the
 * watcher and history children). Everything else under the host is an
 * agent or what an agent ran, counted apart. Memory is each process's
 * physical footprint from `footprints`, its resident size where it has none.
 */
export function makoProcesses(
  rows: readonly ProcessRow[], host: HostPlace, own: ReadonlyMap<number, string>, footprints: ReadonlyMap<number, ProcessFootprint> = new Map(),
): Pick<MakoFootprint, "processes" | "agents"> {
  const children = childrenOf(rows)
  const memoryOf = (row: ProcessRow) => footprints.get(row.pid)?.bytes ?? row.rssKb * 1024
  const processes: MakoProcess[] = []
  const add = (row: ProcessRow, role: string) =>
    processes.push({ pid: row.pid, role, cpuPercent: row.cpuPercent, cpuSeconds: row.cpuSeconds, memoryBytes: memoryOf(row) })
  // A host run on its own (tests, `npm run host`) has a shell above it, not the app.
  const app = host.inApp ? rows.find((row) => row.pid === host.ppid) : undefined
  if (app) {
    add(app, "app")
    for (const helper of children.get(app.pid) ?? []) {
      if (helper.pid === host.pid) continue
      const type = /--type=(\S+)/.exec(helper.command)?.[1]
      const network = type === "utility" && helper.command.includes("NetworkService")
      add(helper, network ? "network" : (type && HELPER_TYPES.get(type)) ?? "helper")
    }
  }
  const self = rows.find((row) => row.pid === host.pid)
  if (self) add(self, "host")
  const agents = { count: 0, cpuPercent: 0, memoryBytes: 0 }
  const agent = (row: ProcessRow) => {
    agents.count++
    agents.cpuPercent += row.cpuPercent
    agents.memoryBytes += memoryOf(row)
    for (const child of children.get(row.pid) ?? []) agent(child)
  }
  for (const child of children.get(host.pid) ?? []) {
    const role = own.get(child.pid) ?? TITLES.get(child.command.split(" ")[0] ?? "")
    if (role) add(child, role)
    else agent(child)
  }
  agents.cpuPercent = Math.round(agents.cpuPercent * 10) / 10
  return { processes, agents }
}

/** Every process on this machine now, from `ps`, or from Mako's helper on Windows. It throws where neither can say. */
export async function readProcessTable(): Promise<ProcessRow[]> {
  if (onWindows()) {
    const rows = await windowsProcessRows()
    if (!rows) throw new Error("Windows' processes couldn't be read")
    return windowsTable(rows, Date.now())
  }
  const { stdout } = await hostProbe("ps", ["-axo", "pid=,ppid=,rss=,%cpu=,time=,command="], {
    env: { ...process.env, LC_ALL: "C" },
    maxBuffer: 64 * 1024 * 1024,
    timeout: 5_000,
  })
  return processRows(stdout)
}

/** Windows' processes as `ps` lists them elsewhere: CPU as the share of a core since each started. */
export function windowsTable(rows: readonly WindowsProcessRow[], now: number): ProcessRow[] {
  return rows.map(({ pid, ppid, workingSetBytes, cpuSeconds, startedMs, command }) => ({
    pid, ppid, rssKb: Math.round(workingSetBytes / 1024), cpuPercent: Math.round((cpuSeconds / Math.max(1, (now - startedMs) / 1000)) * 1000) / 10, cpuSeconds, command,
  }))
}

/** Mako's footprint on this Mac now: its processes from `ps` and their physical footprint, and the file watching and rescans this host reports. */
export async function readMakoFootprint(deps: { watching: WatchFootprint; rescans: RescanFootprint | null; journalWriter?: JournalWriterFootprint; attributionFailure?: string }): Promise<MakoFootprint> {
  const rows = await readProcessTable()
  const own = new Map<number, string>()
  if (deps.watching.child?.pid) own.set(deps.watching.child.pid, "file watcher")
  const host = { pid: process.pid, ppid: process.ppid, inApp: Boolean(process.versions.electron) }
  return {
    at: new Date().toISOString(),
    ...makoProcesses(rows, host, own, await physicalFootprints(makoPids(rows, host))),
    watching: deps.watching,
    rescans: deps.rescans,
    ...(deps.journalWriter && { journalWriter: deps.journalWriter }),
    ...(deps.attributionFailure !== undefined && { attributionFailure: deps.attributionFailure }),
  }
}

export function declareFootprintMethods(methods: MethodTable, read: () => { watching: WatchFootprint; rescans: RescanFootprint | null; journalWriter?: JournalWriterFootprint; attributionFailure?: string }): void {
  methods.handle("mako:mako-footprint", () => readMakoFootprint(read()))
}
