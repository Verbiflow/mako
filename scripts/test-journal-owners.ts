import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import { SessionIdSchema, ThreadIdSchema, type SessionId, type ThreadId } from "@mako/host/contracts/thread-identity"
import { ENROLLMENT_MARGIN_MS } from "@mako/host/threads/journal-owners"
import { ThreadStore, type JournalFacts } from "@mako/host/threads/store"

/**
 * Journals Mako started before launches recorded their owner (`ThreadStore.ownLaunches`, `docs/one-conversation.md`):
 * only what this sign-in proves is owned; everything else stays for the person's review, counted by why.
 */

const owner = "account"
const root = mkdtempSync(join(tmpdir(), "mako-journal-owners-"))
test.after(() => rmSync(root, { recursive: true, force: true }))
let clock = Date.parse("2026-12-01T09:00:00.000Z")
const now = () => clock++

interface Placed { thread: ThreadId; session: SessionId; conversation: string }

function world(name: string) {
  const path = join(root, `${name}.sqlite`)
  const store = new ThreadStore(path, { now, realPath: (file: string) => file, oneConversation: true })
  const elsewhere = new Set<string>()
  const register = (facts: JournalFacts, creator?: string): Placed => {
    const placed = store.registerJournal(facts, store.person(), creator)
    return { ...placed, conversation: facts.conversationId }
  }
  const facts = (more: Partial<JournalFacts> = {}): JournalFacts => {
    const native = randomUUID()
    return { conversationId: randomUUID(), createdAt: clock++, harness: "claude", bindings: [{ provider: "claude", nativeId: native, path: `/natives/${native}.jsonl` }], ...more }
  }
  const launch = () => register(facts())
  const fin = (parent: Placed, name: string, creator?: string): Placed => {
    const child = register(creator ? facts({ bindings: [] }) : facts(), creator)
    store.keepEdge({
      child: child.thread, parent: parent.thread, parentSession: parent.session, name, role: "worker", origin: "started",
      asked: { brief: { objective: name } }, op: `start:${parent.session}:${name}`, startedBy: { kind: "agent", session: parent.session }, createdAt: clock++,
    })
    return child
  }
  const proof = (enrolledAt: number) => ({ owner, enrolledAt, journalHere: (id: string) => !elsewhere.has(id) })
  return { store, path, register, facts, launch, fin, proof, elsewhere }
}

test("only launches this sign-in proves are owned, whole Threads at a time, and the rest are counted by why", () => {
  const { store, path, register, facts, launch, fin, proof, elsewhere } = world("proof")
  const before = launch()
  const enrolledAt = clock
  clock += ENROLLMENT_MARGIN_MS - 10
  const inMargin = launch()
  clock += 20
  const mine = launch()
  const finOfMine = fin(mine, "api")
  const finOfEarlier = fin(before, "web")
  const forked = register(facts({ ancestry: { parentId: mine.conversation, placement: "parent-thread" } }))
  const captured = register(facts({ threadPath: "/natives/terminal.jsonl" }))
  const otherProfile = launch()
  elsewhere.add(otherProfile.conversation)
  // Another account's Fin under a Thread here ties that Thread to the other account.
  const shared = launch()
  fin(shared, "theirs", "other")
  const plan = store.ownLaunches(proof(enrolledAt), { dryRun: true })!
  assert.equal(store.publication(owner).sessions.size, 0, "a dry run writes nothing")
  assert.deepEqual(new Set(plan.owned.map(row => row.session)), new Set([mine.session, finOfMine.session, forked.session]))
  assert.deepEqual(plan.kept, {
    discovered: 1, "before-enrollment": 2, "not-here": 1, merged: 0, conflict: 1, "not-a-launch": 0, parent: 1, shared: 0,
  }, "earlier and in-margin launches, a capture, another profile's journal, a Thread with another account's Fin, and a Fin of an earlier launch")
  assert.deepEqual(plan.discovered, { captured: 1 })
  assert.ok(!plan.owned.some(row => [before, inMargin, captured, otherProfile, shared, finOfEarlier].some(kept => kept.session === row.session)))

  assert.deepEqual(store.ownLaunches(proof(enrolledAt))?.owned, plan.owned)
  const published = store.publication(owner)
  for (const placed of [mine, finOfMine, forked]) assert.ok(published.sessions.has(placed.session))
  assert.ok(published.unvouched?.has(before.session) && published.unvouched.has(captured.session), "what isn't proven stays unvouched")
  assert.equal(store.ownLaunches(proof(enrolledAt)), undefined, "a store is looked at once for an owner and enrollment")

  // The person confirms the earlier launch in the review: its Fin, started after the sign-in, now follows it.
  const db = new DatabaseSync(path)
  db.prepare("INSERT INTO journal_accounts VALUES (?, ?, ?, ?)").run(before.conversation, before.session, before.thread, owner)
  db.close()
  assert.deepEqual(store.ownLaunches(proof(enrolledAt), { again: true })?.owned.map(row => row.session), [finOfEarlier.session])
  store.close()
})

test("a disputed native record, a move or another account's owner keeps a launch unowned", () => {
  const { store, path, launch, proof } = world("conflicts")
  const enrolledAt = clock - ENROLLMENT_MARGIN_MS - 1
  const disputed = launch()
  const moved = launch()
  const taken = launch()
  const db = new DatabaseSync(path)
  const native = db.prepare("SELECT harness, native FROM journal_natives WHERE conversation=?").get(disputed.conversation)!
  db.prepare("INSERT INTO journal_natives VALUES (?, ?, ?)").run(randomUUID(), native.harness, native.native)
  db.prepare("UPDATE executions SET generation=2 WHERE session_id=?").run(moved.session)
  db.prepare("INSERT INTO session_reservations VALUES (?, ?, ?)").run(taken.session, taken.thread, "other")
  db.close()
  const plan = store.ownLaunches(proof(enrolledAt))!
  assert.deepEqual(plan.owned, [])
  assert.equal(plan.kept.conflict, 2)
  assert.equal(plan.kept["not-here"], 1)
  assert.equal(store.publication(owner).sessions.size, 0)
  store.close()
})

test("a Fin an older build placed here for an Apex on another device, since this sign-in began, is this account's; an unmarked one since the marks began is nobody's", () => {
  const { store, register, facts, proof } = world("placed")
  // As a placement here writes it (`FinsHere.place`): its Thread and journal, under an Apex whose Thread and Session are
  // on the device that placed it, never in this store.
  const placed = (name: string, source?: { account: string; device: string; name: string }): Placed => {
    const child = register(facts({ bindings: [] }))
    const apexSession = SessionIdSchema.parse(randomUUID())
    store.keepEdge({
      child: child.thread, parent: ThreadIdSchema.parse(randomUUID()), parentSession: apexSession, name, role: "worker", origin: "started",
      asked: { brief: { objective: name } }, op: `start:${apexSession}:${name}`, startedBy: { kind: "agent", session: apexSession }, createdAt: clock++,
      remote: { device: randomUUID(), conversation: randomUUID(), access: "auto", ...(source && { source }) },
    })
    return child
  }
  const before = placed("before")
  const enrolledAt = clock
  clock += ENROLLMENT_MARGIN_MS + 10
  const since = placed("since")
  // A Fin that followed its Apex away from here is no placement: its Apex's move says nothing of who started it.
  const followed = placed("followed", { account: "account", device: randomUUID(), name: "MacBook" })
  // This build opened the store only now, as an upgrade does: the placements above are an older build's, unmarked.
  const upgraded = new DatabaseSync(store.path)
  upgraded.prepare("UPDATE store_meta SET value = ? WHERE key = 'placements-marked-since'").run(String(clock++))
  upgraded.close()
  // Since then, only a placement's mark says it was placed, and whose: an edge of its shape, which any caller of
  // `mako:live-start` can write, or an older build rolled back to writes with no word of its Apex's account, isn't one.
  const unmarked = placed("unmarked")
  const plan = store.ownLaunches(proof(enrolledAt))!
  assert.deepEqual(plan.owned.map(row => row.session), [since.session], "the Fin an older build placed since the sign-in, with no Apex here to prove it by")
  assert.equal(plan.kept["before-enrollment"], 1, "one placed before it could have been placed under another account")
  assert.equal(plan.kept["not-a-launch"], 2, "one that followed its Apex, and one with no mark since the marks began, are no launch here")
  const published = store.publication(owner)
  assert.ok(published.threads.has(since.thread) && !published.threads.has(before.thread) && !published.threads.has(followed.thread) && !published.threads.has(unmarked.thread))
  store.close()
})
