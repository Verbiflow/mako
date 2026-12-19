import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Git } from "@mako/git"
import { pullBaseFor } from "@mako/host/contracts/git-actions"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { ThreadStore } from "@mako/host/threads/store"
import { ThreadWorktreeService } from "@mako/host/workspaces/thread-worktrees"
import { repositoryPlace } from "@mako/host/workspaces/tools"

/*
 * A Thread's target branch (`worktree_update {base}`, `WorktreeTargets`): kept for its worktree across a new service,
 * Update merges from it (origin's copy, fetched), the review's diff is read from where the branch meets it, the pull
 * request tools get it as their default base, the start point's own branch clears it, and a branch neither here nor on
 * origin is refused. Real Git, a bare origin, no network.
 */

const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-worktree-target-")))
const git = new Git()
const project = join(root, "project")
const remote = join(root, "origin.git")
const worktree = join(root, "worktree")
const run = (cwd: string, ...args: string[]) => git.output(cwd, args)
const commit = async (cwd: string, file: string, text: string, message: string) => {
  writeFileSync(join(cwd, file), text)
  await run(cwd, "add", file)
  await run(cwd, "-c", "user.email=t@example.com", "-c", "user.name=T", "commit", "-q", "-m", message)
}

try {
  await run(root, "init", "-q", "-b", "main", project)
  // Update merges as Git does, which needs an identity: a runner has none of its own.
  await run(project, "config", "user.email", "t@example.com")
  await run(project, "config", "user.name", "T")
  await commit(project, "a.ts", "export const a = 1\n", "base")
  await run(root, "init", "-q", "--bare", remote)
  await run(project, "remote", "add", "origin", remote)
  // A release branch on origin only: the main checkout never had it locally.
  await run(project, "branch", "release/2")
  await run(project, "push", "-q", "origin", "main", "release/2")
  await run(project, "branch", "-D", "release/2")
  await run(project, "fetch", "-q", "origin")
  await run(project, "remote", "set-head", "origin", "main")
  const base = await run(project, "rev-parse", "HEAD")
  await run(project, "worktree", "add", "-q", "-b", "thread/work", worktree)
  await commit(worktree, "work.ts", "export const work = 1\n", "the Thread's work")

  const threads = new ThreadStore(join(root, "threads.sqlite"))
  const conversation = randomUUID()
  threads.registerJournal({ conversationId: conversation, createdAt: Date.now(), bindings: [], harness: "codex" }, { kind: "service", name: "migration" })
  const thread = ThreadIdSchema.parse(threads.journalPlacement(conversation)!.thread)
  threads.attachWorktree({ path: worktree, thread, repoRoot: project, project, branch: "thread/work", base })
  const service = new ThreadWorktreeService({ git, root: join(root, "mako"), threads })
  await service.list()

  // Nothing named: the start point rules, as before.
  assert.equal(await service.target(worktree), undefined)
  assert.equal((await service.review(worktree)).target, undefined)

  // A branch neither here nor on origin is refused, and nothing is kept.
  await assert.rejects(service.setTarget(worktree, "nowhere"), /isn't a branch of this repository here or on origin/)
  assert.equal(await service.target(worktree), undefined)

  // origin moves the release branch on; the Thread names it as its target.
  const elsewhere = join(root, "elsewhere")
  await run(root, "clone", "-q", "-b", "release/2", remote, elsewhere)
  await commit(elsewhere, "fix.ts", "export const fix = 1\n", "a release fix")
  await run(elsewhere, "push", "-q", "origin", "release/2")
  const kept = await service.setTarget(worktree, "release/2")
  assert.deepEqual(kept, { kept: "release/2", found: "origin" }, "found on origin, fetched")
  assert.equal(await new ThreadWorktreeService({ git, root: join(root, "mako"), threads }).target(worktree), "release/2", "kept across a host")

  // The review and its behind count are read against it; Update merges from origin's copy.
  const review = await service.review(worktree)
  assert.equal(review.target, "release/2")
  assert.equal(review.behind?.from, "origin/release/2")
  assert.equal(review.behind?.commits, 1, "the release fix the branch lacks")
  const updated = await service.update(worktree)
  assert.deepEqual(updated, { kind: "updated", from: "origin/release/2", commits: 1 })
  assert.equal(await run(worktree, "show", "-s", "--format=%s", "HEAD"), "Merge origin/release/2 into thread/work", "merged, never rebased")
  assert.equal((await service.update(worktree)).kind, "current")
  const fixed = await run(worktree, "rev-parse", "origin/release/2")
  assert.equal((await service.review(worktree)).base, fixed, "the diff is read from where the branch meets its target")

  // The pull request tools get it as their default base, by the shared rule.
  const place = await repositoryPlace(git, service, conversation, worktree)
  assert.equal(place.repositories[0]?.startedFrom, "release/2")
  assert.equal(pullBaseFor("thread/work", place.repositories[0]?.startedFrom, ["main", "release/2"], "main"), "release/2")

  // A local-only branch is kept with a word that origin hasn't got it.
  await run(project, "branch", "local-only", base)
  assert.deepEqual(await service.setTarget(worktree, "local-only"), { kept: "local-only", found: "local" })

  // The start point's own branch clears it: the worktree goes by Mako's rule again.
  assert.deepEqual(await service.setTarget(worktree, "main"), { kept: null, found: "origin" })
  assert.equal(await service.target(worktree), undefined)
  assert.equal((await service.review(worktree)).target, undefined)
  threads.close()
  console.log("worktree target: kept, merged from, read against, a pull request's base, refused when missing, cleared by main")
} finally {
  rmSync(root, { recursive: true, force: true })
}
