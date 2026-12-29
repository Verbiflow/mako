import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { SHIVER_WAIT } from "@mako/host/contracts/turn-waits"
import { SessionIdSchema, type SessionId, type ThreadId } from "@mako/host/contracts/thread-identity"
import { ProjectCoordinationStore } from "@mako/host/workspaces/project-coordination"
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
 *    shape of the incident: a fork with 27 Fins and a `+` with 4), an Apex stays whole with its newest
 *    conversation leading, and a Fin whose starting Session isn't the Thread's stays with the Thread that kept its id.
 * 7. A lead Fin (a Fin with Fins of its own) that held two Sessions splits by the same plain-Thread rule.
 *
 * And what a Thread opened beside a Fin is (its sibling, under the same parent), and that Mako's check-in leaves a
 * conversation that no longer leads Fins: both for a store an earlier build split, as a repair on open.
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

/** A conversation and where the store placed it. */
interface Placed {
  thread: ThreadId
  session: SessionId
  conversation: string
}

function startThread(store: ThreadStore, harness = "claude"): Placed {
  const facts = journal({ harness })
  const placed = store.registerJournal(facts, store.person())
  return { thread: placed.thread, session: placed.session, conversation: facts.conversationId }
}

function plus(store: ThreadStore, thread: ThreadId, harness = "codex"): Placed {
  const created = store.createSession({ operationId: randomUUID(), thread, actor: store.person() })
  const facts = journal({ harness, session: created.session })
  const placed = store.registerJournal(facts, store.person())
  return { thread: placed.thread, session: placed.session, conversation: facts.conversationId }
}

function fork(store: ThreadStore, parentConversation: string): Placed {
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

function rejectedStartsLeaveNoPlaceOrHandover(): void {
  const store = open("web-start", true)
  const database = new DatabaseSync(join(root, "web-start.sqlite"), { readOnly: true })
  const places = () => database.prepare("SELECT thread_id, place_thread FROM thread_places ORDER BY thread_id").all()
  for (const apex of [false, true]) {
    const source = store.registerJournal(journal({ harness: "claude", bindings: [] }), store.person(), "account")
    const child = fin(store, source.thread, source.session, "api")
    if (apex) makeApex(store, source.thread, "Mobile")
    const generation = store.execution(source.session)!.generation
    const before = store.groups()
    const shared = places()
    const session = SessionIdSchema.parse(randomUUID())
    const facts = journal({ harness: "codex", session, bindings: [] })
    const rejected = () => {
      assert.equal(store.sessionPlacement(session), undefined)
      assert.equal(store.journalPlacement(facts.conversationId), undefined)
      assert.deepEqual(store.groups(), before)
      assert.deepEqual(places(), shared)
      store.assertMovePlace(source.thread)
      assert.equal(store.edges().of(child)?.parentSession, source.session)
    }
    assert.throws(() => store.startBeside({ ...source, generation: generation + 1 }, facts, undefined, () => assert.fail()), /moved/)
    rejected()
    assert.throws(() => store.startBeside({ ...source, generation }, facts, "other", () => assert.fail()), /account/)
    rejected()
    const launch = (commit: () => void) => store.startBeside({ ...source, generation }, facts, "account", commit)
    assert.throws(() => launch(() => {
      const placed = store.journalPlacement(facts.conversationId)!
      assert.equal(placed.session, session)
      if (apex) assert.equal(store.edges().of(child)?.parentSession, session)
      else {
        assert.notEqual(placed.thread, source.thread)
        assert.equal(store.placeOf(placed.thread), source.thread)
      }
      throw new Error("journal unavailable")
    }), /journal unavailable/)
    rejected()
    launch(() => {})
    assert.equal(store.journalPlacement(facts.conversationId)?.session, session)
    assert.equal(store.edges().of(child)?.parentSession, apex ? session : source.session)
    assert.ok(store.publication("account").sessions.has(session))
    assert.equal(places().length, shared.length + (apex ? 0 : 1))
    if (!apex) assert.throws(() => store.assertMovePlace(source.thread))
  }
  database.close()
  store.close()
}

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

/**
 * `+` on a Thread that was itself opened beside another: the new one works in the place's owner's worktree, and its
 * header names the Thread `+` was pressed on. A row from before that was kept names the owner, as it did then.
 */
function plusBesideABesideNamesIt(): void {
  const store = open("plus-beside", true)
  const owner = startThread(store)
  const first = plus(store, owner.thread)
  const second = plus(store, first.thread)
  assert.equal(store.placeOf(second.thread), owner.thread, "in the owner's place")
  assert.deepEqual(store.threadOrigin(second.thread), { thread: second.thread, why: "new", from: first.thread }, "named after the Thread + was pressed on")
  assert.deepEqual(store.threadOrigin(first.thread), { thread: first.thread, why: "new", from: owner.thread })
  store.close()
  // As a build before `from_thread` left the row: the owner, still.
  const raw = new DatabaseSync(join(root, "plus-beside.sqlite"))
  raw.prepare("UPDATE thread_places SET from_thread = NULL WHERE thread_id = ?").run(second.thread)
  raw.close()
  const again = open("plus-beside", true)
  assert.deepEqual(again.threadOrigin(second.thread), { thread: second.thread, why: "new", from: owner.thread })
  again.close()
  // A store made before the column gets it at its next open, its rows kept.
  const older = new DatabaseSync(join(root, "plus-beside.sqlite"))
  older.exec("ALTER TABLE thread_places DROP COLUMN from_thread")
  older.close()
  const reopened = open("plus-beside", true)
  assert.deepEqual(reopened.threadOrigin(second.thread), { thread: second.thread, why: "new", from: owner.thread })
  const third = plus(reopened, second.thread)
  assert.deepEqual(reopened.threadOrigin(third.thread), { thread: third.thread, why: "new", from: second.thread })
  reopened.close()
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
  const beside = store.edges().of(split)
  assert.equal(beside?.parent, apex.thread, "and sits beside the lead under its Apex, never at the top of the rail")
  assert.equal(beside?.role, "worker", "a sibling, not a second lead")
  assert.deepEqual(childrenOf(store, split), ["theirs"])
  store.close()
}

/**
 * A Thread opened beside a Fin, with `+` or a fork, is that Fin's sibling: an edge under the same parent and starting
 * Session, open, so it sits where the Fin does in the rail and its parent hears it like any Fin.
 */
function besideAFin(): void {
  const store = open("beside", true)
  const parent = startThread(store)
  const api = fin(store, parent.thread, parent.session, "api")
  const apiConversation = store.conversationsOf(store.thread(api)!.sessions[0]!)[0]!
  const added = plus(store, api)
  assert.notEqual(added.thread, api, "+ on a Fin is a Thread of its own")
  const edge = store.edges().of(added.thread)
  assert.equal(edge?.parent, parent.thread, "under the Fin's parent")
  assert.equal(edge?.parentSession, parent.session, "and the Session that started the Fin")
  assert.equal(edge?.origin, "attached")
  assert.equal(edge?.closedAt, undefined, "open: someone is about to work in it")
  assert.equal(edge?.name, "api-2", "named after the Fin, as no other of the parent's")
  const forked = fork(store, apiConversation)
  assert.equal(store.edges().of(forked.thread)?.parent, parent.thread, "a fork of a Fin sits beside it too")
  assert.equal(store.edges().of(forked.thread)?.name, "api-3")
  assert.deepEqual(childrenOf(store, parent.thread), ["api", "api-2", "api-3"])
  const top = plus(store, parent.thread)
  assert.equal(store.edges().of(top.thread), undefined, "+ beside a Thread that's no Fin stays a Thread of its own")
  store.close()
}

/**
 * The split of an older store where the person forked a Fin into its Thread: the fork becomes a Thread of its own,
 * beside the Fin under the same parent and closed as finished. A store an earlier build split without that edge gets
 * it on its next open, and a third open changes nothing.
 */
function splitFinGetsSiblings(): void {
  const old = open("fin-fork", false)
  const parent = startThread(old)
  const api = fin(old, parent.thread, parent.session, "api")
  const apiConversation = old.conversationsOf(old.thread(api)!.sessions[0]!)[0]!
  const forked = fork(old, apiConversation)
  assert.equal(forked.thread, api, "an older build put the fork in the Fin's Thread")
  old.close()
  const store = open("fin-fork", true)
  const split = store.sessionPlacement(forked.session)!.thread
  assert.notEqual(split, api)
  const edge = store.edges().of(split)
  assert.equal(edge?.parent, parent.thread, "the fork sits beside the Fin")
  assert.ok(edge?.closedAt !== undefined, "closed as finished: nobody is at work in it")
  assert.equal(store.edges().of(api)?.parent, parent.thread, "the Fin keeps its own edge")
  store.close()
  // As an earlier build left it: split, with no sibling edge.
  const raw = new DatabaseSync(join(root, "fin-fork.sqlite"))
  raw.prepare("DELETE FROM thread_parents WHERE child_thread = ?").run(split)
  raw.close()
  const repaired = open("fin-fork", true)
  assert.equal(repaired.edges().of(split)?.parent, parent.thread, "the next open repairs it")
  const count = repaired.edges().children(parent.thread).length
  repaired.close()
  const again = open("fin-fork", true)
  assert.equal(again.edges().children(parent.thread).length, count, "and the one after changes nothing")
  again.close()
}

function checkIn(store: ThreadStore, at: Placed): string {
  const id = randomUUID()
  store.armTurnWait({ id, thread: at.thread, conversation: at.conversation, description: SHIVER_WAIT, items: [], returnWhen: "any", endsBy: clock + 3_600_000, createdAt: clock++, met: {}, state: "armed", armedBy: "mako" })
  return id
}

/**
 * Mako's check-in ("Waiting for the Shiver") stays only on a conversation that leads Fins: the open after a split ends
 * the one an older build armed on an Apex's earlier conversation and on a Thread the split left with no Fins, keeps
 * the live conversation's, and names the Thread a moved conversation is in now.
 */
function staleCheckInsEnd(): void {
  const old = open("check-ins", false)
  const started = startThread(old)
  const forked = fork(old, started.conversation)
  fin(old, started.thread, forked.session, "web")
  const apex = startThread(old)
  fin(old, apex.thread, apex.session, "ios")
  const apexSecond = plus(old, apex.thread)
  makeApex(old, apex.thread, "Mobile")
  const startedWait = checkIn(old, started)
  const forkWait = checkIn(old, forked)
  const earlierWait = checkIn(old, apex)
  const liveWait = checkIn(old, apexSecond)
  old.close()
  const store = open("check-ins", true)
  assert.equal(store.turnWait(startedWait)?.state, "cancelled", "the Thread the split left with no Fins doesn't wait for them")
  assert.equal(store.turnWait(startedWait)?.cancelled?.by, "replaced")
  assert.equal(store.turnWait(earlierWait)?.state, "cancelled", "an Apex's earlier conversation is history and isn't woken")
  assert.equal(store.turnWait(liveWait)?.state, "armed", "the Apex's live conversation keeps its check-in")
  assert.equal(store.turnWait(forkWait)?.state, "armed", "the fork that started the Fin keeps its check-in")
  assert.equal(store.turnWait(forkWait)?.thread, store.sessionPlacement(forked.session)!.thread, "naming the Thread it's in now")
  store.close()
  const again = open("check-ins", true)
  assert.equal(again.turnWait(liveWait)?.state, "armed", "a second open changes nothing")
  assert.equal(again.turnWait(forkWait)?.state, "armed")
  again.close()
}

/** A project record must not adopt the Fin, consume a pending action or post a second wake. */
async function coordinationUpgrade() {
  const old = open("coordination", false)
  const parent = startThread(old)
  const independent = startThread(old)
  const child = fin(old, parent.thread, parent.session, "review")
  const wait = checkIn(old, parent)
  const report = {
    id: "report:" + child + ":ready", child, status: "done" as const, summary: "Ready for review.",
    action: "Review the result.", followUp: { ref: "patch", version: "v1" }, ownerGeneration: 1, at: clock++,
  }
  old.keepReport(report)
  old.close()
  for (const pass of [1, 2]) {
    const store = open("coordination", true)
    try {
      const before = store.version()
      const coordination = new ProjectCoordinationStore(join(root, "facts.sqlite"), {
        owner: () => undefined,
        identities: async () => ({ project: null }),
        listed: () => [parent.thread, independent.thread, child].map(threadId => ({
          threadId, title: threadId, folder: "project", parentThreadId: store.edges().of(threadId)?.parent,
        })),
      })
      if (pass === 1) await coordination.change(independent.thread, {
        kind: "claim", id: "file", path: "file.ts", expectedVersion: 0,
      })
      const snapshot = await coordination.read(child)
      assert.equal(snapshot.claims[0]?.ownerThreadId, independent.thread)
      assert.equal(snapshot.threads.find(row => row.threadId === child)?.parentThreadId, parent.thread)
      assert.equal(store.version(), before)
      assert.equal(store.reportAction(report.id)?.owner, parent.thread)
      assert.equal(store.reportAction(report.id)?.disposition.kind, "pending")
      assert.equal(store.reportDeliveredAt(report.id), undefined)
      assert.equal(store.turnWait(wait)?.state, "armed")
      assert.equal(store.turnWaitsOf(parent.conversation).length, 1)
      assert.equal(store.turnWaitsOf(independent.conversation).length, 0)
      assert.equal(store.pendingActionThreads().has(independent.thread), false)
    } finally {
      store.close()
    }
  }
}

try {
  for (const test of [rejectedStartsLeaveNoPlaceOrHandover, forksStartWithNoFins, plusOnPlainAndApex, plusBesideABesideNamesIt, plainBecomesApex, apexBecomesPlain, migrationOfAnOlderStore, leadFinSplits, besideAFin, splitFinGetsSiblings, staleCheckInsEnd]) {
    test()
    console.log(`ok ${test.name}`)
  }
  await coordinationUpgrade()
  console.log("ok coordinationUpgrade")
  console.log("test:fin-ownership ok")
} finally {
  rmSync(root, { recursive: true, force: true })
}
