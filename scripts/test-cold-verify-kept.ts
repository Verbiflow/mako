import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { appendFile, mkdir, mkdtemp, rm, unlink, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Git } from "@mako/git"
import { captureMoveCheckpoint, MoveCheckpointError, type CapturedBefore } from "@mako/host/workspaces/move-checkpoint"

/**
 * A verification that starts from the capture's kept files index (`KeptIndex`) answers what one from the live index
 * answers, for every change made after the capture: none, an edit, a new, deleted or newly ignored file, a staged
 * change, an index Git only refreshed, and a tracked file the capture saw deleted that is back, which an ignore rule
 * hides from `add --all`, so only the live index still names it. Nothing changed, it runs no write-tree.
 */
const root = await mkdtemp(join(tmpdir(), "mako-cold-verify-kept-"))
const runs: string[][] = []
const git = new class extends Git {
  override async run(options: Parameters<Git["run"]>[0]) {
    runs.push([...options.args])
    return super.run(options)
  }
}()
const sh = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" }).trim()
const own = [":(literal).env"]

/** A worktree with an unstaged edit, a staged one, an untracked file, a deleted tracked file that's ignored, and an ignored file of its own. */
async function fixture(name: string): Promise<{ worktree: string; repo: string; folder: string }> {
  const repo = join(root, name, "repo"), worktree = join(root, name, "worktree"), folder = join(root, name, "folder")
  await mkdir(repo, { recursive: true }); await mkdir(folder)
  sh(repo, "init", "-q")
  await writeFile(join(repo, ".gitignore"), "*.log\n.env\n")
  await writeFile(join(repo, "a.txt"), "a\n"); await writeFile(join(repo, "b.txt"), "b\n"); await writeFile(join(repo, "kept.log"), "tracked though ignored\n")
  sh(repo, "add", "-f", "."); sh(repo, "commit", "-qm", "base")
  sh(repo, "worktree", "add", "-q", "-b", "cold", worktree)
  await writeFile(join(worktree, "a.txt"), "a edited\n")
  await writeFile(join(worktree, "b.txt"), "b staged\n"); sh(worktree, "add", "b.txt")
  await writeFile(join(worktree, "u.txt"), "untracked\n")
  await unlink(join(worktree, "kept.log"))
  await writeFile(join(worktree, ".env"), "ONLY_HERE=1\n")
  // Quiet for days, as a cold checkout is: no file is as new as the index Git writes next.
  const past = new Date(Date.now() - 86_400_000)
  for (const file of ["a.txt", "b.txt", "u.txt", ".env", ".gitignore"]) await utimes(join(worktree, file), past, past)
  return { worktree, repo, folder }
}

async function verdict(worktree: string, folder: string, previous: CapturedBefore): Promise<string> {
  try {
    return (await captureMoveCheckpoint(git, worktree, folder, undefined, undefined, previous, own)).reused ? "same" : "bundled"
  } catch (error) {
    return error instanceof MoveCheckpointError ? error.kind : `failed: ${String(error)}`
  }
}

const changes: Array<[string, (worktree: string, repo: string) => Promise<void> | void, string]> = [
  ["nothing", () => undefined, "same"],
  ["a deleted tracked file the ignore rules hide is back", (worktree) => writeFile(join(worktree, "kept.log"), "back\n"), "mismatch"],
  ["an edit of the same size", (worktree) => writeFile(join(worktree, "a.txt"), "a EDITED\n"), "mismatch"],
  ["a new untracked file", (worktree) => writeFile(join(worktree, "v.txt"), "new\n"), "mismatch"],
  ["the untracked file deleted", (worktree) => unlink(join(worktree, "u.txt")), "mismatch"],
  ["the untracked file newly ignored", (_, repo) => appendFile(join(repo, ".git", "info", "exclude"), "u.txt\n"), "mismatch"],
  ["a change staged", (worktree) => { sh(worktree, "add", "a.txt") }, "mismatch"],
  ["the index only refreshed", async (worktree) => { await utimes(join(worktree, "b.txt"), new Date(), new Date()); sh(worktree, "status", "--porcelain") }, "same"],
  ["its own ignored file edited", (worktree) => writeFile(join(worktree, ".env"), "ONLY_HERE=2\n"), "mismatch"],
]

try {
  for (const [name, change, expected] of changes) {
    const { worktree, repo, folder } = await fixture(name.replace(/\W+/g, "-"))
    const first = await captureMoveCheckpoint(git, worktree, folder, undefined, undefined, undefined, own, [], { keep: true })
    assert.ok(first.kept, "a plain capture keeps its files index")
    await change(worktree, repo)
    const proof = { checkpoint: first.checkpoint, trees: first.trees, verifyOnly: true }
    const fromLive = await verdict(worktree, folder, proof)
    runs.length = 0
    const fromKept = await verdict(worktree, folder, { ...proof, kept: first.kept })
    assert.equal(fromLive, expected, `${name}: from the live index`)
    assert.equal(fromKept, fromLive, `${name}: from the kept index as from the live one`)
    if (name === "nothing") assert.equal(runs.filter((args) => args.includes("write-tree")).length, 0, "nothing changed: no write-tree")
  }
  console.log(`PASS: a verification from the kept files index answers as one from the live index for ${changes.length} kinds of change, a deleted ignored file come back among them, and with nothing changed runs no write-tree`)
} finally {
  await git.close()
  await rm(root, { recursive: true, force: true })
}
