import { setTimeout as delay } from "node:timers/promises"
import { hostProbe } from "./host-command.js"
import { hostWarn } from "./host-log.js"
import { onWindows } from "./platform.js"
import { parseTable, PS_ARGS, TableIndex, type Row } from "./process-table.js"

/** What a test replaces: the table, the signal, and the waits. */
export interface CommandGroupsOptions {
  table?: () => Promise<Row[]>
  /** `process.kill`: a pid, or a group as its negative. */
  kill?: (target: number, signal: NodeJS.Signals) => void
  noteAfterMs?: number
  /** How long Stop waits for the provider to end what it ends itself before it looks for what it left. */
  settleMs?: number
  graceMs?: number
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
 */
export class CommandGroups {
  /** Each noted group's members, as `pid:startedMs`. */
  private readonly groups = new Map<number, Set<string>>()
  private leaderStarted: number | undefined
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
    if (!this.groups.size) return []
    const groups = await this.terminate((rows) =>
      [...this.groups].filter(([group, ids]) => rows.some((row) => row.pgid === group && ids.has(identity(row)))).map(([group]) => -group))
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
   * SIGTERM to each target `targets` names (a pid, or a group as its negative), then SIGKILL to those still named a
   * grace later: each reading names only what is still the provider's, so a pid used again is never signalled.
   */
  private async terminate(targets: (rows: readonly Row[]) => number[]): Promise<number[]> {
    const named = async () => {
      const rows = await this.table().catch(() => undefined)
      return rows && targets(rows)
    }
    const send = this.options.kill ?? signal
    let left = await named()
    if (!left?.length) return []
    const ended = [...left]
    for (const target of left) send(target, "SIGTERM")
    const grace = this.options.graceMs ?? GRACE_MS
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

  private table(): Promise<Row[]> {
    return this.options.table?.() ?? readTable()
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
