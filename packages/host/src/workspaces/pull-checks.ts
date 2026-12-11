import { readFile } from "node:fs/promises"
import { z } from "zod"
import type { AccountPull, CloudRun, PullClaim, ReportedPull } from "@mako/protocol/automations-cloud"
import { hostLog, hostWarn } from "../base/host-log.js"
import { publishFile } from "../base/published-files.js"
import { errorMessage } from "../base/error-message.js"
import type { AutomationDefinition, AutomationRun } from "../contracts/automations.js"
import { boardKey } from "../contracts/project-pulls.js"
import { pullOutcome, type PullReading } from "../contracts/pull-waits.js"
import type { WorktreeBranchPull } from "../contracts/thread-worktrees.js"
import { fixChecksMessage } from "./automation-defaults.js"

/*
 * Fix failing checks (`FIX_CHECKS`): the watch of every pull request one of the person's Threads opened, wherever it
 * was opened.
 *
 * What it watches. This device's own Threads' pull requests, from what the worktree summaries already hold of GitHub
 * (`ThreadWorktreeService.pullsHeld`): a pull request is a Thread's when its head branch is that Thread's worktree
 * branch. Linked to the person's account (`PullAccount`), also every other pull request the person's Threads opened:
 * each Thread's host reports its pull requests to the account (this device its own, a cloud Thread's machine its own),
 * so the account's set names pull requests opened in the cloud, on another device, or by a Thread and worktree that are
 * gone. Nothing new lists GitHub: a head a host said passed or is still running is never read; one it said failed is read
 * once more with the pull request watch's reader (`readPull`, through the login's shared, cached reads) to know its
 * checks settled. A pull request no host has read lately is read at a modest cadence (`STALE_MS`, `SETTLED_STALE_MS`)
 * within `REMOTE_READS_AN_HOUR`, and what was read is reported as `seen`, so the account's other devices don't read it
 * again.
 *
 * Who handles a failure. Exactly one place, through the account's ledger: a settled failure's head is claimed
 * (`PullAccount.claim`, keyed by the repository, number and head) before anything is done. A claim held elsewhere does
 * nothing here. Not linked, this device handles its own Threads' pull requests alone, as before the account held them.
 *
 * What it does. A failure goes to the Thread that opened the pull request, as one message, when it isn't working,
 * wherever it runs; a Thread at work is asked again on a later tick. A Thread that's gone gets a run of the automation
 * instead: in its worktree as it is when that's still here, else in a new worktree on the pull request's head branch,
 * fetched (`AutomationRun.checkout`). At most `ATTEMPTS_A_DAY` of either for a pull request in a day, and one per head;
 * the account holds the same cap across places.
 */

/** How often the watch looks at what the summaries and the account hold: in memory and one account read, no GitHub. */
export const PULL_CHECKS_EVERY_MS = 2 * 60_000
/** How long a failed head that hasn't settled waits before it's read again, doubling up to `READ_MAX_MS`. */
const READ_FIRST_MS = 2 * 60_000
const READ_MAX_MS = 8 * 60_000
/** How often the watch asks the summaries for a pass of its own when a head waits on its checks and no window does. */
const REFRESH_MS = 5 * 60_000
/** Fix attempts (messages and runs together) a pull request gets in a day. */
export const ATTEMPTS_A_DAY = 2
/** How long a pull request reads as being fixed after a fix went out, while its head hasn't moved. */
export const FIXING_MS = 60 * 60_000
/** A pull request nobody read for this long, its checks still running or unknown, is read here. */
export const STALE_MS = 10 * 60_000
/** One whose checks passed, for this long: a push nobody reported would otherwise go unseen. */
export const SETTLED_STALE_MS = 60 * 60_000
/** Reads of pull requests this device doesn't hold, at most, in an hour. */
export const REMOTE_READS_AN_HOUR = 30
/** This device's own pull requests are reported again this often while nothing about them changes. */
export const REPORT_EVERY_MS = 15 * 60_000
const HOUR_MS = 60 * 60_000
const DAY_MS = 24 * HOUR_MS
/** Handled heads are kept this long, past any pull request's life worth watching. */
const KEPT_MS = 14 * DAY_MS

/** A pull request one of this device's Threads opened, as the worktree summaries last held it. */
export interface ThreadPull {
  /** The Thread whose worktree's branch is the pull request's head branch. */
  thread: string
  /** The worktree, and the repository it was made from. */
  worktree: string
  repoRoot: string
  pull: WorktreeBranchPull
}

/** Whether the Thread that opened a pull request can take a message now. */
export type ThreadNow =
  | { kind: "idle"; conversation: string }
  | { kind: "working" }
  | { kind: "gone" }

/** What this host knows of a Thread and its conversations, as `threadNow` weighs them. */
export interface ThreadPlaces {
  /** Whether this host holds the Thread's record. */
  known(thread: string): boolean
  /** The Thread's newest conversation this host holds. */
  held(thread: string): string | undefined
  /** Whether the person archived the conversation here. */
  archivedHere(conversation: string): boolean
  /** Whether the account lists the cloud Thread as archived. */
  archivedInCloud(thread: string): boolean
  /** A conversation another place runs, as the account's list says it; undefined for one that isn't. */
  elsewhere(conversation: string): "working" | "idle" | undefined
  /** A conversation this host runs; undefined when it has no live session here. */
  here(conversation: string): "working" | "idle" | undefined
}

/**
 * Whether the Thread that opened a pull request can take a message now. `reported`: its newest conversation as its own
 * host reported it, for a Thread this host doesn't hold. An archived cloud Thread is gone: every device still lists
 * its Sessions, at rest, but none takes a message, so its pull request gets a run of its own.
 */
export function threadNow(thread: string, reported: string | undefined, places: ThreadPlaces): ThreadNow {
  if (places.archivedInCloud(thread)) return { kind: "gone" }
  const known = places.known(thread)
  const listed = !known && reported ? places.elsewhere(reported) : undefined
  if (listed && reported) return listed === "working" ? { kind: "working" } : { kind: "idle", conversation: reported }
  const conversation = places.held(thread)
  if (!known || !conversation || places.archivedHere(conversation)) return { kind: "gone" }
  const now = places.elsewhere(conversation) ?? places.here(conversation)
  if (!now) return { kind: "gone" }
  return now === "working" ? { kind: "working" } : { kind: "idle", conversation }
}

/** What a claim of a failed head answered: this device's to handle, or another place's (`why` in the ledger's words). */
export type PullClaimAnswer = { claimed: true } | { held: string }

/** The account's half of the watch, through this device's sign-in. */
export interface PullAccount {
  /** Every pull request the person's Threads opened, as the account keeps them. */
  pulls(): Promise<AccountPull[]>
  /** This device's own pull requests, and what it read of others (`seen`). */
  report(pulls: ReportedPull[]): Promise<void>
  /** Claims a failed head: throws when the account can't be asked, and then nothing is done. */
  claim(claim: PullClaim): Promise<PullClaimAnswer>
}

/** What the watch did with a head: told its Thread, ran the automation, another place has it, or nothing to do. */
type Handled = "sent" | "ran" | "passed" | "quiet" | "capped" | "refused" | "held"

export interface PullChecksDeps {
  /** The pull requests this device's Threads opened, as the summaries hold them now. */
  pulls(): readonly ThreadPull[]
  /** Asks the summaries for a pass, the one a window's open desk asks for every minute. */
  refresh(): void
  /** The pull request watch's reader (`readPull`), through the login's shared reads. */
  read(target: { key: string; repository?: string; number: number; cwd: string }): Promise<PullReading>
  /** The automation, when it's on and approved; undefined, and nothing hears a failure. */
  automation(): Promise<AutomationDefinition | undefined>
  /** Whether a Thread can take a message now; `conversation` names its newest, as its host reported it, when this host doesn't hold it. */
  thread(thread: string, conversation?: string): ThreadNow
  /** A Thread's newest conversation on this host, as its pull request is reported with. */
  conversation?(thread: string): string | undefined
  /** Sends Mako's message into the Thread's conversation once, under `request`, wherever it runs. */
  tell(conversation: string, request: string, text: string): Promise<void>
  /** Starts the automation's run for a Thread that's gone. */
  run(definition: AutomationDefinition, failure: { pull: string; url: string; head: string; failed: readonly string[]; checkout: NonNullable<AutomationRun["checkout"]> }): Promise<AutomationRun>
  /** Whether a folder is still there: the gone Thread's worktree, worked in as it is. */
  exists(folder: string): Promise<boolean>
  /**
   * A checkout of `owner/name` on this device a new worktree can be made from: one a project or worktree here was made
   * from, else a clone made for it. Undefined when there's none and none can be made.
   */
  checkout?(repository: string): Promise<string | undefined>
  /** The account, while this device is linked to one holding Fix failing checks; undefined: this device's own only. */
  account?(): PullAccount | undefined
  /** Where `gh` reads a pull request this device has no checkout of (it names the repository). */
  readFolder?: string
  /** The request id a head's message goes under: the same each time, so a repeat is one message. */
  requestId(key: string): string
  /** `<dataRoot>/automations/pull-checks.json`. */
  path: string
  /** The pull requests being fixed changed: the Pull requests list says so. */
  changed?(): void
  now(): number
}

const StateSchema = z.lazy(() => z.object({
  version: z.literal(1),
  /** Each head handled, by `owner/name#12@<sha>`: when, and what was done. */
  heads: z.record(z.string(), z.object({ at: z.number(), did: z.enum(["sent", "ran", "passed", "quiet", "capped", "refused", "held"]) })).default({}),
  /** When each pull request's fix attempts went out, by `owner/name#12`. */
  attempts: z.record(z.string(), z.array(z.number()).max(50)).default({}),
}))
type State = z.infer<typeof StateSchema>

/** `owner/name` from a pull request's GitHub address. */
export function pullRepository(url: string): string | undefined {
  return /^https:\/\/[^/]+\/([\w.-]+\/[\w.-]+)\/pull\/\d+/.exec(url)?.[1]
}

/**
 * Which checks failed when a head's checks have settled with a failure: everything that ran finished, or everything
 * but a required check that never started. Cancelled and skipped ones aren't failures. Undefined while any still run,
 * or when none failed.
 */
export function settledFailure(reading: PullReading, now: number): string[] | undefined {
  if (reading.state !== "open") return undefined
  const outcome = pullOutcome(reading, "checks", 0, now, now)
  if (outcome?.kind === "settled" && outcome.failed.length) return outcome.failed
  // A failure with nothing left running, while a required check never started: that one may never come.
  if (outcome?.kind === "failed" && outcome.running === 0) return reading.checks.filter((check) => check.state === "failed").map((check) => check.name)
  return undefined
}

/** How a reading's checks stand, as a report says them. */
function checksOf(reading: PullReading): ReportedPull["checks"] {
  if (!reading.checks.length) return null
  if (reading.checks.some((check) => check.state === "running" || check.state === "unknown")) return "running"
  return reading.checks.some((check) => check.state === "failed") ? "failed" : "passed"
}

/**
 * One pull request the watch looks at: this device's own (`local`, from the summaries), or one the account holds that
 * this device doesn't (`remote`).
 */
type Watched =
  | { kind: "local"; key: string; repository: string; own: ThreadPull; pull: WorktreeBranchPull }
  | { kind: "remote"; key: string; repository: string; record: AccountPull; pull: WorktreeBranchPull }

export class PullChecks {
  readonly #deps: PullChecksDeps
  #state: State | undefined
  #ticking: Promise<void> | undefined
  /** When each failed head is read next, and how long it waits after that. */
  readonly #due = new Map<string, { at: number; every: number }>()
  #refreshedAt = 0
  /** The account's set as last read: what the Pull requests list and the next tick read of pull requests held elsewhere. */
  #remote: AccountPull[] = []
  /** When this device read each pull request it doesn't hold, by key, and its reads in the last hour. */
  readonly #remoteReadAt = new Map<string, number>()
  #remoteReads: number[] = []
  /** What this device last reported of its own, and when. */
  #reported = ""
  #reportedAt = Number.NEGATIVE_INFINITY
  /** Pull requests opened here since the last report, reported on the next tick whatever the summaries say yet. */
  readonly #opened = new Map<string, ReportedPull>()

  constructor(deps: PullChecksDeps) {
    this.#deps = deps
  }

  async #load(): Promise<State> {
    if (this.#state) return this.#state
    const text = await readFile(this.#deps.path, "utf8").catch(() => undefined)
    let parsed: State | undefined
    try {
      parsed = text === undefined ? undefined : StateSchema.parse(JSON.parse(text))
    } catch (error) {
      hostWarn("automations", "the pull requests' handled checks couldn't be read; they start afresh", { error: errorMessage({ error }) })
    }
    this.#state = parsed ?? { version: 1, heads: {}, attempts: {} }
    return this.#state
  }

  async #save(): Promise<void> {
    if (!this.#state) return
    await publishFile(this.#deps.path, `${JSON.stringify(this.#state)}\n`, { mode: 0o600, dirMode: 0o700 }).catch((error: Error) => {
      hostWarn("automations", "the pull requests' handled checks couldn't be written", { error: error.message })
    })
  }

  /** Every open pull request the watch knows: this device's own first, then the account's others. */
  #watched(): Watched[] {
    const seen = new Set<string>()
    const watched: Watched[] = []
    for (const own of this.#deps.pulls()) {
      const repository = pullRepository(own.pull.url)
      if (!repository) continue
      const key = boardKey(repository, own.pull.number)
      if (seen.has(key)) continue
      seen.add(key)
      watched.push({ kind: "local", key, repository, own, pull: own.pull })
    }
    for (const record of this.#remote) {
      const key = boardKey(record.repository, record.number)
      if (seen.has(key)) continue
      seen.add(key)
      watched.push({ kind: "remote", key, repository: record.repository, record, pull: { number: record.number, title: "", url: record.url, branch: record.branch, state: record.state, head: record.head, checks: record.checks } })
    }
    return watched
  }

  /**
   * The pull requests a fix went out for in the last `FIXING_MS` whose head hasn't moved since, by `boardKey`: by this
   * device, or by another place that holds its claim.
   */
  fixing(): Set<string> {
    const state = this.#state
    if (!state) return new Set()
    const now = this.#deps.now()
    const keys = new Set<string>()
    for (const { key, pull } of this.#watched()) {
      if (pull.state !== "open" && pull.state !== "draft") continue
      const head = state.heads[`${key}@${pull.head}`]
      if (head && (head.did === "sent" || head.did === "ran" || head.did === "held") && now - head.at < FIXING_MS) keys.add(key)
    }
    return keys
  }

  /** A pull request one of this host's Threads just opened or pushed to: reported on the next tick. */
  opened(pull: ReportedPull): void {
    this.#opened.set(boardKey(pull.repository, pull.number), pull)
  }

  tick(): Promise<void> {
    this.#ticking ??= this.#run().finally(() => {
      this.#ticking = undefined
    })
    return this.#ticking
  }

  /**
   * An occurrence the account offered this device (it waited while every device was away, and this one came back): its
   * head claimed and handled here, as one this device saw fail.
   */
  async offered(run: CloudRun): Promise<void> {
    const definition = await this.#deps.automation()
    const account = this.#deps.account?.()
    const event = OfferedSchema.safeParse(run.event)
    if (!definition || !account || !event.success) return
    const state = await this.#load()
    const now = this.#deps.now()
    const { repository, number, branch, head, failed } = event.data
    const key = boardKey(repository, number)
    const headKey = `${key}@${head}`
    if (state.heads[headKey]) return
    const record = this.#remote.find((each) => boardKey(each.repository, each.number) === key)
    const own = this.#deps.pulls().find((each) => pullRepository(each.pull.url)?.toLowerCase() === repository.toLowerCase() && each.pull.number === number)
    const url = run.cause.kind === "event" && run.cause.url ? run.cause.url : `https://github.com/${repository}/pull/${number}`
    const pull: WorktreeBranchPull = { number, title: "", url, branch, state: "open", head, checks: "failed" }
    const watched: Watched = own
      ? { kind: "local", key, repository, own, pull: { ...own.pull, head } }
      : { kind: "remote", key, repository, record: record ?? { repository, number, url, branch, head, state: "open", checks: "failed", place: "", at: now, readAt: now }, pull }
    const did = await this.#fix(definition, watched, failed, state, now, account)
    if (did) state.heads[headKey] = { at: now, did }
    await this.#save()
    this.#deps.changed?.()
  }

  async #run(): Promise<void> {
    const definition = await this.#deps.automation()
    // Off: nothing hears a failure, and nothing is read or reported.
    if (!definition) return
    const state = await this.#load()
    const now = this.#deps.now()
    const before = JSON.stringify(state)
    const account = this.#deps.account?.()
    if (account) await this.#sync(account, now)
    else this.#remote = []
    const fixingBefore = [...this.fixing()].sort().join()
    const seen: ReportedPull[] = []
    let waiting = false
    for (const each of this.#watched()) {
      if (each.pull.state !== "open" && each.pull.state !== "draft") continue
      const headKey = `${each.key}@${each.pull.head}`
      const handled = state.heads[headKey]
      if (each.kind === "local") {
        if (handled) continue
        // Green is handled without a read; pending waits for the summaries to say how it ended.
        if (each.pull.checks === "passed") {
          state.heads[headKey] = { at: now, did: "passed" }
          continue
        }
        if (each.pull.checks !== "failed") {
          waiting = true
          continue
        }
      } else if (each.pull.checks === "failed") {
        if (handled) continue
      } else if (!this.#stale(each.record, now) || !this.#spend(now)) {
        // Held elsewhere, and not said to have failed: read here only when nobody did lately, within the budget.
        continue
      }
      const due = this.#due.get(headKey)
      if (due && due.at > now) continue
      let reading: PullReading
      try {
        reading = await this.#deps.read({ key: each.key, repository: each.repository, number: each.pull.number, cwd: each.kind === "local" ? each.own.worktree : (this.#deps.readFolder ?? process.cwd()) })
      } catch (error) {
        this.#later(headKey, now)
        hostWarn("automations", "a failed pull request's checks couldn't be read", { pull: each.key, error: errorMessage({ error }) })
        continue
      }
      if (each.kind === "remote") {
        this.#remoteReadAt.set(each.key, now)
        if (reading.head) seen.push(this.#seen(each.record, reading))
      }
      // The head moved since it was last read: the next pass says how the new one stands.
      if (reading.head && reading.head !== each.pull.head) continue
      const failed = settledFailure(reading, now)
      if (!failed) {
        const settled = reading.state !== "open" || !reading.checks.some((check) => check.state === "running" || check.state === "unknown" || check.state === "failed")
        // One held elsewhere is read again only when it's stale, so nothing is kept of its head.
        if (each.kind === "remote" && each.pull.checks !== "failed") continue
        if (settled) state.heads[headKey] = { at: now, did: "quiet" }
        else this.#later(headKey, now)
        continue
      }
      if (handled) continue
      const did = await this.#fix(definition, each, failed, state, now, account)
      if (did) {
        state.heads[headKey] = { at: now, did }
        this.#due.delete(headKey)
      } else this.#later(headKey, now)
    }
    if (account && seen.length) await account.report(seen).catch((error: Error) => hostWarn("automations", "what this device read of pull requests couldn't be reported", { error: error.message }))
    // A head waiting on its checks with no window's pass reading them: the summaries are asked, now and then.
    if (waiting && now - this.#refreshedAt >= REFRESH_MS) {
      this.#refreshedAt = now
      this.#deps.refresh()
    }
    for (const [key, head] of Object.entries(state.heads)) if (now - head.at > KEPT_MS) delete state.heads[key]
    for (const [key, times] of Object.entries(state.attempts)) {
      const recent = times.filter((at) => now - at < DAY_MS)
      if (recent.length) state.attempts[key] = recent
      else delete state.attempts[key]
    }
    this.#remoteReads = this.#remoteReads.filter((at) => now - at < HOUR_MS)
    if (JSON.stringify(state) !== before) await this.#save()
    if ([...this.fixing()].sort().join() !== fixingBefore) this.#deps.changed?.()
  }

  /** This device's own pull requests reported when they changed (or every `REPORT_EVERY_MS`), then the account's set read. */
  async #sync(account: PullAccount, now: number): Promise<void> {
    const own = new Map<string, ReportedPull>()
    for (const each of this.#deps.pulls()) {
      const repository = pullRepository(each.pull.url)
      const report = repository && reportOf(repository, each.pull, each.thread, this.#deps.conversation?.(each.thread))
      if (report) own.set(boardKey(repository, each.pull.number), report)
    }
    for (const [key, opened] of this.#opened) if (!own.has(key)) own.set(key, opened)
    const reports = [...own.values()].sort((a, b) => boardKey(a.repository, a.number).localeCompare(boardKey(b.repository, b.number)))
    const said = JSON.stringify(reports)
    if (reports.length && (said !== this.#reported || now - this.#reportedAt >= REPORT_EVERY_MS)) {
      try {
        for (let start = 0; start < reports.length; start += 100) await account.report(reports.slice(start, start + 100))
        this.#reported = said
        this.#reportedAt = now
        this.#opened.clear()
      } catch (error) {
        hostWarn("automations", "this device's pull requests couldn't be reported to the account", { error: errorMessage({ error }) })
      }
    }
    try {
      this.#remote = await account.pulls()
    } catch (error) {
      // The set as last read stands: a pull request held elsewhere is still claimed before anything is done.
      hostWarn("automations", "the account's pull requests couldn't be read", { error: errorMessage({ error }) })
    }
  }

  /** Whether a pull request held elsewhere is due a read here: nobody read it lately, as the account and this device know. */
  #stale(record: AccountPull, now: number): boolean {
    const readAt = Math.max(record.readAt, this.#remoteReadAt.get(boardKey(record.repository, record.number)) ?? 0)
    return now - readAt >= (record.checks === "passed" ? SETTLED_STALE_MS : STALE_MS)
  }

  /** One read of a pull request held elsewhere, within `REMOTE_READS_AN_HOUR`. */
  #spend(now: number): boolean {
    this.#remoteReads = this.#remoteReads.filter((at) => now - at < HOUR_MS)
    if (this.#remoteReads.length >= REMOTE_READS_AN_HOUR) return false
    this.#remoteReads.push(now)
    return true
  }

  /** What this device read of a pull request held elsewhere, as it reports it: its head, state and checks only. */
  #seen(record: AccountPull, reading: PullReading): ReportedPull {
    const state = reading.state === "open" ? (record.state === "draft" ? "draft" : "open") : reading.state
    return { repository: record.repository, number: record.number, url: record.url, branch: record.branch, head: reading.head!, state, checks: checksOf(reading), seen: true }
  }

  #later(headKey: string, now: number): void {
    const every = Math.min((this.#due.get(headKey)?.every ?? READ_FIRST_MS / 2) * 2, READ_MAX_MS)
    this.#due.set(headKey, { at: now + every, every })
  }

  /**
   * One fix attempt for a settled failure: claimed in the account when it's linked, then its Thread told, or a run when
   * it's gone. Undefined: ask again later.
   */
  async #fix(definition: AutomationDefinition, each: Watched, failed: string[], state: State, now: number, account: PullAccount | undefined): Promise<Handled | undefined> {
    const { key, pull } = each
    const attempts = (state.attempts[key] ?? []).filter((at) => now - at < DAY_MS)
    if (attempts.length >= ATTEMPTS_A_DAY) {
      hostLog("automations", "a pull request's checks failed again past its attempts for the day", { pull: key, head: pull.head })
      return "capped"
    }
    const thread = each.kind === "local" ? this.#deps.thread(each.own.thread) : each.record.thread ? this.#deps.thread(each.record.thread, each.record.conversation) : { kind: "gone" as const }
    if (thread.kind === "working") return undefined
    if (account) {
      let answer: PullClaimAnswer
      try {
        answer = await account.claim({ repository: each.repository, number: pull.number, url: pull.url, branch: pull.branch, head: pull.head, failed })
      } catch (error) {
        // Never handled without the account's word while it's linked: two places must not both fix one head.
        hostWarn("automations", "a failed pull request's head couldn't be claimed; asked again later", { pull: key, error: errorMessage({ error }) })
        return undefined
      }
      if ("held" in answer) {
        hostLog("automations", "a failed pull request's head is handled by another place", { pull: key, head: pull.head, why: answer.held })
        return answer.held === "capped" ? "capped" : answer.held === "owner" ? undefined : "held"
      }
    }
    const headKey = `${key}@${pull.head}`
    if (thread.kind === "idle") {
      try {
        await this.#deps.tell(thread.conversation, this.#deps.requestId(headKey), fixChecksMessage(`#${pull.number}`, pull.head, failed))
      } catch (error) {
        hostWarn("automations", "a failed pull request's Thread couldn't be told", { pull: key, error: errorMessage({ error }) })
        return undefined
      }
      state.attempts[key] = [...attempts, now]
      hostLog("automations", "told a Thread its pull request's checks failed", { pull: key, head: pull.head, conversation: thread.conversation })
      return "sent"
    }
    // Gone: its worktree, worked in as it is while it's here, else a new worktree on the pull request's head branch.
    const checkout = await this.#checkout(each)
    if (!checkout) {
      hostLog("automations", "a failed pull request has no checkout here to fix it in", { pull: key })
      return "refused"
    }
    const run = await this.#deps.run(definition, { pull: key, url: pull.url, head: pull.head, failed, checkout })
    if (run.status !== "fired" && run.status !== "queued" && run.status !== "completed") {
      hostLog("automations", "a failed pull request's run didn't start", { pull: key, status: run.status, why: run.why?.slice(0, 200) ?? "" })
      return "refused"
    }
    state.attempts[key] = [...attempts, now]
    return "ran"
  }

  async #checkout(each: Watched): Promise<NonNullable<AutomationRun["checkout"]> | undefined> {
    const { pull } = each
    if (each.kind === "local") {
      if (await this.#deps.exists(each.own.worktree)) return { folder: each.own.worktree, branch: pull.branch }
      return { folder: each.own.repoRoot, branch: pull.branch, worktree: true, pull: pull.number }
    }
    const root = await this.#deps.checkout?.(each.repository).catch((error: Error) => {
      hostWarn("automations", "a checkout for a failed pull request couldn't be made", { pull: each.key, error: error.message })
      return undefined
    })
    return root ? { folder: root, branch: pull.branch, worktree: true, pull: pull.number } : undefined
  }
}

/** A pull request one of this host's Threads holds, as it reports it to the account. */
export function reportOf(repository: string, pull: WorktreeBranchPull, thread?: string, conversation?: string): ReportedPull | undefined {
  if (!/^[a-f0-9]{40,64}$/.test(pull.head) || !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(pull.url)) return undefined
  return {
    repository,
    number: pull.number,
    url: pull.url,
    branch: pull.branch.slice(0, 200),
    head: pull.head,
    state: pull.state,
    checks: pull.checks,
    ...(thread && { thread: thread.slice(0, 200) }),
    ...(conversation && { conversation: conversation.slice(0, 200) }),
  }
}

/** What an offered occurrence's event says of its head (`pullChecksEvent`'s payload). */
const OfferedSchema = z.lazy(() => z.object({
  repository: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  number: z.number().int().positive(),
  branch: z.string().min(1).max(200),
  head: z.string().regex(/^[a-f0-9]{40,64}$/),
  failed: z.array(z.string()).max(40),
}))
