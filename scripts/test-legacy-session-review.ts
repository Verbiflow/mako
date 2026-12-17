import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test, type TestContext } from "node:test"
import type { SessionId } from "@mako/host/contracts/thread-identity"
import { LiveJournal, reviewLaunch } from "@mako/host/conversations/live-journal"
import { ThreadStore } from "@mako/host/threads/store"
import { auditSnapshot } from "./performance-audit-fixtures.js"

const owner = "fixture"
const now = 1000

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "review-launch-"))
  const path = join(root, "threads.sqlite")
  const open = (oneConversation: boolean) => new ThreadStore(path, { oneConversation, now: () => now })
  let store = open(false)
  const index = new DatabaseSync(path)
  t.after(() => {
    index.close()
    store.close()
    rmSync(root, { recursive: true, force: true })
  })
  const actor = store.person()
  const launch = (multiple: boolean, session?: SessionId) => {
    const binding = (provider: string) => ({
      provider, id: randomUUID(), path: join(root, randomUUID()), nativeId: randomUUID(), includesBase: true, coveredBlocks: 0,
    })
    const first = binding("one")
    const last = multiple ? binding("two") : first
    const bindings = multiple ? [first, last] : [first]
    const facts = { conversationId: first.id, createdAt: now, harness: last.provider, bindings, session }
    const placed = store.registerJournal(facts, actor)
    const records = bindings.map(({ provider: harness, path, nativeId }) => {
      const ref = { harness, path, nativeId }
      assert.deepEqual(store.place(ref, actor), placed)
      return ref
    })
    const snapshot = auditSnapshot(0, last.provider)
    snapshot.session = { ...snapshot.session, id: first.id, nativeId: last.nativeId, status: "ready" }
    snapshot.threadPath = last.path
    snapshot.createdAt = now
    const handoff = randomUUID()
    const manifest = { file: "fixture", digest: "fixture", fromBlock: 0, toBlock: 1, includesBase: true, losses: [], sourceRevision: 1 }
    snapshot.control = {
      session, activeBindingId: last.id, bindings,
      transfers: [first, last].map((target, i) => ({
        createdAt: now, input: { id: i ? handoff : randomUUID(), provider: target.provider, text: "", attachments: [] },
        state: { kind: "accepted", carried: "transcript", bindingId: target.id, manifest },
      })),
      merges: multiple ? [{ id: handoff, sourceId: handoff, sourceRevision: 0, manifest, status: "consumed" }] : [],
    }
    const journal = new LiveJournal(root, first.id)
    try {
      journal.commit(snapshot)
      const line = journal.summary()
      assert.ok(line)
      const check = () => reviewLaunch(root, line, placed.session, !!session, records, !!session, line.revision)
      return { ...placed, id: first.id, last, check }
    } finally { journal.close() }
  }
  const offered = (session: SessionId) => store.reviewCandidates(owner).find(row => row.session === session)
  const split = () => {
    store.close()
    store = open(true)
  }
  return { root, index, actor, launch, offered, split, get store() { return store } }
}

test("a reconnect and a transfer with a consumed carry each require their own launch and exact parent", t => {
  const { launch, store, offered, index, actor } = fixture(t)
  const parent = launch(false)
  const fin = launch(true)
  store.keepEdge({ child: fin.thread, parent: parent.thread, parentSession: parent.session, name: "child",
    origin: "started", role: "worker", asked: { brief: { objective: "Test" } }, op: "start:child", startedBy: actor, createdAt: now })
  assert.ok(parent.check())
  assert.ok(fin.check())
  assert.ok(offered(parent.session))
  assert.equal(offered(fin.session), undefined)
  assert.equal(store.confirmSessions(owner, [parent.session, fin.session], row => row.session), false)
  assert.ok(store.confirmSessions(owner, [parent.session], row => row.session))
  assert.deepEqual(store.publication(owner).sessions, new Set([parent.session]))
  assert.equal(store.reviewCandidates("other").length, 0)
  assert.equal(offered(fin.session)?.records.length, 2)
  index.prepare("UPDATE executions SET generation=3 WHERE session_id=?").run(fin.session)
  assert.equal(offered(fin.session), undefined)
  index.prepare("UPDATE executions SET generation=1 WHERE session_id=?").run(fin.session)
  index.prepare("INSERT INTO native_claims VALUES (?,?,?,?)").run(randomUUID(), fin.last.provider, fin.last.nativeId, fin.session)
  assert.equal(offered(fin.session), undefined)
  index.prepare("DELETE FROM native_claims WHERE session_id=?").run(fin.session)
  assert.ok(offered(fin.session))
  index.prepare("DELETE FROM sources WHERE key=?").run(fin.last.nativeId)
  assert.equal(offered(fin.session), undefined)
})

test("a transfer cannot explain an unrelated merge or a binding reached by an ambiguous route", t => {
  const { root, launch } = fixture(t)
  const work = launch(true)
  assert.ok(work.check())
  const db = new DatabaseSync(join(root, work.id + ".sqlite"))
  try {
    const original = String(db.prepare("SELECT value FROM metadata WHERE id=1").get()?.value)
    db.exec("UPDATE metadata SET value=json_set(value,'$.control.merges',json('[]'),'$.control.transfers[1].input.text','Next')")
    assert.ok(work.check(), "a switch can deliver its own transcript directly")
    for (const change of [
      "json_set(value,'$.control.merges[0].status','pending')",
      "json_set(value,'$.control.merges[0].sourceId','" + randomUUID() + "')",
      "json_set(value,'$.control.merges[0].sourceRevision',1)",
      "json_set(value,'$.control.merges[0].manifest.digest','other')",
      "json_insert(value,'$.control.merges[#]',json_extract(value,'$.control.merges[0]'))",
      "json_set(value,'$.control.transfers[1].state.kind','queued')",
      "json_set(value,'$.control.transfers[1].state.carried','native')",
      "json_set(value,'$.control.transfers[1].state.manifest.includesBase',json('false'),'$.control.merges[0].manifest.includesBase',json('false'))",
      "json_set(value,'$.control.transfers[1].state.kind','failed','$.control.transfers[1].state.error','Stopped')",
      "json_set(value,'$.control.transfers[1].input.id',json_extract(value,'$.control.transfers[0].input.id'))",
      "json_set(value,'$.control.transfers[1].input.provider','other')",
      "json_set(value,'$.control.transfers[1].input.bindingId',json_extract(value,'$.control.bindings[1].id'))",
      "json_set(value,'$.control.bindings[1].resumed',json('true'))",
      "json_set(value,'$.control.bindings[1].accountFrom','')",
      "json_set(value,'$.control.bindings[1].includesBase',json('false'))",
      "json_set(value,'$.control.activeBindingId',json_extract(value,'$.control.bindings[0].id'))",
      "json_set(value,'$.session.status','running')",
    ]) {
      db.prepare("UPDATE metadata SET value=? WHERE id=1").run(original)
      db.exec("UPDATE metadata SET value=" + change + " WHERE id=1")
      assert.equal(work.check(), undefined, change)
    }
  } finally { db.close() }
})

test("a tab split from a started Session needs the original receipt and cannot claim its sibling", t => {
  const world = fixture(t)
  const { launch, actor, index, offered } = world
  const source = launch(false)
  const operationId = randomUUID()
  const tab = world.store.createSession({ thread: source.thread, operationId, actor })
  const work = launch(false, tab.session)
  world.split()
  assert.ok(work.check())
  assert.equal(offered(tab.session)?.split?.sibling, source.session)
  assert.equal(offered(tab.session)?.split?.siblingJournal, source.id)
  const extra = randomUUID()
  index.prepare("INSERT INTO journals VALUES (?,?,?,?)").run(extra, source.session, now, now)
  assert.equal(offered(tab.session), undefined)
  index.prepare("DELETE FROM journals WHERE conversation_id=?").run(extra)
  index.prepare("INSERT INTO journal_accounts VALUES (?,?,?,?)").run(source.id, source.session, source.thread, "other")
  assert.equal(offered(tab.session), undefined)
  index.prepare("DELETE FROM journal_accounts WHERE session=?").run(source.session)
  assert.ok(offered(tab.session))
  index.prepare("UPDATE operations SET digest='stale' WHERE id=?").run(operationId)
  assert.equal(offered(tab.session), undefined)
  assert.equal(world.store.publication(owner).sessions.size, 0)
})

test("only a closed independent discovery stays outside its parent's review", t => {
  const { launch, store, offered, index, root } = fixture(t)
  const parent = launch(false)
  const ref = { harness: "other", nativeId: randomUUID(), path: join(root, "discovery") }
  const startedBy = { kind: "agent" as const, session: parent.session }
  const child = store.place(ref, startedBy)
  const before = offered(parent.session)
  assert.ok(before)
  store.keepEdge({ child: child.thread, parent: parent.thread, parentSession: parent.session, name: "run",
    origin: "discovered", role: "worker", asked: { brief: { objective: "Test" } }, op: "discovered:other:" + ref.nativeId,
    startedBy, createdAt: now, closedAt: now,
    run: { harness: ref.harness, nativeId: ref.nativeId, device: store.deviceId, startedAt: now, ended: { at: now, kind: "done" } } })
  const current = offered(parent.session)
  assert.ok(current)
  assert.notDeepEqual(current.relations, before.relations)
  assert.equal(offered(child.session), undefined)
  const record = String(index.prepare("SELECT record FROM thread_parents WHERE child_thread=?").get(child.thread)?.record)
  for (const change of [
    "json_remove(record,'$.closedAt')",
    "json_remove(record,'$.run.ended')",
    "json_set(record,'$.run.ended.kind','unknown')",
    "json_set(record,'$.origin','linked')",
    "json_set(record,'$.parentSession','" + randomUUID() + "')",
    "json_set(record,'$.run.device','" + randomUUID() + "')",
    "json_set(record,'$.run.nativeId','other')",
  ]) {
    index.exec("UPDATE thread_parents SET record=" + change)
    assert.equal(offered(parent.session), undefined, change)
    index.prepare("UPDATE thread_parents SET record=?").run(record)
  }
  assert.ok(offered(parent.session))
  index.prepare("INSERT INTO journal_accounts VALUES (?,?,?,?)").run(randomUUID(), child.session, child.thread, "other")
  assert.equal(offered(parent.session), undefined)
  index.prepare("DELETE FROM journal_accounts WHERE session=?").run(child.session)
  assert.ok(offered(parent.session))
  index.prepare("INSERT INTO journals VALUES (?,?,?,?)").run(randomUUID(), child.session, now, now)
  assert.equal(offered(parent.session), undefined)
})
