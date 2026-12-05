import type { LiveInputQuestion } from "@mako/host/contracts/live-questions"

/*
 * Question forms the fixtures ask (`mock-bridge.ts` over the desk's composer, `mock-apex-thread.ts`'s `&ask=questions` on
 * the phone), for `test-question-card-ui.mjs`.
 */

/**
 * Three questions as an agent words them under its generic title: the first with long technical answers, one marked
 * "(Recommended)" in its words, another with its mark at the end and short descriptions, the last with no words of the
 * person's own.
 */
export const WAKE_QUESTIONS_TITLE = "The agent has 3 questions."
export const WAKE_QUESTIONS: LiveInputQuestion[] = [
  { id: "hold", header: "Hold digests", question: "For the awaitingPerson wake barrier in agent-wakes.ts, what should hold routine Fin digests?", isSecret: false, allowOther: true, options: [
    { label: "(Recommended) Structured waits (ask_question / approvals) + plain-text question detection on idle top-level Threads (with a hold timeout fallback)", description: "" },
    { label: "Structured waits only (ask_question / approvals — 100% deterministic, never guesses on plain text)", description: "" },
  ] },
  { id: "timeout", header: "Timeout", question: "How long should a held digest wait before it's delivered anyway?", isSecret: false, allowOther: true, options: [
    { label: "10 minutes", description: "Long enough for a person reading the question" },
    { label: "30 minutes (Recommended)", description: "Matches the idle sweep" },
    { label: "Never: hold until answered", description: "" },
  ] },
  { id: "scope", header: "Scope", question: "Which Threads should the barrier apply to?", isSecret: false, allowOther: false, options: [
    { label: "Top-level Threads only", description: "" },
    { label: "Every Thread, Fins included", description: "" },
  ] },
]

/** One question, its recommended answer marked as Claude marks it. */
export const PORT_QUESTION: LiveInputQuestion[] = [
  { id: "port", header: "Port", question: "Which port should the dev server listen on?", isSecret: false, allowOther: true, options: [
    { label: "5173 (Recommended)", description: "Vite's default, nothing else uses it here" },
    { label: "3000", description: "What the old setup used" },
  ] },
]
