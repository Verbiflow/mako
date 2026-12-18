import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Git } from "@mako/git"
import { ThreadStore } from "@mako/host/threads/store"
import { ThreadWorktreeService } from "@mako/host/workspaces/thread-worktrees"

/**
 * A start whose worktree fails part-way gives back everything it made: the `mako/` branch that held its name, the
 * half-made checkout and its receipt. One whose give-back was refused (something ran in the folder), or that a host
 * died in, is given back by the tidy once it's old. A branch named by the start holds no `mako/` branch besides.
 */

const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-create-failure-")))
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()

function repository(name: string): string {
  const path = join(root, name)
  mkdirSync(path, { recursive: true })
  git(path, "init", "-q", "-b", "main")
  git(path, "config", "user.email", "test@example.invalid")
  git(path, "config", "user.name", "Test")
  writeFileSync(join(path, "readme.md"), "hello\n")
  git(path, "add", ".")
  git(path, "commit", "-q", "-m", "first")
  return path
}

/** A post-checkout hook that fails while `failing` is there, so the worktree is added but never finished. */
function failingHook(repo: string): string {
  const hooks = join(root, `${repo.split("/").at(-1)}-hooks`)
  mkdirSync(hooks, { recursive: true })
  const failing = join(hooks, "failing")
  writeFileSync(join(hooks, "post-checkout"), `#!/bin/sh\nif [ -e "${failing}" ]; then echo "hook says no" >&2; exit 1; fi\n`)
  chmodSync(join(hooks, "post-checkout"), 0o755)
  git(repo, "config", "core.hooksPath", hooks)
  writeFileSync(failing, "")
  return failing
}

const threads = new ThreadStore(join(root, "threads.sqlite"))
const busy = new Map<string, string[]>()
const worktreesRoot = join(root, "worktrees")
const service = () => new ThreadWorktreeService({ git: new Git(), root: worktreesRoot, threads, inUse: async (path) => busy.get(path) ?? [] })
const receiptFile = (id: string) => join(worktreesRoot, "receipts", `${id}.json`)
const makoBranches = (repo: string) => git(repo, "branch", "--list", "--format=%(refname:short)", "mako/*")
const registered = (repo: string) => git(repo, "worktree", "list", "--porcelain").split("\n").filter((line) => line.startsWith("worktree ")).length

try {
  const shop = repository("shop")
  const failing = failingHook(shop)
  const worktrees = service()

  // The hook fails after the worktree is added: the start fails, and nothing it made is left.
  const failedId = randomUUID()
  await assert.rejects(worktrees.prepare(failedId, shop, "Fix the cart"), /post-checkout hook failed/)
  await worktrees.settled()
  assert.equal(existsSync(receiptFile(failedId)), false, "its receipt goes")
  assert.equal(makoBranches(shop), "", "the branch that held its name goes")
  const project = readdirSync(worktreesRoot).find((name) => name.startsWith("shop-"))
  assert.ok(project)
  assert.deepEqual(readdirSync(join(worktreesRoot, project)).filter((name) => !name.startsWith(".")), [], "its half-made folder goes")
  // The checkout is removed behind the answer; Git forgets it once that's done.
  for (let tries = 0; registered(shop) > 1 && tries < 50; tries += 1) await new Promise((done) => setTimeout(done, 100))
  assert.equal(registered(shop), 1, "Git no longer lists it")

  // Something running in the half-made folder holds the give-back; the tidy leaves a recent one, and gives back an old one.
  const heldId = randomUUID()
  let heldPath = ""
  const holding = service()
  const original = holding.abandon.bind(holding)
  holding.abandon = async (id: string) => {
    heldPath = JSON.parse(readFileSync(receiptFile(id), "utf8")).path
    busy.set(heldPath, ["a shell"])
    return original(id)
  }
  await assert.rejects(holding.prepare(heldId, shop, "Held open"), /post-checkout hook failed/)
  assert.equal(JSON.parse(readFileSync(receiptFile(heldId), "utf8")).state, "creating", "held, the receipt stays for the tidy")
  assert.equal(existsSync(heldPath), true)
  busy.delete(heldPath)
  const tidier = service()
  await tidier.tidy()
  assert.equal(existsSync(receiptFile(heldId)), true, "a start that may still be under way in another host is left alone")
  const old = new Date(Date.now() - 2 * 60 * 60_000)
  utimesSync(receiptFile(heldId), old, old)
  await tidier.tidy()
  await tidier.settled()
  assert.equal(existsSync(receiptFile(heldId)), false, "an old one is given back")
  assert.equal(existsSync(heldPath), false)
  assert.equal(makoBranches(shop), "")

  // With the hook passing, a start goes ahead, and a ready worktree is never swept as unfinished.
  rmSync(failing)
  const readyId = randomUUID()
  const ready = await worktrees.prepare(readyId, shop, "Works now")
  utimesSync(receiptFile(readyId), old, old)
  await tidier.tidy()
  assert.equal(existsSync(ready.path), true)
  assert.equal(makoBranches(shop), ready.branch)

  // A start on a branch it names makes that branch alone: no `mako/` branch is reserved beside it.
  const named = await worktrees.prepare(randomUUID(), shop, "Named", { kind: "branch", branch: "feature/cart", make: {} })
  assert.equal(named.branch, "feature/cart")
  assert.equal(makoBranches(shop), ready.branch, "only the earlier start's mako/ branch")
  await worktrees.settled()
} finally {
  threads.close()
  rmSync(root, { recursive: true, force: true })
}
console.log("worktree create failure: a failed start gives back its branch, half-made checkout and receipt; a held one is the tidy's once old; a named branch reserves no mako/ branch")
