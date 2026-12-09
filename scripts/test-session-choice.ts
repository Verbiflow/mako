import assert from "node:assert/strict"
import { test } from "node:test"
import type { ListedSession } from "@mako/protocol/thread-listing"
import { ASLEEP_AFTER_MS, byLastWorked, lastWorked, sessionStanding, staleTarget, type SessionFacts } from "@mako/host/contracts/session-choice"
import { foldThreads, newerThan, openingSession, sessionListRows, sessionsByLastWorked, threadTitleOf } from "../src/web-client/threads"
import { ownedSessions, withThreadNames, type ReportSources } from "@mako/host/conversations/session-report"
import type { LiveSummary } from "@mako/host/contracts/live-conversations"
import { threadName } from "@mako/host/contracts/thread-names"
import { asleepFoldWords, forkedFrom, sendsToLine, sendsToWords, sessionBrief, sessionCalled, sessionDetail, sessionName, staleSendWords, wokeWords } from "../src/lib/session-words"
import { wokeAfterRest } from "../src/lib/woke-after-rest"
import type { Exchange } from "../src/lib/exchanges"
import type { ChatMessage } from "../src/lib/types"

const day = 24 * 60 * 60_000
const NOW = Date.parse("2026-11-01T20:17:00Z")
const label = (harness: string) => ({ cursor: "Cursor", claude: "Claude Code", codex: "Codex" })[harness] ?? harness
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`

function facts(id: string, fields: Partial<SessionFacts>): SessionFacts {
  return { id, harness: "claude", state: "idle", createdAt: NOW - 30 * day, ...fields }
}

function listed(n: number, fields: Partial<ListedSession>): ListedSession {
  return {
    session: uuid(n),
    thread: uuid(100),
    conversation: `c${n}`,
    harness: "claude",
    state: "idle",
    folder: "/work/api",
    createdAt: new Date(NOW - 30 * day).toISOString(),
    activityAt: new Date(NOW - 30 * day).toISOString(),
    generation: 1,
    runsOn: { kind: "cloud", threadId: "t-0123456789abcdef" },
    listedAt: new Date(NOW).toISOString(),
    ...fields,
  }
}

const iso = (ms: number) => new Date(ms).toISOString()

/**
 * The Thread of 2026-11-01 as the account listed it: a Cursor fork made Oct 10 and last sent a message Oct 12, two
 * Claude Code Sessions, and the Cursor Session the person worked in that afternoon, idle between turns. The fork and
 * the first Claude Code Session were read on another device that evening, so their journals are the newest written.
 */
function incident(): ListedSession[] {
  return [
    listed(9, { harness: "cursor", forkOf: uuid(8), createdAt: iso(NOW - 22 * day), promptedAt: iso(NOW - 20 * day), activityAt: iso(NOW + 90 * 60_000), title: "Wire the review screen" }),
    listed(11, { createdAt: iso(NOW - 19 * day), promptedAt: iso(NOW - 19 * day), activityAt: iso(NOW + 3 * 60 * 60_000) }),
    listed(12, { createdAt: iso(NOW - 15 * day), promptedAt: iso(NOW - 15 * day), activityAt: iso(NOW - 15 * day) }),
    listed(14, { harness: "cursor", createdAt: iso(NOW - 7 * day), promptedAt: iso(NOW - 4 * 60 * 60_000), activityAt: iso(NOW - 4 * 60 * 60_000), title: "Ship the session picker" }),
  ]
}

function incidentThread() {
  return foldThreads({ rows: incident(), devices: new Map(), quiet: new Map(), waiting: new Map(), archived: [] }).threads[0]!
}

test("a Thread opens where the person last worked, by their last message and never a journal's write, unless one waits or works", () => {
  const thread = incidentThread()
  // The tabs keep their places, oldest first, as a Mac's do.
  assert.deepEqual(thread.sessions.map((session) => session.row.conversation), ["c9", "c11", "c12", "c14"])
  // The fork and the first Claude Code Session were read on another device this evening, so their journals are the
  // newest written: the Thread still opens on the Session last sent a message, never on the old fork it opened on before.
  assert.equal(openingSession(thread).row.conversation, "c14", "the Session the person worked in this afternoon")
  // Its owner's tab order goes first where the rows say one.
  const ordered = foldThreads({ rows: incident().map((row, index) => ({ ...row, order: 3 - index })), devices: new Map(), quiet: new Map(), waiting: new Map(), archived: [] }).threads[0]!
  assert.deepEqual(ordered.sessions.map((session) => session.row.conversation), ["c14", "c12", "c11", "c9"])
  const rows = incident()
  rows[1]!.state = "working"
  rows[2]!.state = "waiting"
  const busy = foldThreads({ rows, devices: new Map(), quiet: new Map(), waiting: new Map(), archived: [] }).threads[0]!
  assert.equal(openingSession(busy).row.conversation, "c12", "one waiting on the person")
  rows[2]!.state = "idle"
  assert.equal(openingSession(foldThreads({ rows, devices: new Map(), quiet: new Map(), waiting: new Map(), archived: [] }).threads[0]!).row.conversation, "c11", "one at work")
  // The list of them, though, reads newest first, by the last message: the fork's evening read never makes it new.
  assert.deepEqual(sessionsByLastWorked(thread).map((session) => session.row.conversation), ["c14", "c12", "c11", "c9"])
  assert.equal(thread.sessions[0]!.facts.fork, true, "a listed fork says so")
  assert.equal(thread.sessions[0]!.facts.forkOf, uuid(8))
})

test("a send to the old fork the screen opened on asks first and offers the newest; one the person picked never asks", () => {
  const thread = incidentThread()
  const [fork, , , newest] = thread.sessions
  assert.equal(newerThan(thread, fork!, NOW, "screen")?.row.conversation, "c14")
  assert.equal(newerThan(thread, fork!, NOW, "person"), undefined, "picked, it's where the words are meant to go")
  assert.equal(newerThan(thread, newest!, NOW, "screen"), undefined, "the one worked in last never asks")
  const words = staleSendWords(fork!.facts, newest!.facts, label, NOW)
  assert.equal(words.title, "Send to Cursor fork, idle 20 days?")
  assert.equal(words.newest, "Newest: Cursor · Ship the session picker, last message 4 hours ago")
})

test("a phone's list of a Thread's Sessions folds the asleep ones behind one line, never the newest or the one sent to", () => {
  const thread = incidentThread()
  const [fork, , , newest] = thread.sessions
  const shown = (current: typeof newest, unfolded: boolean) => {
    const list = sessionListRows(thread, current!, NOW, unfolded)
    return { rows: list.shown.map((session) => session.row.conversation), folded: list.folded }
  }
  assert.deepEqual(shown(newest, false), { rows: ["c14"], folded: 3 }, "one row, three folded")
  assert.equal(asleepFoldWords(3), "3 more, asleep")
  assert.equal(asleepFoldWords(1), "1 more, asleep")
  assert.deepEqual(shown(fork, false), { rows: ["c14", "c9"], folded: 2 }, "the old fork being sent to stays listed")
  assert.deepEqual(shown(newest, true), { rows: ["c14", "c12", "c11", "c9"], folded: 0 }, "unfolded: every Session, newest first, the fork last")
  const facts = thread.sessions.map((session) => session.facts)
  assert.equal(sessionDetail(fork!.facts, NOW, "Cursor", forkedFrom(fork!.facts, facts, label)), "Fork · Asleep · last message 20 days ago", "its parent listed nowhere")
})

test("the desk's line over the field: where the words go, how that Session stands, and the one it was forked from", () => {
  const parent = "I'll read the MetaHarness track plan and the phone composer"
  const fork = facts("fork", { fork: true, forkOf: "parent", title: "I'll read the MetaHarness track plan for the review screen", promptedAt: NOW - 20 * day })
  const line = sendsToLine(fork, "Claude Code", parent, NOW)
  assert.equal(line.words, "To Claude Code fork · I'll read the MetaHarness track plan for the review screen")
  assert.match(line.standing, /^Asleep · /)
  assert.equal(line.forked, `fork of ${parent}`)
  assert.equal(sendsToLine({ ...fork, title: parent }, "Claude Code", parent, NOW).forked, undefined, "a fork keeping its parent's name says no more")
  assert.equal(sendsToLine(fork, "Claude Code", undefined, NOW).forked, undefined, "its parent archived: nothing to name")
  assert.equal(sendsToLine(facts("newest", { harness: "cursor", title: "Ship the session picker", promptedAt: NOW - 4 * 60 * 60_000 }), "Cursor", undefined, NOW).words, "To Cursor · Ship the session picker")
})

test("what asks first: opened by the screen, resting a day, and someone worked in another Session since", () => {
  const old = facts("old", { promptedAt: NOW - 2 * day })
  const fresh = facts("fresh", { promptedAt: NOW - 60_000 })
  assert.equal(staleTarget(old, [old, fresh], NOW, "screen")?.id, "fresh")
  assert.equal(staleTarget(old, [old, fresh], NOW, "person"), undefined)
  // A day to the minute isn't yet asleep.
  assert.equal(staleTarget(facts("edge", { promptedAt: NOW - ASLEEP_AFTER_MS }), [fresh], NOW, "screen"), undefined)
  // Alone in its Thread, or the newest of it: nothing newer to offer.
  assert.equal(staleTarget(old, [old], NOW, "screen"), undefined)
  assert.equal(staleTarget(old, [old, facts("older", { promptedAt: NOW - 3 * day })], NOW, "screen"), undefined)
  // At work, waiting on the person, or moving: it's in the middle of something, a message to it means it.
  for (const state of ["working", "waiting", "moving"] as const) assert.equal(staleTarget({ ...old, state }, [old, fresh], NOW, "screen"), undefined, state)
  // A last turn that failed rests as much as a ready one; so does a quiet device's.
  assert.equal(staleTarget({ ...old, state: "failed" }, [old, fresh], NOW, "screen")?.id, "fresh")
  assert.equal(staleTarget({ ...old, state: "working", quiet: true }, [old, fresh], NOW, "screen")?.id, "fresh")
})

test("when the person last worked in a Session: their last message, else its harness's own write, else its start", () => {
  const newest = facts("newest", { promptedAt: NOW - 60_000 })
  // A terminal's session holds no message Mako saw: its harness's own last write says when it was worked in.
  const terminal = facts("terminal", { harnessWroteAt: NOW - 30_000 })
  assert.equal(lastWorked(terminal), NOW - 30_000)
  assert.deepEqual(byLastWorked([newest, terminal]).map((each) => each.id), ["terminal", "newest"])
  // Never worked in: its start, and between equals the later start.
  assert.deepEqual(byLastWorked([facts("a", { createdAt: NOW - 2 }), facts("b", { createdAt: NOW - 1 })]).map((each) => each.id), ["b", "a"])
})

test("a Session's name, standing, age and parent, as every list says them", () => {
  const parent = facts("parent", { harness: "cursor", title: "Ship the session picker", promptedAt: NOW - 4 * 60 * 60_000 })
  const fork = facts("fork", { harness: "cursor", fork: true, forkOf: "parent", promptedAt: NOW - 20 * day, title: "Wire the review screen" })
  assert.equal(sessionStanding(fork, NOW), "asleep")
  assert.equal(sessionStanding({ ...fork, promptedAt: NOW - 60 * 60_000 }, NOW), "idle")
  assert.equal(sessionStanding({ ...fork, state: "working", quiet: true }, NOW), "asleep", "a quiet device's turn isn't running")
  assert.equal(sessionName(fork, "Cursor"), "Wire the review screen")
  assert.equal(sessionName({ title: "  " }, "Cursor"), "Cursor")
  const from = forkedFrom(fork, [parent, fork], label)
  assert.equal(from, "Ship the session picker")
  assert.equal(sessionDetail(fork, NOW, "Cursor", from), "Fork of Ship the session picker · Asleep · last message 20 days ago")
  assert.equal(sessionDetail(fork, NOW, "Cursor"), "Fork · Asleep · last message 20 days ago", "its parent archived or listed nowhere")
  assert.equal(forkedFrom(fork, [fork], label), undefined)
  // A fork keeping its parent's title says only that it's a fork: "Fork of" its own name tells nothing apart.
  assert.match(sessionBrief({ ...fork, title: "Ship the session picker" }, NOW, "Cursor", from), /^Fork · Asleep · /)
  assert.equal(sessionDetail(facts("new", { state: "working", createdAt: NOW - 5 * 60_000 }), NOW, "Claude Code"), "Working · started 5 minutes ago")
  assert.equal(sessionDetail(facts("terminal", { harnessWroteAt: NOW - 2 * 60 * 60_000 }), NOW, "Claude Code"), "Idle · active 2 hours ago")
})

test("the composer says where its words go: the harness and the Session's own name, never the Thread's", () => {
  assert.equal(sendsToWords({ title: "Ship the session picker" }, "Cursor"), "To Cursor · Ship the session picker")
  assert.equal(sendsToWords({ title: "Wire the review screen", fork: true }, "Cursor"), "To Cursor fork · Wire the review screen")
  assert.equal(sendsToWords({}, "Claude Code"), "To Claude Code", "no name of its own: its harness's, said once")
  assert.equal(sessionCalled({ title: "Cursor" }, "Cursor"), "Cursor")
})

test("a message that reaches a session after a day's rest says so above it, from the transcript's own times", () => {
  const message = (id: string, timestamp: number, provider?: string): ChatMessage => ({ id, role: provider ? "assistant" : "user", blocks: [{ type: "text", text: "Please continue" }], timestamp, ...(provider && { provider }) })
  const exchange = (id: string, prompt: number, answered?: number): Exchange => ({ id, prompt: message(`${id}-p`, prompt), response: answered === undefined ? [] : [message(`${id}-r`, answered, "cursor")], system: [] })
  const oct12 = Date.parse("2026-10-12T15:00:00Z")
  const woke = wokeAfterRest([exchange("a", oct12 - 60_000, oct12), exchange("b", oct12 + 60_000, oct12 + 2 * 60_000), exchange("c", NOW)])
  assert.deepEqual([...woke.keys()], ["c"], "a turn soon after the last doesn't say it")
  const said = woke.get("c")!
  assert.equal(said.harness, "cursor")
  assert.equal(said.lastAt, oct12 + 2 * 60_000)
  assert.match(wokeWords("Cursor session", said.restedMs, said.lastAt).title, /^Sent to this Cursor session, idle since Oct 12/)
  assert.equal(wokeWords("Cursor session", said.restedMs, said.lastAt).detail, "20 days without a message")
  // A live conversation's prompts carry no time of their own: their requests say when they were sent.
  const live = (id: string): Exchange => ({ id, prompt: { id: `${id}-p`, role: "user", requestId: `r-${id}`, blocks: [{ type: "text", text: "Go on" }] }, response: [], system: [] })
  const asked = new Map([["r-a", oct12], ["r-b", NOW]])
  assert.equal(wokeAfterRest([live("a"), live("b")], asked).get("b")?.restedMs, NOW - oct12)
  assert.equal(wokeAfterRest([live("a"), live("b")]).size, 0, "with no time at all, nothing is said")
  // What follows a released turn isn't judged: its times aren't held.
  assert.equal(wokeAfterRest([{ id: "x", unloaded: "Earlier", response: [], system: [] }, exchange("y", NOW)]).size, 0)
})

test("a Thread's name is said once, by its owner, and every device reads it: never a blank or a word one screen makes up", () => {
  const reported = (n: number, fields: Partial<ListedSession>): ListedSession => listed(n, { thread: uuid(200), ...fields })
  const label = (harness: string) => ({ claude: "Claude Code", cursor: "Cursor" })[harness] ?? harness
  // A terminal's Claude Code session Mako captured, its Thread unnamed in the store: its harness's own title names it.
  const captured = reported(1, { capture: { path: "/x.jsonl" }, title: "Mako performance and memory usage" })
  assert.equal(withThreadNames([captured], label)[0]!.threadTitle, "Mako performance and memory usage")
  // Nothing at all to go on: its agent's name, never "Untitled session" here and "New thread" there.
  assert.equal(withThreadNames([reported(2, { harness: "cursor" })], label)[0]!.threadTitle, "Cursor session")
  // A name the person gave wins, on every row of the Thread.
  const named = withThreadNames([reported(3, { threadTitle: "Thread Environments and Cloud", title: "Fix the rail" }), reported(4, { title: "Other" })], label)
  assert.deepEqual(named.map((row) => row.threadTitle), ["Thread Environments and Cloud", "Thread Environments and Cloud"])
  // Unnamed, it's called after its first Session in its owner's store, whichever started first, on all of its rows.
  const two = [reported(5, { title: "Started first, added second", order: 1, createdAt: iso(NOW - 9 * day) }), reported(6, { title: "The Thread's first Session", order: 0, createdAt: iso(NOW - day) })]
  assert.deepEqual(withThreadNames(two, label).map((row) => row.threadTitle), ["The Thread's first Session", "The Thread's first Session"])
  // The browser and the phone read the owner's word; a list from an owner before it is named by the same rule.
  const folded = (rows: ListedSession[]) => foldThreads({ rows, devices: new Map(), quiet: new Map(), waiting: new Map(), archived: [] }).threads[0]!.title
  assert.equal(folded(withThreadNames(two, label)), "The Thread's first Session")
  assert.equal(folded(two), "The Thread's first Session")
  assert.equal(threadTitleOf([reported(7, { harness: "claude" })]), "Claude Code session")
  // The same row named twice is the same object: the reporter sees nothing changed.
  const kept = new WeakMap<ListedSession, ListedSession>()
  assert.equal(withThreadNames([captured], label, kept)[0], withThreadNames([captured], label, kept)[0])
  assert.equal(threadName("  ", { title: "  ", harness: "codex" }, () => "Codex"), "Codex session")
})

test("an Apex quiet past the sync window stays on every device's list, as it stays on its Mac's rail", () => {
  const summary = (id: string, createdAt: number): LiveSummary => ({
    session: { id, harness: "claude", cwd: "/work/api", status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [], title: id },
    revision: 1,
    createdAt,
  })
  const old = NOW - 10 * day
  const placed = new Map([["apex", 1], ["plain", 2]])
  const sources: ReportSources = {
    summaries: () => [summary("apex", old), summary("plain", old)],
    native: () => [],
    activity: () => undefined,
    work: () => [],
    waitingOn: () => undefined,
    hidden: () => new Set(),
    lastMoved: () => old,
    // SAFETY: test IDs in the Thread store's shapes, which brand plain UUIDs.
    placement: (id) => ({ thread: uuid(300 + placed.get(id)!), session: uuid(310 + placed.get(id)!) }) as never,
    executions: () => new Map(),
    titles: () => new Map(),
    fins: (id) => (id === "apex" ? [{ thread: uuid(399), name: "rail-order", harness: "claude", state: { kind: "ended", outcome: "done" }, startedAt: iso(old) }] : undefined),
    apex: (_thread, id) => (id === "apex" ? { name: "Rail", at: old } : undefined),
    now: () => NOW,
  }
  assert.deepEqual(ownedSessions(sources).map((row) => row.conversation), ["apex"], "the Apex, ten days quiet; the plain Thread is past the window")
  // A Thread that only started Fins, all ended ten days ago, ages out as any Thread: they don't keep it listed for good.
  assert.deepEqual(ownedSessions({ ...sources, apex: () => undefined }).map((row) => row.conversation), [], "its Fins ended ten days ago")
})

test("a desk tab says when the person last worked in its Session: their last message, never a journal opened since", async () => {
  // The renderer's stores read the browser's storage as they load.
  const saved = new Map<string, string>()
  Object.assign(globalThis, { localStorage: { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value), removeItem: (key: string) => saved.delete(key) } })
  const { sessionTabFacts } = await import("../src/state/thread-sessions")
  const opened = new Date(NOW - 60 * 60_000).toISOString()
  // SAFETY: a catalog row reduced to what a tab's facts read of it.
  const ref = (fields: { title?: string; createdAt: number }) => ({ harness: "claude", updatedAt: opened, ...fields }) as never
  // SAFETY: a group reduced to the one Session's origin and its parent, as `sessionTabFacts` reads it.
  const group = (origin: string, forkOf?: string) => ({ id: "t", sessions: [{ id: "fork", origin, started: true, ...(forkOf && { forkOf }) }] }) as never
  const started = NOW - 22 * day
  const fork = sessionTabFacts({ kind: "session", id: "fork", ref: ref({ title: "Wire the review screen", createdAt: started }) }, group("fork", "parent"), NOW - 20 * day)
  assert.equal(lastWorked(fork), NOW - 20 * day, "its last message, though its journal was read an hour ago")
  assert.deepEqual([fork.fork, fork.forkOf], [true, "parent"])
  assert.equal(sessionDetail(fork, NOW, "Claude Code", "Ship the session picker"), "Fork of Ship the session picker · Asleep · last message 20 days ago", "its tooltip names its parent")
  const unsent = sessionTabFacts({ kind: "session", id: "fork", ref: ref({ createdAt: started }) }, group("started"), undefined)
  assert.equal(lastWorked(unsent), started, "a Session Mako started and nobody wrote to since: its start, not the journal's write")
  const terminal = sessionTabFacts({ kind: "session", id: "fork", ref: ref({ createdAt: started }) }, group("imported"), undefined)
  assert.equal(lastWorked(terminal), Date.parse(opened), "a terminal's session Mako never ran: its harness's own last write")
})
