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
/** A journal's whole owner row, or none. */
const RowSchema = z.lazy(() => z.object({ session: z.string(), thread: z.string(), owner: z.string() }).optional())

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
  for (const each of [source, same, other, stray]) each.store.close()
})

test("a Session that comes back in another Thread than it left in is listed there for its account, whatever row it had", async () => {
  const source = world("rehomed-from", false)
  const rowAt = (path: string, placed: Placed, account: string) => {
    const db = new DatabaseSync(path)
    db.prepare("INSERT INTO journal_accounts VALUES (?, ?, ?, ?)").run(placed.conversation, placed.session, placed.thread, account)
    db.close()
  }
  const rowOf = (path: string, conversation: string) => {
    const db = new DatabaseSync(path, { readOnly: true })
    const row = RowSchema.parse(db.prepare("SELECT session, thread, owner FROM journal_accounts WHERE conversation = ?").get(conversation))
    db.close()
    return row
  }
  /**
   * Thread B's one Session leaves this device (its journal held as `held` says, or for none), and comes back inside
   * Thread A, which began on the source as `owner`'s: moved there while it was away. Claimed as `signedIn`.
   */
  const rehomeInto = async (here: ReturnType<typeof world>, held: string | undefined, signedIn: string | undefined, before?: (store: ThreadStore) => Promise<void>) => {
    const away = here.launch()
    if (held) rowAt(here.path, away, held)
    const leaving = MoveIdSchema.parse(randomUUID())
    here.store.beginMove({ move: leaving, thread: away.thread, target: source.store.self, actor: here.store.person() })
    const left = here.store.release({ operationId: randomUUID(), move: leaving, actor: here.store.person() }).sessions[0]!
    const joined = source.launch()
    rowAt(source.path, joined, owner)
    const move = MoveIdSchema.parse(randomUUID())
    source.store.beginMove({ move, thread: joined.thread, target: here.store.self, actor: source.store.person() })
    const back = source.store.release({ operationId: randomUUID(), move, actor: source.store.person() })
    assert.equal(back.account, owner)
    const handoff = { ...back, sessions: [...back.sessions, { ...left, position: back.sessions.length, generation: left.generation + 2 }] }
    await before?.(here.store)
    here.store.claim({ operationId: randomUUID(), handoff, actor: here.store.person(), ...(signedIn && { owner: signedIn }) })
    assert.equal(here.store.journalPlacement(away.conversation)?.thread, joined.thread, "the Session is laid into the Thread it came back in")
    const listed = () => here.store.publication(owner).sessions
    return { here, away, joined, listed }
  }
  const rehome = (name: string, held: string | undefined, signedIn: string | undefined, before?: (store: ThreadStore) => Promise<void>) =>
    rehomeInto(world(name), held, signedIn, before)

  // Held for no account here: the account the Thread left as owns it, and the Thread is listed whole.
  const unowned = await rehome("rehomed-unowned", undefined, owner)
  assert.ok(unowned.listed().has(unowned.joined.session) && unowned.listed().has(unowned.away.session), "listed, the Session that moved in too")
  assert.deepEqual(rowOf(unowned.here.path, unowned.away.conversation), { session: unowned.away.session, thread: unowned.joined.thread, owner })

  // Already the account's here, from its launch: its row follows it to the Thread it came back in.
  const owned = await rehome("rehomed-owned", owner, owner)
  assert.ok(owned.listed().has(owned.joined.session) && owned.listed().has(owned.away.session), "listed: the account's row now names where it is")
  assert.deepEqual(rowOf(owned.here.path, owned.away.conversation), { session: owned.away.session, thread: owned.joined.thread, owner })

  // Another account's here: it stays that account's, where it was, and the Thread isn't this account's to list.
  const others = await rehome("rehomed-others", "other", owner)
  assert.deepEqual(rowOf(others.here.path, others.away.conversation), { session: others.away.session, thread: others.away.thread, owner: "other" }, "another account's row stays theirs")
  assert.ok(!others.listed().has(others.joined.session), "and the Thread holding it isn't listed for this account")

  // A row a claim from before left naming the Thread it was in (claimed with no account read): healed at the next pass,
  // from this store's own record of the move it took, and the Thread is listed.
  // The Thread's own journal the account's here, as the person's review would make it: only the stale row is in the way.
  const staleInto = async (here: ReturnType<typeof world>, before?: (store: ThreadStore) => Promise<void>) => {
    const made = await rehomeInto(here, owner, undefined, before)
    rowAt(made.here.path, made.joined, owner)
    return made
  }
  const staleAt = (name: string, before?: (store: ThreadStore) => Promise<void>) => staleInto(world(name), before)
  // A pass before it arrived reads what this store sent, which it doesn't follow, and the arrival after is still read.
  const stale = await staleAt("rehomed-stale", async (store) => assert.equal(await store.followArrivedOwners(owner), 0, "nothing has arrived yet"))
  assert.equal(rowOf(stale.here.path, stale.away.conversation)?.thread, stale.away.thread, "the row still names the Thread it left in")
  assert.ok(!stale.listed().has(stale.away.session) && !stale.listed().has(stale.joined.session), "so the Thread it came back in isn't listed")
  assert.equal(await stale.here.store.followArrivedOwners(owner), 1, "the pass points the account's row at where the journal is")
  assert.ok(stale.listed().has(stale.away.session) && stale.listed().has(stale.joined.session), "the Thread is listed whole")
  // Each arrival is read once for the account: put back as it was, the row isn't looked at by the next pass, which has
  // nothing new to read. Every start runs one, so a store with many arrivals pays for each of them once.
  const unhealed = new DatabaseSync(stale.here.path)
  unhealed.prepare("UPDATE journal_accounts SET thread = ? WHERE conversation = ?").run(stale.away.thread, stale.away.conversation)
  unhealed.close()
  assert.equal(await stale.here.store.followArrivedOwners(owner), 0, "the next pass reads no arrival again")
  assert.equal(rowOf(stale.here.path, stale.away.conversation)?.thread, stale.away.thread, "so the row put back stays put")
  assert.equal(await stale.here.store.followArrivedOwners("other"), 0, "another account's pass moves nothing of this one's")
  assert.equal(await stale.here.store.followArrivedOwners(owner), 0, "nor this account's mark: its next pass still reads nothing again")
  // A copy of the store that numbered its rows again isn't the one the pass read: it reads every arrival again.
  const renumbered = new DatabaseSync(stale.here.path)
  renumbered.prepare("UPDATE journal_accounts SET thread = ? WHERE conversation = ?").run(stale.away.thread, stale.away.conversation)
  renumbered.prepare("UPDATE moves SET id = ? WHERE rowid = (SELECT max(rowid) FROM moves)").run(randomUUID())
  renumbered.close()
  assert.equal(await stale.here.store.followArrivedOwners(owner), 1, "rows numbered again are read again")

  // One arrival whose recorded handoff can't be read is left as it is; the rest are followed, and the pass ends.
  const corrupt = await staleAt("rehomed-corrupt")
  const moves = new DatabaseSync(corrupt.here.path)
  moves.prepare(`INSERT INTO moves (id, thread_id, source_kind, source_id, target_kind, target_id, phase, handoff, outcome, created_at, created_by, updated_at)
    SELECT ?, thread_id, source_kind, source_id, target_kind, target_id, phase, '{"move":', outcome, created_at, created_by, updated_at
    FROM moves WHERE phase = 'arrived' AND thread_id = ?`).run(randomUUID(), corrupt.joined.thread)
  moves.close()
  assert.equal(await corrupt.here.store.followArrivedOwners(owner), 1, "the readable arrival is followed past the one that can't be read")
  assert.ok(corrupt.listed().has(corrupt.away.session), "and its Thread listed")
  assert.equal(await corrupt.here.store.followArrivedOwners(owner), 0, "the unreadable one isn't read again")

  // Only what this store took and laid in: an arrival recorded as refused, one this store sent elsewhere, and one laid
  // in another Thread than the journal is in now aren't followed.
  const changed = async (name: string, change: string) => {
    const made = await staleAt(name)
    const db = new DatabaseSync(made.here.path)
    db.prepare(`UPDATE moves SET ${change} WHERE phase = 'arrived' AND thread_id = ?`).run(made.joined.thread)
    db.close()
    const wrote = await made.here.store.followArrivedOwners(owner)
    made.here.store.close()
    return wrote
  }
  assert.equal(await changed("rehomed-refused", "phase = 'refused'"), 0, "a refused arrival laid nothing in")
  assert.equal(await changed("rehomed-sent", "target_id = 'elsewhere'"), 0, "a move to another device is that device's to follow")
  assert.equal(await changed("rehomed-elsewhere", `handoff = json_set(handoff, '$.thread.id', '${randomUUID()}')`), 0, "a journal in another Thread than the move laid it in")
  // The pass owns nothing new: claimed while signed out, a journal held for no one stays so.
  const signedOut = await rehome("rehomed-signed-out", undefined, undefined)
  assert.equal(await signedOut.here.store.followArrivedOwners(owner), 0, "nothing to follow")
  assert.equal(rowOf(signedOut.here.path, signedOut.away.conversation), undefined, "and nothing owned")

  // Five stale rows in one store, opened again as a host starts: each Session that came back inside another Thread is
  // split into a Thread of its own (`splitThreads`), and its row is followed there.
  const many = async (name: string) => {
    const at = world(name)
    const made: Awaited<ReturnType<typeof staleInto>>[] = []
    for (let count = 0; count < 5; count++) made.push(await staleInto(at))
    at.store.close()
    const here = { path: at.path, store: new ThreadStore(at.path, { now, realPath: (file: string) => file, oneConversation: true }) }
    for (const each of made) assert.notEqual(here.store.journalPlacement(each.away.conversation)?.thread, each.joined.thread, "split from the Thread it came back in")
    const healed = () => made.filter((each) => {
      const placement = here.store.journalPlacement(each.away.conversation)
      return rowOf(here.path, each.away.conversation)?.thread === placement?.thread && here.store.publication(owner).sessions.has(each.away.session)
    }).length
    return { here, made, healed }
  }
  const rowsOf = (path: string) => {
    const db = new DatabaseSync(path, { readOnly: true })
    const rows = db.prepare("SELECT conversation, session, thread, owner FROM journal_accounts ORDER BY conversation").all()
    db.close()
    return rows
  }
  const batched = await many("batched")
  // The same store before any pass, followed in one batch below.
  const whole = join(root, "batched-whole.sqlite")
  const copying = new DatabaseSync(batched.here.path)
  copying.prepare("VACUUM INTO ?").run(whole)
  copying.close()
  let passing = true
  let yielded = false
  setImmediate(() => { yielded = passing })
  assert.equal(await batched.here.store.followArrivedOwners(owner, { batch: 2 }), 5, "every arrival is followed, two at a time")
  passing = false
  assert.ok(yielded, "the event loop ran between batches")
  assert.equal(batched.healed(), 5, "each row names the Thread its Session was split into, and that Thread is listed")
  const single = new ThreadStore(whole, { now, realPath: (file: string) => file, oneConversation: true })
  assert.equal(await single.followArrivedOwners(owner, { batch: 1000 }), 5, "in one batch, the same rows are written")
  single.close()
  assert.deepEqual(rowsOf(batched.here.path), rowsOf(whole), "and the account's rows end the same")

  // A split is followed only from the move that laid the Session into the Thread it was split from.
  const splitElsewhere = await many("split-elsewhere")
  const renamed = new DatabaseSync(splitElsewhere.here.path)
  for (const each of splitElsewhere.made)
    renamed.prepare("UPDATE moves SET handoff = json_set(handoff, '$.thread.id', ?) WHERE phase = 'arrived' AND thread_id = ?").run(randomUUID(), each.joined.thread)
  renamed.close()
  assert.equal(await splitElsewhere.here.store.followArrivedOwners(owner), 0, "a move into another Thread than the one split isn't followed")

  // Nor from a split recorded for another Session of that Thread.
  const splitOther = await many("split-other-session")
  const respliced = new DatabaseSync(splitOther.here.path)
  for (const each of splitOther.made) {
    const split = splitOther.here.store.journalPlacement(each.away.conversation)!.thread
    respliced.prepare("UPDATE thread_splits SET session_id = ? WHERE thread_id = ?").run(each.joined.session, split)
  }
  respliced.close()
  assert.equal(await splitOther.here.store.followArrivedOwners(owner), 0, "a split made for another Session isn't followed")

  // A batch is a whole number of arrivals from 1.
  for (const batch of [0, -1, 1.5]) await assert.rejects(splitOther.here.store.followArrivedOwners(owner, { batch }), RangeError, `a batch of ${batch}`)

  // One pass at a time: the person signing in to another account part way through stops the pass at its next batch,
  // and the new account's pass then reads every arrival; a pass for the same account waits for the one under way.
  const switched = await many("switched")
  let turnsLeft = 50
  const turn = async () => {
    if (--turnsLeft < 0) throw new Error("the passes never end")
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  const earlier = switched.here.store.followArrivedOwners("earlier", { batch: 1, turn })
  const signedIn = switched.here.store.followArrivedOwners(owner, { batch: 1, turn })
  assert.equal(switched.healed(), 0, "the signed-in account's pass doesn't begin while the earlier one is under way")
  const waiting = switched.here.store.followArrivedOwners(owner, { batch: 1, turn })
  let healedWhenAnswered = -1
  void waiting.then(() => { healedWhenAnswered = switched.healed() })
  assert.deepEqual(await Promise.all([earlier, signedIn, waiting]), [0, 5, 0], "the earlier account's pass stopped, the signed-in one's followed every row, and the second call waited for it")
  assert.equal(healedWhenAnswered, 5, "the second call answered once the pass it waited for had ended")
  // One turn for the earlier pass's one batch, five for the signed-in one's: the earlier pass read no further.
  assert.equal(50 - turnsLeft, 6, "the earlier account's pass stopped at its next batch")

  // Signed in to another account and back while the first account's pass is under way: the call on coming back follows
  // what the stopped pass left, so every row is followed in this session.
  const back = await many("signed-in-again")
  const before = back.here.store.followArrivedOwners(owner, { batch: 1 })
  const between = back.here.store.followArrivedOwners("other", { batch: 1 })
  const after = back.here.store.followArrivedOwners(owner, { batch: 1 })
  assert.deepEqual(await Promise.all([before, between, after]), [1, 0, 4], "the pass on coming back follows the four rows the stopped one left")
  assert.equal(back.healed(), 5)

  // A pass stopped between batches (the host quit) goes on from its mark at the next.
  const stopped = await many("stopped")
  let turns = 0
  await assert.rejects(stopped.here.store.followArrivedOwners(owner, { batch: 2, turn: async () => { turns++; throw new Error("the host quit") } }), /quit/)
  assert.equal(stopped.healed(), 2, "the first batch stands")
  // Put back as it was, a row of that batch shows the next pass doesn't start over.
  const putBack = new DatabaseSync(stopped.here.path)
  putBack.prepare("UPDATE journal_accounts SET thread = ? WHERE conversation = ?").run(stopped.made[0]!.away.thread, stopped.made[0]!.away.conversation)
  putBack.close()
  assert.equal(await stopped.here.store.followArrivedOwners(owner, { batch: 2, turn: async () => { turns++ } }), 3, "the rest are followed")
  assert.equal(turns, 2, "in two more batches")
  assert.equal(stopped.healed(), 4, "and the batch already read isn't read again")

  // A claim between batches stands: a later batch reading an older arrival of the same journal leaves the row where the
  // claim pointed it, as rows are only ever pointed at where their journal is.
  const raced = world("raced")
  await staleInto(raced)
  const trip = raced.launch()
  rowAt(raced.path, trip, owner)
  const out = MoveIdSchema.parse(randomUUID())
  raced.store.beginMove({ move: out, thread: trip.thread, target: source.store.self, actor: raced.store.person() })
  source.store.claim({ operationId: randomUUID(), handoff: raced.store.release({ operationId: randomUUID(), move: out, actor: raced.store.person() }), actor: source.store.person() })
  const home = MoveIdSchema.parse(randomUUID())
  source.store.beginMove({ move: home, thread: trip.thread, target: raced.store.self, actor: source.store.person() })
  raced.store.claim({ operationId: randomUUID(), handoff: source.store.release({ operationId: randomUUID(), move: home, actor: source.store.person() }), actor: raced.store.person() })
  assert.equal(rowOf(raced.path, trip.conversation)?.thread, trip.thread, "back in the Thread it left, its row names it")
  let into: Placed | undefined
  const claimBetween = async () => {
    if (into) return
    // Between batches its Session leaves again and comes back inside one of the source's Threads, claimed signed in.
    const again = MoveIdSchema.parse(randomUUID())
    raced.store.beginMove({ move: again, thread: trip.thread, target: source.store.self, actor: raced.store.person() })
    const left = raced.store.release({ operationId: randomUUID(), move: again, actor: raced.store.person() }).sessions[0]!
    into = source.launch()
    rowAt(source.path, into, owner)
    const move = MoveIdSchema.parse(randomUUID())
    source.store.beginMove({ move, thread: into.thread, target: raced.store.self, actor: source.store.person() })
    const back = source.store.release({ operationId: randomUUID(), move, actor: source.store.person() })
    const handoff = { ...back, sessions: [...back.sessions, { ...left, position: back.sessions.length, generation: left.generation + 2 }] }
    raced.store.claim({ operationId: randomUUID(), handoff, actor: raced.store.person(), owner })
  }
  assert.equal(await raced.store.followArrivedOwners(owner, { batch: 1, turn: claimBetween }), 1, "only the row left stale before the pass is written")
  assert.ok(into)
  assert.deepEqual(rowOf(raced.path, trip.conversation), { session: trip.session, thread: into.thread, owner }, "the claim's row stands")
  assert.ok(raced.store.publication(owner).sessions.has(trip.session), "and the Thread it came back in is listed")

  // A journal filed here under a Session the handoff doesn't name it under stays as it was, though it's in the Thread.
  const split = world("rehomed-split", false)
  const first = split.launch()
  const second = split.register(split.facts({ session: split.store.createSession({ operationId: randomUUID(), thread: first.thread, actor: split.store.person() }).session }))
  const leaving = MoveIdSchema.parse(randomUUID())
  split.store.beginMove({ move: leaving, thread: first.thread, target: source.store.self, actor: split.store.person() })
  const left = split.store.release({ operationId: randomUUID(), move: leaving, actor: split.store.person() })
  const firstSession = left.sessions.find((each) => each.id === first.session)!
  // There, the second Session was folded into the first: the handoff names both journals under the first.
  const folded = {
    ...left, move: MoveIdSchema.parse(randomUUID()), source: source.store.self, target: split.store.self, account: owner,
    sessions: [{ ...firstSession, journals: [first.conversation, second.conversation], generation: firstSession.generation + 2 }],
  }
  split.store.claim({ operationId: randomUUID(), handoff: folded, actor: split.store.person(), owner })
  assert.equal(rowOf(split.path, first.conversation)?.owner, owner, "the journal under the Session it's named under is the account's")
  assert.equal(rowOf(split.path, second.conversation), undefined, "the one filed under a Session the handoff doesn't name stays as it was")
  for (const each of [source, unowned.here, owned.here, others.here, stale.here, corrupt.here, signedOut.here, batched.here, splitElsewhere.here, splitOther.here, switched.here, back.here, stopped.here, raced, split]) each.store.close()
})
