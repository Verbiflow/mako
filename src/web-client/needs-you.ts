import { activeInputQuestions, latestPendingQuestion, type LiveInputQuestion } from "@mako/host/contracts/live-questions"
import type { LivePermissionRequest, LivePermissionResponse } from "@mako/host/contracts/providers-acp"
import type { AcpConversation } from "@/state/acp-state"
import type { WebThread } from "./threads"

/**
 * What a Needs you card on the phone's list offers under its words, read from the waiting Session as this page holds
 * it (`WebConversations.peek`). One tap answers it when the answer is a single choice: an approval's Allow once or
 * Deny, or one question with answers to pick from. Anything more (several questions, words to type, a sign-in) opens
 * the Thread, where the dock asks it whole; so does a Session this page hasn't read yet.
 */
export type NeedAnswers =
  | { kind: "approval"; id: string; harness: string; title: string; allow: NeedChoice; deny: NeedChoice | undefined }
  | { kind: "choice"; id: string; harness: string; question: string; choices: NeedChoice[] }
  | { kind: "open" }

/** One answer as a button: its words, and what goes to the Session's owner when it's tapped. */
export interface NeedChoice {
  label: string
  response: LivePermissionResponse
}

/** The most a card offers in place: more answers than a thumb's column holds open the Thread instead. */
export const NEED_CHOICES = 4

/** The answer that lets the agent go on and asks nothing more, as the dock's approval card lights it. */
function allowOnce(options: LivePermissionRequest["options"]): LivePermissionRequest["options"][number] | undefined {
  return options.find((option) => option.kind === "allow_once") ?? options.find((option) => option.kind === "allow") ?? options.find((option) => option.kind?.startsWith("allow"))
}

/** The refusal a card offers beside it: refuse once before refusing always. */
function refuseOnce(options: LivePermissionRequest["options"]): LivePermissionRequest["options"][number] | undefined {
  return options.find((option) => option.kind === "reject_once") ?? options.find((option) => option.kind?.startsWith("reject")) ?? options.find((option) => !option.kind?.startsWith("allow"))
}

/** One question whose answer is a single pick from a few, as the dock's card answers on the tap (`quick`). */
function quickChoices(questions: readonly LiveInputQuestion[]): NeedChoice[] | undefined {
  const shown = activeInputQuestions(questions, {})
  const question = shown.length === 1 ? shown[0]! : undefined
  if (!question || !question.options.length || question.valueType === "string-array" || question.isSecret) return undefined
  if (question.options.length > NEED_CHOICES) return undefined
  return question.options.map((option) => {
    const value = option.value ?? option.label
    return { label: option.label.replace(/\s*\(recommended\)\s*$/i, ""), response: { kind: "answers", answers: { [question.id]: [value] } } }
  })
}

/** The words a choice card leads with: the question's own, else its header. */
function questionWords(questions: readonly LiveInputQuestion[]): string {
  const first = activeInputQuestions(questions, {})[0]
  return first?.question || first?.header || ""
}

/** What the card offers for the Session as it's held, `harness` its name as the person reads it ("Codex"). */
export function needAnswers(live: AcpConversation | undefined, harness: string): NeedAnswers {
  if (live?.kind !== "live" || !live.hydrated) return { kind: "open" }
  const permission = live.permission
  if (permission) {
    if (permission.gone || permission.kind === "authentication" || permission.link) return { kind: "open" }
    if (permission.questions?.length) {
      const choices = quickChoices(permission.questions)
      return choices ? { kind: "choice", id: permission.id, harness, question: questionWords(permission.questions), choices } : { kind: "open" }
    }
    const allow = allowOnce(permission.options)
    if (!allow) return { kind: "open" }
    const deny = refuseOnce(permission.options)
    return {
      kind: "approval",
      id: permission.id,
      harness,
      title: permission.title,
      allow: { label: allow.name, response: { kind: "choice", optionId: allow.optionId } },
      deny: deny && deny !== allow ? { label: "Deny", response: { kind: "choice", optionId: deny.optionId } } : undefined,
    }
  }
  const question = live.control ? latestPendingQuestion(live.control, live.requests ?? []) : undefined
  if (question) {
    const questions = question.native.questions.filter((item) => !question.answered?.includes(item.id))
    const choices = quickChoices(questions)
    return choices ? { kind: "choice", id: question.id, harness, question: questionWords(questions), choices } : { kind: "open" }
  }
  return { kind: "open" }
}

/**
 * The Threads a phone's Needs you holds, in the order a thumb meets them: approvals first, then questions, then the
 * rest, the newest first within each, as the notice that brought the person here is the one they came to answer. Only
 * the first few are read in place (`PEEKED`), each a stream and a read of its owner, so a list with many waiting
 * doesn't ask every owner at once.
 */
export function needsYouOrder(waiting: readonly WebThread[]): readonly WebThread[] {
  const rank = (thread: WebThread) => (thread.waitingFor === "approval" ? 0 : thread.waitingFor === "question" ? 1 : 2)
  return [...waiting].sort((left, right) => rank(left) - rank(right) || right.activityAt - left.activityAt || (left.id < right.id ? -1 : 1))
}

/** How many waiting Sessions a phone's Needs you reads to answer in place; the rest open their Thread. */
export const PEEKED = 3

/** How many Needs you shows before "N more in the Inbox". */
export const NEEDS_SHOWN = 5
