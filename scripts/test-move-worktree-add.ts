import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PassThrough } from "node:stream"
import { after, test } from "node:test"
import { Git, type GitTrace } from "@mako/git"
import { followHostLog } from "@mako/host/base/host-log"
import { markedWorktrees } from "@mako/host/workspaces/discard-worktree"
import { createMoveWorktree } from "@mako/host/workspaces/move-checkpoint"
import { removeScratch } from "./lib/remove-scratch.mjs"

/**
 * The worktrees a move makes, several at once in one repository (a Thread moves with its Fins). Git makes a
 * worktree's `commondir` and then writes it, and every `git worktree add` reads the `commondir` of each worktree
 * there is, so one that starts in between fails. Mako's adds take the repository's turn instead.
 */
const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-move-add-")))
const traces: Array<GitTrace & { end: number }> = []
/** Told as each `worktree add` is asked for, once `Git` has either started it or put it in the repository's line. */
let asked = () => {}
const git = new class extends Git {
  override run(options: Parameters<Git["run"]>[0]) {
    const running = super.run(options)
    if (options.args.includes("worktree") && options.args.includes("add")) asked()
    return running
  }
}({ trace: (trace) => traces.push({ ...trace, end: performance.now() }) })
after(() => {
  git.close()
  removeScratch(root)
})

const sh = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" }).trim()
function repository(name: string): string {
  const repo = join(root, name)
  sh(root, "init", "--quiet", repo)
  writeFileSync(join(repo, "a.txt"), "x\n")
  sh(repo, "add", ".")
  sh(repo, "commit", "--quiet", "-m", "base")
  return repo
}
const adds = (repo: string) => traces.filter((trace) => trace.cwd === repo && trace.args.includes("worktree") && trace.args.includes("add"))

test("a move's worktree waits for one still being added, whose commondir is made and not yet written", async () => {
  const repo = repository("held")
  await createMoveWorktree(git, repo, join(root, "held-trees", "fin-0"))
  // The moment inside another add, held still: the repository's turn is taken and `commondir` is empty.
  // `update-ref --stdin` keeps the turn until its input ends.
  const common = join(repo, ".git", "worktrees", "fin-0", "commondir")
  const written = readFileSync(common)
  const input = new PassThrough()
  const adding = git.run({ cwd: repo, args: ["update-ref", "--stdin"], input })
  writeFileSync(common, "")

  const both = new Promise<void>((done) => {
    let count = 0
    asked = () => { if (++count === 2) done() }
  })
  const making = Promise.allSettled(["fin-1", "fin-2"].map((name) => createMoveWorktree(git, repo, join(root, "held-trees", name))))
  await both
  // In line, they can't have read it yet. Not in line, they're reading it now: let them finish.
  if (git.activity().writesQueued < 2) await making
  writeFileSync(common, written)
  input.end()
  await adding
  for (const made of await making) if (made.status === "rejected") throw made.reason
})

test("worktrees made at once in one repository are added one at a time, each whole", async () => {
  const repo = repository("together")
  const hook = join(repo, ".git", "hooks", "post-checkout")
  writeFileSync(hook, "#!/bin/sh\necho \"$1 $2 $3\" > hooked.txt\n", { mode: 0o755 })
  const paths = Array.from({ length: 6 }, (_, at) => join(root, "together-trees", `fin-${at}`))
  const made = await Promise.all(paths.map((path) => createMoveWorktree(git, repo, path)))
  const head = sh(repo, "rev-parse", "HEAD")
  for (const [at, path] of paths.entries()) {
    assert.equal(made[at]!.head, head)
    assert.equal(made[at]!.gitDir, sh(path, "rev-parse", "--absolute-git-dir"))
    assert.equal(readFileSync(join(path, "a.txt"), "utf8").trim(), "x")
    assert.equal(sh(path, "status", "--porcelain"), "?? hooked.txt", "the files and index are HEAD's, and the repository's hook ran")
    assert.equal(sh(path, "rev-parse", "--abbrev-ref", "HEAD"), "HEAD", "detached")
    assert.equal(readFileSync(join(path, "hooked.txt"), "utf8").trim(), `${"0".repeat(head.length)} ${head} 1`)
  }
  const ran = adds(repo).sort((a, b) => a.end - b.end)
  assert.equal(ran.length, paths.length)
  for (let at = 1; at < ran.length; at += 1) assert.ok(ran[at]!.end - ran[at]!.ms >= ran[at - 1]!.end, "an add began before the last one ended")
})

test("a worktree whose files can't be written isn't left behind", async () => {
  const repo = repository("unwritable")
  writeFileSync(join(repo, ".gitattributes"), "a.txt filter=broken\n")
  sh(repo, "add", ".")
  sh(repo, "commit", "--quiet", "-m", "filtered")
  sh(repo, "config", "filter.broken.smudge", "false")
  sh(repo, "config", "filter.broken.required", "true")
  const path = join(root, "unwritable-trees", "fin-0")
  await assert.rejects(createMoveWorktree(git, repo, path), /smudge filter broken failed/)
  assert.equal(existsSync(path), false)
  assert.equal(sh(repo, "worktree", "list", "--porcelain").split("\n").filter((line) => line.startsWith("worktree ")).length, 1)
})

test("one made under a mark isn't left behind either, though Git keeps a locked worktree from being removed", async () => {
  const repo = repository("marked")
  const hook = join(repo, ".git", "hooks", "post-checkout")
  writeFileSync(hook, "#!/bin/sh\necho made > generated.txt\nexit 3\n", { mode: 0o755 })
  const path = join(root, "marked-trees", "fin-0")
  await assert.rejects(createMoveWorktree(git, repo, path, { mark: "Mako is making this" }))
  assert.equal(existsSync(path), false)
  assert.deepEqual(await markedWorktrees(git, repo, "Mako is making this"), [])
  assert.equal(sh(repo, "worktree", "list", "--porcelain").split("\n").filter((line) => line.startsWith("worktree ")).length, 1)
  // Its files written, it's the caller's to unlock.
  rmSync(hook)
  await createMoveWorktree(git, repo, path, { mark: "Mako is making this" })
  assert.deepEqual(await markedWorktrees(git, repo, "Mako is making this"), [{ path }])
})

test("one whose files won't go keeps its mark, and says so, for the next try to find", { skip: process.platform === "win32" }, async (t) => {
  const repo = repository("stuck")
  writeFileSync(join(repo, ".git", "hooks", "post-checkout"), "#!/bin/sh\nmkdir held && echo x > held/file && chmod 500 held\nexit 3\n", { mode: 0o755 })
  const path = join(root, "stuck-trees", "fin-0")
  const said: string[] = []
  t.after(followHostLog(({ message }) => said.push(message)))
  await assert.rejects(createMoveWorktree(git, repo, path, { mark: "Mako is making this" }), (error: Error) => !/EACCES/.test(error.message), "it's the hook that failed")
  chmodSync(join(path, "held"), 0o700)
  assert.deepEqual(await markedWorktrees(git, repo, "Mako is making this"), [{ path }])
  assert.deepEqual(said, ["a worktree whose files couldn't be written isn't taken away yet"])
})
