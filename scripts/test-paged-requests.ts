import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { withHostClient } from "@mako/host/base/host-client"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { LiveHistoryReader } from "@mako/host/conversations/live-history-reader"
import { LiveJournal } from "@mako/host/conversations/live-journal"
import { LiveHistoryReadSchema, readHistoryParts, type LiveHistoryPage, type LiveHistoryRead } from "@mako/host/contracts/live-history"
import { compactLiveBatch, expandLiveBatch, type LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { TURN_CHANGES_VERSION, type TurnChanges } from "@mako/host/contracts/turn-changes"
import { changedTurnRows, turnChoices } from "../src/state/review-turns"
import { settledTurns } from "../src/state/thread-changes"
import { auditSnapshot } from "./performance-audit-fixtures.ts"
import { prependLiveHistory } from "../src/state/live-history"
import { applyLiveSnapshot, unloadLive } from "../src/state/live-recovery"
import { acpStore } from "../src/state/acp-state"
import { hasMessageReceipt } from "../src/state/message-outbox"

const root = mkdtempSync(join(tmpdir(), "mako-paged-requests-"))
const source = auditSnapshot(1001, "fixture", 50, 50)
const id = source.session.id
source.session.status = "ready"
source.session.connection = "disconnected"
for (const request of source.requests) request.status = "completed"
const writer = new LiveJournal(root, id)
writer.commit(source)
const db = new DatabaseSync(join(root, id + ".sqlite"))
const live = new LiveConversations({ appPath: root, root, driver: () => undefined, emit: () => {}, history: async () => null })
const reader = new LiveHistoryReader(undefined, undefined, undefined, key => live.held(key))
function read<T>(input: LiveHistoryRead): Promise<T> {
  return readHistoryParts(input, part => reader.read(id, LiveHistoryReadSchema.parse(part),
    async () => assert.fail("expected a cold read"), (passive, pageRequests) => live.coldView(id, { passive, pageRequests })))
}
const open = () => read<LiveSnapshot>({ kind: "snapshot", pageRequests: true })
try {
  const head = await open()
  assert.ok(head.history?.pagedRequests && head.history.before)
  assert.deepEqual(head.requests, source.requests.slice(-32))
  const { token, before } = head.history
  const first = source.requests[0]!
  assert.ok(hasMessageReceipt(head, first.id))
  assert.equal(hasMessageReceipt(head, "never sent"), false)
  applyLiveSnapshot(head)
  assert.ok(unloadLive(id))
  const unloaded = acpStore.get().conversations[id]
  assert.ok(unloaded?.kind === "live" && !unloaded.history && hasMessageReceipt(unloaded, first.id))
  const changed = { ...first, status: "canceled" as const }
  const patch = compactLiveBatch({ id, revision: 2, updates: [], requestChanges: [changed] }, source)
  assert.ok(expandLiveBatch(patch, head).unread)

  // The same owner must serve both generations without sharing conditional answers.
  const old = await read<LiveSnapshot>({ kind: "snapshot", epoch: head.epoch, ifCurrent: { token, revision: head.revision } })
  assert.deepEqual(old.requests, source.requests)
  assert.notEqual(old.history?.token, token)
  assert.equal((await open()).history?.token, token)
  assert.deepEqual((await withHostClient("gateway:web:share-test", open)).requests, source.requests)
  await assert.rejects(withHostClient("gateway:web:share-test", () => read({ kind: "earlier", token, before })), /view expired/)
  const agent = await live.coldView(id)
  assert.deepEqual(agent?.snapshot.requests, source.requests)
  agent?.journal.close()

  // Fail after updating rows. Both the previous requests and their proof must survive.
  db.exec("CREATE TRIGGER fail_proof BEFORE INSERT ON progress WHEN NEW.id=4 BEGIN SELECT RAISE(ABORT,'fixture'); END")
  const edited = { ...source, revision: 2, requests: [{ ...first, text: "edited" }, ...source.requests.slice(1)] }
  assert.throws(() => writer.commit(edited, source))
  db.exec("DROP TRIGGER fail_proof")
  assert.equal((await open()).history?.pagedRequests, true)
  const updated = { ...source, revision: 2, requests: [changed, ...source.requests.slice(1)] }
  writer.commit(updated, source)
  assert.deepEqual((await open()).requests, updated.requests)

  // The earlier reader still sees its pinned revision. It must never overwrite a newer local row.
  let held = head
  while (held.history?.before) {
    const page = await read<LiveHistoryPage>({ kind: "earlier", token, before: held.history.before })
    const next = prependLiveHistory(held, page)
    assert.throws(() => prependLiveHistory(next, page))
    if (!page.history.before) {
      const newer = prependLiveHistory({ ...held, requests: [changed, ...held.requests] }, page)
      assert.deepEqual(newer.requests.filter(row => row.id === first.id), [changed])
    }
    held = next
  }
  assert.deepEqual(held.requests, source.requests)
  assert.equal(held.blocks.length, source.blocks.length)
  reader.loaded(id)
  let previous = updated
  for (const variant of [
    source,
    { ...source, requests: source.requests.slice(1) },
    { ...source, requests: [{ ...first, grants: ["other"] }, ...source.requests.slice(1)] },
    { ...source, blocks: [{ type: "user" as const, text: "continued", requestId: first.id }, ...source.blocks] },
    { ...source, blocks: [{ type: "user" as const, text: "steer", requestId: first.id, steeringFor: first.id }, ...source.blocks.slice(1)] },
    { ...source, requests: [...source.requests].reverse() },
  ]) {
    const next = { ...variant, revision: previous.revision + 1 }
    writer.commit(next, previous)
    const snapshot = await open()
    if (variant === source) {
      assert.ok(snapshot.history?.pagedRequests)
      db.exec("UPDATE progress SET revision=revision-1 WHERE id=4")
      assert.ok((await open()).history?.pagedRequests, "the reader migrates a stale proof")
    } else assert.deepEqual(snapshot.requests, next.requests)
    previous = next
  }
  // A journal born empty gets both indexes without needing an intervening read.
  reader.loaded(id)
  const growing = auditSnapshot(4000, "fixture", 10, 10)
  growing.session.status = "ready"
  growing.control = { activeBindingId: id, bindings: [{ id, provider: "fixture", includesBase: false, coveredBlocks: 0 }],
    merges: [], transfers: [], session: undefined }
  const none = { files: 0, added: 0, removed: 0 }
  function changes(turn: string, file: boolean): TurnChanges {
    return { version: TURN_CHANGES_VERSION, state: "settled", thread: id, turn, own: file ? { files: 1, added: 2, removed: 0 } : none,
      maybe: none, others: none, more: 0, journal: id, through: 7, at: 100,
      files: file ? [{ path: "/work/a", relative: "a", root: "repo", kind: "create", own: { added: 2, removed: 0 },
        before: null, after: null, entries: { first: 1, last: 2 } }] : [] }
  }
  for (const [index, request] of growing.requests.entries()) {
    request.status = "completed"
    request.mode = "fixture"
    request.tuning = { model: "fixture" }
    request.changes = index === 1 ? { version: TURN_CHANGES_VERSION, state: "pending" } : changes(request.id, index === 0 || index === 500)
  }
  const folder = join(root, "growing")
  const fresh = new LiveJournal(folder, id)
  let last: LiveSnapshot = { ...growing, blocks: [], requests: [] }
  fresh.commit(last)
  const owner = new LiveConversations({ appPath: folder, root: folder, driver: () => undefined, emit: () => {}, history: async () => null })
  const window = new LiveHistoryReader()
  function page<T>(input: LiveHistoryRead): Promise<T> {
    return readHistoryParts(input, part => window.read(id, part, async () => assert.fail("cold"),
      (passive, pageRequests) => owner.coldView(id, { passive, pageRequests })))
  }
  try {
    for (let count = 1; count <= 4000; count++) {
      const next = { ...growing, revision: last.revision + 1, requests: growing.requests.slice(0, count), blocks: growing.blocks.slice(0, 3 * count) }
      fresh.commit(next, last)
      last = next
      if (![999, 1000, 1001, 4000].includes(count)) continue
      const snapshot = await page<LiveSnapshot>({ kind: "snapshot", pageRequests: true })
      assert.equal(!!snapshot.history?.pagedRequests, count >= 1000)
      const review = changedTurnRows(id, snapshot.requests, "/work")
      assert.equal(review, changedTurnRows(id, last.requests, "/work"))
      assert.equal(turnChoices(review).at(-1)?.scope.requestId, first.id)
      assert.equal(settledTurns(snapshot.requests, snapshot.history?.omittedSettled), settledTurns(last.requests))
      window.loaded(id)
    }
    const second = last.requests[1]!
    const settled = { ...last, revision: last.revision + 1, requests: last.requests.with(1, { ...second, changes: changes(second.id, true) }) }
    fresh.commit(settled, last)
    fresh.commit({ ...settled, revision: settled.revision + 1 }, settled)
    let view = await page<LiveSnapshot>({ kind: "snapshot", pageRequests: true })
    assert.ok(view.history?.pagedRequests)
    assert.equal(turnChoices(changedTurnRows(id, view.requests, "/work")).length, 3)
    while (view.history?.before) {
      view = prependLiveHistory(view, await page<LiveHistoryPage>({ kind: "earlier", token: view.history.token, before: view.history.before }))
      assert.equal(settledTurns(view.requests, view.history?.omittedSettled), settledTurns(settled.requests))
    }
    assert.deepEqual(view.requests, settled.requests)
  } finally {
    window.loaded(id)
    await owner.stop()
    fresh.close()
  }
  assert.equal(live.held(id), undefined)
  console.log("PASS: completed requests stay ordered, pinned, recoverable and scoped to the reader")
} finally {
  reader.loaded(id)
  await live.stop()
  db.close()
  writer.close()
  rmSync(root, { recursive: true, force: true })
}
