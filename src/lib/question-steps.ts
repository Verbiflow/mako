import { activeInputQuestions, type LiveInputQuestion } from "@mako/host/contracts/live-questions"
import { genericQuestionTitle } from "@/lib/question-options"

/*
 * What a question form does with the person's answers, a step at a time, apart from the card that draws it
 * (`use-question-steps.ts` over the composer and in the Inbox, the phone's dock), so `test-question-steps.tsx` checks the
 * rules without a window: what's answered, when Send is ready, what's sent, what a pick or typed words change, and
 * which question comes next.
 */

export type Answers = Record<string, string[]>

/** Each question's defaults, to begin with. */
export function initialAnswers(questions: readonly LiveInputQuestion[]): Answers {
  return Object.fromEntries(questions.filter((question) => question.defaultValues?.length).map((question) => [question.id, question.defaultValues ?? []]))
}

/** A question is answered once one of its values says something. */
export function answeredQuestion(question: LiveInputQuestion, given: Answers): boolean {
  return given[question.id]?.some((value) => value.trim().length > 0) === true
}

/** Every question still asked that needs an answer has one: Send is ready. */
export function answersComplete(questions: readonly LiveInputQuestion[], given: Answers): boolean {
  return activeInputQuestions(questions, given).every((question) => question.required === false || answeredQuestion(question, given))
}

/** What's sent: only the questions still asked, each value trimmed, none left empty. */
export function answersPayload(questions: readonly LiveInputQuestion[], given: Answers): Answers {
  return Object.fromEntries(
    activeInputQuestions(questions, given)
      .map((question) => [question.id, (given[question.id] ?? []).map((value) => value.trim()).filter(Boolean)] as const)
      .filter(([, values]) => values.length > 0)
  )
}

/** A pick: a single-choice question takes it alone, a question of several answers adds it or takes it back. */
export function pickAnswer(given: Answers, question: LiveInputQuestion, value: string) {
  const had = given[question.id] ?? []
  const many = question.valueType === "string-array"
  return { ...given, [question.id]: many ? (had.includes(value) ? had.filter((each) => each !== value) : [...had, value]) : [value] }
}

/**
 * The person's own words: a question answered only in words takes them whole; beside answers to pick they're the
 * answer, the picks kept only where several are taken.
 */
export function typeAnswer(given: Answers, question: LiveInputQuestion, text: string) {
  const options = new Set(question.options.map((option) => option.value ?? option.label))
  return { ...given, [question.id]: question.options.length ? [...(given[question.id] ?? []).filter((value) => options.has(value) && question.valueType === "string-array"), ...(text ? [text] : [])] : [text] }
}

/**
 * Where the form goes once a question is answered: the next question still asked that has no answer, else the one after
 * this, and from the last, Send, so the answers are seen whole before they go.
 */
export function nextStep(questions: readonly LiveInputQuestion[], given: Answers, current: string | undefined): number | "send" {
  const shown = activeInputQuestions(questions, given)
  const here = shown.findIndex((question) => question.id === current)
  const next = shown.findIndex((question, place) => place > here && !given[question.id]?.some((value) => value.trim()))
  if (next !== -1) return next
  if (here < shown.length - 1) return here + 1
  return "send"
}

/** Who asks how much: "Claude Code asks 3 questions", or "Claude Code asks" for one. */
export function asksWords(who: string, count: number): string {
  return count > 1 ? `${who} asks ${count} questions` : `${who} asks`
}

/** The card's head: the agent's own title when it says more than that it asks, else who asks how much. */
export function askedWords(title: string, harness: string | undefined, count: number): string {
  return genericQuestionTitle(title) ? asksWords(harness ?? "The agent", count) : title
}
