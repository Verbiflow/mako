import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { DoneRetirement } from "@mako/host/workspaces/done-retirement"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { unwatchedWork } from "@mako/host/base/event-loop"
import { HostMethods } from "@mako/host/transport/methods"
import { declareThreadMarkMethods } from "@mako/host/threads/mark-methods"
import { ThreadStore } from "@mako/host/threads/store"
import { tidyDecisions } from "@mako/host/threads/tidy"
import { ThreadMarkChangeSchema } from "@mako/host/contracts/thread-marks"
import { TIDY_REASONS, type TidyReview } from "@mako/host/contracts/tidy"
import type { LiveSummary } from "@mako/host/contracts/live-conversations"

const root = mkdtempSync(join(tmpdir(), "tidy-"))
const path = join(root, "threads.sqlite")
let at = 10000
const now = () => at
let store = new ThreadStore(path, { now })
try {
  const id = randomUUID()
  const { thread, session } = store.registerJournal({ conversationId: id, harness: "codex", createdAt: 1, bindings: [] }, { kind: "service", name: "migration" })
  const summary: LiveSummary = {
    session: { id, harness: "codex", status: "ready", connection: "connected", cwd: "/project", modes: [], configOptions: [], currentMode: null },
    threadId: thread, sessionId: session, createdAt: 1, revision: 1,
  }
  let activity = 100
  let external: "open" | "active" | "needs-input" | undefined
  let busy = false
  let automation = false
  let held = false
  const decisions = tidyDecisions({
    threads: { get store() { return store }, archives: { hidden: () => new Set() }, catalog: {
      activityFor: path => path === "/fixture/session" && external ? { provider: "codex", status: external, since: 1 } : undefined,
    } },
    automationStore: { runByConversation: () => automation ? { occurrence: "fixture" } : undefined },
    live: { coldSettled: () => false, requests: () => held ? [{ status: "held" }] : [], summaries: () => [summary], lastMoved: () => activity, blocksArchive: () => busy },
    native: { list: () => [] },
    emit: () => {},
  })
  function suggest() {
    const [candidate] = decisions.candidates()
    assert.ok(candidate)
    assert.equal(decisions.suggest(candidate, "/private/path"), undefined)
    const proposal = decisions.suggest(candidate, TIDY_REASONS[0])
    assert.ok(proposal)
    assert.equal(decisions.suggest(candidate, TIDY_REASONS[1]), undefined)
    return proposal
  }
  function decide(id: string, action: TidyReview["action"], op = randomUUID()) {
    return decisions.review(thread, { id, action }, op)
  }
  summary.threadPath = "/fixture/session"
  for (external of ["open", "active", "needs-input"] as const) {
    assert.deepEqual(decisions.candidates(), [], external)
  }
  external = undefined
  const [heldCandidate] = decisions.candidates()
  assert.ok(heldCandidate)
  store.close()
  store = new ThreadStore(path, { readOnly: true, now })
  assert.deepEqual(decisions.candidates(), [])
  assert.equal(decisions.suggest(heldCandidate, TIDY_REASONS[0]), undefined)
  assert.throws(() => decide(randomUUID(), "approve"))
  store.close()
  store = new ThreadStore(path, { now })
  automation = true
  assert.deepEqual(decisions.candidates(), [])
  automation = false
  held = true
  assert.deepEqual(decisions.candidates(), [])
  held = false
  const wait = randomUUID()
  store.armTurnWait({ id: wait, thread, conversation: id, description: "Pending", items: [], returnWhen: "any", createdAt: 1, endsBy: 2, met: {}, state: "armed" })
  assert.deepEqual(decisions.candidates(), [])
  store.claimTurnWait(wait, { at: 3, why: "time", request: randomUUID(), text: "resuming" })
  assert.deepEqual(decisions.candidates(), [])
  store.markTurnWaitDelivered(wait, 4)
  const withdrawn = suggest()
  const another = randomUUID()
  store.armTurnWait({ id: another, thread, conversation: id, description: "Pending", items: [], returnWhen: "any", createdAt: 5, endsBy: 6, met: {}, state: "armed" })
  store.claimTurnWait(another, { at: 7, why: "time", request: randomUUID(), text: "resuming" })
  assert.throws(() => decide(withdrawn.id, "approve"))
  store.markTurnWaitDelivered(another, 8)
  assert.equal(store.workStarted(thread)?.tidy, undefined)
  assert.throws(() => decide(withdrawn.id, "approve"))
  activity++
  const first = suggest()
  store.close()
  store = new ThreadStore(path, { now })
  assert.deepEqual(store.marks()[0]?.tidy, first)
  assert.deepEqual(decisions.candidates(), [])
  assert.equal(store.markEntry(thread)?.status, null)
  assert.ok(!ThreadMarkChangeSchema.safeParse({ status: "done", review: { id: first.id, action: "dismiss" } }).success)
  busy = true
  assert.throws(() => decide(first.id, "approve"))
  busy = false
  activity++
  assert.throws(() => decide(first.id, "approve"))
  const second = suggest()
  assert.throws(() => decide(first.id, "approve"))
  decide(second.id, "dismiss")
  store.close()
  store = new ThreadStore(path, { now })
  assert.deepEqual(decisions.candidates(), [])
  activity++
  const later = suggest()
  decide(later.id, "later")
  assert.deepEqual(decisions.candidates(), [])
  at += 86_400_001
  const approved = suggest()
  const op = randomUUID()
  let removals = 0
  const cleanup = new DoneRetirement({
    root: realpathSync(root), current: id => store.markEntry(id),
    inspect: async () => ({ path: root, allocatedBytes: 1, retire: async check => { check(); removals++ } }),
  })
  function ownerMethods() {
    const owner = new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: value => value, breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork })
    declareThreadMarkMethods(owner, { store, review: decisions.review, emit: event => {
      if (event.type === "thread-marks") void cleanup.heard(event.marks)
    } })
    return owner
  }
  const methods = ownerMethods()
  const click = [op, thread, { review: { id: approved.id, action: "approve" } }]
  await assert.rejects(methods.invoke("mako:thread-mark", click, "gateway:runtime:machine"))
  assert.deepEqual(store.doneRequests(), [])
  await methods.invoke("mako:thread-mark", click, "gateway:desktop:peer")
  const done = store.markEntry(thread)
  assert.ok(done)
  assert.equal(done.status, "done")
  assert.equal(done.by, "person")
  assert.ok(done.doneRequest)
  await cleanup.heard([])
  assert.equal(removals, 1, "approval triggers eligible cleanup without another action")
  store.close()
  store = new ThreadStore(path, { now })
  assert.deepEqual(store.doneRequests(), [done])
  assert.deepEqual(decide(approved.id, "approve", op), done)
  assert.throws(() => decide(approved.id, "dismiss", op))
  busy = true
  assert.throws(() => decide(approved.id, "undo"))
  busy = false
  assert.equal(decide(approved.id, "undo").status, null)
  assert.deepEqual(store.doneRequests(), [])
  assert.throws(() => decide(approved.id, "approve"))
  assert.equal(decide(approved.id, "approve", op).status, null)
  assert.deepEqual(decisions.candidates(), [])
  for (const outcome of ["keep", "reopen"] as const) {
    const next = randomUUID()
    const placed = store.registerJournal({ conversationId: next, harness: "codex", createdAt: 1, bindings: [] }, { kind: "service", name: "migration" })
    summary.session.id = next
    summary.threadId = placed.thread
    summary.sessionId = placed.session
    if (outcome === "keep") decisions.review(placed.thread, { id: suggest().id, action: "keep" }, randomUUID())
    else {
      const pending = suggest()
      const owner = ownerMethods()
      const manual = [randomUUID(), placed.thread, { status: "done", humanDone: true }]
      await owner.invoke("mako:thread-mark", manual, "gateway:desktop:peer")
      const marked = store.markEntry(placed.thread)
      assert.ok(marked?.doneRequest)
      assert.equal(marked.status, "done")
      assert.equal(marked.tidy, undefined)
      await cleanup.heard([])
      assert.equal(removals, 2, "manual Done triggers eligible cleanup too")
      store.close()
      store = new ThreadStore(path, { now })
      assert.deepEqual(store.doneRequests(), [marked])
      await cleanup.heard(store.doneRequests())
      assert.equal(removals, 2)
      assert.throws(() => decisions.review(placed.thread, { id: pending.id, action: "approve" }, randomUUID()))
      store.markThread({ thread: placed.thread, operationId: randomUUID(), actor: store.person(), change: { status: null } })
      assert.deepEqual(store.doneRequests(), [])
      assert.throws(() => decisions.review(placed.thread, { id: pending.id, action: "approve" }, randomUUID()))
    }
    activity++
    store.close()
    store = new ThreadStore(path, { now })
    assert.deepEqual(decisions.candidates(), [])
  }
  await cleanup.close()
} finally {
  store.close()
  rmSync(root, { recursive: true, force: true })
}
