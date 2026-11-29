import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Git } from "@mako/git"
import type { PullRequest } from "@mako/host/contracts/git-workspace-search"
import { mergeQueueRequired } from "@mako/host/git/github"
import { LAND_HOLD_MS, landing, LandLeases } from "@mako/host/git/land-lease"

/**
 * Landing on a base one at a time on this host (`pull_request_merge`, `LandLeases`), raced by two landers on real Git:
 * the second waits while the first holds the base, then must bring the first's land in before it merges; a base with
 * GitHub's merge queue is the queue's, so the lease steps aside; a hold past `LAND_HOLD_MS` is taken back.
 */

const root = mkdtempSync(join(tmpdir(), "mako-land-lease-"))
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" }).trim()
const pull = (number: number): PullRequest => ({ number, title: `#${number}`, body: "", state: "open", draft: false, url: `https://github.com/acme/app/pull/${number}`, head: `fin/${number}`, base: "main", additions: 1, deletions: 0, files: 1, mergeable: "clean", reviewDecision: "none", checks: [], reviews: [] })
const refused = async (work: Promise<unknown>): Promise<string> => {
  try {
    await work
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
  throw new Error("it went ahead")
}

try {
  // An origin and two Threads' worktrees of one checkout of it, each on a branch of its own: Backend's and Mobile's.
  const origin = join(root, "origin.git")
  git(root, "init", "-q", "--bare", "-b", "main", origin)
  const seed = join(root, "seed")
  git(root, "clone", "-q", origin, seed)
  writeFileSync(join(seed, "README.md"), "hi\n")
  git(seed, "add", ".")
  git(seed, "commit", "-q", "-m", "first")
  git(seed, "push", "-q", "origin", "HEAD:main")
  git(seed, "fetch", "-q", "origin")
  // Worktrees of one checkout, as Mako makes each Thread's: they share its objects and refs.
  const checkout = (name: string, file: string) => {
    const path = join(root, name)
    git(seed, "worktree", "add", "-q", "-b", `fin/${name}`, path, "origin/main")
    writeFileSync(join(path, file), `${name}\n`)
    git(path, "add", ".")
    git(path, "commit", "-q", "-m", name)
    return path
  }
  const backend = checkout("backend", "api.ts")
  const mobile = checkout("mobile", "app.tsx")
  const gitRunner = new Git()
  const leases = new LandLeases()
  const noQueue = async () => false
  const backendLands = landing({ git: gitRunner, leases, conversation: "backend", label: "Backend", root: backend, queue: noQueue })
  const mobileLands = landing({ git: gitRunner, leases, conversation: "mobile", label: "Mobile", root: mobile, queue: noQueue })

  // The race: both call pull_request_merge at once. Backend takes the base; Mobile waits, told who has it.
  const [first, second] = await Promise.allSettled([backendLands.begin(pull(431), "acme/app"), mobileLands.begin(pull(88), "acme/app")])
  assert.equal(first.status, "fulfilled")
  assert.equal(second.status, "rejected")
  assert.match(second.status === "rejected" ? String(second.reason) : "", /Waits to land: Backend is landing #431 into this base \(since \d\d:\d\d UTC\)\. Call pull_request_merge again once it has landed/)
  // GitHub merges Backend's: its branch lands on main.
  git(backend, "push", "-q", "origin", "HEAD:main")
  await backendLands.end(pull(431), "acme/app", true)
  // Mobile again: the base is free, but its branch was green against a main that's gone.
  const behind = await refused(mobileLands.begin(pull(88), "acme/app"))
  assert.match(behind, /#88 doesn't have #431, which Backend landed into main since: its checks passed against a main that's gone\. Bring main in \(worktree_update\)/)
  assert.equal(leases.holder("acme/app#main"), undefined, "a refusal leaves the base free")
  // It brings main in, and goes.
  git(mobile, "fetch", "-q", "origin")
  git(mobile, "merge", "-q", "--no-edit", "origin/main")
  assert.deepEqual(await mobileLands.begin(pull(88), "acme/app"), { queue: false })
  assert.equal(leases.holder("acme/app#main")?.label, "Mobile")
  await mobileLands.end(pull(88), "acme/app", false)
  assert.equal(leases.holder("acme/app#main"), undefined, "a merge that didn't happen lets go too")
  console.log("two landers: the second waits for the first, then brings its land in before it merges")

  // A base with GitHub's merge queue is the queue's: nothing is held, nothing is refused.
  const queued = landing({ git: gitRunner, leases, conversation: "web", label: "Web", root: mobile, queue: async () => true })
  assert.deepEqual(await queued.begin(pull(12), "acme/app"), { queue: true })
  assert.equal(leases.holder("acme/app#main"), undefined, "the queue lines landers up, not the lease")
  const rules = (body: readonly { type: string; parameters?: Record<string, never> }[]) => async () => JSON.stringify(body)
  assert.equal(await mergeQueueRequired(root, "acme/app", "main", rules([{ type: "pull_request" }, { type: "merge_queue", parameters: {} }])), true)
  assert.equal(await mergeQueueRequired(root, "acme/app", "main", rules([{ type: "required_status_checks" }])), false)
  assert.equal(await mergeQueueRequired(root, "acme/app", "main", async () => { throw new Error("HTTP 404") }), false, "unreadable rules: the lease holds")
  console.log("merge queue: read from the base's rules, and the lease defers to it")

  // A hold past its limit (a host stopped mid-merge) is taken back by the next lander.
  let now = 0
  const clocked = new LandLeases(() => now)
  assert.equal(clocked.take("k", { conversation: "a", label: "A", pull: 1 }), undefined)
  assert.equal(clocked.take("k", { conversation: "b", label: "B", pull: 2 })?.label, "A")
  assert.equal(clocked.take("k", { conversation: "a", label: "A", pull: 1 }), undefined, "the holder taking it again keeps it")
  now = LAND_HOLD_MS + 1
  assert.equal(clocked.take("k", { conversation: "b", label: "B", pull: 2 }), undefined, "past its hold, it's taken back")
  assert.equal(clocked.holder("k")?.label, "B")
  console.log("a hold past its limit is taken back")
} finally {
  rmSync(root, { recursive: true, force: true })
}
