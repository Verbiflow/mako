import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync, StatementSync } from "node:sqlite"
import { test } from "node:test"
import type { LiveSummary } from "@mako/host/contracts/live-conversations"
import type { SessionReview } from "@mako/host/contracts/sync-status"
import { hostCallSchema, type HostArguments } from "@mako/host/contracts/host-call-inputs"
import { LiveJournal } from "@mako/host/conversations/live-journal"
import { declareSessionReview } from "@mako/host/conversations/session-review"
import { ThreadStore } from "@mako/host/threads/store"
import { homePlace, type ThreadRef } from "@mako/sessions"
import { auditSnapshot } from "./performance-audit-fixtures.js"

async function measure<T>(label: string, work: () => Promise<T>) {
  let last = performance.now()
  const start = last
  let longest = 0
  const sample = () => {
    const now = performance.now()
    longest = Math.max(longest, now - last)
    last = now
  }
  const tick = () => {
    sample()
    timer = setImmediate(tick)
  }
  let timer = setImmediate(tick)
  try {
    return await work()
  } finally {
    clearImmediate(timer)
    sample()
    console.log(`${label}: ${(last - start).toFixed(1)} ms total, ${longest.toFixed(1)} ms longest turn`)
  }
}

test("local review checks a large store twice without one lookup per journal, edge or split", async t => {
  const root = mkdtempSync(join(tmpdir(), "local-review-"))
  const path = join(root, "threads.sqlite")
  const directory = join(root, ".codex", "sessions")
  mkdirSync(directory, { recursive: true })
  const open = (oneConversation: boolean) => new ThreadStore(path, { oneConversation, now: () => 10 })
  let store = open(false)
  const db = new DatabaseSync(path)
  t.after(() => {
    db.close()
    store.close()
    rmSync(root, { recursive: true, force: true })
  })
  const actor = store.person()
  const record = () => {
    const nativeId = randomUUID()
    return { nativeId, harness: "codex", path: join(directory, nativeId + ".jsonl") }
  }
  const imports = Array.from({ length: 5500 }, record)
  const imported = store.placeMany(imports, actor)
  const tabs = imports.slice(0, 22).map(ref => store.createSession({
    thread: imported.get(ref.path)!.thread, operationId: randomUUID(), actor,
  }))
  const refs = Array.from({ length: 781 }, record)
  const jobs = refs.map(({ harness, nativeId, path }, i) => ({
    conversationId: randomUUID(), harness, session: tabs[i]?.session, createdAt: 10,
    bindings: [{ provider: harness, nativeId, path }],
  }))
  store.registerJournals(jobs, actor)
  store.placeMany(refs, actor)
  store.close()
  store = open(true)
  const placed = jobs.map(job => store.journalPlacement(job.conversationId)!)
  // The first tab started 200 Fins. They started 250 more. Closed discoveries
  // belong to both generations, so a conflict can propagate over multiple edges.
  const edges = db.prepare("INSERT INTO thread_parents VALUES (?,?,?,?,?,?,?,?,?)")
  db.exec("BEGIN")
  for (let i = 0; i < 598; i++) {
    const parent = placed[i < 200 ? 0 : i < 450 ? 30 + Math.floor((i - 200) / 10) : 220 + i % 15]!
    const ref = imports[22 + i]!
    const child = i < 450 ? placed[30 + i]! : imported.get(ref.path)!
    const run = i < 450 ? undefined : { harness: ref.harness, nativeId: ref.nativeId, device: store.deviceId,
      startedAt: 10, ended: { at: 11, kind: "done" } }
    const op = run ? `discovered:${ref.harness}:${ref.nativeId}` : `start:${parent.session}:${i}`
    const edge = { child: child.thread, parent: parent.thread, parentSession: parent.session, name: "fin" + i,
      role: "worker", origin: run ? "discovered" : "started", op, createdAt: 10, closedAt: 12, run,
      asked: { brief: { objective: "test" } }, startedBy: { kind: "agent", session: parent.session } }
    edges.run(edge.child, edge.parent, edge.name, op, run?.harness ?? null, run?.nativeId ?? null, JSON.stringify(edge), 10, 12)
  }
  db.exec("COMMIT")
  const hidden = new Set<string>()
  const summaries: LiveSummary[] = []
  const native: ThreadRef[] = [...imports]
  for (const [i, job] of jobs.entries()) {
    const ref = refs[i]!
    const id = job.conversationId
    const snapshot = auditSnapshot(0, ref.harness)
    snapshot.createdAt = job.createdAt
    snapshot.session = { ...snapshot.session, id, nativeId: ref.nativeId, cwd: directory, status: "ready" }
    snapshot.threadPath = ref.path
    snapshot.control = { activeBindingId: id, session: job.session, transfers: [], merges: [],
      bindings: [{ ...job.bindings[0]!, id, includesBase: true, coveredBlocks: 0 }] }
    const journal = new LiveJournal(root, id)
    try {
      journal.commit(snapshot)
      const { session, thread } = placed[i]!
      const edge = store.edges().of(thread)
      const placement = { sessionId: session, threadId: thread, parent: edge && { thread: edge.parent, session: edge.parentSession } }
      summaries.push({ ...journal.summary()!, ...placement })
      native.push({ ...ref, ...placement })
    } finally { journal.close() }
    if (i >= 17) hidden.add("live:" + id)
    else writeFileSync(ref.path, JSON.stringify({ type: "session_meta", payload: { id: ref.nativeId, cwd: directory } }) + "\n")
  }
  const owner = "fixture"
  let read!: () => Promise<SessionReview | null>
  let confirm!: (choices: string[]) => Promise<boolean>
  let beforeLock: (() => void) | undefined
  const device = randomUUID()
  declareSessionReview({ handle(channel, listener) {
    if (channel === "mako:review-sessions") {
      // SAFETY: this registered method takes no arguments and returns the local review.
      read = listener as typeof read
    }
    if (channel === "mako:confirm-sessions") confirm = async choices => {
      // SAFETY: the generated schema validates the method's argument tuple.
      const args = hostCallSchema(channel).parse([choices]) as HostArguments<typeof channel>
      return await listener(...args) === true
    }
  } }, {
    journalRoot: root, place: homePlace(root), store: () => store, owner: () => owner, enrollment: () => "test",
    account: () => ({ cloud: "example.com", state: {
      status: "signed-in", connection: "connected", kept: "memory",
      account: { id: "example", name: "Test", email: "example@example.com", image: null, entitlements: [] },
      device: { id: device, kind: "desktop", platform: "test", name: "Test", enrolledBy: "browser", appVersion: null, createdAt: "1", lastSeenAt: "1" },
    } }),
    summaries: () => summaries, native: () => native, hidden: () => hidden,
    moving: () => false, changed: () => {}, reviewRevision: summary => summary.revision,
    waitForReview() {
      const change = beforeLock
      beforeLock = undefined
      change?.()
      return undefined
    },
  })
  const review = await measure("review", read)
  assert.ok(review)
  assert.deepEqual(review.sessions.map(row => row.session).sort(), placed.slice(0, 17).map(p => p.session).sort())
  const choices = review.sessions.map(row => row.choice)
  // A second host disputes a selected identity after provider reads, before BEGIN IMMEDIATE.
  const other = randomUUID()
  beforeLock = () => {
    db.prepare("INSERT INTO native_claims VALUES (?, ?, ?, ?)").run(other, refs[0]!.harness, refs[0]!.nativeId, placed[500]!.session)
  }
  assert.equal(await confirm(choices), false)
  assert.equal(store.publication(owner).sessions.size, 0)
  db.prepare("DELETE FROM native_claims WHERE device_id=?").run(other)
  assert.ok(await measure("confirm", () => confirm(choices)))
  assert.deepEqual(store.publication(owner).sessions, new Set(placed.slice(0, 17).map(p => p.session)))
  const get = t.mock.method(StatementSync.prototype, "get")
  const all = t.mock.method(StatementSync.prototype, "all")
  // Query count catches repeated reads. Thread CPU also catches one quadratic join
  // without penalizing a machine that was busy running other work.
  const start = process.threadCpuUsage()
  const next = store.reviewCandidates(owner)
  const { user, system } = process.threadCpuUsage(start)
  const reads = get.mock.callCount() + all.mock.callCount()
  console.log("candidate reads", reads, "CPU ms", (user + system) / 1000)
  assert.ok(next.some(item => item.session === placed[30]!.session))
  assert.ok(!next.some(item => item.session === placed[230]!.session))
  assert.ok(user + system < 500_000, "candidate lookup exceeded half a CPU second")
  assert.ok(reads < 40, `candidate evidence took ${reads} reads`)
  // A discovery under a nested Fin has a second source. Its ordinary parent
  // and grandparent lose eligibility, even though the split was already approved.
  const run = imports[22 + 460]!
  db.prepare("INSERT INTO sources VALUES (?, ?, ?, ?, ?)").run(other, run.harness, run.nativeId, placed[500]!.session, 10)
  assert.equal(store.confirmSessions(owner, [placed[30]!.session], row => row.session), false)
  assert.equal(store.publication(owner).sessions.size, 17)
})
