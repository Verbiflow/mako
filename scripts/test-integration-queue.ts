import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Git } from "@mako/git"
import { IntegrationQueue, type IntegrationPolicy, type IntegrationWorker } from "@mako/host/git/integration-queue"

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
  const queue = open()
  await queue.initialize()
  await Promise.all([queue.submit(a), open().submit(b)])
  await open().submit(a)
  await assert.rejects(queue.submit({ ...a, head: b.head }))
  assert.equal((await queue.read()).changes.length, 2)
  const tested: string[] = []
  await queue.run({ ...worker, test: async candidate => {
    tested.push(candidate)
    assert.equal(await open().run(worker), "busy")
    return "pass"
  } })
  assert.deepEqual(tested, [git("rev-parse", "main")])
  assert.equal(await open().run(worker), "idle")
  console.log("Independent clients share one turn and publish exactly the tested merge.")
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

  const lost = await fixture("lost")
  await lost.submit(a)
  let writes = 0
  class LostReply extends Git {
    override async output(cwd: string, args: readonly string[]) {
      const value = await super.output(cwd, args)
      if (args[0] === "push") {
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
} finally {
  rmSync(root, { recursive: true, force: true })
}
