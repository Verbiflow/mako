import { mkdir, readdir, readFile, rm } from "node:fs/promises"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { z } from "zod"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { hostProbe } from "./host-command.js"
import { errorMessage } from "./error-message.js"
import type { HostJobs } from "./host-jobs.js"
import { hostLog, hostWarn } from "./host-log.js"
import { onWindows } from "./platform.js"
import { parseTable, PS_ARGS, TableIndex, type Row, type RunLeader } from "./process-table.js"

/** What a test replaces: the table, the signal, and the waits. */
export interface CommandGroupsOptions {
  table?: () => Promise<Row[]>
  /** `process.kill`: a pid, or a group as its negative. */
  kill?: (target: number, signal: NodeJS.Signals) => void
  noteAfterMs?: number
  /** How long Stop waits for the provider to end what it ends itself before it looks for what it left. */
  settleMs?: number
  graceMs?: number
  /** Where the noted groups are kept, so the next host ends them when this one dies before the provider's exit is heard. */
  ledger?: CommandGroupLedger
}

/**
 * The process groups a provider's commands run in apart from its own, noted while they run so they end with it.
 *
 * A provider's process leads a group of its own, which ends with it (`processRunner`), but an agent that starts each
 * command in a group of its own (agy runs every `run_command` as its group's leader, under its per-session worker)
 * leaves that command running when it dies without closing its session: the command is reparented to init, in a
 * group nothing of Mako's names. So while the provider runs commands, its table is read for the groups its
 * descendants lead, each with its members as they were seen; when the provider exits, each group still holding one of
 * those members is ended, SIGTERM then SIGKILL. A group whose noted members are all gone is left alone, so a pid used
 * again by something else is never signalled. Windows needs none of this: a provider's whole tree is in a job that
 * ends with it (`hostSpawnTree`).
 *
 * A host that dies (a SIGKILL, a crash) hears no exit, and its provider dies with its pipes: so what is noted is kept
 * in the host's data root as well (`CommandGroupLedger`), and the next host ends each group whose provider is gone.
 */
export class CommandGroups {
  /** Each noted group's members, as `pid:startedMs`. */
  private readonly groups = new Map<number, Set<string>>()
  private leaderStarted: number | undefined
  private kept: KeptGroups | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private reading: Promise<void> | undefined
  private again = false
  private ended = false

  private readonly leader: number
  private readonly options: CommandGroupsOptions

  constructor(leader: number, options: CommandGroupsOptions = {}) {
    this.leader = leader
    this.options = options
  }

  /** The provider may have started a command, or one may still run: its groups are read again shortly. */
  note(): void {
    if (this.ended || onWindows() || this.timer) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.read()
    }, this.options.noteAfterMs ?? NOTE_AFTER_MS)
    this.timer.unref()
  }

  /** How many groups are noted now. */
  get size(): number {
    return this.groups.size
  }

  /** Reads the provider's descendants now, adding each group one of them leads apart from the provider's own. */
  async read(): Promise<void> {
    if (this.reading) {
      this.again = true
      return this.reading
    }
    this.reading = (async () => {
      do {
        this.again = false
        const rows = await this.table().catch(() => undefined)
        if (rows && !this.ended) this.observe(rows)
      } while (this.again && !this.ended)
    })().finally(() => { this.reading = undefined })
    return this.reading
  }

  /** What one reading of the table says of the provider's groups. */
  observe(rows: readonly Row[]): void {
    const leader = rows.find((row) => row.pid === this.leader)
    if (!leader) return
    if (this.leaderStarted === undefined) this.leaderStarted = leader.startedMs
    else if (leader.startedMs !== this.leaderStarted) return
    const members = new TableIndex(rows, process.pid).members({ pid: this.leader, startedMs: this.leaderStarted })
    const seen = new Set<number>()
    for (const row of members) {
      if (row.pgid === this.leader || row.pgid <= 1) continue
      seen.add(row.pgid)
      const group = this.groups.get(row.pgid) ?? new Set<string>()
      group.add(identity(row))
      this.groups.set(row.pgid, group)
    }
    // A group no longer under the provider ended, or left it; one that left it is still the conversation's while any
    // of its noted members runs, so only one with none left in the table is forgotten.
    for (const [group, ids] of this.groups) {
      if (seen.has(group)) continue
      if (!rows.some((row) => row.pgid === group && ids.has(identity(row)))) this.groups.delete(group)
    }
    this.keep()
  }

  /** Writes what is noted where the next host reads it, or removes it once nothing is. */
  private keep(): void {
    const ledger = this.options.ledger
    if (!ledger || this.leaderStarted === undefined) return
    this.kept ??= ledger.keep({ pid: this.leader, startedMs: this.leaderStarted })
    this.kept.set(this.groups)
  }

  /**
   * The provider exited: ends every noted group that still holds one of its noted members. Resolves once each is
   * gone, or warns of those still there after SIGKILL.
   */
  async end(): Promise<number[]> {
    if (this.ended) return []
    this.ended = true
    clearTimeout(this.timer)
    this.timer = undefined
    await this.reading
    if (!this.groups.size) {
      await this.kept?.remove()
      return []
    }
    const groups = await this.terminate((rows) => heldGroups(this.groups, rows))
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

  private terminate(targets: (rows: readonly Row[]) => number[]): Promise<number[]> {
    return terminate(() => this.table(), targets, this.options.kill ?? signal, this.options.graceMs ?? GRACE_MS)
  }

  private table(): Promise<Row[]> {
    return this.options.table?.() ?? readTable()
  }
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
    return rows && targets(rows)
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
  hostWarn("provider", "commands a provider left running outlived SIGKILL", { targets: left.join(",") })
  return ended
}

const KeptRecord = z.lazy(() => z.object({
  /** The host that noted them, which never ends its own providers' groups from here. */
  host: z.number().int(),
  leader: z.object({ pid: z.number().int().positive(), startedMs: z.number() }),
  groups: z.array(z.object({ pgid: z.number().int().positive(), members: z.array(z.string()) })),
}))
type KeptRecord = z.infer<typeof KeptRecord>

/** One provider's noted groups as the ledger keeps them: written as they change, removed once ended or gone. */
interface KeptGroups {
  set(groups: ReadonlyMap<number, ReadonlySet<string>>): void
  remove(): Promise<void>
}

/** What a test replaces of the ledger: the table, the signal, the grace, and which host it is. */
export interface CommandGroupLedgerOptions {
  table?: () => Promise<Row[]>
  kill?: (target: number, signal: NodeJS.Signals) => void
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
  keep(leader: RunLeader): KeptGroups {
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
        const record: KeptRecord = { host, leader, groups: [...groups].map(([pgid, members]) => ({ pgid, members: [...members].sort() })) }
        const text = groups.size ? JSON.stringify(record) : ""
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
      const groupsEnded = await terminate(table, (now) => heldGroups(groups, now), this.options.kill ?? signal, this.options.graceMs ?? GRACE_MS)
      if (groupsEnded.length) hostLog("provider", "ended the commands an earlier host's provider left running", { provider: record.leader.pid, groups: groupsEnded.map((group) => -group).join(",") })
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

async function readTable(): Promise<Row[]> {
  const { stdout } = await hostProbe("ps", [...PS_ARGS], { env: { ...process.env, LC_ALL: "C" }, maxBuffer: 32 * 1024 * 1024, timeout: 5_000 })
  return parseTable(stdout)
}

function signal(target: number, name: NodeJS.Signals): void {
  try {
    process.kill(target, name)
  } catch {
    // Gone between the reading and the signal.
  }
}

const identity = (row: Row) => `${row.pid}:${row.startedMs}`

/** How soon after a hint the table is read: a command's process starts as its call does. */
const NOTE_AFTER_MS = 1_000
const GRACE_MS = 2_000
const SETTLE_MS = 300
const POLL_MS = 100
/** How often, and how many times, a host looks at a kept provider that still runs. */
const LEFT_LOOK_MS = 5_000
const LEFT_LOOKS = 12
