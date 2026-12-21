import { execFile } from "node:child_process"
import { mkdir, readdir, readFile, rm } from "node:fs/promises"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { z } from "zod"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { hostProbe } from "./host-command.js"
import { errorMessage } from "./error-message.js"
import type { ProbeOptions } from "./host-stopping.js"
import { PROVIDER_MARK } from "./host-environment.js"
import type { HostJobs } from "./host-jobs.js"
import { hostLog, hostWarn } from "./host-log.js"
import { hostStopping } from "./host-scope.js"
import { markedProcesses } from "./marked-processes.js"
import { onLinux, onMac, onWindows } from "./platform.js"
import { START_READING_TOLERANCE_MS } from "./process-liveness.js"
import { parseTable, TableIndex, type Row, type RunLeader } from "./process-table.js"

/** What a test replaces: the table, the signal, and the waits. */
interface CommandGroupsOptions {
  table?: () => Promise<Row[]>
  /** `process.kill`: a pid, or a group as its negative. */
  kill?: (target: number, signal: NodeJS.Signals) => void
  /** How long Stop waits for the provider to end what it ends itself before it looks for what it left. */
  settleMs?: number
  graceMs?: number
  /** How long the servers a provider was told to let go of get to end (`endPart`). */
  leftMs?: number
  /** The provider's mark (`PROVIDER_MARK`), which everything it starts carries. */
  mark?: string
  /** Finds what carries a mark. */
  marked?: typeof carrying
  /** Where the noted groups are kept, so the next host ends them when this one dies before the provider's exit is heard. */
  ledger?: CommandGroupLedger
}

/**
 * The process groups that what a provider started runs in apart from its own, noted while it runs so they end with it.
 *
 * A provider's process leads a group of its own, which ends with it (`processRunner`), but most of what it starts isn't
 * in that group: Codex starts each MCP server and each command as a group's leader, Claude Code its shells, agy every
 * `run_command`, and a server's own helper (a browser, a language server) often leads one too. When the provider goes,
 * those are reparented to init in groups nothing of Mako's names, and one that doesn't end by itself runs until the
 * machine restarts. So while the provider works, the process table is read for the groups its descendants lead, each
 * with its members as they were seen; when the provider exits, each group still holding one of those members is ended,
 * SIGTERM then SIGKILL. A group whose noted members are all gone is left alone, so a pid used again by something else
 * is never signalled. Windows needs none of this: a provider's whole tree is in a job that ends with it
 * (`hostSpawnTree`).
 *
 * A host that dies (a SIGKILL, a crash) hears no exit, and its provider dies with its pipes: so what is noted is kept
 * in the host's data root as well (`CommandGroupLedger`), with what the provider holds in its own group, and the next
 * host ends each group whose provider is gone.
 *
 * A shell that ran `nohup x &` can be gone before any reading, and then no parent ties `x` to the provider. What does is
 * its environment: a provider starts with a mark of its own (`PROVIDER_MARK`), which what it starts inherits, so as it
 * exits what still carries it is found too (`carrying`).
 */
export class CommandGroups {
  /** Each noted group's members, as `pid:startedMs`. */
  private readonly groups: NotedGroups = new Map()
  /** What the provider's own group holds besides it: the runner ends those with it, and the next host if this one can't. */
  private own = new Set<string>()
  private leaderStarted: number | undefined
  /** No earlier than this did it start anything, for one that exited before the table was read. */
  private readonly since = Date.now() - START_READING_TOLERANCE_MS
  private kept: KeptGroups | undefined
  private ended = false

  private readonly leader: number
  private readonly options: CommandGroupsOptions

  constructor(leader: number, options: CommandGroupsOptions = {}) {
    this.leader = leader
    this.options = options
  }

  /** How many groups are noted now. */
  get size(): number {
    return this.groups.size
  }

  /** Reads the provider's descendants now, adding each group one of them leads apart from the provider's own. */
  async read(): Promise<void> {
    const rows = await this.table().catch(() => undefined)
    if (rows) this.observe(rows)
  }

  /** What one reading of the table says of the provider's groups. */
  observe(rows: readonly Row[], index = new TableIndex(rows, process.pid)): void {
    if (this.ended) return
    const leader = rows.find((row) => row.pid === this.leader)
    if (!leader) return
    if (this.leaderStarted === undefined) this.leaderStarted = leader.startedMs
    else if (leader.startedMs !== this.leaderStarted) return
    this.own = new Set()
    for (const row of index.members({ pid: this.leader, startedMs: this.leaderStarted })) {
      if (row.pgid === this.leader) {
        if (row.pid !== this.leader) this.own.add(identity(row))
      } else noteMember(this.groups, row)
    }
    // What left the provider's tree (its shell ended, so init holds it) is still the conversation's while it runs, and
    // so is what it started since.
    spread(this.groups, rows, index, this.leader)
    const running = new Set(rows.map((row) => `${row.pgid}/${identity(row)}`))
    for (const [group, ids] of this.groups) {
      for (const id of ids) if (!running.has(`${group}/${id}`)) ids.delete(id)
      if (!ids.size) this.groups.delete(group)
    }
    this.keep()
  }

  /** Writes what is noted where the next host reads it, or removes it once nothing is. */
  private keep(): void {
    const ledger = this.options.ledger
    if (!ledger || this.leaderStarted === undefined) return
    this.kept ??= ledger.keep({ pid: this.leader, startedMs: this.leaderStarted }, this.options.mark)
    this.kept.set(this.own.size ? new Map([...this.groups, [this.leader, this.own]]) : this.groups)
  }

  /**
   * The provider exited: ends every noted group that still holds one of its noted members, and those that what is left
   * of them has started since. Resolves once each is gone, or warns of those still there after SIGKILL.
   */
  async end(): Promise<number[]> {
    if (this.ended) return []
    this.ended = true
    const rows = await this.table().catch(() => undefined)
    if (rows) await addMarked(this.groups, rows, this.options.mark, this.leaderStarted ?? this.since, this.options.marked)
    const groups = this.groups.size ? await this.terminate((now) => {
      spread(this.groups, now, new TableIndex(now, process.pid), this.leader)
      return heldGroups(this.groups, now)
    }) : []
    // Ended, or still there past SIGKILL, which the next host would only signal again.
    await this.kept?.remove()
    return groups.map((group) => -group)
  }

  /**
   * Stop ended the provider's turn: ends what it ran in its own group and no longer holds, each process there that is
   * none of its descendants any more, and what that one started. agy kills a cancelled `run_workflow`'s script and
   * leaves the processes the script started running under init, in agy's group, until agy exits.
   */
  async endOrphans(): Promise<number[]> {
    if (this.ended || onWindows()) return []
    await delay(this.options.settleMs ?? SETTLE_MS)
    return this.terminate((rows) => {
      const leader = rows.find((row) => row.pid === this.leader)
      if (!leader || (this.leaderStarted !== undefined && leader.startedMs !== this.leaderStarted)) return []
      const children = new Map<number, Row[]>()
      for (const row of rows) children.set(row.ppid, [...children.get(row.ppid) ?? [], row])
      const under = (from: number) => {
        const found = new Set<number>()
        const queue = [from]
        for (let at = 0; at < queue.length; at += 1)
          for (const child of children.get(queue[at]!) ?? [])
            if (!found.has(child.pid) && child.startedMs >= leader.startedMs) {
              found.add(child.pid)
              queue.push(child.pid)
            }
        return found
      }
      const held = under(this.leader)
      const orphans = rows.filter((row) => row.pgid === this.leader && row.pid !== this.leader && !held.has(row.pid) && row.startedMs >= leader.startedMs)
      return [...new Set(orphans.flatMap((row) => [row.pid, ...under(row.pid)]))]
    })
  }

  /**
   * One of several conversations leaves a provider that runs on for the others (OpenCode's shared server). `leave` has
   * the provider let go of what it runs for it. Then this ends what that conversation's shells left running, by its part
   * of the mark (`<mark>.<part>`), and a while later what the servers `leave` ended had started and left: held by the
   * provider before, by init now, and carrying the mark with no other conversation's part.
   */
  async endPart(part: string, leave: () => Promise<void>): Promise<number[]> {
    const { mark, marked = carrying } = this.options
    const held = (rows: readonly Row[]) => {
      this.observe(rows)
      const leader = { pid: this.leader, startedMs: this.leaderStarted ?? this.since }
      return new TableIndex(rows, process.pid).members(leader).filter((row) => row.pgid !== this.leader)
    }
    const before = new Set(held(await this.table().catch(() => [])).map(identity))
    await leave()
    if (!mark) return []
    const end = async (find: (rows: readonly Row[]) => Promise<Row[]>) => {
      const groups: NotedGroups = new Map()
      for (const row of await find(await this.table().catch(() => []))) noteMember(groups, row)
      return groups.size ? this.terminate((now) => heldGroups(groups, now)) : []
    }
    const shells = await end((rows) => {
      const known = new Set(held(rows).map((row) => row.pid))
      return marked(rows.filter((row) => row.startedMs >= (this.leaderStarted ?? this.since) && row.pgid !== this.leader && (onLinux() || row.ppid === 1 || known.has(row.pid))), `${mark}.${part}`)
    })
    await delay(this.options.leftMs ?? LEFT_BY_SERVERS_MS)
    // The provider ended meanwhile, and everything it started with it.
    if (this.ended) return shells.map((group) => -group)
    const left = await end((rows) => {
      const known = new Set(held(rows).map((row) => row.pid))
      return marked(rows.filter((row) => before.has(identity(row)) && !known.has(row.pid)), mark)
    })
    return [...shells, ...left].map((group) => -group)
  }

  private terminate(targets: (rows: readonly Row[]) => number[]): Promise<number[]> {
    return terminate(() => this.table(), targets, this.options.kill ?? signal, this.options.graceMs ?? GRACE_MS)
  }

  private table(): Promise<Row[]> {
    return this.options.table?.() ?? readTable()
  }
}

/** Groups by their leader's pid, each with the members noted in it, as `pid:startedMs`. */
type NotedGroups = Map<number, Set<string>>

function noteMember(groups: NotedGroups, row: Row): boolean {
  if (row.pgid <= 1) return false
  const group = groups.get(row.pgid) ?? new Set<string>()
  if (group.has(identity(row))) return false
  groups.set(row.pgid, group.add(identity(row)))
  return true
}

/**
 * Notes what the noted members that still run have started since, in their group or another: a child of a process the
 * provider started is the provider's too. Never the group `leader` names, the provider's own.
 */
function spread(groups: NotedGroups, rows: readonly Row[], index: TableIndex, leader: number): void {
  for (const row of rows)
    if (groups.get(row.pgid)?.has(identity(row)))
      for (const child of index.descendants(row)) if (child.pgid !== leader) noteMember(groups, child)
}

/** Notes the group of each process that carries `mark`: one the provider started whose parents are gone. */
async function addMarked(groups: NotedGroups, rows: readonly Row[], mark: string | undefined, since: number, find = carrying): Promise<void> {
  if (!mark) return
  // On a Mac a process whose parent runs is known by it; Linux may have others than init take orphans in.
  const started = rows.filter((row) => row.startedMs >= since && (onLinux() || row.ppid === 1) && !groups.get(row.pgid)?.has(identity(row)))
  for (const row of await find(started, mark, true).catch(() => [])) noteMember(groups, row)
}

/**
 * Those of `rows` whose environment holds `mark`, exactly or, with `parts`, any part of it (`endPart`). An app opened
 * through macOS is left out though it carries the mark (an editor's command hands its whole environment to the window
 * it opens): it's the person's, and holds their work.
 */
async function carrying(rows: readonly Row[], mark: string, parts = false): Promise<Row[]> {
  if (!rows.length) return []
  const values = new Map((await markedProcesses(PROVIDER_MARK, AbortSignal.timeout(TABLE_MS), probe)).map(({ pid, value }) => [pid, value]))
  const found = rows.filter((row) => {
    const value = values.get(row.pid)
    return value === mark || (parts && value?.startsWith(`${mark}.`) === true)
  })
  const opened = found.filter((row) => row.ppid === 1 && row.pgid === row.pid)
  if (!opened.length || !onMac()) return found
  const { stdout } = await probe("ps", ["-o", "pid=,comm=", "-p", opened.map((row) => row.pid).join(",")])
  const apps = new Set(stdout.split("\n").filter((line) => /\.app\/Contents\/MacOS\//.test(line)).map((line) => Number.parseInt(line, 10)))
  return found.filter((row) => !apps.has(row.pid))
}

/** The groups this host and what started it are in, which nothing here signals whatever a record says. */
function ownGroups(rows: readonly Row[]): Set<number> {
  const byPid = new Map(rows.map((row) => [row.pid, row]))
  const own = new Set<number>()
  for (let at = byPid.get(process.pid); at && !own.has(at.pid); at = byPid.get(at.ppid)) own.add(at.pid).add(at.pgid)
  return own
}

/** The noted groups that still hold one of their noted members, each as its negative: what `process.kill` signals a group by. */
function heldGroups(groups: ReadonlyMap<number, ReadonlySet<string>>, rows: readonly Row[]): number[] {
  return [...groups].filter(([group, ids]) => rows.some((row) => row.pgid === group && ids.has(identity(row)))).map(([group]) => -group)
}

/**
 * SIGTERM to each target `targets` names (a pid, or a group as its negative), then SIGKILL to those still named a
 * grace later: each reading names only what is still the provider's, so a pid used again is never signalled.
 */
async function terminate(table: () => Promise<Row[]>, targets: (rows: readonly Row[]) => number[], send: (target: number, signal: NodeJS.Signals) => void, grace: number): Promise<number[]> {
  const named = async () => {
    const rows = await table().catch(() => undefined)
    if (!rows) return undefined
    const own = ownGroups(rows)
    return targets(rows).filter((target) => !own.has(Math.abs(target)))
  }
  let left = await named()
  if (!left?.length) return []
  const ended = [...left]
  for (const target of left) send(target, "SIGTERM")
  for (const next of ["SIGKILL", undefined] as const) {
    for (const deadline = Date.now() + grace; left?.length && Date.now() < deadline; ) {
      await delay(POLL_MS)
      left = await named()
    }
    if (!left?.length) return ended
    if (next) for (const target of left) send(target, next)
  }
  hostWarn("provider", "what a provider left running outlived SIGKILL", { targets: left.join(",") })
  return ended
}

/** What a test replaces of `ProviderGroups`: as `CommandGroupsOptions`, and the waits between readings. */
interface ProviderGroupsOptions extends CommandGroupsOptions {
  noteAfterMs?: number
  noteEveryMs?: number
}

/**
 * The groups of every provider a host runs (`CommandGroups`), noted from one reading of the process table for all of
 * them. It's read when there is something to see and never on a clock: a moment after a provider starts, and while
 * providers report anything (`note`), at most every few seconds, the last report always followed by one reading. A host
 * whose agents are idle reads nothing.
 */
export class ProviderGroups {
  private readonly running = new Map<number, CommandGroups>()
  private readonly endings = new Set<Promise<number[]>>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private readAt = Number.NEGATIVE_INFINITY
  /** The reading under way, and the one that starts after it for whoever asked meanwhile. */
  private reading: Promise<Row[]> | undefined
  private next: Promise<Row[]> | undefined
  private readonly options: ProviderGroupsOptions

  constructor(options: ProviderGroupsOptions = {}) {
    this.options = options
  }

  /** How many providers run now. */
  get size(): number {
    return this.running.size
  }

  /** Notes what the provider `pid`, just started with `mark` and leading its own group, starts from now on. */
  follow(pid: number, mark?: string): void {
    if (onWindows()) return
    this.running.set(pid, new CommandGroups(pid, { ...this.options, ...mark && { mark }, table: () => this.table() }))
    clearTimeout(this.timer)
    this.timer = undefined
    this.readAt = Number.NEGATIVE_INFINITY
    this.note()
  }

  /** The groups of a provider that runs now. */
  of(pid: number | undefined): CommandGroups | undefined {
    return pid === undefined ? undefined : this.running.get(pid)
  }

  /** A provider reported something, so it may have started something: the table is read shortly. */
  note(): void {
    if (this.timer || !this.running.size) return
    const due = this.readAt + (this.options.noteEveryMs ?? NOTE_EVERY_MS) - performance.now()
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.readAt = performance.now()
      void this.read()
    }, Math.max(this.options.noteAfterMs ?? NOTE_AFTER_MS, due))
    this.timer.unref()
  }

  /** Notes what every provider holds now: before one is asked to go, since what it leaves can't be traced to it after. */
  async read(): Promise<void> {
    if (!this.running.size) return
    const rows = await this.table().catch(() => undefined)
    if (!rows) return
    const index = new TableIndex(rows, process.pid)
    for (const groups of this.running.values()) groups.observe(rows, index)
  }

  /** `read`, for a close that waits on it: a machine too busy to answer in time doesn't hold the close. */
  async readBeforeEnd(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([this.read(), new Promise<void>((resolve) => { timer = setTimeout(resolve, READ_WAIT_MS) })])
    clearTimeout(timer)
  }

  /** The provider `pid` exited: ends what it left running, and says which groups that was. */
  end(pid: number): Promise<number[]> {
    const groups = this.running.get(pid)
    if (!groups) return Promise.resolve([])
    this.running.delete(pid)
    const ending = groups.end().finally(() => { this.endings.delete(ending) })
    this.endings.add(ending)
    return ending
  }

  /** Resolves once everything exited providers left has ended: a host that stops waits for it. */
  async settled(): Promise<void> {
    while (this.endings.size) await Promise.allSettled(this.endings)
  }

  /** One reading for all who ask at once, started after each of them asked. */
  private table(): Promise<Row[]> {
    if (this.reading) return this.next ??= this.reading.then(() => undefined, () => undefined).then(() => {
      this.next = undefined
      return this.table()
    })
    const reading = (this.options.table ?? readTable)().finally(() => { if (this.reading === reading) this.reading = undefined })
    this.reading = reading
    return reading
  }
}

const KeptRecord = z.lazy(() => z.object({
  /** The host that noted them, which never ends its own providers' groups from here. */
  host: z.number().int(),
  leader: z.object({ pid: z.number().int().positive(), startedMs: z.number() }),
  /** What everything the provider started carries (`PROVIDER_MARK`). */
  mark: z.string().optional(),
  groups: z.array(z.object({ pgid: z.number().int().positive(), members: z.array(z.string()) })),
}))
type KeptRecord = z.infer<typeof KeptRecord>

/** One provider's noted groups as the ledger keeps them: written as they change, removed once ended or gone. */
interface KeptGroups {
  set(groups: ReadonlyMap<number, ReadonlySet<string>>): void
  remove(): Promise<void>
}

/** What a test replaces of the ledger: the table, the signal, the grace, and which host it is. */
interface CommandGroupLedgerOptions {
  table?: () => Promise<Row[]>
  kill?: (target: number, signal: NodeJS.Signals) => void
  marked?: typeof carrying
  graceMs?: number
  host?: number
}

/**
 * The groups each provider's commands lead, kept in the host's data root (`runtime/command-groups/`, a file per
 * provider process named by its pid and start), so a host killed before it heard its provider exit leaves them to the
 * next. That host ends, once at its start, every group a kept provider noted whose provider is gone, and only while
 * a member it noted (its pid and its start) is still in the group, so a pid used again is never signalled. A provider
 * still running is left to its host; the next look takes it once it's gone (`sweep`'s `left`).
 */
export class CommandGroupLedger {
  readonly folder: string
  private readonly options: CommandGroupLedgerOptions
  /** What was there when this host first looked: the earlier hosts' records, never this one's. */
  private earlier: Promise<string[]> | undefined

  constructor(dataRoot: string, options: CommandGroupLedgerOptions = {}) {
    this.folder = join(dataRoot, "runtime", "command-groups")
    this.options = options
  }

  /** A provider's record, written each time its groups change, in order, and removed once it ended them. */
  keep(leader: RunLeader, mark?: string): KeptGroups {
    const path = join(this.folder, `${leader.pid}-${leader.startedMs}.json`)
    const host = this.options.host ?? process.pid
    let last = ""
    let removed = false
    let writing: Promise<void> = Promise.resolve()
    const queue = (work: () => Promise<void>) => {
      writing = writing.then(work).catch((error) => hostWarn("provider", "couldn't keep a provider's command groups", { path, error: errorMessage({ error }) }))
      return writing
    }
    return {
      set: (groups) => {
        if (removed) return
        const record: KeptRecord = { host, leader, ...mark && { mark }, groups: [...groups].map(([pgid, members]) => ({ pgid, members: [...members].sort() })) }
        // Its mark alone says what to look for, once a host has died with it.
        const text = groups.size || mark ? JSON.stringify(record) : ""
        if (text === last) return
        last = text
        void queue(async () => {
          if (!text) return rm(path, { force: true })
          await mkdir(this.folder, { recursive: true })
          await writeFileAtomically(path, text)
        })
      },
      remove: () => {
        removed = true
        if (!last) return writing
        last = ""
        return queue(() => rm(path, { force: true }))
      },
    }
  }

  /**
   * Ends the groups kept by earlier hosts whose provider is gone, and forgets them. `left`: the records whose provider
   * still runs, or that couldn't be read against the table, which a later look takes.
   */
  async sweep(): Promise<{ ended: number[]; left: number }> {
    if (onWindows()) return { ended: [], left: 0 }
    const host = this.options.host ?? process.pid
    this.earlier ??= readdir(this.folder).then((names) => names.filter((name) => name.endsWith(".json")), () => [])
    const names = await this.earlier
    if (!names.length) return { ended: [], left: 0 }
    const table = this.options.table ?? readTable
    const rows = await table().catch(() => undefined)
    if (!rows) return { ended: [], left: names.length }
    const ended: number[] = []
    const left: string[] = []
    for (const name of names) {
      const path = join(this.folder, name)
      const text = await readFile(path, "utf8").catch(() => undefined)
      const record = text === undefined ? undefined : keptRecord(text)
      if (!record || record.host === host) {
        // Unreadable (a write cut short), gone already, or this host's own.
        if (record?.host !== host) await rm(path, { force: true })
        continue
      }
      if (rows.some((row) => row.pid === record.leader.pid && row.startedMs === record.leader.startedMs)) {
        left.push(name)
        continue
      }
      const groups = new Map(record.groups.map(({ pgid, members }) => [pgid, new Set(members)]))
      await addMarked(groups, rows, record.mark, record.leader.startedMs, this.options.marked)
      const groupsEnded = await terminate(table, (now) => {
        spread(groups, now, new TableIndex(now, process.pid), 0)
        return heldGroups(groups, now)
      }, this.options.kill ?? signal, this.options.graceMs ?? GRACE_MS)
      if (groupsEnded.length) hostLog("provider", "ended what an earlier host's provider left running", { provider: record.leader.pid, groups: groupsEnded.map((group) => -group).join(",") })
      ended.push(...groupsEnded.map((group) => -group))
      await rm(path, { force: true })
    }
    this.earlier = Promise.resolve(left)
    return { ended, left: left.length }
  }
}

/**
 * At a host's start, ends what earlier hosts' providers left (`CommandGroupLedger.sweep`). A provider an earlier host
 * left running is signalled by the reap just before (`ProviderChildren.reap`) and takes a moment to go, so its record
 * is looked at again every few seconds for a minute at most; one still running then waits for the next host.
 */
export function endLeftCommandGroups(ledger: CommandGroupLedger, jobs: Pick<HostJobs, "every">): void {
  let looks = 0
  const cancel = jobs.every("end the commands earlier hosts' agents left", LEFT_LOOK_MS, async () => {
    looks += 1
    const { left } = await ledger.sweep()
    if (!left || looks >= LEFT_LOOKS) cancel()
  }, { firstAfterMs: 0 })
}

function keptRecord(text: string): KeptRecord | undefined {
  try {
    return KeptRecord.safeParse(JSON.parse(text)).data
  } catch {
    return undefined
  }
}

/** The table without command lines, which nothing here reads and which take most of a reading's time. */
async function readTable(): Promise<Row[]> {
  const { stdout } = await probe("ps", [...PS_GROUP_ARGS], { env: { ...process.env, LC_ALL: "C" }, maxBuffer: 32 * 1024 * 1024, timeout: TABLE_MS })
  const rows = parseTable(stdout)
  // An empty reading is one that failed, never a machine with no processes.
  if (!rows.length) throw new Error("The process table could not be read")
  return rows
}

/** `hostProbe`, for what is asked as the host stops too: its probes have ended then, and it starts no others. */
const probe: typeof hostProbe = (file, args, options) =>
  hostStopping()?.signal.aborted ? readAsStopping(file, args, options) : hostProbe(file, args, options)

/** A cleanup's reading can't join the scope it cleans up for (`HostStopping`); its timeout bounds it. */
function readAsStopping(file: string, args: readonly string[], options: ProbeOptions = {}): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: TABLE_MS, ...options, encoding: "utf8" }, (error, stdout, stderr) => error ? reject(error) : resolve({ stdout, stderr }))
  })
}

const TABLE_MS = 5_000
const PS_GROUP_ARGS = ["-A", "-o", "pid=,ppid=,pgid=,rss=,lstart="] as const

function signal(target: number, name: NodeJS.Signals): void {
  try {
    process.kill(target, name)
  } catch {
    // Gone between the reading and the signal.
  }
}

const identity = (row: Row) => `${row.pid}:${row.startedMs}`

/** How soon after a provider's report the table is read: a command's process starts as its call is reported. */
const NOTE_AFTER_MS = 500
/** How often at most while providers go on reporting. A reading takes about 30 ms of a processor. */
const NOTE_EVERY_MS = 5_000
/** How long a close waits for the reading before it. */
const READ_WAIT_MS = 1_000
const GRACE_MS = 2_000
const SETTLE_MS = 300
/** An MCP client gives its server about 4 s: its input closed, then SIGTERM, then SIGKILL. */
const LEFT_BY_SERVERS_MS = 6_000
const POLL_MS = 100
/** How often, and how many times, a host looks at a kept provider that still runs. */
const LEFT_LOOK_MS = 5_000
const LEFT_LOOKS = 12
