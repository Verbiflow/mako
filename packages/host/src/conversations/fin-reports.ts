import { ReportActionTargetSchema, ReportDispositionSchema, type DeliveryRequest, type DeliveryOutcome } from "../contracts/report-actions.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import type { WaitSubscription, AgentsReportInput, AgentsSettleInput, AgentsSettleResult, AgentsReportResult } from "../contracts/agent-tools.js"
import { errorMessage } from "../base/error-message.js"
import { type AskAside, type AsideReason, reportAsk, decisionOn, pullRef, WAITING_ON_LIMIT, type WaitingOn, reportPhase, reportWord, reportRoute, FIN_WORD, type AgentCaller, type AgentRefused, quietProgress, awaitedAnew, type Report, type ThreadParent, closedFinished, edgeStopped } from "../contracts/agents.js"
import { finName } from "../contracts/children.js"
import { ASK_OPTIONS } from "../contracts/native-agents.js"
import type { LiveRequest } from "../contracts/live-conversations.js"
import { SessionIdSchema, ThreadIdSchema } from "../contracts/thread-identity.js"
import type { ThreadStore } from "../threads/index.js"
import type { AgentWakes, Notice, ResultNeed } from "./agent-wakes.js"
import type { ThreadViewers } from "./thread-viewers.js"
import { namedUuid } from "./cloud-moves.js"
import { landable, type PullLandings } from "./pull-landings.js"
import type { PullWatch } from "./pull-watch.js"
import { pullWaitReports, type PullWaits, waitedPull } from "./agent-pull-waits.js"
import type { QuietWatch } from "./fin-quiet.js"
import type { FinScopeDrift } from "./fin-scope-drift.js"
import { clipped } from "./agent-tool-compact.js"
import { turnWaitItemKey } from "../contracts/turn-waits.js"
import { type AgentPlaces, placeName } from "./agent-places.js"
import { notesOfReport } from "./lead-notes.js"
import { noteLine as sharedLine } from "../contracts/shared-notes.js"
import type { AgentsDeps } from "./agent-deps.js"
import { parseQueued } from "./queued-starts.js"
import { handedOver, sentAs } from "./fin-requests.js"
import { firstLine, unknownFin } from "./fin-words.js"
import type { FinIndex } from "./fin-index.js"
import type { FinStates } from "./fin-states.js"
import type { FinRows } from "./fin-rows.js"
import type { FinCallers } from "./fin-callers.js"
import type { StartQueue } from "./start-queue.js"
import type { FinStarts } from "./fin-starts.js"
import type { FinDeliveries } from "./fin-deliveries.js"

/**
 * A Fin's turn that ended on progress, with nothing it waits on that will wake it, in the words of its report
 * (`Report.unfinished`), which every surface heads "ended without a result": its last words lead, the whole reply follows.
 */
function holding(names: readonly string[]): { holds?: string[] } {
  return names.length ? { holds: [...names] } : {}
}

function reportDestination(edge: ThreadParent, report: Report) {
  return report.for === "person" ? (report.told ? "apex" : "person") : reportRoute(edge.asked, report.status, !quietProgress(report))
}

function waitingItem(item: WaitingOn): WaitingOn {
  if (item.kind === "other") return { kind: "other", text: item.text.slice(0, 200) }
  if (item.kind === "person") return { kind: "person", what: item.what.slice(0, 200) }
  const ref = item.ref.slice(0, 400)
  const pull = pullRef(ref)
  return { kind: "pull-request", ref, ...(pull?.repository && { repository: pull.repository }), ...(pull && { number: pull.number }), ...(item.until && { until: item.until }) }
}

/** What `FinReports` asks of the parts of the engine built on it. */
interface FinReportsEngine {
  decisionRoute(edge: ThreadParent): ThreadParent
  leadQuestions(edge: ThreadParent): readonly Report[]
  wakeWaiters(): void
  resultEndsWait(child: string, report: Report): string | undefined
  finMet(child: string, words: string): void
  watchFinished(): void
}

/** What `FinReports` is built on. */
interface FinReportsParts {
  deps: Pick<AgentsDeps, "archived" | "catalog" | "harnessLabel" | "landing" | "live" | "notes" | "readPull" | "startLive">
  store: () => ThreadStore | undefined
  now: () => number
  generation: number
  stopped: () => boolean
  wakes: AgentWakes
  viewers: ThreadViewers
  quiet: QuietWatch
  scopeDrift: FinScopeDrift
  pulls: PullWatch
  pullWaits: PullWaits
  landings: PullLandings
  places: AgentPlaces | undefined
  index: FinIndex
  states: FinStates
  rows: FinRows
  callers: FinCallers
  queue: StartQueue
  finStarts: FinStarts
  deliveries: FinDeliveries
  engine: FinReportsEngine
}

/** A Fin's reports: kept once, told to its Apex as a notice when it needs telling, and settled when a later one or a message passes them. */
export class FinReports {
  private readonly deps: FinReportsParts["deps"]
  private readonly store: () => ThreadStore | undefined
  private readonly now: () => number
  private readonly generation: number
  private readonly stopped: () => boolean
  private readonly wakes: AgentWakes
  private readonly viewers: ThreadViewers
  private readonly quiet: QuietWatch
  private readonly scopeDrift: FinScopeDrift
  private readonly pulls: PullWatch
  private readonly pullWaits: PullWaits
  private readonly landings: PullLandings
  private readonly places: AgentPlaces | undefined
  private readonly index: FinIndex
  private readonly states: FinStates
  private readonly rows: FinRows
  private readonly callers: FinCallers
  private readonly queue: StartQueue
  private readonly finStarts: FinStarts
  private readonly deliveries: FinDeliveries
  private readonly engine: FinReportsEngine
  /** Apexes whose turns a followed process ran, while their held reports start their next turn (`release`). */
  private readonly releasing = new Set<string>()

  constructor(parts: FinReportsParts) {
    this.deps = parts.deps
    this.store = parts.store
    this.now = parts.now
    this.generation = parts.generation
    this.stopped = parts.stopped
    this.wakes = parts.wakes
    this.viewers = parts.viewers
    this.quiet = parts.quiet
    this.scopeDrift = parts.scopeDrift
    this.pulls = parts.pulls
    this.pullWaits = parts.pullWaits
    this.landings = parts.landings
    this.places = parts.places
    this.index = parts.index
    this.states = parts.states
    this.rows = parts.rows
    this.callers = parts.callers
    this.queue = parts.queue
    this.finStarts = parts.finStarts
    this.deliveries = parts.deliveries
    this.engine = parts.engine
  }

  /**
   * Questions a Fin went past while a build that kept them open ran, set aside once as a host starts (`repaired`):
   * a stopped or archived Fin's; one its Apex sent it a message after hearing, or the person after it was asked, which
   * its harness took; one its own later turn reported past. Only a Fin with an open question is read, its
   * conversation from disk if it isn't in memory. Idempotent: what it sets aside is no longer open, and a question
   * nothing went past stays as it is.
   */
  repairAsides(): void {
    const store = this.store()
    if (!store?.writable) return
    for (const edge of store.edges().all) {
      if (edge.placed) continue
      const open = store.openReportAsks(edge.child)
      if (!open.length) continue
      const conversation = this.index.conversationOf(edge.child)
      if (edgeStopped(edge) || (conversation && this.deps.archived?.(conversation))) {
        this.setAside(edge, open, "repaired")
        continue
      }
      const requests = conversation ? this.deps.live.held(conversation)?.requests ?? this.deps.live.snapshot(conversation)?.requests : undefined
      if (!requests?.length) continue
      const answers = store.answerRequests(edge.child)
      const reports = store.reportsOf(edge.child)
      const passed = open.filter((ask) => {
        const heard = store.reportDeliveredAt(ask.id)
        const message = requests.find((request) => {
          if (request.dispatchedAt === undefined || request.dispatchedAt <= ask.at || !handedOver(request) || answers.has(request.id)) return false
          if (request.digest || request.continues || request.goal || request.preserveQuestions) return false
          const written = request.createdAt ?? request.dispatchedAt
          if (request.actor?.kind === "person") return written >= ask.at
          return request.actor?.kind === "agent" && store.sessionPlacement(request.actor.session)?.thread === edge.parent && heard !== undefined && written >= heard
        })
        if (message) return true
        return reports.some((later) => later.id !== ask.id && later.at > ask.at && later.status !== "progress" && !later.implicit && (this.turnBegan(edge.child, later.at, requests, answers) ?? 0) > ask.at)
      })
      if (passed.length) hostLog("agents", "repaired asks a Fin went past", { op: edge.op, child: edge.child, asks: passed.length })
      this.setAside(edge, passed, "repaired")
    }
  }

  async report(caller: AgentCaller, input: AgentsReportInput): Promise<AgentsReportResult> {
    const apex = this.callers.apexOf(caller)
    if ("refused" in apex) return apex
    const edge = this.store()!.edges().of(apex.thread)
    if (!edge) return { refused: "no-parent", why: `This Thread has no lead: agents_report is for a ${FIN_WORD}, a Thread another one started.` }
    if (input.followUp !== undefined && (!ReportActionTargetSchema.safeParse(input.followUp).success || !input.action?.trim() || input.question?.trim() || input.decides === "person" || (input.status !== "done" && input.status !== "failed"))) {
      // Which rule the report broke, with what to send instead: one sentence for all of them left callers guessing.
      const why = !ReportActionTargetSchema.safeParse(input.followUp).success ? "followUp is {ref, version}: the exact target, such as a PR, and its version, such as the head SHA"
        : input.status !== "done" && input.status !== "failed" ? `followUp goes on a done or failed result, and this report is ${input.status}: leave followUp out${input.status === "blocked" || input.status === "needs-input" ? " and say what you need in question" : ""}, or report done with action and followUp once the work is`
        : !input.action?.trim() ? "followUp needs action: the one next step your lead takes on that target"
        : "followUp is for an action your lead takes; a question, or a decision for the person, is asked with question and options instead: leave followUp out"
      return { refused: "conflict", why: `${why}.` }
    }
    if (input.followUp && (edge.placed || edge.remote))
      return { refused: "unsupported", why: "Action-only follow-up requires a local parent/Fin; remote ownership capability is not negotiated. For a decision, omit followUp and use agents_report with status, summary and question." }
    const session = SessionIdSchema.parse(apex.session)
    const owner = this.store()!.execution(session)
    const attempt = this.states.attemptOf(edge)
    const own = new Set(this.store()!.reportsOf(edge.child).filter((report) => report.question?.trim()).map((report) => report.id))
    if (input.supersedes && (input.supersedes.length > 8 || input.supersedes.some((id) => !own.has(id)) || (input.supersedes.length > 0 && !input.summary.trim()))) return { refused: "conflict", why: "supersedes needs a reason in summary and at most eight exact question report IDs owned by this Fin." }
    // A done Fin that named its touches: the files it edited outside them, as a line of its digest, never a refusal.
    let outsideTouches: string[] | undefined
    if (input.status === "done" && !edge.placed && edge.asked.touches?.length) {
      const outside = await this.scopeDrift.outsideTouches(edge)
      if (outside.length) outsideTouches = outside.slice(0, 64)
    }
    const id = `report:${edge.child}:${input.clientKey}`
    const store = this.stopped() ? undefined : this.store()
    const current = store?.edges().of(edge.child)
    const execution = store?.execution(session)
    if (!store?.hasReport(id) && (!current || edgeStopped(current) ||
      execution?.state !== "here" || execution.generation !== owner?.generation || this.states.attemptOf(current) !== attempt ||
      (apex.conversation && this.index.conversationOf(edge.child) !== apex.conversation)))
      return { refused: "stale-owner", why: `This Fin stopped or changed attempts while reporting. Check agents_list {"scope":"shiver"} for the current attempt. Do not resubmit this report.` }
    const report: Report = {
      id,
      child: ThreadIdSchema.parse(edge.child),
      status: input.status,
      summary: input.summary,
      ...(input.artifacts?.length && { artifacts: input.artifacts }),
      ...(input.question && { question: input.question }),
      ...(input.question?.trim() && (input.status === "done" || input.status === "blocked" || input.status === "needs-input") && { retainsQuestion: true as const }),
      ...(input.supersedes?.length && { supersedes: input.supersedes }),
      ...(input.answers?.length && { answers: input.answers.slice(0, 8).map((id) => id.slice(0, 200)) }),
      ...(input.options?.length && { options: input.options.slice(0, ASK_OPTIONS).map((option) => ({ label: option.label.slice(0, 200), ...(option.detail && { detail: option.detail.slice(0, 600) }) })) }),
      ...(input.recommended !== undefined && input.recommended < (input.options?.length ?? 0) && { recommended: input.recommended }),
      ...(input.action && { action: input.action.slice(0, 400) }),
      ...(input.note?.trim() && { note: sharedLine(input.note) }),
      ...(input.followUp && { followUp: input.followUp }),
      ...(input.status === "done" && input.question && input.decides && { decides: input.decides }),
      ...(input.status !== "failed" && input.waitingOn?.length && { waitingOn: input.waitingOn.slice(0, WAITING_ON_LIMIT).map(waitingItem) }),
      ...(outsideTouches?.length && { outsideTouches }),
      ownerGeneration: this.generation,
      at: this.now(),
    }
    // Progress that hands work to another Fin of its Apex, said so (`handoff`, or `fin:<name>`), is a handoff: the Apex
    // has to act on it, so it wakes. A Fin merely mentioned ("waiting on loop-holds' PR") is progress.
    const handedTo = input.handoff ? this.callers.siblingOf(edge, input.handoff.to) : undefined
    // Its siblings are on its lead's device, which alone knows them.
    if (input.handoff && !handedTo && edge.remote && input.status === "progress") report.handoff = { to: finName(input.handoff.to) }
    else if (input.handoff && !handedTo) return { refused: "unknown-child", why: `No other ${FIN_WORD} of your lead is ${input.handoff.to}: handoff names one by its name or Thread. agents_list with scope shiver lists them.` }
    const handed = handedTo ?? (input.status === "progress" ? this.callers.siblingNamed(edge, `${input.summary}\n${input.action ?? ""}`, input.waitingOn) : undefined)
    if (handed && input.status === "progress") report.handoff = { to: handed.name, child: ThreadIdSchema.parse(handed.child) }
    // Progress that first waits on a review or on the person waits on what its Apex arranges or passes on: it wakes
    // the Apex once. Every wait named since its last result or question counts as said, so narrating one again,
    // rewording it or flipping between two stays quiet.
    if (input.status === "progress" && !report.handoff) {
      const reports = this.store()!.reportsOf(edge.child)
      let from = reports.length
      while (from > 0 && reports[from - 1].status === "progress") from -= 1
      const said = reports.slice(from).flatMap((each) => each.waitingOn ?? [])
      if (awaitedAnew(said, report.waitingOn).length) report.awaits = true
    }
    const kept = this.keepReport(edge, report)
    if ("refused" in kept) return kept
    if (!kept.deduped && kept.report.status !== "progress") this.asideByReport(edge, kept.report)
    const waitEnded = kept.deduped ? undefined : this.engine.resultEndsWait(edge.child, kept.report)
    return { id: kept.report.id, ...(kept.report.retainsQuestion && { questionRef: namedUuid(kept.report.id) }), ...(waitEnded && { waitEnded }), ...(kept.report.followUp && { followUp: this.store()!.reportAction(kept.report.id) }), ...(kept.deduped && { deduped: true as const }), delivered: reportDestination(edge, kept.report) === "apex" ? "notice" : "none", ...(kept.report.waitingOn?.length && { subscriptions: this.waitSubscriptions(edge, kept.report) }), ...(kept.report.supersedes?.length && { superseded: kept.report.supersedes }), ...(kept.report.outsideTouches?.length && { outsideTouches: kept.report.outsideTouches }) }
  }

  /** Silent disposition of ordinary follow-through; native questions/approvals remain in answer(). */
  async settle(caller: AgentCaller, input: AgentsSettleInput): Promise<AgentsSettleResult> {
    const apex = this.callers.apexOf(caller)
    if ("refused" in apex) return apex
    const edge = this.callers.resolve(apex, input.to, false)
    if (!edge) return unknownFin(input.to)
    if (apex.away || edge.placed || edge.remote) return { refused: "unsupported", why: "Exact action disposition across devices needs negotiated ownership; resolve on its local owning host." }
    const target = ReportActionTargetSchema.safeParse(input.target)
    const parsed = ReportDispositionSchema.safeParse(input.disposition)
    if (!target.success || !parsed.success || !Number.isSafeInteger(input.version) || input.version < 1 || !input.clientKey?.trim() || input.clientKey.length > 200)
      return { refused: "conflict", why: `Use the report ID, positive action version and target from agents_read. For verified work use disposition {kind: "resolve", evidence: "<what shows it is done>"}.` }
    const store = this.store()!
    const op = `report-action:${apex.thread}:${input.clientKey}`
    let disposition = parsed.data
    const deliver = this.deps.landing?.deliver
    let delivery: DeliveryRequest | undefined
    if (disposition.kind === "deliver") {
      const conversation = this.index.conversationOf(edge.child)
      if (!conversation || !deliver || this.states.tierOf(apex) !== "full")
        return { refused: "access", why: "Explicit delivery requires the local source on full access with a reachable Fin checkout." }
      const head = target.data.version
      if (disposition.route === "direct-main") {
        const repository = /^([a-zA-Z0-9][a-zA-Z0-9-]*\/[a-zA-Z0-9_][a-zA-Z0-9_.-]*):main$/.exec(target.data.ref)?.[1]?.toLowerCase()
        if (!repository || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(head)) return { refused: "conflict", why: "Direct delivery requires owner/repo:main and the exact full commit." }
        delivery = { route: disposition.route, conversation, repository, head }
      } else {
        const pull = landable(target.data)
        if ("why" in pull || !this.deps.readPull) return { refused: "conflict", why: "Draft delivery requires a readable PR and its full commit." }
        delivery = { route: disposition.route, conversation, ...pull }
      }
    } else if (disposition.kind === "land") {
      const pull = landable(target.data)
      const why = "why" in pull ? pull.why
        : !this.deps.readPull || !this.deps.landing ? "this host can't merge on GitHub"
        : this.states.tierOf(apex) !== "full" ? "only full access lands without the person. Ask them, or wait for their merge"
        : undefined
      if (why) return { refused: "conflict", why: `Mako can't land it: ${why}. Nothing changed.` }
    } else if (!store.hasReportActionOperation(op) && this.landsExactly(edge, input)) {
      // Settling it any other way ends its landing first, out of the merge queue too, or says it's too late to.
      const ended = await this.landings.withdraw(input.report, "lead")
      if ("late" in ended) return { refused: "conflict", why: `${ended.late} Nothing changed.` }
    }
    if (disposition.kind === "dispatch" || disposition.kind === "handoff") {
      const next = this.callers.resolve(apex, disposition.to, false)
      const there = next && this.index.conversationOf(next.child)
      const requestId = disposition.request
      const request = there ? sentAs(this.deps.live.snapshot(there)?.requests ?? [], requestId) : undefined
      const sender = request && request.actor?.kind === "agent" ? store.sessionPlacement(request.actor.session) : undefined
      // Which of its conditions failed, said with what to send instead: one sentence for all left callers guessing.
      const unlinked = !next ? `${disposition.to} isn't a ${FIN_WORD} of this Thread: name one of yours by its name or Thread ID`
        : next.placed || next.remote ? `${next.name} runs on another device; dispatch only to a ${FIN_WORD} on this one, or resolve this action yourself`
        : store.hasReportActionOperation(op) ? undefined
        : edgeStopped(next) || (there && this.deps.archived?.(there)) ? `${next.name} is stopped or archived, so it can't take the work`
        : !request ? `request ${JSON.stringify(clipped(requestId, 80))} isn't a message ${next.name} holds: send it the work with agents_send first, and pass the ID that call returned as request`
        : sender?.thread !== apex.thread ? `that message to ${next.name} wasn't sent from this Thread`
        : request.status !== "queued" && request.status !== "dispatching" && request.status !== "completed" ? `that message to ${next.name} has queue status ${request.status}. Check its delivery receipt before taking further action. Do not resend`
        : undefined
      if (unlinked || !next) return { refused: "conflict", why: `Dispatch/handoff hands this action to a ${FIN_WORD} with a message you sent it: ${unlinked}.` }
      disposition = { ...disposition, to: next.child }
    }
    try {
      const resolved = store.resolveReportAction({ parent: apex.thread, child: edge.child, report: input.report, version: input.version,
        target: target.data, disposition, op, at: this.now() })
      if (delivery && deliver) {
        if (resolved.deduped) return { ...resolved, action: store.reportAction(input.report) ?? resolved.action }
        const expected = resolved.action
        const authorized = () => {
          const now = store.edges().of(edge.child)
          return !this.stopped() && now !== undefined && now.parent === apex.thread && !now.remote && !now.placed &&
            this.states.tierOf(apex) === "full" && this.index.conversationOf(edge.child) === delivery.conversation &&
            store.reportAction(input.report)?.version === expected.version
        }
        const outcome: DeliveryOutcome = await deliver(delivery, authorized).catch(() => ({
          state: "uncertain" as const, detail: "Verify the remote result. Never resubmit an uncertain delivery.",
        }))
        const action = store.finishDelivery(expected, outcome, this.now())
        if (action.landing) this.landings.begun(action)
        return { action }
      }
      // Custody handed to a Fin closed as finished is work it owns again: it's open while it holds any.
      const owner = disposition.kind === "dispatch" || disposition.kind === "handoff" ? store.edges().of(disposition.to) : undefined
      if (owner && closedFinished(owner)) this.deliveries.reopen(owner, "custody of an action")
      if (disposition.kind !== "land") return resolved
      if (!resolved.deduped) this.landings.begun(resolved.action)
      return { ...resolved, landing: `Mako merges ${target.data.ref} at ${target.data.version} once its checks pass, then resolves this without waking you. It takes the base in first where that's needed, and its Fin settles a conflict. You hear at once if it can't: a failed or missing check, a requested change, any other new commit, or the merge queue taking it out. Go on with other work; don't wait on it.` }
    } catch (error) {
      if (delivery && store.hasReportActionOperation(op)) return { refused: "conflict", why: "Read the current action and verify the remote outcome. Do not resend." }
      return { refused: "conflict", why: `Disposition changed nothing: ${errorMessage({ error })}` }
    }
  }

  /** Whether a settle names, exactly as it stands, an action Mako is landing: only then does it end the landing. */
  private landsExactly(edge: ThreadParent, { report, version, target }: AgentsSettleInput): boolean {
    const action = this.store()!.reportAction(report)
    return action?.landing !== undefined && action.child === edge.child && action.version === version && action.target.ref === target.ref && action.target.version === target.version
  }

  /** What was actually registered, from the kept report, its current owner, configured reader and durable claims. */
  private waitSubscriptions(edge: ThreadParent, report: Report): WaitSubscription[] {
    this.pulls.refresh()
    const claimed = this.store()!.pullWakesFor(edge.child).filter((wake) => wake.obsolete === undefined)
    return (report.waitingOn ?? []).map((wait): WaitSubscription => {
      if (wait.kind !== "pull-request") return { wait, state: "unsupported", why: "Recorded only: no automatic wake. Actions runs and main-commit checks are not supported watch targets. Arrange a verified external notification or keep an explicit owner to verify the outcome; a merged PR cannot stand in for main CI." }
      const pull = waitedPull(wait)
      if (!pull) return { wait, state: "unsupported", why: "No valid PR target; use its URL or owner/repo#number. No automatic wake was registered." }
      if (!this.deps.readPull) return { wait, state: "unavailable", why: "This host has no PR reader; no automatic wake was registered. Keep an explicit outcome owner or arrange a verified external notification." }
      if (!this.pullWaits.holds(edge.child, report.id, pull.key)) return { wait, state: "inactive", why: "This is no longer the Fin's current open wait; no new wake was registered." }
      const retained = pullWaitReports(this.store()!.reportsOf(edge.child), pull.key)
      const prefix = `pull-wake:${edge.child}:${retained[0].id}:${pull.key}:observation:`
      if (claimed.some(({ wait: key }) => key.startsWith(prefix) || retained.some((entry) => key === `pull-wake:${edge.child}:${entry.id}:${pull.key}`))) return { wait, state: "claimed", why: "An observed outcome has a durable delivery claim; this does not prove the Fin has heard it. Equivalent narration retains the dependency. New observations have separate claims; legacy claims without a cursor require withdrawing and re-registering the wait to re-arm it." }
      return { wait, state: "registered" }
    })
  }

  /** `heard`: its Apex knows already (a sibling's ask of the same cause told it), so it's kept delivered and wakes no one. */
  keepReport(reporting: ThreadParent, report: Report, heard: boolean | "passing" = false): { report: Report; deduped: boolean } | AgentRefused {
    // Its own report is the Fin at work; one Mako writes for it (a cut turn, a silent turn's end) isn't.
    if (!report.implicit) this.quiet.activity(reporting.child)
    const store = this.store()!
    // A new report of a Fin closed as finished is news of an open one: the edge opens first, so the report is kept and
    // heard as any, and its six hours start from this report. A repeat of one it kept opens nothing.
    const standing = store.edges().of(reporting.child)
    const edge = standing && closedFinished(standing) && !store.hasReport(report.id) ? this.deliveries.reopen(standing, "a report") : reporting
    let kept: ReturnType<ThreadStore["keepReport"]>
    try {
      kept = store.keepReport(report)
    } catch (error) {
      return { refused: "conflict", why: `That report's key was used for another report: ${errorMessage({ error })}` }
    }
    if ("stale" in kept) {
      hostLog("agents", "report refused", { op: edge.op, report: report.id, refused: "stale-owner" })
      return { refused: "stale-owner", why: `A newer owner of this Thread already reported. Check agents_list {"scope":"shiver"} before continuing.` }
    }
    if (kept.deduped) return kept
    hostLog("agents", "report", { op: edge.op, report: report.id, status: report.status, implicit: report.implicit ?? false })
    this.index.reportKept(kept.report)
    if (!edge.remote && !report.implicit) this.deps.notes?.add(edge.parent, notesOfReport(kept.report, `fin:${edge.name}`, edge.placed && placeName(edge.placed.target)))
    this.index.reportTaken(edge.child, kept.report)
    for (const helper of store.edges().children(edge.child)) {
      if (this.engine.leadQuestions(helper).length) this.rows.childMoved(helper, false)
    }
    if (report.status === "done" || report.status === "failed") this.engine.watchFinished()
    // Before the report's own wake, which says so.
    if (!report.implicit && report.status !== "progress") this.landings.superseded(edge.child)
    // One being passed to another Fin (`passPeerOn`) stays undelivered until it is, so a host that stops meanwhile tells the lead.
    if (heard === "passing") this.pulls.refresh()
    else if (heard || quietProgress(report)) store.markReportsDelivered([report.id], this.now())
    else this.noticeOf(edge, kept.report, undefined, "off-the-call")
    this.rows.childMoved(edge, false)
    this.engine.wakeWaiters()
    this.finStarts.checkHolds(edge.child)
    if (report.status !== "progress") this.engine.finMet(edge.child, `${reportWord(report)}: ${firstLine(report.summary)}`)
    this.pulls.refresh()
    this.queue.recheckEvidence(edge.child)
    return kept
  }

  /**
   * A Fin's own newer result or question, from a later turn than a question it asked before: it went on past that
   * one, which is set aside. Within one turn each stays open, so a burst of questions, or a question and an update
   * after it, asks all of them. Progress settles nothing.
   */
  private asideByReport(edge: ThreadParent, report: Report): void {
    const pending = this.store()!.openReportAsks(edge.child)
    if (!pending.length) return
    const began = this.turnBegan(edge.child, report.at)
    if (began === undefined) return
    const older = pending.filter((open) => open.id !== report.id && open.at < began)
    this.setAside(edge, older, "reported", { after: report.id })
  }

  /**
   * When a Fin's turn that ran at `at` began: the newest message its harness was sent by then. Undefined where its
   * conversation isn't in memory or sent none, so nothing is set aside on a guess.
   */
  private turnBegan(child: string, at: number, requests: readonly LiveRequest[] | undefined = this.requestsOf(child), answers: ReadonlySet<string> = this.store()!.answerRequests(child)): number | undefined {
    let latest: LiveRequest | undefined
    for (const request of requests ?? [])
      if (request.dispatchedAt !== undefined && request.dispatchedAt <= at && (latest?.dispatchedAt === undefined || request.dispatchedAt > latest.dispatchedAt)) latest = request
    // Reporting back on a note or an exact answer does not withdraw unrelated decisions.
    if (!latest || latest.preserveQuestions || answers.has(latest.id)) return undefined
    return latest.dispatchedAt
  }

  /** A Fin's messages as its conversation holds them in memory; never read in from disk for this. */
  private requestsOf(child: string): readonly LiveRequest[] | undefined {
    const conversation = this.index.conversationOf(child)
    return conversation ? this.deps.live.held(conversation)?.requests : undefined
  }

  /** `notice:{child}:{reportId}` to the Apex's owner: this host, which has the Apex's conversation; a report its spawn asked not to hear goes nowhere but its strip. */
  noticeOf(edge: ThreadParent, report: Report, wake?: string, read: "in-order" | "off-the-call" = "in-order"): void {
    // The report may have awaited file evidence across the transaction that moved its parent.
    edge = this.store()?.edges().of(edge.child) ?? edge
    const notice = this.noticeFor(edge, report, wake)
    if (!notice) return
    if (edge.remote?.source && this.store()?.execution(edge.parentSession)?.state !== "elsewhere") return
    // Its Apex is on another device: the report waits in the store, unheard, until that device's host takes it.
    if (edge.remote) {
      if (this.places) this.places.queued(edge.remote.device)
      else hostLog("agents", "notice waits", { notice: notice.id, device: edge.remote.device, why: "this device isn't signed in to Mako" })
      return
    }
    const route = report.retainsQuestion && this.askOn(edge, report) === "lead" ? this.engine.decisionRoute(edge) : edge
    const conversation = this.index.frontOf(route.parent, route.parentSession)
    if (conversation && (read === "in-order" || this.deps.live.held(conversation))) return this.wakes.notice(conversation, notice)
    // A report (`off-the-call`) whose Apex's conversation isn't in memory: it's read in off this call, on a reader, and
    // the notice follows. Read in here, a report read the Apex's whole journal on the loop. Kept unheard in the store
    // meanwhile, so a host that stops first sends it on its start. A starting host's notices (`resume`) go in order
    // with the rest of what it resumes: one that came after its Apex's wakes resumed was never heard.
    if (conversation) return this.wakes.noticeWhen(this.deps.live.readIn([conversation]), conversation, notice)
    // An Apex whose turns a process Mako didn't start runs: the report waits unheard in the store until that process ends.
    const apex = this.store()!.edges().of(edge.parent)
    if (!apex?.run) return
    if (apex.run.ended) return void this.release(apex)
    hostLog("agents", "message held", { notice: notice.id, until: "its process exits" })
  }

  /** What a report is to its Apex: a notice, or nothing, and heard, when its route sends it elsewhere. */
  noticeFor(edge: ThreadParent, report: Report, wake?: string): Notice | undefined {
    const store = this.store()!
    const route = reportDestination(edge, report)
    if (route !== "apex") {
      store.markReportsDelivered([report.id], this.now())
      hostLog("agents", "report kept", { op: edge.op, report: report.id, status: report.status, to: route, wake: edge.asked.wake ?? "decisions" })
      return undefined
    }
    return {
      id: `notice:${edge.child}:${report.id}`,
      report,
      label: `"${edge.name}" (${this.deps.harnessLabel(this.index.harnessOf(edge))})`,
      fin: { name: edge.name, harness: this.index.harnessOf(edge) },
      from: store.thread(edge.child)?.sessions[0] ?? edge.parentSession,
      ...(wake && { wake }),
      ...(edge.asked.mode === "wait" && (report.status === "done" || report.status === "failed") && { settledOnly: true as const }),
      ...(report.status === "done" && report.question && { decision: decisionOn(edge.asked, report) }),
      ...(report.unfinished && { ...holding(this.waitingAfter(edge)) }),
    }
  }

  /** The names of the starts queued to go after a Fin, oldest first. */
  private waitingAfter(edge: ThreadParent): string[] {
    return (this.store()?.queuedSpawns() ?? []).flatMap((spawn) => {
      const queued = parseQueued(spawn)
      const after = queued?.after?.some((ref) => (ref.gate?.child ?? ref.child) === edge.child || (ref.op !== undefined && ref.op === edge.op))
      return queued && after ? [(queued.input.name ?? queued.input.title ?? "queued").slice(0, 200)] : []
    }).slice(0, 32)
  }

  /** Whether a followed Apex's held reports are starting its next turn. */
  releases(thread: string): boolean {
    return this.releasing.has(thread)
  }

  /**
   * A Fin that is an Apex of its own ended its process: its conversation opens
   * on Mako's live driver, and the reports its Fins left unheard wake it there
   * as any Apex's do. They're read from the store, so a process that ended
   * while no host ran is heard from the next one.
   */
  async release(edge: ThreadParent): Promise<void> {
    const run = edge.run
    const store = this.store()
    if (!store || !run?.nativeId || this.releasing.has(edge.child)) return
    const edges = store.edges()
    const notices = store.undeliveredReports().flatMap(({ report, wake }) => {
      const child = edges.of(report.child)
      const notice = child?.parent === edge.child && !quietProgress(report) ? this.noticeFor(child, report, wake) : undefined
      return notice ? [notice] : []
    })
    if (!notices.length) return
    const path = this.deps.catalog.nativePath({ harness: run.harness, nativeId: run.nativeId })
    const ref = path ? this.deps.catalog.ref(path) : undefined
    if (!path || !ref?.cwd) {
      hostWarn("agents", "a held message has no session to resume; it waits unheard", { child: edge.child, notices: notices.length })
      return
    }
    const conversationId = namedUuid(`resume:${edge.child}:${run.nativeId}`)
    this.releasing.add(edge.child)
    try {
      await this.deps.startLive(run.harness, ref.cwd, { conversationId, resume: run.nativeId, threadPath: path })
      hostLog("agents", "held message released", { child: edge.child, notices: notices.length, conversation: conversationId })
      for (const notice of notices) this.wakes.notice(conversationId, notice)
    } catch (error) {
      hostWarn("agents", "a held message could not start its turn; it waits for the next start", { child: edge.child, error: errorMessage({ error }) })
    } finally {
      this.releasing.delete(edge.child)
    }
  }

  /**
   * Sets a Fin's open questions aside unanswered (`AskAside`): it went on past them, so they leave Needs you, the
   * counts, the Inbox and any escalation, and stay in its history, where an answer still reaches it as a message. One
   * answered or already set aside keeps what it has. Returns those it set aside now.
   */
  setAside(edge: ThreadParent, reports: readonly Report[], why: AsideReason, how: { by?: "lead" | "person"; after?: string } = {}): AskAside[] {
    const store = this.store()
    if (!store || !reports.length) return []
    const at = this.now()
    const set = store.setAsksAside(reports.map((report): AskAside => ({
      ask: report.id, child: ThreadIdSchema.parse(edge.child), why, ...(how.by && { by: how.by }), ...(how.after && { after: how.after.slice(0, 600) }),
      question: (report.question?.trim() || reportPhase(report) || "It asked for a decision.").slice(0, 4_000), asked: reportAsk(report),
      ...(this.askOn(edge, report) === "person" && { person: true as const }), at,
    })))
    if (!set.length) return set
    hostLog("agents", "asks set aside", { op: edge.op, child: edge.child, why, asks: set.map((aside) => aside.ask).join(" "), ...(how.after && { after: how.after }) })
    this.rows.childMoved(edge, false)
    this.queue.recheckEvidence(edge.child)
    return set
  }

  /** Whose a report's question is: the person's when it was in their Needs you, else its Apex's. */
  askOn(edge: ThreadParent, report: Report): "lead" | "person" {
    if (report.status === "done") return decisionOn(edge.asked, report)
    return report.for === "person" || reportRoute(edge.asked, report.status) !== "apex" ? "person" : "lead"
  }

  /**
   * Why the Apex `conversation` needs this result now (`ResultNeed`), so it isn't held for the rest of an all-wait:
   * a wait it armed ends with it, a start is queued until its Fin is done, or the person watches the Apex's Thread.
   * Each read from what Mako keeps (the wait, the spawns, a window's word), never from what a reply says.
   */
  resultNeed(conversation: string, notice: Notice): ResultNeed | undefined {
    if (this.waitEnds(conversation, notice.report)) return "its wait ends"
    const edge = this.store()?.edges().of(notice.report.child)
    if (edge && this.waitingAfter(edge).length) return "a start waits for it"
    if (this.viewers.watched(conversation)) return "the person is looking"
    return undefined
  }

  /**
   * Whether a turn wait of the Apex ends with this result: an armed one naming its Fin with nothing else it waits for
   * still to come (any, or all with the rest met), or one this very result met and fired. The second is the report
   * whose Apex's conversation had to be read in first, so its wait was met before its notice came (`noticeOf`), and the
   * wait's note is on its way or went already. A wait one of the Fin's earlier results met is neither.
   */
  private waitEnds(conversation: string, report: Report): boolean {
    const waits = this.store()?.turnWaitsOf(conversation) ?? []
    return waits.some((wait) => {
      const item = wait.items.find((each) => each.kind === "fin" && each.fin === report.child)
      if (!item) return false
      if (wait.state === "armed") return wait.returnWhen !== "all" || wait.items.every((each) => each === item || wait.met[turnWaitItemKey(each)] !== undefined)
      const met = wait.met[turnWaitItemKey(item)]
      return wait.state === "fired" && met !== undefined && met.at >= report.at
    })
  }

  /**
   * Whether the Apex waits for this result with others still to come: it armed a wait on all of them, so it goes on once
   * they are in and not at the first (`AgentWakes`' `together`). A wait this result ends isn't one (`waitEnds`).
   */
  waitsForMore(conversation: string, report: Report): boolean {
    return !this.waitEnds(conversation, report) && (this.store()?.turnWaitsOf(conversation) ?? []).some((wait) =>
      wait.state === "armed" && wait.returnWhen === "all" && wait.items.some((item) => item.kind === "fin" && item.fin === report.child))
  }
}
