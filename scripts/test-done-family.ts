import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { FINISHED_CLOSE } from "@mako/host/contracts/agents"
import { ThreadStore } from "@mako/host/threads/store"
import { inspectDone } from "@mako/host/workspaces/done-checkout"
import { DoneRetirement } from "@mako/host/workspaces/done-retirement"
import { WorktreeRetention } from "@mako/host/workspaces/worktree-retention"

const root = await realpath(await mkdtemp(join(tmpdir(), "done-family-")))
const managed = join(root, "worktrees")
const project = join(root, "project")
let store = new ThreadStore(join(root, "threads.sqlite"))
const retention = new WorktreeRetention({
  file: join(root, "worktree-retention.json"), root: managed, worktrees: () => store.worktrees(), finished: () => 1,
  using: async () => [], openFiles: async () => [], repository: async () => assert.fail(), fetch: async () => assert.fail(), remove: async () => assert.fail(),
})
const register = (createdAt: number) => store.registerJournal({ conversationId: randomUUID(), createdAt, harness: "fixture", bindings: [] }, { kind: "service", name: "migration" })
let removals = 0
const invalidated: string[] = []
let bytes = 101
const open = () => new DoneRetirement({
  root, current: thread => store.markEntry(thread),
  inspect: (thread, mark) => inspectDone({
    root, store, retention, finished: () => 1, settled: async () => {}, using: async () => false, openFiles: async () => [],
    allocated: async () => bytes,
    changed: id => invalidated.push(id),
    worktrees: {
      root: managed,
      verifyDone: async () => new Map(),
      remove: async () => {
        removals++
        throw new Error("Removal stopped midway")
      },
    },
  }, thread, mark),
})
let done = open()
try {
  for (const [days, children] of [[0, 117], [17, 2], [0, 0]] as const) {
    const at = Date.now() - days * 86_400_000
    const { thread, session } = register(at)
    const path = join(managed, thread)
    const scratch = join(root, "thread-data", thread, "scratch")
    await mkdir(path, { recursive: true })
    await mkdir(scratch, { recursive: true })
    await writeFile(join(scratch, "fixture"), "still needed")
    store.attachWorktree({ path, thread, repoRoot: project, project, branch: thread, base: "a".repeat(40) })
    for (let i = 0; i < children; i++) {
      store.keepEdge({
        child: register(at).thread, parent: thread, parentSession: session,
        name: "fixture-" + i, role: "worker", origin: "started", asked: { brief: { objective: "Fixture" } },
        ...(i < children - 7 && { closedAt: at, closedReason: FINISHED_CLOSE }),
        op: randomUUID(), startedBy: { kind: "service", name: "migration" }, createdAt: at,
      })
    }
    const preview = async () => (await done.preview([thread]))[0]!
    if (children) assert.match((await preview()).reason, /Fin|related/)
    else {
      assert.equal((await preview()).allocatedBytes, 101)
      bytes = 202
      assert.equal((await preview()).allocatedBytes, 202)
    }
    const mark = store.markThread({ operationId: randomUUID(), thread, change: { status: "done" }, actor: store.person(), humanDone: true })
    await done.heard([mark])
    assert.equal((await preview()).receipt?.state, children ? "kept" : "uncertain")
    if (children) assert.match((await preview()).receipt!.reason, /Fin.*open/)
    const original = (await preview()).cleanup
    assert.equal(original?.request, mark.doneRequest)
    await done.close()
    store.close()
    store = new ThreadStore(join(root, "threads.sqlite"))
    done = open()
    await done.heard(store.doneRequests())
    assert.deepEqual((await preview()).cleanup, original)
    assert.equal(removals, children ? 0 : 1)
    assert.deepEqual(invalidated, children ? [] : [thread])
    assert.equal(await readFile(join(scratch, "fixture"), "utf8"), "still needed")
  }
} finally {
  await done.close()
  retention.close()
  store.close()
  await rm(root, { recursive: true, force: true })
}
