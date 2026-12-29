import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mock } from "node:test"
import { ThreadStore } from "@mako/host/threads/store"
import { ThreadWorktreeService } from "@mako/host/workspaces/thread-worktrees"
import { Git } from "@mako/git"
import { WorktreeStarts } from "@mako/host/workspaces/worktree-start"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import type { WorktreeBranchPull, WorktreeDetail, WorktreeSummary } from "@mako/host/contracts/thread-worktrees"
import { worktreeTip } from "../src/lib/worktree-marks.ts"
import { landState, readLandWith } from "../src/lib/worktree-landing.ts"
import { landedFor, removable, removedNote, worktreeCheckouts } from "../src/lib/worktree-removal.ts"

const gitRunner = new Git()

/**
 * Where a new Thread's branch starts: the project folder's branch, or its
 * upstream when only the upstream moved; what a minute-old fetch skips; and
 * that an unreachable remote still answers with what was fetched last.
 */

const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-worktree-start-")))

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
}

function commit(cwd: string, name: string) {
  writeFileSync(join(cwd, `${name}.txt`), `${name}\n`)
  git(cwd, "add", ".")
  git(cwd, "commit", "-q", "-m", name)
}

function identify(cwd: string) {
  git(cwd, "config", "user.email", "test@example.invalid")
  git(cwd, "config", "user.name", "Test")
}

const origin = join(root, "origin.git")
git(root, "init", "-q", "--bare", "-b", "main", origin)
const seed = join(root, "seed")
git(root, "clone", "-q", origin, seed)
identify(seed)
commit(seed, "first")
git(seed, "push", "-q", "origin", "main")

const project = join(root, "project")
git(root, "clone", "-q", origin, project)
identify(project)

let now = 1_000_000
const starts = new WorktreeStarts(gitRunner, () => now)

let point = await starts.point(project, true)
assert.deepEqual(point.standing, { kind: "level" })
assert.equal(point.from, "main")
assert.equal(point.commit, git(project, "rev-parse", "HEAD"))
assert.equal(point.fetched?.failed, null, "a reachable remote fetches")

// Someone else pushed: the folder doesn't know until a fetch, and a minute-old fetch isn't repeated.
commit(seed, "theirs")
git(seed, "push", "-q", "origin", "main")
point = await starts.point(project, true)
assert.deepEqual(point.standing, { kind: "level" }, "a fetch younger than a minute isn't repeated")
now += 61_000
point = await starts.point(project, true)
assert.deepEqual(point.standing, { kind: "behind", behind: 1 })
assert.equal(point.from, "origin/main")
assert.equal(point.commit, git(seed, "rev-parse", "HEAD"), "only the upstream moved: start from it")
assert.notEqual(point.commit, git(project, "rev-parse", "HEAD"))

// Two asks at once share one fetch.
commit(seed, "again")
git(seed, "push", "-q", "origin", "main")
now += 61_000
const [one, two] = await Promise.all([starts.point(project, true), starts.point(project, true)])
assert.deepEqual(one.standing, { kind: "behind", behind: 2 })
assert.deepEqual(two.standing, one.standing)

// Unpushed work in the folder is kept, whether or not the upstream moved too.
commit(project, "mine")
point = await starts.point(project, false)
assert.deepEqual(point.standing, { kind: "diverged", ahead: 1, behind: 2 })
assert.equal(point.from, "main")
assert.equal(point.commit, git(project, "rev-parse", "HEAD"))
git(project, "reset", "-q", "--hard", "origin/main")
commit(project, "mine again")
point = await starts.point(project, false)
assert.deepEqual(point.standing, { kind: "ahead", ahead: 1 })
assert.equal(point.commit, git(project, "rev-parse", "HEAD"))

// A remote that can't be reached answers with what was fetched last.
const url = git(project, "remote", "get-url", "origin")
git(project, "remote", "set-url", "origin", join(root, "gone.git"))
now += 61_000
point = await starts.point(project, true)
assert.equal(point.fetched?.failed, "Couldn't reach origin; using what was fetched last.")
assert.deepEqual(point.standing, { kind: "ahead", ahead: 1 })
git(project, "remote", "set-url", "origin", url)

// No upstream, and no branch at all.
git(project, "switch", "-q", "-c", "local-only")
point = await starts.point(project, true)
assert.deepEqual(point.standing, { kind: "alone" })
assert.equal(point.fetched, null, "nothing to fetch")
git(project, "switch", "-q", "--detach", "HEAD~1")
point = await starts.point(project, false)
assert.deepEqual(point.standing, { kind: "detached" })
assert.equal(point.from, point.commit.slice(0, 7))

// The service starts a new Thread's branch there, and a move where the changes were made.
git(project, "switch", "-q", "main")
git(project, "reset", "-q", "--hard", "origin/main~1")
assert.deepEqual((await starts.point(project, false)).standing, { kind: "behind", behind: 1 })
const threads = new ThreadStore(join(root, "threads.sqlite"))
const service = new ThreadWorktreeService({ git: gitRunner, root: join(root, "worktrees"), threads })
const placed = () => {
  const conversationId = randomUUID()
  threads.registerJournal({ conversationId, createdAt: Date.now(), bindings: [], harness: "codex" }, { kind: "service", name: "migration" })
  return conversationId
}
assert.equal((await service.startPoint(project, false))?.from, "origin/main")
assert.equal(await service.startPoint(root, false), null, "outside Git there is nothing to start from")
// Someone pushed, and no composer fetched since: a start (a Fin's, an automation's) fetches its upstream first, waiting
// two seconds at most. Before, it began on whatever was fetched last.
commit(seed, "pushed meanwhile")
git(seed, "push", "-q", "origin", "main")
const freshId = placed()
const fresh = await service.prepare(freshId, project, "Newest", { kind: "newest" })
assert.equal(git(fresh.path, "rev-parse", "HEAD"), git(origin, "rev-parse", "main"), "the start begins on what was pushed")
assert.equal(git(fresh.path, "rev-parse", "HEAD"), git(project, "rev-parse", "origin/main"))
const movedId = placed()
const moved = await service.prepare(movedId, project, "Here", { kind: "head" })
assert.equal(git(moved.path, "rev-parse", "HEAD"), git(project, "rev-parse", "HEAD"))

// Branches to choose from: local ones, and a remote's only where no local one has the name.
git(seed, "switch", "-q", "-c", "remote-only")
commit(seed, "remote work")
git(seed, "push", "-q", "origin", "remote-only")
git(seed, "switch", "-q", "-c", "pr-branch", "main")
commit(seed, "pull request work")
git(seed, "push", "-q", "origin", "pr-branch")
git(origin, "update-ref", "refs/pull/7/head", git(seed, "rev-parse", "HEAD"))
git(project, "fetch", "-q", "origin", "remote-only:refs/remotes/origin/remote-only")
git(project, "switch", "-q", "-c", "feature")
commit(project, "feature work")
git(project, "switch", "-q", "main")
const branches = await service.branches(project)
const names = branches.map((branch) => branch.name)
assert.ok(names.includes("feature") && names.includes("origin/remote-only"), names.join(", "))
assert.ok(!names.includes("origin/main"), "a remote's branch with a local namesake is the local one")
assert.ok(!names.includes("origin/HEAD"))
assert.equal(branches.find((branch) => branch.name === "main")?.checkedOut, project)
assert.equal(branches.find((branch) => branch.name === "feature")?.checkedOut, null)
assert.ok(branches.find((branch) => branch.name === fresh.branch)?.checkedOut, "a Thread's branch is checked out in its worktree")

// A new branch from another one.
const fromFeatureId = placed()
const fromFeature = await service.prepare(fromFeatureId, project, "On top of feature", { kind: "from", ref: "feature" })
assert.match(fromFeature.branch, /^mako\//)
assert.equal(git(fromFeature.path, "rev-parse", "HEAD"), git(project, "rev-parse", "feature"))
await assert.rejects(service.prepare(randomUUID(), project, "Gone", { kind: "from", ref: "no-such-branch" }), /isn't in project anymore/)

// Working on a branch that exists: it's checked out as it is, and abandoning the start keeps it.
const onFeatureId = randomUUID()
const onFeature = await service.prepare(onFeatureId, project, "Work on feature", { kind: "branch", branch: "feature" })
assert.equal(onFeature.branch, "feature")
assert.equal(git(onFeature.path, "rev-parse", "HEAD"), git(project, "rev-parse", "feature"))
await service.abandon(onFeatureId)
assert.equal(git(project, "rev-parse", "--verify", "--quiet", "refs/heads/feature"), git(project, "rev-parse", "feature"), "an adopted branch is never deleted")
await assert.rejects(service.prepare(randomUUID(), project, "Main", { kind: "branch", branch: "main" }), /checked out in your project folder/)

// A Fin's workspace.branch that isn't there yet is made, from its base or the start point; one that is there is taken.
// Before, every name a Fin's start gave that wasn't a branch yet refused it ("isn't in project anymore").
await assert.rejects(service.prepare(randomUUID(), project, "Not there", { kind: "branch", branch: "fin/new-one" }), /isn't in project anymore/, "the person's choice of a branch that's gone still refuses")
const madeId = placed()
const made = await service.prepare(madeId, project, "A Fin's new branch", { kind: "branch", branch: "fin/new-one", make: { from: "feature" } })
assert.equal(made.branch, "fin/new-one")
assert.equal(git(made.path, "rev-parse", "HEAD"), git(project, "rev-parse", "feature"), "made from its base")
const madeNewest = await service.prepare(placed(), project, "From the start point", { kind: "branch", branch: "fin/from-start", make: {} })
assert.equal(madeNewest.branch, "fin/from-start")
assert.equal(git(madeNewest.path, "rev-parse", "HEAD"), (await starts.point(project, false)).commit, "made from the start point without a base")
// 2026-11-28: an Apex working in its own worktree started a Fin with a new workspace.branch from the
// commit production runs; before, the start was refused with "isn't in <the Apex's worktree> anymore". Made from inside
// the Apex's worktree, it's the Fin's own branch, from its base.
const fromApexId = placed()
const fromApex = await service.prepare(fromApexId, made.path, "A Fin of an Apex in its worktree", { kind: "branch", branch: "fin/from-apex", make: { from: "main" } })
assert.equal(fromApex.branch, "fin/from-apex")
assert.notEqual(fromApex.path, made.path, "in a worktree of its own")
assert.equal(git(fromApex.path, "rev-parse", "HEAD"), git(project, "rev-parse", "main"), "from the base it named, not the Apex's branch")
await service.abandon(fromApexId)
const takenId = randomUUID()
const taken = await service.prepare(takenId, project, "Feature again", { kind: "branch", branch: "feature", make: { from: "main" } })
assert.equal(git(taken.path, "rev-parse", "HEAD"), git(project, "rev-parse", "feature"), "a branch that's there is taken, its base aside")
await service.abandon(takenId)
await assert.rejects(service.prepare(randomUUID(), project, "Bad", { kind: "branch", branch: "two..dots", make: {} }), /isn't a name Git allows/)

// A remote's branch gets a local one that tracks it.
const onRemoteId = placed()
const onRemote = await service.prepare(onRemoteId, project, "Remote", { kind: "branch", branch: "origin/remote-only" })
assert.equal(onRemote.branch, "remote-only")
assert.equal(git(project, "rev-parse", "--abbrev-ref", "remote-only@{upstream}"), "origin/remote-only")

// A start from a remote's branch that moved since it was fetched begins where it is now.
git(seed, "switch", "-q", "remote-only")
commit(seed, "more remote work")
git(seed, "push", "-q", "origin", "remote-only")
const fromRemote = await service.prepare(placed(), project, "From the remote's branch", { kind: "from", ref: "origin/remote-only" })
assert.equal(git(fromRemote.path, "rev-parse", "HEAD"), git(origin, "rev-parse", "remote-only"), "fetched before it starts")
git(seed, "switch", "-q", "pr-branch")

// A pull request: its branch fetched from the remote, or from a fork through refs/pull.
const onPull = await service.prepare(randomUUID(), project, "Pull", { kind: "pull", number: 6, branch: "pr-branch", cross: false })
assert.equal(onPull.branch, "pr-branch")
assert.equal(git(onPull.path, "rev-parse", "HEAD"), git(seed, "rev-parse", "pr-branch"))
const onFork = await service.prepare(placed(), project, "Fork", { kind: "pull", number: 7, branch: "patch-1", cross: true })
assert.equal(onFork.branch, "pr-7")
assert.equal(git(onFork.path, "rev-parse", "HEAD"), git(seed, "rev-parse", "pr-branch"))

// Each worktree says where its branch started and how the start went.
const listed = (await service.list()).worktrees
const startOf = (path: string) => listed.find((worktree) => worktree.path === path)?.start
assert.equal(startOf(fresh.path)?.from, "origin/main")
assert.equal(startOf(moved.path)?.from, "main")
assert.equal(startOf(fromFeature.path)?.from, "feature")
assert.deepEqual([startOf(onRemote.path)?.from, startOf(onRemote.path)?.adopted], [null, true])
assert.ok((startOf(fresh.path)?.tookMs ?? -1) >= 0)

// Choosing the project folder while the worktree is made: the start goes ahead at once, and the worktree is given back.
const skippedId = randomUUID()
const making = service.prepare(skippedId, project, "Skipped", { kind: "newest" })
const waiting = service.unlessSkipped(skippedId, making)
service.skip(skippedId)
assert.equal(await waiting, undefined)
const skipped = await making
for (let tries = 0; existsSync(skipped.path) && tries < 100; tries++) await new Promise((resolve) => setTimeout(resolve, 20))
assert.ok(!existsSync(skipped.path), "a skipped worktree is removed once it's made")
const kept = randomUUID()
const keptPath = (await service.unlessSkipped(kept, service.prepare(kept, project, "Kept", { kind: "newest" })))?.path
service.skip(kept)
assert.ok(keptPath && existsSync(keptPath), "skipping after the worktree is ready changes nothing")

// The rail's summaries: commits main doesn't have, uncommitted files, and the pull request by branch.
commit(moved.path, "thread work")
writeFileSync(join(moved.path, "scratch.txt"), "not yet\n")
const movedTip = git(moved.path, "rev-parse", "HEAD")
// This fixture counts summary-to-pullsOf evaluations, not HTTP/gh calls. The reader's five-minute
// list and minute per-PR caches are exercised with actual fake-gh calls in test-github-ref-refresh.ts.
let pullEvaluations = 0
const pulls = async (): Promise<WorktreeBranchPull[]> => {
  pullEvaluations++
  return [
    { number: 9, title: "Here", url: "https://example.test/acme/app/pull/9", branch: moved.branch, state: "merged", head: movedTip, checks: "passed" },
    { number: 7, title: "Fork", url: "https://example.test/acme/app/pull/7", branch: "patch-1", state: "open", head: "abc", checks: "running" },
  ]
}
const summaryOf = async (path: string) => (await service.summaries(pulls)).find((summary) => summary.path === path)
const squashed = await summaryOf(moved.path)
assert.deepEqual([squashed?.into, squashed?.ahead, squashed?.changes, squashed?.landing.kind, squashed?.pull?.number], ["main", 1, 1, "merged", 9],
  "a pull request merged with the branch's tip as its head has landed, though main never got the commit")
assert.equal((await summaryOf(onFork.path))?.pull?.number, 7, "a fork's pull request is found by its number")
assert.equal(pullEvaluations, 1, "unchanged repository live points share one mapping evaluation")
commit(moved.path, "after the merge")
assert.equal((await summaryOf(moved.path))?.landing.kind, "open", "a commit after the merge isn't in it")
assert.equal(pullEvaluations, 1, "a commit on a branch whose pull request is merged asks GitHub nothing new within the minute")
assert.equal((await service.summaries()).find((summary) => summary.path === moved.path)?.pull?.number, 9, "within the minute the last answer stands")
assert.equal(pullEvaluations, 1, "an unchanged-head repeat reuses the mapping; this counter is not network requests")
assert.deepEqual(["acme/app#9", "acme/app#7", "acme/app#8", "acme/other#9"].map((key) => service.heldPullState(key)), ["merged", "open", undefined, undefined],
  "what a Fin's report names is told as last read, whatever its branch, by repository and number")

// Update from main: what the start point has comes in as a merge; a conflict is left for resolving.
const upId = placed()
const up = await service.prepare(upId, project, "Update me", { kind: "newest" })
await service.attach(upId)
commit(project, "main moves")
assert.deepEqual((await service.review(up.path)).behind, { from: "main", commits: 1 }, "the review counts what the start point has that the branch lacks")
assert.deepEqual((await summaryOf(up.path))?.behind, { from: "main", commits: 1 }, "the summary counts the same, for the agent's status and the slash menu")
const upSummary = await service.summary(up.path, pulls)
assert.deepEqual([upSummary?.behind?.commits, upSummary?.startedFrom], [1, "origin/main"], "one worktree's summary says where its branch started")
assert.equal(await service.startedFrom(up.path), "origin/main")
assert.equal(await service.summary(join(project, "elsewhere")), undefined)
const beforeForget = pullEvaluations
service.forgetPulls()
await summaryOf(up.path)
assert.equal(pullEvaluations, beforeForget + 1, "an explicit invalidation adds one mapping evaluation, independent of earlier live-point changes")
assert.deepEqual(await service.update(up.path), { kind: "updated", from: "main", commits: 1 })
assert.ok(await gitRunner.succeeds(up.path, ["merge-base", "--is-ancestor", "main", "HEAD"]))
assert.deepEqual(await service.update(up.path), { kind: "current", from: "main" })
writeFileSync(join(up.path, "up.txt"), "mine\n")
git(up.path, "add", ".")
git(up.path, "commit", "-q", "-m", "mine")
writeFileSync(join(up.path, "up.txt"), "dirty\n")
await assert.rejects(service.update(up.path), /Commit or stash your changes first/)
git(up.path, "checkout", "-q", "--", "up.txt")
writeFileSync(join(project, "up.txt"), "theirs\n")
git(project, "add", ".")
git(project, "commit", "-q", "-m", "theirs")
assert.deepEqual(await service.update(up.path), { kind: "conflicts", from: "main", files: ["up.txt"] })
assert.ok(existsSync(join(git(up.path, "rev-parse", "--absolute-git-dir"), "MERGE_HEAD")), "the merge is left in progress")
await assert.rejects(service.update(up.path), /Commit or stash|Finish or abort the merge/)
git(up.path, "merge", "--abort")

// agents_start passes workspace.branch and workspace.base together. Each repository has its own
// origin/main, and the checkout starting the Fin has moved on from both of them. Their remote can't be reached, so the
// start's fetch leaves each origin/main as it is.
const suite = join(root, "suite")
const repositories = ["app", "api"].map((name) => {
  const repo = join(suite, name)
  git(root, "init", "-q", "-b", "main", repo)
  identify(repo)
  commit(repo, name)
  git(repo, "remote", "add", "origin", join(root, "unreachable.git"))
  git(repo, "update-ref", "refs/remotes/origin/main", "HEAD")
  commit(repo, "parent")
  writeFileSync(join(repo, "parent.txt"), "unfinished\n")
  return { name, repo, head: git(repo, "rev-parse", "HEAD"), base: git(repo, "rev-parse", "origin/main") }
})
const fin = (branch: string, from?: string) => ({ kind: "branch", branch, make: from === undefined ? {} : { from } } as const)
const suiteId = placed()
const checkout = await service.prepare(suiteId, suite, "Suite", fin("fin/topic", "origin/main"))
assert.deepEqual(repositories.map(({ name }) => git(join(checkout.path, name), "rev-parse", "HEAD")), repositories.map(({ base }) => base))
for (const { name, repo, head } of repositories) {
  assert.equal(git(join(checkout.path, name), "branch", "--show-current"), "fin/topic")
  assert.equal(git(repo, "rev-parse", "HEAD"), head)
  assert.equal(git(repo, "branch", "--show-current"), "main")
  assert.equal(git(repo, "status", "--porcelain"), "M parent.txt")
  assert.equal(await service.startedFrom(join(checkout.path, name)), "origin/main")
}
await service.settled()
await assert.rejects(service.prepare(placed(), suite, "Taken", fin("fin/topic", "origin/main")), /checked out/)
await assert.rejects(service.prepare(placed(), suite, "Bad name", fin("two..dots", "origin/main")), /isn't a name Git allows/)
// A move's base in a project of several repositories names a ref each one has (the refusal log's "leave base out").
await assert.rejects(service.wantBranch(placed(), suite, { branch: "fin/move", base: "origin/main" }), /This checkout has uncommitted changes/, "each repository's uncommitted changes hold it")
await assert.rejects(service.wantBranch(placed(), suite, { branch: "fin/move", base: "no-such-ref" }),
  /no-such-ref isn't a commit, branch or tag in app; a base names a ref every repository of this project has \(app, api\)|no-such-ref isn't a commit, branch or tag in api; a base names a ref every repository of this project has \(api, app\)/)
const baseAloneId = placed()
const baseAlone = await service.prepare(baseAloneId, suite, "Base alone", { kind: "from", ref: "origin/main" })
for (const { name, base } of repositories) assert.equal(git(join(baseAlone.path, name), "rev-parse", "HEAD"), base, "each repository starts at its own origin/main")
await service.abandon(baseAloneId)
await service.settled()

// worktree_move from inside a Thread's own worktree moves it onto the new branch there, in every repository.
const switchId = placed()
const switching = await service.prepare(switchId, suite, "Switch", fin("fin/first", "origin/main"))
await service.settled()
await service.attach(switchId)
commit(join(switching.path, "app"), "first-work")
assert.equal(await service.switchBranch(switchId, { branch: "fin/second", base: "origin/main" }),
  `This Thread's worktree, ${switching.path}, is on fin/second now, from origin/main in api and app. Continue here; fin/first keeps its commits.`)
for (const { name, base } of repositories) {
  assert.equal(git(join(switching.path, name), "branch", "--show-current"), "fin/second")
  assert.equal(git(join(switching.path, name), "rev-parse", "HEAD"), base)
}
assert.equal(service.threadCheckout(switchId)?.branch, "fin/second", "the Thread's record follows")
assert.ok(service.threadCheckout(switchId)?.worktrees.every((worktree) => repositories.some(({ base }) => worktree.base === base)), "each repository's base is where its new branch started")
await assert.rejects(service.switchBranch(switchId, { branch: "fin/second" }), /on fin\/second already: continue here/)
await assert.rejects(service.switchBranch(switchId, { branch: "fin/first" }), /fin\/first already exists in api/)
await assert.rejects(service.switchBranch(switchId, { branch: "fin/third", base: "nope" }), /nope isn't a commit, branch or tag in api; a base names a ref every repository of this project has \(api, app\)/)
writeFileSync(join(switching.path, "app", "app.txt"), "changed\n")
await assert.rejects(service.switchBranch(switchId, { branch: "fin/third" }), /app has uncommitted changes, which would ride onto fin\/third\. Commit them on fin\/second first/)
git(join(switching.path, "app"), "checkout", "--", "app.txt")
const switchApp = join(switching.path, "app")
const switchApi = join(switching.path, "api")
const local = join(switchApp, "first-work.txt")
const exclude = join(suite, "app", ".git", "info", "exclude")
writeFileSync(exclude, "first-work.txt\n")
const collisionMove = (branch: string) => service.switchBranch(switchId, { branch, base: "fin/first" })
writeFileSync(local, "local")
assert.equal(git(switchApp, "status", "--porcelain"), "")
await assert.rejects(collisionMove("ignored-file"))
assert.equal(readFileSync(local, "utf8"), "local")
assert.equal(git(switchApi, "branch", "--show-current"), "fin/second")
assert.equal(service.threadCheckout(switchId)?.branch, "fin/second")
rmSync(local)
mkdirSync(local)
writeFileSync(join(local, "child"), "nested")
await assert.rejects(collisionMove("ignored-dir"))
assert.equal(readFileSync(join(local, "child"), "utf8"), "nested")
rmSync(local, { recursive: true })
if (process.platform !== "win32") {
  symlinkSync("missing", local)
  await assert.rejects(collisionMove("ignored-link"))
  assert.equal(readlinkSync(local), "missing")
  rmSync(local)
}
writeFileSync(join(switchApp, "First-work.txt"), "alias")
if (existsSync(local)) {
  await assert.rejects(collisionMove("ignored-case"))
  assert.equal(readFileSync(local, "utf8"), "alias")
}
rmSync(join(switchApp, "First-work.txt"))
writeFileSync(exclude, "")
writeFileSync(local, "untracked")
await assert.rejects(collisionMove("untracked-file"))
assert.equal(readFileSync(local, "utf8"), "untracked")
git(switchApp, "add", "first-work.txt")
writeFileSync(local, "unstaged")
await assert.rejects(collisionMove("staged-file"), /uncommitted changes/)
assert.equal(git(switchApp, "show", ":first-work.txt"), "untracked")
assert.equal(readFileSync(local, "utf8"), "unstaged")
git(switchApp, "reset", "--", "first-work.txt")
rmSync(local)
// app refuses fin/fourth only at the switch (a branch fin/fourth/x holds its name as a folder): api, switched first,
// goes back to fin/second and keeps the new branch for recovery.
git(join(switching.path, "app"), "branch", "fin/fourth/x")
await assert.rejects(service.switchBranch(switchId, { branch: "fin/fourth" }))
for (const { name } of repositories) assert.equal(git(join(switching.path, name), "branch", "--show-current"), "fin/second", `${name} is back on its branch`)
assert.equal(git(switchApi, "rev-parse", "fin/fourth"), git(switchApi, "rev-parse", "fin/second"))
assert.equal(service.threadCheckout(switchId)?.branch, "fin/second", "the Thread's record didn't move")

// A checkout can gain ignored files between the forward switch and a later member's failure.
commit(switchApi, "return")
const original = git(switchApi, "rev-parse", "HEAD")
const returning = join(switchApi, "return.txt")
writeFileSync(join(suite, "api", ".git", "info", "exclude"), "return.txt\n")
const output = gitRunner.output.bind(gitRunner)
// A failed switch can have moved HEAD, or changed the index without moving HEAD.
const hooks = join(root, "hooks")
mkdirSync(hooks)
writeFileSync(join(hooks, "post-checkout"), "#!/bin/sh\nexit 1\n", { mode: 0o755 })
git(switchApi, "config", "core.hooksPath", hooks)
try {
  await assert.rejects(collisionMove("hook-failed"), (error: Error) => {
    assert.ok(error.message.includes(switchApi))
    assert.ok(error.message.includes(original))
    assert.ok(error.message.includes("hook-failed"))
    assert.ok(error.message.includes(git(switchApi, "rev-parse", "HEAD")))
    return true
  })
} finally {
  git(switchApi, "config", "--unset", "core.hooksPath")
}
assert.equal(git(switchApi, "branch", "--show-current"), "hook-failed")
assert.equal(existsSync(returning), false)
git(switchApi, "switch", "fin/second")
git(switchApi, "branch", "collision/sub")
await assert.rejects(collisionMove("collision"), (error: Error) => {
  assert.ok(error.message.includes(switchApi))
  assert.ok(error.message.includes(original))
  assert.match(error.message, /staged/)
  return true
})
assert.equal(git(switchApi, "branch", "--show-current"), "fin/second")
assert.equal(git(switchApi, "status", "--porcelain"), "D  return.txt")
git(switchApi, "restore", "--source=HEAD", "--staged", "--worktree", "return.txt")

for (const owner of ["other-owner", "(detached)"]) {
  git(switchApi, "switch", "-c", owner)
  await assert.rejects(collisionMove("wrong-owner"), (error: Error) => error.message.includes(owner))
  assert.equal(git(switchApi, "branch", "--show-current"), owner)
  git(switchApi, "switch", "fin/second")
}
const savedApi = join(root, "saved-api")
renameSync(switchApi, savedApi)
try {
  git(root, "clone", "-q", "--branch", "fin/second", join(suite, "api"), switchApi)
  await assert.rejects(collisionMove("wrong-clone"), /checkout changed/)
  assert.equal(git(switchApi, "branch", "--show-current"), "fin/second")
} finally {
  rmSync(switchApi, { recursive: true, force: true })
  renameSync(savedApi, switchApi)
}

// Stage exactly the next switch's contents. Git alone would silently consume the staged change.
for (const phase of ["forward", "rollback", "persist"]) {
  const during = mock.method(gitRunner, "output", async (cwd: string, args: readonly string[], background?: boolean) => {
    if (args[0] !== "switch" || !args.includes("-c")) return output(cwd, args, background)
    if (cwd === switchApp && phase === "rollback") {
      git(switchApi, "restore", "--source=fin/second", "--staged", "--worktree", "return.txt")
      throw new Error("later member refused")
    }
    const result = await output(cwd, args, background)
    if (cwd === switchApi && phase === "forward")
      git(switchApp, "restore", "--source=fin/first", "--staged", "--worktree", "first-work.txt")
    if (cwd === switchApp && phase === "persist")
      git(switchApi, "restore", "--source=fin/second", "--staged", "--worktree", "return.txt")
    return result
  })
  try {
    await assert.rejects(collisionMove(phase), /staged/)
  } finally {
    during.mock.restore()
  }
  assert.equal(service.threadCheckout(switchId)?.branch, "fin/second")
  assert.equal(git(switchApp, "branch", "--show-current"), "fin/second")
  if (phase === "forward") {
    assert.equal(git(switchApp, "show", ":first-work.txt"), "first-work")
    git(switchApp, "restore", "--staged", "--worktree", "first-work.txt")
  } else {
    assert.equal(git(switchApi, "show", ":return.txt"), "return")
    git(switchApi, "restore", "--staged", "--worktree", "return.txt")
    git(switchApi, "switch", "fin/second")
  }
}
for (const branch of ["attached", "detached", "advanced"]) {
  if (branch === "detached") git(switchApi, "switch", "--detach", original)
  const fail = mock.method(gitRunner, "output", async (cwd: string, args: readonly string[], background?: boolean) => {
    if (cwd === switchApp && args[0] === "switch") {
      if (branch === "advanced") commit(switchApi, "concurrent")
      else writeFileSync(returning, "local")
      throw new Error("second repository refused")
    }
    return output(cwd, args, background)
  })
  try {
    await assert.rejects(collisionMove(branch), (error: Error) => {
      assert.match(error.message, /second repository refused/)
      assert.ok(error.message.includes(`Kept ${branch} in ${switchApi}`))
      assert.ok(error.message.includes(`returning to ${branch === "detached" ? original : "fin/second"}`))
      return true
    })
  } finally {
    fail.mock.restore()
  }
  if (branch === "advanced") {
    assert.equal(git(switchApi, "show", "advanced:concurrent.txt"), "concurrent")
  } else {
    assert.equal(readFileSync(returning, "utf8"), "local")
    assert.equal(git(switchApi, "branch", "--show-current"), branch)
    rmSync(returning)
  }
  assert.equal(git(switchApi, "rev-parse", "fin/second"), original)
  git(switchApi, "switch", "fin/second")
}
await service.abandon(switchId)
await service.settled()

// The folder name collides with fin/topic. A different branch still gets its own checkout.
const implicitId = placed()
const implicit = await service.prepare(implicitId, suite, "Default", fin("fin-topic"))
assert.equal(implicit.path, `${checkout.path}-2`)
for (const { name, head } of repositories) assert.equal(git(join(implicit.path, name), "rev-parse", "HEAD"), head)
await service.abandon(implicitId)
await service.abandon(suiteId)
await service.settled()

const app = join(suite, "app")
const api = join(suite, "api")
git(app, "tag", "invalid-base", "HEAD:parent.txt")
git(api, "tag", "invalid-base", "HEAD")
await assert.rejects(service.prepare(placed(), suite, "Blob", fin("fin/blob", "invalid-base")), /invalid-base.*app.*Choose/)
assert.equal(git(api, "branch", "--list", "fin/blob"), "")
git(app, "update-ref", "-d", "refs/remotes/origin/main")
git(api, "update-ref", "refs/remotes/origin/existing", "HEAD")
const projectState = () => repositories.map(({ repo }) => [git(repo, "show-ref"), git(repo, "worktree", "list", "--porcelain")])
const untouched = projectState()
for (const branch of ["fin/missing", "origin/existing"]) {
  const id = placed()
  await assert.rejects(service.prepare(id, suite, "Missing", fin(branch, "origin/main")), /origin\/main.*app.*Choose/)
  assert.equal(existsSync(join(root, "worktrees", "receipts", `${id}.json`)), false)
}
assert.deepEqual(projectState(), untouched, "an absent base leaves even a remote-only branch and the spares alone")

// Adopting origin/existing would also check out app's unrelated local branch of the shorter name.
git(app, "branch", "existing")
const collision = projectState()
await assert.rejects(service.prepare(placed(), suite, "Collision", fin("origin/existing", "main")), /existing.*app.*another/)
assert.deepEqual(projectState(), collision)
git(app, "branch", "-d", "existing")

// Only the repository making the branch needs the base. Giving it back keeps the adopted branch.
git(app, "branch", "fin/mixed")
const mixedId = placed()
const mixed = await service.prepare(mixedId, suite, "Mixed", fin("fin/mixed", "origin/main"))
assert.equal(mixed.spare, true)
assert.equal(git(join(mixed.path, "app"), "rev-parse", "HEAD"), git(app, "rev-parse", "main"))
assert.equal(git(join(mixed.path, "api"), "rev-parse", "HEAD"), git(api, "rev-parse", "origin/main"))
await service.abandon(mixedId)
assert.equal(git(app, "rev-parse", "fin/mixed"), git(app, "rev-parse", "main"))
assert.equal(git(api, "branch", "--list", "fin/mixed"), "")
await service.settled()

const remoteId = placed()
const remote = await service.prepare(remoteId, suite, "Adopt remote", fin("origin/existing", "main"))
assert.equal(remote.branch, "existing")
assert.equal(git(api, "rev-parse", "--abbrev-ref", "existing@{upstream}"), "origin/existing")
await service.abandon(remoteId)
assert.equal(git(app, "branch", "--list", "existing"), "")
await service.settled()

// The tip says the branch's state in words.
const opened = { path: "/w", into: "main", ahead: 3, changes: 2, landing: { kind: "open", into: "main", commits: 3 }, pull: null, behind: null } satisfies WorktreeSummary
const worktree = { path: "/w", thread: ThreadIdSchema.parse(randomUUID()), repoRoot: "/r", project: "/r", branch: "mako/x", base: "abc", createdAt: 0, start: { from: "main", adopted: false, tookMs: 400, copied: 0, spare: true } }
assert.deepEqual(worktreeTip(worktree, opened), ["On mako/x from main", "3 commits not in main · 2 files not committed"])
assert.deepEqual(worktreeTip(worktree, { ...opened, ahead: 0, landing: { kind: "empty" } }), ["On mako/x from main", "2 files not committed yet"])
assert.deepEqual(worktreeTip(worktree, { ...opened, changes: 0, pull: { number: 4, title: "", url: "", branch: "mako/x", state: "open", head: "", checks: "failed" } }), ["On mako/x from main", "3 commits not in main", "#4 open · checks failed"])

// Since main offers one landing action, and it follows the branch.
const facts = { commits: 3, changed: false, operation: false, landed: false, pullOpen: false, last: undefined }
assert.deepEqual(landState(facts), { kind: "commits", main: "merge" }, "merging is the first way to land")
assert.deepEqual(landState({ ...facts, last: "pull" }), { kind: "commits", main: "pull" }, "the way this project used last leads")
assert.deepEqual(landState({ ...facts, changed: true }), { kind: "busy" }, "changes not committed come first")
assert.deepEqual(landState({ ...facts, operation: true, pullOpen: true }), { kind: "busy" }, "a merge under way comes before anything else")
assert.deepEqual(landState({ ...facts, changed: true, pullOpen: true }), { kind: "pull" }, "an open pull request stays viewable while work goes on")
assert.deepEqual(landState({ ...facts, pullOpen: true, landed: true }), { kind: "landed" }, "landed wins over a pull request left open")
assert.deepEqual(landState({ ...facts, landed: true, changed: true }), { kind: "busy" }, "a landed branch with new edits isn't done")
assert.deepEqual(landState({ ...facts, commits: 0 }), { kind: "nothing" })
assert.equal(readLandWith("pull"), "pull")
assert.equal(readLandWith("rebase"), undefined)

// A removal's toast says what stays.
assert.equal(removedNote("mako/fix-login", { kind: "merged", into: "main" }), "mako/fix-login is in main, and its branch is kept")
assert.equal(removedNote("mako/fix-login", { kind: "open", into: "main", commits: 3 }), "Its 3 commits stay on mako/fix-login")
assert.equal(removedNote("mako/fix-login", { kind: "open", into: "main", commits: 1 }), "Its commit stays on mako/fix-login")
assert.equal(removedNote("mako/fix-login", { kind: "open", into: "main", commits: 2 }, { into: "main", landing: { kind: "merged", into: "main" } }), "mako/fix-login is in main, and its branch is kept", "a pull request merged at its tip counts")
assert.equal(removedNote("mako/x", { kind: "empty" }), "Nothing was committed there; mako/x is kept")
assert.equal(landedFor({ kind: "empty" }, undefined), true, "nothing committed is nothing to lose")
assert.equal(landedFor({ kind: "open", into: "main", commits: 2 }, undefined), false)
assert.equal(landedFor({ kind: "open", into: "main", commits: 2 }, { landing: { kind: "merged", into: "main" } }), true)
assert.equal(landedFor({ kind: "unknown" }, { landing: { kind: "open", into: "main", commits: 1 } }), false)

// Settings lists a Thread's checkout once: a project folder's worktree of each repository is one row, and it goes whole.
const detail = (path: string, repoRoot: string, project: string, landing: WorktreeDetail["landing"], more: Partial<WorktreeDetail> = {}): WorktreeDetail =>
  ({ path, repoRoot, project, branch: "mako/x", base: "b", createdAt: 10, thread: null, changes: 0, held: null, landing, users: [], bytes: 100, ...more })
const [suiteRow, soloRow, ...noMore] = worktreeCheckouts([
  detail("/w/suite-1/x/api", "/p/suite/api", "/p/suite", { kind: "merged", into: "main" }, { createdAt: 30 }),
  detail("/w/shop-2/y", "/p/shop", "/p/shop/web", { kind: "open", into: "main", commits: 2 }, { createdAt: 20 }),
  detail("/w/suite-1/x/app", "/p/suite/app", "/p/suite", { kind: "empty" }, { createdAt: 25, changes: 2, users: ["a shell"], bytes: null }),
])
assert.equal(noMore.length, 0)
assert.deepEqual(suiteRow && { path: suiteRow.path, repositories: suiteRow.worktrees.map((worktree) => worktree.repoRoot), createdAt: suiteRow.createdAt, changes: suiteRow.changes, users: suiteRow.users, bytes: suiteRow.bytes, landing: suiteRow.landing },
  { path: "/w/suite-1/x", repositories: ["/p/suite/api", "/p/suite/app"], createdAt: 25, changes: 2, users: ["a shell"], bytes: 100, landing: { kind: "merged", into: "main" } }, "one row for the checkout, newest first, its worktrees' counts together")
assert.equal(soloRow?.path, "/w/shop-2/y", "a worktree of one repository started in a subfolder is a row of its own")
assert.equal(removable(suiteRow!), false, "anything running in any of its repositories keeps it")
const [twoOpen] = worktreeCheckouts([
  detail("/w/s/x/api", "/p/s/api", "/p/s", { kind: "open", into: "main", commits: 1 }),
  detail("/w/s/x/app", "/p/s/app", "/p/s", { kind: "unknown" }),
  detail("/w/s/x/web", "/p/s/web", "/p/s", { kind: "open", into: "trunk", commits: 2 }),
])
assert.deepEqual(twoOpen?.landing, { kind: "open", into: "main", commits: 3 }, "unmerged anywhere is unmerged")
const [oneUnknown] = worktreeCheckouts([detail("/w/s/x/api", "/p/s/api", "/p/s", { kind: "merged", into: "main" }), detail("/w/s/x/app", "/p/s/app", "/p/s", { kind: "unknown" })])
assert.equal(oneUnknown && removable(oneUnknown), false, "a repository Git can't tell about keeps the checkout")
const [allEmpty] = worktreeCheckouts([detail("/w/s/x/api", "/p/s/api", "/p/s", { kind: "empty" }), detail("/w/s/x/app", "/p/s/app", "/p/s", { kind: "empty" })])
assert.equal(allEmpty && removable(allEmpty), true)

threads.close()
rmSync(root, { recursive: true, force: true })
console.log("worktree start points: ok")
