import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { randomBytes, randomUUID } from "node:crypto"
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises"
import fs from "node:fs/promises"
import { syncBuiltinESMExports } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { mock } from "node:test"
import { Git } from "@mako/git"
import { WorkspaceSnapshots } from "@mako/host/workspaces/snapshots"
import { LiveJournal, readSnapshotSettlement, storedSnapshotSettlement } from "@mako/host/conversations/live-journal"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import type { WorkspaceSnapshot } from "@mako/host/contracts/workspace-snapshots"
import { ConversationControlSchema } from "@mako/host/contracts/conversation-control"
import { auditSnapshot } from "./performance-audit-fixtures"
import { settledEvidence } from "./lib/rewind-world"

const root = await realpath(await mkdtemp(join(tmpdir(), "mako-global-rewind-")))
const storage = join(root, "workspace-snapshots"), journals = join(root, "conversations")
const git = new Git(), policy = { maxStorageBytes: 8 * 1024 ** 2 }
let store = new WorkspaceSnapshots(git, storage, policy)
const db = new DatabaseSync(join(storage, "snapshots.sqlite"))
const rows = () => db.prepare("SELECT id, value FROM snapshots").all()
const residents: { journal: LiveJournal; snapshot: LiveSnapshot; before: WorkspaceSnapshot; after: WorkspaceSnapshot; cwd: string }[] = []
const proof = () => storedSnapshotSettlement(journals)
store.followSettlement(() => readSnapshotSettlement(journals))
mock.timers.enable({ apis: ["Date"], now: Date.now() })
try {
  for (let index = 0; index < 3; index++) {
    const cwd = join(root, `repo-${index}`); await mkdir(cwd)
    await git.output(cwd, ["init", "-q", "-b", "main"])
    await writeFile(join(cwd, "source"), "committed fixture source")
    await git.output(cwd, ["add", "."])
    await git.output(cwd, ["-c", "user.name=Snapshot fixture", "-c", "user.email=snapshot@example.test", "-c", "commit.gpgSign=false", "commit", "-qm", "fixture"])
    await writeFile(join(cwd, "payload"), randomBytes(384 * 1024))
    const request = randomUUID(); mock.timers.tick(10)
    const before = await store.beginRun(request, cwd)
    await writeFile(join(cwd, "payload"), randomBytes(384 * 1024)); mock.timers.tick(10)
    const after = await store.endRun(request)
    const id = randomUUID(), base = auditSnapshot(0, "fixture", 0, 0)
    const snapshot: LiveSnapshot = { ...base,
      session: { ...base.session, id, cwd, status: "closed", connection: "disconnected" },
      requests: [{ id: request, createdAt: Date.now(), status: "completed", text: "synthetic turn", attachments: [], snapshots: { before: { kind: "ready", snapshot: before }, after: { kind: "ready", snapshot: after } } }],
    }
    const journal = new LiveJournal(journals, id); journal.commit(snapshot)
    residents.push({ journal, snapshot, before, after, cwd })
  }
  assert.equal(proof().valid, true)
  assert.equal(proof().named.size, 6)
  assert.equal((await store.budget.settings()).mode, "evict", "the newest 8 GiB are kept, older settled checkpoints go, by default")
  await store.budget.configure({ mode: "preview", maxBytes: 1024 ** 2 })
  const plan = await store.budget.preview()
  assert.ok(plan.payloadBytes > plan.settings.maxBytes)
  assert.ok(plan.entries.every(row => row.eligible), "actual closed journal turns prove all six checkpoints settled")
  assert.deepEqual(plan.entries.map(row => row.id), residents.flatMap(row => [row.before.id, row.after.id]), "global age order crosses repository boundaries")
  const count = rows().length; await store.budget.run()
  assert.equal(rows().length, count, "preview does not evict")

  const quiet = residents[1]!, bindingId = randomUUID()
  const waiting = [
    ConversationControlSchema.parse({ activeBindingId: bindingId, bindings: [], transfers: [], questions: [{
      id: randomUUID(), bindingId, native: { sessionId: "fixture", turnId: "fixture", itemId: "fixture", questions: [{
        id: "choice", header: "Fixture", question: "Continue?", isSecret: false, allowOther: false, options: [],
      }] },
    }] }),
    ConversationControlSchema.parse({ activeBindingId: bindingId, bindings: [], transfers: [{
      input: { id: randomUUID(), provider: "fixture", text: "", attachments: [] }, createdAt: Date.now(), state: { kind: "queued" },
      retry: { at: Date.now() + 60_000, since: Date.now(), attempt: 1, cause: "network", reason: "fixture" },
    }] }),
    ConversationControlSchema.parse({ activeBindingId: bindingId, bindings: [], transfers: [], compactionRecovery: {
      id: randomUUID(), bindingId, target: { provider: "fixture" }, createdAt: Date.now(), epoch: "fixture", origin: "native", requestId: randomUUID(),
      state: { kind: "completed", bindingId, waiting: [randomUUID()] },
    } }),
  ]
  // Each reason a journal's own work is unfinished, as settlement reads it from the metadata's few fields.
  for (const pending of [...waiting.map((control) => ({ ...quiet.snapshot, revision: quiet.snapshot.revision + 1, control })),
    { ...quiet.snapshot, revision: quiet.snapshot.revision + 1, session: { ...quiet.snapshot.session, status: "running" as const } }]) {
    quiet.journal.commit(pending, quiet.snapshot)
    assert.ok((await store.budget.preview()).entries.filter(row => row.scope === quiet.cwd).every(row => !row.eligible), "a persisted question, scheduled reconnect, waiting recovery or running session keeps its last turn despite completed request rows")
    const settled = { ...quiet.snapshot, revision: pending.revision + 1 }
    quiet.journal.commit(settled, pending)
    quiet.snapshot = settled
    assert.ok((await store.budget.preview()).entries.filter(row => row.scope === quiet.cwd).every(row => row.eligible), "only the current persisted hold protects that turn")
  }

  const first = residents[0]!
  const running = randomUUID(), started = await store.beginRun(running, first.cwd)
  const beside = (await store.budget.preview()).entries.filter(row => row.scope === first.cwd)
  assert.equal(beside.find(row => row.id === started.id)?.eligible, false, "a running turn holds its own checkpoint before its journal names it")
  assert.ok(beside.filter(row => row.id !== started.id).every(row => row.eligible), "and none of the settled turns before it")
  store.abandonRun(running)
  store.trees(first.before.id, first.before.id)
  assert.equal((await store.budget.preview()).entries.find(row => row.id === first.before.id)?.eligible, false, "an actual comparison lease wins over age and budget")
  const previous = first.snapshot
  first.snapshot = { ...first.snapshot, revision: first.snapshot.revision + 1,
    requests: [...first.snapshot.requests, { id: randomUUID(), createdAt: Date.now(), status: "queued", text: "synthetic pending turn", attachments: [] }],
  }
  first.journal.commit(first.snapshot, previous)
  assert.equal((await store.budget.preview()).entries.find(row => row.id === first.after.id)?.eligible, true, "a message waiting its turn needs none of the settled turns before it")
  const uncertain = first.snapshot
  first.snapshot = { ...uncertain, revision: uncertain.revision + 1, requests: uncertain.requests.map((row, index) => index ? row : { ...row, status: "uncertain" }) }
  first.journal.commit(first.snapshot, uncertain)
  assert.equal((await store.budget.preview()).entries.find(row => row.id === first.after.id)?.eligible, false, "a request nobody can say arrived keeps its own checkpoints")
  const certain = first.snapshot
  first.snapshot = { ...uncertain, revision: certain.revision + 1 }
  first.journal.commit(first.snapshot, certain)
  const elsewhere = storedSnapshotSettlement(journals, id => id === residents[1]!.snapshot.session.id)
  assert.deepEqual([...elsewhere.held].sort(), [residents[1]!.before.id, residents[1]!.after.id].sort(), "a conversation that goes on elsewhere keeps its last turn here")
  const missingCwd = join(root, "deleted-busy-workspace"), missingId = randomUUID()
  await mkdir(missingCwd)
  const missingJournal = new LiveJournal(journals, missingId)
  missingJournal.commit({ ...first.snapshot, session: { ...first.snapshot.session, id: missingId, cwd: missingCwd, status: "running" }, requests: [] })
  missingJournal.close(); await rm(missingCwd, { recursive: true })
  assert.equal(proof().valid, true, "a busy conversation's deleted cwd must not invalidate unrelated scopes")
  assert.deepEqual([...proof().held], [], "a running conversation with no checkpoint yet holds none")
  assert.ok((await store.budget.preview()).entries.filter(row => row.scope === residents[1]!.cwd).every(row => row.eligible))
  assert.equal(proof().complete, true)
  const badId = randomUUID(), bad = new DatabaseSync(join(journals, `${badId}.sqlite`)); bad.close()
  assert.equal(proof().valid, true)
  assert.equal(proof().complete, false, "an unreadable journal: what no other names may be its own")
  assert.ok((await store.budget.preview()).entries.filter(row => row.scope === residents[1]!.cwd).every(row => row.eligible), "a journal with no owning evidence cannot freeze proven turns in other workspaces")
  const damagedId = randomUUID(), damagedPath = join(journals, `${damagedId}.sqlite`)
  const damaged = new LiveJournal(journals, damagedId)
  damaged.commit({ ...residents[1]!.snapshot, session: { ...residents[1]!.snapshot.session, id: damagedId } })
  damaged.close()
  const damagedDb = new DatabaseSync(damagedPath)
  damagedDb.prepare("UPDATE requests SET value=json_set(value, '$.snapshots', 'invalid')").run()
  damagedDb.close()
  const scoped = await store.budget.preview()
  assert.ok(scoped.entries.filter(row => row.scope === residents[1]!.cwd).every(row => !row.eligible), "failed request evidence holds every checkpoint in its known cwd")
  assert.ok(scoped.entries.filter(row => row.scope === residents[2]!.cwd).every(row => row.eligible), "another cwd can still evict after that journal fails")
  const names = await fs.readdir(journals)
  for (const name of names) if (name.endsWith(".sqlite") && ![missingId, badId, ...residents.map(row => row.snapshot.session.id)].some(id => `${id}.sqlite` === name)) await rm(join(journals, name))
  assert.equal(proof().valid, true)

  store.close(); store = new WorkspaceSnapshots(git, storage, policy); store.followSettlement(() => readSnapshotSettlement(journals))
  assert.equal((await store.budget.settings()).maxBytes, 1024 ** 2, "the global setting survives reconstruction")
  const selected = (await store.budget.preview()).entries.filter(row => row.selected)
  assert.ok(selected.length >= 2)
  await store.budget.configure({ mode: "evict", maxBytes: 1024 ** 2 })
  let reads = 0, settingsWrite: Promise<void> | undefined
  store.followSettlement(async () => {
    if (++reads === 1) settingsWrite = store.budget.configure({ mode: "preview", maxBytes: 1024 ** 2 })
    return readSnapshotSettlement(journals)
  })
  const beforeToggle = rows().length
  const stopped = await store.budget.run()
  await settingsWrite
  assert.equal(rows().length, beforeToggle, "a Settings change admitted during awaited evidence prevents all new retirements")
  assert.ok(stopped.entries.every(row => !row.removed))
  assert.equal((await store.budget.settings()).mode, "preview")
  store.followSettlement(() => readSnapshotSettlement(journals))
  await store.budget.configure({ mode: "evict", maxBytes: 1024 ** 2 })
  const rename = fs.rename
  let injected = false
  mock.method(fs, "rename", async (from: Parameters<typeof fs.rename>[0], to: Parameters<typeof fs.rename>[1]) => {
    if (!injected && String(to).includes(".budget-retiring-")) { injected = true; throw undefined }
    return rename(from, to)
  }); syncBuiltinESMExports()
  const applied = await store.budget.run()
  mock.restoreAll(); syncBuiltinESMExports()
  assert.equal(injected, true)
  const failed = selected[0]!
  const retained = rows().find(row => row.id === failed.id)
  assert.ok(retained)
  assert.equal(JSON.parse(String(retained.value)).retiring, true, "durable intent precedes the failed rename; no blind retry or resurrection")
  assert.equal(applied.entries.find(row => row.id === failed.id)?.eligible, false)
  assert.ok(applied.entries.some(row => row.removed), "independent scopes actually evict despite a deleted busy cwd, a bad journal, and a falsey retirement failure")
  for (const removed of applied.entries.filter(row => row.removed)) {
    assert.equal(rows().some(row => row.id === removed.id), false)
    await assert.rejects(readFile(join(storage, removed.id, "capture-owner.json")), { code: "ENOENT" })
  }
  assert.ok(rows().some(row => row.id === first.before.id), "active/preview data remains intact")
  assert.equal(store.budget.withinTarget(1024 ** 3, randomUUID()), false, "overage is advisory, never capture admission")
  store.close(); store = new WorkspaceSnapshots(git, storage, policy); store.followSettlement(() => readSnapshotSettlement(journals))
  assert.equal((await store.budget.preview()).entries.find(row => row.id === failed.id)?.eligible, false)
  assert.throws(() => store.trees(failed.id, failed.id), /retirement is unconfirmed/)
  const otherStorage = join(root, "concurrent-store"), concurrent = new WorkspaceSnapshots(git, otherStorage, policy)
  concurrent.followSettlement(() => settledEvidence([]))
  try {
    const orphan = join(otherStorage, "retained-unknown"); await mkdir(orphan); await writeFile(join(orphan, "payload"), randomBytes(100 * 1024))
    await writeFile(join(otherStorage, "unknown-payload"), randomBytes(100 * 1024))
    await concurrent.budget.configure({ mode: "evict", maxBytes: 1024 ** 2 })
    assert.equal((await concurrent.budget.preview()).untrackedBytes, 200 * 1024, "untracked retained payload counts against the limit but is never selected")
    const attempts = await Promise.allSettled(residents.slice(1).map(async resident => {
      await writeFile(join(resident.cwd, "payload"), randomBytes(700 * 1024))
      return concurrent.capture(resident.cwd)
    }))
    assert.equal(attempts.filter(row => row.status === "fulfilled").length, 2, "both rewind points survive when protected or unproven data prevents eviction")
    assert.ok((await concurrent.budget.preview()).payloadBytes > 1024 ** 2)
    assert.equal((await readFile(join(orphan, "payload"))).length, 100 * 1024)
    const linked = join(otherStorage, "unreviewed-link")
    await symlink(orphan, linked)
    await assert.rejects(concurrent.budget.run(), /Linked checkpoint/)
    const over = await concurrent.beginRun(randomUUID(), residents[1]!.cwd)
    assert.ok(await readFile(join(otherStorage, over.id, "capture-owner.json")), "unknown inventory cannot block a new active turn's checkpoint")
    const reopened = new WorkspaceSnapshots(git, otherStorage, policy)
    try {
      const captured = await reopened.capture(residents[2]!.cwd)
      assert.ok(await readFile(join(otherStorage, captured.id, "capture-owner.json")), "loading evict settings with invalid inventory cannot poison future captures")
    } finally { reopened.close() }
    await rm(linked)
  } finally { concurrent.close() }
  const headroomStorage = join(root, "headroom-store")
  const headroom = new WorkspaceSnapshots(git, headroomStorage, { ...policy, maxSnapshotBytes: 384 * 1024 })
  headroom.followSettlement(() => readSnapshotSettlement(journals))
  try {
    await headroom.budget.configure({ mode: "evict", maxBytes: 1024 ** 2 })
    const resident = residents[1]!, captured: WorkspaceSnapshot[] = []
    for (let index = 0; index < 4; index++) {
      if (index === 3) {
        const ordinary = headroom.budget.run(), reserved = headroom.budget.run(384 * 1024)
        assert.equal(ordinary, reserved, "a capture joins the same pass while increasing its reservation")
        await reserved
      }
      await writeFile(join(resident.cwd, "payload"), randomBytes(300 * 1024)); mock.timers.tick(1)
      const snapshot = await headroom.capture(resident.cwd); captured.push(snapshot)
      const previous = resident.snapshot
      resident.snapshot = { ...previous, revision: previous.revision + 1, requests: [...previous.requests, {
        id: randomUUID(), createdAt: Date.now(), status: "completed", text: "synthetic settled headroom turn", attachments: [],
        snapshots: { before: { kind: "ready", snapshot }, after: { kind: "ready", snapshot } },
      }] }
      resident.journal.commit(resident.snapshot, previous)
    }
    await assert.rejects(readFile(join(headroomStorage, captured[0]!.id, "capture-owner.json")), { code: "ENOENT" })
    assert.equal((await headroom.budget.preview()).entries.length, 3, "preflight reserves one bounded capture rather than rescanning at the ceiling or evicting everything")
    assert.ok((await headroom.budget.preview()).payloadBytes <= 1024 ** 2)
  } finally { headroom.close() }
  console.log("Global rewind budget: real Git checkpoints + per-cwd settlement/holds, oldest-first preview/eviction, locked retirement, falsey failure/reconstruction, and over-budget/unknown-inventory captures passed")
} finally {
  mock.restoreAll(); syncBuiltinESMExports(); mock.timers.reset()
  for (const row of residents) row.journal.close()
  db.close(); store.close(); git.close()
  await rm(root, { recursive: true, force: true })
}
