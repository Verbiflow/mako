import { hostLog, hostWarn } from "../base/host-log.js"
import { cutAccount } from "./cut-account.js"
import type { AgentsAnswered } from "../contracts/agent-tools.js"
import { errorMessage } from "../base/error-message.js"
import { STARTED_IT, type AgentRefused, type FinDelivery, type ThreadParent } from "../contracts/agents.js"
import { YOUR_LEAD } from "../contracts/children.js"
import type { FinRestarts } from "./fin-restarts.js"
import { RESTART_RETIRED_MOVE } from "../contracts/conversation-control.js"
import type { LiveRequest, LiveSnapshot } from "../contracts/live-conversations.js"
import { isMakoNote, SessionIdSchema, ThreadIdSchema, type Actor } from "../contracts/thread-identity.js"
import { continuationsSpent, continueTurnPrompt, crashedChildTurn, CUT_BY, RESTART_CHAIN, STRANDED_AFTER_MS, strandedTurn } from "../contracts/turn-continuation.js"
import type { ThreadStore } from "../threads/index.js"
import { FROM_AGENTS, fromAgent } from "./agent-wakes.js"
import { namedUuid } from "./cloud-moves.js"
import { unsettled } from "./live-transfers.js"
import type { AgentsDeps } from "./agent-deps.js"
import { cutBrief, madePaused, pausedForFin } from "./fin-requests.js"
import { type Answerer, CUT_CONTINUE, CUT_OPTIONS, CUT_STOP, cutOf, cutReportId, sameWords } from "./fin-asks.js"
import type { FinIndex } from "./fin-index.js"
import type { StartQueue } from "./start-queue.js"
import type { FinDeliveries } from "./fin-deliveries.js"
import type { FinReports } from "./fin-reports.js"

/** Whether Mako's continuation of the cut turn `cut` is still on its way: a reconnect not yet committed or failed (`unsettled`). */
function continuationUnsettled(snapshot: Pick<LiveSnapshot, "control">, cut: string): boolean {
  return snapshot.control?.transfers.some((transfer) => transfer.continues?.requestId === cut && unsettled(transfer)) ?? false
}

/** What `CutTurns` asks of the parts of the engine built on it. */
interface CutTurnsEngine {
  end(asked: ThreadParent, why: string): Promise<boolean>
}

/** What `CutTurns` is built on. */
interface CutTurnsParts {
  deps: Pick<AgentsDeps, "catalog" | "continueOn" | "exiting" | "harnessLabel" | "live">
  store: () => ThreadStore | undefined
  now: () => number
  generation: number
  stopped: () => boolean
  restarts: FinRestarts
  index: FinIndex
  queue: StartQueue
  deliveries: FinDeliveries
  reports: FinReports
  engine: CutTurnsEngine
}

/** Turns an exit, a crash or a lost process cut short: Mako's own continuation first, else its Apex is asked whether it goes on. */
export class CutTurns {
  private readonly deps: CutTurnsParts["deps"]
  private readonly store: () => ThreadStore | undefined
  private readonly now: () => number
  private readonly generation: number
  private readonly stopped: () => boolean
  private readonly restarts: FinRestarts
  private readonly index: FinIndex
  private readonly queue: StartQueue
  private readonly deliveries: FinDeliveries
  private readonly reports: FinReports
  private readonly engine: CutTurnsEngine
  /**
   * Fins' conversations whose cut turn is looked at once Mako's own continuation would have been scheduled (`watchCut`),
   * and whether that continuation was still on its way (being verified, or queued for its next try) when the look was set.
   */
  private readonly cutChecks = new Map<string, { timer: NodeJS.Timeout; continuing: boolean }>()
  /** Followed runs' cut turns an answer is continuing now (`answerCut`). */
  private readonly cutsAnswering = new Set<string>()

  constructor(parts: CutTurnsParts) {
    this.deps = parts.deps
    this.store = parts.store
    this.now = parts.now
    this.generation = parts.generation
    this.stopped = parts.stopped
    this.restarts = parts.restarts
    this.index = parts.index
    this.queue = parts.queue
    this.deliveries = parts.deliveries
    this.reports = parts.reports
    this.engine = parts.engine
  }

  /**
   * A turn a host that died cut short, continued as Mako's exit's is, under the loop guard. It enters the queue here,
   * before anything is awaited: what moved since the cut and what the transcript shows are read as it's sent
   * (`LiveDispatch`), so a Stop or a newer message meets it in its place like any message.
   */
  continueCrashed(conversation: string, who: { op?: string; apex?: string }): void {
    const snapshot = this.deps.live.snapshot(conversation)
    const crashed = snapshot && crashedChildTurn(snapshot.requests, this.now())
    if (!crashed) return
    if (snapshot?.control?.transfers.some((transfer) => transfer.continues?.requestId === crashed.id)) return
    const brief = cutBrief(who.op, crashed)
    try {
      this.deps.live.continueTurn(conversation, { requestId: namedUuid(`crashed:${crashed.id}`), reason: "host-crashed", continues: crashed.id, ...(brief ? { brief } : { since: crashed.interruption?.at ?? crashed.createdAt ?? this.now() }), actor: { kind: "service", name: "auto-continue" } })
      hostLog("agents", "resumed", { ...who, request: crashed.id, crashed: true, ...(brief && { brief: "tracked for reconciliation" }) })
    } catch (error) {
      hostWarn("agents", "a turn a crash cut short waits for Continue turn", { ...who, request: crashed.id, error: errorMessage({ error }) })
    }
  }

  /**
   * An exit pauses the messages waiting in each conversation for the person's
   * Resume, and a crash leaves the turn it cut for their Continue turn; a
   * Fin's are its Apex's, and nobody would press either. A quit's cut turn
   * the next host continues already (`LiveRestarts`).
   */
  resumePaused(edge: ThreadParent, admitted = false): void {
    const conversation = this.index.conversationOf(edge.child)
    const snapshot = conversation && this.deps.live.snapshot(conversation)
    if (!snapshot) return
    if (!admitted && (this.restarts.has(conversation) || crashedChildTurn(snapshot.requests, this.now()) || snapshot.requests.some(pausedForFin))) {
      if (this.queue.deferRestart(conversation, () => {
        const held = this.store()?.edges().of(edge.child)
        if (held?.op === edge.op && this.index.conversationOf(edge.child) === conversation) this.resumePaused(held, true)
        this.watchCut(conversation)
      }, "paused")) return
    }
    const unmoved = snapshot.control?.transfers.at(-1)
    if (unmoved?.state.kind === "failed" && unmoved.state.error === RESTART_RETIRED_MOVE)
      this.reports.keepReport(edge, { id: `report:${edge.child}:move:${unmoved.input.id}`, child: ThreadIdSchema.parse(edge.child), status: "failed", summary: `${edge.name} didn't move to ${this.deps.harnessLabel(unmoved.input.provider)}: ${RESTART_RETIRED_MOVE}`, implicit: true, ownerGeneration: this.generation, at: this.now() })
    this.continueCrashed(conversation, { op: edge.op })
    this.resumeMade(edge, conversation)
  }

  /** A Fin's messages an exit or a crash paused go on: they're its Apex's, or Mako's own notes (`makoSent`). */
  private resumeMade(edge: ThreadParent, conversation: string): void {
    const snapshot = this.deps.live.snapshot(conversation)
    if (!snapshot) return
    const binding = snapshot.control?.bindings.find((candidate) => candidate.id === snapshot.control?.activeBindingId)
    const paused = snapshot.requests.filter(pausedForFin)
    const waiting = (id: string) => this.deps.live.snapshot(conversation)?.requests.find((request) => request.id === id && madePaused(request))
    const resume = (requests: readonly LiveRequest[]) => {
      for (const { id } of requests) {
        // Read as it stands: what a Stop paused since isn't Mako's to send on.
        const request = waiting(id)
        if (!request) continue
        try {
          this.deps.live.editQueued(conversation, { requestId: request.id, expectedText: request.text, change: { kind: "resume" } })
          hostLog("agents", "resumed", { op: edge.op, request: request.id, relaunched: false })
        } catch (error) {
          hostWarn("agents", "a Fin's paused message waits for Resume", { op: edge.op, request: request.id, error: errorMessage({ error }) })
        }
      }
    }
    // Mako's notes aren't a brief: a harness that never started starts on the first message that is.
    const first = paused.find((request) => !isMakoNote(request.actor))
    if (binding?.nativeId || !first) return resume(paused)
    // Its harness never started: the exit cut its launch. It starts now, the brief its first message, and the rest wait behind it.
    const input = { id: namedUuid(`relaunch:${first.id}`), provider: snapshot.session.harness, text: first.text, attachments: first.attachments, ...(first.tuning && { tuning: first.tuning }), ...(binding?.modeId && { modeId: binding.modeId }) }
    const taken = () => {
      const row = waiting(first.id)
      if (!row) return false
      this.deps.live.editQueued(conversation, { requestId: row.id, expectedText: row.text, change: { kind: "remove" } })
      return true
    }
    void this.deps.continueOn(conversation, { kind: "words", input, ...(first.continues && { continues: first.continues }) }, first.actor, taken).then((relaunched) => {
      if (!relaunched) return
      hostLog("agents", "resumed", { op: edge.op, request: first.id, relaunched: true })
      resume(paused.filter((request) => request !== first))
    }, (error) => hostWarn("agents", "a Fin's paused message waits for Resume", { op: edge.op, request: first.id, error: errorMessage({ error }) }))
  }

  /** An exit or a crash pauses the digests and Mako's notes (`isMakoNote`) waiting for an Apex with the person's messages; they're Mako's, so they go on. */
  resumeWakes(conversation: string): void {
    for (const request of this.deps.live.snapshot(conversation)?.requests ?? []) {
      if (!madePaused(request) || ((request.actor?.kind !== "agent" || !request.text.startsWith(FROM_AGENTS)) && !request.continues?.auto && !isMakoNote(request.actor))) continue
      try {
        this.deps.live.editQueued(conversation, { requestId: request.id, expectedText: request.text, change: { kind: "resume" } })
        hostLog("agents", "resumed", { conversation, request: request.id, wake: true })
      } catch (error) {
        hostWarn("agents", "a digest an exit paused waits for Resume", { conversation, request: request.id, error: errorMessage({ error }) })
      }
    }
  }

  /**
   * A Fin's turn may have been cut short: once Mako's own continuation would
   * have been scheduled (`STRANDED_AFTER_MS`), a cut turn nothing picks up
   * becomes a question for its Apex (`reportCut`). Looked at once per cut.
   *
   * While Mako's own continuation of it is on its way (a reconnect whose native turn is still being verified, or queued
   * for its next try after a check that couldn't finish yet, `NativeVerificationPendingError`), nothing is asked: the
   * wait counts from when that continuation settled without going on. Counted from the cut, the question was once
   * written while a verification still ran past the wait, and the turn then went on: the question was dropped as
   * stale (`AgentWakes.notice`), a stored report its Apex never heard.
   *
   * Nor while this host closes to quit or update (`AgentsDeps.exiting`): it cut the turn itself and left it for the next
   * host to continue. A close that outlasted the wait once had it ask, and the next host went on with the turn. An exit
   * that's called off continues it here, so the wait counts from then.
   */
  watchCut(conversation: string): void {
    // Read from memory, or from its journal's summary: a host starting with a hundred Fins on disk read each in to learn it,
    // and the residency budget had let most go again since `resumeInSlices` read them, so each came back on the loop.
    if (this.stopped() || !this.deps.live.turnCut(conversation)) return
    const snapshot = this.deps.live.snapshot(conversation)
    const last = snapshot?.requests.filter((request) => request.status !== "queued" && request.status !== "held" && request.status !== "canceled").at(-1)
    if (!snapshot || (last?.status !== "interrupted" && last?.status !== "uncertain") || !last.interruption || last.interruption.reason === "stopped" || last.interruption.reason === "steered") return
    const continuing = continuationUnsettled(snapshot, last.id) || this.deps.exiting?.() === true
    const armed = this.cutChecks.get(conversation)
    // Armed as things stand: its wait goes on. A continuation that settled since the look was set starts the wait anew,
    // from now (a snapshot moves as it settles, `moved`); one that set out since makes the look wait for it.
    if (armed && armed.continuing === continuing) return
    if (armed) clearTimeout(armed.timer)
    const timer = setTimeout(() => {
      this.cutChecks.delete(conversation)
      // Still on its way: looked at again, so a continuation that settled without a snapshot moving is still noticed.
      if (continuing || this.deps.exiting?.()) this.watchCut(conversation)
      else this.checkCut(conversation)
    }, STRANDED_AFTER_MS)
    timer.unref()
    this.cutChecks.set(conversation, { timer, continuing })
  }

  /** Whether a conversation's cut turn is being looked at. */
  checksCut(conversation: string): boolean {
    return this.cutChecks.has(conversation)
  }

  stopCutChecks(): void {
    for (const { timer } of this.cutChecks.values()) clearTimeout(timer)
    this.cutChecks.clear()
  }

  private checkCut(conversation: string): void {
    if (this.restarts.has(conversation)) return
    const child = this.index.childOfConversation(conversation)
    const edge = child ? this.store()?.edges().of(child) : undefined
    if (!edge || edge.closedAt !== undefined || !this.deps.live.snapshot(conversation)) return
    // What Mako continues itself is continued before anyone is asked: a crash's cut whose continuation wasn't admitted
    // when this host took the Fin up (its conversation not read in yet, or refused for that moment) is asked for again
    // here, under the same request, so one admitted since changes nothing. Asked only after, the question was once
    // written for a turn that then went on, and no digest ever carried it (`current`): a stored report its Apex never
    // heard.
    this.continueCrashed(conversation, { op: edge.op })
    const snapshot = this.deps.live.snapshot(conversation)
    if (!snapshot) return
    const cut = strandedTurn(snapshot.requests)
    if (!cut) return
    // A continuation on its way through a reconnect is a transfer until it commits, not yet a request: the cut is
    // looked at again once it has settled, and the wait before the question counts from then (`watchCut`).
    if (continuationUnsettled(snapshot, cut.id)) return this.watchCut(conversation)
    this.reportCut(edge, snapshot.requests, cut)
  }

  /**
   * A Fin's cut turn nothing will continue: its Apex hears what cut it, why
   * it isn't going on, and what it had in flight, as a question it answers
   * with one call (`CUT_ANSWERS`): continue it, stop it, or its own words.
   */
  private reportCut(edge: ThreadParent, requests: readonly LiveRequest[], cut: LiveRequest): void {
    const interruption = cut.interruption!
    const why = continuationsSpent(requests, cut, this.now())
      ? `Mako continued it ${RESTART_CHAIN} times in a row and each was cut short too, so it stopped trying.`
      : interruption.reason === "signed-out"
        ? "It can go on once its harness is signed in again."
        : "Mako doesn't continue a turn cut that way on its own."
    const flight = (interruption.calls ?? []).filter((call) => call.result === "none").map((call) => call.title)
    const did = [
      flight.length ? `It had ${flight.length === 1 ? "a call" : `${flight.length} calls`} in flight: ${flight.slice(0, 4).join("; ")}${flight.length > 4 ? "; …" : ""}.` : "",
      interruption.stopped?.length ? `The cut stopped what it left running: ${interruption.stopped.slice(0, 4).join("; ")}.` : "",
    ].filter(Boolean).join(" ")
    this.reports.keepReport(edge, {
      id: cutReportId(edge.child, cut.id),
      child: ThreadIdSchema.parse(edge.child),
      status: "blocked",
      summary: `Its turn was cut short: ${CUT_BY[interruption.reason]}. ${why}${did ? ` ${did}` : ""}`,
      question: "Its turn was cut short. Continue it, give it other words, or stop it?",
      options: [...CUT_OPTIONS],
      recommended: 0,
      action: "Decide whether its cut turn goes on.",
      implicit: true,
      ownerGeneration: this.generation,
      at: this.now(),
    })
  }

  /** The cut a question its Apex passed to the person came from: the newest cut question before it, if the Fin said nothing between. */
  cutPassed(edge: ThreadParent): string | undefined {
    const reports = this.store()!.reportsOf(edge.child, 0)
    const passed = reports.at(-1)
    const before = reports.at(-2)
    return passed?.for === "person" && before ? (cutOf(edge.child, before.id) && before.id) : undefined
  }

  /** Whether an answer is continuing that cut turn now. */
  continuesCut(cut: string): boolean {
    return this.cutsAnswering.has(cut)
  }

  /**
   * The Apex's answer to a cut turn's question: continue it where it was cut
   * (a followed run's session resumed here), stop it, or give it other words
   * as its next message.
   */
  async answerCut(by: Answerer, edge: ThreadParent, op: string, cut: string, words: string): Promise<AgentsAnswered | AgentRefused> {
    const done = (delivery?: FinDelivery): AgentsAnswered => ({ child: edge.child, name: edge.name, answered: "report", ...(delivery && { delivery }) })
    const actor: Actor | undefined = by.kind === "apex" ? { kind: "agent", session: SessionIdSchema.parse(by.apex.session) } : undefined
    if (sameWords(words, CUT_STOP)) {
      await this.engine.end(edge, by.kind === "apex" ? `${STARTED_IT} stopped it after its turn was cut short` : "the person stopped it after its turn was cut short")
      return done()
    }
    if (!sameWords(words, CUT_CONTINUE)) {
      const sent = await this.deliveries.deliver(edge, namedUuid(op), actor ? `${fromAgent(YOUR_LEAD)}\n${words}` : words, [], actor, "queue")
      return "refused" in sent ? sent : done(sent.delivery)
    }
    if (cut.startsWith("run:")) {
      // Two answers at once read as one: the first takes it, and what a Stop or the engine's end did meanwhile stands.
      if (this.cutsAnswering.has(cut)) return { refused: "conflict", why: `${edge.name}'s cut turn is being continued.` }
      this.cutsAnswering.add(cut)
      try {
        const run = edge.run
        const path = run?.nativeId ? this.deps.catalog.nativePath({ harness: run.harness, nativeId: run.nativeId }) : undefined
        const ref = path ? this.deps.catalog.ref(path) : undefined
        // Since its session was last written, when it last worked: its end is only when a host found it gone.
        const written = Date.parse(ref?.updatedAt ?? "")
        const note = await cutAccount(ref?.cwd, Number.isFinite(written) ? written : run?.startedAt ?? run?.ended?.at ?? this.now(), "provider-exited", this.now())
        if (this.stopped() || this.store()?.edges().of(edge.child)?.closedAt !== undefined) return { refused: "conflict", why: `${edge.name} was stopped while its cut turn was answered.` }
        // Its session resumes here (`takeOver`), the continuation its first message.
        const sent = await this.deliveries.deliver(edge, namedUuid(op), `${continueTurnPrompt("provider-exited", "mako")}${note ? `\n\n${note}` : ""}`, [], actor, "queue")
        if ("refused" in sent) return sent
        hostLog("agents", "cut turn continued", { op: edge.op, run: true, by: by.kind })
        return done(sent.delivery)
      } finally {
        this.cutsAnswering.delete(cut)
      }
    }
    const conversation = this.index.conversationOf(edge.child)
    const request = conversation ? this.deps.live.snapshot(conversation)?.requests.find((each) => each.id === cut) : undefined
    if (!conversation || !request?.interruption) return { refused: "conflict", why: `${edge.name}'s cut turn isn't in its conversation here anymore: agents_send gives it a message.` }
    if (!strandedTurn(this.deps.live.snapshot(conversation)!.requests)) return { refused: "conflict", why: `${edge.name}'s cut turn was already picked up.` }
    const brief = cutBrief(edge.op, request)
    try {
      this.deps.live.continueTurn(conversation, { requestId: namedUuid(op), reason: request.interruption.reason, continues: cut, ...(brief ? { brief } : { since: request.interruption.at }), actor: actor ?? { kind: "service", name: "auto-continue" } })
    } catch (error) {
      return { refused: "unavailable", why: `${edge.name}'s turn couldn't be continued: ${errorMessage({ error })}` }
    }
    hostLog("agents", "cut turn continued", { op: edge.op, request: cut, by: by.kind })
    return done("turn")
  }
}
