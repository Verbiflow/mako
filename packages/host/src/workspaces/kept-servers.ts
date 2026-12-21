import { mkdir, readdir, readFile, rm } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { identity, probe, readTable, signal, terminate, type LeftServers, type StartedFor } from "../base/command-groups.js"
import { scrubRun } from "../base/diagnostic-output.js"
import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { physicalFootprints } from "../base/process-footprint.js"
import { TableIndex, type Row } from "../base/process-table.js"
import { inside, systemPortsFrom } from "./app-probe.js"

/*
 * The servers agents left running by hand (`nohup npm run dev &`, `setsid`, `disown`). What a harness started ends with
 * its process (`ProviderGroups`), and Mako closes an idle one minutes after a turn, so a server left for the person to
 * look at was gone when they did. One that its agent had let go of, and that listens on a port someone chose, is kept
 * instead: its Thread's apps list it with a Stop, and it ends when that Thread is closed or archived, or once nobody
 * has used it or its Thread for hours.
 *
 * They're records of their own, a file per server, and no part of the app's (`ThreadProcesses`): an app's start, setup
 * and room decide by what the recipe runs, which these aren't.
 */

const ServerSchema = z.lazy(() => z.object({
  id: z.string().regex(ID),
  thread: z.string(),
  /** The Session whose agent started it. */
  session: z.string(),
  /** As the person reads it: its secrets masked. */
  command: z.string(),
  /** Where it works. */
  folder: z.string().optional(),
  ports: z.array(z.number().int()).min(1),
  startedAt: z.number(),
  /** When it, or its Thread, was last seen in use. */
  usedAt: z.number(),
  /** Its processes as last seen, as `pid:startedMs`: one whose parent has ended since is still its own. */
  members: z.array(z.string()).min(1),
}))
export type KeptServer = z.infer<typeof ServerSchema>

/** One that runs, with what it holds resident, which counts what its processes share once for each (`measured`). */
export interface RunningServer extends KeptServer {
  memoryBytes: number
  pids: number[]
}

/** What each process listens on, and which have someone connected to that. */
interface Sockets {
  listening: Map<number, number[]>
  used: Set<number>
}

interface KeptServersDeps {
  /** A file per server. */
  root: string
  /** Its Thread is archived, so nothing it left is kept. */
  archived?(thread: string): boolean
  now?(): number
  table?(): Promise<Row[]>
  /** Each process's whole command line and folder. */
  describe?(pids: readonly number[]): Promise<Map<number, { command: string; folder?: string }>>
  sockets?(pids: readonly number[]): Promise<Sockets>
  /** The first port the system hands out by itself. */
  systemPorts?(): Promise<number>
  kill?(target: number, signal: NodeJS.Signals): void
  graceMs?: number
}

const ID = /^server-\d+-\d+$/
/** How long a stopped server may take before SIGKILL: a database writes what it holds first. */
const GRACE_MS = 10_000
/** A look answers for whoever asks this soon after. */
const FRESH_MS = 2_000

export const isServerId = (id: string): boolean => ID.test(id)

export class KeptServers implements LeftServers {
  readonly #deps: KeptServersDeps
  readonly #now: () => number
  /** Threads and Sessions the person was done with, and when: what an agent of theirs launched before that leaves ends. */
  readonly #over = new Map<string, number>()
  /** When each Thread's agent was last at work, written down at the next idle look. */
  readonly #touched = new Map<string, number>()
  readonly #changes = new Set<() => void>()
  #look: { at: number; servers: Promise<RunningServer[]> } | undefined

  constructor(deps: KeptServersDeps) {
    this.#deps = deps
    this.#now = deps.now ?? Date.now
  }

  /** Hears that a server was kept or ended here. */
  onChange(listener: () => void): () => void {
    this.#changes.add(listener)
    return () => this.#changes.delete(listener)
  }

  /**
   * Keeps each server among what an agent let go of and left: a process that listens on a port someone chose, with what
   * started it as far up as the agent let go, and all they started. A port the system picked is a tool's own daemon or
   * a test's leftover, and a browser open to a debugger is some tool's too: those end with the agent.
   */
  async keep({ owner, left, rows }: { owner: StartedFor; left: readonly Row[]; rows: readonly Row[] }): Promise<void> {
    if (this.#done(owner)) return
    const known = await this.kept()
    const candidates = new Map(left.filter((row) => !known.has(identity(row))).map((row) => [row.pid, row]))
    if (!candidates.size) return
    const { listening } = await (this.#deps.sockets ?? socketsOf)([...candidates.keys()])
    if (!listening.size) return
    const chosenBelow = await (this.#deps.systemPorts ?? systemPortsFrom)()
    const serving = [...listening].filter(([pid, ports]) => candidates.has(pid) && ports.some((port) => port < chosenBelow))
    if (!serving.length) return
    const roots = new Map<number, Row>()
    for (const [pid] of serving) {
      let root = candidates.get(pid)!
      for (let parent = candidates.get(root.ppid); parent && parent.startedMs <= root.startedMs && parent !== root; parent = candidates.get(root.ppid)) root = parent
      roots.set(root.pid, root)
    }
    const index = new TableIndex(rows, process.pid)
    const described = await (this.#deps.describe ?? describe)([...new Set([...roots.keys(), ...serving.map(([pid]) => pid)])])
    await Promise.all([...roots.values()].map(async (root) => {
      const members = [root, ...index.descendants(root)]
      const pids = new Set(members.map((row) => row.pid))
      const own = serving.filter(([pid]) => pids.has(pid))
      if (own.some(([pid]) => described.get(pid)?.command.includes("--remote-debugging-p"))) return
      const about = described.get(root.pid)
      const server: KeptServer = {
        id: `server-${root.pid}-${root.startedMs}`,
        thread: owner.thread,
        session: owner.session,
        command: serverName(about?.command ?? "", about?.folder),
        ...(about?.folder && { folder: about.folder }),
        ports: [...new Set(own.flatMap(([, ports]) => ports))].sort((a, b) => a - b),
        startedAt: root.startedMs,
        usedAt: this.#now(),
        members: members.map(identity),
      }
      await this.#save(server)
      hostLog("threads", "kept a server an agent left running", { server: server.id, thread: server.thread, ports: server.ports.join(",") })
      // Archived or closed while this was written.
      if (this.#done(owner)) await this.stop(server.id, "its Thread is done")
    }))
    this.#changed()
  }

  async kept(): Promise<ReadonlySet<string>> {
    return new Set((await this.#records()).flatMap((server) => server.members))
  }

  /** The servers running now; one that ended is forgotten. */
  running(): Promise<RunningServer[]> {
    const last = this.#look
    if (last && performance.now() - last.at < FRESH_MS) return last.servers
    const look = { at: performance.now(), servers: this.#read() }
    this.#look = look
    look.servers.catch(() => { if (this.#look === look) this.#look = undefined })
    return look.servers
  }

  /** What each holds of the machine's memory, by id, where the system says. */
  async measured(servers: readonly RunningServer[]): Promise<Map<string, number>> {
    const footprints = await physicalFootprints(servers.flatMap((server) => server.pids))
    return new Map(servers.flatMap((server) => {
      const read = server.pids.flatMap((pid) => footprints.get(pid)?.bytes ?? [])
      return read.length === server.pids.length ? [[server.id, read.reduce((sum, bytes) => sum + bytes, 0)] as const] : []
    }))
  }

  /** A Thread's agent is at work, which counts as using what it left running. */
  touch(thread: string): void {
    this.#touched.set(thread, this.#now())
  }

  /** Ends a server with all it started; false when there's none of that name. */
  async stop(id: string, why: string): Promise<boolean> {
    const server = (await this.#records()).find((each) => each.id === id)
    if (!server) return false
    const members = new Set(server.members)
    await terminate(this.#deps.table ?? readTable, (rows) => {
      const own = ownRows(rows, members)
      // What it started since is ended with it, also once its parent is gone.
      for (const row of own) members.add(identity(row))
      return own.map((row) => row.pid)
    }, this.#deps.kill ?? signal, this.#deps.graceMs ?? GRACE_MS)
    await rm(this.#file(id), { force: true })
    hostLog("threads", "ended a server an agent left running", { server: id, thread: server.thread, why })
    this.#changed()
    return true
  }

  /** The person is done with a Thread, or with one Session of it: what its agents left running ends, and what they leave from here. */
  async end(of: { thread: string } | { session: string }, why: string): Promise<void> {
    const over = "thread" in of ? of.thread : of.session
    this.#over.set(over, this.#now())
    await this.#stopEach((server) => ("thread" in of ? server.thread : server.session) === over, why)
  }

  /** A folder goes: what works in it ends first. */
  async endIn(folder: string): Promise<void> {
    await this.#stopEach((server) => inside(server.folder, folder), "its folder is removed")
  }

  /** Ends each server nobody has used for `quietMs` (no connection to its port, and its Thread's agents not at work), and any whose Thread is archived. */
  async stopIdle(quietMs: number): Promise<string[]> {
    const servers = await this.running()
    if (!servers.length) return []
    const now = this.#now()
    const { used } = await (this.#deps.sockets ?? socketsOf)(servers.flatMap((server) => server.pids))
    const idle: string[] = []
    for (const server of servers) {
      const usedAt = server.pids.some((pid) => used.has(pid)) ? now : Math.max(server.usedAt, this.#touched.get(server.thread) ?? 0)
      if (this.#archived(server.thread) || now - usedAt >= quietMs) idle.push(server.id)
      else if (usedAt > server.usedAt) await this.#save(ServerSchema.parse({ ...server, usedAt }))
    }
    for (const id of idle) await this.stop(id, "unused for hours, or its Thread is archived")
    return idle
  }

  async #stopEach(which: (server: KeptServer) => boolean, why: string): Promise<void> {
    const servers = (await this.#records()).filter(which)
    await Promise.all(servers.map((server) => this.stop(server.id, why).catch((error) =>
      hostWarn("threads", "a server an agent left running didn't end", { server: server.id, error: errorMessage({ error }) }))))
  }

  #done({ thread, session, since }: StartedFor): boolean {
    return Math.max(this.#over.get(thread) ?? 0, this.#over.get(session) ?? 0) >= since || this.#archived(thread)
  }

  /** A stopping host has closed its Thread store before its last agents are gone: kept then, and asked again by the next (`stopIdle`). */
  #archived(thread: string): boolean {
    try {
      return this.#deps.archived?.(thread) === true
    } catch {
      return false
    }
  }

  async #read(): Promise<RunningServer[]> {
    const records = await this.#records()
    if (!records.length) return []
    const rows = await (this.#deps.table ?? readTable)()
    const found = records.map((server) => ({ server, own: ownRows(rows, new Set(server.members)) }))
    const running: RunningServer[] = []
    for (const { server, own } of found) {
      if (!own.length) {
        await rm(this.#file(server.id), { force: true })
        continue
      }
      const members = own.map(identity)
      const next = { ...server, members }
      if (members.length !== server.members.length || members.some((id) => !server.members.includes(id))) await this.#save(next)
      running.push({ ...next, pids: own.map((row) => row.pid), memoryBytes: own.reduce((sum, row) => sum + row.rssKb * 1024, 0) })
    }
    return running.sort((a, b) => a.startedAt - b.startedAt)
  }

  async #records(): Promise<KeptServer[]> {
    const names = await readdir(this.#deps.root).catch(() => [])
    const read = await Promise.all(names.filter((name) => name.endsWith(".json")).map(async (name) => {
      const text = await readFile(join(this.#deps.root, name), "utf8").catch(() => undefined)
      return text === undefined ? undefined : parsed(text)
    }))
    return read.filter((server) => server !== undefined)
  }

  async #save(server: KeptServer): Promise<void> {
    await mkdir(this.#deps.root, { recursive: true, mode: 0o700 })
    await writeFileAtomically(this.#file(server.id), JSON.stringify(server), { mode: 0o600 })
  }

  #file(id: string): string {
    return join(this.#deps.root, `${id}.json`)
  }

  #changed(): void {
    this.#look = undefined
    for (const listener of this.#changes) listener()
  }
}

function parsed(text: string): KeptServer | undefined {
  try {
    return ServerSchema.safeParse(JSON.parse(text)).data
  } catch {
    return undefined
  }
}

/** Those of `members` that still run, and all they started. */
function ownRows(rows: readonly Row[], members: ReadonlySet<string>): Row[] {
  const index = new TableIndex(rows, process.pid)
  const own = new Map<number, Row>()
  for (const row of rows) if (members.has(identity(row))) for (const each of [row, ...index.descendants(row)]) own.set(each.pid, each)
  return [...own.values()]
}

/** A server's command as a person knows it: its program by name, and its files from where it works. */
export function serverName(command: string, folder?: string): string {
  const shown = scrubRun(folder ? command.replaceAll(`${folder}/`, "") : command).trim().replace(/^\/\S*\/(?=[^/\s]+(\s|$))/, "")
  return shown.slice(0, NAME_MOST) || "A server"
}
const NAME_MOST = 200

const LSOF_ENV = { LC_ALL: "C", PATH: `${process.env.PATH ?? ""}:/usr/sbin:/usr/bin:/sbin:/bin` }

const NothingFound = z.lazy(() => z.object({ code: z.literal(1), stdout: z.string() }))
/** `lsof`, which exits 1 when some pid has just ended or nothing matches: what it printed still holds. */
async function lsof(args: readonly string[]): Promise<string[]> {
  const { stdout } = await probe("lsof", ["-nP", "-w", "-a", ...args], { env: { ...process.env, ...LSOF_ENV } }).catch((error) => {
    const ended = NothingFound.safeParse(error)
    if (ended.success) return ended.data
    throw error
  })
  return stdout.split("\n")
}

async function socketsOf(pids: readonly number[]): Promise<Sockets> {
  const listening = new Map<number, number[]>()
  const connected: { pid: number; port: number }[] = []
  let pid = 0
  let name = ""
  for (const line of await lsof(["-p", pids.join(","), "-iTCP", "-FpnT"])) {
    const value = line.slice(1)
    if (line[0] === "p") pid = Number(value)
    else if (line[0] === "n") name = value
    else if (line === "TST=LISTEN") {
      const port = portOf(name)
      if (port && !listening.get(pid)?.includes(port)) listening.set(pid, [...listening.get(pid) ?? [], port])
    } else if (line === "TST=ESTABLISHED") {
      const port = portOf(name.split("->")[0]!)
      if (port) connected.push({ pid, port })
    }
  }
  const served = new Set([...listening.values()].flat())
  return { listening, used: new Set(connected.filter(({ port }) => served.has(port)).map((each) => each.pid)) }
}

const portOf = (address: string) => Number(/:(\d+)$/.exec(address)?.[1])

async function describe(pids: readonly number[]): Promise<Map<number, { command: string; folder?: string }>> {
  const list = pids.join(",")
  const [{ stdout }, folders] = await Promise.all([
    probe("ps", ["-ww", "-o", "pid=,command=", "-p", list], { env: { ...process.env, LC_ALL: "C" } }),
    lsof(["-p", list, "-d", "cwd", "-Fpn"]),
  ])
  const found = new Map<number, { command: string; folder?: string }>()
  for (const line of stdout.split("\n")) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line)
    if (match) found.set(Number(match[1]), { command: match[2]! })
  }
  let pid = 0
  for (const line of folders) {
    if (line[0] === "p") pid = Number(line.slice(1))
    else if (line[0] === "n") {
      const about = found.get(pid)
      if (about) about.folder = line.slice(1)
    }
  }
  return found
}
