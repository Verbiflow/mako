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
  db.exec("CREATE TRIGGER fail_proof BEFORE INSERT ON progress WHEN NEW.id=3 BEGIN SELECT RAISE(ABORT,'fixture'); END")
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
      db.exec("UPDATE progress SET revision=revision-1 WHERE id=3")
      assert.deepEqual((await open()).requests, source.requests)
    } else assert.deepEqual(snapshot.requests, next.requests)
    previous = next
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
