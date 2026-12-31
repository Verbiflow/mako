import "./scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

/** Make the history through the index so a large deletion needs no large working tree. */
export function largeResumeBranch(repo: string, count: number) {
  mkdirSync(repo, { recursive: true })
  const env = { ...process.env, GIT_AUTHOR_NAME: "Fin", GIT_AUTHOR_EMAIL: "fin@example.com", GIT_COMMITTER_NAME: "Fin", GIT_COMMITTER_EMAIL: "fin@example.com" }
  const git = (args: string[], input?: string) => execFileSync("git", args, { cwd: repo, encoding: "utf8", env, input }).trim()
  git(["init", "-q", "-b", "fin"])
  const blob = git(["hash-object", "-w", "--stdin"], "generated\n")
  const paths = Array.from({ length: count }, (_, i) => `generated assets/東京 ${i} ${"long name ".repeat(8)}model.json`)
  git(["update-index", "-z", "--index-info"], paths.map(path => `100644 ${blob}\t${path}\0`).join(""))
  writeFileSync(join(repo, "old.txt"), "rename this\n")
  git(["add", "old.txt"])
  git(["commit", "-qm", "Base"])
  git(["mv", "old.txt", "new 東京.txt"])
  git(["commit", "-qm", "Delete assets and rename", "-a"])
  git(["read-tree", "HEAD^"])
  git(["update-index", "--force-remove", "--", paths.at(-1)!])
  git(["update-index", "--add", "--cacheinfo", "100644", git(["hash-object", "-w", "--stdin"], "shared\n"), "new 東京.txt"])
  const main = git(["commit-tree", git(["write-tree"]), "-p", "HEAD^", "-m", "Update shared assets"])
  git(["update-ref", "refs/remotes/origin/main", main])
  git(["read-tree", "HEAD"])
  return paths
}

/** A failed Fin on this branch can change a missing pin and take a fresh message in the same conversation. */
export async function resumeAfterAccountRemoval(repo: string, failure: "report" | "provider") {
  const { AgentsWorld } = await import("./agents-world.ts")
  const accounts = [{ name: "default" }, { name: "work" }]
  const world = new AgentsWorld({
    root: repo, accounts: { claude: accounts },
    script: async turn => {
      if (turn.text.includes("You're fin:labels")) {
        if (failure === "provider") turn.world.endWith(turn.conversation, { fail: "Work failed" })
        else await turn.world.agents.report(turn.world.caller(turn.conversation), { status: "failed", summary: "Work failed", clientKey: "failed" })
      }
      return "Done"
    },
  })
  try {
    const { caller, conversation: apex } = await world.apex("cursor", "full")
    const target = { child: "labels", harness: "claude" }
    const started = await world.agents.start(caller, { name: target.child, harness: target.harness, account: "work", brief: { objective: "Label assets" }, cwd: repo, clientKey: "start" })
    assert.ok(!("refused" in started) && started.conversation)
    const conversation = started.conversation
    await world.settle()
    const state = world.agents.roster(apex).find(row => row.child?.name === target.child)?.child?.state
    assert.ok(state?.kind === "ended" && state.outcome === "failed")
    accounts.pop()
    const refused = await world.agents.move(caller, { ...target, clientKey: "implicit" })
    assert.ok("refused" in refused && refused.refused === "unavailable")
    assert.equal(world.live.pinnedAccount(conversation, target.harness), "work")
    const moved = await world.agents.move(caller, { ...target, account: "default", clientKey: "choose" })
    assert.ok(!("refused" in moved) && moved.moved[0]?.state === "moved")
    assert.equal(world.live.pinnedAccount(conversation, target.harness), "default")
    const prompts = () => world.prompts.filter(p => p.conversation === conversation)
    assert.equal(prompts().length, 1)
    const sent = await world.agents.send(caller, { to: target.child, text: "Continue labeling", clientKey: "fresh" })
    assert.ok(!("refused" in sent))
    await world.settle()
    assert.equal(prompts().length, 2)
    assert.match(prompts()[1]!.text, /Continue labeling[\s\S]*1 ahead of origin\/main and 1 behind/)
    assert.equal(world.launches.filter(l => l.conversation === conversation).at(-1)?.account, "default")
  } finally {
    await world.close()
  }
}
