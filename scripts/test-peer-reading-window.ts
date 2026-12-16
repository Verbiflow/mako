import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { CHILDREN_BINDING } from "@mako/host/contracts/native-agents"
import { LiveHistoryReader } from "@mako/host/conversations/live-history-reader"
import { peerPage, peerSnapshot, type PeerReadingRow } from "@mako/host/conversations/peer-reading-page"
import { PeerReadingStore, readingId } from "@mako/host/conversations/peer-reading-store"

function folder(t: TestContext) {
  const path = mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "peer-reading-"))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  return path
}

function listed(): PeerReadingRow {
  return {
    account: "account", device: "other", generation: 1, thread: randomUUID(), session: randomUUID(),
    conversation: randomUUID(), harness: "fixture", activity: Date.now(), revision: "one", online: true,
  }
}

function snapshot(row: PeerReadingRow, length = 1): LiveSnapshot {
  return {
    session: { id: row.conversation, harness: row.harness, cwd: "", status: "ready", connection: "hibernated", modes: [], currentMode: null, configOptions: [] },
    revision: 1, epoch: "first", threadId: row.thread, sessionId: row.session, createdAt: row.activity,
    blocks: Array.from({ length }, (_, index) => ({ type: "text", id: String(index), text: "line " + index })),
    requests: [], permissions: [], base: null,
  }
}

test("a passive reader keeps only the display page, and the disk cursor survives backfill and restart", async (t) => {
  const row = listed()
  const source = snapshot(row, 81)
  source.base = { ref: { harness: row.harness, path: "private-file", nativeId: "original" }, entries: [
    { type: "user", text: "Hello", record: { file: "raw-path" }, contextFiles: ["local-file"] },
  ], start: 0, total: 1, hasEarlier: false }
  source.blocks.push({ type: "tool", id: "tool", input: "private-input", output: "private-output" })
  source.requests.push({ id: "queued", text: "private-queue", attachments: [], status: "queued" })
  const owner = new LiveHistoryReader()
  const read = (input: Parameters<typeof owner.read>[1]) => owner.read(row.conversation, input, async () => source)
  const first = await peerPage(row, undefined, read)
  assert.ok(first?.next)
  const path = folder(t)
  const id = readingId(row)
  const store = new PeerReadingStore(path)
  const stamp = store.save(id, row, first, Date.now())
  assert.ok(stamp)
  const pinned = store.head(id)!
  const older = await peerPage(row, first.next, read)
  assert.ok(older)
  assert.equal(store.save(id, row, older, Date.now(), stamp), stamp)
  assert.equal(store.page(id, row, pinned, pinned.total, 1)?.entries[0]?.id, "tool")
  assert.equal(store.page(id, row, pinned, 1, 1)?.entries[0]?.id, "2")
  store.close()
  const bytes = readFileSync(join(path, "peer-reading.db"))
  for (const omitted of ["private-", "local-file", "raw-path", row.conversation, first.next.token]) assert.ok(!bytes.includes(omitted))
  const again = new PeerReadingStore(path)
  const head = again.head(id)!
  assert.equal(head.total, 83)
  assert.equal(again.page(id, row, head, 3, 100)?.entries[0]?.type, "user")
  assert.equal(again.head(readingId({ ...row, generation: 2 })), undefined)
  again.remove(id)
  assert.equal(again.page(id, row, head, 3, 100), null)
  again.close()
})

test("only the matching complete parent proves a roster, including an explicit empty roster", () => {
  const row = listed()
  const view = new LiveHistoryReader().capture(snapshot(row))
  const agents = Array.from({ length: 127 }, () => ({
    bindingId: CHILDREN_BINDING, title: "Fin", provider: "fixture",
    child: { thread: randomUUID(), session: randomUUID(), conversation: randomUUID() },
  }))
  const full = { ...view, nativeAgents: { limited: false, agents } }
  assert.equal(peerSnapshot(row, full)?.roster?.length, 127)
  assert.equal(peerSnapshot(row, view)?.roster, undefined)
  assert.equal(peerSnapshot(row, { ...view, nativeAgents: { limited: true, agents } })?.roster, undefined)
  assert.equal(peerSnapshot(row, { ...view, nativeAgents: { limited: false, agents: [...agents, agents[0]] } })?.roster, undefined)
  assert.deepEqual(peerSnapshot(row, { ...view, nativeAgents: { limited: false, agents: [] } })?.roster, [])
  assert.equal(peerSnapshot({ ...row, session: randomUUID() }, full), undefined)
  assert.equal(peerSnapshot({ ...row, live: { epoch: "first", revision: 2 } }, full), undefined)
  assert.equal(peerSnapshot({ ...row, live: { epoch: "other", revision: 1 } }, full), undefined)
})

test("a malformed cursor or a never-ending multipart answer cannot advance the copy", async () => {
  const row = listed()
  const view = new LiveHistoryReader().capture(snapshot(row, 100))
  assert.equal(peerSnapshot(row, view, { kind: "earlier", before: { blocks: 101, base: 0 }, token: view.history!.token }), undefined)
  let calls = 0
  const record = randomUUID()
  assert.equal(await peerPage(row, undefined, async () => ({ record, offset: calls, data: " ", next: ++calls })), undefined)
  assert.equal(calls, 8)
})
