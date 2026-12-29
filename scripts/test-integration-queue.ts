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
  const tree = git("mktree")
  const initial = git("commit-tree", tree, "-m", "initial")
  const change = (id: string, dependencies: string[] = [], core = false) => ({
    id, dependencies, core, head: git("commit-tree", tree, "-p", initial, "-m", id),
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
} finally {
  rmSync(root, { recursive: true, force: true })
}
