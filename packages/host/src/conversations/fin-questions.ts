import { createHash } from "node:crypto"
import { hostLog, hostWarn } from "../base/host-log.js"
import { ANSWER_FIELDS, validDecision, type AgentsAnswered, type AgentsAnswerInput, type AgentsAnswerResult } from "../contracts/agent-tools.js"
import { isLimitAsk } from "../contracts/fin-fallback.js"
import { errorMessage } from "../base/error-message.js"
import { reportAsk, reportSubject, unwrapReviewed, decisionOn, reportRoute, STARTED_IT, FIN_WORD, type AgentCaller, type AgentRefused, type AgentsRespondInput, type FinDelivery, type ChildState, type Report, type ThreadParent, closedFinished, edgeStopped } from "../contracts/agents.js"
import { variablesCause } from "../contracts/ask-causes.js"
import { agentWords, answerText, FOCUS_MS, apexAsk, askWords, openAsk, type OpenAsk, personsApproval, personsOwn, YOUR_LEAD } from "../contracts/children.js"
import type { FinAsk, NativeAgent } from "../contracts/native-agents.js"
import type { LiveRequest } from "../contracts/live-conversations.js"
import { SessionIdSchema, ThreadIdSchema, type ThreadId } from "../contracts/thread-identity.js"
import type { KeptAnswer, ThreadStore } from "../threads/index.js"
import { type AgentWakes, fromAgent } from "./agent-wakes.js"
import { namedUuid } from "./cloud-moves.js"
import type { LimitMoves } from "./limit-moves.js"
import type { AgentsDeps, Delivered } from "./agent-deps.js"
import { handedOver, type SteerDelivered } from "./fin-requests.js"
import { type Answerer, APEX_ANSWER_MS, cutOf, nativeAsk, passedId, permissionAnswer, personOnly, personsId, sameWords } from "./fin-asks.js"
import { unknownFin } from "./fin-words.js"
import type { FinIndex } from "./fin-index.js"
import type { FinStates } from "./fin-states.js"
import type { FinRows } from "./fin-rows.js"
import type { FinCallers } from "./fin-callers.js"
import type { FinNotes } from "./fin-notes.js"
import type { StartQueue } from "./start-queue.js"
import type { PlacedFins } from "./placed-fins.js"
import type { FinDeliveries } from "./fin-deliveries.js"
import type { FinReports } from "./fin-reports.js"

/** At most this long `personAsk` answers from its kept walk of a tree, should a change reach it no other way. */
const ASKS_KEPT_MS = 1_000

/** Naming the ask matters. Only an exact label on an explicit ask can satisfy a dependency. */
function decisionFingerprint(child: string, input: Pick<AgentsAnswerInput, "answer" | "ask" | "allow" | "person">): string {
  return createHash("sha256").update(JSON.stringify([child, input.ask, input.answer?.trim(), input.allow, input.person])).digest("hex")
}

const uncertainDecision: AgentRefused = { refused: "unavailable", why: "This answer is in progress or its outcome is unknown. Check agents_read before taking any further action. Do not resend it." }
const changedDecision: AgentRefused = { refused: "conflict", why: "This answer key already names another decision. Check agents_read for the current ask before making a new decision with a new clientKey." }

/** A wait in words: "a minute", "2 minutes", "30 seconds". */
function waitWords(ms: number): string {
  if (ms >= 60_000) {
    const minutes = Math.round(ms / 60_000)
    return minutes === 1 ? "a minute" : `${minutes} minutes`
  }
  const seconds = Math.max(1, Math.round(ms / 1000))
  return seconds === 1 ? "a second" : `${seconds} seconds`
}

/** What `FinQuestions` asks of the parts of the engine built on it. */
interface FinQuestionsEngine {
  cutPassed(edge: ThreadParent): string | undefined
  answerCut(by: Answerer, edge: ThreadParent, op: string, cut: string, words: string): Promise<AgentsAnswered | AgentRefused>
}

/** What `FinQuestions` is built on. */
interface FinQuestionsParts {
  deps: Pick<AgentsDeps, "apexAnswerMs" | "archived" | "focusMs" | "live">
  store: () => ThreadStore | undefined
  now: () => number
  later: (ms: number, run: () => void) => () => void
  generation: number
  stopped: () => boolean
  wakes: AgentWakes
  limitMoves: LimitMoves
  index: FinIndex
  states: FinStates
  rows: FinRows
  callers: FinCallers
  notes: FinNotes
  queue: StartQueue
  placed: PlacedFins
  deliveries: FinDeliveries
  reports: FinReports
  engine: FinQuestionsEngine
}

/**
 * What a Fin asks and who answers: the route of each question to its Apex or the person, the time an Apex has before the
 * person is asked too, and each answer kept once and carried to its Fin.
 */
export class FinQuestions {
  private readonly deps: FinQuestionsParts["deps"]
  private readonly store: () => ThreadStore | undefined
  private readonly now: () => number
  private readonly later: (ms: number, run: () => void) => () => void
  private readonly generation: number
  private readonly stopped: () => boolean
  private readonly wakes: AgentWakes
  private readonly limitMoves: LimitMoves
  private readonly index: FinIndex
  private readonly states: FinStates
  private readonly rows: FinRows
  private readonly callers: FinCallers
  private readonly notes: FinNotes
  private readonly queue: StartQueue
  private readonly placed: PlacedFins
  private readonly deliveries: FinDeliveries
  private readonly reports: FinReports
  private readonly engine: FinQuestionsEngine
  /**
   * `personAsk`'s walk of a Thread's tree, kept while what it read stands: the edges, the reports and answers kept
   * (`ThreadStore.asksStamp`), and what each Fin beneath it asks, whose change drops the walks above that Fin alone
   * (`asksMoved`). `ASKS_KEPT_MS` bounds what none of those says (a Thread archived, an ask passed on by a timer).
   */
  private readonly asksKept = new Map<string, { edges: ReturnType<ThreadStore["edges"]>; reports: string; at: number; found: ReturnType<FinQuestions["personAsk"]> }>()
  /** The decision a blocked Fin's Apex was told of, by Fin: told once per question. */
  private readonly asked = new Map<string, string>()
  /** By Fin, the ask its Apex didn't answer in time, now the person's too, and why in the person's words. */
  private readonly escalated = new Map<string, { line: string; why: string }>()
  /** By Fin, what cancels the timer that asks the person once its Apex has left its ask unanswered for `APEX_ANSWER_MS`. */
  private readonly unanswered = new Map<string, () => void>()
  /**
   * By Fin, the done report whose decision its Apex has `APEX_ANSWER_MS` to make once it has heard it, whether it has
   * (`heard`), and what cancels its timer.
   */
  private readonly undecided = new Map<string, { report: string; heard: boolean; cancel: () => void }>()
  /** By operation, an answer to a report's question on its way to its Fin: a repeat of it waits for it, and gets its result. */
  private readonly inflight = new Map<string, Promise<AgentsAnswered | AgentRefused>>()
  /** What each `agents_answer` key did, so a retry answers the same. */
  private readonly answers = new Map<string, { result: AgentsAnswered; fingerprint?: string }>()
  readonly answerCounts = { apex: 0, passed: 0, refused: 0, person: 0 }

  constructor(parts: FinQuestionsParts) {
    this.deps = parts.deps
    this.store = parts.store
    this.now = parts.now
    this.later = parts.later
    this.generation = parts.generation
    this.stopped = parts.stopped
    this.wakes = parts.wakes
    this.limitMoves = parts.limitMoves
    this.index = parts.index
    this.states = parts.states
    this.rows = parts.rows
    this.callers = parts.callers
    this.notes = parts.notes
    this.queue = parts.queue
    this.placed = parts.placed
    this.deliveries = parts.deliveries
    this.reports = parts.reports
    this.engine = parts.engine
  }

  /**
   * An Apex answers what one of its Fins waits on, within its own access: the
   * person's access mode is the grant, so an Apex on full access answers its
   * Fins' approvals as the person would, and one on any mode answers their
   * questions, which grant nothing. Or it leaves the ask to the person.
   */
  async answer(caller: AgentCaller, input: AgentsAnswerInput): Promise<AgentsAnswerResult> {
    const began = performance.now()
    const apex = this.callers.apexOf(caller)
    if ("refused" in apex) return apex
    if (!validDecision(input)) return { refused: "conflict", why: ANSWER_FIELDS }
    // A surviving supervisor may answer only the retained, public decision it inherited. It cannot
    // approve a tool, address a helper by a possibly repeated name, or redirect its work.
    const direct = this.callers.resolve(apex, input.to, false)
    const edge = direct ?? this.store()!.edges().of(input.to)
    if (!edge) return unknownFin(input.to)
    const op = `answer:${apex.session}:${input.clientKey}`
    if (!direct) {
      const route = this.decisionRoute(edge)
      if (apex.away || !input.ask || input.allow !== undefined || input.person || route === edge ||
        route.parent !== apex.thread || !apex.conversation || this.index.frontOf(route.parent, route.parentSession) !== apex.conversation ||
        (!this.leadQuestions(edge).some(report => report.id === input.ask) && this.store()!.answerOf(input.ask)?.op !== op))
        return unknownFin(input.to)
    }
    const fingerprint = decisionFingerprint(edge.child, input)
    const repeat = this.repeatOf(edge, op, input.ask, fingerprint)
    if (repeat) return repeat
    if (edge.placed && !edge.placed.routed && (input.ask !== undefined || this.pendingReports(edge).length > 1)) return { refused: "unsupported", why: "Exact report-ask selection for a placed Fin needs a verified receiver capability; this host does not negotiate it. Answer that specific ID on the Fin's owning device." }
    const store = this.store()!
    const prior = store.decisionByOp(op)
    if (prior) {
      if (prior.fingerprint !== fingerprint) return changedDecision
      return prior.receipt ? { ...prior.receipt, deduped: true } : uncertainDecision
    }
    let reserved = false
    const reserve = () => {
      reserved = store.reserveDecision(op, fingerprint)
      return reserved
    }
    if (edge.placed && !reserve()) return uncertainDecision
    const asked = edge.placed ? this.pendingReports(edge).find((report) => input.ask === undefined || report.id === input.ask) : undefined
    // A Fin placed elsewhere is answered by its device, which holds its question and the claim on it.
    const touched = edge.placed ? await this.placed.touchPlaced<AgentsAnswered>(apex, edge, "mako:agents-answer", { ...input, to: edge.child }, "answer") : undefined
    if (direct && !touched && input.person !== true) this.placed.toldBy(apex, edge, true)
    const answered = touched ? touched.answer : await this.answerOnce({ kind: "apex", apex }, edge, op, input, { fingerprint, reserve })
    if (reserved) {
      if (!("refused" in answered)) store.finishDecision(op, answered)
      else if (answered.refused !== "unavailable" && !("lost" in answered && answered.lost)) store.finishDecision(op)
    }
    // Its answer is what its Fin goes on with. One whose outcome isn't known counts as at work until its device says.
    if (touched && ("refused" in answered ? "lost" in answered && answered.lost === true : answered.answered !== "person")) {
      const kept = this.store()!.keepPlaced(edge.child, { working: true, epoch: touched.epoch, stop: undefined })
      this.rows.forget(edge.parent)
      if (kept) this.rows.childMoved(kept, false)
    }
    if (direct && !touched && !("refused" in answered)) this.placed.heardFrom(apex, edge)
    if (touched && !("refused" in answered) && !answered.deduped && answered.answered === "report" && asked?.question && input.answer) this.notes.noteAnswer(edge, asked.question, input.answer, "lead")
    const ms = Math.round(performance.now() - began)
    if ("refused" in answered) {
      if (answered.refused === "access") this.answerCounts.refused += 1
      hostLog("agents", "answer refused", { op, child: edge.child, refused: answered.refused, ms })
      return { refused: answered.refused, why: answered.why }
    }
    if (edge.placed?.routed && answered.answered === "report" && answered.ask && answered.child === edge.child) {
      const report = this.pendingReports(edge).find((item) => item.id === answered.ask)
      if (report) this.reports.setAside(edge, [report], "message", { by: "lead", after: op })
    }
    if (!reserved) this.answers.set(op, { result: answered, fingerprint })
    if (!answered.deduped) this.answerCounts[answered.answered === "person" ? "passed" : "apex"] += 1
    hostLog("agents", "answer", { op, child: edge.child, answered: answered.answered, ...(answered.delivery && { delivery: answered.delivery }), ms })
    return answered
  }

  /**
   * The person answering one of an Apex's Fins from the Apex's Thread, on any
   * device: theirs to answer whatever the Apex's access, as its own Thread's
   * ask would be, and as their own words.
   */
  async respond(conversation: string, wire: AgentsRespondInput): Promise<AgentsAnswerResult> {
    const input = unwrapReviewed(wire)
    const began = performance.now()
    const placed = this.store()?.journalPlacement(conversation)
    if (!placed) return { refused: "unavailable", why: "That conversation isn't a Thread here." }
    if (this.store()?.execution(placed.session)?.state !== "here")
      return { refused: "conflict", why: "Answer where this Thread now runs." }
    if (input.staged && (isLimitAsk(input.ask) || input.allow !== undefined))
      return { refused: "conflict", why: "Answer this request separately." }
    // A limit's notice answers nothing: it goes no further than the person having seen it.
    if (isLimitAsk(input.ask)) {
      const root = this.index.rootOf(placed.thread)
      if (!this.store()!.seeLimitNotice(root, input.ask)) return { refused: "conflict", why: "That notice has passed." }
      const edge = this.store()!.edges().of(input.fin)
      this.limitMoves.noticeChanged(edge)
      return { answered: "person", child: input.fin, name: edge?.name ?? "Usage" }
    }
    const edge = this.callers.resolve({ session: placed.session, thread: placed.thread, conversation }, input.fin, true)
    if (!edge) return unknownFin(input.fin)
    const op = `respond:${input.request}`
    const repeat = this.repeatOf(edge, op, input.ask)
    if (repeat) return repeat
    if (edge.placed && this.store()!.reportsOf(edge.child).some((report) => report.retainsQuestion && report.id === input.ask)) return { refused: "unsupported", why: "Exact report-ask selection for a placed Fin needs a verified receiver capability. Answer that specific ID on the Fin's owning device." }
    // History allows late replies. A staged answer is different: the reviewed question must still be live.
    if (input.staged && (edge.child !== input.fin || edge.parent !== placed.thread ||
      !this.pendingReports(edge).some(report => report.id === input.ask && report.retainsQuestion &&
        (this.reports.askOn(edge, report) === "person" || this.decisionRoute(edge).parent !== edge.parent))))
      return { refused: "conflict", why: "This question has changed or closed. Check the current questions before answering." }
    const ask = this.openQuestion(edge, input.ask)?.ask
    if (input.staged && ask?.kind !== "report") return { refused: "conflict", why: "Answer this request separately." }
    const picked = input.option === undefined ? undefined : ask?.options?.[input.option]?.label
    const answered: AgentsAnswerResult = !ask || ask.id !== input.ask
      ? { refused: "conflict", why: this.store()!.answerOf(input.ask)?.child === edge.child ? `${edge.name} no longer waits on that: it was answered.` : `${edge.name} no longer waits on that question.` }
      : input.option !== undefined && !picked
        ? { refused: "conflict", why: `That isn't one of ${edge.name}'s options.` }
        : await this.answerOnce({ kind: "person", selected: picked }, edge, op, { ask: input.ask, ...((picked ?? input.answer) && { answer: picked ?? input.answer }), ...(input.allow !== undefined && { allow: input.allow }) })
    const ms = Math.round(performance.now() - began)
    if ("refused" in answered) {
      hostLog("agents", "respond refused", { op, child: edge.child, refused: answered.refused, ms })
      return answered
    }
    this.answers.set(op, { result: answered })
    if (!answered.deduped) this.answerCounts.person += 1
    hostLog("agents", "respond", { op, child: edge.child, answered: answered.answered, ...(answered.delivery && { delivery: answered.delivery }), ms })
    return answered
  }

  /**
   * What the person's row for `conversation` waits on of its Fins: the first
   * ask anywhere under its Thread that is theirs, a done Fin's decision too,
   * and how many more wait behind it. Only the Session they last wrote in
   * says it.
   */
  personAsk(conversation: string): { fin: ThreadId; name: string; line: string; ask: FinAsk; more: number } | undefined {
    const store = this.store()
    const placed = store?.journalPlacement(conversation)
    if (!store || !placed || !store.edges().children(placed.thread).length) return undefined
    if (this.index.frontOf(placed.thread, placed.session) !== conversation) return undefined
    // A limit's notice asks nothing of the person: what moved is a line of the transcript, and what waits for the reset
    // goes on by itself, with the next place a press away. The same skip as the renderer's `personAsks`/`finAskLine`.
    return this.treeAsk(store, placed.thread)
  }

  /** The first of the person's asks under `thread`, a Fin's own, and how many more: `walkAsks`, kept while its tree stands. */
  private treeAsk(store: ThreadStore, thread: string): ReturnType<FinQuestions["personAsk"]> {
    // Asked on every batch of the Apex's conversation and every report of its row: the walk of its tree is kept until
    // an edge, a report or an answer changes or a Fin beneath it asks something else. Worked out afresh each time, with
    // 57 Fins it held the loop 0.3-0.6 s a batch; dropped at every Fin's every batch, 17% of the thread with 30 at work.
    const edges = store.edges()
    const reports = store.asksStamp()
    const kept = this.asksKept.get(thread)
    if (kept && kept.edges === edges && kept.reports === reports && this.now() - kept.at < ASKS_KEPT_MS) return kept.found
    const found = this.walkAsks(store, thread)
    this.asksKept.set(thread, { edges, reports, at: this.now(), found })
    return found
  }

  /** What `edge`'s Fin asks now, as `walkAsks` reads it of its state and its conversation: the same words, the same walk. */
  askKey(edge: ThreadParent, state: ChildState = this.states.stateOf(edge)): string {
    const open = openAsk(state)
    if (!open) return ""
    const conversation = open.ask && open.ask.kind !== "report" ? this.states.askingConversation(edge.child) : undefined
    return JSON.stringify([open, conversation && this.states.personWaiting(conversation)?.line])
  }

  /** What `edge`'s Fin asks changed: the walks of every Thread above it are made again. With no edge, every walk is. */
  asksMoved(edge: ThreadParent | undefined): void {
    if (!edge) return this.asksKept.clear()
    const edges = this.store()?.edges()
    for (let thread: string | undefined = edge.parent, depth = 0; thread !== undefined && depth < 64; depth += 1) {
      this.asksKept.delete(thread)
      thread = edges?.of(thread)?.parent
    }
  }

  private walkAsks(store: ThreadStore, top: string): ReturnType<FinQuestions["personAsk"]> {
    const asks: { edge: ThreadParent; question: string; ask: FinAsk }[] = []
    const look = (thread: string, depth: number) => {
      for (const edge of store.edges().children(thread)) {
        // One closed as finished asks nothing (`closeFinished`), and has no open Fin beneath it (`reopen`): its state and
        // its reports aren't read for every look at its Apex's row.
        if (closedFinished(edge)) continue
        const open = openAsk(this.states.stateOf(edge))
        if (open && open.on !== "lead" && open.ask) asks.push({ edge, question: askWords(open), ask: open.ask })
        for (const question of this.otherPersonQuestions(edge, open)) asks.push({ edge, question: askWords(question), ask: question.ask })
        if (depth < 64) look(edge.child, depth + 1)
      }
    }
    look(top, 0)
    const first = asks[0]
    if (!first) return undefined
    // A harness's own ask in its words; the reason it's the person's is the Agents panel's to say.
    const finConversation = first.ask.kind === "report" ? undefined : this.states.askingConversation(first.edge.child)
    const line = (finConversation && this.states.personWaiting(finConversation)?.line) || first.question
    return { fin: first.edge.child, name: first.edge.name, line, ask: first.ask, more: asks.length - 1 }
  }

  /** Follow only local, finished supervisors. The source edge and the question never change owners in storage. */
  decisionRoute(edge: ThreadParent): ThreadParent {
    if (edge.placed || edge.remote || edge.run) return edge
    let route = edge
    for (let depth = 0; depth < 64; depth++) {
      const supervisor = this.store()!.edges().of(route.parent)
      if (!supervisor || supervisor.remote || supervisor.placed || supervisor.run) break
      const result = this.index.latest.get(route.parent)
      if (supervisor.closedAt === undefined) {
        if (result?.status !== "done" && result?.status !== "failed") break
        // A previous turn's result cannot pass a new turn's decisions up the tree.
        const conversation = this.index.conversationOf(supervisor.child)
        const running = conversation && this.deps.live.held(conversation)?.requests.find(request => request.status === "dispatching")
        if (running && (running.dispatchedAt ?? running.createdAt ?? 0) > result.at) break
      }
      route = supervisor
    }
    return route
  }

  leadQuestions(edge: ThreadParent): readonly Report[] {
    return this.pendingReports(edge).filter(report => report.retainsQuestion && this.reports.askOn(edge, report) === "lead")
  }

  /** An earlier question can still need the person while this Fin works or asks something else. */
  otherPersonQuestions(edge: ThreadParent, current: OpenAsk | undefined): NonNullable<NonNullable<NativeAgent["child"]>["questions"]> {
    return this.pendingReports(edge).flatMap((report) =>
      report.retainsQuestion && report.id !== current?.ask?.id &&
        (this.reports.askOn(edge, report) === "person" || this.decisionRoute(edge) !== edge)
        ? [{ question: report.question!, ask: reportAsk(report), ...(report.status === "done" && { done: true as const }) }]
        : [])
  }

  /** A Fin that asks and works on is still asking. Its answer reaches it as a message. */
  pendingReports(edge: ThreadParent): readonly Report[] {
    // A stop sets aside what its Fin asked (`end`); one stopped by a build before this hides it here all the same. One
    // closed as finished had nothing open as it closed, and anything asked of it since is as open as on any Fin: its
    // answer reaches it and opens it again.
    if (edgeStopped(edge)) return []
    const conversation = this.index.conversationOf(edge.child)
    if (conversation && this.deps.archived?.(conversation)) return []
    return this.store()!.openReportAsks(edge.child)
  }

  private openQuestion(edge: ThreadParent, id?: string): OpenAsk | undefined {
    if (id !== undefined && this.store()!.questionSuperseded(edge.child, id)) return undefined
    // One set aside is still answered by its exact ID, from its Fin's history: the answer goes to the Fin as a message.
    const aside = id !== undefined ? this.store()!.asideOf(id) : undefined
    if (aside && aside.child === edge.child && !this.store()!.answerOf(id!)) {
      const report = aside.asked.kind === "report" ? this.store()!.reportsOf(edge.child).find((each) => each.id === id) : undefined
      return { question: aside.question, on: aside.person ? "person" : "lead", ask: aside.asked, ...(report?.status === "done" && { done: true as const }) }
    }
    const open = openAsk(this.states.stateOf(edge))
    if (open?.ask?.kind !== "report" && open && (id === undefined || open.ask?.id === id)) return open
    if (id !== undefined && open?.ask?.id === id && !this.store()!.answerOf(id)) return open
    const reports = this.pendingReports(edge)
    const selected = id !== undefined ? reports.find((report) => report.id === id) : reports.length === 1 ? reports[0] : undefined
    if (selected) return { question: selected.question!, on: decisionOn(edge.asked, selected), ask: reportAsk(selected), ...(selected.status === "done" && { done: true as const }) }
    if (id !== undefined || reports.length > 1) return undefined
    if (open && (!open.ask || !this.store()!.answerOf(open.ask.id))) return open
    const latest = this.index.latest.get(edge.child)
    if (!latest || (latest.status !== "blocked" && latest.status !== "needs-input") || edge.closedAt !== undefined) return undefined
    const ask = reportAsk(latest)
    if (this.index.answersHeld.get(edge.child)?.ask === ask.id) return undefined
    return { question: latest.question ?? "It asks for a decision.", on: "lead", ask }
  }

  /** A message that answers what a Fin's last report waits on: the person's reply, or its Apex's to a question from before retained ones. */
  answeredByMessage(edge: ThreadParent, { id: request, text, actor }: LiveRequest | SteerDelivered, delivery: FinDelivery): void {
    const latest = this.index.latest.get(edge.child)
    if (!latest || (latest.status !== "blocked" && latest.status !== "needs-input")) return
    // An agent's unlinked message is not an answer to a retained question: it sets it aside (`asideByMessage`). The
    // person's direct-reply contract stays.
    if (latest.retainsQuestion && actor?.kind === "agent") return
    const store = this.store()!
    const ask = reportAsk(latest).id
    if (store.asideOf(ask)) return
    const delivered = { at: this.now(), delivery }
    const held = this.index.answersHeld.get(edge.child)
    if (held?.ask === ask) {
      // An unrelated message cannot acknowledge a selected option still being delivered.
      if (held.request === request || held.delivered || held.choice !== undefined) return
      store.markAnswerDelivered(ask, delivered)
      this.index.answerTaken(edge.child, { ...held, delivered })
      return this.rows.childMoved(edge, false)
    }
    // An Apex's message answers only what reached it: one that crossed the question is just a message, and the question goes on.
    if (actor?.kind === "agent" && !this.reachedApex(edge, latest)) return hostLog("agents", "a message crossed a question its Apex hasn't heard", { op: edge.op, ask, request })
    const claim = store.claimAnswer({ ask, child: ThreadIdSchema.parse(edge.child), op: request, by: actor?.kind === "agent" ? "lead" : "person", answer: (agentWords(text)?.body ?? text).slice(0, 400), request, text, ...(actor?.kind === "agent" && { actor }), at: this.now() })
    if (!claim.claimed) return
    store.markAnswerDelivered(ask, delivered)
    this.index.answerTaken(edge.child, { ...claim.answer, delivered })
    this.rows.childMoved(edge, false)
  }

  /**
   * A message from its Apex or the person that isn't an answer reached a Fin: it goes on from here, so each question
   * it had open that the sender could have seen is set aside, out of Needs you and the Inbox and into its history
   * (`AskAside`). Its Apex acting by message instead of `agents_answer` is the usual case. Its Apex's message sets
   * aside only what reached it, and a message written before a question was asked leaves that one open: neither
   * sender could have meant to go past it. Another agent's message (a sibling's) leaves them open, for the Fin's own
   * newer report to settle.
   */
  asideByMessage(edge: ThreadParent, input: LiveRequest | SteerDelivered): void {
    const store = this.store()!
    const lead = input.actor?.kind === "agent" ? store.sessionPlacement(input.actor.session)?.thread === edge.parent : false
    if (input.actor?.kind === "agent" && !lead) return
    // An `agents_send` closes what its receipt and its note named, no more and no fewer, whatever its Apex heard since.
    const named = this.deliveries.takeCloses(input.id)
    const written = "createdAt" in input ? input.createdAt : undefined
    const open = store.openReportAsks(edge.child).filter((report) => named
      ? named.includes(report.id)
      : (written === undefined || report.at <= written) && (!lead || this.reachedApex(edge, report)))
    this.reports.setAside(edge, open, "message", { by: lead ? "lead" : "person", after: input.id })
  }

  /**
   * Whether a Fin's report has reached its Apex. A digest carrying it reached it once it was handed over: being sent
   * isn't being heard. One no digest carries took another way, so the store's receipt says, unless a steer still has it.
   */
  reachedApex(edge: ThreadParent, report: Report): boolean {
    const apex = this.index.frontOf(edge.parent, edge.parentSession)
    const id = `notice:${edge.child}:${report.id}`
    if (apex && this.wakes.steered(id)) return false
    const requests = apex ? this.deps.live.snapshot(apex)?.requests ?? [] : []
    const carriers = requests.filter((request) => (request.status !== "canceled" || request.joinedInto !== undefined) && request.digest?.notices.some((notice) => notice.id === id))
    // One folded into another turn reached it when that turn was handed over.
    const went = (request: LiveRequest): boolean => handedOver(request.joinedInto === undefined ? request : requests.find((each) => each.id === request.joinedInto) ?? request)
    return carriers.length ? carriers.some(went) : this.store()?.reportDeliveredAt(report.id) !== undefined
  }

  private async answerOnce(by: Answerer, edge: ThreadParent, op: string, input: Pick<AgentsAnswerInput, "answer" | "allow" | "person" | "ask">, decision?: { fingerprint: string; reserve: () => boolean }): Promise<AgentsAnswered | AgentRefused> {
    const open = this.openQuestion(edge, input.ask)
    if (!open?.ask) {
      const reports = this.pendingReports(edge)
      const waiting = reports.length ? reports.slice(0, 8).map(report => report.id) : [this.openQuestion(edge)?.ask?.id].filter(id => id !== undefined)
      const why = !input.ask && reports.length > 1 ? "has several pending report questions"
        : input.ask !== undefined ? "has no open question with that ID" : "has no open question or approval"
      const review = `Check agents_read ${JSON.stringify({ child: edge.child })}.`
      return { refused: "conflict", why: `${edge.name} ${why}. ${waiting.length ? `It waits on ${waiting.join(" and ")}: verify the question before using its exact ID as ask. ` : ""}${review} A message with agents_send can close other questions.` }
    }
    const { ask } = open
    const done = (answered: AgentsAnswered["answered"], delivery?: FinDelivery): AgentsAnswered => ({ child: edge.child, name: edge.name, answered, ...(ask.kind === "report" && { ask: ask.id }), ...(delivery && { delivery }) })
    const source = ask.kind === "report" ? this.store()!.reportsOf(edge.child).find((report) => report.id === ask.id) : undefined
    if (by.kind === "apex" && open.done && source?.decides === "person")
      return { refused: "conflict", why: `${edge.name} left that decision to the person, who answers it from their Inbox: don't answer it.` }
    if (input.person) {
      if (decision && !decision.reserve()) return uncertainDecision
      this.passToPerson(edge, ask, open.question)
      return done("person")
    }
    if (ask.kind === "report") {
      const words = input.answer?.trim()
      if (!words) return { refused: "conflict", why: "Its question needs an answer: one of its options by its label, or your own words." }
      const cut = cutOf(edge.child, this.index.latest.get(edge.child)?.id === ask.id && source?.for === "person" ? this.engine.cutPassed(edge) ?? ask.id : ask.id)
      if (cut) {
        if (decision && !decision.reserve()) return uncertainDecision
        return this.engine.answerCut(by, edge, op, cut, words)
      }
      const picked = ask.options?.find((option) => sameWords(option.label, words))
      const actor = by.kind === "apex" ? { kind: "agent" as const, session: SessionIdSchema.parse(by.apex.session) } : undefined
      // Echo the receipt's opaque reference. A client key or an arbitrary artifact label can contain instructions.
      const subject = source && reportSubject(source)
      const sender = by.kind === "apex" && by.apex.thread !== edge.parent ? `Thread ${by.apex.thread}, answering the retained question` : YOUR_LEAD
      const text = answerText(open.question, picked?.label ?? words) + `\nQuestion reference: ${namedUuid(ask.id)}${subject ? ` · ${subject}` : ""}`
      // Kept before any await, so of two answers at once (its Apex's and the person's, or either twice) one takes the
      // question, and a host that stops before its delivery still holds it answered and sends it once on its start.
      const fingerprint = decision?.fingerprint
      const claim = this.store()!.claimAnswer({
        fingerprint,
        ask: ask.id, child: ThreadIdSchema.parse(edge.child), op, by: by.kind === "apex" ? "lead" : "person", answer: (picked?.label ?? words).slice(0, 400),
        // The desk sends an option index. The Apex selects by the exact label on a named question.
        ...(picked && (by.kind === "person" ? by.selected === picked.label : input.ask === ask.id && words === picked.label) && { choice: picked.label }),
        request: namedUuid(op), text: actor ? `${fromAgent(sender)}\n${text}` : text, ...(actor && { actor }), at: this.now(),
      })
      if (!claim.claimed) {
        if (claim.answer.op !== op) return { refused: "conflict", why: `${edge.name} no longer waits on that: it was answered.` }
        return claim.answer.fingerprint === fingerprint ? this.keptAnswered(edge, claim.answer) : changedDecision
      }
      if (!source?.implicit) this.notes.noteAnswer(edge, open.question, picked?.label ?? words, by.kind === "apex" ? "lead" : "person")
      const settled = this.sendAnswer(edge, claim.answer, true)
      this.inflight.set(op, settled)
      this.untilSettled(op, settled)
      return settled
    }
    const tier = by.kind === "apex" ? this.states.tierOf(by.apex) : "full"
    if (ask.kind === "approval" && tier !== "full")
      return { refused: "access", why: `${edge.name}'s approval is the person's: this Thread is on ${tier}, and only a Thread on full access answers its ${FIN_WORD}s' approvals. Leave it to them with person: true.` }
    const conversation = this.states.answeringConversation(edge.child, ask.id)
    const pending = conversation ? this.deps.live.pendingAsk(conversation) : undefined
    if (!conversation || !pending || pending.request !== ask.id) return { refused: "conflict", why: `${edge.name} no longer waits on that: it was answered.` }
    if (by.kind === "apex" && pending.personOnly)
      return { refused: "access", why: `${edge.name} asked for what only the person gives (a change they approve where it's shown, or a value they type), from their Inbox. Leave it to them with person: true.` }
    if (pending.gone) return { refused: "unavailable", why: `${edge.name}'s harness exited while it waited, so no answer reaches it: agents_send gives it a message to go on.` }
    const response = permissionAnswer(pending, input)
    if ("refused" in response) return response
    if (decision && !decision.reserve()) return uncertainDecision
    try {
      await this.deps.live.permission(conversation, pending.request, response)
    } catch {
      return uncertainDecision
    }
    return done(ask.kind)
  }

  /**
   * A repeat of an answer to a report's question, by its operation: the one still on its way waits for it, and one the
   * store kept, delivered or not, is that answer. Undefined for an operation that answered nothing yet.
   */
  private repeatOf(edge: ThreadParent, op: string, ask?: string, fingerprint?: string): Promise<AgentsAnswerResult> | AgentsAnswerResult | undefined {
    const receipt = this.answers.get(op)
    const kept = receipt?.result ?? this.store()?.answerByOp(op)
    if (!kept) return undefined
    if (kept.child !== edge.child || (ask && kept.ask && ask !== kept.ask) ||
      fingerprint !== ("answered" in kept ? receipt?.fingerprint : kept.fingerprint)) return changedDecision
    return "answered" in kept ? { ...kept, deduped: true } : this.keptAnswered(edge, kept)
  }

  /** Forgets an answer in flight once it settles, however it settles: its caller hears a failure, nothing else does. */
  private untilSettled(op: string, settled: Promise<AgentsAnswered | AgentRefused>): void {
    const forget = () => {
      if (this.inflight.get(op) === settled) this.inflight.delete(op)
    }
    settled.then(forget, (error: Error) => {
      forget()
      hostWarn("agents", "an answer didn't settle", { op, error: errorMessage({ error }) })
    })
  }

  private keptAnswered(edge: ThreadParent, kept: KeptAnswer): Promise<AgentsAnswered | AgentRefused> | AgentsAnswered {
    const flight = this.inflight.get(kept.op)
    if (flight) return flight.then((answered) => ("refused" in answered ? answered : { ...answered, deduped: true }))
    return { child: edge.child, name: edge.name, answered: "report", ask: kept.ask, ...(kept.delivered && { delivery: kept.delivered.delivery }), deduped: true }
  }

  /** An answer kept and not delivered when the last host stopped goes once, under the request it was kept with. */
  resumeAnswers(store: ThreadStore, edges: ReturnType<ThreadStore["edges"]>): void {
    for (const kept of store.undeliveredAnswers()) {
      const edge = edges.of(kept.child)
      // Kept for a stopped Fin, it waits for its resume; one closed as finished takes it, and opens again.
      if (!edge || edgeStopped(edge) || this.inflight.has(kept.op)) continue
      const settled = this.sendAnswer(edge, kept, false)
      this.inflight.set(kept.op, settled)
      this.untilSettled(kept.op, settled)
    }
  }

  /**
   * Carries an answer the store kept to its Fin under the request it was kept with, so a delivery already made is found
   * and not made again (`deliver`), and marks it delivered. One just given that doesn't reach it (`release`) lets go of
   * the question for another answer; one a starting host sends again stays kept for the next start.
   */
  private async sendAnswer(edge: ThreadParent, kept: KeptAnswer, release: boolean): Promise<AgentsAnswered | AgentRefused> {
    const store = this.store()!
    this.index.answerTaken(edge.child, kept)
    this.rows.childMoved(edge, false)
    let sent: Delivered | AgentRefused
    try {
      sent = await this.deliveries.deliver(edge, kept.request, kept.text, [], kept.actor, "steer", false, { preserveQuestions: true })
    } catch (error) {
      sent = { refused: "unavailable", why: `${edge.name} didn't get the answer: ${errorMessage({ error })}` }
    }
    if ("refused" in sent) {
      if (!release) {
        hostWarn("agents", "a kept answer didn't reach its Fin; the next start sends it", { op: edge.op, ask: kept.ask, refused: sent.refused })
        return sent
      }
      store.releaseAnswer(kept.ask, kept.op)
      this.index.answerTaken(edge.child, store.latestAnswers().get(edge.child))
      this.rows.childMoved(edge, false)
      return sent
    }
    // The claim prevents a second answer. An unknown outcome cannot satisfy a dependency.
    if (sent.continuity === "uncertain") return { refused: "unavailable", why: sent.hears }
    const delivered = { at: this.now(), delivery: sent.delivery }
    try {
      store.markAnswerDelivered(kept.ask, delivered)
    } catch (error) {
      // It reached the Fin: the claim stays pending, and the next start finds that delivery under its request and stamps it.
      hostWarn("agents", "an answer's delivery couldn't be kept; the next start finds it and keeps it", { op: edge.op, ask: kept.ask, error: errorMessage({ error }) })
      return { child: edge.child, name: edge.name, answered: "report", ask: kept.ask, delivery: sent.delivery }
    }
    if (this.index.answersHeld.get(edge.child)?.ask === kept.ask) this.index.answerTaken(edge.child, { ...kept, delivered })
    this.queue.recheckEvidence(edge.child)
    hostLog("agents", "answer delivered", { op: edge.op, ask: kept.ask, by: kept.by, delivery: sent.delivery, ...(!release && { resent: true }), ...(sent.deduped && { deduped: true }) })
    return { child: edge.child, name: edge.name, answered: "report", ask: kept.ask, delivery: sent.delivery }
  }

  /**
   * The Apex leaves a Fin's ask to the person: a report on the Fin that no Apex hears, with the ask's options. A
   * finished Fin's decision stays a done report, its result and artifacts with it, so it still reads as done.
   */
  private passToPerson(edge: ThreadParent, ask: FinAsk, question: string): void {
    const from = ask.kind === "report" ? this.store()!.reportsOf(edge.child).find((report) => report.id === ask.id) : undefined
    const decision = from?.status === "done"
    this.reports.keepReport(edge, {
      id: passedId(edge.child, ask.id),
      child: ThreadIdSchema.parse(edge.child),
      status: decision ? "done" : "needs-input",
      summary: from?.summary ?? `It waits: ${question}`,
      ...(decision && from.artifacts && { artifacts: from.artifacts }),
      ...(from?.waitingOn && { waitingOn: from.waitingOn }),
      question: from?.question ?? question,
      ...(ask.options && { options: ask.options }),
      ...(ask.recommended !== undefined && { recommended: ask.recommended }),
      ...(ask.action && { action: ask.action }),
      for: "person",
      ...(from?.retainsQuestion ? { retainsQuestion: true as const, supersedes: [from.id] } : { implicit: true as const }),
      ownerGeneration: this.generation,
      at: this.now(),
    })
  }

  /**
   * Whether another open Fin of the same Apex waits on the person for `cause` and has told its Apex so: twelve Fins
   * blocked on one key wake their Apex once, and the person answers them together from one Inbox row.
   */
  private causeTold(edge: ThreadParent, cause: string | undefined): boolean {
    if (!cause) return false
    return this.store()!.edges().children(edge.parent).some((sibling) => {
      if (sibling.child === edge.child || sibling.closedAt !== undefined || this.index.latest.get(sibling.child)?.for !== "person") return false
      const conversation = this.states.answeringConversation(sibling.child)
      const provide = conversation === undefined ? undefined : this.deps.live.pendingAsk(conversation)?.provide
      return provide !== undefined && variablesCause(provide) === cause
    })
  }

  /**
   * A Fin's harness waits on a question or an approval: the Apex hears it as
   * `blocked`, keyed by what it waits on, told whether it may answer. One it
   * may answer that it leaves for `APEX_ANSWER_MS` goes to the person too
   * (`escalate`), so no ask sits on an Apex busy with a long turn of its own.
   */
  askApex(edge: ThreadParent): void {
    // Its harness's own ask, which an answer reaches: what only waits on the person (needs-you) no Apex answers, and its
    // row says it's theirs (`waitingOf`).
    const conversation = this.states.answeringConversation(edge.child)
    const waiting = conversation ? this.deps.live.waitingOn(conversation) : undefined
    if (!conversation || !waiting) {
      this.asked.delete(edge.child)
      this.unwatch(edge.child)
      return
    }
    if (this.asked.get(edge.child) === waiting.line) return
    this.asked.set(edge.child, waiting.line)
    this.unwatch(edge.child)
    const pending = this.deps.live.pendingAsk(conversation)
    const ask = pending ? nativeAsk(pending) : undefined
    const why = this.states.personsBecause(edge, ask, waiting.line)
    hostLog("agents", "ask routed", { op: edge.op, child: edge.child, ask: ask?.kind ?? waiting.for, to: why ? "person" : "apex" })
    const asked = {
      child: ThreadIdSchema.parse(edge.child),
      status: "blocked" as const,
      summary: `It waits: ${waiting.line}`,
      ...(ask?.options && { options: ask.options }),
      implicit: true as const,
      ownerGeneration: this.generation,
    }
    if (why) {
      // What only the person gives (a proposal, a value) is theirs whatever the Apex's access: it hears so, once.
      const own = personOnly(ask)
      const tier = own ? undefined : this.states.belowFull(edge, ask)
      if ((tier || own) && reportRoute(edge.asked, "blocked") === "apex" && !this.states.passed(edge, ask))
        this.reports.keepReport(edge, { ...asked, id: personsId(edge.child, waiting.line), question: tier ? personsApproval(waiting.line, tier) : personsOwn(waiting.line), for: "person", told: true, at: this.now() }, this.causeTold(edge, ask?.provide && variablesCause(ask.provide)))
      return
    }
    this.reports.keepReport(edge, { ...asked, id: `report:${edge.child}:waiting:${namedUuid(waiting.line)}`, question: apexAsk(waiting.line, ask?.kind === "approval"), at: this.now() })
    const line = waiting.line
    this.unanswered.set(edge.child, this.later(this.deps.apexAnswerMs ?? APEX_ANSWER_MS, () => this.escalate(edge.child, line, ask)))
  }

  /** The ask of a Fin its Apex didn't answer in time, and why it's the person's now. */
  escalatedAsk(child: string): { line: string; why: string } | undefined {
    return this.escalated.get(child)
  }

  /** Whether a decision of the Fin's waits on its Apex's minute. */
  deciding(child: string): boolean {
    return this.unanswered.has(child) || this.undecided.has(child)
  }

  /** Every timer that would ask the person, as the host goes. */
  stopDeciding(): void {
    for (const cancel of this.unanswered.values()) cancel()
    this.unanswered.clear()
    for (const held of this.undecided.values()) held.cancel()
    this.undecided.clear()
  }

  private unwatch(child: string): void {
    this.unanswered.get(child)?.()
    this.unanswered.delete(child)
    this.escalated.delete(child)
  }

  /**
   * A Fin that finished with a decision its Apex makes: one the Apex leaves
   * for `APEX_ANSWER_MS` goes to the person too, as an ask its harness asks
   * does (`escalate`). The minute is the Apex's to answer in, so it starts
   * when the Apex hears the decision (`decisionHeardAt`), never when the Fin
   * reported it: an Apex mid-turn on a harness that hears a digest only at
   * its turn's end can't answer what it hasn't been sent. Until then the
   * decision waits at most `DECISION_HEARD_BY_MS` from its report, and then
   * goes to the person as before. Watched from its report, so a host that
   * starts with one open watches it again, with the same times: both are read
   * from what's kept.
   */
  watchDecision(edge: ThreadParent): void {
    const state = this.states.stateOf(edge)
    // Inherited decisions already appear in the Inbox. A timer must not replace their original IDs.
    const pending = this.decisionRoute(edge).parent === edge.parent ? this.leadQuestions(edge)[0] : undefined
    const report = pending?.id ?? (!this.states.latestOf(edge.child)?.retainsQuestion && state.kind === "ended" && state.decision?.on === "lead" ? state.decision.ask?.id : undefined)
    const held = this.undecided.get(edge.child)
    if (!report) {
      held?.cancel()
      this.undecided.delete(edge.child)
      return
    }
    const heard = this.decisionHeardAt(edge, report)
    // Watched already: armed again only as it's first heard, when the wait to be heard becomes the minute to answer.
    if (held?.report === report && (held.heard || heard === undefined)) return
    held?.cancel()
    this.undecided.delete(edge.child)
    const window = this.deps.apexAnswerMs ?? APEX_ANSWER_MS
    const now = this.now()
    const reported = pending?.at ?? this.index.latest.get(edge.child)?.at ?? now
    const delay = heard === undefined
      ? Math.max(0, reported + (this.deps.focusMs ?? FOCUS_MS) + window - now)
      // A question kept by its ID keeps its due time across a restart; one from before those IDs has its minute again, as it had.
      : pending ? Math.max(0, heard + window - now) : window
    this.undecided.set(edge.child, { report, heard: heard !== undefined, cancel: this.later(delay, () => this.escalateDecision(edge.child, report)) })
  }

  /**
   * When its Apex's harness took a Fin's decision: the handoff of the digest that carries its notice, or of the turn
   * that digest was folded into; for one steered into a running turn, or heard another way (a `wait` start's answer),
   * when the store marked it heard. Undefined while it waits in the Apex's queue, while a steer carrying it is
   * unanswered, while its Apex's conversation isn't in memory, and while nobody has heard it: the Apex couldn't have
   * answered it yet. Read from the Apex's queue and the store, so it's the same after a restart.
   */
  private decisionHeardAt(edge: ThreadParent, report: string): number | undefined {
    const id = `notice:${edge.child}:${report}`
    if (this.wakes.steered(id)) return undefined
    const apex = this.index.frontOf(edge.parent, edge.parentSession)
    const requests = apex ? this.deps.live.held(apex)?.requests : undefined
    if (!requests) return undefined
    const carriers = requests.filter((request) => (request.status !== "canceled" || request.joinedInto !== undefined) && request.digest?.notices.some((notice) => notice.id === id))
    // No digest carries it: it went as a steer, or was heard without one, and the store's receipt says when.
    if (!carriers.length) return this.store()?.reportDeliveredAt(report)
    let heard: number | undefined
    for (const carrier of carriers) {
      const sent = carrier.joinedInto === undefined ? carrier : requests.find((each) => each.id === carrier.joinedInto) ?? carrier
      if (!handedOver(sent)) continue
      const at = sent.dispatchedAt ?? sent.digest?.sentAt ?? this.now()
      if (heard === undefined || at < heard) heard = at
    }
    return heard
  }

  /** Reports a steer carried were taken by their Apex's harness: each decision among them is heard, and its minute starts. */
  decisionsCarried(reports: readonly string[]): void {
    this.decisionsHeard([...this.undecided].flatMap(([child, held]) => (reports.includes(held.report) ? [child] : [])))
  }

  /** A conversation's harness took input, which may carry its Fins' decisions: each is heard from now, and its minute starts. */
  decisionsTaken(conversation: string): void {
    if (!this.undecided.size) return
    const thread = this.store()?.journalPlacement(conversation)?.thread
    if (thread) this.decisionsHeard([...this.undecided.keys()].filter((fin) => this.store()?.edges().of(fin)?.parent === thread))
  }

  /** Something their Apex's harness took may have carried these Fins' decisions: each is looked at again (`watchDecision`). */
  private decisionsHeard(children: readonly string[]): void {
    for (const child of children) {
      const edge = this.store()?.edges().of(child)
      if (edge) this.watchDecision(edge)
    }
  }

  /** Its Apex left a Fin's decision `APEX_ANSWER_MS` after hearing it, or didn't hear it in `DECISION_HEARD_BY_MS`: the person is asked too, and the Apex told so, as a done report of the same decision. */
  private escalateDecision(child: string, id: string): void {
    if (this.undecided.get(child)?.report === id) this.undecided.delete(child)
    const store = this.store()
    const edge = store?.edges().of(child)
    if (this.stopped() || !store || !edge || edge.closedAt !== undefined) return
    const state = this.states.stateOf(edge)
    if (this.decisionRoute(edge).parent !== edge.parent) return
    const retained = this.leadQuestions(edge).find(report => report.id === id)
    const from = retained ?? this.index.latest.get(child)
    if (!retained && from?.retainsQuestion) return
    if (!retained && (state.kind !== "ended" || state.decision?.on !== "lead" || state.decision.ask?.id !== id || from?.id !== id)) return
    if (!from) return
    const front = this.index.frontOf(edge.parent, edge.parentSession)
    const busy = front !== undefined && this.states.ready(front) === "queue"
    hostLog("agents", "decision escalated", { op: edge.op, child, after: this.deps.apexAnswerMs ?? APEX_ANSWER_MS, busy, heard: this.decisionHeardAt(edge, id) !== undefined })
    if (front && this.wakes.withdraw(front, `notice:${child}:${id}`)) store.markReportsDelivered([id], this.now())
    this.reports.keepReport(edge, { ...from, id: personsId(child, id), for: "person", told: true, ...(from.retainsQuestion && { supersedes: [id] }), ownerGeneration: this.generation, at: this.now() })
  }

  /**
   * The Apex left its Fin's ask `line` unanswered past `APEX_ANSWER_MS`: the
   * person is asked too, through every surface that reads the Fin's state
   * (the Inbox, a notification, the phone), and the Apex hears that they
   * were, and that it may still answer. A digest still waiting with the
   * first notice gives way to this one.
   */
  private escalate(child: string, line: string, ask: FinAsk | undefined): void {
    this.unanswered.delete(child)
    if (this.stopped() || this.asked.get(child) !== line) return
    const store = this.store()
    const edge = store?.edges().of(child)
    if (!store || !edge || edge.closedAt !== undefined) return
    const ms = this.deps.apexAnswerMs ?? APEX_ANSWER_MS
    const within = waitWords(ms)
    const front = this.index.frontOf(edge.parent, edge.parentSession)
    const busy = front !== undefined && this.states.ready(front) === "queue"
    this.escalated.set(child, { line, why: `${STARTED_IT} ${busy ? "is mid-turn and " : ""}didn't answer within ${within}` })
    hostLog("agents", "ask escalated", { op: edge.op, child, after: ms, busy })
    const first = `report:${child}:waiting:${namedUuid(line)}`
    if (front && this.wakes.withdraw(front, `notice:${child}:${first}`)) store.markReportsDelivered([first], this.now())
    this.reports.keepReport(edge, {
      id: personsId(child, line),
      child: ThreadIdSchema.parse(child),
      status: "blocked",
      summary: `It waits: ${line}`,
      question: apexAsk(line, ask?.kind === "approval", `you ${busy ? "are mid-turn and " : ""}didn't answer within ${within}`),
      ...(ask?.options && { options: ask.options }),
      implicit: true,
      ownerGeneration: this.generation,
      at: this.now(),
    })
  }
}
