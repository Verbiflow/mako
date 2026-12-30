import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { copyFile, link, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises"
import { mock } from "node:test"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { diskFiles } from "@mako/host/base/physical-files"
import { FINISHED_CLOSE } from "@mako/host/contracts/agents"
import type { ThreadId } from "@mako/host/contracts/thread-identity"
import { HostMethods } from "@mako/host/transport/methods"
import { unwatchedWork } from "@mako/host/base/event-loop"
import { hostCallReplay } from "@mako/host/contracts/host-call-policy"
import { declareDoneMethods } from "@mako/host/workspaces/done-methods"
import { ThreadStore } from "@mako/host/threads/store"
import { ThreadScratch } from "@mako/host/workspaces/thread-scratch"
import { DoneRetirement, Protection } from "@mako/host/workspaces/done-retirement"
import { inspectDoneScratch } from "@mako/host/workspaces/done-scratch"
import { makeIndexFixture } from "@mako/host/workspaces/index-fixture"

const root = await realpath(await mkdtemp(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "done-scratch-")))
const store = new ThreadStore(join(root, "threads.sqlite"))
const scratch = new ThreadScratch({
  root: join(root, "thread-data"), registry: join(root, "scratch-owners"), settings: join(root, "scratch-retention.json"),
  owner: () => ({ quietAt: 1 }), using: async () => [], openFiles: async () => [], privateBytes: async () => null,
})
try {
  const start = () => store.registerJournal({ conversationId: randomUUID(), createdAt: 1, harness: "codex", bindings: [] }, { kind: "service", name: "migration" })
  const parent = start(), child = start(), thread = parent.thread
  const edge = store.keepEdge({ child: child.thread, parent: thread, parentSession: parent.session, name: "work",
    role: "worker", origin: "started", asked: { brief: { objective: "Test" } }, op: "start:work", startedBy: store.person(), createdAt: 1 })
  let active = false, held = false, interrupt = false
  const dirty = new Set<ThreadId>()
  const worktrees = { root: join(root, "worktrees") }
  const make = (current = (id: ThreadId) => store.markEntry(id)) => new DoneRetirement({
    root, current,
    inspect: async () => { throw new Protection("No checkout") },
    scratch: (id, mark) => inspectDoneScratch({
      scratch, store, worktrees, finished: () => active ? undefined : 1, settled: async () => {}, using: async () => false,
      changed: owner => dirty.add(owner),
      openFiles: async path => {
        if (interrupt && path.includes(".scratch-retiring-")) throw new Error("lost inspection")
        return held ? [path] : []
      },
    }, id, mark),
  })
  const done = make()
  const preview = async (id = thread) => (await done.preview([id]))[0]!.scratch!
  const approve = () => store.markThread({ operationId: randomUUID(), thread, actor: store.person(), change: { status: "done" }, humanDone: true })
  const legacy = scratch.path(thread)
  await mkdir(legacy, { recursive: true })
  assert.match((await preview()).reason, /legacy|registered/i)
  await rm(legacy, { recursive: true })
  const path = await scratch.ensure(thread), fin = await scratch.ensure(child.thread)
  const fixture = (folder: string, owner: ThreadId) => execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
    'import {makeIndexFixture} from "@mako/host/workspaces/index-fixture"; console.log((await makeIndexFixture(process.argv[1], 4096, process.argv[2])).path)', folder, owner], { encoding: "utf8" }).trim()
  const configure = (mode: "preview" | "remove", kept: ThreadId[] = []) => scratch.configure({ mode, dataMode: "preview", idleDays: 3, kept })
  await configure("remove")
  const a = fixture(path, thread), b = fixture(fin, child.thread)
  await writeFile(join(path, "render"), "unique")
  assert.equal((await preview()).eligible, false)
  store.keepEdge({ ...edge, closedAt: 2, closedReason: FINISHED_CLOSE })
  assert.equal((await preview(child.thread)).eligible, false)
  active = true
  assert.equal((await preview()).eligible, false)
  active = false
  held = true
  assert.equal((await preview()).eligible, false)
  held = false
  await writeFile(join(path, ".keep"), "")
  assert.equal((await preview()).eligible, false)
  await rm(join(path, ".keep"))
  await configure("preview")
  await done.heard([approve()])
  assert.ok((await readdir(path)).includes("render"))
  const stale = (await preview()).generation
  assert.ok(stale)
  await configure("remove", [thread])
  assert.equal((await preview()).eligible, false)
  await configure("remove")
  await assert.rejects(done.approveScratch(thread, stale))
  await make().heard(store.doneRequests())
  assert.ok((await readdir(a)).includes("index"), "changing retention does not replay an old Done")
  await writeFile(join(b, "index"), "unique")
  assert.equal((await preview()).eligible, false)
  await rm(b, { recursive: true })
  const c = fixture(fin, child.thread)
  await link(join(c, "index"), join(c, "plain-0"))
  assert.equal((await preview()).eligible, false, "shared files stay")
  await rm(join(c, "plain-0"))
  await copyFile(join(c, "index"), join(c, "plain-0"))
  await writeFile(join(c, "kept-0"), Buffer.alloc(4096))
  assert.equal((await preview()).eligible, false, "same-length edits stay")
  await rm(join(c, "kept-0"))
  await writeFile(join(c, ".keep"), "")
  assert.equal((await preview()).eligible, false)
  await rm(join(c, ".keep"))
  const remoteMark = { ...approve(), by: null }
  const remote = new DoneRetirement({
    root, current: () => remoteMark,
    inspect: async () => { throw new Protection("No checkout") },
    scratch: async () => assert.fail("A remote mark cannot authorize local scratch"),
  })
  await remote.heard([remoteMark])
  assert.equal((await preview()).receipt, undefined, "remote requests never get a claim")
  await remote.close()
  const receiptFolder = join(worktrees.root, "receipts")
  await mkdir(receiptFolder, { recursive: true })
  const conversation = store.threadConversations([child.thread]).get(child.thread)![0]![0]!
  const receiptFile = join(receiptFolder, conversation + ".json")
  await writeFile(receiptFile, JSON.stringify({ conversation, repoRoot: root, cwd: root, path: root, source: root,
    state: "ready", base: "main", branch: "fixture", moving: { id: randomUUID() } }))
  assert.match((await preview()).reason, /move needs review/)
  await done.heard([approve()])
  assert.ok((await readdir(c)).includes("index"))
  await rm(receiptFile)
  const row = await preview()
  assert.ok(row.eligible, row.reason)
  assert.ok((row.allocatedBytes ?? 0) > 0)
  const before = await readdir(path)
  await preview()
  assert.deepEqual(await readdir(path), before, "a preview never moves files")
  await done.heard([approve()])
  for (const item of [a, c]) await assert.rejects(readdir(item), { code: "ENOENT" })
  assert.equal(await readFile(join(path, "render"), "utf8"), "unique")
  assert.deepEqual(dirty, new Set([thread, child.thread]))
  assert.equal((await preview()).receipt?.state, "retired")
  assert.equal((await done.preview([thread]))[0]?.receipt?.state, "kept", "a missing checkout is independent")
  await configure("preview")
  const manual = fixture(path, thread)
  const automatic = approve()
  await done.heard([automatic])
  assert.equal((await preview()).receipt?.state, "kept")
  const methods = new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: value => value,
    breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork })
  const desk = randomUUID()
  declareDoneMethods(methods, done, client => client === desk ? "stream" : undefined)
  for (const channel of ["mako:done-checkout-preview", "mako:done-checkout-approve"] as const) {
    assert.equal(hostCallReplay(channel), "never")
    const args = channel.endsWith("preview") ? [thread] : [thread, randomUUID()]
    await assert.rejects(methods.invoke(channel, args, desk, false, undefined, { sessionProof: "fixture" }), /Only a window/)
    await assert.rejects(methods.invoke(channel, args, "agent", false, undefined, {}), /Only a window/)
  }
  const channel = "mako:done-scratch-approve"
  assert.equal(hostCallReplay(channel), "never")
  const approved = (await preview()).generation
  assert.ok(approved)
  const invoke = (client: string, socket?: { sessionProof?: string }) => methods.invoke(channel, [thread, approved], client, false, undefined, socket)
  await assert.rejects(invoke(desk, { sessionProof: "fixture" }), /Only a window/)
  await assert.rejects(invoke("agent", {}), /Only a window/)
  await assert.rejects(invoke("unknown", {}), /Only a window/)
  await assert.rejects(invoke(desk), /Only a window/)
  await assert.rejects(invoke("gateway:web:fixture"))
  await assert.rejects(invoke("gateway:desktop:fixture", {}))
  assert.ok((await readdir(manual)).includes("index"))
  const blocked = mock.method(store, "pendingActionThreads", () => new Map([[thread, { custody: 1, reported: new Map<string, number>() }]]))
  await assert.rejects(invoke(desk, {}), /pending follow-up/)
  blocked.mock.restore()
  assert.ok((await readdir(manual)).includes("index"))
  const execution = store.execution.bind(store)
  const moved = mock.method(store, "execution", (session: Parameters<ThreadStore["execution"]>[0]) => {
    const owner = execution(session)
    return owner && session === child.session ? { ...owner, generation: owner.generation + 1 } : owner
  })
  await assert.rejects(invoke(desk, {}), /preview changed/)
  moved.mock.restore()
  assert.match((await invoke(desk, {})) ?? "", /"state":"retired"/)
  assert.equal((await scratch.settings()).mode, "preview")
  await assert.rejects(readdir(manual), { code: "ENOENT" })
  const restarted = async () => (await make().preview([thread]))[0]!.scratch!
  assert.equal((await preview()).receipt?.state, "retired", "manual success replaces automatic keep after the files disappear")
  assert.equal((await restarted()).receipt?.state, "retired", "refresh after a lost reply reads the manual claim")
  const original = (await make().preview([thread]))[0]?.cleanup
  assert.ok(original?.state === "claimed")
  assert.equal(original.request, automatic.doneRequest)
  assert.equal(original.scratch?.state, "kept", "a separate manual approval cannot replace the original Done outcome")
  await assert.rejects(make().approveScratch(thread, approved))
  const distinct = { ...automatic, doneRequest: randomUUID() }
  const sameTime = make(() => distinct)
  assert.equal((await sameTime.preview([thread]))[0]?.scratch?.receipt, undefined, "the request distinguishes simultaneous marks")
  const another = fixture(path, thread)
  const next = (await restarted()).generation
  assert.ok(next && next !== approved)
  await assert.rejects(done.approveScratch(thread, approved))
  assert.ok((await readdir(another)).includes("index"))
  interrupt = true
  assert.equal((await done.approveScratch(thread, next)).state, "uncertain")
  interrupt = false
  const partial = await restarted()
  assert.equal(partial.receipt?.state, "uncertain", "the newest manual claim survives partial removal")
  assert.equal(partial.generation, undefined)
  const resultFile = join(root, "done-retirement", "fixtures-" + next, "scratch.json")
  await rm(resultFile)
  assert.equal((await restarted()).receipt?.state, "uncertain", "a missing completion never falls back to the old success")
  const hold = (await readdir(path)).find(name => name.startsWith(".scratch-retiring-"))
  assert.ok(hold)
  await make().heard([automatic])
  assert.ok((await readdir(join(path, hold))).includes("index"))
  await rm(join(path, hold), { recursive: true })
  store.markThread({ operationId: randomUUID(), thread, actor: store.person(), change: { status: null } })
  assert.equal((await restarted()).receipt, undefined, "Undo drops the prior outcome")
  const renewed = approve()
  assert.notEqual(renewed.doneRequest, automatic.doneRequest)
  assert.equal((await restarted()).receipt, undefined, "another Done starts without a manual outcome")
  await done.heard([renewed])
  assert.equal((await restarted()).receipt?.state, "kept")
  store.markThread({ operationId: randomUUID(), thread, actor: store.person(), change: { status: "done" } })
  const historical = fixture(path, thread)
  const historicalGeneration = (await restarted()).generation
  assert.ok(historicalGeneration)
  await make().approveScratch(thread, historicalGeneration)
  await assert.rejects(readdir(historical), { code: "ENOENT" })
  assert.equal((await restarted()).receipt?.state, "retired", "a historical mark has no automatic claim")
  await configure("remove")
  const live = await makeIndexFixture(path, 4096, thread)
  assert.equal((await preview()).eligible, false)
  await rm(live.path, { recursive: true })
  for (const change of ["keep", "owner"]) {
    const fixturePath = fixture(fin, child.thread)
    await copyFile(join(fixturePath, "index"), join(fixturePath, "plain-1"))
    let removed = 0
    const owner = mock.method(store, "execution", (session: Parameters<ThreadStore["execution"]>[0]) => {
      const current = execution(session)
      return change === "owner" && removed && current && session === child.session ? { ...current, generation: current.generation + 1 } : current
    })
    const unlink = diskFiles.unlink
    const removal = mock.method(diskFiles, "unlink", async (file: Parameters<typeof unlink>[0]) => {
      await unlink(file)
      if (!String(file).includes(".scratch-retiring-")) return
      removed++
      if (change === "keep") await writeFile(join(path, ".keep"), "")
    })
    try {
      await done.heard([approve()])
      assert.equal(removed, 1, change)
      assert.equal((await preview()).receipt?.state, "uncertain")
      const hold = (await readdir(fin)).find(name => name.startsWith(".scratch-retiring-"))
      assert.ok(hold)
      assert.ok((await readdir(join(fin, hold))).includes("plain-1"))
      await rm(join(fin, hold), { recursive: true })
    } finally {
      removal.mock.restore()
      owner.mock.restore()
      await rm(join(path, ".keep"), { force: true })
    }
  }
  fixture(path, thread)
  interrupt = true
  await done.heard([approve()])
  interrupt = false
  await make().heard(store.doneRequests())
  assert.equal((await preview()).receipt?.state, "uncertain")
  assert.ok((await readdir(path)).some(name => name.startsWith(".scratch-retiring-")))
  await done.close()
} finally {
  scratch.close()
  store.close()
  await rm(root, { recursive: true })
}
