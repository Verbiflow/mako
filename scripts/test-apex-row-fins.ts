import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { childEntry, ThreadParentSchema, type ChildState } from "@mako/host/contracts/agents"
import { childGroup, childStateOf, childWord, openAsk, orderedChildren, rollup, rollupLabel } from "@mako/host/contracts/children"
import type { NativeAgent } from "@mako/host/contracts/native-agents"
import { SessionIdSchema, ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { folderPage, FOLDER_LEAD_ROWS, PAGE_ROWS } from "@/lib/folder-page"
import { apexMark, liveMarkWord, threadStatusLabel } from "@/lib/live-mark-state"
import { apexAskOf, apexHungFins, FINS_SHOWN, pipsCounts, pipsOf, settledWords } from "@/state/fin-pips"
import { hungFins } from "@/web-client/hung-fins"
import type { WebThread } from "@/web-client/threads"

/**
 * An Apex's row and the Fins under it, as the desk's rail and the phone's list draw them, without a window: its status
 * dot wears one ring for its own turn and its Fins' work, and says whose (`apexMark`); folded, its second line is the
 * first ask and how many more (`apexAskOf`); open, its open Fins hang under it, those that need the person first, six at
 * most and the rest counted (`apexHungFins`); the phone hangs the same, each asking Fin once and a placed one as its
 * own row (`hungFins`); the desk's tip and the phone's row count them alike; a folder pages its Threads alike whether
 * or not they lead Fins (`folderPage`). Was `test-fin-pips-ui.mjs` and `test-fin-counts-ui.mjs` in a window.
 */

const T = Date.parse("2026-12-08T09:00:00.000Z")
const apexThread = ThreadIdSchema.parse(randomUUID())
const apexSession = SessionIdSchema.parse(randomUUID())

/** A Fin as its host's roster carries it, started `ago` ms before `T`, standing as `state` says. */
function fin(name: string, state: ChildState, ago: number): NativeAgent {
  const entry = childEntry(
    ThreadParentSchema.parse({
      child: randomUUID(), parent: apexThread, parentSession: apexSession, name, role: "worker", origin: "started",
      asked: { brief: { objective: "Work" }, harness: "claude" }, op: `start-${name}`, startedBy: { kind: "agent", session: apexSession }, createdAt: T - ago,
    }),
    { source: "live", working: state.kind === "working", updatedAt: T - ago, startedAt: T - ago },
    {}
  )
  return { ...entry, title: name, child: { ...entry.child!, state } }
}

const asks = (question: string, id: string): ChildState => ({ kind: "blocked", on: "person", question, ask: { kind: "report", id } })
const working = (step: string): ChildState => ({ kind: "working", step })
/** The Apex scene's twelve: two on the person, five at work (one asking its Apex), two queued, one idle, two done. */
const roster = [
  fin("sheet-motion", asks("Plain or springy?", "report:sheet"), 50 * 60_000),
  fin("tab-bar", asks("Ship the bar before the review?", "report:tab"), 40 * 60_000),
  fin("icons", working("Edit src/icons.tsx"), 45 * 60_000),
  fin("haptics", working("Shell npm run test"), 44 * 60_000),
  fin("keyboard", { kind: "blocked", on: "lead", question: "Which branch?" }, 43 * 60_000),
  fin("insets", working("Read src/insets.ts"), 42 * 60_000),
  fin("scroll", working("Search scroll in src"), 41 * 60_000),
  fin("fonts", { kind: "queued", reason: "tree-running", ahead: 0 }, 10 * 60_000),
  fin("colors", { kind: "queued", reason: "place-full", ahead: 1 }, 9 * 60_000),
  fin("splash", { kind: "idle" }, 30 * 60_000),
  fin("docs", { kind: "ended", outcome: "done", reason: "Done." }, 60 * 60_000),
  fin("lint", { kind: "ended", outcome: "done", reason: "Done." }, 59 * 60_000),
]
const asking = (agents: readonly NativeAgent[]) => agents.filter((agent) => childGroup(childStateOf(agent)) === "needs")
const threads = (agents: readonly NativeAgent[]) => agents.map((agent) => agent.child!.thread)

// One count for every surface: the desk's tip and pips, the phone's row.
const counts = rollup(roster)
assert.equal(rollupLabel(counts), "12 Fins: 2 need you · 5 working · 2 queued · 1 idle · 2 done", "the Apex's tip counts its Fins as `rollup` does")
const pips = pipsOf(roster, counts)
assert.deepEqual(pipsCounts(pips), counts, "the rail's pips count the roster as `rollup` does, one asking its Apex among the working")
assert.equal(rollupLabel(pipsCounts(pipsOf([], counts))), rollupLabel(counts), "and before this window holds the roster, the host's counts say the same words")
assert.equal(settledWords(pips), "12 Fins · 2 done · 1 idle")
assert.equal(childWord({ kind: "idle" }), "Idle", "an idle Fin says it's idle")

// One working mark to a row. The person, on an Apex's row reading "↻ ↻ 6m": "why are there two loaders here?"
const three = { total: 4, needs: 0, working: 3, queued: 0, idle: 1, failed: 0, done: 0 }
assert.deepEqual(apexMark("idle", "Claude Code", three, undefined), { state: "background", label: "3 Fins working", fins: "dot" }, "its turn done while its Fins work: the quieter ring, its words the Fins'")
assert.equal(liveMarkWord("background"), "Waiting on background work")
const own = threadStatusLabel({ kind: "working", since: T })
const both = apexMark("working", own, three, undefined)
assert.deepEqual(both, { state: "working", label: "Working in Mako · 3 Fins working", fins: "dot" }, "its own turn too: one ring, and its words say both")
assert.doesNotMatch(both.label, /^3 Fins/)
assert.deepEqual(apexMark("background", "Waiting on 4 background tasks", { ...three, needs: 1 }, 4), { state: "background", label: "3 Fins working", fins: "dot" }, "waiting between turns on its Fins alone, the wait is theirs")
assert.deepEqual(apexMark("background", "Waiting on 5 background tasks", three, 5), { state: "background", label: "Waiting on 5 background tasks · 3 Fins working", fins: "dot" }, "waiting on more than its Fins, it says both")
assert.deepEqual(apexMark("needs", "A Fin needs you: Plain or springy?", three, undefined), { state: "needs", label: "A Fin needs you: Plain or springy?", fins: "beside" }, "a dot asking for the person keeps its fill and its words, the Fins' ring beside it")
assert.deepEqual(apexMark("idle", "Claude Code", { ...three, working: 0 }, undefined), { state: "idle", label: "Claude Code", fins: undefined }, "with no Fin at work, no ring")

// Folded (the default), the second line is the first ask, in the roster's order, and how many more.
const first = orderedChildren(roster).find((agent) => childGroup(childStateOf(agent)) === "needs")!
assert.deepEqual(apexAskOf(asking(roster)), { text: openAsk(childStateOf(first))!.question, more: 1 })
assert.deepEqual(apexAskOf(asking(roster)), { text: "Plain or springy?", more: 1 }, "its first ask, oldest first, +1")
assert.equal(apexAskOf([]), undefined, "no Fin asks: its counts are the line")

// Open, its open Fins hang under it: those that need the person, then at work, then waiting, six at most.
const hung = apexHungFins(roster, asking(roster))
const open = orderedChildren(roster.filter((agent) => childStateOf(agent).kind !== "ended"))
assert.equal(FINS_SHOWN, 6)
assert.deepEqual(threads(hung.shown), threads(open.slice(0, 6)), "needs you first, then at work, six at most")
assert.deepEqual(threads(hung.shown.slice(0, 2)), threads(asking(roster)), "those that need you lead, oldest first")
assert.equal(hung.more, open.length - 6, "the rest as N more")
for (const done of roster.filter((agent) => childStateOf(agent).kind === "ended")) assert.ok(!hung.shown.includes(done), `a finished Fin isn't listed: ${done.title}`)
const failed = fin("broke", { kind: "ended", outcome: "failed", reason: "The build broke." }, 5 * 60_000)
assert.ok(!apexHungFins([...roster, failed], asking(roster)).shown.includes(failed), "nor a failed one: the Apex's line counts it")
assert.deepEqual(apexHungFins(roster.slice(10), []), { shown: [], more: 0, asks: new Set() }, "every Fin finished: none hang, and the row says so")

// A working Fin goes to needs-you: it joins those under the Apex in their order, and leaves once answered.
const goes = roster[3]!
const asked = roster.map((agent) => (agent === goes ? { ...agent, child: { ...agent.child!, state: asks("Allow network access for npm ci?", "report:net") } } : agent))
assert.equal(rollupLabel(rollup(asked)), "12 Fins: 3 need you · 4 working · 2 queued · 1 idle · 2 done", "the counts move with it")
assert.deepEqual(threads(apexHungFins(asked, asking(asked)).shown.slice(0, 3)), threads(orderedChildren(asking(asked))), "it nests among those that need you, in their order")
assert.equal(apexAskOf(asking(asked))?.more, 2)
const answered = asked.map((agent) => (agent.child!.thread === goes.child!.thread ? roster[3]! : agent))
assert.deepEqual(threads(apexHungFins(answered, asking(answered)).shown), threads(hung.shown), "answered, every row is back where it was")

// The phone's list hangs them alike: folded, each Fin that asks the person, once; open, the rest in play and the finished counted.
const folded = hungFins(roster, [], false)
assert.deepEqual(threads(folded.fins.map((each) => each.agent)).sort(), threads(asking(roster)).sort(), "folded, each asking Fin is one row under its Apex")
assert.deepEqual(folded.fins.map((each) => each.ask?.question), ["Plain or springy?", "Ship the bar before the review?"], "each with its question")
assert.equal(folded.finished, 0)
const phoneOpen = hungFins(roster, [], true)
assert.deepEqual(threads(phoneOpen.fins.slice(0, 2).map((each) => each.agent)), threads(asking(roster)), "open, those that need the person first")
assert.equal(phoneOpen.fins.length, 10, "then every Fin still in play")
assert.equal(phoneOpen.finished, 2, "and the finished as one line")

// A Fin placed on another device, waiting on an approval: its own Thread's row under its Apex, listed once.
const placedFin = fin("docs-sweep", { kind: "blocked", on: "person", question: "Approve: npm run docs:check", ask: { kind: "report", id: "report:docs-sweep:to-person" } }, 3 * 60_000)
// SAFETY: the fields `hungFins` and `placedWaiting` read of a listed Thread; the rest of `WebThread` isn't read here.
const placedRow = { id: placedFin.child!.thread, standing: "waiting" } as WebThread
for (const open of [false, true]) {
  const withPlaced = hungFins([...roster, placedFin], [placedRow], open)
  assert.deepEqual(withPlaced.placed, [placedRow], `its own row hangs under its Apex (${open ? "open" : "folded"})`)
  assert.ok(!withPlaced.fins.some((each) => each.agent === placedFin), `and not an ask row of its Apex's too (${open ? "open" : "folded"})`)
}
const settled: WebThread = { ...placedRow, standing: "idle" }
assert.deepEqual(hungFins([placedFin], [settled], false).placed, [], "one waiting on nobody hangs only once its Apex is open")
assert.deepEqual(hungFins([placedFin], [settled], true).placed, [settled])

// A folder pages its Threads, whether or not they lead Fins: the lead rows, then "Show N more", a page per press.
const rows = Array.from({ length: 12 }, (_, index) => `apex-${index}`)
assert.deepEqual(folderPage(rows, [], 0), { shownLive: [], visible: rows.slice(0, FOLDER_LEAD_ROWS), more: 12 - FOLDER_LEAD_ROWS }, "a folder shows its first rows only, and offers the rest")
assert.deepEqual(folderPage(rows, [], 1).visible, rows.slice(0, FOLDER_LEAD_ROWS + PAGE_ROWS), "a press shows a page more")
assert.equal(folderPage(rows, [], 2).more, 0)
const live = ["agent-a", "agent-b"]
assert.deepEqual(folderPage(rows, live, 0), { shownLive: live, visible: rows.slice(0, FOLDER_LEAD_ROWS - 2), more: 12 - 2 }, "its live agents come first, within the same rows")

console.log("Apex row Fins: one ring and whose, the first ask folded, six open Fins needs-you first, the phone's alike with a placed Fin once, folders paged")
