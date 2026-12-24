import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import { z } from "zod"
import { SessionIdSchema, ThreadIdSchema, type SessionId, type ThreadId } from "@mako/host/contracts/thread-identity"
import { MoveIdSchema } from "@mako/host/contracts/thread-execution"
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
/** A journal's owner row, or none. */
const OwnerRowSchema = z.lazy(() => z.object({ owner: z.string() }).optional())

/** `oneConversation`: a Thread is one conversation; off, a Thread's `+` tab is a Session of the same Thread. */
function world(name: string, oneConversation = true) {
  const path = join(root, `${name}.sqlite`)
  const store = new ThreadStore(path, { now, realPath: (file: string) => file, oneConversation })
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

test("a Fin placed here for an Apex on another device is never the pass's to own: its shape says nothing of whose its Apex is", () => {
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
  // As the build before this one read a store it first opened after these placements (`placements-marked-since`): it
  // took their shape as proof then.
  const upgraded = new DatabaseSync(store.path)
  upgraded.prepare("INSERT OR REPLACE INTO store_meta (key, value) VALUES ('placements-marked-since', ?)").run(String(clock + 60 * 60_000))
  upgraded.close()
  // Only a placement's mark says it was placed, and whose (`startFin`): an edge of its shape, which an older build wrote
  // for an Apex of any account or none, or any caller of `mako:live-start` can write, stays nobody's.
  const plan = store.ownLaunches(proof(enrolledAt))!
  assert.deepEqual(plan.owned, [], "no placement is proven by its shape, placed since the sign-in or not")
  assert.equal(plan.kept["before-enrollment"], 1, "one placed before the sign-in")
  assert.equal(plan.kept["not-a-launch"], 2, "one placed since, and one that followed its Apex, are no launch here")
  const published = store.publication(owner)
  assert.ok(!published.threads.has(since.thread) && !published.threads.has(before.thread) && !published.threads.has(followed.thread))
  store.close()
})

test("a move carries the account its Thread's journals were all launched for, and none when one of them isn't that one's", () => {
  const source = world("carried-from", false)
  const ownedBy = (placed: Placed, account: string) => {
    const db = new DatabaseSync(source.path)
    db.prepare("INSERT INTO journal_accounts VALUES (?, ?, ?, ?)").run(placed.conversation, placed.session, placed.thread, account)
    db.close()
  }
  // A Thread of two conversations, each in a Session of its own, owned as given (`undefined`: by none).
  const thread = (first: string, second: string | undefined): Placed[] => {
    const one = source.launch()
    const session = source.store.createSession({ operationId: randomUUID(), thread: one.thread, actor: source.store.person() }).session
    const two = source.register(source.facts({ session }))
    ownedBy(one, first)
    if (second) ownedBy(two, second)
    return [one, two]
  }
  const same = world("carried-same")
  const other = world("carried-other")
  const released = (placed: Placed, to: ReturnType<typeof world>) => {
    const move = MoveIdSchema.parse(randomUUID())
    source.store.beginMove({ move, thread: placed.thread, target: to.store.self, actor: source.store.person() })
    return source.store.release({ operationId: randomUUID(), move, actor: source.store.person() })
  }
  const toSame = thread(owner, owner)
  const toOther = thread(owner, owner)
  const carried = released(toSame[0]!, same)
  assert.equal(carried.account, owner, "every journal its account's: the move carries that account")
  assert.equal(released(thread(owner, undefined)[0]!, same).account, undefined, "one held for no account: none")
  assert.equal(released(thread(owner, "other")[0]!, same).account, undefined, "one of another account's: none")
  // Claimed where the same account is signed in, its journals are that account's; where another is, no one's.
  const ownersAt = (at: ReturnType<typeof world>, placed: Placed[]) => {
    const db = new DatabaseSync(at.path, { readOnly: true })
    const owners = placed.map((each) => OwnerRowSchema.parse(db.prepare("SELECT owner FROM journal_accounts WHERE conversation = ?").get(each.conversation))?.owner)
    db.close()
    return owners
  }
  same.store.claim({ operationId: randomUUID(), handoff: carried, actor: same.store.person(), owner })
  assert.deepEqual(ownersAt(same, toSame), [owner, owner], "its account's where it arrived signed in to that account")
  other.store.claim({ operationId: randomUUID(), handoff: released(toOther[0]!, other), actor: other.store.person(), owner: "other" })
  assert.deepEqual(ownersAt(other, toOther), [undefined, undefined], "and no one's where another account is")
  // A journal this store already files under another of its Threads, held for no account, stays no one's though the
  // handoff names it: the claim owns only journals new here or already in the Thread it takes.
  const stray = world("carried-stray")
  const named = thread(owner, owner)
  const filed = stray.register(stray.facts({ conversationId: named[1]!.conversation }))
  stray.store.claim({ operationId: randomUUID(), handoff: released(named[0]!, stray), actor: stray.store.person(), owner })
  assert.notEqual(stray.store.journalPlacement(filed.conversation)?.thread, named[0]!.thread, "it stays in the Thread it was filed in")
  assert.deepEqual(ownersAt(stray, named), [owner, undefined], "the Thread's own journal is its account's; the other Thread's stays no one's")
  // A Session that left here in one Thread and comes back in another (moved there while it was away) is laid into the
  // Thread it comes back in, and its journals are that Thread's account's, as they were where it came from.
  const rehomed = world("carried-rehomed")
  const away = rehomed.launch()
  const leaving = MoveIdSchema.parse(randomUUID())
  rehomed.store.beginMove({ move: leaving, thread: away.thread, target: other.store.self, actor: rehomed.store.person() })
  const left = rehomed.store.release({ operationId: randomUUID(), move: leaving, actor: rehomed.store.person() }).sessions[0]!
  const joined = thread(owner, owner)
  const back = released(joined[0]!, rehomed)
  const withMoved = { ...back, sessions: [...back.sessions, { ...left, position: back.sessions.length, generation: left.generation + 2 }] }
  rehomed.store.claim({ operationId: randomUUID(), handoff: withMoved, actor: rehomed.store.person(), owner })
  assert.equal(rehomed.store.journalPlacement(away.conversation)?.thread, joined[0]!.thread, "the Session is laid into the Thread it came back in")
  assert.deepEqual(ownersAt(rehomed, [away]), [owner], "and its journal is that Thread's account's, as it was there")
  for (const each of [source, same, other, stray, rehomed]) each.store.close()
})
