import { useState } from "react"
import { activeInputQuestions, type LiveInputQuestion } from "@mako/host/contracts/live-questions"

/*
 * A question form's answers and the step on screen, for the card over the composer and the Inbox (`question-form.tsx`'s
 * `QuestionStep` draws the step).
 */

/** Answers given so far, by question, with each question's defaults to begin with. */
function useQuestionAnswers(questions: readonly LiveInputQuestion[]) {
  const [answers, setAnswers] = useState<Record<string, string[]>>(() =>
    Object.fromEntries(questions.filter((question) => question.defaultValues?.length).map((question) => [question.id, question.defaultValues ?? []]))
  )
  const shown = activeInputQuestions(questions, answers)
  const answered = (question: LiveInputQuestion, given = answers) => given[question.id]?.some((value) => value.trim().length > 0) === true
  const complete = (given = answers) => activeInputQuestions(questions, given).every((question) => question.required === false || answered(question, given))
  /** What's sent: only the questions still asked, each value trimmed, none left empty. */
  const payload = (given = answers): Record<string, string[]> =>
    Object.fromEntries(
      activeInputQuestions(questions, given)
        .map((question) => [question.id, (given[question.id] ?? []).map((value) => value.trim()).filter(Boolean)] as const)
        .filter(([, values]) => values.length > 0)
    )
  return { answers, setAnswers, shown, answered, complete, payload }
}

/**
 * A question form a step at a time: the answers so far, the step on screen, and what picking, typing and moving on do.
 * A pick on a single-choice question moves to the next question that has no answer; on the last, to Send, so the
 * answers are seen whole before they go.
 */
export function useQuestionSteps(questions: readonly LiveInputQuestion[]) {
  const form = useQuestionAnswers(questions)
  const [at, setAt] = useState(0)
  const index = Math.min(at, Math.max(0, form.shown.length - 1))
  const current = form.shown[index]
  const advance = (given: Record<string, string[]>) => {
    const shown = activeInputQuestions(questions, given)
    const here = shown.findIndex((question) => question.id === current?.id)
    const next = shown.findIndex((question, place) => place > here && !(given[question.id]?.some((value) => value.trim())))
    if (next !== -1) return setAt(next)
    if (here < shown.length - 1) return setAt(here + 1)
    // The last question: Send is next, filled once every question it needs is answered.
    requestAnimationFrame(() => document.querySelector<HTMLButtonElement>("[data-ask-card] [data-ask-send]:not(:disabled)")?.focus())
  }
  const pick = (question: LiveInputQuestion, value: string) => {
    const had = form.answers[question.id] ?? []
    const many = question.valueType === "string-array"
    const given = { ...form.answers, [question.id]: many ? (had.includes(value) ? had.filter((each) => each !== value) : [...had, value]) : [value] }
    form.setAnswers(given)
    if (many) return
    // Long enough to see the pick land before the next question takes its place.
    setTimeout(() => advance(given), PICKED_MS)
  }
  const type = (question: LiveInputQuestion, text: string) => {
    const options = new Set(question.options.map((option) => option.value ?? option.label))
    form.setAnswers((current) => ({ ...current, [question.id]: question.options.length ? [...(current[question.id] ?? []).filter((value) => options.has(value) && question.valueType === "string-array"), ...(text ? [text] : [])] : [text] }))
  }
  return { ...form, at: index, setAt, current, pick, type, next: () => advance(form.answers) }
}

/** How long a pick shows as picked before the form moves on. */
const PICKED_MS = 140
