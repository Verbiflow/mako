import { homedir } from "node:os"
import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { edgeStopped, pullKey, pullRef, type AgentRefused, type ChildState, type FinDeliver, type Report, type ThreadParent, type WaitingOn } from "../contracts/agents.js"
import type { PromptAttachment } from "../contracts/providers-acp.js"
import type { PullOutcome, PullReading, PullWaitUntil } from "../contracts/pull-waits.js"
import { ThreadIdSchema, type Actor } from "../contracts/thread-identity.js"
import { turnWaitItemKey, turnWaitMet, type TurnWait, type TurnWaitItem } from "../contracts/turn-waits.js"
import type { KeptPullWake, ThreadStore } from "../threads/index.js"
import { clipped } from "./agent-tool-compact.js"
import type { QueuedStart } from "./queued-starts.js"
import type { AgentsDeps, Delivered } from "./agent-deps.js"
import { namedUuid } from "./cloud-moves.js"
import type { MergeChecks } from "./fin-requirements.js"
import type { PullWait } from "./pull-watch.js"
import type { TurnWaits } from "./turn-waits.js"

/** Who a pull request's outcome reaches its Fin as: Mako, never the person. */
const PULL_WATCH_ACTOR: Actor = { kind: "service", name: "pull-watch" }

/** A pull request's key in PullWatch for a turn wait's item, so its outcome goes to the wait (`PullWaits.outcome`). */
const TURN_WAIT_PULL = "turn-wait:"

/** The client key of the wait Mako arms after a wait on checks fired on a failure mid-run (`armSettles`). */
const SETTLES_KEY = "mako settles"

/** What a wait's note adds when Mako waits on for the rest of the run: GitHub reruns a failed job only once it's over. */
const SETTLES_WORDS = "Mako wakes you again once they finish; a wait of your own replaces that."

/** The longest an item's words are kept (`TurnWaitSchema.met`). */
export const MET_WORDS_MAX = 400

/** Consecutive reports retaining the same dependency and condition share its first registration, in durable store order. */
export function pullWaitReports(reports: Report[], key: string): Report[] {
  const latest = reports.at(-1)
  const current = latest?.status !== "failed" && latest?.waitingOn?.flatMap((item) => waitedPull(item) ?? []).find((pull) => pull.key === key)
  if (!current) return []
  let first = reports.length - 1
  while (first >= 0) {
    const report = reports[first]
    const retained = report.status !== "failed" && report.waitingOn?.some((item) => {
      const pull = waitedPull(item)
      return pull?.key === key && pull.until === current.until
    })
    if (!retained) break
    first -= 1
  }
  return reports.slice(first + 1)
}

/** A pull request a report waits on, by repository and number; undefined for another kind or an invalid reference. */
export function waitedPull(item: WaitingOn): { key: string; repository?: string; number: number; until?: PullWaitUntil } | undefined {
  if (item.kind !== "pull-request") return undefined
  const ref = pullRef(item.ref)
  const repository = item.repository ?? ref?.repository
  const number = item.number ?? ref?.number
  if (number === undefined) return undefined
  return { key: pullKey({ number, ...(repository && { repository }) }), ...(repository && { repository }), number, ...(item.until && { until: item.until }) }
}

interface PullWaitsDeps {
  store: () => ThreadStore | undefined
  live: AgentsDeps["live"]
  now: () => number
  archived: AgentsDeps["archived"]
  readPull: AgentsDeps["readPull"]
  /** Starts queued behind a gate (`StartQueue.gatedStarts`): those behind a merge wait on its pull request. */
  gatedStarts: () => QueuedStart[]
  latestOf: (child: string) => Report | undefined
  /** Every Fin's latest report, read again as the store changes. */
  latest: () => ReadonlyMap<string, Report>
  merges: MergeChecks
  drain: () => Promise<void>
  sync: () => void
  stateOf: (edge: ThreadParent) => ChildState
  conversationOf: (thread: string) => string | undefined
  deliver: (edge: ThreadParent, request: string, text: string, attachments: PromptAttachment[], actor: Actor, want: FinDeliver, automatic: boolean) => Promise<Delivered | AgentRefused>
  turnWaits: () => TurnWaits
  /** Reads the pull requests again now (`PullWatch.refresh`). */
  refresh: () => void
}

/**
 * The pull requests Fins and turns wait on, as the pull request watch (`PullWatch`) reads them, and what each outcome
 * does: Mako's note into the Fin that waits, or the turn wait it meets.
 */
export class PullWaits {
  private readonly deps: PullWaitsDeps

  constructor(deps: PullWaitsDeps) {
    this.deps = deps
  }

  /**
   * What the pull request watch reads: each open Fin's retained dependencies (`waitingOn`). Equivalent narration
   * keeps their first registration; claims deduplicate head/check observations. Failed, stopped and archived Fins wait on nothing.
   */
  waits(): PullWait[] {
    const entries = this.deps.gatedStarts().flatMap(queued => {
      return (queued.after ?? []).flatMap(({ gate }) => {
        if (!gate || gate.need.kind !== "merge") return []
        const { url } = gate.need
        const latest = this.deps.latestOf(gate.child)
        if (latest?.status !== "done" || latest.implicit || !latest.artifacts?.some(item => item.kind === "pull-request" && item.ref === url)) return []
        const conversation = this.deps.conversationOf(gate.child)
        return [{ gate, latest, cwd: (conversation && this.deps.live.session(conversation)?.cwd) || homedir() }]
      })
    })
    return [...this.finPullWaits(), ...this.turnPullWaits(), ...this.deps.merges.waits(entries, () => void this.deps.drain())]
  }

  /**
   * The pull requests turns' armed waits name, keyed apart from Fins' (`TURN_WAIT_PULL`) so an outcome meets the wait,
   * never a Fin's report: read with the same cadence and the same outcomes (`outcome`). A bare `#412` is read in the
   * waiting conversation's folder.
   */
  private turnPullWaits(): PullWait[] {
    const store = this.deps.store()
    if (!store) return []
    return store.armedTurnWaits().flatMap((wait) => wait.items.flatMap((item): PullWait[] => {
      if (item.kind !== "pull" || wait.met[turnWaitItemKey(item)] !== undefined) return []
      const ref = pullRef(item.pull)
      if (!ref) return []
      const cwd = this.deps.live.session(wait.conversation)?.cwd || homedir()
      return [{
        key: `${TURN_WAIT_PULL}${wait.id}:${item.pull}:${item.until ?? ""}`,
        child: wait.thread,
        report: wait.id,
        pullKey: item.pull,
        since: item.since ?? wait.createdAt,
        pull: item.pull,
        target: { key: ref.repository ? item.pull : `${item.pull}@${cwd}`, ...(ref.repository && { repository: ref.repository }), number: ref.number, cwd },
        ...(item.until && { until: item.until }),
        ...(wait.failedOn !== undefined && { failedOn: wait.failedOn }),
      }]
    }))
  }

  private finPullWaits(): PullWait[] {
    const store = this.deps.store()
    if (!store) return []
    this.deps.sync()
    const edges = store.edges()
    const open = [...this.deps.latest().values()].flatMap((report) => {
      if (report.status === "failed" || !report.waitingOn?.some((item) => item.kind === "pull-request")) return []
      const edge = edges.of(report.child)
      if (!edge || edgeStopped(edge)) return []
      const conversation = this.deps.conversationOf(edge.child)
      if (conversation && this.deps.archived?.(conversation)) return []
      return [{ edge, report, conversation }]
    })
    return open.flatMap(({ edge, report, conversation }) => {
      const reports = store.reportsOf(edge.child)
      const claimed = store.pullWakesFor(edge.child)
      const stopped = new Set((conversation ? this.deps.live.held(conversation)?.requests ?? [] : []).filter((request) => request.pause === "stop").map((request) => request.id))
      return report.waitingOn!.flatMap((item): PullWait[] => {
        const pull = waitedPull(item)
        if (!pull) return []
        const retained = pullWaitReports(reports, pull.key)
        const anchor = retained[0]
        if (!anchor) return []
        // A direct Stop can hold a journal note without closing the delegation. Its latch also pauses this watch.
        if (claimed.some((wake) => stopped.has(wake.request) && wake.pull === pull.key && retained.some((entry) => entry.id === wake.report))) return []
        // Older builds kept no observation cursor. Preserve their still-live claim rather than replaying an unknown outcome.
        if (claimed.some((wake) => wake.obsolete === undefined && retained.some((entry) => wake.wait === `pull-wake:${edge.child}:${entry.id}:${pull.key}`))) return []
        const key = `pull-wake:${edge.child}:${anchor.id}:${pull.key}`
        const cwd = (conversation && this.deps.live.session(conversation)?.cwd) || homedir()
        return [{
          key,
          child: edge.child,
          report: anchor.id,
          pullKey: pull.key,
          since: anchor.at,
          pull: pull.repository ? `${pull.repository}#${pull.number}` : `#${pull.number}`,
          target: { key: pull.repository ? pull.key : `${pull.key}@${cwd}`, ...(pull.repository && { repository: pull.repository }), number: pull.number, cwd },
          ...(pull.until && { until: pull.until }),
        }]
      })
    })
  }

  /**
   * Whether a Fin still waits on a pull request as one report named it: its delegation open, its Thread not archived
   * nor stopped, and every report since the original still names the same pull request and condition. Read before a claim, before
   * it's handed to delivery, and at its handoff (`Agents.admits`), since a report or a stop can come between any two.
   */
  holds(child: string, report: string, pull: string): boolean {
    const store = this.deps.store()
    const edge = store?.edges().of(child)
    // A Fin closed as finished still waits on what it named: only a stop, an archive or its own later word ends a wait.
    if (!store || !edge || edgeStopped(edge)) return false
    const conversation = this.deps.conversationOf(child)
    if (conversation && this.deps.archived?.(conversation)) return false
    const state = this.deps.stateOf(edge)
    if (state.kind === "ended" && state.outcome === "stopped") return false
    return pullWaitReports(store.reportsOf(child), pull).some((entry) => entry.id === report)
  }

  /** A pull request's outcome: claimed once per retained dependency and observation, then sent as Mako's note. */
  async outcome(wait: PullWait, outcome: PullOutcome, note: string, head?: string): Promise<void> {
    if (wait.key.startsWith(TURN_WAIT_PULL)) return this.turnPullMet(wait, outcome, note, head)
    const store = this.deps.store()
    const edge = store?.edges().of(wait.child)
    if (!store || !edge || !this.holds(wait.child, wait.report, wait.pullKey)) return
    const key = wait.observation ? `${wait.key}:observation:${wait.observation}` : wait.key
    const { wake, claimed } = store.claimPullWake({
      wait: key,
      child: ThreadIdSchema.parse(wait.child),
      report: wait.report,
      pull: wait.pullKey,
      // Informational wakes keep the existing storage tag for older hosts; their notes and cursors say what happened. A
      // merge queue's removal, or its block, is kept as a failure: the land failed, and the note says why.
      outcome: outcome.kind === "no-checks" || outcome.kind === "incomplete" || outcome.kind === "unreadable" ? "settled" : outcome.kind === "dequeued" || outcome.kind === "blocked" ? "failed" : outcome.kind,
      request: namedUuid(`${key}:${outcome.kind}`),
      text: note,
      at: this.deps.now(),
    })
    if (claimed) {
      hostLog("agents", "pull request outcome", { wait: wait.key, child: wait.child, outcome: outcome.kind })
      await this.sendWake(edge, wake)
    }
  }

  /**
   * A turn wait's pull request had an outcome: its item is met with what happened. A wait on checks that a failure
   * fires while others still run says which, and Mako waits on for the rest of that run (`armSettles`).
   */
  private turnPullMet(wait: PullWait, outcome: PullOutcome, note: string, head: string | undefined): void {
    const armed = this.deps.store()?.turnWait(wait.report)
    const item = armed?.state === "armed" ? armed.items.find((each): each is Extract<TurnWaitItem, { kind: "pull" }> => each.kind === "pull" && each.pull === wait.pullKey && each.until === wait.until) : undefined
    if (!armed || !item) return
    // The note says "Mako: PR acme/app#371 checks settled: …"; the wait's line names the pull request already.
    const said = note.startsWith("Mako: PR ") ? note.slice("Mako: PR ".length) : note
    const words = said.startsWith(`${wait.pull} `) ? said.slice(wait.pull.length + 1) : said
    const next = outcome.kind === "unreadable" || outcome.kind === "no-checks"
      ? ` Verify the PR with pull_request_status and number ${wait.target.number}. This is not a pass.`
      : ""
    const key = turnWaitItemKey(item)
    const midRun = outcome.kind === "failed" && outcome.running > 0 && item.until === "checks"
    const settles = midRun && turnWaitMet({ ...armed, met: { ...armed.met, [key]: { at: this.deps.now(), words } } })
    this.deps.turnWaits().met(armed.id, item, clipped(settles ? `${words} ${SETTLES_WORDS}` : words + next, MET_WORDS_MAX))
    if (settles && this.deps.store()?.turnWait(armed.id)?.state === "fired") this.armSettles(armed, item, head)
  }

  /**
   * After a wait on a pull request's checks fired on a failure while others still ran, Mako waits on for the rest of
   * that run: GitHub reruns a failed job only once the whole run has finished, and agents woken mid-run armed a timer,
   * or the same wait, which the same failure woke at once (37 of 49 such wakes in one person's waits, 2026-12-10). On the head
   * that failed only every check finishing meets it (`failedOn`); a push starts over. The agent's own next wait
   * replaces it, as any wait does.
   */
  private armSettles(fired: TurnWait, item: Extract<TurnWaitItem, { kind: "pull" }>, head: string | undefined): void {
    const armed = this.deps.turnWaits().arm({
      conversation: fired.conversation,
      thread: fired.thread,
      clientKey: `${SETTLES_KEY}\0${fired.id}`,
      description: `Waiting for the rest of ${item.pull}'s checks`,
      items: [{ kind: "pull", pull: item.pull, until: "checks" }],
      failedOn: head ?? "",
    })
    if ("wait" in armed) hostLog("waits", "waiting on for the rest of a run", { wait: armed.wait.id, after: fired.id, pull: item.pull })
  }

  /**
   * Mako's note of a pull request's outcome into the Fin that waits on it, never its Apex: a finished Fin takes it as
   * its next turn, a working one after its turn. It never reopens, resumes or takes over a stopped Fin, and its handoff
   * reads the wait again (`Agents.admits`); one whose wait no longer holds is retired, never sent. One the Fin's
   * conversation couldn't take waits in the store for the next start (`undeliveredPullWakes`).
   */
  async sendWake(edge: ThreadParent, kept: KeptPullWake): Promise<void> {
    const store = this.deps.store()!
    if (!this.holds(kept.child, kept.report, kept.pull)) return this.retireWake(kept)
    let sent: Delivered | AgentRefused
    try {
      sent = await this.deps.deliver(edge, kept.request, kept.text, [], PULL_WATCH_ACTOR, "queue", true)
    } catch (error) {
      sent = { refused: "unavailable", why: errorMessage({ error }) }
    }
    if ("refused" in sent) {
      hostWarn("agents", "a pull request's outcome didn't reach its Fin; the next start sends it", { op: edge.op, wait: kept.wait, refused: sent.refused })
      return
    }
    store.markPullWakeDelivered(kept.wait, { at: this.deps.now(), delivery: sent.delivery })
    hostLog("agents", "pull request wake", { op: edge.op, wait: kept.wait, outcome: kept.outcome, delivery: sent.delivery, ...(sent.deduped && { deduped: true }) })
    this.deps.refresh()
  }

  retireWake(kept: KeptPullWake): void {
    this.deps.store()?.retirePullWake(kept.wait, this.deps.now())
    hostLog("agents", "pull request wake retired", { child: kept.child, wait: kept.wait, outcome: kept.outcome })
  }

  /** A pull request's state as a wait arms on it; a failed read can be retried only if this host has a reader. */
  async readOnce(item: Extract<TurnWaitItem, { kind: "pull" }>, conversation: string): Promise<PullReading | null | undefined | "unavailable"> {
    const read = this.deps.readPull
    const ref = pullRef(item.pull)
    if (!read || !ref) return "unavailable"
    const cwd = this.deps.live.session(conversation)?.cwd || homedir()
    try {
      return await read({ ...(ref.repository && { repository: ref.repository }), number: ref.number, cwd })
    } catch {
      return undefined
    }
  }
}
