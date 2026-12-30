import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { test } from "node:test"
import { childEntry, ThreadParentSchema, type ChildState } from "@mako/host/contracts/agents"
import { rollup, rollupLabel } from "@mako/host/contracts/children"
import type { LiveBatch, LiveSnapshot, LiveSummary } from "@mako/host/contracts/live-conversations"
import type { NativeAgent } from "@mako/host/contracts/native-agents"
import { SessionIdSchema, ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { acp } from "../src/state/acp"
import { acpStore, railAcpStore } from "../src/state/acp-state"
import { agentsChipReading, agentsRowReading, agentsRowWords, apexOnScreen, rosterOnScreen } from "../src/state/agents-offered"
import { apexConversation, apexViewStore, backToApex, childConversation, finOpening, openFinInApex, threadChildren, threadRollup, watchApexView } from "../src/state/apex-fins"
import { overviewChildren } from "../src/state/apex-overview"
import { threadsStore } from "../src/state/thread-store"
import { personAsks } from "../src/state/fin-asks"
import { applyLiveBatch, applyLiveSnapshot, listLive } from "../src/state/live-recovery"
import { auditSnapshot } from "./performance-audit-fixtures"
import { personNow } from "../src/state/screen-origin"

/**
 * An Apex's Fins as the window reads them for its Shiver card, its right rail's Agents row and its composer's chip,
 * whatever happens around them, without a window:
 * - a Fin opened in place from its row, then its Apex again, another Thread, or the way back: the Fin view ends once
 *   anything else is on screen, and every reading of the roster stays the Apex's while it's there and none of it after
 *   (was `test-fin-transitions-ui.mjs`);
 * - an older Session on screen counts its Thread's Fins, the newest Session's (was `test-fin-counts-ui.mjs`);
 * - Fins that move while their Apex is off screen are what it reads the moment it's back (was
 *   `test-fins-fresh-on-return-ui.mjs`);
 * - its session's every transition, on every harness, leaves its Fins and its transcript as they were (was
 *   `test-fin-view-keeps-ui.mjs`).
 */

const T = Date.parse("2026-12-08T09:00:00.000Z")
const apexThread = ThreadIdSchema.parse(randomUUID())
const apexSession = SessionIdSchema.parse(randomUUID())
const otherThread = ThreadIdSchema.parse(randomUUID())
const APEX = "apex"
const OTHER = "other"
const FIN = "fin"

const summary = (id: string, fields: Partial<LiveSummary> = {}): LiveSummary => ({
  session: { id, harness: "claude", cwd: "/Users/ana/project", status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [] },
  revision: 1,
  createdAt: T,
  threadPath: `/Users/ana/.claude/projects/${id}.jsonl`,
  ...fields,
})

/** A Fin as its host's roster carries it, standing as `state` says. */
function fin(name: string, state: ChildState, ago: number, child: string = randomUUID()): NativeAgent {
  const entry = childEntry(
    ThreadParentSchema.parse({
      child, parent: apexThread, parentSession: apexSession, name, role: "worker", origin: "started",
      asked: { brief: { objective: "Work" }, harness: "claude" }, op: `start-${name}`, startedBy: { kind: "agent", session: apexSession }, createdAt: T - ago,
    }),
    { source: "live", working: state.kind === "working", updatedAt: T - ago, startedAt: T - ago },
    {}
  )
  return { ...entry, title: name, child: { ...entry.child!, state } }
}

const asks = (question: string, id: string): ChildState => ({ kind: "blocked", on: "person", question, ask: { kind: "report", id, options: [{ label: "Yes" }, { label: "No" }] } })
const finThread = ThreadIdSchema.parse(randomUUID())
const roster = (): NativeAgent[] => [
  fin("Sheet motion on iPad", asks("Plain or springy?", "report:sheet"), 50 * 60_000, finThread),
  fin("Tab bar", asks("Ship the bar before the review?", "report:tab"), 40 * 60_000),
  fin("Icons", { kind: "working", step: "Edit src/icons.tsx" }, 30 * 60_000),
  fin("Splash", { kind: "idle" }, 20 * 60_000),
  fin("Docs", { kind: "ended", outcome: "done", reason: "Done." }, 60 * 60_000),
]
/** Another Thread's own work: its provider's agent, at work, no Fin of anyone's. */
const explorer: NativeAgent = { bindingId: OTHER, nativeId: "explore-1", provider: "claude", title: "Explore", state: { kind: "working", activity: "Reading src" }, observedAt: T }

/** Each conversation's revision as its host numbers them, one batch after another. */
const revisions = new Map<string, number>()
const batch = (id: string, fields: Partial<LiveBatch> = {}): LiveBatch => {
  const revision = (revisions.get(id) ?? 1) + 1
  revisions.set(id, revision)
  return { id, revision, updates: [], ...fields }
}

function boot(agents: NativeAgent[] = roster()): NativeAgent[] {
  apexViewStore.set({ open: null })
  acpStore.set({ activeKey: null, conversations: {}, threadSessions: {} })
  revisions.clear()
  listLive([
    summary(APEX, { threadId: apexThread, sessionId: apexSession }),
    summary(FIN, { threadId: finThread, sessionId: SessionIdSchema.parse(randomUUID()), parent: { thread: apexThread, session: apexSession } }),
    summary(OTHER, { threadId: otherThread, sessionId: SessionIdSchema.parse(randomUUID()) }),
  ])
  applyLiveBatch(batch(APEX, { nativeAgents: { agents, limited: false } }))
  applyLiveBatch(batch(OTHER, { nativeAgents: { agents: [explorer], limited: false } }))
  return agents
}

const words = (conversation?: string) => agentsRowWords(agentsRowReading(acpStore.get(), conversation))?.words

test("checking a roster shares one search for the Fins' conversations", () => {
  const agents = boot()
  const first = acpStore.get().conversations[FIN]!
  const second = { ...first, key: "another" }
  let scans = 0
  const conversations = new Proxy({ ...acpStore.get().conversations, another: second }, {
    ownKeys(target) {
      scans++
      return Reflect.ownKeys(target)
    },
  })
  const state = { ...acpStore.get(), conversations }
  assert.deepEqual(finOpening(state, agents[0]!), { kind: "conversation", key: FIN })
  const before = scans
  for (const agent of agents.slice(1)) assert.equal(finOpening(state, agent), undefined)
  assert.equal(scans, before, "the other rows do not walk the conversation list again")
  assert.equal(childConversation({ ...state, activeKey: second.key }, finThread), second, "the Session on screen wins")
  assert.equal(childConversation({ ...state, conversations: { another: second } }, finThread), second, "a withdrawn Session is gone")
})

test("saved Fins share the catalog search and keep the first Session until it leaves", () => {
  const agents = boot()
  const state = acpStore.get()
  const held = threadsStore.get().threads
  const child = agents[1]!
  const first = { harness: child.provider, nativeId: "first", path: "/mock/first", title: child.title, threadId: child.child!.thread }
  const second = { ...first, nativeId: "second", path: "/mock/second" }
  let reads = 0
  const threads = [first, second]
  Object.defineProperty(threads, 0, { get() { reads++; return first } })
  try {
    threadsStore.set({ threads })
    assert.deepEqual(finOpening(state, child), { kind: "saved", ref: first })
    const before = reads
    for (const agent of agents.slice(2)) assert.equal(finOpening(state, agent), undefined)
    assert.equal(reads, before, "other rows reuse the catalog lookup")
    const renamed = { ...second, title: "New name" }
    threadsStore.set({ threads: [renamed, first] })
    assert.deepEqual(finOpening(state, child), { kind: "saved", ref: renamed })
    threadsStore.set({ threads: [] })
    assert.equal(finOpening(state, child), undefined)
    threadsStore.set({ threads: [second] })
    assert.deepEqual(finOpening(state, child), { kind: "saved", ref: second })
  } finally {
    threadsStore.set({ threads: held })
  }
})

test("a Fin opened in place, and everything that can come after: one Fin at a time, and the Apex's roster only while it's there", () => {
  const agents = boot()
  const stop = watchApexView()
  try {
    acp.activate(personNow(), APEX, false)
    const counts = threadRollup(acpStore.get(), apexThread)
    assert.equal(overviewChildren(railAcpStore.get(), apexThread).length, 5, "the Overview draws the Apex's five")
    assert.equal(counts.total, 5)
    assert.equal(words(), "2 need you", "and the Agents row reads the same roster")
    assert.equal(apexOnScreen(railAcpStore.get()), apexThread)
    assert.ok(apexConversation(acpStore.get(), apexThread), "its Shiver card has its Apex's conversation")

    // Opened from its row (the Shiver card's, the rail's and Agents' all call this): its own conversation, in place.
    const sheet = agents[0]!
    openFinInApex(apexThread, "Mobile polish", sheet)
    assert.equal(acpStore.get().activeKey, FIN, "the Fin's own conversation is on screen")
    assert.deepEqual(apexViewStore.get().open, { apex: apexThread, apexTitle: "Mobile polish", child: finThread, shown: true }, "one Fin view, shown")
    assert.equal(rosterOnScreen(acpStore.get()).thread, apexThread, "while it shows, the right rail reads the roster of the Apex that started it")
    assert.deepEqual(agentsChipReading(acpStore.get()).finsLabel, "", "the Fin's composer counts no Fins of its own")
    assert.equal(words(), "2 need you", "and its Agents row reads the Apex's roster, as the Overview draws it")
    assert.equal(apexOnScreen(railAcpStore.get()), apexThread, "the Overview stays the Apex's")

    // Closed: back to the Apex.
    backToApex()
    assert.equal(apexViewStore.get().open, null, "no Fin left")
    assert.equal(acpStore.get().activeKey, APEX, "the Apex's conversation, on screen")
    assert.equal(words(), "2 need you")

    // Straight to another Thread with the Fin open: nothing of the Apex comes along.
    openFinInApex(apexThread, "Mobile polish", sheet)
    acp.activate(personNow(), OTHER, false)
    assert.equal(apexViewStore.get().open, null, "another Thread on screen ends the Fin view")
    assert.equal(rosterOnScreen(acpStore.get()).thread, otherThread, "the right rail reads that Thread")
    assert.equal(rosterOnScreen(acpStore.get()).counts.total, 0, "with none of the Apex's Fins")
    assert.equal(apexOnScreen(railAcpStore.get()), undefined, "and no Overview")
    assert.equal(words(), "1 running", "its Agents row reads its own roster, as its panel draws it")
    assert.equal(agentsChipReading(acpStore.get()).running, 1)

    // Back on the Apex: its roster as before.
    acp.activate(personNow(), APEX, false)
    assert.equal(words(), "2 need you")
    assert.equal(apexViewStore.get().open, null)
  } finally {
    stop()
  }
  // A Fin with nothing behind it opens nothing, and sets no view (`test-placed-rows.ts` has the placed case).
  const nowhere = fin("Elsewhere", { kind: "working", step: "Edit a.ts" }, 1_000)
  boot([...roster(), nowhere])
  openFinInApex(apexThread, "Mobile polish", nowhere)
  assert.equal(apexViewStore.get().open, null)
  assert.equal(acpStore.get().activeKey, null)
})

test("Agents follows the Session on screen inside a Thread: each Session's own work, read and counted alike", () => {
  boot()
  const second = "other-2"
  listLive([summary(second, { threadId: otherThread, sessionId: SessionIdSchema.parse(randomUUID()) })])
  applyLiveBatch(batch(second, { nativeAgents: { agents: [{ ...explorer, bindingId: second, nativeId: "a" }, { ...explorer, bindingId: second, nativeId: "b" }, { ...explorer, bindingId: second, nativeId: "c", state: { kind: "completed" } }], limited: false } }))
  acp.activate(personNow(), OTHER, false)
  assert.equal(words(), "1 running")
  acp.activate(personNow(), second, false)
  assert.equal(words(), "2 running", "the other Session's tab counts its own")
  assert.equal(agentsChipReading(acpStore.get()).running, 2, "as its chip does")
})

test("an older Session of an Apex on screen, its own roster empty: the chip counts its Thread's Fins, its newest Session's", () => {
  const agents = boot()
  const state = acpStore.get()
  const shown = state.conversations[APEX]!
  const older = SessionIdSchema.parse(randomUUID())
  const NEWER = "apex-newer"
  // #524's third review found the chip hidden here, counting the Session's own roster.
  acpStore.set({
    conversations: { ...state.conversations, [APEX]: { ...shown, sessionId: older, nativeAgents: { agents: [], limited: false } }, [NEWER]: { ...shown, key: NEWER, sessionId: apexSession } },
    threadSessions: { ...state.threadSessions, [apexThread]: [older, apexSession] },
  })
  acp.activate(personNow(), APEX, false)
  assert.equal(threadChildren(acpStore.get(), apexThread).length, agents.length, "the Thread has its Fins in its newest Session")
  const chip = agentsChipReading(acpStore.get())
  assert.equal(chip.finsLabel, rollupLabel(rollup(agents)), "counting the Thread's Fins, in the words every surface uses")
  assert.match(chip.finsLabel, /^5 Fins/)
  assert.equal(chip.fins, "5 Fins · 2 need you · 1 working")
})

test("Fins that move while their Apex is off screen are what it reads the moment it's back", () => {
  const agents = boot()
  acp.activate(personNow(), APEX, false)
  const before = personAsks(threadChildren(acpStore.get(), apexThread)).map((ask) => ask.question)
  assert.deepEqual(before, ["Plain or springy?", "Ship the bar before the review?"])
  // Away on another Thread, the Apex's host says: every ask answered and its Fin done, but for one asking something new.
  acp.activate(personNow(), OTHER, false)
  const moved = agents.slice(0, 4).map((agent, index) => ({ ...agent, child: { ...agent.child!, state: index === 0 ? asks("Ship the sheet now or after the review?", "report:fresh:ship") : ({ kind: "ended", outcome: "done", reason: "Done." } satisfies ChildState) } }))
  applyLiveBatch(batch(APEX, { nativeAgents: { agents: moved, limited: false } }))
  assert.deepEqual(personAsks(threadChildren(acpStore.get(), apexThread)).map((ask) => ask.question), ["Ship the sheet now or after the review?"], "taken in while it's off screen")
  // Back: the first read is the host's last word, with no ask answered meanwhile and nothing else to wait for.
  acp.activate(personNow(), APEX, false)
  const asked = personAsks(threadChildren(acpStore.get(), apexThread)).map((ask) => ask.question)
  assert.deepEqual(asked, ["Ship the sheet now or after the review?"], "its one ask, alone")
  for (const stale of before) assert.ok(!asked.includes(stale), `no ask answered while away: ${stale}`)
  assert.equal(threadRollup(acpStore.get(), apexThread).total, 4)
})

test("the Apex's session through every transition, on every harness: its Fins and its transcript stay", () => {
  for (const harness of ["claude", "codex", "cursor", "opencode", "grok", "devin"]) {
    boot()
    const agents = roster()
    const snapshot = auditSnapshot(3, harness)
    snapshot.session = { ...snapshot.session, id: APEX, harness, status: "ready", connection: "hibernated" }
    snapshot.threadId = apexThread
    snapshot.sessionId = apexSession
    snapshot.revision = 2
    revisions.set(APEX, 2)
    snapshot.nativeAgents = { agents, limited: false }
    applyLiveSnapshot(snapshot)
    acp.activate(personNow(), APEX, false)
    const held = () => {
      const live = acpStore.get().conversations[APEX]
      assert.equal(live?.kind, "live")
      return live
    }
    const blocks = held()!.blocks.length
    assert.ok(blocks > 0, "the Apex holds its transcript")
    let session: LiveSnapshot["session"] = snapshot.session
    const steps: [string, Partial<LiveSnapshot["session"]>][] = [
      ["woken by the person's writing", { connection: "starting", status: "starting" }],
      ["ready", { connection: "connected", status: "ready" }],
      ["a turn", { status: "running" }],
      ["its end", { status: "ready" }],
      ["dropped", { connection: "disconnected", status: "ready" }],
      ["reconnecting", { connection: "starting", status: "starting" }],
      ["back", { connection: "connected", status: "ready" }],
      ["failed", { status: "failed", error: "The provider exited." }],
      ["recovered", { connection: "connected", status: "ready", error: undefined }],
      ["at rest", { connection: "hibernated", status: "ready" }],
    ]
    for (const [what, change] of steps) {
      session = { ...session, ...change }
      applyLiveBatch(batch(APEX, { session }))
      assert.equal(held()!.session.status, session.status, `${harness}, ${what}: the session moved`)
      assert.equal(threadChildren(acpStore.get(), apexThread).length, agents.length, `${harness}, ${what}: every Fin of the Shiver card stays`)
      assert.equal(apexConversation(acpStore.get(), apexThread)?.key, APEX, `${harness}, ${what}: and so does the conversation it answers through`)
      assert.ok(held()!.blocks.length >= blocks, `${harness}, ${what}: the transcript stays (${held()!.blocks.length} of ${blocks} blocks)`)
    }
  }
})
