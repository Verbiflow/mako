import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { MoveIdSchema, RuntimeIdSchema } from "@mako/host/contracts/thread-execution"
import type { Actor } from "@mako/host/contracts/thread-identity"
import { ThreadMarkChangeSchema, marksNothing } from "@mako/host/contracts/thread-marks"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import { HostMethods } from "@mako/host/transport/methods"
import { unwatchedWork } from "@mako/host/base/event-loop"
import { declareThreadMarkMethods, doneEndsAtWork, turnCarrier } from "@mako/host/threads/mark-methods"
import { ThreadOperationConflictError, ThreadStore, type JournalFacts } from "@mako/host/threads/store"
import { HELD_BY_TABLE } from "@mako/host/threads/store-tables"

/**
 * What the person marks a Thread with (`contracts/thread-marks.ts`), in the Thread store: a status and Mark as unread
 * set and cleared, a repeat of one operation changing nothing again, a merged pull request marking Done once per pull
 * request so a person moving it back keeps their status, work starting in a Done Thread ending its Done (the person's,
 * an agent's or the harness's own turn; not Mako's note of the merge that marked it), the marks read whole and for a
 * report's Threads, and a store reopened keeping them.
 */
const root = mkdtempSync(join(tmpdir(), "mako-thread-marks-"))
const migration: Actor = { kind: "service", name: "migration" }
let clock = 1_000
const now = () => clock++

function journal(harness: string): JournalFacts {
  return { conversationId: randomUUID(), createdAt: clock++, harness, bindings: [{ provider: harness, nativeId: randomUUID(), path: `/${harness}/${randomUUID()}` }] }
}

try {
  const path = join(root, "threads.sqlite")
  const threads = new ThreadStore(path, { now })
  const person = threads.person()
  const first = threads.registerJournal(journal("codex"), migration)
  const second = threads.registerJournal(journal("claude"), migration)

  assert.equal(HELD_BY_TABLE.get("thread_marks"), "neither", "the marks table says what its writes change")
  assert.deepEqual(threads.marks(), [], "no Thread is marked at first")
  assert.deepEqual(threads.markEntry(first.thread), { thread: first.thread, status: null, statusAt: null, by: null, unreadAt: null })

  const operation = randomUUID()
  const reviewed = threads.markThread({ operationId: operation, thread: first.thread, change: { status: "in-review" }, actor: person })
  assert.equal(reviewed.status, "in-review")
  assert.equal(reviewed.by, "person")
  assert.ok(reviewed.statusAt !== null)
  assert.equal(reviewed.unreadAt, null, "a status leaves the unread mark as it was")
  const again = threads.markThread({ operationId: operation, thread: first.thread, change: { status: "in-review" }, actor: person })
  assert.deepEqual(again, reviewed, "a repeated operation changes nothing again")
  assert.throws(() => threads.markThread({ operationId: operation, thread: first.thread, change: { status: "done" }, actor: person }), ThreadOperationConflictError, "a reused operation with other content is refused")

  const unread = threads.markThread({ operationId: randomUUID(), thread: second.thread, change: { unread: true }, actor: person })
  assert.ok(unread.unreadAt !== null)
  assert.equal(unread.status, null)
  assert.deepEqual(threads.marks().map((entry) => entry.thread).sort(), [first.thread, second.thread].sort())
  const read = threads.markThread({ operationId: randomUUID(), thread: second.thread, change: { unread: false }, actor: person })
  assert.equal(read.unreadAt, null)
  assert.ok(marksNothing(read), "a Thread read again with no status marks nothing")
  assert.deepEqual(threads.marks().map((entry) => entry.thread), [first.thread], "a Thread that marks nothing isn't listed")

  // A merged pull request marks Done once; moved back, the same merge read again leaves the person's status.
  const pull = "https://github.com/acme/api/pull/7"
  const merged = threads.markPullMerged(first.thread, pull)
  assert.equal(merged?.status, "done")
  assert.equal(merged?.by, "pull")
  assert.equal(threads.markPullMerged(first.thread, pull), undefined, "the same merge read again changes nothing")
  threads.markThread({ operationId: randomUUID(), thread: first.thread, change: { status: "in-progress" }, actor: person })
  assert.equal(threads.markPullMerged(first.thread, pull), undefined, "a Thread moved back after its merge stays where it was put")
  assert.equal(threads.markEntry(first.thread)?.status, "in-progress")
  assert.equal(threads.markPullMerged(first.thread, "https://github.com/acme/api/pull/9")?.status, "done", "another pull request's merge marks it Done again")
  threads.markThread({ operationId: randomUUID(), thread: second.thread, change: { status: "done" }, actor: person })
  assert.equal(threads.markPullMerged(second.thread, pull), undefined, "a Thread already Done isn't marked again")
  assert.equal(threads.markEntry(second.thread)?.by, "person", "and keeps who marked it")

  assert.equal(threads.markEntry(second.thread)?.doneRequest, undefined)
  assert.equal(merged?.doneRequest, undefined)
  const request = { operationId: randomUUID(), thread: second.thread, change: { status: "done" }, actor: person, humanDone: true } as const
  const explicit = threads.markThread(request)
  assert.ok(explicit.doneRequest)
  assert.equal(threads.markThread(request).doneRequest, explicit.doneRequest)
  assert.equal(threads.markThread({ ...request, operationId: randomUUID(), change: { unread: true }, humanDone: false }).doneRequest, explicit.doneRequest)
  threads.workStarted(second.thread)
  assert.equal(threads.markThread(request).doneRequest, undefined, "replay never resurrects a cancelled request")
  threads.markThread({ ...request, operationId: randomUUID(), humanDone: false, change: { status: "done", unread: false } })

  // Work that starts in a Done Thread ends its Done (the person's report, 2026-12-08: a merged Thread resumed with a
  // message stayed under "1 done" with its spinner going).
  const told: HostEvent[] = []
  const marks = { store: threads, emit: (event: HostEvent) => void told.push(event) }
  const third = threads.registerJournal(journal("claude"), migration)
  const merge = "https://github.com/acme/web/pull/12"
  const fromPerson = { actor: person }
  const pullNote = { actor: { kind: "service", name: "pull-watch" } } as const
  assert.equal(threads.markPullMerged(third.thread, merge)?.status, "done")
  doneEndsAtWork(marks, third.thread, pullNote)
  assert.equal(threads.markEntry(third.thread)?.status, "done", "Mako's note of the merge that marked it is news, not new work")
  doneEndsAtWork(marks, third.thread, turnCarrier([{ status: "completed", actor: person }, { status: "dispatching", actor: { kind: "service", name: "turn-wait" } }]))
  assert.equal(threads.markEntry(third.thread)?.status, "done", "nor is a wait that fired")
  assert.equal(told.length, 0)
  doneEndsAtWork(marks, third.thread, fromPerson)
  assert.deepEqual(threads.markEntry(third.thread), { thread: third.thread, status: null, statusAt: null, by: null, unreadAt: null }, "the person's message ends a merge's Done: no status, not the one before")
  assert.deepEqual(told, [{ type: "thread-marks", marks: [threads.markEntry(third.thread)] }], "and every window hears it")
  assert.equal(threads.markPullMerged(third.thread, merge), undefined, "the same merge read again doesn't mark it Done again")
  assert.equal(threads.markEntry(third.thread)?.status, null)
  doneEndsAtWork(marks, third.thread, fromPerson)
  assert.equal(told.length, 1, "a Thread that isn't Done changes nothing")
  assert.equal(threads.markPullMerged(third.thread, "https://github.com/acme/web/pull/13")?.status, "done", "a new pull request merging marks it Done again")
  doneEndsAtWork(marks, third.thread, turnCarrier([{ status: "completed", actor: person }]))
  assert.equal(threads.markEntry(third.thread)?.status, null, "a turn its harness started by itself is work too")
  threads.markPullMerged(third.thread, "https://github.com/acme/web/pull/14")
  doneEndsAtWork(marks, third.thread, { actor: { kind: "agent", session: second.session } })
  assert.equal(threads.markEntry(third.thread)?.status, null, "so is an agent's message")
  threads.markThread({ operationId: randomUUID(), thread: third.thread, change: { status: "done" }, actor: person })
  doneEndsAtWork(marks, third.thread, fromPerson)
  assert.equal(threads.markEntry(third.thread)?.status, null, "a Done the person set ends at their message: they resumed it")
  threads.markThread({ operationId: randomUUID(), thread: third.thread, change: { status: "done" }, actor: person })
  doneEndsAtWork(marks, third.thread, pullNote)
  assert.equal(threads.markEntry(third.thread)?.status, null, "and at any turn, Mako's notes included: no merge said it was Done")
  threads.markThread({ operationId: randomUUID(), thread: third.thread, change: { status: "in-review" }, actor: person })
  doneEndsAtWork(marks, third.thread, fromPerson)
  assert.equal(threads.markEntry(third.thread)?.status, "in-review", "a status other than Done stays")
  threads.markThread({ operationId: randomUUID(), thread: third.thread, change: { status: null }, actor: person })

  const cleared = threads.markThread({ operationId: randomUUID(), thread: first.thread, change: { status: null }, actor: person })
  assert.deepEqual([cleared.status, cleared.statusAt, cleared.by], [null, null, null], "No status clears it")

  const methods = new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: value => value,
    breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork })
  declareThreadMarkMethods(methods, { ...marks, review: () => assert.fail("unexpected review") })
  const direct = async (client: string, socket?: { sessionProof: string }) => {
    await methods.invoke("mako:thread-mark", [randomUUID(), second.thread, { status: "done", humanDone: true }], client, false, undefined, socket)
    return threads.markEntry(second.thread)?.doneRequest
  }
  assert.equal(await direct("app", { sessionProof: "fixture" }), undefined, "agent channels cannot authorize retirement")
  assert.equal(await direct("gateway:web:share-reader"), undefined, "shared links cannot mark for retirement")
  assert.ok(await direct("gateway:web:fixture"))
  const restart = await direct("app")
  assert.ok(restart)
  const report = threads.marksOf([first.thread, second.thread])
  assert.equal(report.has(first.thread), false, "a report's Threads that mark nothing say nothing")
  assert.equal(report.get(second.thread)?.status, "done")
  assert.equal(threads.marksOf([]).size, 0)
  threads.close()

  const reopened = new ThreadStore(path, { now })
  assert.equal(reopened.markEntry(second.thread)?.status, "done", "the marks outlive the store's closing")
  assert.deepEqual(reopened.doneRequests().map(mark => mark.doneRequest), [restart])
  const move = MoveIdSchema.parse(randomUUID())
  reopened.beginMove({ move, thread: second.thread, target: { kind: "cloud", runtime: RuntimeIdSchema.parse(randomUUID()) }, actor: reopened.person() })
  const markHere = () => reopened.markThread({ operationId: randomUUID(), thread: second.thread, change: { status: "done" }, actor: reopened.person() })
  assert.throws(markHere, /moved/)
  assert.ok(!reopened.marks().some(entry => entry.thread === second.thread), "a stale local Done cannot begin cleanup")
  const outward = reopened.release({ operationId: randomUUID(), move, actor: reopened.person() })
  assert.throws(markHere, /moved/, "even without a listing the retained journal is not the owner")
  assert.equal(reopened.markEntry(second.thread), undefined, "the last cleanup check rejects a transferred Thread")
  const away = new ThreadStore(join(root, "away.sqlite"), { now, self: outward.target })
  const receipt = away.claim({ operationId: randomUUID(), handoff: outward, actor: away.person() })
  reopened.confirm({ operationId: randomUUID(), receipt, actor: reopened.person() })
  away.markThread({ operationId: randomUUID(), thread: second.thread, change: { status: null }, actor: away.person() })
  const back = MoveIdSchema.parse(randomUUID())
  away.beginMove({ move: back, thread: second.thread, target: reopened.self, actor: away.person() })
  const handoff = away.release({ operationId: randomUUID(), move: back, actor: away.person() })
  const claim = () => reopened.claim({ operationId: randomUUID(), handoff, actor: reopened.person() })
  claim()
  assert.equal(reopened.markEntry(second.thread)?.status, null, "returning idle never revives a previous owner's Done")
  assert.ok(!reopened.marks().some(entry => entry.thread === second.thread), "a returned Thread cannot start stale cleanup")
  markHere()
  claim()
  assert.equal(reopened.markEntry(second.thread)?.status, "done", "repeating a claim preserves a new mark")
  away.close()
  reopened.close()

  // The wire's change.
  assert.equal(ThreadMarkChangeSchema.safeParse({}).success, false, "a change changes something")
  assert.equal(ThreadMarkChangeSchema.safeParse({ status: "blocked" }).success, false)
  assert.equal(ThreadMarkChangeSchema.safeParse({ status: null, unread: true }).success, true)
  assert.equal(ThreadMarkChangeSchema.safeParse({ status: "done", extra: 1 }).success, false)
  console.log("Thread marks checks clean: statuses, unread, repeats, merges marking Done once, work ending Done, reports, reopening")
} finally {
  rmSync(root, { recursive: true, force: true })
}
