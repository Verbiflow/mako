import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { baseStanding } from "@mako/host/base/checkout-since"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { AgentsWorld, type Script } from "./lib/agents-world.ts"

/**
 * A Fin stacked on another's branch (`workspace.base`) hears once when that branch moves under it: new commits, or a
 * rebase or force-push, read from Git's refs when the base Fin's turn ends (`FinDeliveries.baseMoved`). Before this, nothing
 * woke it: no wake on a local branch's move existed (verified on main at the time of the design, and here first).
 */

const root = mkdtempSync(join(tmpdir(), "mako-stacked-base-"))
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(what: string, done: () => boolean, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await pause(10)
  }
}
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" }).trim()
/** A commit on `branch` without checking it out: what a Fin in its own worktree does to its branch. */
function commitOn(repo: string, branch: string, file: string, text: string, parent = `refs/heads/${branch}`): string {
  writeFileSync(join(repo, "scratch.txt"), text)
  const blob = git(repo, "hash-object", "-w", join(repo, "scratch.txt"))
  const base = git(repo, "rev-parse", `${parent}^{tree}`)
  const index = join(repo, ".git", "test-index")
  execFileSync("git", ["read-tree", base], { cwd: repo, env: { ...process.env, GIT_INDEX_FILE: index } })
  execFileSync("git", ["update-index", "--add", "--cacheinfo", `100644,${blob},${file}`], { cwd: repo, env: { ...process.env, GIT_INDEX_FILE: index } })
  const tree = execFileSync("git", ["write-tree"], { cwd: repo, env: { ...process.env, GIT_INDEX_FILE: index }, encoding: "utf8" }).trim()
  const commit = git(repo, "commit-tree", tree, "-p", git(repo, "rev-parse", parent), "-m", `${file}: ${text}`)
  git(repo, "update-ref", `refs/heads/${branch}`, commit)
  return commit
}

try {
  // The reading alone, on a real repository.
  {
    const repo = join(root, "reading")
    execFileSync("mkdir", ["-p", repo])
    git(repo, "init", "-q", "-b", "main")
    writeFileSync(join(repo, "README.md"), "hi\n")
    git(repo, "add", ".")
    git(repo, "commit", "-q", "-m", "first")
    git(repo, "branch", "fin/a")
    commitOn(repo, "fin/a", "a.txt", "a1")
    git(repo, "branch", "fin/b", "fin/a")
    commitOn(repo, "fin/b", "b.txt", "b1")
    assert.equal(await baseStanding(repo, "fin/a", "fin/b"), undefined, "b holds a's tip: nothing moved")
    commitOn(repo, "fin/a", "a.txt", "a2")
    const moved = await baseStanding(repo, "fin/a", "fin/b")
    assert.deepEqual(moved && { ahead: moved.ahead, rewritten: moved.rewritten }, { ahead: 1, rewritten: false }, "one new commit on a")
    // a rebased onto a new main: b's copy of a1 is now another commit on a.
    commitOn(repo, "main", "main.txt", "m1")
    const rebasedA1 = commitOn(repo, "fin/a", "a.txt", "a1", "refs/heads/main")
    git(repo, "update-ref", "refs/heads/fin/a", rebasedA1)
    const rewritten = await baseStanding(repo, "fin/a", "fin/b")
    assert.equal(rewritten?.rewritten, true, "a was rewritten under b")
    assert.equal(await baseStanding(repo, "fin/missing", "fin/b"), undefined, "a branch that isn't there reads as nothing")
  }
  console.log("the reading: nothing when the stacked branch holds the tip, new commits counted, a rewrite seen")

  // Through the engine: fin:b, stacked on fin:a's branch, hears once per tip when fin:a's turn ends with its branch moved.
  {
    const world = new AgentsWorld({
      root: join(root, "engine"),
      script: (async (turn) => {
        if (turn.text.includes("You're fin:")) {
          await turn.world.hold(turn.conversation)
          return "Done."
        }
        return "ok"
      }) satisfies Script,
    })
    const repo = world.root
    git(repo, "init", "-q", "-b", "main")
    writeFileSync(join(repo, "README.md"), "hi\n")
    git(repo, "add", ".")
    git(repo, "commit", "-q", "-m", "first")
    git(repo, "branch", "fin/a")
    git(repo, "branch", "fin/b", "fin/a")
    try {
      const apex = await world.apex("claude", "full")
      const a = await world.agents.start(apex.caller, { brief: { objective: "The API" }, harness: "codex", name: "a", clientKey: "a", cwd: repo, workspace: { branch: "fin/a" } })
      const b = await world.agents.start(apex.caller, { brief: { objective: "Tests on the API" }, harness: "codex", name: "b", clientKey: "b", cwd: repo, workspace: { branch: "fin/b", base: "fin/a" } })
      assert.ok(!("refused" in a) && a.conversation && !("refused" in b) && b.conversation, JSON.stringify([a, b]))
      // Their worktrees as the host records them (this world makes none): both on this repository's refs.
      const edges = world.store.edges().children(world.store.journalPlacement(apex.conversation)!.thread)
      for (const [name, branch] of [["a", "fin/a"], ["b", "fin/b"]] as const) {
        const thread = ThreadIdSchema.parse(edges.find((edge) => edge.name === name)!.child)
        world.store.attachWorktree({ path: repo, thread, repoRoot: repo, project: repo, branch, base: git(repo, "rev-parse", branch) })
      }
      const told = () => world.prompts.filter((prompt) => prompt.conversation === b.conversation && prompt.text.includes("[mako · your base moved]"))
      const queued = () => (world.live.snapshot(b.conversation!)?.requests ?? []).filter((request) => request.text.includes("[mako · your base moved]"))
      await until("both at work", () => world.prompts.some((prompt) => prompt.conversation === a.conversation) && world.prompts.some((prompt) => prompt.conversation === b.conversation))
      commitOn(repo, "fin/a", "api.ts", "v2")
      world.release(a.conversation!)
      await until("b told its base moved", () => queued().length === 1)
      assert.match(queued()[0]!.text, /fin\/a, the branch fin:a works on and you started from, has 1 new commit\. Bring it into yours with worktree_update/)
      // Said once a tip: a's next turn, ending with nothing new, says nothing more.
      world.say(a.conversation!, "Anything else?")
      await until("a's second turn", () => world.prompts.filter((prompt) => prompt.conversation === a.conversation).length === 2)
      world.release(a.conversation!)
      await pause(500)
      assert.equal(queued().length, 1, "once a tip")
      // b takes it after its turn, as a queued message: it isn't cut short.
      world.release(b.conversation!)
      await until("b takes the note", () => told().length === 1)
      assert.equal(told().length, 1)
      await world.agents.stop(apex.caller, { child: "all", reason: "done" })
    } finally {
      await world.close()
    }
  }
  console.log("through the engine: a stacked Fin hears its base moved once a tip, after its turn")
} finally {
  rmSync(root, { recursive: true, force: true })
}
