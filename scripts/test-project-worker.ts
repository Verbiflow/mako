import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { execFileSync } from "node:child_process"
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Git, type RunOptions } from "@mako/git"
import { projectAuthorities, provisionProjectQueue, startProjectWorker, submitProjectChange } from "@mako/host/git/project-worker"

const root = await mkdtemp(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "project-worker-"))
const git = new Git()
const other = new Git()
const source = join(root, "source")
const command = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim()
async function commit(name: string, text: string) {
  await writeFile(join(source, name), text)
  command(source, "add", name)
  command(source, "-c", "user.name=Fixture", "-c", "user.email=test@example.com", "commit", "-qm", name)
  return command(source, "rev-parse", "HEAD")
}
try {
  assert.deepEqual(await projectAuthorities(git, root), [])
  command(root, "init", "-q", "-b", "main", source)
  const base = await commit("base", "start\n")
  const grant = { scope: { localOnly: true }, threadId: randomUUID(), projectId: "local:sample", destination: "sample/integration",
    publication: "local-integration-only", test: "git-diff-check", base }
  for (const invalid of [{ publication: "direct" }, { branch: "main" }, { pull: 1 }, { test: "run" }]) {
    await assert.rejects(provisionProjectQueue(git, root, source, JSON.stringify({ ...grant, ...invalid })))
  }
  const target = await provisionProjectQueue(git, root, source, JSON.stringify(grant))
  await assert.rejects(provisionProjectQueue(git, root, source, JSON.stringify(grant)))
  const submit = (head: string) => submitProjectChange(git, target, source, head)
  await assert.rejects(submit("HEAD"))
  const first = await commit("a", "one\n")
  command(source, "checkout", "-q", "--detach", base)
  const second = await commit("b", "two\n")
  await Promise.all([submit(first), submitProjectChange(other, target, source, second)])
  const [authority] = await projectAuthorities(git, root)
  const { queue } = authority
  const controller = new AbortController()
  const results: string[] = []
  const offline = Promise.withResolvers<void>()
  const both = Promise.withResolvers<void>()
  const failed = Promise.withResolvers<void>()
  let online = false
  const start = () => startProjectWorker(git, authority, controller.signal, async () => {
    if (!online) { offline.resolve(); throw new Error("offline") }
  }, async (worker, action) => {
    const outcome = action === "run" ? await queue.run(worker) : "reconcile"
    results.push(outcome)
    if (outcome === "landed" && results.filter(row => row === "landed").length === 2) both.resolve()
    if (outcome === "failed") failed.resolve()
    return { outcome, recorded: true }
  })
  const wait = async (receipt: PromiseWithResolvers<void>) => {
    const timeout = setTimeout(() => receipt.reject(new Error("No worker receipt after " + results.join(", "))), 10000)
    try { await receipt.promise } finally { clearTimeout(timeout) }
  }
  const paused = await start()
  await wait(offline)
  await assert.rejects(start(), /already has a worker/)
  await paused.stop()
  assert.deepEqual(results, [], "offline access prevented dispatch")
  assert.equal(command(target, "rev-parse", "integration"), base)
  online = true
  const live = await start()
  await wait(both)
  const published = command(target, "rev-parse", "integration")
  assert.deepEqual(results.filter(value => value !== "idle" && value !== "reconcile"), ["landed", "landed"])
  assert.equal((await queue.read()).attempts.at(-1)?.candidate, published)
  await submit(await commit("bad", "whitespace  \n"))
  await wait(failed)
  assert.equal((await queue.read()).changes.at(-1)?.status, "failed")
  await submit(first)
  controller.abort()
  await live.stop()
  assert.equal((await queue.read()).attempts.length, 3)
  assert.equal(command(target, "rev-parse", "integration"), published)
  assert.equal(command(source, "rev-parse", "main"), first)
  // Reopen the authority with a transport that cannot return a receipt. No later owner may retry.
  command(source, "checkout", "-q", "--detach", base)
  await submit(await commit("c", "third\n"))
  let pushes = 0
  class LostDispatch extends Git {
    override async run(options: RunOptions) {
      if (options.args[0] === "push") {
        pushes++
        throw new Error("no receipt")
      }
      return super.run(options)
    }
  }
  const lost = new LostDispatch()
  try {
    for (let launch = 0; launch < 2; launch++) {
      const [reopened] = await projectAuthorities(lost, root)
      const session = new AbortController()
      const receipt = Promise.withResolvers<void>()
      const owner = await startProjectWorker(lost, reopened, session.signal, async () => {}, async (worker, action) => {
        const outcome = action === "run" ? await reopened.queue.run(worker) : "reconcile"
        if (outcome === "uncertain") receipt.resolve()
        return { outcome, recorded: true }
      })
      await wait(receipt)
      session.abort()
      await owner.stop()
      assert.equal(pushes, 1)
      assert.equal((await queue.read()).turn?.phase, "dispatch")
      assert.equal(command(target, "rev-parse", "integration"), published)
    }
  } finally {
    await lost.close()
  }
  await rename(join(target, "grant.json"), join(target, "revoked"))
  assert.deepEqual(await projectAuthorities(git, root), [])
  await assert.rejects(submit(first))
  console.log("Passed offline intake, exclusive worker, competing submitters, exact candidates, failed test, duplicate, lost dispatch across restart and revocation.")
} finally {
  await git.close()
  await other.close()
  await rm(root, { recursive: true, force: true })
}
