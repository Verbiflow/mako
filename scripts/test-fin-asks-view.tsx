/** @jsxRuntime automatic */
import assert from "node:assert/strict"
import { apexSnapshot } from "@/dev/mock-apex-thread"
import { applyLiveSnapshot } from "@/state/live-recovery"
import { renderToStaticMarkup } from "react-dom/server"
import { askWords, childGroup, childLine, finLine, openAsk, rollup, rollupLabel } from "@mako/host/contracts/children"
import type { ChildState } from "@mako/host/contracts/agents"
import type { NativeAgent } from "@mako/host/contracts/native-agents"
import type { FinInboxItem } from "../src/state/inbox"

/**
 * A Fin that waits on the person, wherever "Needs you" shows (`fin-asks.ts`, the rail's rows, the Fin's own composer,
 * the Shiver card's and the Inbox's answers), without a window:
 * - its rail row says on what under its name, the question alone; its tab names it; a folded Apex hangs no Fins;
 * - opened in its Apex, its ask stands over its own composer with its answers, which reach the Apex's host; an approval
 *   its own conversation holds is that conversation's one card, never drawn twice;
 * - done with a decision: the person's reads "Done · needs you" with its options, the recommended first and labelled,
 *   and counts under needs you; one its Apex decides says it asks the Thread that started it and counts as done; the
 *   Inbox lists the person's alone, in its own words, and answers it in place.
 */

const responds: Array<{ apex: string; fin: string; ask: string; option?: number; allow?: boolean }> = []
const bridge = {
  agentsRespond: async (apex: string, input: { fin: string; ask: string; option?: number; allow?: boolean }) => {
    responds.push({ apex, fin: input.fin, ask: input.ask, ...(input.option !== undefined && { option: input.option }), ...(input.allow !== undefined && { allow: input.allow }) })
    return { ok: true }
  },
}
Object.defineProperty(globalThis, "window", { value: { mako: bridge }, configurable: true })
const { answerFin, finRowLine, personAsks, shownFinAsks } = await import("../src/state/fin-asks")
const { FinAskRow } = await import("../src/components/composer/fin-asks")
const { FinAnswerButtons } = await import("../src/components/viewer/fin-answer-buttons")
const { ApexAsks } = await import("../src/components/rail/apex-asks")
const { AskRow } = await import("../src/components/inbox/inbox-rows")

const html = (node: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(node)
/** Each answer button's value and words, its number key's cap left out. */
const answersOf = (markup: string, attr: string) => [...markup.matchAll(new RegExp(`<button[^>]*${attr}="([^"]+)"[^>]*>(.*?)</button>`, "g"))].map((match) => [match[1]!, match[2]!.replace(/<kbd[^>]*>.*?<\/kbd>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()])
const APEX = "c-apex"
const QUESTION = "Which tone for the quiet-hours notice? Plain or friendly?"
// SAFETY: below, Fins and their states as an Apex's roster lists them, with only the fields the rows read.
const fin = (thread: string, title: string, state: ChildState): NativeAgent => ({ nativeId: `n-${thread}`, bindingId: "b", provider: "codex", title, observedAt: 0, child: { thread, state } }) as never
// SAFETY: a question's ask, its id and answers, the fields the rows and the rollup read.
const tone: ChildState = { kind: "blocked", on: "person", question: QUESTION, ask: { kind: "question", id: "q-tone", options: [{ label: "Plain" }, { label: "Friendly" }] } } as never
// SAFETY: an approval's ask, its id and answers, the fields the rows and the rollup read.
const approval: ChildState = { kind: "blocked", on: "approval", question: "Approve: npm ci", ask: { kind: "approval", id: "a-npm", options: [{ label: "Allow" }, { label: "Refuse" }] } } as never
const merge = { kind: "report", id: "r-371", options: [{ label: "Merge" }, { label: "Leave open" }], recommended: 0 } as const
// SAFETY: a finished Fin's decision for the person, the fields the rows and the rollup read.
const decided: ChildState = { kind: "ended", outcome: "done", decision: { question: "Merge #371 into main?", on: "person", ask: merge } } as never
// SAFETY: a finished Fin's decision for the Thread that started it, the fields the rows and the rollup read.
const led: ChildState = { kind: "ended", outcome: "done", decision: { question: "Ship the cached list or the fresh read on pull?", on: "lead", ask: { kind: "report", id: "r-pull", options: [{ label: "Cached" }, { label: "Fresh" }] } } } as never
const quiet = fin("f-quiet", "Quiet-hours notice", tone)
const sheet = fin("f-sheet", "Sheet motion", approval)
const swipe = fin("f-swipe", "Thread list swipe", decided)
const pull = fin("f-pull", "Pull to refresh", led)
const children = [quiet, sheet, swipe, pull]
const owner = apexSnapshot()
applyLiveSnapshot({ ...owner, session: { ...owner.session, id: APEX }, threadId: "apex", nativeAgents: { agents: children, limited: false } })

// 1. The rail: each asking Fin's row says on what, under its name; a folded Apex hangs none.
assert.equal(finRowLine(quiet), QUESTION)
assert.equal(finRowLine(sheet), "Approve: npm ci")
assert.equal(finRowLine(swipe), "Merge #371 into main?", "the question alone: the fin already says it needs you")
assert.equal(html(<ApexAsks apex="apex" apexTitle="Mobile polish" />), "", "a folded Apex hangs no Fins")
// Its tab names what it waits on.
assert.equal(childLine(tone), QUESTION)

// 2. Opened in its Apex: its ask over its own composer, its answers there, and an answer reaching the Apex's host.
const asks = personAsks(children)
assert.deepEqual(asks.map((ask) => [ask.title, ask.question, ask.done ?? false]), [["Quiet-hours notice", QUESTION, false], ["Sheet motion", "Approve: npm ci", false], ["Thread list swipe", "Merge #371 into main?", true]], "the person's asks, a done Fin's decision too; the Apex's own decision isn't theirs")
{
  const shown = shownFinAsks(asks, children, "f-quiet", false)
  assert.deepEqual(shown.asks.map((ask) => ask.fin), ["f-quiet"], "the opened Fin's own ask")
  const row = html(<FinAskRow apex={APEX} ask={shown.asks[0]!} />)
  assert.match(row, new RegExp(`<p[^>]*>${QUESTION.replace(/[?]/g, "\\?")}</p>`))
  assert.deepEqual([...row.matchAll(/data-ask-choice="(\d)"[^>]*data-fin-answer="(\d)"[^>]*>([^<]+)</g)].map((match) => [match[1], match[2], match[3]]), [["1", "0", "Plain"], ["2", "1", "Friendly"]], "its answers, each with its number key")
  assert.equal(await answerFin(APEX, shown.asks[0]!, { option: 1 }), true)
  assert.deepEqual(responds.at(-1), { apex: APEX, fin: "f-quiet", ask: "q-tone", option: 1 }, "Friendly reaches the Apex's host for this Fin")
}
// An approval its own conversation holds shows once, by that conversation's card.
assert.deepEqual(shownFinAsks(asks, children, "f-sheet", true), { asks: [] }, "the approval shows once, by its own conversation's card")
assert.deepEqual(shownFinAsks(asks, children, "f-sheet", false).asks.map((ask) => ask.ask.id), ["a-npm"], "held nowhere else, it's answered here")
assert.deepEqual(shownFinAsks([], [quiet], "f-quiet", false), { asks: [], waits: QUESTION }, "nothing to answer here: it still says on what it waits")
assert.deepEqual(shownFinAsks(asks, children, undefined, false), { asks: [] }, "no Fin opened, none of its asks")

// 3. Done · needs you: the person's decision counts under needs you, its options with the recommended first; the Apex's
// counts as done and says it asks the Thread that started it.
{
  assert.equal(childGroup(decided), "needs")
  assert.equal(childGroup(led), "done", "the Apex's decision stands under done")
  assert.equal(askWords(openAsk(decided)!), "Done · needs you: Merge #371 into main?")
  assert.equal(finLine(led), "Asks the Thread that started it: Ship the cached list or the fresh read on pull?", "the Apex's decision reads as asking it")
  assert.equal(finLine(decided), "Done · needs you: Merge #371 into main?")
  assert.equal(rollupLabel(rollup([swipe, pull, quiet])), "3 Fins: 2 need you · 1 done", "the person's decision counts as needs you, the Apex's as done")
  const buttons = (ask: typeof merge | { kind: "report"; id: string; options: { label: string }[]; recommended: number }) =>
    // SAFETY: a report's ask, its kind, id, options and the recommended one, all the buttons read.
    [...html(<FinAnswerButtons agent={swipe} ask={ask as never} apexTitle="Mobile polish" sent={undefined} send={() => {}} typed={false} />).matchAll(/data-fin-answer="(\d)"( data-recommended="true")?[^>]*>([^<]+)(?:<span[^>]*>([^<]+)<\/span>)?/g)].map((match) => [match[1], match[3] + (match[4] ? ` ${match[4]}` : ""), Boolean(match[2])])
  assert.deepEqual(buttons(merge), [["0", "Merge Recommended", true], ["1", "Leave open", false]], "its options as buttons, the recommended one first and labelled")
  assert.deepEqual(buttons({ kind: "report", id: "r", options: [{ label: "Leave open" }, { label: "Merge" }], recommended: 1 }), [["1", "Merge Recommended", true], ["0", "Leave open", false]], "recommended first wherever it stands")
}

// 4. The Inbox: the person's decision in its own words, its buttons, answered in place.
{
  const asked = asks.find((ask) => ask.fin === "f-swipe")!
  const item: FinInboxItem = { kind: "fin", key: `fin:f-swipe:${asked.ask.id}`, title: asked.title, harness: asked.harness, question: askWords(asked), since: 0, apex: { thread: "apex", title: "Mobile polish", conversation: APEX }, ask: asked, agent: swipe }
  const row = html(<AskRow item={item} selected onSelect={() => {}} />)
  assert.match(row, /data-inbox-kind="fin"/)
  assert.match(row, /Mobile polish/, "where it is")
  assert.match(row, /Merge #371 into main\?/, "its words")
  assert.match(row, /<p data-ask-question="true"[^>]*>Merge #371 into main\?<\/p>/, "its question in its own words")
  assert.doesNotMatch(row.replace(/<[^>]+>/g, " "), /Done · needs you/, "without the state the mark and the section say")
  assert.deepEqual(answersOf(row, "data-inbox-answer"), [["0", "Merge Recommended"], ["1", "Leave open"]], "its options as buttons, the recommended one labelled")
  const retained = { ...asked, question: "Include the old format?", ask: { ...asked.ask, subject: "#372" } }
  assert.match(html(<AskRow item={{ ...item, ask: retained }} selected onSelect={() => {}} />), /#372 · Include the old format\?/)
  assert.match(html(<FinAskRow apex={APEX} ask={retained} />), /#372 · Include the old format\?/)
  assert.equal(await answerFin(APEX, asked, { option: 0 }), true)
  assert.deepEqual(responds.at(-1), { apex: APEX, fin: "f-swipe", ask: "r-371", option: 0 }, "the answer reaches the Apex's host")
}

console.log("Fin asks: the rail says on what, the Fin's own composer answers it, an approval once, Done · needs you recommended first, the Apex's decision under done, the Inbox in its own words")
