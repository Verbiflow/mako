import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { finsAsChildren } from "@mako/host/contracts/children"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { readHistoryParts, type LiveHistoryRead, type LiveHistorySnapshot, type LiveHistoryPage } from "@mako/host/contracts/live-history"
import { LiveHistoryReader } from "@mako/host/conversations/live-history-reader"
import { ColdJournal, LiveJournal } from "@mako/host/conversations/live-journal"

for (const cold of [false, true]) test(`two readers follow roster changes without moving a ${cold ? "cold" : "warm"} journal cursor`, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "fin-history-"))
  const id = randomUUID()
  const reader = new LiveHistoryReader()
  const epoch = randomUUID()
  const revision = 1
  const agent = finsAsChildren([{ thread: randomUUID(), name: "Review", harness: "claude",
    startedAt: new Date().toISOString(), state: { kind: "idle" } }])[0]!
  const snapshot: LiveSnapshot = {
    session: { id, harness: "codex", cwd: root, title: "Thread", status: "ready", connection: "disconnected", modes: [], currentMode: null, configOptions: [] },
    epoch, revision, createdAt: 1, permissions: [], requests: [], base: null,
    blocks: Array.from({ length: 600 }, (_, index) => ({ type: "text", id: String(index), text: "Line" })),
  }
  if (cold) {
    const journal = new LiveJournal(root, id)
    journal.commit(snapshot)
    journal.close()
  }
  t.after(async () => {
    reader.released(id)
    await rm(root, { recursive: true, force: true })
  })
  let nativeAgents: LiveSnapshot["nativeAgents"] = { agents: [agent], limited: false }
  const read = <T>(input: LiveHistoryRead) => readHistoryParts<T>(input, (part) => reader.read(id, part, async () => {
    assert.ok(!cold)
    return { ...snapshot, nativeAgents }
  }, cold ? async () => {
    const journal = ColdJournal.open(root, id)!
    assert.ok(journal)
    return { journal, snapshot: { ...journal.snapshot, epoch, nativeAgents }, still: () => true }
  } : undefined))
  const newest = (token?: string) => read<LiveHistorySnapshot>({ kind: "snapshot", epoch, ifCurrent: token ? { token, revision } : undefined })
  const one = await newest()
  const two = await newest()
  assert.ok(one && !("kind" in one) && one.history?.before)
  assert.ok(two && !("kind" in two) && two.history?.before)
  const token = one.history.token
  assert.equal(two.history.token, token)
  const pinned = reader.viewsOf(id)[0]!
  const before = one.history.before
  const earlier = () => read<LiveHistoryPage>({ kind: "earlier", token, before })
  const prefix = await earlier()
  nativeAgents = structuredClone(nativeAgents)
  assert.deepEqual(await newest(token), { kind: "unchanged", token, revision, epoch })
  nativeAgents = { agents: [{ ...agent, title: "Review complete" }], limited: false }
  const first = await newest(token)
  assert.ok(first && !("kind" in first) && first.history)
  assert.equal(first.nativeAgents?.agents[0]?.title, "Review complete")
  assert.notEqual(first.history.token, token)
  const second = await newest(two.history.token)
  assert.ok(second && !("kind" in second))
  assert.deepEqual(second, first)
  assert.deepEqual(await earlier(), prefix)
  assert.deepEqual(await newest(first.history.token), { kind: "unchanged", token: first.history.token, revision, epoch })
  nativeAgents = { agents: [], limited: false }
  const empty = await newest()
  assert.ok(empty && !("kind" in empty) && empty.history)
  assert.deepEqual(empty.nativeAgents, nativeAgents)
  assert.deepEqual(await newest(first.history.token), empty)
  assert.deepEqual(await earlier(), prefix)
  nativeAgents = undefined
  const absent = await newest(empty.history.token)
  assert.ok(absent && !("kind" in absent))
  assert.equal(absent.nativeAgents, undefined)
  assert.equal(reader.viewsOf(id)[0]?.blocks, pinned.blocks)
  assert.equal(reader.viewsOf(id)[0]?.base, pinned.base)
  assert.equal(reader.viewsOf(id).length, 1)
  assert.equal(reader.holds(join(root, id + ".sqlite")), cold)
})
