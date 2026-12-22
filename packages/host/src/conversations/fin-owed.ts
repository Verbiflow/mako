import type { ReportAction, ReportActionsPage } from "../contracts/report-actions.js"
import { hostLog } from "../base/host-log.js"
import { noteLineMark } from "../base/control-launch.js"
import type { ReminderCadence } from "./control-cadence.js"
import type { Report, ThreadParent } from "../contracts/agents.js"
import { agentWords, isBrief } from "../contracts/children.js"
import type { LiveRequest } from "../contracts/live-conversations.js"
import { ThreadIdSchema } from "../contracts/thread-identity.js"
import type { ThreadStore } from "../threads/index.js"
import type { AgentWakes } from "./agent-wakes.js"
import { noteLine } from "./agent-tool-compact.js"
import type { AgentsDeps } from "./agent-deps.js"
import { answeredBy, answeredTurns, hasReportTool, takenAs } from "./fin-requests.js"
import type { FinIndex } from "./fin-index.js"
import type { FinReports } from "./fin-reports.js"
import type { FinQuestions } from "./fin-questions.js"

/** A target is already bounded by the report schema. Shortening it could point at a different revision. */
function actionReference(value: string): string {
  return /\s/.test(value) ? JSON.stringify(value) : value
}

/** What `FinOwed` is built on. */
interface FinOwedParts {
  deps: Pick<AgentsDeps, "archived" | "harnessLabel" | "live" | "toolsListed">
  store: () => ThreadStore | undefined
  now: () => number
  generation: number
  wakes: AgentWakes
  index: FinIndex
  reports: FinReports
  questions: FinQuestions
}

/** What a Thread still owes its Fins and its Apex: decisions, actions and answers no one has given, said at its turns' starts and ends. */
export class FinOwed {
  private readonly deps: FinOwedParts["deps"]
  private readonly store: () => ThreadStore | undefined
  private readonly now: () => number
  private readonly generation: number
  private readonly wakes: AgentWakes
  private readonly index: FinIndex
  private readonly reports: FinReports
  private readonly questions: FinQuestions

  constructor(parts: FinOwedParts) {
    this.deps = parts.deps
    this.store = parts.store
    this.now = parts.now
    this.generation = parts.generation
    this.wakes = parts.wakes
    this.index = parts.index
    this.reports = parts.reports
    this.questions = parts.questions
  }

  reportReminders(thread: string, open: readonly ThreadParent[], reminders?: ReminderCadence): string[] {
    // Compare only the bounded rows of this prompt. A failed send, restart or new transcript loses these marks.
    const fresh = (line: string) => {
      if (!reminders) return true
      const mark = noteLineMark(line)
      reminders.next.add(mark)
      return !reminders.heard?.has(mark)
    }
    const pending = open.flatMap(edge => this.questions.pendingReports(edge).map(report => ({ edge, report })))
    const visit = (parent: string, depth: number) => {
      if (depth > 64) return
      for (const edge of this.store()!.edges().children(parent)) {
        if (this.questions.decisionRoute(edge).parent !== thread) continue
        for (const report of this.questions.leadQuestions(edge)) pending.push({ edge, report })
        visit(edge.child, depth + 1)
      }
    }
    for (const child of this.store()!.edges().children(thread)) visit(child.child, 1)
    if (pending.length > 8) pending.reverse().sort((a, b) => b.report.at - a.report.at)
    const questions = pending.slice(0, 8).map(({ edge, report }) => {
      const who = this.reports.askOn(edge, report) === "lead" ? "you" : "person"
      const target = edge.parent === thread ? `fin:${edge.name}` : `fin:${edge.name} · to ${edge.child}`
      const line = `${target} · ask ${report.id} · ${who}: ${report.question!.replace(/\s+/g, " ").slice(0, 240)}`
      return fresh(line) ? line : `fin:${edge.name} · ${who}: ${noteLine(report.question!, 64)}`
    })
    const note = questions.length ? [
      `${pending.length} open question${pending.length === 1 ? "" : "s"}${pending.length > questions.length ? " (latest shown, agents_list finds all Fins)" : ""}. Use agents_read with child for exact IDs, page with afterAsk, then agents_answer with to and ask.`,
      ...questions,
    ] : []
    const actions = this.store()!.reportActionReminders(thread)
    const landing = `Mako is landing ${actions.landing} pull request${actions.landing === 1 ? "" : "s"} for you; you hear only if one can't land.`
    if (actions.landing && fresh(landing)) note.push(landing)
    if (!actions.total) return note
    const custody = new Set<string>()
    const changed = actions.items.flatMap(action => {
      const state = this.custodyLine(action)
      if (fresh(JSON.stringify([action.report, action.version, action.owner, state]))) return [{ action, state }]
      if (state) custody.add(`fin:${this.store()!.edges().of(action.child)?.name ?? action.child} · owner ${action.owner}${state}`)
      return []
    })
    const first = changed[0]?.action
    const common = first && changed.length > 1 && changed.every(({ action }) =>
      action.parent === first.parent && action.owner === first.parent && !action.custody)
    const actionLines = changed.map(({ action, state }) => this.actionLine(action, common, state))
    if (common) actionLines.unshift(`For all ${changed.length} actions below · source lead ${first.parent} · owner ${first.owner}`)
    return [
      ...note,
      `${actions.total} pending action${actions.total === 1 ? "" : "s"}${actions.deferred ? ` (${actions.deferred} deferred)` : ""}. ${changed.length ? `Latest shown below. ` : ""}Only the source lead uses agents_settle.`,
      ...actionLines, ...custody,
      ...(actions.total > actions.delegated ? ["For the oldest, call agents_status and pass actions.oldest.agents_read to agents_read. agents_list shows pendingActions by Fin. Page agents_read with afterAction."] : []),
      ...(actions.delegated ? [`${actions.delegated} in your custody. agents_read ${JSON.stringify({ child: thread, view: "actions" })} pages with afterAction.`] : []),
    ]
  }

  actionLine(action: ReportAction, common = false, custody: string = this.custodyLine(action)): string {
    const store = this.store()!
    const source = store.edges().of(action.child)
    const sourceLead = common ? "" : ` · source lead ${action.parent}`
    const owner = common ? "" : ` · owner ${action.owner}`
    return `fin:${source?.name ?? action.child}${sourceLead} · action ${JSON.stringify(action.report)} · v${action.version}${owner} · ${action.disposition.kind}${action.disposition.kind === "defer" ? ` until ${noteLine(action.disposition.resume, 120)}` : ""}${custody}: ${noteLine(action.action, 180)} · target ${actionReference(action.target.ref)} @ ${actionReference(action.target.version)}`
  }

  private custodyLine(action: ReportAction): string {
    if (!action.custody) return ""
    const store = this.store()!
    const receiver = this.index.conversationOf(action.owner)
    const receiverEdge = store.edges().of(action.owner)
    const request = receiver ? this.deps.live.snapshot(receiver)?.requests.find(item => item.id === action.custody!.request) : undefined
    const state = receiverEdge?.closedAt !== undefined ? "stopped" : receiver && this.deps.archived?.(receiver) ? "archived" : "present"
    return ` · custodian ${state} · request ${request?.status ?? "unavailable"}`
  }

  pendingActions(parent: string, child?: string, after?: string): ReportActionsPage {
    // Action decisions are silent and outlive native work. Stop/archive never sends or cancels a disposition.
    const children = this.store()!.edges().children(parent).filter(edge => child === undefined || edge.child === child)
    return this.store()!.reportActions(parent, children.map(edge => edge.child), after)
  }

  /**
   * The questions from its Apex (`agents_send`'s `expects: "answer"`) this Fin's harness took that it still owes an answer (`docs/delivery-queue.md`, rule 17),
   * oldest first, each with when it was taken and how many of the Fin's turns have ended since without answering it. A
   * reply owed opens only once its harness takes the message, as a turn or a steer, so a report from before can't
   * answer it; its brief, a `reply: none` message, an answer to the Fin's own question, and Mako's own words owe none. Any report
   * after it settles it but progress: progress only when it hands work on, waits on someone else, or names it in
   * `answers`. Only turns its model answered count (`completed`), so a turn a limit or a failure cut draws no reminder.
   * Read from the journal and the store, never kept, so a restart reads it the same.
   */
  owedOf(edge: ThreadParent, conversation: string): { request: LiveRequest; at: number; turns: number }[] {
    const snapshot = this.deps.live.held(conversation) ?? this.deps.live.snapshot(conversation)
    const store = this.store()
    if (!snapshot || !store) return []
    const { requests } = snapshot
    const actions = snapshot.control?.actions ?? []
    const answers = store.answerRequests(edge.child)
    const reports = store.reportsOf(edge.child)
    const owed: { request: LiveRequest; at: number; turns: number }[] = []
    for (const request of requests) {
      // Only a question its Apex said it expects an answer to: a task's answer is its result, which has its own route.
      if (request.expects !== "answer" || request.actor?.kind !== "agent" || request.digest || request.continues || request.goal || answers.has(request.id) || isBrief(request.text)) continue
      if (store.sessionPlacement(request.actor.session)?.thread !== edge.parent) continue
      const taken = takenAs(request, requests, actions)
      if (!taken) continue
      if (answeredBy(reports, request.id, taken.at)) continue
      const turns = answeredTurns(requests, taken)
      owed.push({ request, at: taken.at, turns })
    }
    return owed
  }

  /**
   * How many of its Apex's questions a Fin still owes an answer past their reminder: its Apex was told, so its list
   * shows the Fin whatever changed (`needsApex`). Read from what its Apex was told, the digests in the Apex's own queue
   * (`Notice.unanswered`), and the Fin's reports in the store, so a Fin unloaded or hibernated since, as one that owes an
   * answer usually is, still counts, and no journal is read in.
   */
  owesApex(edge: ThreadParent): number {
    const apex = this.index.frontOf(edge.parent, edge.parentSession)
    const requests = (apex ? this.deps.live.held(apex) : undefined)?.requests ?? []
    const told = new Map<string, number>()
    for (const request of requests)
      for (const notice of request.digest?.notices ?? [])
        if (notice.unanswered && notice.report.child === edge.child) told.set(notice.unanswered.request, notice.unanswered.at)
    if (!told.size) return 0
    const reports = this.index.reportsOf(edge.child).marks
    return [...told].filter(([request, at]) => !answeredBy(reports, request, at)).length
  }

  /**
   * A Fin's reminder, once, on the turn after the first of its turns that ended without answering a message its Apex
   * sent: by the request's ID, which `agents_report`'s `answers` takes when progress is its answer. None for a Fin whose
   * agent hasn't that tool (`hasReportTool`): its Apex still hears, after its next turn, that it wasn't answered.
   */
  owedReminder(conversation: string): string[] {
    const child = this.index.childOfConversation(conversation)
    const edge = child ? this.store()?.edges().of(child) : undefined
    if (!edge || edge.closedAt || !hasReportTool(this.deps, conversation)) return []
    return this.owedOf(edge, conversation).filter((owed) => owed.turns === 1).map((owed) => {
      const line = noteLine(agentWords(owed.request.text)?.body ?? owed.request.text, 160)
      return `You haven't answered your lead's message of ${new Date(owed.at).toISOString().slice(11, 16)} UTC (request ${owed.request.id}): "${line}". Answer it in this turn's report; when progress is your answer, agents_report with answers: ["${owed.request.id}"].`
    })
  }

  /**
   * After a Fin's turn ends: a message it still owes a reply after two of its turns (the second carried the reminder,
   * `frontDoor`) is said once to its Apex, in its digest, under its request's own notice ID, so the queue's receipt
   * (`carried`) keeps it once across a restart.
   */
  owedAfterTurn(edge: ThreadParent, conversation: string): void {
    const apex = this.index.frontOf(edge.parent, edge.parentSession)
    if (!apex) return
    for (const owed of this.owedOf(edge, conversation)) {
      if (owed.turns !== 2) continue
      const words = agentWords(owed.request.text)
      const line = noteLine(words?.body ?? owed.request.text, 160)
      const report: Report = {
        id: `owed:${owed.request.id}`,
        child: ThreadIdSchema.parse(edge.child),
        status: "progress",
        summary: `It hasn't answered your message: "${line}"`,
        implicit: true,
        ownerGeneration: this.generation,
        at: this.now(),
      }
      this.wakes.notice(apex, {
        id: `notice:owed:${owed.request.id}`, report, label: `"${edge.name}" (${this.deps.harnessLabel(this.index.harnessOf(edge))})`,
        fin: { name: edge.name, harness: this.index.harnessOf(edge) }, from: this.store()!.thread(edge.child)?.sessions[0] ?? edge.parentSession,
        unanswered: { request: owed.request.id, at: owed.at, turns: owed.turns, line },
      })
      hostLog("agents", "a reply owed went unanswered", { op: edge.op, request: owed.request.id, turns: owed.turns })
    }
  }
}
