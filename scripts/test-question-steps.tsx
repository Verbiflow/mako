/** @jsxRuntime automatic */
import assert from "node:assert/strict"
import { renderToStaticMarkup } from "react-dom/server"
import type { LiveInputQuestion } from "@mako/host/contracts/live-questions"
import { askedWords, answeredQuestion, answersComplete, answersPayload, asksWords, initialAnswers, nextStep, pickAnswer, typeAnswer, type Answers } from "../src/lib/question-steps"
import { optionWords } from "../src/lib/question-options"
import { AskCard, AskChoice } from "../src/components/composer/ask-stepper"
import { DECLINE, QuestionStep, QuestionTabs } from "../src/components/composer/question-form"
import { askLater, askNow } from "../src/state/ask-later"
import { PORT_QUESTION, WAKE_QUESTIONS, WAKE_QUESTIONS_TITLE } from "../src/dev/mock-questions"

/**
 * What an agent asks the person, a question at a time (`question-steps.ts`, `question-form.tsx`, `ask-stepper.tsx`, the
 * phone's dock), without a window:
 * - the head names who asks unless the agent's own title says more; a tab per question, ticked once answered; one
 *   question has no tabs;
 * - an answer's "(Recommended)" is a tag beside its words while the agent hears the label as it wrote it; each answer
 *   has its number key, the own-words row the number after them;
 * - a single-choice pick moves on to the next question with no answer, a question of several takes more and waits, and
 *   from the last the form goes to Send; Send is ready only once every question is answered; what's sent is each
 *   question still asked, its values trimmed;
 * - Later folds the card to a line, Answer brings it back as it was; Decline answers nothing.
 */

const html = (node: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(node)
const RETRY: LiveInputQuestion[] = [
  { id: "scope", header: "Scope", question: "Which part should the change cover?", isSecret: false, allowOther: false, options: [
    { label: "Only the retry module", description: "src/net/retry.ts and its test" },
    { label: "Every caller", description: "The webhooks and the sync job too" },
  ] },
  { id: "backoff", header: "Backoff", question: "How should waits between attempts grow?", isSecret: false, allowOther: true, options: [
    { label: "Exponential", description: "1s, 2s, 4s, with jitter" },
    { label: "Linear", description: "1s, 2s, 3s" },
    { label: "Fixed", description: "1s every time" },
  ] },
  { id: "checks", header: "Checks", question: "Which checks should run before I call it done?", isSecret: false, allowOther: false, valueType: "string-array", options: [
    { label: "Unit tests", description: "" },
    { label: "Lint", description: "" },
    { label: "Typecheck", description: "" },
  ] },
  { id: "name", header: "Branch", question: "What should the branch be called?", isSecret: false, allowOther: false, options: [] },
]
const q = (questions: LiveInputQuestion[], id: string) => questions.find((question) => question.id === id)!

// 1. The head: who asks how much, or the agent's own title when it says more.
assert.equal(askedWords(WAKE_QUESTIONS_TITLE, "Claude Code", 3), "Claude Code asks 3 questions", "a generic title gives way to who asks")
assert.equal(askedWords("Claude has a question", "Claude Code", 1), "Claude Code asks")
assert.equal(askedWords("Questions", undefined, 2), "The agent asks 2 questions")
assert.equal(askedWords("Before I change the retry logic", "Claude Code", 4), "Before I change the retry logic", "an agent's own title that says more is kept")
assert.equal(asksWords("Codex", 3), "Codex asks 3 questions", "the phone's head says the same")
assert.equal(asksWords("Codex", 1), "Codex asks")

// 2. "(Recommended)" is a tag, not the answer's words; the agent hears the label as it wrote it.
assert.deepEqual(optionWords(WAKE_QUESTIONS[0]!.options[0]!.label), { words: "Structured waits (ask_question / approvals) + plain-text question detection on idle top-level Threads (with a hold timeout fallback)", recommended: true })
assert.deepEqual(optionWords("30 minutes (Recommended)"), { words: "30 minutes", recommended: true })
assert.deepEqual(optionWords("5173 (Recommended)"), { words: "5173", recommended: true })
assert.deepEqual(optionWords("Exponential"), { words: "Exponential", recommended: false })
{
  const step = html(<QuestionStep question={WAKE_QUESTIONS[0]!} values={[]} onPick={() => {}} onType={() => {}} onNext={() => {}} />)
  assert.ok(!/\(Recommended\) Structured/.test(step.replace(/data-question-option="[^"]*"/g, "")), "the drawn words leave the mark out")
  assert.match(step, /<span data-recommended-tag="true"[^>]*>Recommended<\/span>/, "and draw it as a tag")
  assert.match(step, /data-question-option="\(Recommended\) Structured waits/, "the answer's value is the label as it came")
  assert.deepEqual([...step.matchAll(/data-ask-choice="(\d)"/g)].map((match) => match[1]), ["1", "2", "3"], "each answer its number, the own-words row the next")
  assert.match(step, /<label data-question-own="true" data-ask-choice="3"/)
  assert.doesNotMatch(step, /lucide-shield-question/, "no shield: a question isn't a security prompt")
  const scope = html(<QuestionStep question={WAKE_QUESTIONS[2]!} values={[]} onPick={() => {}} onType={() => {}} onNext={() => {}} />)
  assert.doesNotMatch(scope, /data-question-own/, "a question that takes no words of the person's own has no row for them")
  const retry = html(<QuestionStep question={RETRY[0]!} values={[]} onPick={() => {}} onType={() => {}} onNext={() => {}} />)
  assert.match(retry, /Only the retry module<\/span><span[^>]*>src\/net\/retry\.ts and its test<\/span>/, "an answer's words and what it means are its own")
  const checks = html(<QuestionStep question={RETRY[2]!} values={["Unit tests", "Typecheck"]} onPick={() => {}} onType={() => {}} onNext={() => {}} />)
  assert.match(checks, /role="group" aria-labelledby=/, "several answers are a group of checkboxes")
  assert.deepEqual([...checks.matchAll(/role="checkbox" aria-checked="true"[^>]*data-question-option="([^"]+)"/g)].map((match) => match[1]), ["Unit tests", "Typecheck"], "1 and 3 both picked")
  const port = html(<QuestionStep question={PORT_QUESTION[0]!} values={["5173 (Recommended)"]} onPick={() => {}} onType={() => {}} onNext={() => {}} />)
  assert.match(port, /role="radio" aria-checked="true"[^>]*data-question-option="5173 \(Recommended\)"[^>]*data-recommended="true"/, "a pick is checked and ticked")
}

// 3. Tabs: a tab per question, the one on screen selected, an answered one ticked; one question has none.
{
  const tabs = (at: number, given: Answers) =>
    [...html(<QuestionTabs questions={WAKE_QUESTIONS} at={at} answered={(question) => answeredQuestion(question, given)} onStep={() => {}} />).matchAll(/<button[^>]*aria-selected="(true|false)"[^>]*data-question-tab="(\w+)"( data-answered="true")?[^>]*>(?:<svg[^>]*>.*?<\/svg>)?<span[^>]*>([^<]+)<\/span>/g)].map((match) => [match[4], match[1] === "true", Boolean(match[3])])
  assert.deepEqual(tabs(0, {}), [["Hold digests", true, false], ["Timeout", false, false], ["Scope", false, false]], "a tab per question, the first on screen")
  const one = pickAnswer({}, WAKE_QUESTIONS[0]!, WAKE_QUESTIONS[0]!.options[0]!.label)
  assert.deepEqual(tabs(1, one), [["Hold digests", false, true], ["Timeout", true, false], ["Scope", false, false]], "the answered question's tab is ticked")
  assert.match(html(<QuestionTabs questions={WAKE_QUESTIONS} at={1} answered={() => false} onStep={() => {}} />), /data-ask-steps="2\/3"/)
  assert.equal(html(<QuestionTabs questions={PORT_QUESTION} at={0} answered={() => false} onStep={() => {}} />), "", "one question has no tabs")
}

// 4. The steps: a single-choice pick moves on, several wait, the last goes to Send; Send waits for every answer.
{
  let given = initialAnswers(RETRY)
  assert.deepEqual(given, {}, "no defaults, no answers")
  assert.equal(answersComplete(RETRY, given), false, "nothing to send before the answers")
  given = pickAnswer(given, q(RETRY, "scope"), "Only the retry module")
  assert.equal(nextStep(RETRY, given, "scope"), 1, "a single-choice pick moving on by itself")
  given = pickAnswer(given, q(RETRY, "backoff"), "Exponential")
  assert.equal(nextStep(RETRY, given, "backoff"), 2)
  given = pickAnswer(given, q(RETRY, "checks"), "Unit tests")
  given = pickAnswer(given, q(RETRY, "checks"), "Typecheck")
  assert.deepEqual(given.checks, ["Unit tests", "Typecheck"], "a question of several answers takes more")
  given = pickAnswer(given, q(RETRY, "checks"), "Lint")
  given = pickAnswer(given, q(RETRY, "checks"), "Lint")
  assert.deepEqual(given.checks, ["Unit tests", "Typecheck"], "a second pick takes one back")
  given = pickAnswer(given, q(RETRY, "backoff"), "Linear")
  assert.deepEqual(given.backoff, ["Linear"], "a single-choice question keeps one")
  given = pickAnswer(given, q(RETRY, "backoff"), "Exponential")
  assert.equal(answersComplete(RETRY, given), false, "the typed question still waits")
  given = typeAnswer(given, q(RETRY, "name"), "retry-backoff ")
  assert.equal(nextStep(RETRY, given, "name"), "send", "Enter on the last question moves to Send")
  assert.equal(answersComplete(RETRY, given), true, "Send ready once every question is answered")
  assert.deepEqual(answersPayload(RETRY, given), { scope: ["Only the retry module"], backoff: ["Exponential"], checks: ["Unit tests", "Typecheck"], name: ["retry-backoff"] }, "the answers the agent hears, trimmed")
  // Answering out of order: the next is the first after this one still unanswered, else the one after.
  const skipped = pickAnswer({ name: ["x"] }, q(RETRY, "scope"), "Every caller")
  assert.equal(nextStep(RETRY, skipped, "scope"), 1)
  assert.equal(nextStep(RETRY, { scope: ["a"], backoff: ["b"], checks: ["c"], name: ["d"] }, "scope"), 1, "all answered: the one after")
  assert.equal(nextStep(PORT_QUESTION, { port: ["3000"] }, "port"), "send", "one question goes straight to Send")
}

// The agent's own words: the own-words row of a single-choice question replaces its pick; a question of several keeps its picks.
{
  const timeout = q(WAKE_QUESTIONS, "timeout")
  let given = pickAnswer({}, timeout, "10 minutes")
  given = typeAnswer(given, timeout, "45 minutes")
  assert.deepEqual(given.timeout, ["45 minutes"], "own words take the place of a single pick")
  assert.deepEqual(typeAnswer(given, timeout, "").timeout, [], "cleared, nothing is answered")
  const many: LiveInputQuestion = { ...q(RETRY, "checks"), allowOther: true }
  assert.deepEqual(typeAnswer({ checks: ["Lint"] }, many, "e2e").checks, ["Lint", "e2e"], "beside several picks they're one more")
  assert.deepEqual(typeAnswer({}, q(RETRY, "name"), "a").name, ["a"], "a question answered only in words takes them whole")
  // The wake form as an agent words it: the agent hears its mark back.
  const wake = { hold: [WAKE_QUESTIONS[0]!.options[0]!.label], timeout: ["45 minutes"], scope: ["Every Thread, Fins included"] }
  assert.equal(answersComplete(WAKE_QUESTIONS, wake), true)
  assert.deepEqual(answersPayload(WAKE_QUESTIONS, wake), {
    hold: ["(Recommended) Structured waits (ask_question / approvals) + plain-text question detection on idle top-level Threads (with a hold timeout fallback)"],
    timeout: ["45 minutes"],
    scope: ["Every Thread, Fins included"],
  }, "the agent hears its own words back, its mark included")
  assert.deepEqual(answersPayload(PORT_QUESTION, { port: ["5173 (Recommended)"] }), { port: ["5173 (Recommended)"] })
  // Questions asked only on an earlier answer, and defaults.
  const when: LiveInputQuestion[] = [
    { id: "go", header: "Go", question: "Go on?", isSecret: false, allowOther: false, options: [{ label: "Yes", description: "" }, { label: "No", description: "" }] },
    { id: "why", header: "Why", question: "Why not?", isSecret: false, allowOther: false, options: [], when: [{ key: "go", op: "eq", value: "No" }] },
    { id: "tag", header: "Tag", question: "Tag?", isSecret: false, allowOther: false, options: [], defaultValues: ["v1"], required: false },
  ]
  assert.deepEqual(initialAnswers(when), { tag: ["v1"] }, "a question's defaults to begin with")
  assert.equal(answersComplete(when, { go: ["Yes"] }), true, "a question not asked on this answer isn't waited for")
  assert.equal(answersComplete(when, { go: ["No"] }), false, "asked on this one, it is")
  assert.deepEqual(answersPayload(when, { go: ["Yes"], why: ["stale"], tag: [" "] }), { go: ["Yes"] }, "only the questions still asked, none left empty")
}

// 5. The card: its keys and Send; Later folds it to a line, Answer brings it back; Decline answers nothing.
{
  const card = () =>
    html(
      <AskCard askKey="question:q1" at={2} steps={4} summary="4 questions wait for your answers" head={<span>Before I change the retry logic</span>} footer={<button data-question-decline>{DECLINE}</button>}>
        <AskChoice n={1}>Unit tests</AskChoice>
        <AskChoice n={10}>Tenth</AskChoice>
      </AskCard>
    )
  const open = card()
  assert.match(open, /data-ask-card="question:q1"/)
  assert.match(open, /data-ask-steps="3\/4"/, "where it stands")
  assert.match(open, /data-ask-later-button="true"[^>]*>Later<\/button>/, "Later is the card's")
  assert.match(open, /data-question-decline="true">Decline<\/button>/)
  assert.match(open, /data-ask-choice="1"[^>]*aria-keyshortcuts="1"/, "an answer has its number key")
  assert.doesNotMatch(open, /data-ask-choice="10"/, "past 9 an answer has no key")
  askLater("question:q1")
  const folded = card()
  assert.match(folded, /data-ask-later="question:q1"/, "Later folds the card to a line")
  assert.match(folded, /4 questions wait for your answers/)
  assert.match(folded, /data-ask-now="true"[^>]*>Answer<\/button>/)
  assert.doesNotMatch(folded, /data-ask-card=/, "nothing of the card stands while it's folded")
  askNow("question:q1")
  assert.match(card(), /data-ask-steps="3\/4"/, "Answer brings it back where it was")
  assert.equal(DECLINE, "Decline")
}

console.log("Question steps: the head, tabs, a quiet Recommended, numbered answers, moving on, several picks, own words, Send, Later and Decline")
