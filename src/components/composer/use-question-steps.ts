import { useState } from "react"
import { activeInputQuestions, type LiveInputQuestion } from "@mako/host/contracts/live-questions"
import { answeredQuestion, answersComplete, answersPayload, initialAnswers, nextStep, pickAnswer, typeAnswer, type Answers } from "@/lib/question-steps"

/*
 * A question form's answers and the step on screen, for the card over the composer and the Inbox (`question-form.tsx`'s
 * `QuestionStep` draws the step). The rules are `question-steps.ts`'s.
 */

/** Answers given so far, by question, with each question's defaults to begin with. */
function useQuestionAnswers(questions: readonly LiveInputQuestion[]) {
  const [answers, setAnswers] = useState<Answers>(() => initialAnswers(questions))
  const shown = activeInputQuestions(questions, answers)
  const answered = (question: LiveInputQuestion, given = answers) => answeredQuestion(question, given)
  const complete = (given = answers) => answersComplete(questions, given)
  /** What's sent: only the questions still asked, each value trimmed, none left empty. */
  const payload = (given = answers): Answers => answersPayload(questions, given)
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
  const advance = (given: Answers) => {
    const next = nextStep(questions, given, current?.id)
    if (next !== "send") return setAt(next)
    // The last question: Send is next, filled once every question it needs is answered.
    requestAnimationFrame(() => document.querySelector<HTMLButtonElement>("[data-ask-card] [data-ask-send]:not(:disabled)")?.focus())
  }
  const pick = (question: LiveInputQuestion, value: string) => {
    const given = pickAnswer(form.answers, question, value)
    form.setAnswers(given)
    if (question.valueType === "string-array") return
    // Long enough to see the pick land before the next question takes its place.
    setTimeout(() => advance(given), PICKED_MS)
  }
  const type = (question: LiveInputQuestion, text: string) => form.setAnswers((given) => typeAnswer(given, question, text))
  return { ...form, at: index, setAt, current, pick, type, next: () => advance(form.answers) }
}

/** How long a pick shows as picked before the form moves on. */
const PICKED_MS = 140
