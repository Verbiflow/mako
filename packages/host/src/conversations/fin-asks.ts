import type { AgentsAnswerInput } from "../contracts/agent-tools.js"
import type { AgentRefused } from "../contracts/agents.js"
import { FOCUS_MS } from "../contracts/children.js"
import { ASK_OPTIONS, type FinAsk } from "../contracts/native-agents.js"
import type { PendingAsk } from "../contracts/live-questions.js"
import type { LivePermissionResponse } from "../contracts/providers-acp.js"
import { namedUuid } from "./cloud-moves.js"
import type { Apex } from "./queued-starts.js"

/** How long an ask its Apex may answer waits on the Apex alone before the person is asked too. */
export const APEX_ANSWER_MS = 60_000

/**
 * How long after a Fin reports a decision its Apex may go without hearing it before the person is asked anyway: the
 * stretch Mako lets a working Apex go before it steers in what waits (`FOCUS_MS`), and the minute an Apex has to answer
 * (`APEX_ANSWER_MS`). Three minutes. A decision's minute starts when its Apex hears it (`decisionHeardAt`), and this
 * bounds how long that can take, so none waits behind a turn that runs for an hour.
 */
export const DECISION_HEARD_BY_MS = FOCUS_MS + APEX_ANSWER_MS

/** Who answers a Fin's ask: its Apex, within its access, or the person, whose ask it is. */
export type Answerer = { kind: "apex"; apex: Apex } | { kind: "person"; selected?: string }

/** The report that tells an Apex its Fin's ask `line` is the person's too. */
export function personsId(child: string, line: string): string {
  return `report:${child}:to-person:${namedUuid(line)}`
}

/** How an Apex answers a cut turn's question (`reportCut`); any other words go to the Fin as its next message. */
export const CUT_CONTINUE = "Continue"

export const CUT_STOP = "Stop"

export const CUT_OPTIONS = [
  { label: CUT_CONTINUE, detail: "Mako continues its turn where it was cut, telling it what moved in its checkout and on its branch since." },
  { label: CUT_STOP, detail: "It pauses, its Thread and work kept; a message resumes it." },
] as const

/** The question a cut turn, or a followed run's unexplained end (`run:<startedAt>`), is to its Apex: one per cut. */
export function cutReportId(child: string, cut: string): string {
  return `report:${child}:cut:${cut}`
}

/** The cut a cut turn's question names, from its id: a request, or `run:<startedAt>`. */
export function cutOf(child: string, reportId: string): string | undefined {
  const prefix = `report:${child}:cut:`
  return reportId.startsWith(prefix) ? reportId.slice(prefix.length) : undefined
}

/** The report that leaves an ask to the person, one per ask. */
export function passedId(child: string, ask: string): string {
  return `report:${child}:person:${namedUuid(ask)}`
}

export function sameWords(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase()
}

/** What only the person answers, whatever its Apex's access: a proposal approved where it's shown, a value they type. */
export function personOnly(ask: FinAsk | undefined): boolean {
  return Boolean(ask?.personOnly || ask?.review || ask?.provide)
}

/**
 * Why an ask is the person's, said to them in a plain sentence after its line: "Only you can approve this." for what no
 * Apex gives, else whose it would have been and why it isn't ("It's yours to answer, since the Thread that started it
 * isn't on full access."). It once read "(yours to answer: only the person gives it)", which the person found clumsy.
 */
export function theirsLine(ask: FinAsk | undefined, why: string): string {
  if (personOnly(ask)) return ask?.provide ? "Only you can provide this." : "Only you can approve this."
  return `It's yours to answer, since ${why}.`
}

/** A harness's ask as a Fin's: an approval's options, or its one open question's. */
export function nativeAsk(pending: PendingAsk): FinAsk {
  const options = pending.kind === "approval"
    ? pending.options.map((option) => ({ label: option.name.slice(0, 200) }))
    : pending.questions.length === 1
      ? pending.questions[0].options.map((option) => ({ label: option.label.slice(0, 200), ...(option.description && { detail: option.description.slice(0, 600) }) }))
      : []
  return { kind: pending.kind, id: pending.request, ...(options.length && { options: options.filter((option) => option.label).slice(0, ASK_OPTIONS) }), ...(pending.personOnly && { personOnly: true as const }), ...(pending.named && { named: true as const }), ...(pending.review && { review: pending.review }), ...(pending.provide && { provide: pending.provide }) }
}

/**
 * An answer as its harness takes it: an approval's option (one named by its
 * label, else its allow-once or refuse-once by `allow`), or the one open
 * question's answer, an option's value when it names one.
 */
export function permissionAnswer(pending: PendingAsk, input: Pick<AgentsAnswerInput, "answer" | "allow">): LivePermissionResponse | AgentRefused {
  const words = input.answer?.trim()
  if (pending.kind === "approval") {
    const named = words ? pending.options.find((option) => sameWords(option.name, words)) : undefined
    const by = (kind: "allow" | "reject") => pending.options.find((option) => option.kind === `${kind}_once`) ?? pending.options.find((option) => option.kind?.startsWith(kind))
    const option = named ?? (input.allow === undefined ? undefined : by(input.allow ? "allow" : "reject"))
    if (!option) return { refused: "conflict", why: `It asks for an approval: say allow: true or false, or name one of its options: ${pending.options.map((each) => each.name).join(", ")}.` }
    const feedback = !named && input.allow === false && words && pending.feedbackOption === option.optionId ? words : undefined
    return { kind: "choice", optionId: option.optionId, ...(feedback && { feedback }) }
  }
  if (pending.questions.length !== 1)
    return { refused: "conflict", why: `It asks ${pending.questions.length} questions at once, which only its Thread answers: leave them to the person with person: true.` }
  const question = pending.questions[0]
  if (!words) return { refused: "conflict", why: "Its question needs an answer: one of its options by its label, or your own words." }
  const picked = question.options.find((option) => sameWords(option.label, words))
  if (!picked && question.options.length && !question.allowOther)
    return { refused: "conflict", why: `Its question takes one of its options: ${question.options.map((option) => option.label).join(", ")}.` }
  return { kind: "answers", answers: { [question.id]: [picked ? picked.value ?? picked.label : words] } }
}
