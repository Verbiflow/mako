import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Git, type RunOptions } from "@mako/git"
import { integrationEvidence, integrationReader } from "@mako/host/git/integration-evidence"
import { IntegrationActivitySchema, IntegrationHistorySchema, ProjectQueueSchema, applyProjectChange, type ProjectState, type ProjectChange } from "@mako/protocol/project-coordination"
import { IntegrationQueue, type IntegrationPolicy, type IntegrationWorker } from "@mako/host/git/integration-queue"

const started = performance.now()
const root = mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "integration-"))
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim()
const policy: IntegrationPolicy = { mode: "direct", review: true, batch: 3, revision: "one" }
const open = (branch = "main", rules = policy) => new IntegrationQueue(new Git(), root, branch, rules)
const worker: IntegrationWorker = {
  authorize: async () => ({ approved: true, allowed: true }),
  test: async () => "pass",
}
try {
  git("init", "--bare", "-q", "-b", "main")
  git("config", "user.name", "Test")
  git("config", "user.email", "test@example.com")
  const object = (command: string[], input: string) => execFileSync("git", command, { cwd: root, encoding: "utf8", input }).trim()
  const tree = object(["mktree"], "")
  const blob = object(["hash-object", "-w", "--stdin"], "content")
  const initial = git("commit-tree", tree, "-m", "initial")
  const change = (id: string, dependencies: string[] = [], core = false) => ({
    id, dependencies, core, head: git("commit-tree", object(["mktree"], `100644 blob ${blob}\t${id}\n`), "-p", initial, "-m", id),
  })
  git("update-ref", "refs/heads/main", initial)
  const a = change("a")
  const b = change("b")
  const minimal = { id: a.id, head: a.head, status: "queued" }
  const active = { base: initial, phase: "testing", ids: [a.id] }
  assert.equal(IntegrationHistorySchema.safeParse({ attempts: [], changes: [minimal] }).success, false)
  assert.equal(IntegrationActivitySchema.safeParse(active).success, false)
  const desk = ProjectQueueSchema.parse({ destination: "sample-main", revision: initial, attempts: [], changes: [minimal], active })
  assert.equal(desk.active?.phase, "testing")
  const queue = open()
  await queue.initialize()
  await Promise.all([queue.submit(a), open().submit(b)])
  await open().submit(a)
  await assert.rejects(queue.submit({ ...a, head: b.head }))
  assert.equal((await queue.read()).changes.length, 2)
  const reader = integrationReader(queue, { owner: "owner", projectId: "sample", destination: "sample-main" })
  assert.equal(await reader({ projectId: "other", owner: "owner" }), undefined)
  assert.equal(await reader({ projectId: "sample", owner: undefined }), undefined)
  assert.equal(await reader({ projectId: "sample", owner: "other" }), undefined)
  const tested: string[] = []
  await queue.run({ ...worker, test: async candidate => {
    tested.push(candidate)
    const projection = await reader({ projectId: "sample", owner: "owner" })
    assert.ok(projection?.active)
    assert.equal(projection.active.phase, "testing")
    assert.equal("owner" in projection.active, false)
    assert.equal("batch" in projection.active, false)
    assert.equal("core" in projection.changes[0], false)
    assert.equal("dependencies" in projection.changes[0], false)
    assert.equal("turn" in projection, false)
    assert.equal(await open().run(worker), "busy")
    return "pass"
  } })
  assert.deepEqual(tested, [git("rev-parse", "main")])
  assert.equal(await open().run(worker), "idle")
  console.log("Independent clients share one turn and publish exactly the tested merge.")
  let state: ProjectState = { version: 0, claims: [], evidence: [], decisions: [] }
  let conflict = true
  const project = {
    read: async (threadId: string) => ({ projectId: "sample", threads: [{ threadId, title: "Test" }], ...state }),
    change: async (threadId: string, row: Extract<ProjectChange, { kind: "evidence" }>) => {
      assert.equal(row.expectedVersion, state.version)
      if (conflict) throw new Error("stale version")
      state = applyProjectChange(state, threadId, row, state.version)
      return project.read(threadId)
    },
  }
  const scope = { projectId: "sample", threadId: "36be0252-bfac-47f1-bfb2-64f076bc032a", destination: "sample-main" }
  await assert.rejects(integrationEvidence(queue, project, { ...scope, projectId: "other" }))
  await assert.rejects(integrationEvidence(queue, project, scope), /stale version/)
  assert.equal(await queue.run(worker), "idle")
  conflict = false
  await integrationEvidence(queue, project, scope)
  await integrationEvidence(queue, project, scope)
  assert.equal(state.evidence.length, 2)
  assert.deepEqual(state.evidence.map(row => row.revision), [tested[0], tested[0]])
  const first = await reader({ owner: "owner", projectId: "sample" })
  assert.ok(first)
  assert.deepEqual(state.evidence.map(row => row.source).sort(), ["a", "b"].map(id => `queue/sample-main/${first.attempts[0].batch}/${id}`))

  const fixture = async (branch: string, rules = policy) => {
    git("update-ref", "refs/heads/" + branch, initial)
    const instance = open(branch, rules)
    await instance.initialize()
    return instance
  }
  const order = await fixture("order")
  const core = change("core", [], true)
  const child = change("child", ["core"])
  for (const row of [child, a, core, b]) await order.submit(row)
  const groups: string[][] = []
  const capture: IntegrationWorker = { ...worker, test: async (_, rows) => {
    groups.push(rows.map(row => row.id))
    return "pass"
  } }
  for (let i = 0; i < 3; i++) assert.equal(await order.run(capture), "landed")
  assert.deepEqual(groups, [["a"], ["core"], ["child", "b"]])
  const moving = await fixture("moving")
  await moving.submit(a)
  assert.equal(await moving.run({ ...worker, test: async () => {
    git("update-ref", "refs/heads/moving", b.head, initial)
    return "pass"
  } }), "queued")
  assert.equal(git("rev-parse", "moving"), b.head)
  assert.equal(await moving.run(worker), "landed")
  assert.equal(git("rev-parse", "moving^1"), b.head)

  const restart = await fixture("restart")
  await restart.submit(a)
  assert.equal(await restart.run({ ...worker, test: async () => {
    const next = open("restart")
    const turn = (await next.read()).turn
    assert.ok(turn)
    assert.equal(await next.recover("another"), false)
    assert.equal(await next.recover(turn.owner), true)
    assert.equal(await next.run(worker), "landed")
    return "pass"
  } }), "fenced")
  console.log("Dependencies, core isolation, base movement and takeover passed.")

  for (const fault of ["failed", "interaction"] as const) {
    const instance = await fixture(fault)
    await instance.submit(a)
    await instance.submit(b)
    const runs: string[][] = []
    const outcome = await instance.run({ ...worker, test: async candidate => {
      const files = git("ls-tree", "--name-only", candidate).split("\n")
      runs.push(files)
      return files.includes("b") && (fault === "failed" || files.includes("a")) ? "fail" : "pass"
    } })
    assert.equal(outcome, fault)
    const readHistory = integrationReader(instance, { owner: "owner", projectId: "sample", destination: fault })
    const view = await readHistory({ owner: "owner", projectId: "sample" })
    assert.ok(view)
    assert.equal(view.attempts.length, 3)
    assert.equal(new Set(view.attempts.map(test => test.batch)).size, 1)
    await integrationEvidence(instance, project, { ...scope, destination: fault })
    assert.equal(state.evidence.filter(row => row.source.startsWith(`queue/${fault}/${view.attempts[0].batch}/`)).length, 4)
    assert.deepEqual(view.attempts.map(test => test.result), ["fail", "pass", fault === "failed" ? "fail" : "pass"])
    assert.deepEqual(runs, [["a", "b"], ["a"], ["b"]])
    assert.equal(git("rev-parse", fault), initial)
    if (fault === "failed") {
      assert.equal(await instance.run(worker), "landed")
      assert.equal(git("ls-tree", "--name-only", fault), "a")
    } else {
      assert.equal(await instance.run(worker), "idle")
      assert.deepEqual((await instance.read()).changes.map(row => row.status), [fault, fault])
    }
  }
  console.log("Both failed batches ran three tests. Only the independent survivor advanced.")

  const denied = await fixture("denied")
  await denied.submit(a)
  await assert.rejects(open("denied", { ...policy, review: false }).run(worker))
  let approvals = 0
  assert.equal(await denied.run({ ...worker, authorize: async () => ({ allowed: true, approved: ++approvals === 1 }) }), "blocked")
  assert.equal(git("rev-parse", "denied"), initial)
  const github: IntegrationPolicy = { ...policy, mode: "github", repository: "sample/project" }
  const platform = await fixture("platform", github)
  await assert.rejects(platform.submit(a))
  await platform.submit({ ...a, pull: 1 })
  let calls = 0
  let merged: string | undefined
  const remote = { ...worker, github: {
    enqueue: async () => { calls++; throw new Error("lost response") },
    merged: async () => merged,
  } }
  await assert.rejects(platform.run(remote), /lost response/)
  assert.equal(await open("platform", github).run(remote), "uncertain")
  merged = b.head
  assert.equal(await open("platform", github).run(remote), "landed")
  assert.equal(calls, 1)
  assert.equal(git("rev-parse", "platform"), initial)
  console.log("Changed review, policy mismatch and lost platform response passed.")

  const racing = await fixture("racing")
  await racing.submit(a)
  class MovedBeforePush extends Git {
    override async run(options: RunOptions) {
      if (options.args[0] === "push") git("update-ref", "refs/heads/racing", b.head, initial)
      return super.run(options)
    }
  }
  assert.equal(await new IntegrationQueue(new MovedBeforePush(), root, "racing", policy).run(worker), "queued")
  assert.equal(git("rev-parse", "racing"), b.head)
  assert.equal(await racing.run(worker), "landed")
  assert.equal(git("rev-parse", "racing^1"), b.head)

  const protectedQueue = await fixture("protected")
  await protectedQueue.submit(a)
  const hook = join(root, "hooks", "pre-receive")
  git("config", "core.hooksPath", join(root, "hooks"))
  writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 })
  assert.equal(await protectedQueue.run(worker), "blocked")
  assert.equal(git("rev-parse", "protected"), initial)
  rmSync(hook)
  console.log("Conditional push and the destination's rejecting hook both prevented publication.")

  const lost = await fixture("lost")
  await lost.submit(a)
  let writes = 0
  class LostReply extends Git {
    override async run(options: RunOptions) {
      const value = await super.run(options)
      if (options.args[0] === "push") {
        writes++
        throw new Error("lost reply")
      }
      return value
    }
  }
  assert.equal(await new IntegrationQueue(new LostReply(), root, "lost", policy).run(worker), "uncertain")
  assert.equal(await open("lost").run(worker), "idle")
  assert.equal((await lost.read()).changes[0].commit, git("rev-parse", "lost"))
  assert.equal(writes, 1)
  console.log("A lost direct response left a durable receipt, with one write.")
  const unknown = await fixture("unknown")
  await unknown.submit(a)
  class NoReceipt extends Git {
    override async run(options: RunOptions) {
      if (options.args[0] === "push") throw new Error("no reply")
      return super.run(options)
    }
  }
  assert.equal(await new IntegrationQueue(new NoReceipt(), root, "unknown", policy).run(worker), "uncertain")
  const owner = (await unknown.read()).turn?.owner
  assert.ok(owner)
  assert.equal(await unknown.recover(owner), false)
  assert.equal(await open("unknown").run(worker), "uncertain")
  assert.equal(git("rev-parse", "unknown"), initial)
  console.log("No receipt left the dispatch fenced after restart.")
  console.log(`Integration queue passed in ${Math.round(performance.now() - started)} ms.`)
} finally {
  rmSync(root, { recursive: true, force: true })
}
