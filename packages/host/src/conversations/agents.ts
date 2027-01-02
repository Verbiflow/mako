import type { PullReading } from "../contracts/pull-waits.js"
import { hostWarn } from "../base/host-log.js"
import { pendingReportAction, type ReportAction } from "../contracts/report-actions.js"
import type { ReminderCadence } from "./control-cadence.js"
import type { AgentToolRole, AgentOperations, AgentsLinkInput, AgentsLinkResult, AgentsListInput, AgentsListResult, AgentsStatusInput, AgentsStatusResult, AgentsReadCall, AgentsReadInput, AgentsReadResult, AgentsReportInput, AgentsSettleInput, AgentsSettleResult, AgentsReportResult, AgentsAnswerInput, AgentsAnswerResult, AgentsMoveInput, AgentsMoveResult, AgentsSendInput, AgentsSendResult, AgentsSent, AgentsStartInput, AgentsStartResult, AgentsStopInput, AgentsStopResult, ThreadSpend } from "../contracts/agent-tools.js"
import type { PriorityClass } from "../contracts/leases.js"
import { MergeChecks } from "./fin-requirements.js"
import type { MoveTree, TreePlace } from "@mako/protocol/moves"
import { childMode, quietProgress, type AgentsCancelInput, type AgentsCancelled, type AgentsCapabilities, type AgentsNoticed, type AgentsNoticeCall, type ApexMailAcked, type ApexMailCall, type AgentsPlaced, type AgentsPlaceInput, type ApexFinRelayed, type ApexCloudFinRelayed, type AgentCaller, type AgentRefused, type AgentsDiagnostics, type AgentsDirected, type AgentsDirectInput, type AgentsRedirected, type AgentsRedirectInput, type ApexSentBack, type AgentsRespondInput, type FinDelivery, type FinDeparture, type ThreadParent, closedFinished, edgeStopped } from "../contracts/agents.js"
import { KeyedAdmission } from "../base/keyed-admission.js"
import { FinRestarts } from "./fin-restarts.js"
import type { RoleRuleLines } from "../contracts/fin-tuning.js"
import type { FinAsk, NativeAgent } from "../contracts/native-agents.js"
import type { LiveRequest } from "../contracts/live-conversations.js"
import type { ThreadId } from "../contracts/thread-identity.js"
import type { ThreadStore } from "../threads/index.js"
import { AgentRuns } from "./agent-runs.js"
import { FinChanges } from "./fin-changes.js"
import { AgentWakes, DIGEST_WAITS, type Notice, type ResultNeed } from "./agent-wakes.js"
import { ThreadViewers } from "./thread-viewers.js"
import { namedUuid } from "./cloud-moves.js"
import { carriedDigest } from "../contracts/delivery-retry.js"
import { callThreadOf, type ConversationChildren } from "./live-runtime.js"
import { FinMoves } from "./fin-moves.js"
import { PullFacts } from "./pull-facts.js"
import { finPulls, readingFor } from "./fin-pulls.js"
import { observedPull } from "./fin-delivery.js"
import type { DeliveryPull } from "../contracts/fin-delivery.js"
import { PullLandings } from "./pull-landings.js"
import type { PullUpkeep } from "./pull-upkeep.js"
import { PULL_WATCH_EVERY_MS, PullWatch } from "./pull-watch.js"
import { PullWaits } from "./agent-pull-waits.js"
import { QuietWatch } from "./fin-quiet.js"
import { statedWrites, type ToolEffects } from "@mako/sessions/tool-effects"
import { FinCollisions } from "./fin-collisions.js"
import { FinScopeDrift } from "./fin-scope-drift.js"
import { LimitMoves } from "./limit-moves.js"
import { ApexMessages, REPLY_PREFIX } from "./apex-messages.js"
import { TurnWaits } from "./turn-waits.js"
import { WaitScripts } from "./wait-scripts.js"
import type { TurnWaitLine } from "../contracts/turn-waits.js"
import type { TurnWaitInput, TurnWaitResult } from "../contracts/thread-tools.js"
import { AgentPlaces } from "./agent-places.js"
import type { ApiRunBound } from "@mako/protocol/device-runs"
import type { Apexes } from "./apexes.js"
import type { ApexStandingLines, ApexStart } from "../contracts/apexes.js"
import type { AgentsDeps } from "./agent-deps.js"
import { parseQueued, type StartRecord } from "./queued-starts.js"
import type { SteerDelivered } from "./fin-requests.js"
import { refuse } from "./fin-words.js"
import { FinIndex } from "./fin-index.js"
import { FinStates } from "./fin-states.js"
import { FinRows } from "./fin-rows.js"
import { FinCallers } from "./fin-callers.js"
import { hearNews } from "./fin-news.js"
import { FinNotes } from "./fin-notes.js"
import { FinHandoffs } from "./fin-handoff.js"
import { ThreadReach } from "./thread-reach.js"
import { FinRoom } from "./fin-room.js"
import { HELD_PREFIX, StartQueue } from "./start-queue.js"
import { FinModels } from "./fin-models.js"
import { PlacedFins } from "./placed-fins.js"
import { AwayStarts } from "./away-starts.js"
import { AwayStops } from "./away-stops.js"
import { FinStarts } from "./fin-starts.js"
import { FinsHere } from "./fins-here.js"
import { TreeMoves } from "./tree-moves.js"
import { FinDeliveries } from "./fin-deliveries.js"
import { FinMessages } from "./fin-messages.js"
import { FinReports } from "./fin-reports.js"
import { FinQuestions } from "./fin-questions.js"
import { FinOwed } from "./fin-owed.js"
import { FinTurns } from "./fin-turns.js"
import { CutTurns } from "./cut-turns.js"
import { FinWaits } from "./fin-waits.js"
import { FinEnds } from "./fin-ends.js"
import { FinClosing } from "./fin-closing.js"
import { AgentMoves } from "./agent-moves.js"
import { COLLIDE_PREFIX, LeadNews, QUIET_PREFIX } from "./lead-news.js"
import { type FIN_ROUTING_LINE, FrontDoor } from "./front-door.js"
import { FinViews } from "./fin-views.js"

/**
 * How long a working Fin's progress alone (its text, a tool's output) waits before its entry is worked out again
 * (`progressOnly`): the pace the account's report already gives a Fin's step (`FINS_COALESCE_MS`).
 */
export const PROGRESS_MS = 250

const stored = (id: string) => !id.startsWith(HELD_PREFIX) && !id.startsWith(QUIET_PREFIX) && !id.startsWith(REPLY_PREFIX) && !id.startsWith(COLLIDE_PREFIX)

/**
 * The one engine every Fin goes through (`contracts/agents.ts`): a Thread
 * another Thread's agent started (`agents_start`), or a harness CLI run its
 * shell started (`discovered`) or it named (`agents_link`). It starts a
 * Fin through `mako:live-start`, so a Fin is a conversation like any
 * other with its edge written with its Session (`LiveStartOptions.parent`);
 * follows it through its live conversation, or through `AgentRuns` while a
 * process Mako didn't start runs it; writes each end once, with at most one
 * implicit report; and tells the parent through `AgentWakes`. A tree's
 * budgets are held here, by the top Apex's host. Nothing here is saved twice:
 * the edge and the reports are the store's, the state is computed.
 *
 * Each part of that is a class of its own, which holds the state it changes. This one builds them, takes in what
 * conversations do, picks up what the last host left, and is the front callers use (`docs/architecture.md`, "The Fins
 * engine").
 */
export class Agents implements AgentOperations, ConversationChildren {
  readonly runs: AgentRuns
  readonly wakes: AgentWakes
  /** Who watches which Thread now, on any client (`threadWatched`): an Apex watched hears its Fins' results at once. */
  private readonly viewers: ThreadViewers
  private readonly deps: AgentsDeps
  /** This host's generation as a writer of reports: a report from an older owner is refused (`keepReport`). */
  private readonly generation: number
  /** When each Fin last changed for its Apex (`FinChanges`): `agents_list`'s marks and the front door's read it. */
  private readonly changes = new FinChanges()
  /**
   * Each Fin's last move worked out in full (`moved`), with what its conversation held then: a batch that leaves all of
   * that as it was moved only its progress, and waits out `PROGRESS_MS` from then, once for every batch meanwhile.
   */
  private readonly progress = new Map<string, { at: number; held: readonly unknown[]; timer?: NodeJS.Timeout }>()
  /** What each `agents_send` key delivered, so a retry answers the same. */
  private readonly sent = new Map<string, AgentsSent>()
  /** Messages between the person's top-level Threads, here and through the account (`ApexMessages`). */
  private readonly messages: ApexMessages
  /**
   * Every start under way, one record per Apex and client key from the call's first synchronous step until it
   * settles: a call with the same key joins it. The record alone holds its name, its place while it launches and its
   * stop, and only its own settle gives them back (`StartRecord`).
   */
  private readonly starts = new KeyedAdmission<StartRecord>((record) => record.op)
  private readonly restarts = new FinRestarts()
  private stopped = false
  /** The pull requests Fins' latest reports say they wait on, read until each outcome wakes its Fin. */
  private readonly merges = new MergeChecks()
  /** The pull requests Fins and turns wait on, and what each outcome does (`PullWaits`). */
  private readonly pullWaits: PullWaits
  readonly pulls: PullWatch
  /** The pull requests Mako lands for leads (`PullLandings`). */
  readonly landings: PullLandings
  /** Fins' pull requests kept current with their bases, and what stops that. */
  private readonly finPulls: ReturnType<typeof finPulls>
  /** The pull requests waited on here, as last read, for the wakes that report them. */
  private readonly pullFacts = new PullFacts(() => this.now())
  private readonly stopPullWatch: () => void
  /** Fins that read as working and do nothing, each tree on one deadline (`QuietWatch`). */
  readonly quiet: QuietWatch
  /** Threads of one Shiver that changed the same file in one folder, from the writes their calls state (`FinCollisions`). */
  readonly collisions: FinCollisions
  /** Fins that write outside the touches they named (`FinScopeDrift`). */
  private readonly scopeDrift: FinScopeDrift
  /** Turns' waits (`wait`): armed in the store, met by Fins' results and ends and pull requests' outcomes, fired once. */
  readonly turnWaits: TurnWaits
  /** What those waits run and follow: commands, and scripts tried until they pass. */
  private readonly waitScripts: WaitScripts
  /** Fins and top-level Threads at their account's usage limit, the person's click elsewhere, and going back (`LimitMoves`). */
  readonly limitMoves: LimitMoves
  /** The person's other places, as far as the wire goes; absent on a host that reaches none (`AgentsDeps.away`). */
  private readonly places: AgentPlaces | undefined
  /** Deliberate Apexes (`Apexes`), set once both are built: their rules, plans and digests ride this engine's note. */
  apexes?: Pick<Apexes, "standing" | "turnLines" | "made" | "healthMoved" | "tell" | "finRulesOf">
  // The engine's parts, in the order they're built: each knows the ones above it, and asks those below through a few
  // named calls (its `engine`).
  private readonly index: FinIndex
  private readonly states: FinStates
  private readonly rows: FinRows
  private readonly callers: FinCallers
  private readonly notes: FinNotes
  private readonly handoffs: FinHandoffs
  private readonly reach: ThreadReach
  private readonly room: FinRoom
  private readonly queue: StartQueue
  private readonly models: FinModels
  private readonly placed: PlacedFins
  private readonly away: AwayStarts
  private readonly awayStops: AwayStops
  private readonly finStarts: FinStarts
  private readonly hosted: FinsHere
  private readonly trees: TreeMoves
  private readonly deliveries: FinDeliveries
  private readonly finMessages: FinMessages
  private readonly reports: FinReports
  private readonly questions: FinQuestions
  private readonly owed: FinOwed
  private readonly turns: FinTurns
  private readonly cuts: CutTurns
  private readonly finWaits: FinWaits
  private readonly ends: FinEnds
  private readonly closing: FinClosing
  private readonly moves: AgentMoves
  private readonly news: LeadNews
  private readonly door: FrontDoor
  private readonly views: FinViews

  private pullNext(action: ReportAction, to: string): string | undefined {
    const edge = this.store()?.edges().of(action.child)
    const lead = this.index.leadConversation(action.child, action.parent)
    if (!lead || edge?.placed || edge?.remote) return "Only the source Thread can settle a local follow-up on its owning host."
    const access = !this.deps.readPull || !this.deps.landing ? "unsupported" : this.states.tierOfConversation(lead) === "full" ? "full" : "ask"
    return this.pullFacts.next(action, to, access)
  }

  constructor(deps: AgentsDeps) {
    this.deps = deps
    this.generation = Math.max(1, Math.floor(this.now()))
    this.messages = new ApexMessages({
      store: () => this.store(),
      live: deps.live,
      now: () => this.now(),
      later: (ms, run) => this.later(ms, run),
      generation: this.generation,
      ...(deps.mail && { mail: deps.mail }),
      ...(deps.readAccountApexes && { readAccountApexes: deps.readAccountApexes }),
      ...(deps.accountApexes && { accountApexes: deps.accountApexes }),
      ...(deps.apiRunHanded && { apiRunHanded: deps.apiRunHanded }),
      ...(deps.archived && { archived: deps.archived }),
      harnessLabel: deps.harnessLabel,
      apexes: () => this.apexes,
      wakes: { notice: (conversation, notice) => this.wakes.notice(conversation, notice), noticeWhen: (ready, conversation, notice) => this.wakes.noticeWhen(ready, conversation, notice) },
      sent: this.sent,
      refuse,
      handleOf: (thread, length) => this.reach.handleOf(thread, length),
      frontOf: (thread, started) => this.index.frontOf(thread, started),
      conversationOf: (thread) => this.index.conversationOf(thread),
      conversationOfSession: (session) => this.index.conversationOfSession(session),
      conversationFor: (thread) => this.index.conversationFor(thread),
      ready: (conversation) => this.states.ready(conversation),
      queuedDelivery: (conversation, name, ready, why) => this.deliveries.queuedDelivery(conversation, name, ready, why),
      filesFrom: (sender, paths) => this.reach.filesFrom(sender, paths),
      steerInto: (conversation, name, request, text, attachments) => this.deliveries.steerInto(conversation, name, request, text, attachments),
      bindingOf: (apex) => this.callers.bindingOf(apex),
      apiRunRefusalFor: (bound, target) => this.callers.apiRunRefusalFor(bound, target),
      apiRunHandRefusal: (bound, name) => this.callers.apiRunHandRefusal(bound, name),
      otherApexNamed: (caller, ref) => this.reach.otherApexNamed(caller, ref),
      continueCrashed: (conversation, who) => this.cuts.continueCrashed(conversation, who),
    })
    const accounts = deps.accounts
    this.limitMoves = new LimitMoves({
      store: () => this.store(),
      live: deps.live,
      now: () => this.now(),
      stopped: () => this.stopped,
      generation: this.generation,
      moves: accounts && new FinMoves({
        approval: deps.limitApproval,
        verify: deps.verifyLimitAccount,
        login: deps.finLoginName,
        choices: deps.finChoices,
        runOut: () => deps.runOut?.() ?? "ask",
        accounts,
        ...(deps.limitWindow && { window: deps.limitWindow }),
        ...(deps.connections && { connections: deps.connections }),
        continuation: (harness) => deps.accountContinuation?.(harness),
        harnessOrder: async () => (await deps.harnessOrder?.()) ?? deps.harnesses(),
        harnesses: () => deps.harnesses(),
        fits: (harness, tier) => childMode(deps.modes(harness), tier) !== undefined,
        signedIn: async (harness, cwd) => !cwd || ((await deps.finChoices?.(harness, cwd))?.models.length ?? 0) > 0,
        spent: async (harness) => (await this.models.limitOf(harness)) !== undefined,
      }),
      continueOn: deps.continueOn,
      modes: deps.modes,
      harnessLabel: deps.harnessLabel,
      movedNote: (apex, line) => this.news.movedNote(apex, line),
      entryStale: (child) => this.rows.entryStale(child),
      local: (conversation) => !deps.movePending?.(conversation) && !deps.archived?.(conversation),
      inTurn: (conversation) => this.states.inTurn(conversation),
      conversationOf: (thread) => this.index.conversationOf(thread),
      frontOf: (thread, started) => this.index.frontOf(thread, started),
      rootOf: (thread) => this.index.rootOf(thread),
      settingsOf: (conversation) => this.states.settingsOf(conversation),
      tierOfConversation: (conversation) => this.states.tierOfConversation(conversation),
      tuningOf: (apex, harness, input) => this.models.tuningOf(apex, harness, input),
      limitOf: (harness) => this.models.limitOf(harness),
      forget: (thread) => this.rows.forget(thread),
      childMoved: (edge, progressOnly) => this.rows.childMoved(edge, progressOnly),
      asksMoved: (edge) => this.questions.asksMoved(edge),
    })
    this.runs = new AgentRuns({
      store: deps.store,
      catalog: deps.catalog,
      jobs: deps.jobs,
      runs: deps.runs,
      conversationOwns: (ref, marker) => this.index.conversationOwns(ref, marker),
      changed: (edge, progressOnly) => this.rows.childMoved(edge, progressOnly),
      ended: (edge, ended) => this.turns.runEnded(edge, ended),
      stuck: (edge) => this.turns.runStuck(edge),
      ...(deps.processes && { processes: deps.processes }),
      now: deps.now,
    })
    this.viewers = new ThreadViewers((conversation) => {
      this.wakes.watched(conversation)
      // While someone watches it, an Apex hears its Fins' results at once: one asleep (its Fins don't hold its provider)
      // wakes now, so the next result, or the person's own message, finds it up.
      if (this.queue.finsAtWork(conversation)) deps.live.expect?.(conversation)
    }, deps.now)
    this.wakes = new AgentWakes({
      ready: (conversation) => this.states.ready(conversation),
      moving: (conversation) => this.limitMoves.movingIn(conversation),
      awaited: (notice) => this.finStarts.heldNotice(notice),
      working: (conversation, but) => this.queue.finsAtWork(conversation, but),
      onNews: (conversation) => Boolean(deps.live.held(conversation)?.requests.find((request) => request.status === "dispatching")?.digest),
      needs: (conversation, notice) => this.reports.resultNeed(conversation, notice),
      together: (conversation, notice) => this.reports.waitsForMore(conversation, notice.report),
      lastSent: (conversation) => ((deps.live.held(conversation) ?? deps.live.snapshot(conversation))?.requests ?? []).reduce<number | undefined>((last, request) =>
        request.digest?.sentAt !== undefined && (last === undefined || request.digest.sentAt > last) ? request.digest.sentAt : last, undefined),
      // Read in when it isn't loaded: after a restart the Apex's queue is the receipt a notice is checked against. A digest
      // sent again says what the one it repeats said, so later news goes on its own.
      // Memory first: a notice for an Apex in memory reads nothing in, and one that isn't is read in before (`noticeOf`).
      unsent: (conversation) => ((deps.live.held(conversation) ?? deps.live.snapshot(conversation))?.requests ?? []).flatMap((request) =>
        request.digest && !request.continues?.brief && (request.status === "queued" || request.status === "held")
          ? [{ id: request.id, ...carriedDigest(request.digest), ...(request.status === "held" && request.wake?.after === DIGEST_WAITS && request.wake.since !== undefined && { held: request.wake.since }) }] : []),
      // A digest folded into another turn (`joinedInto`) carries its notices there.
      carried: (conversation, notice) => Boolean((deps.live.held(conversation) ?? deps.live.snapshot(conversation))?.requests.some((request) =>
        (request.status !== "canceled" || request.joinedInto !== undefined) && request.digest?.notices.some((carried) => carried.id === notice))),
      admit: (conversation, request, text, notices, actor, hold, lines) => {
        // The conversation took this request already: a host that died before marking its reports heard sent it.
        if (deps.live.snapshot(conversation)?.requests.some((asked) => asked.id === request)) return
        deps.live.submit(conversation, request, text, [], undefined, undefined, undefined, actor, {
          digest: { notices: [...notices], ...(lines?.length && { lines: [...lines] }) },
          ...hold === "paused" ? { pause: "stop" as const } : hold && { wake: { at: hold.at, after: DIGEST_WAITS, ...(hold.since !== undefined && { since: hold.since }) } },
        })
        // An idle Apex's digest goes when its burst's window ends: a provider that sleeps wakes through the window, not
        // after it. One paused for a stopped Fin wakes nothing, and the conversation says no to what it wouldn't send.
        // Nor does one held for the Fins still at work, minutes from going.
        if (hold && hold !== "paused" && hold.since === undefined) deps.live.expect?.(conversation, request)
      },
      rewrite: (conversation, request, text, notices, lines, free) => deps.live.rewriteWaiting(conversation, request, text, { notices: [...notices], ...(lines?.length && { lines: [...lines] }) }, free),
      steer: (conversation, id, text) => this.deliveries.steer(conversation, id, text),
      steerQueued: (conversation, id, request, text) => this.deliveries.steerQueuedDigest(conversation, id, request, text),
      ...(deps.focusMs !== undefined && { focusMs: deps.focusMs }),
      ...(deps.holdMs !== undefined && { holdMs: deps.holdMs }),
      assign: (reports, request) => {
        this.store()?.assignWake(reports.filter(stored), request)
        for (const id of reports) if (id.startsWith(HELD_PREFIX)) this.queue.heldIn(id.slice(HELD_PREFIX.length), request)
      },
      unconfirmed: report => this.store()?.markReportUnconfirmed(report),
      delivered: (reports, at) => {
        this.store()?.markReportsDelivered(reports.filter(stored), at)
        for (const id of reports) if (id.startsWith(HELD_PREFIX)) this.queue.dropHeld(id.slice(HELD_PREFIX.length))
        for (const id of reports) if (id.startsWith(REPLY_PREFIX)) this.messages.apexHeard(id.slice(id.lastIndexOf(":") + 1))
        // A steer its Apex's harness took carried one of them: that decision is heard, and its minute starts.
        this.questions.decisionsCarried(reports)
      },
      counts: (conversation) => this.queue.counts(conversation),
      facts: ({ report, fin }) => {
        const action = report.followUp && this.store()?.reportAction(report.id)
        const pulls = this.pullFacts.lines(report)
        if (!action || !pendingReportAction(action)) return { pulls }
        const next = this.pullNext(action, fin.name)
        return next ? { pulls, next } : { pulls, settles: { version: action.version, target: action.target } }
      },
      takeLines: (conversation) => this.news.takeMoved(conversation),
      giveLines: (conversation, lines) => this.news.giveMoved(conversation, lines),
      current: (notice) => this.states.current(notice),
      now: deps.now,
    })
    // Reads the machine for its capacity; a place that gains room says so (`capacityChanged`), and what waits goes then.
    this.quiet = new QuietWatch({
      now: () => this.now(),
      // Its own timer, not `later`: those are the engine's waits on answers, which tests count and step through.
      later: (ms, run) => {
        const timer = setTimeout(run, ms)
        timer.unref()
        return () => clearTimeout(timer)
      },
      working: (child) => this.states.quietWorking(child),
      tree: (child) => this.index.rootOf(child),
      quiet: (child, since) => this.news.tellQuiet(child, since),
      heard: (child) => this.news.quietChanged(child),
      ...(deps.quietMs !== undefined && { quietMs: deps.quietMs }),
      ...(deps.lastSleep && { lastSleep: deps.lastSleep }),
    })
    this.scopeDrift = new FinScopeDrift({
      store: () => this.store(),
      cwdOf: (child) => {
        const conversation = this.index.conversationOf(child)
        return conversation ? this.deps.live.session(conversation)?.cwd : undefined
      },
      stateOf: (edge) => this.states.stateOf(edge),
      frontOf: (thread, started) => this.index.frontOf(thread, started),
      rootOf: (thread) => this.index.rootOf(thread),
      harnessOf: (edge) => this.index.harnessOf(edge),
      harnessLabel: (harness) => this.deps.harnessLabel(harness),
      notice: (conversation, notice) => this.wakes.notice(conversation, notice),
      ...(deps.changedFiles && { changedFiles: (child, cwd) => deps.changedFiles!(child, cwd) }),
      generation: this.generation,
      now: () => this.now(),
    })
    this.collisions = new FinCollisions({
      now: () => this.now(),
      // Its own timer, as the quiet watch's: a burst's window is no wait on an answer.
      later: (ms, run) => {
        const timer = setTimeout(run, ms)
        timer.unref()
        return () => clearTimeout(timer)
      },
      mates: (thread) => this.news.mates(thread),
      collided: (a, b, files, first) => this.news.tellCollision(a, b, files, first),
      ...(deps.collideMs !== undefined && { burstMs: deps.collideMs }),
    })
    const read = deps.readPull && readingFor(this.pullFacts.keeping(deps.readPull), () => this.upkeep, () => this.now())
    const pullsWaited = () => (read ? [...this.pullWaits.waits(), ...this.landings.waits()] : [])
    const watching = deps.jobs.demand("pull requests Fins wait on")
    this.pullWaits = new PullWaits({
      store: () => this.store(),
      live: deps.live,
      now: () => this.now(),
      archived: deps.archived,
      readPull: read,
      gatedStarts: () => this.queue.gatedStarts(),
      latestOf: (child) => this.states.latestOf(child),
      latest: () => this.index.latest,
      merges: this.merges,
      drain: () => this.queue.drain(),
      sync: () => this.index.sync(),
      stateOf: (edge) => this.states.stateOf(edge),
      conversationOf: (thread) => this.index.conversationOf(thread),
      deliver: (edge, request, text, attachments, actor, want, automatic) => this.deliveries.deliver(edge, request, text, attachments, actor, want, automatic),
      turnWaits: () => this.turnWaits,
      refresh: () => this.pulls.refresh(),
    })
    this.finPulls = finPulls({ deps, observed: (child, reading) => this.observedReading(child, reading), store: () => this.store(), now: () => this.now(), index: () => this.index, states: () => this.states, read, waits: pullsWaited, limitOf: (harness) => this.models.limitOf(harness), note: (conversation, request, text) => this.deliveries.noteFromMako(conversation, request, text) })
    this.landings = new PullLandings({
      ...(deps.pullBases && { base: this.upkeep }),
      store: () => this.store(),
      now: () => this.now(),
      ...(read && deps.landing && { lander: deps.landing, reading: read }),
      conversations: ({ child, parent }) => {
        const lead = this.index.leadConversation(child, parent)
        const fin = this.index.conversationOf(child)
        return { ...(lead && { lead }), near: [fin, lead].filter((each) => each !== undefined) }
      },
      barred: async ({ child, parent }) => {
        const lead = this.index.leadConversation(child, parent)
        if (!lead || this.index.apexStopped(parent) || this.deps.archived?.(lead)) return "its lead is stopped or archived"
        if (!this.deps.live.held(lead)) await this.deps.live.readIn([lead], "read in an Apex whose Fin's pull request lands")
        return this.states.tierOfConversation(lead) === "full" ? undefined : "you aren't on full access any more, and only full access lands without the person"
      },
      tell: async ({ child, parent }, request, text) => {
        const lead = this.index.leadConversation(child, parent)
        // One that was stopped or archived takes no notes: its action still says it.
        if (!lead || this.index.apexStopped(parent) || this.deps.archived?.(lead)) return
        if (!this.deps.live.held(lead) && !(await this.deps.live.readIn([lead], "read in an Apex whose Fin's pull request didn't land"))) throw new Error("its Apex's conversation couldn't be read in")
        await this.deliveries.noteFromMako(lead, namedUuid(request), text)
      },
      changed: (child) => {
        const edge = this.store()?.edges().of(child)
        if (edge) this.rows.deliveryChanged(edge)
        this.pulls.refresh()
      },
      read: (pull, when) => this.pulls.hasten(pull, when === "now"),
    })
    this.pulls = new PullWatch({
      waits: pullsWaited,
      observed: (wait, reading) => this.observedReading(wait.child, reading),
      read: (target) => read!(target),
      fire: async (wait, outcome, note, head) => {
        const said = await this.upkeep.outcome(wait, outcome, note)
        if (said) await this.pullWaits.outcome(wait, outcome, said, head)
      },
      watching: (on) => watching.set(on),
      now: () => this.now(),
    })
    this.stopPullWatch = deps.jobs.every("read the pull requests Fins wait on", PULL_WATCH_EVERY_MS, () => this.pulls.tick(), { needs: [watching] })
    this.turnWaits = new TurnWaits({
      store: () => this.store(),
      now: () => this.now(),
      deliver: (wait) => this.finWaits.deliverWait(wait),
      timer: (at, fire) => {
        const timer = setTimeout(fire, Math.max(0, at - this.now()))
        timer.unref()
        return () => clearTimeout(timer)
      },
      changed: (conversation) => {
        this.pulls.refresh()
        this.finWaits.settleEvents(conversation)
        this.waitScripts.settle(conversation)
        this.deps.live.waitChanged?.(conversation)
      },
      ended: (wait, by) => this.waitScripts.ended(wait, by),
      standing: (wait, item) => this.waitScripts.standing(wait, item),
    })
    this.waitScripts = new WaitScripts({
      waits: () => this.turnWaits,
      wait: (id) => this.store()?.turnWait(id),
      calls: (conversation, cwd) => callThreadOf(this.store(), conversation, cwd, undefined),
      ...(deps.waitRuns && { runs: deps.waitRuns }),
      ...(deps.deviceCall && { device: deps.deviceCall }),
      tier: (conversation) => this.states.tierOfConversation(conversation),
      cwd: (conversation) => this.deps.live.session(conversation)?.cwd,
      now: () => this.now(),
    })
    this.places = deps.away && new AgentPlaces({
      link: deps.away,
      jobs: deps.jobs,
      waiting: () => this.placed.outbox(),
      taken: (report, at) => this.store()?.markReportsDelivered([report.id], at),
      ...(deps.post && { post: deps.post }),
      ...(deps.tree && { account: deps.tree }),
      refused: (report, reason, at) => this.store()?.refuseNotice(report.id, reason, at),
      standing: (edge, report) => this.placed.standingOf(edge, report),
      ...(deps.now && { now: deps.now }),
    })
    // Each part owns the state it changes. It holds the parts named before it, and asks those after it through `engine`.
    const shared = {
      deps,
      store: () => this.store(),
      now: () => this.now(),
      later: (ms: number, run: () => void) => this.later(ms, run),
      generation: this.generation,
      stopped: () => this.stopped,
    }
    this.index = new FinIndex({
      ...shared,
      engine: {
        entriesCleared: () => this.rows.entriesCleared(),
        entriesMoved: (edges, changed) => this.rows.entriesMoved(edges, changed),
      },
    })
    this.states = new FinStates({
      ...shared,
      runs: this.runs,
      wakes: this.wakes,
      quiet: this.quiet,
      collisions: this.collisions,
      index: this.index,
      engine: {
        isLaunching: (op) => this.finStarts.isLaunching(op),
        escalatedAsk: (child) => this.questions.escalatedAsk(child),
        quietStepOf: (child) => this.news.quietStepOf(child),
      },
    })
    this.rows = new FinRows({
      ...shared,
      wakes: this.wakes,
      limitMoves: this.limitMoves,
      landings: this.landings,
      index: this.index,
      states: this.states,
      engine: {
        checkInsPast: (thread) => this.finWaits.checkInsPast(thread),
        askKey: (edge, state) => this.questions.askKey(edge, state),
        asksMoved: (edge) => this.questions.asksMoved(edge),
        decisionRoute: (edge) => this.questions.decisionRoute(edge),
        otherPersonQuestions: (edge, current) => this.questions.otherPersonQuestions(edge, current),
        recordPlaced: (child, when) => this.placed.recordPlaced(child, when),
        drain: () => this.queue.drain(),
        checkAwaiting: (edge) => this.turns.checkAwaiting(edge),
        checkHolds: (child) => this.finStarts.checkHolds(child),
        askApex: (edge) => this.questions.askApex(edge),
        watchDecision: (edge) => this.questions.watchDecision(edge),
        standingLastSaid: (child) => this.placed.standingLastSaid(child),
        restate: (edge) => this.placed.restate(edge),
        watchRoom: () => this.room.watchRoom(),
        queuedOf: (thread) => this.queue.queuedOf(thread),
      },
    })
    this.callers = new FinCallers({
      ...shared,
      places: this.places,
      index: this.index,
      states: this.states,
      engine: {
        adoptArriving: (claiming) => this.trees.adoptArriving(claiming),
      },
    })
    this.handoffs = new FinHandoffs({
      ...shared,
      index: this.index,
      states: this.states,
      callers: this.callers,
    })
    this.notes = new FinNotes({
      ...shared,
      states: this.states,
      callers: this.callers,
      handoffs: this.handoffs,
    })
    this.reach = new ThreadReach({
      ...shared,
      places: this.places,
      index: this.index,
      states: this.states,
    })
    this.room = new FinRoom({
      ...shared,
      places: this.places,
      starts: this.starts,
      restarts: this.restarts,
      index: this.index,
      states: this.states,
      callers: this.callers,
      engine: {
        drain: () => this.queue.drain(),
        waitsForRoom: (spawn, where) => this.queue.waitsForRoom(spawn, where),
      },
    })
    this.queue = new StartQueue({
      ...shared,
      wakes: this.wakes,
      places: this.places,
      starts: this.starts,
      restarts: this.restarts,
      merges: this.merges,
      index: this.index,
      states: this.states,
      rows: this.rows,
      callers: this.callers,
      room: this.room,
      engine: {
        record: (op, thread, name) => this.finStarts.record(op, thread, name),
        retire: (record) => this.finStarts.retire(record),
        placingLost: (op) => this.away.placingLost(op),
        queuedAway: (op) => this.away.queuedAway(op),
        launch: (op, queued, start) => this.finStarts.launch(op, queued, start),
      },
    })
    this.models = new FinModels({
      ...shared,
      callers: this.callers,
    })
    this.placed = new PlacedFins({
      ...shared,
      messages: this.messages,
      places: this.places,
      index: this.index,
      states: this.states,
      rows: this.rows,
      callers: this.callers,
      queue: this.queue,
      engine: {
        retryStops: (now) => this.awayStops.retryStops(now),
        stopHeard: (edge) => this.awayStops.stopHeard(edge),
        noticeFor: (edge, report, wake) => this.reports.noticeFor(edge, report, wake),
      },
    })
    this.away = new AwayStarts({
      ...shared,
      places: this.places,
      starts: this.starts,
      index: this.index,
      states: this.states,
      rows: this.rows,
      callers: this.callers,
      handoffs: this.handoffs,
      notes: this.notes,
      reach: this.reach,
      room: this.room,
      queue: this.queue,
      models: this.models,
      placed: this.placed,
      engine: {
        apexes: () => this.apexes,
        retire: (record) => this.finStarts.retire(record),
        admit: (apex, rawInput, start) => this.finStarts.admit(apex, rawInput, start),
        cancelAway: (op) => this.awayStops.cancelAway(op),
        launch: (op, queued, start) => this.finStarts.launch(op, queued, start),
        started: (edge, apex, deduped) => this.finStarts.started(edge, apex, deduped),
      },
    })
    this.awayStops = new AwayStops({
      ...shared,
      places: this.places,
      index: this.index,
      states: this.states,
      rows: this.rows,
      queue: this.queue,
      placed: this.placed,
      away: this.away,
      engine: {
        cancelRecord: (record) => this.finStarts.cancelRecord(record),
        noteFromMako: (conversation, request, text) => this.deliveries.noteFromMako(conversation, request, text),
      },
    })
    this.finStarts = new FinStarts({
      ...shared,
      runs: this.runs,
      wakes: this.wakes,
      collisions: this.collisions,
      pulls: this.pulls,
      starts: this.starts,
      index: this.index,
      states: this.states,
      rows: this.rows,
      callers: this.callers,
      handoffs: this.handoffs,
      notes: this.notes,
      reach: this.reach,
      room: this.room,
      queue: this.queue,
      models: this.models,
      placed: this.placed,
      away: this.away,
      engine: {
        end: (asked, why) => this.ends.end(asked, why),
      },
    })
    this.hosted = new FinsHere({
      ...shared,
      places: this.places,
      starts: this.starts,
      index: this.index,
      states: this.states,
      callers: this.callers,
      room: this.room,
      placed: this.placed,
      away: this.away,
      awayStops: this.awayStops,
      finStarts: this.finStarts,
      engine: {
        adoptArriving: (claiming) => this.trees.adoptArriving(claiming),
        list: (caller, input) => this.views.list(caller, input),
        read: (caller, input) => this.views.read(caller, input),
        send: (caller, input) => this.finMessages.send(caller, input),
        answer: (caller, input) => this.questions.answer(caller, input),
        stop: (caller, input) => this.ends.stop(caller, input),
        keepReport: (reporting, report, heard) => this.reports.keepReport(reporting, report, heard),
        noticeOf: (edge, report, wake, read) => this.reports.noticeOf(edge, report, wake, read),
        end: (asked, why) => this.ends.end(asked, why),
        passPeerOn: (from, report) => this.finMessages.passPeerOn(from, report),
      },
    })
    this.trees = new TreeMoves({
      ...shared,
      starts: this.starts,
      index: this.index,
      states: this.states,
      callers: this.callers,
      queue: this.queue,
      placed: this.placed,
      engine: {
        noticeOf: (edge, report, wake, read) => this.reports.noticeOf(edge, report, wake, read),
      },
    })
    this.deliveries = new FinDeliveries({
      ...shared,
      runs: this.runs,
      wakes: this.wakes,
      index: this.index,
      states: this.states,
      rows: this.rows,
      reach: this.reach,
      queue: this.queue,
      engine: {
        finWritten: (child) => this.closing.finWritten(child),
        pendingAccount: (id) => this.pendingAccount(id),
      },
    })
    this.finMessages = new FinMessages({
      ...shared,
      messages: this.messages,
      places: this.places,
      sent: this.sent,
      index: this.index,
      rows: this.rows,
      callers: this.callers,
      handoffs: this.handoffs,
      notes: this.notes,
      reach: this.reach,
      placed: this.placed,
      deliveries: this.deliveries,
      engine: {
        pendingReports: (edge) => this.questions.pendingReports(edge),
        reachedApex: (edge, report) => this.questions.reachedApex(edge, report),
        keepReport: (reporting, report, heard) => this.reports.keepReport(reporting, report, heard),
      },
    })
    this.reports = new FinReports({
      ...shared,
      wakes: this.wakes,
      viewers: this.viewers,
      quiet: this.quiet,
      scopeDrift: this.scopeDrift,
      pulls: this.pulls,
      pullWaits: this.pullWaits,
      landings: this.landings,
      places: this.places,
      index: this.index,
      states: this.states,
      rows: this.rows,
      callers: this.callers,
      queue: this.queue,
      finStarts: this.finStarts,
      deliveries: this.deliveries,
      engine: {
        decisionRoute: (edge) => this.questions.decisionRoute(edge),
        leadQuestions: (edge) => this.questions.leadQuestions(edge),
        wakeWaiters: () => this.finWaits.wakeWaiters(),
        resultEndsWait: (child, report) => this.finWaits.resultEndsWait(child, report),
        finMet: (child, words) => this.finWaits.finMet(child, words),
        watchFinished: () => this.closing.watchFinished(),
      },
    })
    this.questions = new FinQuestions({
      ...shared,
      wakes: this.wakes,
      limitMoves: this.limitMoves,
      index: this.index,
      states: this.states,
      rows: this.rows,
      callers: this.callers,
      notes: this.notes,
      queue: this.queue,
      placed: this.placed,
      deliveries: this.deliveries,
      reports: this.reports,
      engine: {
        cutPassed: (edge) => this.cuts.cutPassed(edge),
        answerCut: (by, edge, op, cut, words) => this.cuts.answerCut(by, edge, op, cut, words),
      },
    })
    this.owed = new FinOwed({
      ...shared,
      wakes: this.wakes,
      index: this.index,
      reports: this.reports,
      questions: this.questions,
    })
    this.turns = new FinTurns({
      ...shared,
      wakes: this.wakes,
      limitMoves: this.limitMoves,
      restarts: this.restarts,
      index: this.index,
      states: this.states,
      rows: this.rows,
      queue: this.queue,
      deliveries: this.deliveries,
      reports: this.reports,
      questions: this.questions,
      engine: {
        watchCut: (conversation) => this.cuts.watchCut(conversation),
      },
    })
    this.cuts = new CutTurns({
      ...shared,
      restarts: this.restarts,
      index: this.index,
      queue: this.queue,
      deliveries: this.deliveries,
      reports: this.reports,
      engine: {
        end: (asked, why) => this.ends.end(asked, why),
      },
    })
    this.finWaits = new FinWaits({
      ...shared,
      quiet: this.quiet,
      pullWaits: this.pullWaits,
      turnWaits: this.turnWaits,
      waitScripts: this.waitScripts,
      index: this.index,
      states: this.states,
      rows: this.rows,
      callers: this.callers,
      deliveries: this.deliveries,
      turns: this.turns,
      engine: {
        pollReading: (apex, call, facts, now) => this.views.pollReading(apex, call, facts, now),
      },
    })
    this.ends = new FinEnds({
      ...shared,
      runs: this.runs,
      pulls: this.pulls,
      starts: this.starts,
      index: this.index,
      states: this.states,
      rows: this.rows,
      callers: this.callers,
      queue: this.queue,
      placed: this.placed,
      awayStops: this.awayStops,
      deliveries: this.deliveries,
      reports: this.reports,
      finWaits: this.finWaits,
      engine: {
        forgetUnwaited: (conversation) => this.door.forgetUnwaited(conversation),
      },
    })
    this.closing = new FinClosing({
      ...shared,
      runs: this.runs,
      wakes: this.wakes,
      starts: this.starts,
      index: this.index,
      states: this.states,
      rows: this.rows,
      placed: this.placed,
      away: this.away,
      finStarts: this.finStarts,
      deliveries: this.deliveries,
      reports: this.reports,
      questions: this.questions,
      owed: this.owed,
      turns: this.turns,
      cuts: this.cuts,
    })
    this.moves = new AgentMoves({
      ...shared,
      index: this.index,
      states: this.states,
      rows: this.rows,
      callers: this.callers,
      room: this.room,
      models: this.models,
      placed: this.placed,
      deliveries: this.deliveries,
      reports: this.reports,
    })
    this.news = new LeadNews({
      ...shared,
      wakes: this.wakes,
      index: this.index,
      states: this.states,
      rows: this.rows,
    })
    this.door = new FrontDoor({
      ...shared,
      messages: this.messages,
      landings: this.landings,
      upkeep: this.upkeep,
      waitScripts: this.waitScripts,
      changes: this.changes,
      index: this.index,
      states: this.states,
      rows: this.rows,
      models: this.models,
      finMessages: this.finMessages,
      owed: this.owed,
      engine: {
        apexes: () => this.apexes,
        frontDoorChild: (edge, facts, acting) => this.views.frontDoorChild(edge, facts, acting),
      },
    })
    this.views = new FinViews({
      pullNext: (action, to) => this.pullNext(action, to),
      ...shared,
      runs: this.runs,
      messages: this.messages,
      changes: this.changes,
      index: this.index,
      states: this.states,
      rows: this.rows,
      callers: this.callers,
      notes: this.notes,
      reach: this.reach,
      room: this.room,
      queue: this.queue,
      placed: this.placed,
      awayStops: this.awayStops,
      questions: this.questions,
      owed: this.owed,
      door: this.door,
    })
  }

  // ── What the last host left, and this one's end ──

  /** `resume`, every conversation it reads read in first a slice at a time (`LiveConversations.readIn`): what a host starting calls. */
  async resumeInSlices(): Promise<void> {
    const store = this.store()
    if (!store) return
    await this.runs.reconciled()
    if (this.stopped) return
    // A host that stops meanwhile resumes nothing: the next one takes up what this one would have.
    if (!(await this.deps.live.readIn(this.resumeReads(store), "read in Fins to resume")) || this.stopped) return
    await this.room.observe()
    if (!this.stopped) this.resume()
  }

  /**
   * Every conversation `resume` may read, taken from what it goes through:
   * each open delegation (never one closed, stopped or finished, which resume
   * passes over) and each placed on another account, the report, the
   * answer and the pull request's outcome the last host left undelivered, a
   * limit's notice, a queued start, and the Apexes it left a message of
   * unsettled. Each names Threads, and every conversation of each goes, with
   * its Apex's and its tree's root's: whatever `resume` reads on the way (a
   * digest's receipt in the Apex's queue, say) is of a Thread it already
   * counts in. `test:resume-holds` fails on one it reads whole.
   */
  private resumeReads(store: ThreadStore): string[] {
    const edges = store.edges()
    const threads = new Set<string>()
    const reads = new Set<string>()
    const tree = (thread: string) => {
      threads.add(thread)
      const parent = edges.of(thread)?.parent
      if (parent) threads.add(parent)
      threads.add(this.index.rootOf(thread))
    }
    for (const edge of edges.all) if (edge.closedAt === undefined || edge.tuned?.rerouted) tree(edge.child)
    for (const { report } of store.undeliveredReports()) tree(report.child)
    for (const kept of store.undeliveredAnswers()) tree(kept.child)
    for (const kept of store.undeliveredPullWakes()) tree(kept.child)
    // A message to another Apex still owed its reply: the sender's queue takes a kept one, and the other's says whether its turn ended.
    for (const ask of store.owedApexMessages()) {
      if (ask.reply) tree(ask.sender.thread)
      else reads.add(ask.conversation)
    }
    for (const { root } of store.limitNotices()) tree(root)
    for (const spawn of store.queuedSpawns()) {
      tree(spawn.tree)
      const lead = parseQueued(spawn)?.lead
      if (lead) tree(lead.thread)
    }
    for (const thread of threads) for (const conversation of this.index.conversationsOfThread(thread)) reads.add(conversation)
    // An Apex is read for its own sake only when the last host left its queue unsettled: its Fins all closed, or the
    // harness's own reviewer runs it once held (`internalRuns`), are no reason to read it.
    for (const apex of new Set([...edges.all, ...edges.internalRuns].map((edge) => edge.parent)))
      for (const conversation of this.index.conversationsOfThread(apex)) if (this.deps.live.leftUnsettled(conversation)) reads.add(conversation)
    return [...reads]
  }

  /** What the last host left: reports no Apex heard, sent again under their ids, Fins' messages its exit paused, and spawns that waited for room. */
  resume(): void {
    const store = this.store()
    if (!store) return
    this.index.sync()
    const edges = store.edges()
    // The room watch's demand starts off: a host that comes back to Fins at work, or to starts queued for a full place
    // (here or away), reads the room again from now, as the last host did.
    this.room.resumeRoom(edges.all)
    // A crash can leave a reclassified review's old notice in its Apex's queue. Narrow that digest before it resumes;
    // genuine sibling reports stay in it. Already handed-over input cannot be recalled.
    // Only a queue the last host left unsettled can hold one, and those were read in (`resumeReads`): an Apex with
    // nothing waiting isn't read for the runs it once held.
    for (const parent of new Set(edges.internalRuns.map((edge) => edge.parent)))
      for (const conversation of this.index.conversationsOfThread(parent))
        if (this.deps.live.held(conversation) || this.deps.live.leftUnsettled(conversation)) this.wakes.refresh(conversation)
    // Before anything launches: the account a Fin was placed on before its binding kept it.
    for (const edge of edges.all) {
      const to = edge.tuned?.rerouted?.to
      const conversation = to?.why === "account" ? this.index.conversationOf(edge.child) : undefined
      if (to?.why === "account" && conversation) this.deps.live.adoptPin(conversation, to.harness, to.account)
    }
    // Questions a Fin went past under a build that kept them open settle before anything reads what's asked.
    this.reports.repairAsides()
    const unheard = store.undeliveredReports()
    this.wakes.leftOver(unheard.map(({ report }) => `notice:${report.child}:${report.id}`))
    for (const { report, wake } of unheard) {
      const edge = edges.of(report.child)
      if (edge && !quietProgress(report)) this.reports.noticeOf(edge, report, wake)
    }
    for (const edge of edges.all) {
      if (edge.closedAt !== undefined || (edge.run && !edge.run.ended)) continue
      // When its Apex heard a decision is in the Apex's own queue: read as resume reads any conversation it acts on.
      const asks = this.index.latest.get(edge.child)
      const apex = this.questions.pendingReports(edge).length || (asks?.status === "done" && asks.question?.trim()) ? this.index.frontOf(edge.parent, edge.parentSession) : undefined
      if (apex && !this.deps.live.held(apex)) this.deps.live.snapshot(apex)
      this.questions.watchDecision(edge)
      const last = store.reportsOf(edge.child, 0).at(-1)
      const conversation = this.index.conversationOf(edge.child)
      // A Fin that finished is read in only when the last host left a message of it waiting, paused or running.
      // So is one holding work for a sign-in: its row reads it from its conversation, as waiting for an execution place.
      if ((last?.status !== "done" && last?.status !== "failed") || (conversation && (this.deps.live.leftUnsettled(conversation) || this.deps.live.leftSignInHold(conversation)))) this.cuts.resumePaused(edge)
      // Whatever the last host left of it, a cut turn nothing picks up reaches its Apex.
      if (conversation && !this.restarts.has(conversation)) this.cuts.watchCut(conversation)
      if (conversation && !edge.placed) this.turns.endUnsaid(edge, conversation, last)
      // One at work as this host starts is watched from the last activity its journal kept: a turn hung across a
      // restart is named as one hung before it would be (`QuietWatch`).
      if (conversation && !edge.placed && this.deps.live.atWork(conversation))
        this.quiet.activity(edge.child, this.deps.live.snapshot(conversation)?.activityAt ?? this.now())
    }
    // A notice the last host was gathering goes on and is said, and one standing still ends at its reset.
    for (const { root, notice } of store.limitNotices()) {
      if (notice.gathering) this.limitMoves.gatherNotice(root, notice.id)
      else this.limitMoves.endNotice(root)
    }
    this.questions.resumeAnswers(store, edges)
    // So is a pull request's outcome, claimed once, under the request it was kept with, if its wait still holds.
    for (const kept of store.undeliveredPullWakes()) {
      const edge = edges.of(kept.child)
      if (edge) void this.pullWaits.sendWake(edge, kept)
    }
    // So is another Apex's reply to a message, kept and not yet in its sender's queue.
    this.messages.resumeApexMessages(store)
    // A turn's wait the last host fired and didn't deliver goes once; one met or due while it was down fires now.
    this.turnWaits.start()
    // A check-in whose Shiver finished while no host ran has nothing left to check on (`checkInsPast`).
    for (const thread of new Set(store.armedTurnWaits().filter((wait) => wait.armedBy === "mako").map((wait) => wait.thread))) this.finWaits.checkInsPast(thread)
    this.finWaits.rewatchWaits()
    this.pulls.refresh()
    this.upkeep.refresh()
    for (const apex of new Set(edges.all.map((edge) => edge.parent))) {
      // A stopped Fin's wait for it to resume (`resumeFin`).
      if (edgeStopped(edges.of(apex))) continue
      for (const conversation of this.index.conversationsOfThread(apex)) {
        if (!this.deps.live.leftUnsettled(conversation)) continue
        if (!this.restarts.has(conversation)) this.cuts.resumeWakes(conversation)
        // An Apex is a Fin of its own Fins' work: a crash's cut turn of one that isn't a Fin itself goes on as a Fin's does.
        if (!edges.of(apex)) this.cuts.continueCrashed(conversation, { apex })
      }
    }
    // The places Fins hold as this host takes over, the turns the last one cut short going on among them: each that lets
    // go of one later wakes what waits (`childMoved`).
    this.rows.resumePlaces(edges.all)
    // What Fins here left for Apexes on other devices is sent again, and the places holding this device's Fins are told it's back.
    this.places?.resume()
    this.placed.knock()
    // Counted: from here a start may take a place (`KeyedAdmission.recovered`).
    this.starts.recovered()
    void this.queue.drain()
    // Fins that finished long ago, under a host that didn't close them or while none ran, close now.
    this.closing.sweepFinished()
  }

  dispose(): void {
    for (const { timer } of this.progress.values()) clearTimeout(timer)
    this.progress.clear()
    this.places?.dispose()
    this.messages.dispose()
    this.limitMoves.dispose()
    this.stopped = true
    this.quiet.stop()
    this.collisions.stop()
    this.cuts.stopCutChecks()
    this.room.stopRoomWatch()
    this.closing.stopFinishedSweep()
    this.awayStops.stopStopsWatch()
    this.stopPullWatch()
    this.finPulls.stop()
    this.finWaits.stopEvents()
    this.turnWaits.stop()
    this.waitScripts.close()
    this.questions.stopDeciding()
    this.runs.dispose()
    this.wakes.dispose()
    this.finWaits.wakeWaiters()
    this.finStarts.endHolds()
  }

  // ── What conversations do, and what it moves ──

  /**
   * The live engine stamped activity in a conversation: its output, a step, a turn beginning. A Fin's quiet starts again
   * (`QuietWatch`); any other conversation's costs a set lookup. Called on every stamp, so it reads no store row twice.
   */
  active(conversation: string): void {
    if (this.stopped) return
    const child = this.index.childStamped(conversation)
    if (child) this.quiet.activity(child)
  }

  /**
   * A finished call said what it did (`mako:tool-effects`, what attribution's journal takes as that call's evidence): the
   * files it states it wrote are stamped for its Thread (`FinCollisions`). Called for every finished call of every
   * conversation, so one that wrote nothing costs a walk of its effects, and one in no Shiver two lookups more.
   */
  wrote(conversation: string, call: ToolEffects): void {
    if (this.stopped || call.status !== "completed") return
    const paths = statedWrites(call.effects)
    if (!paths.length) return
    const thread = this.index.childOfConversation(conversation) ?? this.store()?.journalPlacement(conversation)?.thread
    if (!thread) return
    this.collisions.wrote(thread, paths)
    const edge = this.store()?.edges().of(thread)
    if (edge && edge.closedAt === undefined) this.scopeDrift.wrote(edge, paths)
  }

  /** A conversation's snapshot moved: a Fin's entry follows it, and a decision it now waits on goes to its Apex. */
  moved(conversation: string): void {
    const child = this.index.knownChild(conversation)
    const edge = child ? this.store()?.edges().of(child) : undefined
    if (!edge) return this.limitMoves.apexLimit(conversation)
    if (this.progressOnly(conversation, edge)) return
    // Written since the sweep last looked: what kept it open may be gone.
    this.closing.finWritten(edge.child)
    // The person writing in a stopped Fin's own Thread resumes it, as a message from its Apex does.
    const closedAt = edge.closedAt
    const since = closedAt === undefined || this.deps.archived?.(conversation) ? []
      : (this.deps.live.held(conversation)?.requests ?? []).filter((request) => (request.createdAt ?? 0) > closedAt)
    const persons = since.find((request) => !request.actor || request.actor.kind === "person")
    if (persons) {
      this.deliveries.reopen(edge, "the person")
      return this.deliveries.resumeFin(conversation, persons.id)
    }
    // One closed as finished is open again for whatever reaches its queue, Mako's own notes too: nothing waits in a
    // closed Fin's queue for someone to open it.
    const reached = closedFinished(edge) ? since.find((request) => request.status !== "canceled") : undefined
    if (reached) return void this.deliveries.reopen(edge, "a message in its queue")
    this.rows.childMoved(edge, true)
    // A Fin whose turn ended on its harness's background work: that work settling, or the process holding it ending,
    // moves its snapshot, and its end is looked at again.
    this.turns.heldWorkMoved(edge, conversation)
    // A message its harness refused at its limit waits to go again: a Fin moves on instead. A continuation scheduled
    // for its cut turn that was dropped leaves it cut: looked at again.
    if (edge.closedAt === undefined) {
      this.limitMoves.limitMove(edge, conversation)
      this.cuts.watchCut(conversation)
      this.turns.startFailed(edge, conversation)
    }
  }

  /**
   * Whether `conversation`'s batch moved only its Fin's progress (text, a tool's output, its activity) within
   * `PROGRESS_MS` of its last move worked out in full: then it's worked out once that time is up, for every such batch
   * meanwhile. A Fin streaming wrote its entry out again for each of its batches, to find it said the same; what can
   * change how it stands (a request, an answer, its control, a permission, its roster, its session's state, its edge)
   * is another object each time and is worked out at once. Paced by the wall clock, which a test's stands-still clock
   * doesn't stop.
   */
  private progressOnly(conversation: string, edge: ThreadParent): boolean {
    const live = this.deps.live
    const held = live.held(conversation)
    const session = live.session(conversation)
    const now: readonly unknown[] = [edge, held?.requests, held?.control, held?.permissions, held?.nativeAgents, session?.status, session?.connection, session?.title]
    const last = this.progress.get(edge.child)
    const at = performance.now()
    if (last && at - last.at < PROGRESS_MS && last.held.every((value, index) => value === now[index])) {
      last.timer ??= setTimeout(() => {
        last.timer = undefined
        last.at = -Infinity
        if (!this.stopped) this.moved(conversation)
      }, PROGRESS_MS - (at - last.at))
      last.timer.unref()
      return true
    }
    if (last?.timer) clearTimeout(last.timer)
    this.progress.set(edge.child, { at, held: now })
    return false
  }

  settled(conversation: string, request: string): void {
    // A turn that ended mid-wait left no one to answer: the Fin's result wakes it instead.
    this.finStarts.endHoldsOf(conversation)
    this.messages.apexReplied(conversation, request)
    // A turn its Fins' news alone started isn't one of its own: what's held for the Fins still at work stays held through it.
    const ended = this.deps.live.held(conversation)?.requests.find((asked) => asked.id === request)
    this.wakes.settled(conversation, !ended?.digest)
    // It can take input again: a turn wait's note it couldn't take goes now.
    this.turnWaits.retry(conversation)
    const child = this.index.childOfConversation(conversation)
    const edge = child ? this.store()?.edges().of(child) : undefined
    if (child && !this.deps.live.atWork(conversation)) this.quiet.forget(child)
    // A Fin the person put first is Now until its work ends.
    if (child && !this.deps.live.atWork(conversation)) this.queue.firstOver(child)
    // A stopped Fin's cut turn reports nothing; one closed as finished whose turn ran reports, and opens again (`keepReport`).
    if (edge && !edgeStopped(edge)) {
      this.turns.turnEnded(edge, conversation, request)
      this.owed.owedAfterTurn(edge, conversation)
    }
    if (edge) void this.deliveries.baseMoved(edge)
    if (!edge) this.limitMoves.apexLimit(conversation, request)
    // Read before Mako's own check-in is armed, which is no wait of the agent's.
    void this.door.leftUnwaited(conversation)
    // A handoff continues this turn. A new check-in here would block the move that paused it.
    if (ended?.interruption?.reason !== "handed-off") this.finWaits.shiverCheckIn(conversation, request)
    // What an Apex holds, owes and queues moves at a turn's end: its rail row counts it.
    this.apexes?.healthMoved()
    void this.queue.drain()
    // Where the engine settles anyway: a Fin whose time came since the last pass closes without waiting for the job.
    this.closing.sweepWatched()
  }

  /**
   * Input reached a Fin, from anyone, its harness having taken it: what it last asked is answered, and nobody hears it
   * as open again (`docs/delivery-queue.md`, rule 13). Not before: a message removed unheard leaves the question open.
   * What Mako sends by itself answers nothing. An answer still on its way that later fails doesn't open it again.
   */
  inputDelivered(conversation: string, input: LiveRequest | SteerDelivered, delivery: FinDelivery): void {
    const { id: request, actor, digest, continues, goal } = input
    // Its harness took input: a turn begins, or a steer reaches the one it runs. Either is the Fin at work again.
    this.active(conversation)
    const child = this.index.childOfConversation(conversation)
    const taken = child ? this.store()?.edges().of(child) : undefined
    if (taken && this.deps.notes) hearNews(this.deps.notes, taken.child, request, input.text)
    // Whatever it is and whoever sent it, a Fin closed as finished that takes input is at work, so it's open again:
    // its turn reports and wakes its Apex, and nothing that asks of open Fins passes it over.
    const edge = taken && closedFinished(taken) ? this.deliveries.reopen(taken, "input its harness took") : taken
    // What an Apex's harness takes may carry its Fins' decisions (a digest, a turn one was folded into, a steer): each
    // is heard from now, and its minute starts.
    this.questions.decisionsTaken(conversation)
    // What Mako sends by itself answers nothing and sets nothing aside: a newer report of the turn it starts may (`report`).
    if (digest || continues || goal || actor?.kind === "service" || this.deliveries.steersDigest(request)) return
    if (!edge || edge.closedAt !== undefined) return
    // A direct note leaves every decision open. A keyed answer already took its own question and no other.
    if (input.preserveQuestions || this.store()!.answerRequests(edge.child).has(input.id)) return
    this.questions.answeredByMessage(edge, input, delivery)
    this.questions.asideByMessage(edge, input)
  }

  /**
   * A Thread's Sessions changed: an Apex's `+` made its newest conversation the one that leads, so Mako's check-in
   * ("Waiting for the Shiver") armed on an earlier one ends rather than wake history. The store's open does the same
   * for a check-in a split or an earlier build left (`retireStaleCheckIns`).
   */
  sessionsChanged(thread: string): void {
    const store = this.store()
    if (!store) return
    for (const conversation of this.index.conversationsOfThread(thread)) {
      const armed = store.armedTurnWaitOf(conversation)
      if (armed?.armedBy === "mako" && !this.index.showsFins(conversation)) this.turnWaits.cancel(armed.id, "replaced")
    }
  }

  /** A Thread came under an Apex or left one by a move (`Apexes.gather`): each Apex's roster reads its Fins again, at once. */
  membersChanged(...parents: string[]): void {
    this.index.sync()
    for (const parent of new Set(parents)) {
      this.rows.forget(parent)
      for (const conversation of this.index.conversationsOfThread(parent)) this.deps.live.childrenChanged(conversation, false)
    }
  }

  /** The person's Stop, or their archive, of a conversation's Thread ends the wait its turn armed. */
  threadStopped(conversation: string, by: "stop" | "archive"): void {
    this.finWaits.endWaits(conversation, by)
  }

  /**
   * A window of `client` shows `conversation`, visible and focused, or no longer does (`mako:thread-watched`): while
   * someone watches an Apex's Thread its Fins' results reach it within the burst's window (`ThreadViewers`).
   */
  threadWatched(client: string, conversation: string, watched: boolean): void {
    this.viewers.set(client, conversation, watched)
    this.deps.live.idleChanged?.(conversation)
  }

  watchedUntil(conversation: string): number | undefined {
    return this.viewers.until(conversation)
  }

  // ── Apexes ──

  /** A start made its Thread a deliberate Apex (`LiveStartOptions.apex`). */
  apexMade(thread: string, apex: ApexStart): void {
    this.apexes?.made(thread, apex)
  }

  /** `mako:apex-mail`: a message the account delivers from another host's Apex (`ApexMessages.mail`). */
  mail(input: ApexMailCall, account?: string): Promise<ApexMailAcked> {
    return this.messages.mail(input, account)
  }

  /** The person sends a task another Apex handed this one back to it (`ApexMessages.sendBack`). */
  sendBack(conversation: string, request: string): Promise<ApexSentBack | AgentRefused> {
    return this.messages.sendBack(conversation, request)
  }

  /** Mako tells an Apex something once, in its next turn, waking nobody (`ApexMessages.tellApex`). */
  tellApex(thread: string, text: string): void {
    this.messages.tellApex(thread, text)
  }

  // ── Across the parts ──

  /**
   * Cancel on the row of a Fin whose pull request Mako is landing: the person's, on any of their devices. Its lead
   * hears; `late` says why it couldn't be stopped.
   */
  async cancelLanding(conversation: string, nativeId: string): Promise<{ stopped: true } | { late: string }> {
    const child = this.rows.roster(conversation).find((each) => each.nativeId === nativeId)?.child
    const report = child && this.landings.report(child.thread)
    return report ? this.landings.withdraw(report, "person") : { late: "It isn't landing any more." }
  }

  /** The host's Fins and budgets, for Diagnostics. */
  diagnostics(): AgentsDiagnostics {
    const store = this.store()
    if (!store) return { fins: 0, running: 0, followed: 0, queued: 0, notices: 0, budget: this.room.budget, trees: [], routes: { ...this.finMessages.routes }, answers: { ...this.questions.answerCounts } }
    const edges = store.edges()
    const roots = new Set([...edges.all.map((edge) => this.index.rootOf(edge.parent)), ...store.queuedSpawns().map((spawn) => spawn.tree), ...[...this.starts.values()].flatMap((start) => (start.launching ? [start.launching.tree] : []))])
    const trees = [...roots].map((apex) => { const { running, started } = this.room.treeCounts(apex); return { apex, running, started } })
    return {
      fins: edges.all.length,
      running: trees.reduce((sum, tree) => sum + tree.running, 0),
      followed: this.runs.following(),
      queued: store.queuedSpawns().length,
      notices: this.wakes.pending(),
      budget: this.room.budget,
      trees,
      routes: { ...this.finMessages.routes },
      answers: { ...this.questions.answerCounts },
    }
  }

  get upkeep(): PullUpkeep {
    return this.finPulls.upkeep
  }

  private later(ms: number, run: () => void): () => void {
    if (this.deps.later) return this.deps.later(ms, run)
    const timer = setTimeout(run, ms)
    timer.unref()
    return () => clearTimeout(timer)
  }

  private observedReading(child: string, reading: PullReading): void {
    const stage = reading.state !== "open" ? reading.state : reading.draft ? "draft" : reading.mergeQueue?.queued ? "queued"
      : reading.mergeQueue?.removed ? "returned" : reading.checks.some(check => check.state === "failed" || check.state === "cancelled") ? "failed"
      : reading.checks.some(check => check.state === "running") ? "checks" : "open"
    this.observeDelivery(child, reading.url, reading.head, stage, false, reading.observedAt, Boolean(reading.mergeQueue))
  }

  observeDelivery(child: string, url: string, head: string | undefined, stage: DeliveryPull["stage"], own: boolean, at = this.now(), queueKnown = false): void {
    try {
      const store = this.store()
      const edge = store?.edges().of(child)
      if (this.stopped || !store || !edge || edge.remote || edge.placed) return
      const pull = observedPull(url, head, stage, at, own, queueKnown)
      if (pull && store.observeFinPull(edge.parent, child, pull)) this.rows.deliveryChanged(edge)
    } catch {
      // A successful GitHub write must never look like a failure the caller could repeat.
      hostWarn("agents", "could not update a Fin's delivery stage")
    }
  }

  private store(): ThreadStore | undefined {
    return this.deps.store()
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  // ── What the store holds (`FinIndex`) ──

  conversationFor(thread: string): string | undefined {
    return this.index.conversationFor(thread)
  }

  showsFins(conversation: string): boolean {
    return this.index.showsFins(conversation)
  }

  // ── What each Fin is doing (`FinStates`) ──

  waitingOn(conversation: string): string | undefined {
    return this.states.waitingOn(conversation)
  }

  finishedThreadAt(thread: ThreadId): number | undefined {
    return this.states.finishedThreadAt(thread)
  }

  // ── Rosters (`FinRows`) ──

  roster(conversation: string): readonly NativeAgent[] {
    return this.rows.roster(conversation)
  }

  leadsFins(conversation: string): boolean {
    return this.rows.leadsFins(conversation)
  }

  // ── Who calls (`FinCallers`) ──

  apiRunHandRefusal(bound: ApiRunBound, name: string): Promise<string | undefined> {
    return this.callers.apiRunHandRefusal(bound, name)
  }

  // ── Room (`FinRoom`) ──

  capabilities(): AgentsCapabilities {
    return this.room.capabilities()
  }

  workingHere(): number {
    return this.room.workingHere()
  }

  // ── What waits to start (`StartQueue`) ──

  edgeWritten(): void {
    this.queue.edgeWritten()
  }

  leaseOf(conversation: string): { priority: PriorityClass; group: string } | undefined {
    return this.queue.leaseOf(conversation)
  }

  first(conversation: string, nativeId: string): boolean {
    return this.queue.first(conversation, nativeId)
  }

  capacityChanged(): void {
    this.queue.capacityChanged()
  }

  deferRestart(conversation: string, resume: () => void, kind?: "turn" | "paused"): boolean {
    return this.queue.deferRestart(conversation, resume, kind)
  }

  mayWake(conversation: string): boolean {
    return this.queue.mayWake(conversation)
  }

  // ── Fins on other devices (`PlacedFins`) ──

  treeSettled(thread: string): Promise<void> {
    return this.placed.treeSettled(thread)
  }

  knock(): void {
    this.placed.knock()
  }

  /** A cloud Thread this host heard awake: its Fins whose machine was last found asleep are asked how they stand. */
  cloudThreadAwake(thread: string): void {
    this.placed.heardAwake(thread)
  }

  posting(): boolean {
    return this.placed.posting()
  }

  accountLinked(): void {
    this.placed.accountLinked()
  }

  // ── Starting a Fin (`FinStarts`) ──

  start(caller: AgentCaller, given: AgentsStartInput): Promise<AgentsStartResult> {
    return this.finStarts.start(caller, given)
  }

  startsUnderWay(): number {
    return this.finStarts.startsUnderWay()
  }

  startRetries(conversation: string): readonly string[] {
    return this.finStarts.startRetries(conversation)
  }

  startUnderWay(op: string): boolean {
    return this.finStarts.startUnderWay(op)
  }

  startWanted(op: string): boolean {
    return this.finStarts.startWanted(op)
  }

  link(caller: AgentCaller, input: AgentsLinkInput): Promise<AgentsLinkResult> {
    return this.finStarts.link(caller, input)
  }

  // ── Calls from other devices (`FinsHere`) ──

  relayed(call: ApexFinRelayed, account?: string): Promise<object> {
    return this.hosted.relayed(call, account)
  }

  relayedCloud(call: ApexCloudFinRelayed, account?: string): Promise<object> {
    return this.hosted.relayedCloud(call, account)
  }

  place(input: AgentsPlaceInput, relayed?: boolean): Promise<AgentsPlaced | AgentRefused> {
    return this.hosted.place(input, relayed)
  }

  placing(): (input: AgentsPlaceInput) => Promise<AgentsPlaced | AgentRefused> {
    return this.hosted.placing()
  }

  cancel(input: AgentsCancelInput, relayed?: boolean): Promise<AgentsCancelled> {
    return this.hosted.cancel(input, relayed)
  }

  notice(input: AgentsNoticeCall, account?: string): Promise<AgentsNoticed> {
    return this.hosted.notice(input, account)
  }

  // ── An Apex's move with its Fins (`TreeMoves`) ──

  treePlace(thread: string, planning?: boolean): TreePlace {
    return this.trees.treePlace(thread, planning)
  }

  movableFins(thread: string): { child: ThreadId; conversation: string; name: string; op: string }[] {
    return this.trees.movableFins(thread)
  }

  checkMovingFins(parent: string, selected: readonly { child: string; op: string }[], device: string, following: boolean): void {
    this.trees.checkMovingFins(parent, selected, device, following)
  }

  prepareTree(thread: string, destination: string): Promise<FinDeparture> {
    return this.trees.prepareTree(thread, destination)
  }

  resumeTree(thread: string): void {
    this.trees.resumeTree(thread)
  }

  carriedTree(thread: string): MoveTree | undefined {
    return this.trees.carriedTree(thread)
  }

  carried(child: string): boolean {
    return this.trees.carried(child)
  }

  adoptTree(tree: MoveTree, parent?: string): number {
    return this.trees.adoptTree(tree, parent)
  }

  // ── Reaching a Fin (`FinDeliveries`) ──

  noteFromMako(conversation: string, request: string, text: string): Promise<void> {
    return this.deliveries.noteFromMako(conversation, request, text)
  }

  // ── Messages (`FinMessages`) ──

  redirect(conversation: string, input: AgentsRedirectInput): Promise<AgentsRedirected | AgentRefused> {
    return this.finMessages.redirect(conversation, input)
  }

  direct(conversation: string, input: AgentsDirectInput): Promise<AgentsDirected | AgentRefused> {
    return this.finMessages.direct(conversation, input)
  }

  async sendProject(caller: AgentCaller, input: AgentsSendInput, check: (conversation: string) => boolean): Promise<AgentsSendResult> {
    const sender = this.callers.apexOf(caller)
    if ("refused" in sender) return sender
    if (this.callers.bindingOf(sender)) return { refused: "access", why: "A bound run cannot delegate a project." }
    return this.messages.sendToApex(sender, input, performance.now(), check)
  }

  send(caller: AgentCaller, input: AgentsSendInput): Promise<AgentsSendResult> {
    return this.finMessages.send(caller, input)
  }

  // ── Reports (`FinReports`) ──

  report(caller: AgentCaller, input: AgentsReportInput): Promise<AgentsReportResult> {
    return this.reports.report(caller, input)
  }

  settle(caller: AgentCaller, input: AgentsSettleInput): Promise<AgentsSettleResult> {
    return this.reports.settle(caller, input)
  }

  resultNeed(conversation: string, notice: Notice): ResultNeed | undefined {
    return this.reports.resultNeed(conversation, notice)
  }

  // ── Questions and answers (`FinQuestions`) ──

  answer(caller: AgentCaller, input: AgentsAnswerInput): Promise<AgentsAnswerResult> {
    return this.questions.answer(caller, input)
  }

  respond(conversation: string, wire: AgentsRespondInput): Promise<AgentsAnswerResult> {
    return this.questions.respond(conversation, wire)
  }

  personAsk(conversation: string): { fin: ThreadId; name: string; line: string; ask: FinAsk; more: number } | undefined {
    return this.questions.personAsk(conversation)
  }

  // ── Turns' ends (`FinTurns`) ──

  finStop(conversation: string): string | undefined {
    return this.turns.finStop(conversation)
  }

  moveSettled(): void {
    this.turns.moveSettled()
  }

  // ── Waits (`FinWaits`) ──

  turnWaitLine(conversation: string): TurnWaitLine | undefined {
    return this.finWaits.turnWaitLine(conversation)
  }

  stopWaiting(conversation: string, wait: string): boolean {
    return this.finWaits.stopWaiting(conversation, wait)
  }

  admits(conversation: string, request: Pick<LiveRequest, "id" | "actor">): boolean {
    return this.finWaits.admits(conversation, request)
  }

  turnWait(caller: AgentCaller, input: TurnWaitInput): Promise<TurnWaitResult> {
    return this.finWaits.turnWait(caller, input)
  }

  waitAllowed(conversation: string, ask: string, call: string): Promise<void> {
    return this.finWaits.waitAllowed(conversation, ask, call)
  }

  waitDeclined(conversation: string, ask: string, commands: readonly string[]): Promise<void> {
    return this.finWaits.waitDeclined(conversation, ask, commands)
  }

  turnStarted(conversation: string): void {
    this.finWaits.turnStarted(conversation)
  }

  waitsDeparting(conversation: string, since: number): string[] {
    return this.finWaits.waitsDeparting(conversation, since)
  }

  waitsStayed(conversation: string, since: number): void {
    this.finWaits.waitsStayed(conversation, since)
  }

  woke(): void {
    this.finWaits.woke()
  }

  // ── Stopping (`FinEnds`) ──

  archived(conversation: string): Promise<boolean> {
    return this.ends.archived(conversation)
  }

  closed(conversation: string): void {
    this.ends.closed(conversation)
  }

  stopChild(conversation: string, child: string, stopId?: string): Promise<boolean> {
    return this.ends.stopChild(conversation, child, stopId)
  }

  stop(caller: AgentCaller, input: AgentsStopInput): Promise<AgentsStopResult> {
    return this.ends.stop(caller, input)
  }

  // ── Finished Fins (`FinClosing`) ──

  closeFinished(): Promise<string[]> {
    return this.closing.closeFinished()
  }

  keptOpenBy(child: string): string | undefined {
    return this.closing.keptOpenBy(child)
  }

  // ── Moving a Fin (`AgentMoves`) ──

  pendingAccount(conversation: string) {
    return this.moves.pendingAccount(conversation)
  }

  move(caller: AgentCaller, input: AgentsMoveInput): Promise<AgentsMoveResult> {
    return this.moves.move(caller, input)
  }

  // ── A turn's start (`FrontDoor`) ──

  isMadeApex(thread: string): boolean {
    return this.door.isMadeApex(thread)
  }

  toolRole(conversation: string): AgentToolRole | undefined {
    return this.door.toolRole(conversation)
  }

  ruleLines(conversation: string): RoleRuleLines & ApexStandingLines & { [FIN_ROUTING_LINE]?: string } {
    return this.door.ruleLines(conversation)
  }

  frontDoor(conversation: string, request: Pick<LiveRequest, "actor"> & Partial<Pick<LiveRequest, "id" | "nativeDelivery">>, includeGuidance?: boolean, whole?: boolean, forgot?: boolean, reminders?: ReminderCadence): string[] {
    return this.door.frontDoor(conversation, request, includeGuidance, whole, forgot, reminders)
  }

  compacted(conversation: string, how: "said" | "seen"): void {
    this.door.compacted(conversation, how)
  }

  keptNotes(conversation: string, binding: string) {
    return this.door.keptNotes(conversation, binding)
  }

  keptNotesAnswered(conversation: string, attempt: string): void {
    this.door.keptNotesAnswered(conversation, attempt)
  }

  // ── Reading Fins (`FinViews`) ──

  list(caller: AgentCaller, input: AgentsListInput): Promise<AgentsListResult> {
    return this.views.list(caller, input)
  }

  status(caller: AgentCaller, input: AgentsStatusInput): Promise<AgentsStatusResult> {
    return this.views.status(caller, input)
  }

  threadSpend(conversation: string): Promise<ThreadSpend | null> {
    return this.views.threadSpend(conversation)
  }

  selectReports(caller: AgentCaller, input: AgentsReadCall) {
    return this.views.selectReports(caller, input)
  }

  read(caller: AgentCaller, input: AgentsReadInput): Promise<AgentsReadResult> {
    return this.views.read(caller, input)
  }
}
