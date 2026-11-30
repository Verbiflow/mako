/**
 * Agents' commits name the harness, model and Thread that made them (`packages/host/src/git/commit-attribution.ts`),
 * through Mako's own Git hooks, against real repositories: each hook runs the repository's own first, wherever it
 * keeps them, and a trailer already there is never added twice.
 *
 *   npx tsx scripts/test-commit-attribution.ts
 */
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { CommitAttribution, withPullRequestLine, type CommitPlace } from "../packages/host/src/git/commit-attribution.ts"
import type { HarnessCommits } from "../packages/host/src/harnesses/harness-definition.ts"
import { applyThreadEnvironment } from "../packages/host/src/workspaces/thread-environment.ts"
import { AppKeySchema, type ThreadEnvironment } from "../packages/host/src/contracts/thread-environments.ts"

const root = mkdtempSync(join(tmpdir(), "mako-commit-attribution-"))
const COMMITS: Record<string, HarnessCommits> = {
  codex: { signs: false, name: "Codex", email: "codex@agents.mako.invalid" },
  claude: { signs: true, name: "Claude" },
}
const LABELS: Record<string, string> = { codex: "Codex", claude: "Claude Code" }
const APP_KEY = "folder-0123456789abcdef"
const THREAD = "1a2b3c4d-0000-4000-8000-000000000001"
const APEX = "5e6f7a8b-0000-4000-8000-000000000002"
const places = new Map<string, CommitPlace>([["conv-thread", { thread: THREAD }], ["conv-fin", { thread: THREAD, apex: APEX }]])
const attribution = new CommitAttribution({
  root: join(root, "mako", "commit-attribution"),
  harnessLabel: (harness) => LABELS[harness] ?? harness,
  commits: (harness) => COMMITS[harness],
  place: (conversation) => places.get(conversation),
})
attribution.install()
attribution.install()

/** An agent process's environment, as Mako starts one, with a setting of the caller's own already in it. */
function agentEnv(conversation: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH, HOME: join(root, "home"), GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "user.name", GIT_CONFIG_VALUE_0: "Agent Person",
    GIT_AUTHOR_EMAIL: "person@example.invalid", GIT_COMMITTER_EMAIL: "person@example.invalid",
  }
  const environment: ThreadEnvironment = { app: AppKeySchema.parse(APP_KEY), host: "t.thread.localhost", port: 20000, ports: 10, dataDir: join(root, "data"), commits: { hooks: attribution.hooks, file: attribution.file(conversation) } }
  applyThreadEnvironment(env, environment)
  // Applied twice, as a relaunch's environment is: Mako's setting goes in once.
  applyThreadEnvironment(env, environment)
  return env
}

mkdirSync(join(root, "home"), { recursive: true })
function repository(name: string): string {
  const path = join(root, name)
  mkdirSync(path, { recursive: true })
  execFileSync("git", ["init", "-q", "-b", "main", path], { env: { PATH: process.env.PATH, HOME: join(root, "home") } })
  return path
}
function hook(path: string, body: string): void {
  writeFileSync(path, `#!/bin/sh\n${body}\n`)
  chmodSync(path, 0o755)
}
function commit(cwd: string, env: NodeJS.ProcessEnv, message: string, extra: string[] = []): { status: number | null; stderr: string } {
  writeFileSync(join(cwd, `f-${Math.random()}`), "x")
  execFileSync("git", ["add", "-A"], { cwd, env })
  const result = spawnSync("git", ["commit", "-q", "-m", message, ...extra], { cwd, env, encoding: "utf8" })
  return { status: result.status, stderr: result.stderr }
}
const trailers = (cwd: string, env: NodeJS.ProcessEnv) => execFileSync("git", ["log", "-1", "--format=%(trailers:only,unfold)"], { cwd, env, encoding: "utf8" }).trim().split("\n").filter(Boolean)

try {
  const env = agentEnv("conv-thread")
  assert.equal(env.GIT_CONFIG_COUNT, "2", "Mako's hooks setting follows the one already there, once")
  assert.equal(env.GIT_CONFIG_KEY_0, "user.name")

  // A plain repository with its own hooks in .git/hooks: they run first, and a failing one stops the commit.
  const plain = repository("plain")
  hook(join(plain, ".git", "hooks", "commit-msg"), `git interpret-trailers --in-place --if-exists doNothing --trailer "Repo-Hook: ran" "$1"`)
  attribution.note("conv-thread", { harness: "codex", model: "gpt-6.1-sol" })
  assert.equal(commit(plain, env, "Add a file").status, 0)
  assert.deepEqual(trailers(plain, env), [
    "Repo-Hook: ran",
    "Made-with: Mako (Codex gpt-6.1-sol) · Thread 1a2b3c4d",
    "Co-Authored-By: Codex gpt-6.1-sol <codex@agents.mako.invalid>",
  ], "the repository's hook ran, then Mako's trailers: harness, model, Thread, and a co-author for a harness that adds none")
  hook(join(plain, ".git", "hooks", "pre-commit"), "echo refused by the repository >&2; exit 1")
  const refused = commit(plain, env, "Refused")
  assert.notEqual(refused.status, 0, "a repository hook that fails still stops the commit")
  assert.match(refused.stderr, /refused by the repository/)
  rmSync(join(plain, ".git", "hooks", "pre-commit"))

  // An amend keeps one of each.
  execFileSync("git", ["commit", "-q", "--amend", "--no-edit"], { cwd: plain, env })
  assert.equal(trailers(plain, env).filter((line) => line.startsWith("Made-with:")).length, 1, "an amend adds no second Made-with")
  assert.equal(trailers(plain, env).filter((line) => /^co-authored-by:/i.test(line)).length, 1, "nor a second co-author")

  // A harness switch mid-Thread names the new one at once, and one that signs its own commits gets no second co-author.
  attribution.note("conv-thread", { harness: "claude", model: "claude-opus-5-5" })
  assert.equal(commit(plain, env, "Claude's change\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>").status, 0)
  const claude = trailers(plain, env)
  assert.ok(claude.includes("Made-with: Mako (Claude Code claude-opus-5-5) · Thread 1a2b3c4d"), "the switch is named")
  assert.equal(claude.filter((line) => /^co-authored-by:/i.test(line)).length, 1, "the harness's own co-author stands alone")

  // A husky repository: its hooks under core.hooksPath in the repository's own config still run.
  const husky = repository("husky")
  mkdirSync(join(husky, ".husky", "_"), { recursive: true })
  execFileSync("git", ["config", "core.hooksPath", ".husky/_"], { cwd: husky })
  hook(join(husky, ".husky", "_", "commit-msg"), `git interpret-trailers --in-place --if-exists doNothing --trailer "Husky: ran" "$1"`)
  attribution.note("conv-thread", { harness: "codex", model: "gpt-6.1-sol" })
  assert.equal(commit(husky, env, "In a husky repository").status, 0)
  assert.ok(trailers(husky, env).includes("Husky: ran"), "the repository's core.hooksPath hook ran")
  assert.ok(trailers(husky, env).some((line) => line.startsWith("Made-with: Mako (Codex")), "and Mako's trailer after it")

  // A Fin names its Apex's Thread too; only IDs, never a title.
  const fin = agentEnv("conv-fin")
  attribution.note("conv-fin", { harness: "codex", model: "gpt-6.1-sol" })
  assert.equal(commit(plain, fin, "A Fin's change").status, 0)
  assert.ok(trailers(plain, fin).includes("Made-with: Mako (Codex gpt-6.1-sol) · Fin 1a2b3c4d of Thread 5e6f7a8b"))
  assert.equal(attribution.pullRequestLine("conv-fin"), "Made with Mako (Codex gpt-6.1-sol) · Fin 1a2b3c4d of Thread 5e6f7a8b")

  // An empty message still aborts the commit (in a repository whose own hooks add nothing to it).
  const bare = repository("hookless")
  writeFileSync(join(bare, "g"), "y")
  execFileSync("git", ["add", "-A"], { cwd: bare, env })
  const empty = spawnSync("git", ["commit", "-q", "-m", ""], { cwd: bare, env, encoding: "utf8" })
  assert.notEqual(empty.status, 0, "an empty message isn't made a commit by a trailer")

  // Off: no trailers, no pull request line; the repository's hooks still run.
  attribution.set({ on: false })
  assert.equal(commit(plain, env, "Unattributed").status, 0)
  assert.deepEqual(trailers(plain, env), ["Repo-Hook: ran"], "off, only the repository's own hook adds anything")
  assert.equal(attribution.pullRequestLine("conv-thread"), undefined)
  attribution.set({ on: true })
  assert.equal(new CommitAttribution({ root: join(root, "mako", "commit-attribution"), harnessLabel: String, commits: () => undefined, place: () => undefined }).settings().on, true, "the setting is kept")

  // A pull request's body ends with the line once.
  const body = withPullRequestLine("## Summary\nIt works.", attribution.pullRequestLine("conv-thread"))
  assert.equal(body, "## Summary\nIt works.\n\nMade with Mako (Codex gpt-6.1-sol) · Thread 1a2b3c4d\n")
  assert.equal(withPullRequestLine(body, attribution.pullRequestLine("conv-thread")), body, "never twice")
  console.log("PASS: agents' commits name the harness, model and Thread through Mako's hooks, after the repository's own, once each")
} finally {
  rmSync(root, { recursive: true, force: true })
}
