import { readFile } from "node:fs/promises"
import { z } from "zod"
import { hostLog, hostWarn } from "../base/host-log.js"
import { publishFile } from "../base/published-files.js"
import { errorMessage } from "../base/error-message.js"
import type { AutomationDefinition, AutomationRun } from "../contracts/automations.js"
import { boardKey } from "../contracts/project-pulls.js"
import { pullOutcome, type PullReading } from "../contracts/pull-waits.js"
import type { WorktreeBranchPull } from "../contracts/thread-worktrees.js"
import { fixChecksMessage } from "./automation-defaults.js"

/*
 * Fix failing checks (`FIX_CHECKS`): this device's watch of the pull requests its Threads opened. A pull request is a
 * Thread's when its head branch is that Thread's worktree branch, so this reads what the worktree summaries already
 * hold of GitHub (`ThreadWorktreeService.pullsHeld`) and asks GitHub nothing for a head they say passed or is still
 * running. Only a head they say failed is read once more with the pull request watch's own reader (`readPull`, through
 * the login's shared, cached reads), to know its checks settled, which failed, and that a required one didn't just
 * never start. That head, once settled, is handled and never read again.
 *
 * A failure goes to the Thread that opened the pull request, as one message, when it isn't working; a Thread at work
 * is asked again on a later tick. A Thread that's gone gets a run of the automation instead, in the pull request's
 * checkout. At most `ATTEMPTS_A_DAY` of either for a pull request in a day, and one per head.
 */

/** How often the watch looks at what the summaries hold: in memory, free. */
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
const DAY_MS = 24 * 60 * 60_000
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

/** What the watch did with a head: told its Thread, ran the automation, or nothing to do. */
type Handled = "sent" | "ran" | "passed" | "quiet" | "capped" | "refused"

export interface PullChecksDeps {
  /** The pull requests this device's Threads opened, as the summaries hold them now. */
  pulls(): readonly ThreadPull[]
  /** Asks the summaries for a pass, the one a window's open desk asks for every minute. */
  refresh(): void
  /** The pull request watch's reader (`readPull`), through the login's shared reads. */
  read(target: { key: string; repository?: string; number: number; cwd: string }): Promise<PullReading>
  /** The automation, when it's on and approved; undefined, and nothing hears a failure. */
  automation(): Promise<AutomationDefinition | undefined>
  thread(thread: string): ThreadNow
  /** Sends Mako's message into the Thread's conversation once, under `request`, wherever it runs. */
  tell(conversation: string, request: string, text: string): Promise<void>
  /** Starts the automation's run for a Thread that's gone. */
  run(definition: AutomationDefinition, failure: { pull: string; url: string; head: string; failed: readonly string[]; checkout: NonNullable<AutomationRun["checkout"]> }): Promise<AutomationRun>
  /** Whether a folder is still there: the gone Thread's worktree, worked in as it is. */
  exists(folder: string): Promise<boolean>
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
  heads: z.record(z.string(), z.object({ at: z.number(), did: z.enum(["sent", "ran", "passed", "quiet", "capped", "refused"]) })).default({}),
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

export class PullChecks {
  readonly #deps: PullChecksDeps
  #state: State | undefined
  #ticking: Promise<void> | undefined
  /** When each failed head is read next, and how long it waits after that. */
  readonly #due = new Map<string, { at: number; every: number }>()
  #refreshedAt = 0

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

  /** The pull requests a fix went out for in the last `FIXING_MS` whose head hasn't moved since, by `boardKey`. */
  fixing(): Set<string> {
    const state = this.#state
    if (!state) return new Set()
    const now = this.#deps.now()
    const keys = new Set<string>()
    for (const { pull } of this.#deps.pulls()) {
      const repository = pullRepository(pull.url)
      if (!repository || (pull.state !== "open" && pull.state !== "draft")) continue
      const key = boardKey(repository, pull.number)
      const head = state.heads[`${key}@${pull.head}`]
      if (head && (head.did === "sent" || head.did === "ran") && now - head.at < FIXING_MS) keys.add(key)
    }
    return keys
  }

  tick(): Promise<void> {
    this.#ticking ??= this.#run().finally(() => {
      this.#ticking = undefined
    })
    return this.#ticking
  }

  async #run(): Promise<void> {
    const definition = await this.#deps.automation()
    // Off: nothing hears a failure, and nothing is read.
    if (!definition) return
    const state = await this.#load()
    const now = this.#deps.now()
    const before = JSON.stringify(state)
    const fixingBefore = [...this.fixing()].sort().join()
    const open = this.#deps.pulls().filter(({ pull }) => pull.state === "open" || pull.state === "draft")
    let waiting = false
    for (const each of open) {
      const repository = pullRepository(each.pull.url)
      if (!repository) continue
      const key = boardKey(repository, each.pull.number)
      const headKey = `${key}@${each.pull.head}`
      if (state.heads[headKey]) continue
      // Green is handled without a read; pending waits for the summaries to say how it ended.
      if (each.pull.checks === "passed") {
        state.heads[headKey] = { at: now, did: "passed" }
        continue
      }
      if (each.pull.checks !== "failed") {
        waiting = true
        continue
      }
      const due = this.#due.get(headKey)
      if (due && due.at > now) continue
      let reading: PullReading
      try {
        reading = await this.#deps.read({ key, repository, number: each.pull.number, cwd: each.worktree })
      } catch (error) {
        this.#later(headKey, now)
        hostWarn("automations", "a failed pull request's checks couldn't be read", { pull: key, error: errorMessage({ error }) })
        continue
      }
      // The head moved since the summaries read it: the next pass says how the new one stands.
      if (reading.head && reading.head !== each.pull.head) continue
      const failed = settledFailure(reading, now)
      if (!failed) {
        if (reading.state !== "open" || !reading.checks.some((check) => check.state === "running" || check.state === "unknown" || check.state === "failed")) state.heads[headKey] = { at: now, did: "quiet" }
        else this.#later(headKey, now)
        continue
      }
      const did = await this.#fix(definition, each, key, failed, state, now)
      if (did) {
        state.heads[headKey] = { at: now, did }
        this.#due.delete(headKey)
      } else this.#later(headKey, now)
    }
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
    if (JSON.stringify(state) !== before) await this.#save()
    if ([...this.fixing()].sort().join() !== fixingBefore) this.#deps.changed?.()
  }

  #later(headKey: string, now: number): void {
    const every = Math.min((this.#due.get(headKey)?.every ?? READ_FIRST_MS / 2) * 2, READ_MAX_MS)
    this.#due.set(headKey, { at: now + every, every })
  }

  /** One fix attempt for a settled failure: its Thread told, or a run when it's gone. Undefined: ask again later. */
  async #fix(definition: AutomationDefinition, each: ThreadPull, key: string, failed: string[], state: State, now: number): Promise<Handled | undefined> {
    const attempts = (state.attempts[key] ?? []).filter((at) => now - at < DAY_MS)
    if (attempts.length >= ATTEMPTS_A_DAY) {
      hostLog("automations", "a pull request's checks failed again past its attempts for the day", { pull: key, head: each.pull.head })
      return "capped"
    }
    const thread = this.#deps.thread(each.thread)
    if (thread.kind === "working") return undefined
    const headKey = `${key}@${each.pull.head}`
    if (thread.kind === "idle") {
      try {
        await this.#deps.tell(thread.conversation, this.#deps.requestId(headKey), fixChecksMessage(`#${each.pull.number}`, each.pull.head, failed))
      } catch (error) {
        hostWarn("automations", "a failed pull request's Thread couldn't be told", { pull: key, error: errorMessage({ error }) })
        return undefined
      }
      state.attempts[key] = [...attempts, now]
      hostLog("automations", "told a Thread its pull request's checks failed", { pull: key, head: each.pull.head, conversation: thread.conversation })
      return "sent"
    }
    // Gone: its worktree, worked in as it is while it's there, else a new one on its branch.
    const kept = await this.#deps.exists(each.worktree)
    const checkout = kept ? { folder: each.worktree, branch: each.pull.branch } : { folder: each.repoRoot, branch: each.pull.branch, worktree: true as const }
    const run = await this.#deps.run(definition, { pull: key, url: each.pull.url, head: each.pull.head, failed, checkout })
    if (run.status !== "fired" && run.status !== "queued" && run.status !== "completed") {
      hostLog("automations", "a failed pull request's run didn't start", { pull: key, status: run.status, why: run.why?.slice(0, 200) ?? "" })
      return "refused"
    }
    state.attempts[key] = [...attempts, now]
    return "ran"
  }
}
