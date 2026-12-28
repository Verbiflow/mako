import "./lib/scratch-git.mjs"
import { mock } from "node:test"
import { createHook } from "node:async_hooks"
import { atOnce, inSlices } from "@mako/sessions/slices"
import { summaryRows, summaryTips, summaryChanges } from "@mako/host/workspaces/worktree-summary-rows"
import { childBackend } from "@mako/host/workspaces/watch-backend"
import { Git } from "@mako/git"
import { HostJobs } from "@mako/host/base/host-jobs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import fs from "node:fs"
import fsPromises, { rm } from "node:fs/promises"
import { syncBuiltinESMExports } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { DatabaseSync, StatementSync } from "node:sqlite"
import type { Actor } from "@mako/host/contracts/thread-identity"
import type { Prepared } from "@mako/host/workspaces/thread-processes"
import { inputsDigest, mirroredProject, projectRecipe, projectRoot, readProjectRecipe, recipePath, RecipeSchema, RECIPE_PATH, type Recipe } from "@mako/host/workspaces/thread-recipe"
import { RecipeApprovals } from "@mako/host/workspaces/recipe-approvals"
import type { RecipeApproved } from "@mako/host/contracts/preferences"
import { checkoutStatuses } from "@mako/host/git/checkout-status"
import { projectRepositories } from "@mako/host/git/repository-discovery"
import { ThreadStore } from "@mako/host/threads/store"
import { worktreeCheckout, worktreeSlug, type WorktreeBranchPull, type WorktreeSummary } from "@mako/host/contracts/thread-worktrees"
import { openWorkspaces } from "@mako/host/workspaces"
import { ThreadWorktreeService, type CheckoutConversations } from "@mako/host/workspaces/thread-worktrees"
import { WorktreeSpares } from "@mako/host/workspaces/worktree-spares"
import { bringFiles, carryOutputs, carryReport, type CheckoutSetup, holdsCredentials, LINKED_MARK, linkedCarry, linkReach, outputNames, throughLinks } from "@mako/host/workspaces/worktree-carry"

// Comparison observes every field and row order, including in-place changes; work yields while a large pass is made.
{
  const row = (path: string): WorktreeSummary => ({ path, into: "main", ahead: 0, changes: 0, landing: { kind: "empty" }, pull: null, behind: null })
  const rows = [row("/one"), row("/two")]
  const first = atOnce(summaryRows(rows, undefined))
  assert.equal(first.changed, true)
  assert.equal(atOnce(summaryRows(rows, first.said)).changed, false)
  rows[0]!.changes = 1
  assert.equal(atOnce(summaryRows(rows, first.said)).changed, true, "an in-place update is still seen")
  const moved = atOnce(summaryRows(rows, undefined))
  assert.equal(atOnce(summaryRows([...rows].reverse(), moved.said)).changed, true, "order counts")
  assert.equal(atOnce(summaryRows(rows.slice(1), moved.said)).changed, true, "removal counts")
  const future = { ...row("/future"), futureField: "one" }
  const before = atOnce(summaryRows([future], undefined))
  future.futureField = "two"
  assert.equal(atOnce(summaryRows([future], before.said)).changed, true, "an unfamiliar field is never skipped")
  assert.deepEqual(atOnce(summaryTips("abc main\ndef branch name\ninvalid\n")), new Map([["main", "abc"], ["branch name", "def"]]))
  for (const status of ["", "one", "one\ntwo", "one\n", "\n"]) assert.equal(atOnce(summaryChanges(status)), status ? status.split("\n").length : 0)
  let made = 0, seen = -1
  const many = Array.from({ length: 20 }, (_, n) => ({ ...row(`/yield-${n}`), toJSON() {
    const until = performance.now() + 1
    while (performance.now() < until) { /* Make this row use the controlled slice budget, whatever the runner's speed. */ }
    made++
    return row(`/yield-${n}`)
  } }))
  const otherWork = new Promise<void>((resolve) => setImmediate(() => { seen = made; resolve() }))
  await inSlices(summaryRows(many, undefined), 1)
  await otherWork
  assert.ok(seen > 0 && seen < many.length, `another loop turn ran between rows (${seen}/${many.length})`)
}

async function unchangedSummaryPassBudget() {
  const count = 96, folder = realpathSync(mkdtempSync(join(tmpdir(), "mako-summary-budget-")))
  const common = join(folder, "repo"), hash = "1".repeat(40)
  const store = new ThreadStore(join(folder, "threads.sqlite"))
  const runner = new Git(), controls: { mock: { restore(): void } }[] = []
  let rawReads = 0, canonicalReads = 0, statuses = 0, service: ThreadWorktreeService | undefined
  try {
    mkdirSync(join(common, ".git"), { recursive: true }); writeFileSync(join(common, ".git", "HEAD"), "ref: refs/heads/main\n")
    const threads = []
    for (let n = 0; n < count; n++) {
      const path = join(folder, `worktree-${n}`), gitDir = join(common, ".git", "worktrees", String(n))
      mkdirSync(path); mkdirSync(gitDir, { recursive: true }); writeFileSync(join(path, ".git"), `gitdir: ${gitDir}\n`)
      writeFileSync(join(gitDir, "HEAD"), `ref: refs/heads/mako/row-${n}\n`); writeFileSync(join(gitDir, "index"), "")
      const placed = store.registerJournal({ conversationId: randomUUID(), createdAt: n, bindings: [], harness: "codex" }, { kind: "service", name: "migration" })
      threads.push(placed.thread)
      store.attachWorktree({ path, thread: placed.thread, repoRoot: common, project: common, branch: `mako/row-${n}`, base: hash })
    }
    const refs = [`${hash} main`, ...threads.map((_, n) => `${hash} mako/row-${n}`)].join("\n")
    const read = async (_cwd: string, args: readonly string[]) => {
      if (args[0] === "for-each-ref") return refs
      if (args[0] === "symbolic-ref") return "main"
      if (args[0] === "status") { statuses++; return "" }
      if (args[0] === "rev-list") return "0"
      if (args[0] === "config") return ""
      return hash
    }
    controls.push(mock.method(runner, "readOutput", read), mock.method(runner, "idleOutput", read))
    service = new ThreadWorktreeService({ git: runner, root: join(folder, "worktrees"), threads: store, watch: async () => ({ unsubscribe: async () => {} }) })
    const before = await service.summaries()
    assert.equal(before.length, count)
    store.renameThread({ operationId: randomUUID(), thread: threads[0]!, title: "unrelated title", actor: store.person() })
    // Each raw worktree row read costs a controlled 1 ms. Resolving its Thread through the normal cache remains
    // part of the measured pass: a local commit can change an alias, so it cannot be skipped with the row inputs.
    const all = StatementSync.prototype.all
    controls.push(mock.method(StatementSync.prototype, "all", function (this: StatementSync, ...args: Parameters<typeof all>) {
      const rows = all.apply(this, args)
      if (this.sourceSQL.includes("FROM thread_worktrees WHERE device_id")) {
        for (let n = 0; n < rows.length; n++) {
          rawReads++
          const cpu = process.threadCpuUsage()
          while (true) { const used = process.threadCpuUsage(cpu); if (used.user + used.system >= 1_000) break }
        }
      }
      return rows
    }))
    const get = StatementSync.prototype.get
    controls.push(mock.method(StatementSync.prototype, "get", function (this: StatementSync, ...args: Parameters<typeof get>) {
      if (this.sourceSQL.includes("FROM threads WHERE id")) canonicalReads++
      return get.apply(this, args)
    }))
    statuses = 0
    let maxCpuMs = 0
    const stack: NodeJS.CpuUsage[] = []
    const sample = () => { const started = stack.at(-1); if (started) { const used = process.threadCpuUsage(started); maxCpuMs = Math.max(maxCpuMs, (used.user + used.system) / 1_000) } }
    const hook = createHook({ before: () => { stack.push(process.threadCpuUsage()) }, after: () => { sample(); stack.pop() } })
    hook.enable()
    // Each worktree's own files the pass reads: its `.git`, its `HEAD`, and the `.git` a repository's shared folder is
    // found from, which is read synchronously, on the host's thread.
    const fileReads = mock.method(fsPromises, "readFile")
    const sharedLookups = mock.method(fs, "statSync")
    controls.push(fileReads, sharedLookups)
    syncBuiltinESMExports()
    let after: WorktreeSummary[]
    try {
      after = await new Promise<WorktreeSummary[]>((resolve, reject) => setImmediate(() => { void service!.summaries().then(resolve, reject) }))
      sample()
    } finally { hook.disable() }
    const reads = (calls: readonly { arguments: readonly unknown[] }[], end: string) => calls.filter((call) => String(call.arguments[0]).endsWith(end)).length
    const dotGit = reads(fileReads.mock.calls, "/.git"), head = reads(fileReads.mock.calls, "/HEAD"), shared = reads(sharedLookups.mock.calls, "/.git")
    console.log(`unchanged summaries of ${count} worktrees: raw rows ${rawReads}, canonical DB reads ${canonicalReads}, statuses ${statuses}, max callback CPU ${maxCpuMs.toFixed(2)} ms, .git reads ${dotGit}, HEAD reads ${head}, shared-folder lookups ${shared}`)
    // The main checkout's own HEAD is read too, for where its worktrees land.
    assert.ok(dotGit <= count && head <= count + 2, `a pass reads each worktree's .git and HEAD once (${dotGit} and ${head} of ${count} worktrees)`)
    assert.ok(shared <= 2, `a pass finds each repository's shared folder once, not once a worktree (${shared})`)
    assert.deepEqual(after, before)
    assert.equal(rawReads, 0, "an unrelated commit does not reread unchanged worktree rows")
    assert.ok(canonicalReads <= count, "Thread resolution reuses its cache within the pass")
    assert.equal(statuses, 0, "unchanged rows reuse their held status")
    assert.ok(maxCpuMs < 50, `an unchanged pass held its thread for ${maxCpuMs.toFixed(1)} ms CPU, not below 50 ms`)
    // The list stands on what it was read from: asked again, it looks at the folders its worktrees sit in, not at each.
    await service.list()
    const stats = mock.method(fsPromises, "stat")
    controls.push(stats)
    syncBuiltinESMExports()
    assert.equal((await service.list()).worktrees.length, count)
    assert.ok(stats.mock.callCount() <= 3, `an unchanged list looks at the folders it stands on (${stats.mock.callCount()} stats for ${count} worktrees)`)
    // A worktree deleted outside Mako moves its folder's stamp, and the next list forgets it.
    rmSync(join(folder, "worktree-0"), { recursive: true })
    assert.equal((await service.list()).worktrees.length, count - 1, "a worktree deleted outside Mako is gone from the next list")
  } finally {
    for (const control of controls.reverse()) control.mock.restore()
    syncBuiltinESMExports()
    await service?.closeSummaries(); await runner.close(); store.close(); rmSync(folder, { recursive: true, force: true })
  }
}

await unchangedSummaryPassBudget()

const gitRunner = new Git()

/**
 * A Thread's worktree against a real repository: where it goes, what the
 * project's recipe has it take from the main checkout, that a repeated or
 * interrupted start finds the first one, and what removal refuses.
 */

const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-worktrees-")))
const migration: Actor = { kind: "service", name: "migration" }

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
}

function repository(name: string, commit = true): string {
  const path = join(root, name)
  mkdirSync(join(path, "web"), { recursive: true })
  git(path, "init", "-q", "-b", "main")
  git(path, "config", "user.email", "test@example.invalid")
  git(path, "config", "user.name", "Test")
  writeFileSync(join(path, ".gitignore"), "node_modules/\ndist/\n.env\n.env.*\n.venv/\n")
  writeFileSync(join(path, "web", "index.ts"), "export {}\n")
  // Past Git's threshold, so the checkout runs its parallel workers.
  mkdirSync(join(path, "web", "generated"))
  for (let n = 0; n < 150; n += 1) writeFileSync(join(path, "web", "generated", `part-${n}.ts`), `export const part = ${n}\n`)
  writeFileSync(join(path, ".env"), "API=1\n")
  writeFileSync(join(path, ".env.local"), "LOCAL=1\n")
  mkdirSync(join(path, "node_modules", "left-pad"), { recursive: true })
  writeFileSync(join(path, "node_modules", "left-pad", "index.js"), "module.exports = 1\n")
  mkdirSync(join(path, "web", "node_modules", "tiny"), { recursive: true })
  writeFileSync(join(path, "web", "node_modules", "tiny", "index.js"), "module.exports = 2\n")
  mkdirSync(join(path, "dist"))
  writeFileSync(join(path, "dist", "app.js"), "\n")
  if (commit) {
    git(path, "add", ".")
    git(path, "commit", "-q", "-m", "first")
  }
  return path
}

const busy = new Map<string, string[]>()
const working = new Map<string, string[]>()
const threads = new ThreadStore(join(root, "threads.sqlite"))
// This suite proves cloned outputs and inherited install records; package-link
// defaults are exercised separately by test-package-links.
const INSTALL = { command: "npm install", inputs: ["package-lock.json"], outputs: ["**/node_modules"], link: false }
let recipe: Recipe | undefined = RecipeSchema.parse({ carry: [".env", ".env.*"], prepare: [INSTALL] })
const records = new Map<string, Prepared>()
const setup: CheckoutSetup = {
  recipe: async () => recipe,
  prepared: async (checkout) => records.get(checkout) ?? { done: {} },
  savePrepared: async (checkout, prepared) => {
    records.set(checkout, prepared)
  },
}
const service = (conversations?: CheckoutConversations) => new ThreadWorktreeService({ git: gitRunner, root: join(root, "worktrees"), threads, inUse: async (path) => busy.get(path) ?? [], working: async (path) => working.get(path) ?? [], setup, conversations })
let holding: string[] = []
let stays: string[] = []
const asked: string[] = []
const leftFor: [from: string, to: string][] = []
const leaving = service({
  holding: async (folder) => {
    asked.push(folder)
    return holding
  },
  leave: async (from, to) => {
    leftFor.push([from, to])
    return stays
  },
})

function started(conversationId: string) {
  return threads.registerJournal({ conversationId, createdAt: Date.now(), bindings: [], harness: "codex" }, migration)
}

assert.equal(worktreeSlug("Fix the login redirect please"), "fix-login-redirect")
assert.equal(worktreeSlug("Can you make the checkout page load faster on mobile"), "make-checkout-page-load")
assert.equal(worktreeSlug("¿Qué?"), "que")
assert.equal(worktreeSlug(""), "thread")

const shop = repository("shop")
const worktrees = service()

// Started from a subfolder, the conversation runs in the same subfolder of the worktree.
const first = randomUUID()
const [prepared, again] = await Promise.all([
  worktrees.prepare(first, join(shop, "web"), "Fix the login redirect"),
  worktrees.prepare(first, join(shop, "web"), "Fix the login redirect"),
])
assert.deepEqual(again, prepared, "two starts of one conversation make one worktree")
assert.equal(prepared.branch, "mako/fix-login-redirect")
assert.equal(prepared.cwd, join(prepared.path, "web"))
assert.match(prepared.path, /\/worktrees\/shop-[0-9a-f]{8}\/fix-login-redirect$/)
assert.equal(git(prepared.path, "rev-parse", "--abbrev-ref", "HEAD"), "mako/fix-login-redirect")
assert.equal(git(prepared.path, "rev-parse", "HEAD"), git(shop, "rev-parse", "HEAD"), "it starts from the checkout's commit")
assert.equal(git(prepared.path, "ls-files").split("\n").length, git(shop, "ls-files").split("\n").length, "every tracked file is checked out")
assert.equal(git(prepared.path, "status", "--porcelain"), "", "a parallel checkout leaves a clean worktree")
assert.equal(readFileSync(join(prepared.path, "web", "generated", "part-149.ts"), "utf8"), "export const part = 149\n")

// What the recipe's carry names comes along before the agent starts, then its install step's outputs as clones, at any depth; nothing else does.
assert.equal(prepared.copied, 2)
assert.equal(prepared.spare, false, "the project's first worktree has no spare to take")
assert.equal(readFileSync(join(prepared.path, ".env"), "utf8"), "API=1\n")
assert.equal(readFileSync(join(prepared.path, ".env.local"), "utf8"), "LOCAL=1\n")
const outputs = await worktrees.outputs(first)
const noLock = await inputsDigest(gitRunner, shop, ["package-lock.json"])
if (process.platform === "darwin") {
  assert.deepEqual(outputs, { carried: [{ command: "npm install", inputs: ["package-lock.json"], digest: noLock, entries: ["node_modules", "web/node_modules"] }], skipped: [] })
  assert.equal(readFileSync(join(prepared.path, "node_modules", "left-pad", "index.js"), "utf8"), "module.exports = 1\n")
  assert.equal(readFileSync(join(prepared.path, "web", "node_modules", "tiny", "index.js"), "utf8"), "module.exports = 2\n")
} else {
  assert.ok(outputs?.carried.length || outputs?.skipped.length, "Linux clones them where the volume shares blocks and says why not elsewhere")
}
assert.equal(existsSync(join(prepared.path, "dist")), false)
assert.equal(records.has(prepared.path), false, "the main checkout has no record of the step passing, so it still runs once here to catch up")
assert.equal(git(prepared.path, "status", "--porcelain"), "", "what came along is all ignored")

// Another Thread with the same words gets the next free name.
const second = randomUUID()
const other = await worktrees.prepare(second, shop, "fix the login redirect")
assert.equal(other.branch, "mako/fix-login-redirect-2")
assert.equal(other.cwd, other.path)

// Recorded against the Thread its conversation joined, once it has one.
const placed = started(first)
await worktrees.attach(first)
assert.deepEqual(threads.worktrees().map(({ path, thread, branch, repoRoot }) => ({ path, thread, branch, repoRoot })), [
  { path: prepared.path, thread: placed.thread, branch: prepared.branch, repoRoot: shop },
])

// The strip counts the Thread's own commits, from the commit it started at.
assert.equal(await worktrees.ahead(prepared.path), 0)
writeFileSync(join(prepared.path, "notes.md"), "thread notes\n")
git(prepared.path, "add", "notes.md")
git(prepared.path, "commit", "-q", "-m", "thread work")
assert.equal(await worktrees.ahead(prepared.path), 1)
assert.equal(await worktrees.ahead(shop), undefined, "the main checkout isn't a Thread worktree")

// A start that finished before the host stopped is attached by the next list.
started(second)
const listed = await worktrees.list()
assert.deepEqual(listed.worktrees.map((worktree) => worktree.path).sort(), [prepared.path, other.path].sort())

// Cleanup reads what decides whether each worktree can go.
const detail = async (path: string) => (await worktrees.inventory()).worktrees.find((worktree) => worktree.path === path)
assert.deepEqual((await detail(prepared.path))?.landing, { kind: "open", into: "main", commits: 1 })
assert.deepEqual((await detail(other.path))?.landing, { kind: "empty" })
// The list is drawn from what's held and read behind its answer, sizes too: the next list has them.
await worktrees.settled()
assert.deepEqual([(await detail(other.path))?.changes, (await detail(other.path))?.refreshing], [0, undefined])
writeFileSync(join(other.path, "scratch.txt"), "x\n")
// What decides a removal is read as it's asked, whatever the list holds.
assert.match((await worktrees.removal(other.path)).held ?? "", /has changes that aren't committed/)
// A tool's write there is the list's signal: listed as being read again, then with what was read.
worktrees.wrote([join(other.path, "scratch.txt")])
assert.equal((await detail(other.path))?.refreshing, true, "a worktree whose files changed is listed as being read again")
await worktrees.settled()
const dirty = await detail(other.path)
assert.deepEqual([dirty?.changes, dirty?.refreshing], [1, undefined])
assert.ok((dirty?.bytes ?? 0) > 0, "its own files are measured")
rmSync(join(other.path, "scratch.txt"))
busy.set(other.path, ["“Other”"])
assert.deepEqual((await detail(other.path))?.users, ["“Other”"])
busy.delete(other.path)
// A squash merge leaves none of the branch's commits on main; its work landed all the same.
git(shop, "merge", "-q", "--squash", "mako/fix-login-redirect")
git(shop, "commit", "-q", "-m", "squashed")
assert.deepEqual((await detail(prepared.path))?.landing, { kind: "merged", into: "main" })

// Cut short between `git worktree add` and the copy: the next start finishes it.
const third = randomUUID()
const interrupted = await worktrees.prepare(third, shop, "tidy settings")
rmSync(join(interrupted.path, ".env"))
const receipt = join(root, "worktrees", "receipts", `${third}.json`)
writeFileSync(receipt, JSON.stringify({ ...JSON.parse(readFileSync(receipt, "utf8")), state: "creating" }))
const resumed = await service().prepare(third, shop, "a different title now")
assert.equal(resumed.path, interrupted.path, "the receipt keeps the first name")
assert.equal(existsSync(join(resumed.path, ".env")), true)

// Removal: never while something runs there, never with uncommitted work, and the branch stays.
busy.set(prepared.path, ["“Fix the login redirect”", "the terminal “zsh”"])
await assert.rejects(worktrees.remove(prepared.path), /fix-login-redirect is in use by “Fix the login redirect”, the terminal “zsh”\. Stop them/)
assert.match((await worktrees.removal(prepared.path)).held ?? "", /is in use by/, "the check before an Undo says the same as the removal")
busy.delete(prepared.path)
writeFileSync(join(prepared.path, "web", "draft.ts"), "export const draft = 1\n")
await assert.rejects(worktrees.remove(prepared.path), /has changes that aren't committed/)
assert.match((await worktrees.removal(prepared.path)).held ?? "", /has changes that aren't committed/)
assert.equal(existsSync(join(prepared.path, "web", "draft.ts")), true, "a refused removal deletes nothing")
rmSync(join(prepared.path, "web", "draft.ts"))
assert.deepEqual(await worktrees.removal(prepared.path), { held: null, landing: { kind: "merged", into: "main" } }, "checking removes nothing and names where the branch stands")
assert.equal(existsSync(prepared.path), true)
await assert.rejects(worktrees.removal(join(root, "elsewhere")), /Mako didn't make this worktree/)
const after = await leaving.remove(prepared.path)
assert.deepEqual(leftFor, [[prepared.path, shop]], "its conversations go on in the main checkout")
assert.equal(existsSync(prepared.path), false)
assert.deepEqual(after.worktrees.map((worktree) => worktree.path), [other.path])
assert.equal(git(shop, "branch", "--list", "mako/fix-login-redirect"), "mako/fix-login-redirect", "the branch keeps committed work, free to check out at once")
await assert.rejects(worktrees.remove(join(root, "elsewhere")), /Mako didn't make this worktree/)

// Deleted outside Mako: forgotten on the next list.
git(shop, "worktree", "remove", "--force", other.path)
assert.deepEqual((await worktrees.list()).worktrees, [])

// Spares: two checkouts of a project that starts worktree Threads, made ahead of time, and one more for the start
// above that came before they were (`test-spare-bursts.ts`).
const spareRecords = join(root, "worktrees", "spares")
const spares = () => readdirSync(spareRecords).filter((name) => name.endsWith(".json")).map((name) => JSON.parse(readFileSync(join(spareRecords, name), "utf8")))
await worktrees.settled()
const shopSpares = spares().filter((spare) => spare.repoRoot === shop && spare.state === "ready").length
assert.equal(shopSpares, 3, "each worktree start keeps two spares ready, and one for each that found none")
for (const spare of spares()) {
  assert.match(spare.path, /\/worktrees\/shop-[0-9a-f]{8}\/\.spare-[0-9a-f]{8}$/)
  assert.equal(git(spare.path, "status", "--porcelain"), "")
  assert.match(git(shop, "worktree", "list", "--porcelain"), new RegExp(`worktree ${spare.path}\\nHEAD [0-9a-f]+\\ndetached\\nlocked Mako keeps this checkout ready`))
}

// The send takes one: same name, branch, commit, carried files and subfolder as a fresh checkout.
const fromSpare = randomUUID()
const claimed = await worktrees.prepare(fromSpare, join(shop, "web"), "Speed up search")
assert.equal(claimed.spare, true)
assert.match(claimed.path, /\/shop-[0-9a-f]{8}\/speed-up-search$/)
assert.equal(claimed.cwd, join(claimed.path, "web"))
assert.equal(git(claimed.path, "rev-parse", "--abbrev-ref", "HEAD"), "mako/speed-up-search")
assert.equal(git(claimed.path, "rev-parse", "HEAD"), git(shop, "rev-parse", "HEAD"))
assert.equal(git(claimed.path, "status", "--porcelain"), "")
assert.equal(readFileSync(join(claimed.path, ".env"), "utf8"), "API=1\n")
assert.doesNotMatch(git(shop, "worktree", "list", "--porcelain"), new RegExp(`worktree ${claimed.path}\\n[^\\n]*\\n[^\\n]*\\nlocked`), "a claimed spare isn't locked")
await worktrees.outputs(fromSpare)
if (process.platform === "darwin") assert.equal(existsSync(join(claimed.path, "web", "node_modules", "tiny", "index.js")), true, "the spare's cloned outputs came with it")
await worktrees.settled()
assert.equal(spares().filter((spare) => spare.repoRoot === shop).length, shopSpares, "the taken spare is replaced")

// The main checkout moved on: the spare catches up to its commit.
writeFileSync(join(shop, "web", "index.ts"), "export const moved = true\n")
git(shop, "commit", "-q", "-am", "moved")
const caughtUp = await worktrees.prepare(randomUUID(), shop, "after the move")
assert.equal(caughtUp.spare, true)
assert.equal(git(caughtUp.path, "rev-parse", "HEAD"), git(shop, "rev-parse", "HEAD"))
assert.equal(readFileSync(join(caughtUp.path, "web", "index.ts"), "utf8"), "export const moved = true\n")
assert.equal(git(caughtUp.path, "status", "--porcelain"), "")
await worktrees.settled()

// Inputs that differ still start from a clone, so the install only catches up; nothing says the step ran, so it does.
writeFileSync(join(shop, "package-lock.json"), "{\"lockfileVersion\":3}\n")
const relocked = randomUUID()
const unlocked = await worktrees.prepare(relocked, shop, "lockfile changed")
assert.equal(unlocked.spare, true)
{
  const carried = await worktrees.outputs(relocked)
  const started = existsSync(join(unlocked.path, "node_modules"))
  assert.deepEqual(carried, { carried: [], skipped: [`npm install: package-lock.json differs from the main checkout's, so it installs here${started ? ", over a clone of what they agree on" : " in full"}.`] })
  assert.equal(started, false, "a lockfile only one side has says nothing of what's stale, so it installs in full")
}

rmSync(join(shop, "package-lock.json"))
await worktrees.settled()

// When the main checkout's own record says the step passed with these inputs, a new checkout's says so too, and it doesn't run there.
records.set(shop, { done: { "npm install": noLock } })
const recorded = randomUUID()
const trusted = await worktrees.prepare(recorded, shop, "install recorded")
await worktrees.outputs(recorded)
if (process.platform === "darwin") {
  assert.deepEqual(records.get(trusted.path), { done: { "npm install": noLock } })
  // An install already under way there records its own outcome.
  const underWay: Prepared = { done: {}, pending: { "npm install": noLock } }
  records.set(trusted.path, underWay)
  await carryOutputs(gitRunner, shop, trusted.path, [INSTALL], setup)
  assert.deepEqual(records.get(trusted.path), underWay)
}
records.delete(shop)
await worktrees.settled()

// Two hosts sharing the root never take the same spare.
const hosts = [service(), service()]
const [left, right] = await Promise.all([hosts[0].prepare(randomUUID(), shop, "left host"), hosts[1].prepare(randomUUID(), shop, "right host")])
assert.equal(left.spare && right.spare, true)
assert.notEqual(left.path, right.path)
assert.equal(git(left.path, "status", "--porcelain") + git(right.path, "status", "--porcelain"), "")
await Promise.all(hosts.map((host) => host.settled()))
await worktrees.want(shop)
await worktrees.settled()
assert.equal(spares().filter((spare) => spare.repoRoot === shop && spare.state === "ready").length, shopSpares, "one host refills while the other's lock holds")

// A spare half-made by a host that died is given back, as is a record that isn't one; so is a project idle for a day.
const orphan = { ...spares()[0], id: randomUUID(), state: "preparing", pid: 2 ** 22 + 7, path: join(root, "worktrees", "gone") }
writeFileSync(join(spareRecords, `${orphan.id}.json`), JSON.stringify(orphan))
writeFileSync(join(spareRecords, `${randomUUID()}.json`), "{\"cut\":")
await service().tidy()
assert.equal(spares().some((spare) => spare.id === orphan.id), false)
assert.equal(spares().length, shopSpares)
const idle = spares().filter((spare) => spare.repoRoot === shop)
assert.equal(idle.length, shopSpares)
const wantedFile = readdirSync(spareRecords).find((name) => name.endsWith(".wanted"))
assert.ok(wantedFile)
writeFileSync(join(spareRecords, wantedFile), String(Date.now() - 25 * 60 * 60_000))
await service().tidy()
assert.deepEqual(spares().filter((spare) => spare.repoRoot === shop), [])
for (const spare of idle) assert.equal(existsSync(spare.path), false, "an idle spare's folder is moved aside at once")

// A fill under way anywhere when another host finds the project idle makes nothing more, and gives back what it was making.
{
  const project = repository("idle-race")
  const pool = join(root, "idle-race-pool")
  const folder = () => join(pool, "idle-race-1")
  const wanted = join(pool, "spares", "idle-race-1.wanted")
  const dayAgo = () => String(Date.now() - 25 * 60 * 60_000)
  const raceRecords = () => readdirSync(join(pool, "spares")).filter((name) => name.endsWith(".json")).map((name) => JSON.parse(readFileSync(join(pool, "spares", name), "utf8")))
  let adds = 0
  let held: (() => void) | undefined
  let holdNext = false
  class HeldGit extends Git {
    override async output(cwd: string, args: readonly string[], background = false): Promise<string> {
      if (args[0] === "worktree" && args[1] === "add") {
        adds += 1
        if (holdNext) {
          holdNext = false
          await new Promise<void>((resolve) => { held = resolve })
        }
      }
      return super.output(cwd, args, background)
    }
  }
  const settles = async (spares: WorktreeSpares) => {
    let done = false
    const settling = spares.settled().then(() => { done = true })
    for (const deadline = Date.now() + 10_000; !done && Date.now() < deadline; await new Promise((resolve) => setTimeout(resolve, 50))) { /* waiting */ }
    assert.equal(done, true, "the fill ends instead of making and giving back spares for an idle project")
    await settling
  }

  // Asked for while wanted, idle by the time it looks.
  const asked = new WorktreeSpares(new HeldGit(), pool, folder)
  await asked.want(project)
  writeFileSync(wanted, dayAgo())
  await settles(asked)
  assert.equal(adds, 0, "a fill for a project gone idle makes no spare")
  assert.deepEqual(raceRecords(), [])

  // Mid-checkout when another host's tidy gives the project's spares back.
  const making = new WorktreeSpares(new HeldGit(), pool, folder)
  holdNext = true
  await making.want(project)
  for (const deadline = Date.now() + 10_000; !held && Date.now() < deadline; await new Promise((resolve) => setTimeout(resolve, 10))) { /* waiting */ }
  assert.ok(held, "the fill reached its checkout")
  assert.deepEqual(raceRecords().map((spare) => spare.state), ["preparing"])
  writeFileSync(wanted, dayAgo())
  await new WorktreeSpares(new Git(), pool, folder).sweep()
  assert.deepEqual(raceRecords(), [], "the other host gives back the spare being made")
  held()
  await settles(making)
  assert.equal(adds, 1, "nothing more is made for the idle project")
  assert.deepEqual(raceRecords(), [], "the half-made spare isn't saved again")
  assert.deepEqual(readdirSync(folder()).filter((name) => name.startsWith(".spare-")), [], "its checkout is given back")
  assert.doesNotMatch(git(project, "worktree", "list", "--porcelain"), /\.spare-/)
}

// Its work since it branched, committed and not, and merging it into the project's branch only when that's safe.
assert.equal(git(shop, "status", "--porcelain", "--untracked-files=no"), "")
const cartId = randomUUID()
const cart = await worktrees.prepare(cartId, shop, "Review the cart")
started(cartId)
await worktrees.list()
writeFileSync(join(cart.path, "web", "index.ts"), "export const cart = []\n")
git(cart.path, "mv", "web/generated/part-0.ts", "web/generated/first.ts")
git(cart.path, "commit", "-qam", "cart")
writeFileSync(join(cart.path, "web", "draft.ts"), "one\ntwo\n")
let review = await worktrees.review(cart.path)
assert.equal(review.into, "main")
assert.equal(review.commits, 1)
assert.equal(review.files.find((file) => file.path === "web/index.ts")?.insertions, 1)
assert.deepEqual(review.files.find((file) => file.path === "web/generated/first.ts"), { path: "web/generated/first.ts", from: "web/generated/part-0.ts", insertions: 0, deletions: 0 })
assert.deepEqual(review.files.find((file) => file.path === "web/draft.ts"), { path: "web/draft.ts", insertions: 2, deletions: 0 }, "uncommitted and untracked work counts too")
assert.deepEqual(review.merge, { ok: false, reason: "Commit or discard this worktree's changes first." })
const { diffs } = await worktrees.reviewDiffs(cart.path)
const indexDiff = diffs.find((diff) => diff.path === "web/index.ts")
assert.equal(indexDiff?.oldFile?.contents, readFileSync(join(shop, "web", "index.ts"), "utf8"))
assert.equal(indexDiff?.newFile?.contents, "export const cart = []\n")
assert.equal(diffs.find((diff) => diff.path === "web/draft.ts")?.oldFile, null)
const renamedDiff = diffs.find((diff) => diff.path === "web/generated/first.ts")
assert.equal(renamedDiff?.oldFile?.name, "web/generated/part-0.ts", "a rename reads its earlier side where it was")
assert.equal(renamedDiff?.oldFile?.contents, renamedDiff?.newFile?.contents)
git(cart.path, "add", ".")
git(cart.path, "commit", "-qm", "draft")
assert.deepEqual((await worktrees.review(cart.path)).merge, { ok: true, into: "main" })
writeFileSync(join(shop, "web", "index.ts"), "export const cart = null\n")
git(shop, "commit", "-qam", "clash")
review = await worktrees.review(cart.path)
assert.match(review.merge.ok ? "" : review.merge.reason, /conflicts with main/)
assert.equal(git(shop, "status", "--porcelain", "--untracked-files=no"), "", "finding the conflict touches neither checkout")
await assert.rejects(worktrees.merge(cart.path), /conflicts with main/)
git(shop, "reset", "-q", "--hard", "HEAD~1")
writeFileSync(join(shop, "web", "index.ts"), "// editing\n")
review = await worktrees.review(cart.path)
assert.match(review.merge.ok ? "" : review.merge.reason, /uncommitted changes on main/)
git(shop, "checkout", "--", "web/index.ts")
assert.deepEqual(await worktrees.merge(cart.path), { branch: cart.branch, into: "main" })
assert.equal(readFileSync(join(shop, "web", "index.ts"), "utf8"), "export const cart = []\n")
assert.equal(existsSync(join(shop, "web", "draft.ts")), true)
review = await worktrees.review(cart.path)
assert.equal(review.commits, 0)
assert.deepEqual(review.files, [])
assert.deepEqual((await worktrees.inventory()).worktrees.find((worktree) => worktree.path === cart.path)?.landing, { kind: "merged", into: "main" })

// Without the attribution journal nobody is named for the checkout's changes, so none move unless
// brought; brought, all of them come once, staged or not, and the checkout's index is left clean.
// (test-worktree-attribution-moves.ts covers moves by author.)
writeFileSync(join(shop, "web", "index.ts"), "export const staged = 1\n")
git(shop, "add", "web/index.ts")
writeFileSync(join(shop, "web", "draft.ts"), "unstaged\n")
writeFileSync(join(shop, "web", "new.ts"), "untracked\n")
const keptId = randomUUID()
await worktrees.prepare(keptId, shop, "Leave it here")
const kept = await worktrees.moveChanges(keptId)
assert.deepEqual([kept.came.files, kept.stayed.unattributed.files], [0, 3])
assert.equal(git(shop, "status", "--porcelain", "--untracked-files=all").split("\n").length, 3, "nothing moved")
await worktrees.abandon(keptId)
const movingId = randomUUID()
const moving = await worktrees.prepare(movingId, shop, "Carry on elsewhere")
assert.equal((await worktrees.moveChanges(movingId, { bring: true })).came.files, 3)
assert.equal(git(shop, "status", "--porcelain", "--untracked-files=all"), "", "the checkout is left clean")
assert.equal(git(shop, "stash", "list"), "", "no stash is involved")
assert.equal(git(moving.path, "diff", "--name-only"), "web/draft.ts\nweb/index.ts")
assert.equal(readFileSync(join(moving.path, "web", "new.ts"), "utf8"), "untracked\n")
writeFileSync(join(shop, "web", "later.ts"), "made after the move\n")
assert.equal((await worktrees.moveChanges(movingId, { bring: true })).came.files, 3, "a repeated request answers the same")
assert.equal(existsSync(join(shop, "web", "later.ts")), true, "and moves nothing again")
rmSync(join(shop, "web", "later.ts"))

// A worktree with changes of its own to a moving file takes nothing; a checkout that moved keeps its changes.
const clashId = randomUUID()
const clash = await worktrees.prepare(clashId, shop, "Clashing notes")
writeFileSync(join(clash.path, "notes.md"), "worktree\n")
writeFileSync(join(shop, "notes.md"), "checkout\n")
await assert.rejects(worktrees.moveChanges(clashId, { bring: true }), /The worktree already has changes to notes.md/)
assert.equal(readFileSync(join(clash.path, "notes.md"), "utf8"), "worktree\n")
assert.equal(readFileSync(join(shop, "notes.md"), "utf8"), "checkout\n")
git(shop, "checkout", "--", "notes.md")
git(clash.path, "checkout", "--", "notes.md")
const driftId = randomUUID()
await worktrees.prepare(driftId, shop, "Drifted")
// Not a newer commit of the branch it started on, which it would follow (`test:worktree-attribution-moves`).
const beforeDrift = git(shop, "rev-parse", "HEAD")
git(shop, "update-ref", "HEAD", git(shop, "commit-tree", "HEAD^{tree}", "-m", "elsewhere"))
writeFileSync(join(shop, "web", "draft.ts"), "stays\n")
await assert.rejects(worktrees.moveChanges(driftId, { bring: true }), /moved to another commit/)
assert.equal(readFileSync(join(shop, "web", "draft.ts"), "utf8"), "stays\n")
git(shop, "checkout", "--", "web/draft.ts")
git(shop, "update-ref", "HEAD", beforeDrift)
git(shop, "commit", "-q", "--allow-empty", "-m", "moved on")

// A Thread has one worktree per device, so a fork that would give it a second is refused.
await assert.rejects(worktrees.prepareFork(cartId, randomUUID(), shop, "Second tree"), /already works in its own worktree, on mako\/review-cart/)
const loneId = randomUUID()
started(loneId)
const loneFork = randomUUID()
const forked = await worktrees.prepareFork(loneId, loneFork, shop, "Fork elsewhere")
const lonePlacement = threads.journalPlacement(loneId)
assert.ok(lonePlacement)
threads.attachWorktree({ path: forked.path, thread: lonePlacement.thread, repoRoot: shop, project: shop, branch: forked.branch, base: git(shop, "rev-parse", "HEAD") })
assert.equal((await worktrees.prepareFork(loneId, loneFork, shop, "Fork elsewhere")).path, forked.path, "a repeated request finds its first worktree")
await assert.rejects(worktrees.prepareFork(loneId, randomUUID(), shop, "Another"), /already works in its own worktree/)
// An agent's move can name its new branch and the commit it starts from; a name that exists, a base that doesn't, or a base under uncommitted changes is refused before anything is made.
{
  const namedId = randomUUID()
  started(namedId)
  const before = git(shop, "rev-parse", "HEAD~1")
  await worktrees.wantBranch(namedId, shop, { branch: "alt", base: "HEAD~1" })
  const named = await worktrees.prepareFork(namedId, randomUUID(), shop, "Named move")
  assert.equal(named.branch, "alt", "the branch is the name the agent gave, as given")
  assert.equal(git(named.path, "rev-parse", "HEAD"), before, "and starts where it said")
  await assert.rejects(worktrees.wantBranch(randomUUID(), shop, { branch: "alt" }), /alt already exists in shop\. worktree_move makes a new branch/)
  await assert.rejects(worktrees.wantBranch(randomUUID(), shop, { branch: "bad..name" }), /isn't a name Git allows/)
  await assert.rejects(worktrees.wantBranch(randomUUID(), shop, { base: "no-such-ref" }), /no-such-ref isn't a commit, branch or tag in shop/)
  writeFileSync(join(shop, "web", "index.ts"), "edited\n")
  await assert.rejects(worktrees.wantBranch(randomUUID(), shop, { branch: "fresh", base: "HEAD~1" }), /uncommitted changes/)
  git(shop, "checkout", "--", "web/index.ts")
}
// Another of that Thread's Sessions moving in joins its worktree, in the same folder.
assert.equal(await worktrees.joinFolder(loneId, randomUUID(), join(shop, "web")), join(forked.path, "web"))
assert.equal(await worktrees.joinFolder(loneId, randomUUID(), shop), forked.path)
assert.equal(await worktrees.joinFolder(loneId, loneFork, shop), undefined, "the fork that made the worktree finishes the way it started")
const unplaced = randomUUID()
started(unplaced)
assert.equal(await worktrees.joinFolder(unplaced, randomUUID(), shop), undefined, "a Thread without a worktree makes one")

// A worktree made for a fork that was refused goes, branch and all.
const refusedId = randomUUID()
const refused = await worktrees.prepare(refusedId, shop, "Never started")
await worktrees.abandon(refusedId)
assert.equal(existsSync(refused.path), false)
assert.equal(git(shop, "branch", "--list", refused.branch), "")
assert.equal(existsSync(join(root, "worktrees", "receipts", `${refusedId}.json`)), false)
await worktrees.abandon(refusedId)

// Two hosts starting Threads with the same words at once never share a folder,
// and giving one back leaves the other's work alone.
const [twinA, twinB] = [randomUUID(), randomUUID()]
const [madeA, madeB] = await Promise.all([worktrees.prepare(twinA, shop, "Same words"), service().prepare(twinB, shop, "Same words")])
assert.notEqual(madeA.path, madeB.path)
assert.notEqual(madeA.branch, madeB.branch)
writeFileSync(join(madeA.path, "mine.txt"), "A's work\n")
await worktrees.abandon(twinB)
assert.equal(existsSync(madeB.path), false)
assert.equal(readFileSync(join(madeA.path, "mine.txt"), "utf8"), "A's work\n")
// A folder with work in it is never given back; Settings lists it in no Thread, and it can be removed from there.
await worktrees.abandon(twinA)
assert.equal(existsSync(join(madeA.path, "mine.txt")), true, "abandon keeps a worktree with uncommitted work")
const loose = (await worktrees.inventory()).worktrees.find((worktree) => worktree.path === madeA.path)
assert.equal(loose?.thread, null)
assert.match(loose?.held ?? "", /changes that aren't committed/)
await assert.rejects(worktrees.remove(madeA.path), /changes that aren't committed/)
rmSync(join(madeA.path, "mine.txt"))
await worktrees.remove(madeA.path)
assert.equal(existsSync(madeA.path), false)

// Removal never loses commits: not from a detached HEAD no branch has, nor mid-rebase.
const detachId = randomUUID()
started(detachId)
const detached = await worktrees.prepare(detachId, shop, "Detached work")
await worktrees.attach(detachId)
git(detached.path, "checkout", "-q", "--detach")
writeFileSync(join(detached.path, "only-here.txt"), "x\n")
git(detached.path, "add", ".")
git(detached.path, "commit", "-q", "-m", "on no branch")
await assert.rejects(worktrees.remove(detached.path), /on a commit no branch has/)
assert.match((await worktrees.inventory()).worktrees.find((worktree) => worktree.path === detached.path)?.held ?? "", /no branch has/)
git(detached.path, "branch", "kept-from-detached")
// A failing `--exec` stops the rebase with a clean tree, so only Git's own marker says it's under way.
assert.throws(() => git(detached.path, "rebase", "-q", "--exec", "false", "HEAD~1"))
await assert.rejects(worktrees.remove(detached.path), /in the middle of a rebase/)
git(detached.path, "rebase", "--abort")
await worktrees.remove(detached.path)
assert.equal(existsSync(detached.path), false)
assert.equal(git(shop, "log", "-1", "--format=%s", "kept-from-detached"), "on no branch")

// A move an earlier version cut short through a stash says where the stash keeps the changes, and leaves it.
const cutId = randomUUID()
const cut = await worktrees.prepare(cutId, shop, "Cut short move")
writeFileSync(join(shop, "web", "draft.ts"), "halfway\n")
const cutReceipt = join(root, "worktrees", "receipts", `${cutId}.json`)
const cutMessage = `Mako: moving to ${cut.branch}`
writeFileSync(cutReceipt, JSON.stringify({ ...JSON.parse(readFileSync(cutReceipt, "utf8")), moving: { stash: cutMessage, files: 1 } }))
git(shop, "stash", "push", "--include-untracked", "--message", cutMessage)
await assert.rejects(worktrees.moveChanges(cutId), /kept in the main checkout's stash as "Mako: moving to mako\/cut-short-move"/)
await assert.rejects(worktrees.moveChanges(cutId), /kept in the main checkout's stash/, "a repeat answers the same")
git(shop, "stash", "pop", "-q")
assert.equal(readFileSync(join(shop, "web", "draft.ts"), "utf8"), "halfway\n")
git(shop, "checkout", "--", "web/draft.ts")

// Nothing moves or merges under a turn running in the main checkout.
const quietSource = randomUUID()
started(quietSource)
working.set(shop, ["“Busy”"])
await assert.rejects(worktrees.prepareFork(quietSource, randomUUID(), shop, "Under a turn"), /“Busy” is working in shop/)
const mergingId = randomUUID()
started(mergingId)
const mergeable = await worktrees.prepare(mergingId, shop, "Ready to merge")
await worktrees.attach(mergingId)
writeFileSync(join(mergeable.path, "feature.txt"), "done\n")
git(mergeable.path, "add", ".")
git(mergeable.path, "commit", "-q", "-m", "feature")
assert.deepEqual((await worktrees.review(mergeable.path)).merge, { ok: false, reason: "“Busy” is working in the main checkout. Merge once it stops." })
working.delete(shop)
assert.deepEqual((await worktrees.review(mergeable.path)).merge, { ok: true, into: "main" })

// A Python virtual environment names its own folder, so a copy would run the main checkout's
// packages: neither carry nor outputs take one, and saving a recipe that names one is refused.
for (const venvFolder of [".env.venv", ".venv"]) {
  mkdirSync(join(shop, venvFolder, "bin"), { recursive: true })
  writeFileSync(join(shop, venvFolder, "pyvenv.cfg"), "home = /usr/bin\n")
  writeFileSync(join(shop, venvFolder, "bin", "python"), "#!/bin/sh\n")
}
recipe = RecipeSchema.parse({ carry: [".env", ".env.*"], prepare: [INSTALL, { command: "uv sync", inputs: ["uv.lock"], outputs: [".venv"] }] })
const venvId = randomUUID()
const venv = await worktrees.prepare(venvId, shop, "Virtualenv left behind")
assert.equal(existsSync(join(venv.path, ".env")), true)
assert.equal(existsSync(join(venv.path, ".env.venv")), false)
const venvOutputs = await worktrees.outputs(venvId)
assert.equal(existsSync(join(venv.path, ".venv")), false)
assert.ok(venvOutputs?.skipped.includes(".venv is a Python virtual environment, which names its own folder; it's made here instead."))
await assert.rejects(carryReport(gitRunner, recipe, shop), /^Error: Not saved: \.env\.venv is a Python virtual environment, which names its own folder, so a copy would run the main checkout's packages/)
assert.deepEqual(readdirSync(venv.path).filter((name) => name.includes("mako-")), [], "nothing half-made is left in the checkout")
for (const venvFolder of [".env.venv", ".venv"]) rmSync(join(shop, venvFolder), { recursive: true })
const venvReport = await carryReport(gitRunner, recipe, shop)
assert.deepEqual([venvReport[0], venvReport[1], venvReport[3]], [
  "A new worktree gets copies of these from the main checkout before its agent starts: .env, .env.local.",
  ".env, .env.local hold credentials by their names: Mako brings them as they are. Never open, print or copy them yourself, and never ask the user to paste a value.",
  "uv sync: nothing Git ignores in the main checkout matches .venv yet; once the step has run there, new worktrees get them.",
])
assert.match(venvReport[2]!, /^npm install: node_modules, web\/node_modules \(2 files, \d+ KB\) are cloned into a new worktree when package-lock\.json is the same there, under a second each time\.$/, "cloned outputs say what they cost")
assert.equal(venvReport.length, 4)

// Credentials are carried like any other file, copied, and the save names them so nobody opens one.
const onlyDist = await carryReport(gitRunner, RecipeSchema.parse({ carry: ["dist/app.js"] }), shop)
assert.equal(onlyDist[0], "A new worktree gets copies of these from the main checkout before its agent starts: dist/app.js.")
assert.match(onlyDist[1]!, /^A new worktree won't get \.env, \.env\.local \(credentials, by their names\) and node_modules, web\/node_modules \(installed packages\)/, "the save names what a new worktree still lacks")
assert.equal(onlyDist.length, 2)
for (const [name, held] of [[".env", true], [".env.production", true], ["web/.env.local", true], [".env.example", false], [".env.sample", false], [".npmrc", true], ["deploy/key.pem", true], ["client_secret.json", true], ["gcloud-credentials.json", true], [".dev.vars", true], ["apps/api/.dev.vars.staging", true], ["local.settings.json", true], ["deploy-service-account.json", true], ["config.json", false], ["README.md", false]] as const)
  assert.equal(holdsCredentials(name), held, name)
assert.deepEqual(RecipeSchema.parse({ carry: ["local.json", { path: "data" }, { path: "models", link: true }], secrets: [".env"] }).carry, [
  { path: "local.json", link: false }, { path: "data", link: false }, { path: "models", link: true }, { path: ".env", link: false },
], "a path alone is copied, and a recipe saved with secrets reads them as copied carry")
assert.equal("secrets" in RecipeSchema.parse({ secrets: [".env"] }), false)
assert.match(RecipeSchema.safeParse({ carry: [".env", { path: ".env", link: true }] }).error?.issues[0]?.message ?? "", /\.env/, "one path is copied or linked, not both")
assert.match(RecipeSchema.safeParse({ carry: ["dist"], secrets: ["dist"] }).error?.issues[0]?.message ?? "", /dist/)

// A linked carry entry: a folder of the worktree's own whose entries link to the main checkout's,
// so a file made in it stays here; copying it with worktree_bring makes it all the worktree's own.
recipe = RecipeSchema.parse({ carry: [{ path: "dist", link: true }, ".env"] })
const sharing = await worktrees.prepare(randomUUID(), shop, "Shared build output")
assert.equal(lstatSync(join(sharing.path, "dist")).isDirectory(), true)
assert.equal(readlinkSync(join(sharing.path, "dist", "app.js")), join(shop, "dist", "app.js"))
assert.equal(lstatSync(join(sharing.path, ".env")).isFile(), true, "what isn't linked is copied")
assert.deepEqual(await linkedCarry(gitRunner, sharing.path, recipe), ["dist"])
assert.equal(git(sharing.path, "status", "--porcelain"), "", "the links and their mark are ignored with the folder")
writeFileSync(join(sharing.path, "dist", "made-here.js"), "here\n")
assert.equal(existsSync(join(shop, "dist", "made-here.js")), false)
assert.deepEqual(await bringFiles(gitRunner, shop, sharing.path, [{ path: "dist" }]), { copied: [], linked: [], owned: ["dist"], existing: [], missing: [] })
assert.equal(lstatSync(join(sharing.path, "dist", "app.js")).isFile(), true)
assert.equal(readFileSync(join(sharing.path, "dist", "made-here.js"), "utf8"), "here\n", "what the worktree made stays")
assert.equal(existsSync(join(sharing.path, "dist", LINKED_MARK)), false)
assert.deepEqual(await linkedCarry(gitRunner, sharing.path, recipe), [])
assert.deepEqual(await bringFiles(gitRunner, shop, sharing.path, [{ path: "dist" }]), { copied: [], linked: [], owned: [], existing: ["dist"], missing: [] }, "an entry of its own is never replaced")
writeFileSync(join(sharing.path, "dist", "app.js"), "changed here\n")
assert.equal(readFileSync(join(shop, "dist", "app.js"), "utf8"), "\n", "the main checkout's is untouched")

// A linked file is one link; bringing it unlinked makes it a copy.
recipe = RecipeSchema.parse({ carry: [{ path: "dist/app.js", link: true }] })
const oneLink = await worktrees.prepare(randomUUID(), shop, "One shared file")
assert.equal(readlinkSync(join(oneLink.path, "dist", "app.js")), join(shop, "dist", "app.js"))
assert.deepEqual(await linkedCarry(gitRunner, oneLink.path, recipe), ["dist/app.js"])
assert.deepEqual((await bringFiles(gitRunner, shop, oneLink.path, [{ path: "dist/app.js" }])).owned, ["dist/app.js"])
assert.equal(lstatSync(join(oneLink.path, "dist", "app.js")).isFile(), true)
writeFileSync(join(shop, "dist", "big.js"), "\n")
assert.deepEqual((await bringFiles(gitRunner, shop, oneLink.path, [{ path: "dist/big.js", link: true }])).linked, ["dist/big.js"], "worktree_bring links a one-off entry")

// Links are for what Git ignores: one to a tracked file is refused, saying where to read it.
await assert.rejects(carryReport(gitRunner, RecipeSchema.parse({ carry: [{ path: "web/index.ts", link: true }] }), shop), /^Error: Not saved: carry links web\/index\.ts, which Git tracks, .* read it at .*\/shop\/web\/index\.ts\.$/)
await assert.rejects(carryReport(gitRunner, RecipeSchema.parse({ carry: [{ path: "web/generated/*", link: true }] }), shop), /carry links web\/generated\/\*, which Git tracks/)
assert.match((await carryReport(gitRunner, RecipeSchema.parse({ carry: [{ path: "dist", link: true }] }), shop))[0]!, /^A new worktree links dist to the main checkout's instead of copying it, so a write into it changes the main checkout's for every Thread\. recipe_publish fails/)

// A copied folder that costs each new worktree a second or more says so, and how to link it.
const bulky = repository("bulky")
mkdirSync(join(bulky, "dist", "corpus"), { recursive: true })
execFileSync("/bin/sh", ["-c", "seq 1 61000 | xargs touch"], { cwd: join(bulky, "dist", "corpus") })
const bulkyReport = await carryReport(gitRunner, RecipeSchema.parse({ carry: ["dist"] }), bulky)
assert.match(bulkyReport[1]!, /^dist is 61,001 files, \d+(\.\d)? (KB|MB|GB), and copying it costs each new worktree about 1\.0 s\. If nothing the app or an agent runs writes into it, \{"path": "dist", "link": true\} shares the main checkout's instead, at once\.$/)
assert.equal((await carryReport(gitRunner, RecipeSchema.parse({ carry: [{ path: "dist", link: true }] }), bulky)).some((line) => line.startsWith("dist is")), false, "a linked folder costs nothing to count")
rmSync(bulky, { recursive: true, force: true })

// The file system's history counts only writes into what the links reach, not each checkout's own caches or the mark.
const reach = await linkReach(gitRunner, shop, RecipeSchema.parse({ carry: [{ path: "dist", link: true }, ".env"], prepare: [{ ...INSTALL, link: true }] }))
assert.deepEqual(reach.entries, [{ entry: "dist", folder: true }, { entry: "node_modules", folder: true }, { entry: "web/node_modules", folder: true }])
assert.deepEqual(throughLinks(reach, [
  join(shop, "dist", "app.js"), join(shop, "dist", "app.js"), join(shop, "dist", LINKED_MARK), join(shop, "dist"),
  join(shop, "node_modules", ".vite", "deps.json"), join(shop, "node_modules", "left-pad", "index.js"), join(shop, "web", "node_modules", ".package-lock.json"),
  join(shop, ".env"), join(shop, "web", "index.ts"), join(sharing.path, "dist", "app.js"),
]), ["dist/app.js", "node_modules/left-pad/index.js"])
assert.deepEqual(outputNames(RecipeSchema.parse({ prepare: [{ command: "make", inputs: ["Makefile"], outputs: ["**/node_modules", "target", "dist/*", "build/*.o"] }] })), ["node_modules", "target"], "a wildcard name would leave the whole checkout out of its size")

// A path inside an ignored folder is taken as it is; the rest of the folder stays.
writeFileSync(join(shop, "dist", "big.js"), "\n")
recipe = RecipeSchema.parse({ carry: ["dist/app.js"] })
const single = await worktrees.prepare(randomUUID(), shop, "One built file")
assert.equal(existsSync(join(single.path, "dist", "app.js")), true)
assert.equal(existsSync(join(single.path, "dist", "big.js")), false)

// Without a recipe, a worktree has what Git checks out and nothing more.
// Warm a separate pool while install outputs are authorized, then withdraw the
// recipe. This exercises reuse deterministically rather than depending on refill timing.
recipe = RecipeSchema.parse({ prepare: [INSTALL] })
const withdrawnRepo = repository("withdrawn-recipe")
const withdrawn = new ThreadWorktreeService({ git: gitRunner, root: join(root, "withdrawn-worktrees"), threads, setup })
await withdrawn.prepare(randomUUID(), withdrawnRepo, "Warm the old recipe")
await withdrawn.settled()
recipe = undefined
const withdrawnBare = await withdrawn.prepare(randomUUID(), withdrawnRepo, "Use the current recipe")
assert.equal(withdrawnBare.spare, true, "the withdrawn recipe is checked on a warmed spare")
for (const entry of ["node_modules", "web/node_modules"])
  assert.equal(existsSync(join(withdrawnBare.path, entry)), false, `${entry} from an obsolete recipe stays behind`)
await withdrawn.settled()
const bareId = randomUUID()
const bare = await worktrees.prepare(bareId, shop, "No recipe")
assert.equal(bare.copied, 0)
assert.deepEqual(await worktrees.outputs(bareId), { carried: [], skipped: [] })
for (const entry of [".env", ".env.local", "node_modules", "dist"]) assert.equal(existsSync(join(bare.path, entry)), false, `${entry} stays behind`)
recipe = RecipeSchema.parse({ carry: [".env", ".env.*"], prepare: [INSTALL] })

// Output clones are staged beside the checkout, where Git can't see them, and ones a stopped host left go.
const staging = join(venv.path, "..", ".carrying")
const stale = join(staging, "left-by-a-stopped-host")
mkdirSync(stale, { recursive: true })
utimesSync(stale, new Date(Date.now() - 2 * 60 * 60_000), new Date(Date.now() - 2 * 60 * 60_000))
mkdirSync(join(staging, "in-flight"))
await worktrees.tidy()
for (let tries = 0; existsSync(stale) && tries < 100; tries += 1) await new Promise((resolve) => setTimeout(resolve, 20))
assert.equal(existsSync(stale), false, "a clone staged over an hour ago is deleted")
assert.equal(existsSync(join(staging, "in-flight")), true, "one being made now stays")

// A folder named as an install input counts what Git tracks or would track there, never what the step writes.
const webInputs = await inputsDigest(gitRunner, shop, ["web"])
writeFileSync(join(shop, "web", "node_modules", "tiny", "index.js"), "module.exports = 3\n")
assert.equal(await inputsDigest(gitRunner, shop, ["web"]), webInputs, "an ignored output changing leaves the digest as it was")
writeFileSync(join(shop, "web", "schema.sql"), "create table t ();\n")
assert.notEqual(await inputsDigest(gitRunner, shop, ["web"]), webInputs, "a new source file changes it")
rmSync(join(shop, "web", "schema.sql"))
assert.equal(await inputsDigest(gitRunner, shop, ["web"]), webInputs)
assert.notEqual(await inputsDigest(gitRunner, shop, [".env"]), await inputsDigest(gitRunner, shop, ["missing.lock"]), "a file named outright counts even when Git ignores it")
const loosePlain = join(root, "loose")
mkdirSync(join(loosePlain, "db"), { recursive: true })
writeFileSync(join(loosePlain, "db", "001.sql"), "one\n")
const looseDigest = await inputsDigest(gitRunner, loosePlain, ["db"])
writeFileSync(join(loosePlain, "db", "002.sql"), "two\n")
assert.notEqual(await inputsDigest(gitRunner, loosePlain, ["db"]), looseDigest, "outside Git, every file in the folder counts")

// A project folder holding several repositories: the Thread's checkout mirrors it, with a worktree of each on one branch.
const suite = join(root, "suite")
const app = repository("suite/app")
const api = repository("suite/api")
git(api, "commit", "--allow-empty", "-q", "-m", "second")
writeFileSync(join(suite, "notes.md"), "shared notes\n")
writeFileSync(join(suite, "scratch.txt"), "not carried\n")
// The folder's own instruction files, outside every repository, come along with no recipe naming them.
writeFileSync(join(suite, "CLAUDE.md"), "the folder's rules\n")
writeFileSync(join(suite, "AGENTS.md"), "the folder's agents\n")
mkdirSync(join(suite, ".cursor", "rules"), { recursive: true })
writeFileSync(join(suite, ".cursor", "rules", "style.mdc"), "rule\n")
recipe = RecipeSchema.parse({ carry: ["app/.env", "api/.env.*", "notes.md"] })
const suiteId = randomUUID()
const suiteCheckout = await worktrees.prepare(suiteId, suite, "Rename the account API")
assert.match(suiteCheckout.path, /\/worktrees\/suite-[0-9a-f]{8}\/rename-account-api$/)
assert.equal(suiteCheckout.cwd, suiteCheckout.path, "the conversation runs in the folder mirroring the project")
assert.equal(suiteCheckout.branch, "mako/rename-account-api")
for (const [name, repo] of [["app", app], ["api", api]] as const) {
  const inside = join(suiteCheckout.path, name)
  assert.equal(git(inside, "rev-parse", "--abbrev-ref", "HEAD"), suiteCheckout.branch, `${name} is on the Thread's branch`)
  assert.equal(git(inside, "rev-parse", "HEAD"), git(repo, "rev-parse", "HEAD"), `${name} starts from its own main`)
  assert.equal(realpathSync(git(inside, "rev-parse", "--path-format=absolute", "--git-common-dir")), join(repo, ".git"), `${name} is a worktree of its own repository`)
}
assert.equal(readFileSync(join(suiteCheckout.path, "app", ".env"), "utf8"), "API=1\n", "the recipe names files inside a repository by their place in the project")
assert.equal(readFileSync(join(suiteCheckout.path, "api", ".env.local"), "utf8"), "LOCAL=1\n")
assert.equal(readFileSync(join(suiteCheckout.path, "notes.md"), "utf8"), "shared notes\n", "and files outside every repository")
assert.equal(existsSync(join(suiteCheckout.path, "scratch.txt")), false, "a loose file the recipe doesn't name stays behind")
for (const [file, text] of [["CLAUDE.md", "the folder's rules\n"], ["AGENTS.md", "the folder's agents\n"], [".cursor/rules/style.mdc", "rule\n"]])
  assert.equal(readFileSync(join(suiteCheckout.path, file), "utf8"), text, `the folder's ${file} came along`)
assert.equal(suiteCheckout.copied, 6)
assert.equal(await mirroredProject(suiteCheckout.path), suite, "the checkout names the project it mirrors")
assert.equal(await projectRoot(gitRunner, suiteCheckout.path), suite)
assert.equal(await recipePath(gitRunner, join(root, "recipes"), suiteCheckout.path), await recipePath(gitRunner, join(root, "recipes"), suite), "and reads the project's recipe")

// Its spares mirror it too: a folder each, with a kept worktree of every repository at its place.
await worktrees.settled()
const suiteSpares = () => spares().filter((spare) => spare.repoRoot === suite && spare.state === "ready")
assert.equal(suiteSpares().length, 2, "a project folder keeps two spares ready")
for (const spare of suiteSpares()) {
  assert.match(spare.path, /\/worktrees\/suite-[0-9a-f]{8}\/\.spare-[0-9a-f]{8}$/)
  assert.deepEqual(spare.members.map((member: { repoRoot: string }) => member.repoRoot).sort(), [api, app])
  assert.equal(await mirroredProject(spare.path), suite, "a spare reads the project's recipe as its Thread will")
  for (const [name, repo] of [["app", app], ["api", api]] as const) {
    assert.equal(git(join(spare.path, name), "status", "--porcelain"), "")
    assert.match(git(repo, "worktree", "list", "--porcelain"), new RegExp(`worktree ${join(spare.path, name)}\\nHEAD [0-9a-f]+\\ndetached\\nlocked Mako keeps this checkout ready`))
  }
}
// The next Thread takes one whole, each repository caught up to where its own starts.
git(api, "commit", "--allow-empty", "-q", "-m", "third")
const spareSuiteId = randomUUID()
const spareSuite = await worktrees.prepare(spareSuiteId, suite, "Second suite Thread")
assert.equal(spareSuite.spare, true, "a project folder's Thread starts from a spare")
for (const [name, repo] of [["app", app], ["api", api]] as const) {
  const inside = join(spareSuite.path, name)
  assert.equal(git(inside, "rev-parse", "--abbrev-ref", "HEAD"), spareSuite.branch, `${name} is on the Thread's branch`)
  assert.equal(git(inside, "rev-parse", "HEAD"), git(repo, "rev-parse", "HEAD"), `${name} is at its own main`)
  assert.equal(git(inside, "status", "--porcelain"), "")
  const listed = git(repo, "worktree", "list", "--porcelain")
  assert.match(listed, new RegExp(`worktree ${inside}\\nHEAD [0-9a-f]+\\nbranch refs/heads/${spareSuite.branch}(\\n\\n|$)`), `${name}'s repository knows where its worktree went, and keeps it no longer`)
  assert.doesNotMatch(listed, /prunable/)
}
assert.equal(readFileSync(join(spareSuite.path, "app", ".env"), "utf8"), "API=1\n", "carry runs on a spare as on a fresh checkout")
assert.equal(await mirroredProject(spareSuite.path), suite)
await worktrees.settled()
assert.equal(suiteSpares().length, 2, "the taken spare is replaced")
await worktrees.abandon(spareSuiteId)

// One row per repository, each reviewed and merged on its own; together they are the Thread's checkout.
const suitePlaced = started(suiteId)
await worktrees.attach(suiteId)
const suiteRows = threads.worktrees().filter((worktree) => worktree.thread === suitePlaced.thread).sort((a, b) => a.path.localeCompare(b.path))
assert.deepEqual(suiteRows.map(({ path, repoRoot, project, branch }) => ({ path, repoRoot, project, branch })), [
  { path: join(suiteCheckout.path, "api"), repoRoot: api, project: suite, branch: suiteCheckout.branch },
  { path: join(suiteCheckout.path, "app"), repoRoot: app, project: suite, branch: suiteCheckout.branch },
])
for (const row of suiteRows) assert.equal(worktreeCheckout(row), suiteCheckout.path)
const storeRows = (() => {
  const db = new DatabaseSync(join(root, "threads.sqlite"), { readOnly: true })
  try {
    return db.prepare("SELECT path, repo_root FROM thread_worktrees WHERE thread_id = ?").all(suitePlaced.thread)
  } finally {
    db.close()
  }
})()
assert.deepEqual(storeRows.map((row) => ({ ...row })), [{ path: suiteCheckout.path, repo_root: suite }], "the Thread keeps one checkout row, the one an older build reads")
const ofSuite = worktrees.threadCheckout(suiteId)
assert.deepEqual(ofSuite && { path: ofSuite.path, project: ofSuite.project, branch: ofSuite.branch, worktrees: ofSuite.worktrees.length }, { path: suiteCheckout.path, project: suite, branch: suiteCheckout.branch, worktrees: 2 })
writeFileSync(join(suiteCheckout.path, "api", "web", "index.ts"), "export const renamed = 1\n")
git(join(suiteCheckout.path, "api"), "commit", "-qam", "rename")
const apiReview = await worktrees.review(join(suiteCheckout.path, "api"))
assert.deepEqual([apiReview.commits, apiReview.files.map((file) => file.path)], [1, ["web/index.ts"]])
assert.equal((await worktrees.review(join(suiteCheckout.path, "app"))).commits, 0, "each repository's review is its own")
assert.equal(await worktrees.joinFolder(suiteId, randomUUID(), join(app, "web")), join(suiteCheckout.path, "app", "web"), "a fork from inside one repository joins the same folder of the checkout")
assert.equal(await worktrees.joinFolder(suiteId, randomUUID(), suite), suiteCheckout.path)

// Removing any of its worktrees removes the checkout, and only when none of them would lose work.
writeFileSync(join(suiteCheckout.path, "app", "draft.txt"), "draft\n")
await assert.rejects(worktrees.remove(join(suiteCheckout.path, "api")), /app has changes that aren't committed/)
assert.equal(existsSync(join(suiteCheckout.path, "api")), true)
rmSync(join(suiteCheckout.path, "app", "draft.txt"))
// The Thread's conversations work in the folder holding the repositories' worktrees, in none of them.
busy.set(suiteCheckout.path, ["“Thread work”"])
await assert.rejects(worktrees.remove(join(suiteCheckout.path, "api")), /is in use by “Thread work”/, "what is open in the checkout's own folder holds it")
busy.delete(suiteCheckout.path)
leftFor.length = 0
holding = ["“Running”"]
await assert.rejects(leaving.remove(join(suiteCheckout.path, "api")), /is in use by “Running”/)
assert.deepEqual([asked.at(-1), leftFor], [suiteCheckout.path, []], "what can't move holds the removal before anything moves")
holding = []
stays = ["“Raced”"]
await assert.rejects(leaving.remove(join(suiteCheckout.path, "api")), /is in use by “Raced”/)
assert.equal(existsSync(suiteCheckout.path), true, "one that didn't move after all keeps the checkout")
stays = []
leftFor.length = 0
await leaving.remove(join(suiteCheckout.path, "api"))
assert.deepEqual(leftFor, [[suiteCheckout.path, suite]], "the checkout's conversations go on in the project folder it mirrors")
assert.equal(existsSync(suiteCheckout.path), false, "the whole checkout goes")
assert.equal(threads.worktrees().some((worktree) => worktree.thread === suitePlaced.thread), false)
assert.ok(git(api, "rev-parse", "--verify", "--quiet", `refs/heads/${suiteCheckout.branch}`), "the branches stay with what was committed")

// Continuing on a branch moves each repository's uncommitted files into its own worktree.
writeFileSync(join(app, "web", "index.ts"), "export const moving = 1\n")
writeFileSync(join(api, "new.txt"), "untracked\n")
const carryBothId = randomUUID()
const carryBoth = await worktrees.prepareFork(randomUUID(), carryBothId, suite, "Carry both")
assert.equal((await worktrees.moveChanges(carryBothId, { bring: true })).came.files, 2)
assert.equal(readFileSync(join(carryBoth.path, "app", "web", "index.ts"), "utf8"), "export const moving = 1\n")
assert.equal(readFileSync(join(carryBoth.path, "api", "new.txt"), "utf8"), "untracked\n")
assert.deepEqual([git(app, "status", "--porcelain"), git(api, "status", "--porcelain")], ["", ""], "the project folder's repositories are left clean")
assert.equal((await worktrees.moveChanges(carryBothId, { bring: true })).came.files, 2, "a repeated move answers the same")
const suiteLoose = (await worktrees.inventory()).worktrees.filter((worktree) => worktree.path.startsWith(`${carryBoth.path}/`))
assert.deepEqual(suiteLoose.map((worktree) => worktree.repoRoot).sort(), [api, app], "a checkout no Thread joined lists each repository's worktree")

// One whose conversation never started is given back whole, its empty branches too.
const droppedId = randomUUID()
const dropped = await worktrees.prepare(droppedId, suite, "Never started here")
await worktrees.abandon(droppedId)
assert.equal(existsSync(dropped.path), false)
assert.deepEqual([git(app, "branch", "--list", dropped.branch), git(api, "branch", "--list", dropped.branch)], ["", ""])

// Another Git process holding the branch's lock (a spare being made, a worktree being removed, Git's maintenance) refuses
// the delete for a moment: abandon waits it out rather than leave the branch behind, as CI saw on 2026-11-11.
const lockOf = (repo: string, branch: string) => join(repo, ".git", "refs", "heads", `${branch}.lock`)
const heldId = randomUUID()
const held = await worktrees.prepare(heldId, suite, "Held a moment")
writeFileSync(lockOf(app, held.branch), "")
const freed = setTimeout(() => rmSync(lockOf(app, held.branch), { force: true }), 300)
await worktrees.abandon(heldId)
clearTimeout(freed)
assert.deepEqual([git(app, "branch", "--list", held.branch), git(api, "branch", "--list", held.branch)], ["", ""], "a lock let go in a moment holds the delete, not the branch")
// One that stays held is said, never hidden, and the next abandon deletes what's left.
const stuckId = randomUUID()
const stuck = await worktrees.prepare(stuckId, suite, "Held for good")
writeFileSync(lockOf(app, stuck.branch), "")
await assert.rejects(worktrees.abandon(stuckId), new RegExp(`Couldn't delete the empty branch ${stuck.branch} in app: .*lock`))
assert.equal(existsSync(stuck.path), false, "its worktrees are given back all the same")
assert.deepEqual([git(app, "branch", "--list", stuck.branch).replace(/^[*+ ]+/, ""), git(api, "branch", "--list", stuck.branch)], [stuck.branch, ""])
rmSync(lockOf(app, stuck.branch))
await worktrees.abandon(stuckId)
assert.equal(git(app, "branch", "--list", stuck.branch), "", "abandoned again, the branch left behind goes")
// A spare's install under way, which runs for minutes and holds no ref lock, doesn't hold the abandon: a refused start
// or a failed move awaits it, and the person's next step with it.
{
  let installsStarted = 0
  let installing = true
  const installed = repository("installed")
  const own = new ThreadWorktreeService({ git: gitRunner, root: join(root, "installing-worktrees"), threads, setup: {
    ...setup,
    spareInstall: {
      start: async () => {
        installsStarted += 1
        return { command: "npm install", inputs: ["package-lock.json"] }
      },
      settle: async () => (installing ? "running" : "none"),
      stop: async () => {},
      critical: async () => false,
      paused: (_app, work) => work(),
    },
  } })
  const first = randomUUID()
  await own.prepare(first, installed, "Starts the spares")
  for (const deadline = Date.now() + 60_000; !installsStarted; await new Promise((resolve) => setTimeout(resolve, 50)))
    assert.ok(Date.now() < deadline, "a spare's install started")
  const lockedId = randomUUID()
  const locked = await own.prepare(lockedId, installed, "Locked while installing")
  writeFileSync(lockOf(installed, locked.branch), "")
  const began = performance.now()
  await assert.rejects(own.abandon(lockedId), /Couldn't delete the empty branch/)
  const waited = performance.now() - began
  assert.ok(waited < 10_000, `a lock refused during an install is said in seconds, not after the install: ${Math.round(waited)} ms`)
  rmSync(lockOf(installed, locked.branch))
  await own.abandon(lockedId)
  installing = false
  await own.abandon(first).catch(() => undefined)
}

// A repository added to the project since its spares were made: they mirror what it was, so the next Thread checks out fresh, and they go.
await worktrees.settled()
const docs = repository("suite/docs")
const grownId = randomUUID()
const grown = await worktrees.prepare(grownId, suite, "With the docs")
assert.equal(grown.spare, false, "a spare missing a repository isn't taken")
assert.equal(git(join(grown.path, "docs"), "rev-parse", "--abbrev-ref", "HEAD"), grown.branch)
await worktrees.settled()
assert.deepEqual(suiteSpares().map((spare) => spare.members.map((member: { repoRoot: string }) => member.repoRoot).sort()), [[api, app, docs], [api, app, docs]], "they're replaced by spares of the project as it is")
for (const repo of [app, api]) assert.doesNotMatch(git(repo, "worktree", "list", "--porcelain"), /prunable|\/trash\//, "and their repositories keep no record of them")
await worktrees.abandon(grownId)
rmSync(docs, { recursive: true, force: true })
// A second checkout of one of its repositories, such as a linked worktree beside it, isn't another repository: the Thread's branch fits in only one.
git(app, "worktree", "add", "-q", "-b", "feature", join(suite, "app-feature"))
assert.deepEqual(await projectRepositories(gitRunner, suite), { roots: [api, app] })
git(app, "worktree", "remove", join(suite, "app-feature"))
// A base alone (a move's) names a ref every repository has: each starts at its own commit for it.
const fromMainId = randomUUID()
const fromMain = await worktrees.prepare(fromMainId, suite, "From main", { kind: "from", ref: "main" })
for (const [name, repo] of [["app", app], ["api", api]] as const) assert.equal(git(join(fromMain.path, name), "rev-parse", "HEAD"), git(repo, "rev-parse", "main"))
await worktrees.abandon(fromMainId)
await assert.rejects(worktrees.prepare(randomUUID(), suite, "x", { kind: "pull", number: 1, branch: "fix", cross: false }), /holds several repositories/)
// A branch it names is every repository's: worked on where it exists, made from the newest start where it doesn't.
git(api, "branch", "fix/shared", "HEAD")
const apiShared = git(api, "rev-parse", "fix/shared")
const sharedId = randomUUID()
const shared = await worktrees.prepare(sharedId, suite, "Shared branch", { kind: "branch", branch: "fix/shared" })
assert.equal(shared.branch, "fix/shared")
assert.deepEqual([git(join(shared.path, "app"), "rev-parse", "--abbrev-ref", "HEAD"), git(join(shared.path, "api"), "rev-parse", "--abbrev-ref", "HEAD")], ["fix/shared", "fix/shared"], "each repository's worktree is on the branch it names")
assert.equal(git(join(shared.path, "api"), "rev-parse", "HEAD"), apiShared, "a repository that had it works on it as it was")
await worktrees.abandon(sharedId)
assert.deepEqual([git(app, "branch", "--list", "fix/shared"), git(api, "branch", "--list", "fix/shared").trim()], ["", "fix/shared"], "giving it back deletes only the empty branch it made, never one that was there")
git(api, "branch", "-D", "fix/shared")
recipe = RecipeSchema.parse({ carry: [".env", ".env.*"], prepare: [INSTALL] })

// Folders that can't have one say what to do instead.
const missingFolder = await projectRepositories(gitRunner, join(root, "gone"))
assert.ok("refusal" in missingFolder)
assert.match(missingFolder.refusal, /exists on this device/)
const plain = join(root, "plain")
mkdirSync(plain)
await assert.rejects(worktrees.prepare(randomUUID(), plain, "x"), /plain isn't in a Git repository.*Choose Project folder/)
const empty = repository("empty", false)
await assert.rejects(worktrees.prepare(randomUUID(), empty, "x"), /no commits yet/)

// Summaries read each repository's facts once a pass and keep what commits decide: each answer still follows the commits.
{
  const summed = repository("summed")
  const id = randomUUID()
  started(id)
  const made = await worktrees.prepare(id, summed, "Summed work")
  await worktrees.list()
  const read = async () => {
    const found = (await worktrees.summaries()).find((summary) => summary.path === made.path)
    assert.ok(found, "the worktree is summarized")
    return found
  }
  let summary = await read()
  assert.deepEqual([summary.ahead, summary.changes, summary.landing.kind, summary.behind?.commits], [0, 0, "empty", 0])
  writeFileSync(join(made.path, "web", "index.ts"), "export const changed = 1\n")
  git(made.path, "add", "web/index.ts")
  summary = await read()
  assert.equal(summary.changes, 1, "a status is read again once the index changes, without waiting for its freshness to run out")
  git(made.path, "commit", "-qam", "Work")
  summary = await read()
  assert.deepEqual([summary.ahead, summary.changes, summary.landing.kind], [1, 0, "open"], "a commit on the branch is read, not an answer kept from before it")
  git(summed, "commit", "-q", "--allow-empty", "-m", "Main moved")
  summary = await read()
  assert.equal(summary.behind?.commits, 1, "main moving is read")
  git(summed, "merge", "-q", "--no-edit", made.branch)
  summary = await read()
  assert.deepEqual([summary.landing.kind, summary.ahead], ["merged", 0], "a merge into main lands it")
  await worktrees.abandon(id).catch(() => undefined)
}

// A spare shares what the main checkout holds rather than writing it: a clone keeps its source's time, which Git's own
// write can't. What differs is Git's to write, and the checkout is whole and clean either way. No start waits for this.
{
  const cloned = repository("cloned")
  mkdirSync(join(cloned, "audits"))
  writeFileSync(join(cloned, "audits", "same.txt"), "unchanged\n")
  writeFileSync(join(cloned, "edited.txt"), "committed\n")
  writeFileSync(join(cloned, "run.sh"), "#!/bin/sh\n", { mode: 0o755 })
  git(cloned, "add", ".")
  git(cloned, "commit", "-q", "-m", "files")
  writeFileSync(join(cloned, "edited.txt"), "uncommitted\n")
  writeFileSync(join(cloned, "ignored.log"), "not tracked\n")
  const long = new Date("2001-02-03T04:05:06Z")
  utimesSync(join(cloned, "audits", "same.txt"), long, long)
  const own = new ThreadWorktreeService({ git: gitRunner, root: join(root, "cloned-worktrees"), threads, setup })
  await own.want(cloned)
  await own.settled()
  const id = randomUUID()
  started(id)
  const made = await own.prepare(id, cloned, "Cloned work")
  assert.equal(made.spare, true, "it came from a spare")
  const at = (file: string) => join(made.path, file)
  assert.equal(git(made.path, "status", "--porcelain"), "", "it's whole and clean, whatever was cloned")
  assert.equal(readFileSync(at("edited.txt"), "utf8"), "committed\n", "a file changed in the main checkout comes from the commit")
  assert.equal(existsSync(at("ignored.log")), false, "and nothing untracked comes along")
  assert.equal(lstatSync(at("run.sh")).mode & 0o111, 0o111, "a file keeps its mode")
  if (process.platform === "darwin") assert.equal(lstatSync(at("audits/same.txt")).mtime.getTime(), long.getTime(), "the same file is the main checkout's, cloned")
  writeFileSync(at("audits/same.txt"), "changed here\n")
  assert.equal(readFileSync(join(cloned, "audits", "same.txt"), "utf8"), "unchanged\n", "and changing it here changes nothing there")
  assert.equal(git(made.path, "status", "--porcelain"), "M audits/same.txt", "and Git sees the change")
  await own.abandon(id).catch(() => undefined)
  await own.settled()
}

// A worktree is read again on its own events (its index or HEAD moved, a turn in it ended), and the windows hear it:
// however often they ask, one nothing happened in is read only past the backstop, a conversation at work in it or
// not. One asked of alone is read then.
{
  const quiet = repository("quiet")
  const id = randomUUID()
  started(id)
  const made = await worktrees.prepare(id, quiet, "Quiet work")
  let now = Date.now()
  let at: string[] = []
  const real = { now: Date.now, readOutput: gitRunner.readOutput, idleOutput: gitRunner.idleOutput }
  let reads = 0
  let closing: () => void | Promise<void> = () => {}
  const pushed: WorktreeSummary[][] = []
  const heard = async (what: string, test: () => boolean) => {
    for (const deadline = performance.now() + 10_000; !test(); await new Promise((resolve) => setTimeout(resolve, 25)))
      if (performance.now() > deadline) throw new Error(`never heard: ${what}`)
  }
  Date.now = () => now
  // Count both the background summaries and the reads an agent waits on.
  gitRunner.readOutput = function (this: typeof gitRunner, cwd, args) {
    if (args[0] === "status" && cwd === made.path) reads++
    return real.readOutput.call(this, cwd, args)
  }
  gitRunner.idleOutput = function (this: typeof gitRunner, cwd, args) {
    if (args[0] === "status" && cwd === made.path) reads++
    return real.idleOutput.call(this, cwd, args)
  }
  try {
    // As the host makes it: what's at work reaches the worktrees only through this.
    const jobs = new HostJobs()
    const subscribed = jobs.demand("summary viewer")
    subscribed.set(true)
    const workspaces = openWorkspaces({
      watch: childBackend(),
      git: gitRunner,
      dataRoot: join(root, "composed"),
      readOnly: false,
      store: threads,
      jobs,
      subscribed,
      emit: (event) => {
        if (event.type === "worktree-summaries") pushed.push(event.summaries)
      },
      inUse: async () => [],
      working: async () => [],
      workingFolders: async () => at,
      conversations: { holding: async () => [], leave: async () => [] },
      cleanup: () => undefined,
    })
    closing = () => workspaces.close()
    const watched = workspaces.worktrees!
    // The pull requests GitHub has for its repository, as the window's ask reads them.
    let pulls: WorktreeBranchPull[] = []
    let pullReads = 0
    const pullsOf = async () => { pullReads++; return pulls }
    const changes = async () => (await watched.summaries(pullsOf)).find((summary) => summary.path === made.path)?.changes
    const passes = async (count: number) => {
      const before = reads
      for (let pass = 0; pass < count; pass++) {
        now += 30_000
        await changes()
      }
      return reads - before
    }
    await passes(1)
    // A quiet worktree is read on its own events alone: however often windows ask, nothing of its moved, so nothing
    // is asked of Git. Past the hour's backstop it's read whatever was heard, should an event have been missed.
    assert.equal(await passes(19), 0, "nine and a half quiet minutes of windows asking read it not once")
    now += 76 * 60_000
    assert.equal(await passes(1), 1, "a quiet worktree is still read now and then")
    // A conversation at work there is read when its turn ends or its index moves, not on every pass meanwhile.
    at = [made.path]
    assert.equal(await passes(4), 0, "a conversation at work there isn't read on every pass")
    at = [join(made.path, "packages")]
    assert.equal(await passes(2), 0, "nor one in a folder inside it")
    at = [dirname(made.path)]
    assert.equal(await passes(2), 0, "nor one in the project folder around it")
    at = []
    await passes(2)
    // A terminal's `git add`, the window left focused and asking nothing: the index's own event reads it, though no
    // sooner than half a minute after it was last read, since every `git status` that refreshes the index moves it too.
    // Read just now (its turn ended), so the gap is measured from here.
    now += 6_000
    const freshRead = reads
    watched.turnEnded(made.path)
    await heard("a read to measure the gap from", () => reads > freshRead)
    await watched.summaries()
    const said = pushed.length
    now += 6_000
    const quickReads = reads
    const beforeIndexPulls = pullReads
    writeFileSync(join(made.path, "new.txt"), "new\n")
    git(made.path, "add", "new.txt")
    await new Promise((resolve) => setTimeout(resolve, 2_500))
    assert.equal(reads, quickReads, "within half a minute of its last read, an index moved alone waits")
    assert.equal(pullReads, beforeIndexPulls, "an index-only event does not forget GitHub lists")
    // Past the gap, the host's own pass (the job a listening window keeps running) says it, nobody asking.
    now += 31_000
    await watched.summaries()
    assert.ok(pushed.slice(said).some((summaries) => summaries.find((summary) => summary.path === made.path)?.changes === 1), "the terminal's git add is told unasked")
    assert.equal(await changes(), 1, "and an ask after it answers what was heard")
    // A pull request opened on GitHub moves nothing here: the host's own pass, which runs while a window listens,
    // reads it once the repository's pull requests are read again, a minute on.
    assert.ok(jobs.list().some((job) => job.name === "say the worktrees' summaries as they change"), "the pass is one of the host's jobs")
    const opened = pushed.length
    pulls = [{ number: 7, title: "Quiet work", url: "https://github.com/acme/quiet/pull/7", branch: made.branch, state: "open", head: "0".repeat(40), checks: null }]
    now += 61_000
    await watched.summaries()
    assert.equal(pushed.slice(opened).flat().find((summary) => summary.path === made.path)?.pull?.number, 7, "the pull request is told without a window asking")
    subscribed.set(false)
    const hiddenReads = pullReads
    now += 61_000
    await watched.summaries()
    assert.equal(pullReads, hiddenReads, "Thread and file events do not poll GitHub without a viewer")
    subscribed.set(true)
    now += 61_000
    await watched.summaries()
    assert.ok(pullReads > hiddenReads, "a visible window resumes GitHub readings")
    // The turn that made them ends there: read again unasked.
    const turnEnds = pushed.length
    writeFileSync(join(made.path, "turn.txt"), "turn\n")
    now += 6_000
    watched.turnEnded(join(made.path, "packages"))
    await heard("the turn's end's summary", () => pushed.slice(turnEnds).some((summaries) => summaries.find((summary) => summary.path === made.path)?.changes === 2))
    // A commit moves its HEAD: heard the same way.
    const committed = pushed.length
    now += 6_000
    git(made.path, "add", "turn.txt")
    git(made.path, "commit", "-qm", "new")
    await heard("the commit's summary", () => pushed.slice(committed).some((summaries) => summaries.find((summary) => summary.path === made.path)?.changes === 0))
    await passes(2)
    const before = reads
    now += 16_000
    // worktree_status reads the files first, then asks for the branch after the file count has settled.
    assert.equal(await checkoutStatuses(gitRunner).read(made.path, { fresh: true }), "")
    assert.equal((await watched.summary(made.path))?.ahead, 1)
    assert.equal(reads - before, 1, "the branch summary must not walk the same checkout again")
  } finally {
    Date.now = real.now
    gitRunner.readOutput = real.readOutput
    gitRunner.idleOutput = real.idleOutput
    await closing()
  }
  await worktrees.abandon(id).catch(() => undefined)
}

// A Fin started from its Apex's worktree takes a spare of the real project: a worktree has none of its own to take.
{
  const own = new ThreadWorktreeService({ git: gitRunner, root: join(root, "spare-home-worktrees"), threads, setup })
  const lone = repository("spare-home")
  await own.want(lone)
  await own.settled()
  const apexId = randomUUID()
  started(apexId)
  const apex = await own.prepare(apexId, lone, "Apex")
  assert.equal(apex.spare, true, "the Apex takes one of the project's")
  await own.settled()
  const finId = randomUUID()
  started(finId)
  writeFileSync(join(apex.path, "work.txt"), "the Apex's\n")
  git(apex.path, "add", ".")
  git(apex.path, "commit", "-q", "-m", "the Apex's work")
  await own.list()
  const fin = await own.prepare(finId, apex.path, "Fin", { kind: "head" })
  assert.equal(fin.spare, true, "a Fin from its worktree takes one too")
  assert.equal(readFileSync(join(fin.path, "work.txt"), "utf8"), "the Apex's\n", "at the commit it asked for")
  assert.equal(git(fin.path, "rev-parse", "--abbrev-ref", "HEAD"), fin.branch, "on its own branch")
  assert.equal(git(fin.path, "status", "--porcelain"), "")
  await own.settled()
  assert.equal(readdirSync(join(root, "spare-home-worktrees", "spares")).filter((name) => name.endsWith(".json")).every((name) => JSON.parse(readFileSync(join(root, "spare-home-worktrees", "spares", name), "utf8")).repoRoot === lone), true, "and spares are kept for the project, not for worktrees")
  for (const id of [finId, apexId]) await own.abandon(id).catch(() => undefined)
  await own.settled()
  // Most Fins start in a project folder's worktree: each repository is matched to the project's own.
  const folder = join(root, "spare-home-suite")
  repository("spare-home-suite/web")
  repository("spare-home-suite/api")
  await own.want(folder)
  await own.settled()
  const suiteApexId = randomUUID()
  started(suiteApexId)
  const suiteApex = await own.prepare(suiteApexId, folder, "Suite Apex")
  assert.equal(suiteApex.spare, true)
  await own.settled()
  const suiteFinId = randomUUID()
  started(suiteFinId)
  await own.list()
  const suiteFin = await own.prepare(suiteFinId, suiteApex.path, "Suite Fin", { kind: "head" })
  assert.equal(suiteFin.spare, true, "a Fin from a project folder's worktree takes one of the project's")
  for (const name of ["web", "api"]) assert.equal(git(join(suiteFin.path, name), "rev-parse", "--abbrev-ref", "HEAD"), suiteFin.branch, `${name} is on its branch`)
  // Its checkout names the project, as its Apex's does, not the Apex's checkout it was started from; its repositories'
  // worktrees are still made from the Apex's, at the commit each had out.
  assert.equal(await mirroredProject(suiteApex.path), folder)
  assert.equal(await mirroredProject(suiteFin.path), folder, "a Fin's checkout names the project its Apex's is of")
  assert.equal(await recipePath(gitRunner, join(root, "recipes"), suiteFin.path), await recipePath(gitRunner, join(root, "recipes"), folder), "and reads the project's recipe")
  await own.attach(suiteFinId)
  assert.deepEqual(threads.worktrees().filter((worktree) => worktree.path.startsWith(`${suiteFin.path}/`)).map(({ path, repoRoot, project }) => ({ path, repoRoot, project })).sort((a, b) => a.path.localeCompare(b.path)), [
    { path: join(suiteFin.path, "api"), repoRoot: join(suiteApex.path, "api"), project: suiteApex.path },
    { path: join(suiteFin.path, "web"), repoRoot: join(suiteApex.path, "web"), project: suiteApex.path },
  ], "its rows still say what it was made from")
  writeFileSync(join(suiteFin.path, "web", "work.txt"), "the Fin's\n")
  git(join(suiteFin.path, "web"), "add", ".")
  git(join(suiteFin.path, "web"), "commit", "-q", "-m", "the Fin's work")
  const finOfFinId = randomUUID()
  started(finOfFinId)
  const finOfFin = await own.prepare(finOfFinId, suiteFin.path, "Fin of the Fin", { kind: "head" })
  assert.equal(await mirroredProject(finOfFin.path), folder, "and a Fin's Fin's, three back")
  assert.equal(readFileSync(join(finOfFin.path, "web", "work.txt"), "utf8"), "the Fin's\n", "started at what the Fin had out")
  for (const id of [finOfFinId, suiteFinId, suiteApexId]) await own.abandon(id).catch(() => undefined)
  await own.settled()
}

// Inputs that differ start from a clone only where npm's lockfiles say what's stale: a package they disagree on goes,
// even at one version, or the install leaves a vendored tarball's old files in place and records the new integrity.
{
  const locked = repository("locked")
  const lock = (tarball: string) => `${JSON.stringify({ lockfileVersion: 3, packages: { "": {}, "node_modules/keeps": { version: "1.0.0", integrity: "same" }, "node_modules/vendored": { version: "0.1.0", resolved: `file:vendor/${tarball}.tgz`, integrity: tarball } } })}\n`
  writeFileSync(join(locked, ".gitignore"), "node_modules\n")
  writeFileSync(join(locked, "package-lock.json"), lock("new"))
  git(locked, "add", ".")
  git(locked, "commit", "-q", "-m", "lock")
  const base = git(locked, "rev-parse", "HEAD")
  writeFileSync(join(locked, "package-lock.json"), lock("old"))
  git(locked, "commit", "-qam", "older tarball")
  for (const name of ["keeps", "vendored"]) {
    mkdirSync(join(locked, "node_modules", name), { recursive: true })
    writeFileSync(join(locked, "node_modules", name, "index.js"), "// the main checkout's\n")
  }
  writeFileSync(join(locked, "node_modules", ".package-lock.json"), "{}\n")
  // What a tool keeps under its packages for itself, an account's among it: never another worktree's, whatever the lockfiles say.
  mkdirSync(join(locked, "node_modules", ".cache", "tool"), { recursive: true })
  writeFileSync(join(locked, "node_modules", ".cache", "tool", "account.json"), "{}\n")
  mkdirSync(join(locked, "node_modules", ".mf"), { recursive: true })
  writeFileSync(join(locked, "node_modules", ".mf", "cf.json"), "{}\n")
  const outputs = { command: "npm install", inputs: ["package-lock.json"], outputs: ["node_modules"], link: true }
  const read = async (from: string) => {
    const id = randomUUID()
    started(id)
    const made = await worktrees.prepare(id, locked, `Locked ${from}`, { kind: "from", ref: base })
    await worktrees.outputs(id)
    await rm(join(made.path, "node_modules"), { recursive: true, force: true })
    return { id, made, carried: await carryOutputs(gitRunner, locked, made.path, [outputs], setup) }
  }
  const { id, made, carried } = await read("npm")
  if (process.platform === "darwin") {
    assert.deepEqual(carried, { carried: [], skipped: ["npm install: package-lock.json differs from the main checkout's, so it installs here, over a clone of what they agree on."] })
    assert.equal(existsSync(join(made.path, "node_modules", "keeps", "index.js")), true, "a package they agree on is cloned")
    assert.equal(lstatSync(join(made.path, "node_modules")).isSymbolicLink(), false, "as its own, never a link to the main checkout's other packages")
    assert.equal(existsSync(join(made.path, "node_modules", "vendored")), false, "one they don't is left for the install, whatever its version")
    assert.equal(existsSync(join(made.path, "node_modules", ".package-lock.json")), false, "and so is npm's record of what's there")
    assert.equal(existsSync(join(made.path, "node_modules", ".cache")), false, "a tool's own state stays the main checkout's")
    assert.equal(existsSync(join(made.path, "node_modules", ".mf")), false, "all of it")
    const sameId = randomUUID()
    started(sameId)
    const same = await worktrees.prepare(sameId, locked, "Locked same", { kind: "from", ref: git(locked, "rev-parse", "HEAD") })
    await worktrees.outputs(sameId)
    await rm(join(same.path, "node_modules"), { recursive: true, force: true })
    await carryOutputs(gitRunner, locked, same.path, [{ ...outputs, link: false }], setup)
    assert.equal(existsSync(join(same.path, "node_modules", "keeps", "index.js")), true, "a clone of the same inputs has every package")
    assert.equal(existsSync(join(same.path, "node_modules", ".package-lock.json")), true, "and npm's record")
    assert.equal(existsSync(join(same.path, "node_modules", ".cache")), false, "and no tool's state either")
    assert.equal(existsSync(join(same.path, "node_modules", ".mf")), false, "none of it")
    await worktrees.abandon(sameId).catch(() => undefined)
  }
  assert.equal((await setup.prepared(made.path)).done["npm install"], undefined, "nothing says the install ran")
  await worktrees.abandon(id).catch(() => undefined)
  const other = { ...outputs, inputs: ["yarn.lock"] }
  writeFileSync(join(locked, "yarn.lock"), "theirs\n")
  const { id: yarnId, made: yarnMade } = await read("yarn")
  await rm(join(yarnMade.path, "node_modules"), { recursive: true, force: true })
  const yarn = await carryOutputs(gitRunner, locked, yarnMade.path, [other], setup)
  assert.deepEqual(yarn, { carried: [], skipped: ["npm install: yarn.lock differs from the main checkout's, so it installs here in full."] })
  assert.equal(existsSync(join(yarnMade.path, "node_modules")), false, "any other lockfile can't say what's stale, so nothing is cloned")
  await worktrees.abandon(yarnId).catch(() => undefined)
}

// Windows ask for summaries every half minute and on focus: one pass runs, and everyone who asked while it ran shares
// the next, which starts after they asked.
{
  const shared = service()
  let lists = 0
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  shared.list = async () => {
    lists++
    await gate
    return { root, worktrees: [] }
  }
  const first = shared.summaries()
  const later = Array.from({ length: 11 }, () => shared.summaries())
  assert.equal(lists, 1, "one pass at a time")
  release()
  await first
  assert.deepEqual(await Promise.all(later), later.map(() => []))
  assert.equal(lists, 2, "those who asked during a pass share one pass after it")
  shared.list = async () => {
    throw new Error("listing failed")
  }
  // An inventory walks every worktree: those asked during one share the next too.
  let walks = 0
  let open!: () => void
  const held = new Promise<void>((resolve) => {
    open = resolve
  })
  shared.list = async () => {
    walks++
    await held
    return { root, worktrees: [] }
  }
  const walking = Array.from({ length: 12 }, () => shared.inventory())
  await Promise.resolve()
  assert.equal(walks, 1, "one inventory at a time")
  open()
  await Promise.all(walking)
  assert.equal(walks, 2, "those who asked during one share one after it")
  // One who asks as soon as a walk ends, with the next already promised, shares that one too: never two at once.
  walks = 0
  let walkingNow = 0
  let mostAtOnce = 0
  let letGo!: () => void
  const walked = new Promise<void>((resolve) => {
    letGo = resolve
  })
  shared.list = async () => {
    walks++
    mostAtOnce = Math.max(mostAtOnce, ++walkingNow)
    await walked
    walkingNow--
    return { root, worktrees: [] }
  }
  let onEnd: Promise<unknown> | undefined
  const firstWalk = shared.inventory().then(() => (onEnd = shared.inventory()))
  const promised = shared.inventory()
  await Promise.resolve()
  letGo()
  await firstWalk
  await Promise.all([promised, onEnd])
  assert.deepEqual([walks, mostAtOnce], [2, 1], "one asking as a walk ends shares the walk already promised")
  shared.list = async () => {
    throw new Error("listing failed")
  }
  await assert.rejects(shared.summaries(), /listing failed/)
  shared.list = async () => ({ root, worktrees: [] })
  assert.deepEqual(await shared.summaries(), [], "a failed pass keeps none after it from running")
}

// Retirement concerns the checkout alone: no recipe command, app stop or Thread-data deletion.
{
  const effects: string[] = []
  const automatic = new ThreadWorktreeService({ git: gitRunner, root: join(root, "worktrees"), threads, inUse: async () => [], working: async () => [], environment: {
    stop: async () => { effects.push("stop") },
    cleanup: async () => { effects.push("cleanup") },
    discard: async () => { effects.push("discard") },
  } })
  const id = randomUUID()
  started(id)
  const source = repository("retirement-only")
  const checkout = await automatic.prepare(id, source, "Finished work")
  await automatic.attach(id)
  await automatic.remove(checkout.path, true)
  assert.deepEqual(effects, [], "retirement leaves apps, recipe cleanup and Thread data alone")
  assert.equal(existsSync(checkout.path), false)
  assert.equal(git(source, "branch", "--list", checkout.branch).trim(), checkout.branch, "retirement keeps the committed branch")
  await automatic.settled()
}

// With no recipe, a worktree still gets the project's instruction files Git ignores, at any depth, from the main
// checkout: what an agent there reads of the project's instructions, an agent here reads too.
{
  const notes = repository("notes")
  appendFileSync(join(notes, ".gitignore"), "CLAUDE.local.md\nAGENTS.local.md\n.claude/CLAUDE.local.md\n.cursor/\n")
  writeFileSync(join(notes, "AGENTS.md"), "committed\n")
  git(notes, "add", ".gitignore", "AGENTS.md")
  git(notes, "commit", "-q", "-m", "instructions")
  mkdirSync(join(notes, ".claude"))
  mkdirSync(join(notes, ".cursor", "rules"), { recursive: true })
  writeFileSync(join(notes, "CLAUDE.local.md"), "mine\n")
  writeFileSync(join(notes, "web", "AGENTS.local.md"), "nested\n")
  writeFileSync(join(notes, ".claude", "CLAUDE.local.md"), "also mine\n")
  writeFileSync(join(notes, ".cursor", "rules", "style.mdc"), "rule\n")
  writeFileSync(join(notes, ".cursor", "mcp.json"), "{}\n")
  const kept = recipe
  recipe = undefined
  const noting = service()
  const noted = await noting.prepare(randomUUID(), notes, "Read the notes")
  recipe = kept
  for (const [file, text] of [["CLAUDE.local.md", "mine\n"], ["web/AGENTS.local.md", "nested\n"], [".claude/CLAUDE.local.md", "also mine\n"], [".cursor/rules/style.mdc", "rule\n"]])
    assert.equal(readFileSync(join(noted.path, file), "utf8"), text, `${file} came along`)
  assert.equal(existsSync(join(noted.path, ".cursor", "mcp.json")), false, "only the rules of an ignored folder")
  assert.equal(existsSync(join(noted.path, ".env")), false, "and nothing a recipe would name")
  assert.equal(noted.copied, 4)
  assert.equal(git(noted.path, "status", "--porcelain"), "", "nothing came along that Git would commit")
  await noting.settled()
}

// A committed recipe someone else wrote carries nothing into a new worktree until the person approves it as written.
{
  const team = repository("team")
  mkdirSync(join(team, ".mako"))
  writeFileSync(join(team, RECIPE_PATH), JSON.stringify({ carry: [".env"] }))
  git(team, "add", RECIPE_PATH)
  git(team, "commit", "-q", "-m", "a recipe from the team")
  let teamApproved: RecipeApproved = {}
  const teamApprovals = new RecipeApprovals(gitRunner, { read: () => teamApproved, write: async (next) => { teamApproved = next } })
  const teamWorktrees = new ThreadWorktreeService({ git: gitRunner, root: join(root, "team-worktrees"), threads, inUse: async () => [], working: async () => [], setup: { ...setup, recipe: (checkout) => projectRecipe(gitRunner, checkout, undefined, teamApprovals) } })
  const unasked = await teamWorktrees.prepare(randomUUID(), team, "Before it's approved")
  assert.equal(existsSync(join(unasked.path, ".env")), false, "nothing the waiting recipe names comes along")
  const waiting = await readProjectRecipe(gitRunner, team, undefined, teamApprovals)
  assert.ok(waiting.kind === "absent" && waiting.unapproved)
  await teamApprovals.approve(waiting.unapproved.project, waiting.unapproved.fingerprint)
  await teamWorktrees.settled()
  const approvedTeam = await teamWorktrees.prepare(randomUUID(), team, "Once it's approved")
  assert.equal(readFileSync(join(approvedTeam.path, ".env"), "utf8"), "API=1\n", "approved, its carry comes along, on a spare made before the approval too")
  await teamWorktrees.settled()
}

await worktrees.settled()
threads.close()
rmSync(root, { recursive: true, force: true })
console.log("thread worktrees: a committed recipe carries nothing until approved; names, subfolder, the recipe's carry and install outputs at any depth, one per conversation, attach, resume, in-use, dirty, branch kept, outside removal, spares (fill, claim, catch up, outputs that no longer fit their inputs, two hosts, orphans, idle), install records that travel only when the main checkout's proves them, virtual environments refused, credentials carried as copies and named at save, legacy secrets read as carry, carry links (a folder of links, a file link, made the worktree's own by worktree_bring, tracked paths refused), big copied folders measured with a link suggested, writes through links told from each checkout's own, a path inside an ignored folder, no recipe means nothing extra, inventory (landed, squashed, empty, dirty, in use, size), summaries (each answer following commits, one pass at a time shared by everyone who asked during the last), review (committed, renamed, untracked, diffs), merge (dirty, conflict, main dirty, merged), continue (moved staged, repeated, kept stash, drifted, one per Thread, joining it, abandoned, cut short, checkout busy), same names at once, loose worktrees, detached and mid-rebase removal, stale staging, the instruction files Git ignores with no recipe, a project folder of several repositories (one checkout mirroring it, its own instruction files, carry by project path, spares mirroring it taken whole and caught up per repository, spares replaced when its repositories change, a linked worktree beside its repository left out, one store row, per-repository review, fork joining, removal together, changes moved per repository, abandoned whole, on one branch it names), refusals")
