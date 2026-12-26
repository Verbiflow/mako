import { useEffect, useRef, useState, type KeyboardEvent } from "react"
import { CheckIcon } from "lucide-react"
import type { LiveInputQuestion } from "@mako/host/contracts/live-questions"
import { AskCard, AskQuiet, AskSend } from "@/components/composer/ask-stepper"
import { useQuestionSteps } from "@/components/composer/use-question-steps"
import { HarnessIcon } from "@/components/ui/provider-icon"
import { useExit } from "@/components/ui/exit-motion"
import { useHarnessLabels } from "@/lib/harness-label"
import { optionWords } from "@/lib/question-options"
import { askedWords } from "@/lib/question-steps"
import type { LivePermissionRequest } from "@/lib/types"
import { cn } from "@/lib/utils"
import { acp, activeLiveAcp, useAcp } from "@/state/acp"
import { heldAnswerWords, takeBackAnswer, useAnswerHeld, useAnswerSending } from "@/state/live-approvals"

/*
 * An agent's questions over the composer and in the Inbox, read where they're used (`question-form-slot.tsx`): a tab
 * per question that says which are answered, each question's answers as rows of a list (the one picked filled and
 * ticked, a "(Recommended)" in an answer's words a quiet tag), words of the person's own as the list's last row, and
 * Send once every question it needs is answered.
 */

/** What answering none of the questions is called: the agent hears that the person declined. */
export const DECLINE = "Decline"

/**
 * The questions as tabs, in the card's head: the one on screen filled, an answered one ticked, so on any step the
 * person sees what's answered. Past four the tabs are their numbers, the header in the tooltip.
 */
export function QuestionTabs({ questions, at, answered, onStep }: { questions: readonly LiveInputQuestion[]; at: number; answered: (question: LiveInputQuestion) => boolean; onStep: (index: number) => void }) {
  if (questions.length <= 1) return null
  const numbered = questions.length > 4
  return (
    <span role="tablist" aria-label="Questions" data-ask-steps={`${at + 1}/${questions.length}`} className="flex min-w-0 shrink items-center gap-0.5">
      {questions.map((question, index) => {
        const done = answered(question)
        const name = question.header || `Question ${index + 1}`
        return (
          <button
            key={question.id}
            type="button"
            role="tab"
            tabIndex={-1}
            aria-selected={index === at}
            aria-label={`${name}${done ? ", answered" : ""}`}
            title={numbered || name.length > 18 ? name : undefined}
            data-question-tab={question.id}
            data-answered={done || undefined}
            onClick={() => onStep(index)}
            className={cn(
              "pressable flex h-6 min-w-0 items-center gap-1 px-1.5 text-label transition-colors duration-100",
              index === at ? "bg-fill-selected text-foreground" : "text-faint hover:bg-fill-hover hover:text-foreground",
              done && index !== at && "text-muted-foreground"
            )}
          >
            {done ? <CheckIcon aria-hidden className="size-3 shrink-0" /> : null}
            <span className={cn("truncate", !numbered && "max-w-32")}>{numbered ? index + 1 : name}</span>
          </button>
        )
      })}
    </span>
  )
}

const ROW = "pressable flex w-full min-w-0 items-start gap-2.5 px-2 py-1.5 text-left transition-colors duration-100 focus-visible:-outline-offset-2 disabled:opacity-50 pointer-coarse:min-h-11 pointer-coarse:items-center"

/** ↑/↓ walk the list's rows, as a list of choices does. */
function walkRows(event: KeyboardEvent<HTMLDivElement>) {
  if ((event.key !== "ArrowDown" && event.key !== "ArrowUp") || event.metaKey || event.ctrlKey || event.altKey) return
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-question-option], [data-question-own] input")]
  const here = rows.findIndex((row) => row === document.activeElement)
  const next = rows[here === -1 ? 0 : Math.min(rows.length - 1, Math.max(0, here + (event.key === "ArrowDown" ? 1 : -1)))]
  if (!next) return
  event.preventDefault()
  next.focus()
}

/**
 * One question: its words, its answers as rows with the number key that picks each, and a row for words of the person's
 * own where the question takes them. `onPick` and `onType` change the answer; `onNext` is Enter in the field.
 */
export function QuestionStep({
  question,
  values,
  disabled,
  onPick,
  onType,
  onNext,
  onSend,
}: {
  question: LiveInputQuestion
  values: readonly string[]
  disabled?: boolean
  onPick: (value: string) => void
  onType: (text: string) => void
  onNext: () => void
  onSend?: () => void
}) {
  const many = question.valueType === "string-array"
  const typed = !question.options.length || question.allowOther
  const optionValues = new Set(question.options.map((option) => option.value ?? option.label))
  const own = values.find((value) => !optionValues.has(value)) ?? ""
  const field = useRef<HTMLInputElement>(null)
  const words = question.question || question.header
  const titleId = `question-${question.id}-words`
  // A question answered only in words takes the keys as it comes, when the card has them.
  useEffect(() => {
    if (question.options.length || disabled) return
    const card = field.current?.closest("[data-ask-card], [data-inbox-questions]")
    if (card && card.contains(document.activeElement)) field.current?.focus({ preventScroll: true })
  }, [question.id, question.options.length, disabled])
  const ownKey = question.options.length + 1
  return (
    <fieldset data-question={question.id} className="animate-switch flex min-w-0 flex-col gap-2">
      <legend className="sr-only">{words}</legend>
      <p id={titleId} aria-hidden className="max-w-prose text-ui leading-snug font-medium text-foreground/90">
        {words}
        {many ? <span className="ml-2 font-normal text-faint">Pick any that apply</span> : null}
      </p>
      <div role={many ? "group" : "radiogroup"} aria-labelledby={titleId} onKeyDown={walkRows} className="-mx-2 flex min-w-0 flex-col">
        {question.options.map((option, index) => {
          const value = option.value ?? option.label
          const picked = values.includes(value)
          const { words: label, recommended } = optionWords(option.label)
          const n = index + 1
          return (
            <button
              key={value}
              type="button"
              role={many ? "checkbox" : "radio"}
              aria-checked={picked}
              aria-keyshortcuts={n <= 9 ? String(n) : undefined}
              data-question-option={value}
              data-ask-choice={n <= 9 ? n : undefined}
              data-key-hint={n <= 9 ? n : undefined}
              data-recommended={recommended || undefined}
              disabled={disabled}
              onClick={() => onPick(value)}
              className={cn(ROW, picked ? "bg-fill-selected" : "hover:bg-fill-hover")}
            >
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-ui leading-snug break-words text-foreground">
                  {label}
                  {recommended ? <span data-recommended-tag className="ml-2 text-label whitespace-nowrap text-faint">Recommended</span> : null}
                </span>
                {option.description && option.description !== option.label ? <span className="text-label leading-snug text-muted-foreground">{option.description}</span> : null}
              </span>
              <CheckIcon aria-hidden className={cn("mt-0.5 size-3.5 shrink-0 text-foreground transition-opacity duration-100", picked ? "opacity-100" : "opacity-0")} />
            </button>
          )
        })}
        {typed ? (
          <label
            data-question-own
            data-ask-choice={question.options.length && ownKey <= 9 ? ownKey : undefined}
            data-key-hint={question.options.length && ownKey <= 9 ? ownKey : undefined}
            className={cn(ROW, "cursor-text items-center py-0 focus-within:bg-fill-hover", own ? "bg-fill-selected focus-within:bg-fill-selected" : "hover:bg-fill-hover")}
          >
            <input
              ref={field}
              type={question.isSecret ? "password" : question.valueType === "number" || question.valueType === "integer" ? "number" : "text"}
              step={question.valueType === "integer" ? 1 : undefined}
              value={question.options.length ? own : (values[0] ?? "")}
              disabled={disabled}
              aria-label={question.options.length ? `${words}: your own answer` : words}
              placeholder={question.options.length ? "Something else" : "Type your answer"}
              onChange={(event) => onType(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing || event.defaultPrevented) return
                event.preventDefault()
                event.stopPropagation()
                if ((event.metaKey || event.ctrlKey) && onSend) onSend()
                else onNext()
              }}
              className="h-8 min-w-0 flex-1 bg-transparent text-ui text-foreground outline-none placeholder:text-faint pointer-coarse:h-11 pointer-coarse:text-prose"
            />
            {own && question.options.length ? <CheckIcon aria-hidden className="size-3.5 shrink-0 text-foreground" /> : null}
          </label>
        ) : null}
      </div>
    </fieldset>
  )
}

/**
 * The agent's questions, a question at a time over the composer: a tab each, 1–9 for the answers, a single-choice pick
 * moving on to the next question with no answer, ←/→ between them, and Send answers (⌘↩) once every question it needs is
 * answered, Send taking the keys once the last is. Later (Esc) only folds the card; Decline answers nothing, and the agent
 * goes on without the answers.
 */
export function QuestionPermission({
  permission,
  onAnswer = (answers) => acp.answerPermission(null, answers ?? undefined),
}: {
  permission: LivePermissionRequest
  onAnswer?: (answers: Record<string, string[]> | null) => void | Promise<void>
}) {
  const [answering, setSubmitting] = useState(false)
  // Answered from another window, or before this card drew again: still on its way to the device that asked.
  const submitting = useAnswerSending(permission.id) || answering
  const held = useAnswerHeld(permission.id)
  const harness = useAcp((state) => activeLiveAcp(state)?.harness)
  const elsewhere = useAcp((state) => activeLiveAcp(state)?.elsewhere)
  const labels = useHarnessLabels()
  const answer = (values: Record<string, string[]> | null) => {
    if (submitting) return
    setSubmitting(true)
    void Promise.resolve(onAnswer(values)).finally(() => setSubmitting(false))
  }
  const form = useQuestionSteps(permission.questions ?? EMPTY_QUESTIONS)
  const ready = form.complete()
  const send = () => {
    if (ready) answer(form.payload())
  }
  const count = form.shown.length
  const current = form.current
  const exit = useExit<HTMLDivElement>(`question:${permission.id}`, { transcript: true })
  const asked = askedWords(permission.title, harness ? (labels[harness] ?? harness) : undefined, count)
  return (
    <div ref={exit}>
      <AskCard
        askKey={`question:${permission.id}`}
        at={form.at}
        steps={count}
        onStep={form.setAt}
        busy={submitting}
        summary={count > 1 ? `${count} questions wait for your answers` : "A question waits for your answer"}
        head={
          <>
            {harness ? (
              <span aria-hidden className="flex size-4 shrink-0 items-center justify-center text-muted-foreground [&_svg]:size-3.5">
                <HarnessIcon harness={harness} />
              </span>
            ) : null}
            <span data-question-asker className="min-w-0 truncate">{asked}</span>
          </>
        }
        nav={<QuestionTabs questions={form.shown} at={form.at} answered={(question) => form.answered(question)} onStep={form.setAt} />}
        onSend={send}
        footer={
          <>
            {held ? (
              // Held while the device that asked can't be reached: taken back, the card asks again.
              <AskQuiet data-answer-take-back onClick={() => void takeBackAnswer(permission.id)}>Take back</AskQuiet>
            ) : (
              <AskQuiet data-question-decline title="Answer none of these: the agent goes on without them" disabled={submitting} onClick={() => answer(null)}>
                {DECLINE}
              </AskQuiet>
            )}
            <AskSend label={submitting ? "Sending…" : "Send answers"} ready={ready} busy={submitting} onSend={send} />
          </>
        }
      >
        {current ? (
          <QuestionStep
            key={current.id}
            question={current}
            values={form.answers[current.id] ?? EMPTY_VALUES}
            disabled={submitting}
            onPick={(value) => form.pick(current, value)}
            onType={(text) => form.type(current, text)}
            onNext={form.next}
            onSend={send}
          />
        ) : null}
        {held ? <p data-answer-sending className="text-label text-faint">{heldAnswerWords(elsewhere)}</p> : null}
      </AskCard>
    </div>
  )
}

const EMPTY_QUESTIONS: NonNullable<LivePermissionRequest["questions"]> = []
const EMPTY_VALUES: readonly string[] = []
