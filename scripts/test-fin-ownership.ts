import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ThreadIdSchema, type SessionId, type ThreadId } from "@mako/host/contracts/thread-identity"
import { ThreadStore, type JournalFacts } from "@mako/host/threads/store"
import { splitThreadId } from "@mako/host/threads/thread-split"

/**
 * Who owns Fins once a Thread is one conversation (`docs/one-conversation.md`, "Who owns Fins"; `npm run
 * test:fin-ownership`). A plain Thread owns the Fins it started; an Apex is one identity whose newest conversation
 * leads its whole tree. Each case below is one of the rule's edge cases, made through the store's own calls:
 *
 * 1. A fork of a plain Thread or of an Apex is a plain Thread of its own with no Fins, saying where it came from.
 * 2. A plain Thread made an Apex keeps its Fins where they are; a new conversation of the Apex takes the whole tree.
 * 3. An Apex made a plain Thread again: its newest conversation keeps the Thread and every Fin; earlier ones go beside.
 * 5. The split of a store an older build left: a plain Thread's Fins follow the Session that started them (the
 *    person's "3JS migration" Thread: a fork with 27 Fins and a `+` with 4), an Apex stays whole with its newest
 *    conversation leading, and a Fin whose starting Session isn't the Thread's stays with the Thread that kept its id.
 * 7. A lead Fin (a Fin with Fins of its own) that held two Sessions splits by the same plain-Thread rule.
 *
 * Cases 4 (filing a Thread that leads Fins) and 6 (a Fin at work during the split) run on the agents' engine, in
 * `test:apexes` and `test:orch-front-door`.
 */

const root = mkdtempSync(join(tmpdir(), "mako-fin-ownership-"))
let clock = Date.parse("2026-12-01T09:00:00.000Z")
const now = () => clock++
const realPath = (path: string) => path

function open(name: string, oneConversation: boolean): ThreadStore {
  return new ThreadStore(join(root, `${name}.sqlite`), { now, realPath, oneConversation })
}

function journal(input: Partial<JournalFacts> & Pick<JournalFacts, "harness">): JournalFacts {
  const native = randomUUID()
  return { conversationId: randomUUID(), createdAt: clock++, bindings: [{ provider: input.harness, nativeId: native, path: `/natives/${input.harness}/${native}.jsonl` }], ...input }
}

function startThread(store: ThreadStore, harness = "claude"): { thread: ThreadId; session: SessionId; conversation: string } {
  const facts = journal({ harness })
  const placed = store.registerJournal(facts, store.person())
  return { thread: placed.thread, session: placed.session, conversation: facts.conversationId }
}

function plus(store: ThreadStore, thread: ThreadId, harness = "codex"): { thread: ThreadId; session: SessionId; conversation: string } {
  const created = store.createSession({ operationId: randomUUID(), thread, actor: store.person() })
  const facts = journal({ harness, session: created.session })
  const placed = store.registerJournal(facts, store.person())
  return { thread: placed.thread, session: placed.session, conversation: facts.conversationId }
}

function fork(store: ThreadStore, parentConversation: string): { thread: ThreadId; session: SessionId; conversation: string } {
  const facts = journal({ harness: "claude", ancestry: { parentId: parentConversation, placement: "parent-thread" } })
  const placed = store.registerJournal(facts, store.person())
  return { thread: placed.thread, session: placed.session, conversation: facts.conversationId }
}

function fin(store: ThreadStore, parent: ThreadId, parentSession: SessionId, name: string): ThreadId {
  const child = startThread(store, "codex").thread
  store.keepEdge({
    child, parent, parentSession, name, role: "worker", origin: "started",
    asked: { brief: { objective: name } }, op: `start:${parentSession}:${name}`, startedBy: { kind: "agent", session: parentSession }, createdAt: clock++,
  })
  return child
}

function makeApex(store: ThreadStore, thread: ThreadId, name: string): void {
  store.keepApex({ thread, name, createdAt: clock++, changedAt: clock++, from: "thread", by: "person", owner: { kind: "person", id: store.localPrincipal } })
}

const childrenOf = (store: ThreadStore, thread: ThreadId) => store.edges().children(thread).map((edge) => edge.name).sort()

/** 1. A fork is a plain Thread of its own, with no Fins; the original keeps them, and the fork names it. */
function forksStartWithNoFins(): void {
  const store = open("forks", true)
  const plain = startThread(store)
  fin(store, plain.thread, plain.session, "api")
  const forked = fork(store, plain.conversation)
  assert.notEqual(forked.thread, plain.thread, "a fork is a Thread of its own")
  assert.deepEqual(childrenOf(store, forked.thread), [], "with no Fins")
  assert.deepEqual(childrenOf(store, plain.thread), ["api"], "the original keeps them")
  assert.deepEqual(store.threadOrigin(forked.thread), { thread: forked.thread, why: "fork", from: plain.thread }, "and the fork names it")
  assert.equal(store.placeOf(forked.thread), plain.thread, "in the same place")

  const apex = startThread(store)
  fin(store, apex.thread, apex.session, "ios")
  makeApex(store, apex.thread, "Mobile")
  const apexFork = fork(store, apex.conversation)
  assert.notEqual(apexFork.thread, apex.thread, "an Apex's fork is a Thread of its own")
  assert.equal(store.apex(apexFork.thread), undefined, "a plain one: a fork never inherits leadership")
  assert.deepEqual(childrenOf(store, apexFork.thread), [])
  assert.deepEqual(childrenOf(store, apex.thread), ["ios"])
  assert.equal(store.liveSession(apex.thread), apex.session, "the Apex's live conversation is still its own")
  store.close()
}

/** `+` on a plain Thread is a new Thread in its place; on an Apex, a new conversation that takes the whole tree. */
function plusOnPlainAndApex(): void {
  const store = open("plus", true)
  const plain = startThread(store)
  fin(store, plain.thread, plain.session, "api")
  const beside = plus(store, plain.thread)
  assert.notEqual(beside.thread, plain.thread, "+ on a plain Thread is a Thread of its own")
  assert.equal(store.placeOf(beside.thread), plain.thread, "beside it, in its place")
  assert.deepEqual(store.threadOrigin(beside.thread), { thread: beside.thread, why: "new", from: plain.thread })
  assert.deepEqual(childrenOf(store, beside.thread), [])
  assert.deepEqual(childrenOf(store, plain.thread), ["api"])
  assert.equal(store.groups().length, 0, "nothing for a window to fold")
  store.close()
}

/** 2. A plain Thread made an Apex: its Fins are the Apex's tree as they are; each new conversation takes the whole tree. */
function plainBecomesApex(): void {
  const store = open("promote", true)
  const plain = startThread(store)
  const api = fin(store, plain.thread, plain.session, "api")
  const web = fin(store, plain.thread, plain.session, "web")
  makeApex(store, plain.thread, "Platform")
  assert.equal(store.edges().of(api)?.parent, plain.thread, "nothing moves when it's made an Apex")
  assert.equal(store.edges().of(api)?.parentSession, plain.session)
  const second = plus(store, plain.thread)
  assert.equal(second.thread, plain.thread, "+ on an Apex is a conversation of the same Apex")
  assert.equal(store.liveSession(plain.thread), second.session, "the newest leads")
  for (const child of [api, web]) assert.equal(store.edges().of(child)?.parentSession, second.session, "and holds every Fin")
  const third = plus(store, plain.thread)
  assert.equal(store.liveSession(plain.thread), third.session)
  assert.equal(store.edges().of(api)?.parentSession, third.session, "the tree survives later conversations")
  assert.equal(store.group(plain.thread)?.live, third.session, "its group names the live one for windows")
  store.close()
  const reopened = open("promote", true)
  assert.deepEqual(reopened.thread(plain.thread)?.sessions.length, 3, "an Apex is never split")
  assert.deepEqual(childrenOf(reopened, plain.thread), ["api", "web"])
  reopened.close()
}

/** 3. An Apex made a plain Thread: the live conversation keeps the Thread and the tree; earlier ones are Threads beside it. */
function apexBecomesPlain(): void {
  const store = open("demote", true)
  const apex = startThread(store)
  makeApex(store, apex.thread, "Platform")
  const api = fin(store, apex.thread, apex.session, "api")
  const second = plus(store, apex.thread)
  const web = fin(store, apex.thread, second.session, "web")
  const third = plus(store, apex.thread)
  assert.equal(store.dropApex(apex.thread), true)
  assert.deepEqual(store.thread(apex.thread)?.sessions, [third.session], "the live conversation keeps the Thread")
  for (const child of [api, web]) {
    assert.equal(store.edges().of(child)?.parent, apex.thread, "and every Fin")
    assert.equal(store.edges().of(child)?.parentSession, third.session)
  }
  for (const earlier of [apex.session, second.session]) {
    const placed = store.sessionPlacement(earlier)!
    assert.equal(placed.thread, splitThreadId(apex.thread, earlier), "an earlier conversation is a Thread of its own")
    assert.deepEqual(childrenOf(store, placed.thread), [], "with no Fins")
    assert.equal(store.placeOf(placed.thread), apex.thread, "in the same place")
  }
  store.close()
}

/**
 * 5. The split of a store an older build left, shaped like the person's: a plain Thread holding the Session it started
 * with, a fork that started 27 Fins and a `+` that started 4; an Apex of two conversations; a Fin whose starting
 * Session is no member of its Thread. Opened twice, the second open changes nothing.
 */
function migrationOfAnOlderStore(): void {
  const old = open("migration", false)
  const started = startThread(old)
  const forked = fork(old, started.conversation)
  assert.equal(forked.thread, started.thread, "an older build put the fork in its parent's Thread")
  const added = plus(old, started.thread)
  assert.equal(added.thread, started.thread)
  const byFork = Array.from({ length: 27 }, (_, index) => fin(old, started.thread, forked.session, `fork-${index}`))
  const byPlus = Array.from({ length: 4 }, (_, index) => fin(old, started.thread, added.session, `plus-${index}`))
  const stranger = startThread(old)
  const unread = fin(old, started.thread, stranger.session, "unread")
  const apex = startThread(old)
  const apexFin = fin(old, apex.thread, apex.session, "ios")
  const apexSecond = plus(old, apex.thread)
  makeApex(old, apex.thread, "Mobile")
  old.close()

  const store = open("migration", true)
  assert.deepEqual(store.thread(started.thread)?.sessions, [started.session], "the Session it started with keeps the Thread")
  const forkThread = store.sessionPlacement(forked.session)!.thread
  const plusThread = store.sessionPlacement(added.session)!.thread
  assert.equal(forkThread, splitThreadId(started.thread, forked.session))
  assert.equal(plusThread, splitThreadId(started.thread, added.session))
  for (const child of byFork) assert.equal(store.edges().of(child)?.parent, forkThread, "the fork's 27 Fins follow it")
  for (const child of byPlus) assert.equal(store.edges().of(child)?.parent, plusThread, "the +'s 4 follow it")
  assert.equal(store.edges().children(forkThread).length, 27)
  assert.equal(store.edges().children(plusThread).length, 4)
  assert.deepEqual(childrenOf(store, started.thread), ["unread"], "a Fin whose starting Session isn't the Thread's stays with the Thread that kept its id")
  assert.equal(store.edges().of(unread)?.parent, started.thread)
  assert.deepEqual(store.threadOrigin(forkThread), { thread: forkThread, why: "fork", from: started.thread }, "the fork says where it came from")
  assert.equal(store.threadOrigin(plusThread)?.why, "split")
  assert.equal(store.threadOrigin(plusThread)?.from, started.thread)
  assert.deepEqual(store.thread(apex.thread)?.sessions.length, 2, "an Apex stays whole")
  assert.equal(store.liveSession(apex.thread), apexSecond.session, "its newest conversation leads")
  assert.equal(store.edges().of(apexFin)?.parentSession, apexSecond.session, "and holds its Fins")
  assert.equal(store.edges().of(apexFin)?.parent, apex.thread)
  const stamp = store.groups()
  assert.deepEqual(stamp.map((group) => group.id), [apex.thread], "only the Apex has several conversations")
  store.close()
  const again = open("migration", true)
  assert.equal(again.edges().children(forkThread).length, 27, "a second open changes nothing")
  assert.deepEqual(again.thread(started.thread)?.sessions, [started.session])
  again.close()
}

/** 7. A lead Fin that held two Sessions: its own Fins follow the Session that started them; its edge stays with its first. */
function leadFinSplits(): void {
  const old = open("lead", false)
  const apex = startThread(old)
  const lead = startThread(old)
  old.keepEdge({
    child: lead.thread, parent: apex.thread, parentSession: apex.session, name: "lead", role: "lead", origin: "started",
    asked: { brief: { objective: "Lead the checkout work." } }, op: "start:lead", startedBy: { kind: "agent", session: apex.session }, createdAt: clock++,
  })
  const own = fin(old, lead.thread, lead.session, "own")
  const second = plus(old, lead.thread)
  const theirs = fin(old, lead.thread, second.session, "theirs")
  old.close()
  const store = open("lead", true)
  assert.equal(store.edges().of(lead.thread)?.parent, apex.thread, "the lead Fin keeps its place under its Apex")
  assert.equal(store.edges().of(own)?.parent, lead.thread, "the Fins its first conversation started stay")
  const split = store.sessionPlacement(second.session)!.thread
  assert.equal(store.edges().of(theirs)?.parent, split, "the other conversation's Fins follow it")
  assert.equal(store.edges().of(split), undefined, "which isn't itself a Fin of the Apex")
  store.close()
}

try {
  for (const test of [forksStartWithNoFins, plusOnPlainAndApex, plainBecomesApex, apexBecomesPlain, migrationOfAnOlderStore, leadFinSplits]) {
    test()
    console.log(`ok ${test.name}`)
  }
  console.log("test:fin-ownership ok")
} finally {
  rmSync(root, { recursive: true, force: true })
}
