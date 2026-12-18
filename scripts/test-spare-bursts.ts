import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Git } from "@mako/git"
import { WorktreeSpares } from "@mako/host/workspaces/worktree-spares"

/**
 * A project keeps two spares, and as many as the most Threads it started within ten minutes of the last day: a Thread
 * starting four Fins together found two spares and checked out the other two on the send, every time.
 */

const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-spare-bursts-")))
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
const runner = new Git()

try {
  const repo = join(root, "app")
  mkdirSync(repo)
  git(repo, "init", "-q", "-b", "main")
  git(repo, "config", "user.email", "test@example.invalid")
  git(repo, "config", "user.name", "Test")
  writeFileSync(join(repo, "readme.md"), "hello\n")
  git(repo, "add", ".")
  git(repo, "commit", "-q", "-m", "first")
  const pool = join(root, "worktrees")
  const spares = new WorktreeSpares(runner, pool, () => join(pool, "app-project"))
  const ready = async () => (await spares.recorded()).filter((spare) => spare.state === "ready").length

  await spares.want(repo)
  await spares.settled()
  assert.equal(await ready(), 2, "two, before any start")

  // Four starts at once: two take spares, two find none.
  const taken = await Promise.all(Array.from({ length: 4 }, () => spares.claim(repo)))
  assert.equal(taken.filter(Boolean).length, 2)
  for (const spare of taken) if (spare) await spares.discard(spare)
  const starts = readdirSync(join(pool, "spares")).find((name) => name.endsWith(".starts"))
  assert.ok(starts)
  assert.equal(readFileSync(join(pool, "spares", starts), "utf8").split("\n").filter(Boolean).length, 4, "every start is counted, taken or not")

  await spares.want(repo)
  await spares.settled()
  assert.equal(await ready(), 4, "the refill makes as many as the burst")

  // A burst over a day ago is forgotten: two again.
  const dayAgo = Date.now() - 25 * 60 * 60_000
  writeFileSync(join(pool, "spares", starts), `${dayAgo}\n`.repeat(4))
  const one = await spares.claim(repo)
  assert.ok(one)
  await spares.discard(one)
  for (const spare of await spares.recorded()) await spares.discard(spare)
  await spares.want(repo)
  await spares.settled()
  assert.equal(await ready(), 2)
} finally {
  await runner.close()
  rmSync(root, { recursive: true, force: true })
}
console.log("spare bursts: a project keeps as many spares as its largest burst of starts in the last day, two at least")
