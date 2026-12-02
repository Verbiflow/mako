import "./lib/scratch-git.mjs"
/**
 * Agents' commits and pull requests credit Mako and no harness (`packages/host/src/git/commit-attribution.ts`), through
 * Mako's own Git hooks against real repositories, and in pull request bodies: each hook runs the repository's own first,
 * wherever it keeps them; harness credits come out, a person's co-author stays, and Mako's trailer ends the message once.
 * A pull request an agent opened with its own `gh` is put right as its turn ends (`pull-request-credit.ts`).
 *
 *   npx tsx scripts/test-commit-attribution.ts
 */
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { CommitAttribution, MAKO_BOT, MAKO_TRAILER, coAuthorTrailer, PULL_REQUEST_LINE, creditedBody, withoutCredits } from "../packages/host/src/git/commit-attribution.ts"
import { PullRequestCredit, type BranchPull } from "../packages/host/src/git/pull-request-credit.ts"
import { applyThreadEnvironment } from "../packages/host/src/workspaces/thread-environment.ts"
import { AppKeySchema, type ThreadEnvironment } from "../packages/host/src/contracts/thread-environments.ts"

const root = mkdtempSync(join(tmpdir(), "mako-commit-attribution-"))
const folder = join(root, "mako", "commit-attribution")
// A host of the format before: its hook and a trailers file per conversation, both replaced.
mkdirSync(join(folder, "hooks"), { recursive: true })
mkdirSync(join(folder, "conversations"), { recursive: true })
writeFileSync(join(folder, "hooks", "mako-hook"), "#!/bin/sh\n# Mako's Git hooks for its agents' commits (format 1)\n")
writeFileSync(join(folder, "conversations", "conv.tsv"), "Made-with\tMako (Codex gpt-6.1) · Thread 1a2b3c4d\t\n")
const attribution = new CommitAttribution(folder)
attribution.install()
attribution.install()
assert.ok(!existsSync(join(folder, "conversations")), "the old format's trailers files go")
assert.match(readFileSync(join(folder, "hooks", "mako-hook"), "utf8"), /format 2/, "an older hook is written over")

const CLAUDE_LINE = "🤖 Generated with [Claude Code](https://claude.com/claude-code)"
const CLAUDE_CREDITS = `${CLAUDE_LINE}\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
const CODEX_LINE = "Generated with [Codex](https://openai.com/codex/)."

/** An agent process's environment, as Mako starts one, with a setting of the caller's own already in it. */
function agentEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH, HOME: join(root, "home"), GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "user.name", GIT_CONFIG_VALUE_0: "Agent Person",
    GIT_AUTHOR_EMAIL: "person@example.invalid", GIT_COMMITTER_EMAIL: "person@example.invalid",
    MAKO_COMMIT_ATTRIBUTION: "/an/older/mako/conversations/conv.tsv",
  }
  const environment: ThreadEnvironment = { app: AppKeySchema.parse("folder-0123456789abcdef"), host: "t.thread.localhost", port: 20000, ports: 10, dataDir: join(root, "data"), commits: { hooks: attribution.hooks } }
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
function commit(cwd: string, env: NodeJS.ProcessEnv, text: string, extra: string[] = []) {
  writeFileSync(join(cwd, `f-${Math.random()}`), "x")
  execFileSync("git", ["add", "-A"], { cwd, env })
  const result = spawnSync("git", ["commit", "-q", "-m", text, ...extra], { cwd, env, encoding: "utf8" })
  return { status: result.status, stderr: result.stderr }
}
const message = (cwd: string, env: NodeJS.ProcessEnv) => execFileSync("git", ["log", "-1", "--format=%B"], { cwd, env, encoding: "utf8" }).trimEnd()
const trailers = (cwd: string, env: NodeJS.ProcessEnv) => execFileSync("git", ["log", "-1", "--format=%(trailers:only,unfold)"], { cwd, env, encoding: "utf8" }).trim().split("\n").filter(Boolean)

try {
  const env = agentEnv()
  assert.equal(env.GIT_CONFIG_COUNT, "2", "Mako's hooks setting follows the one already there, once")
  assert.equal(env.GIT_CONFIG_KEY_0, "user.name")
  assert.equal(env.GIT_CONFIG_VALUE_1, attribution.hooks)
  assert.equal(env.MAKO_COMMIT_ATTRIBUTION, undefined, "an older Mako's trailers file isn't carried")

  // A plain repository with its own hooks in .git/hooks: they run first, and a failing one stops the commit.
  const plain = repository("plain")
  hook(join(plain, ".git", "hooks", "commit-msg"), `git interpret-trailers --in-place --if-exists doNothing --trailer "Repo-Hook: ran" "$1"`)
  assert.equal(commit(plain, env, `Add a file\n\nWhy it's needed.\n\n${CLAUDE_CREDITS}`).status, 0)
  assert.equal(message(plain, env), `Add a file\n\nWhy it's needed.\n\nRepo-Hook: ran\n${MAKO_TRAILER}`,
    "Claude Code's credits are gone, the repository's hook ran, and Mako's trailer ends the message")
  assert.equal(commit(plain, env, "Fix the build\n\nCo-authored-by: Codex <noreply@openai.com>").status, 0)
  assert.equal(message(plain, env), `Fix the build\n\nRepo-Hook: ran\n${MAKO_TRAILER}`, "and Codex's")
  assert.equal(commit(plain, env, "Pair on it\n\nCo-authored-by: Ada Lovelace <ada@example.com>\nCo-authored-by: Cursor <cursoragent@cursor.com>").status, 0)
  assert.deepEqual(trailers(plain, env), ["Co-authored-by: Ada Lovelace <ada@example.com>", "Repo-Hook: ran", MAKO_TRAILER], "Cursor's goes, a person's stays")
  assert.equal(commit(plain, env, "Older credits\n\nMade-with: Mako (Codex gpt-6.1) · Thread 1a2b3c4d\nCo-Authored-By: Codex gpt-6.1 <codex@agents.mako.invalid>\nCo-authored-by: Devin AI <158243242+devin-ai-integration[bot]@users.noreply.github.com>").status, 0)
  assert.deepEqual(trailers(plain, env), ["Repo-Hook: ran", MAKO_TRAILER], "Mako's own older trailers and an agent bot's go too")

  hook(join(plain, ".git", "hooks", "pre-commit"), "echo refused by the repository >&2; exit 1")
  const refused = commit(plain, env, "Refused")
  assert.notEqual(refused.status, 0, "a repository hook that fails still stops the commit")
  assert.match(refused.stderr, /refused by the repository/)
  rmSync(join(plain, ".git", "hooks", "pre-commit"))

  // An amend keeps one Mako trailer, last, even when the agent wrote one of its own in the middle.
  execFileSync("git", ["commit", "-q", "--amend", "--no-edit"], { cwd: plain, env })
  assert.deepEqual(trailers(plain, env), ["Repo-Hook: ran", MAKO_TRAILER])
  execFileSync("git", ["commit", "-q", "--amend", "-m", `Amended\n\n${MAKO_TRAILER}\nReviewed-by: Ada Lovelace <ada@example.com>`], { cwd: plain, env })
  assert.deepEqual(trailers(plain, env), ["Reviewed-by: Ada Lovelace <ada@example.com>", "Repo-Hook: ran", MAKO_TRAILER], "Mako's trailer once, at the end")

  // An example in a fenced block stays as written.
  const example = "Document the trailer\n\nAgents used to write:\n\n```\nCo-Authored-By: Claude <noreply@anthropic.com>\n```"
  assert.equal(commit(plain, env, example).status, 0)
  assert.equal(message(plain, env), `${example}\n\nRepo-Hook: ran\n${MAKO_TRAILER}`)

  // A husky repository: its hooks under core.hooksPath in the repository's own config still run.
  const husky = repository("husky")
  mkdirSync(join(husky, ".husky", "_"), { recursive: true })
  execFileSync("git", ["config", "core.hooksPath", ".husky/_"], { cwd: husky })
  hook(join(husky, ".husky", "_", "commit-msg"), `git interpret-trailers --in-place --if-exists doNothing --trailer "Husky: ran" "$1"`)
  assert.equal(commit(husky, env, `In a husky repository\n\n${CLAUDE_CREDITS}`).status, 0)
  assert.deepEqual(trailers(husky, env), ["Husky: ran", MAKO_TRAILER], "the repository's core.hooksPath hook ran, then Mako's")

  // Mako's bot as the author (a cloud Thread whose person chose it, with them as co-author): Mako is credited already.
  const bot = { ...env, GIT_AUTHOR_NAME: "mako-by-verbiflow[bot]", GIT_AUTHOR_EMAIL: MAKO_BOT.email }
  assert.equal(commit(plain, bot, "As the bot\n\nCo-authored-by: Ada Lovelace <ada@example.com>\nCo-authored-by: Codex <noreply@openai.com>").status, 0)
  assert.deepEqual(trailers(plain, bot), ["Co-authored-by: Ada Lovelace <ada@example.com>", "Repo-Hook: ran"], "no second credit for the bot that authored it")

  // An empty message still aborts the commit (in a repository whose own hooks add nothing to it).
  const bare = repository("hookless")
  writeFileSync(join(bare, "g"), "y")
  execFileSync("git", ["add", "-A"], { cwd: bare, env })
  const empty = spawnSync("git", ["commit", "-q", "-m", ""], { cwd: bare, env, encoding: "utf8" })
  assert.notEqual(empty.status, 0, "an empty message isn't made a commit by a trailer")
  // `git commit -v`: what's under the scissors line is Git's, and the message above it is put right.
  const verbose = spawnSync("git", ["commit", "-q", "-v", "-e", "-m", `Verbose\n\n${CLAUDE_CREDITS}`], { cwd: bare, env: { ...env, GIT_EDITOR: "true" }, encoding: "utf8" })
  assert.equal(verbose.status, 0, verbose.stderr)
  assert.equal(message(bare, env), `Verbose\n\n${MAKO_TRAILER}`)

  // The bot the account's gateway names (a local gateway's own App here) is the one credited, and an earlier Mako bot's
  // trailer gives way to it; anything not shaped as a GitHub App's bot is refused before it reaches the hook.
  const local = { name: "mako-local[bot]", email: "1234+mako-local[bot]@users.noreply.github.com" }
  attribution.identify(local)
  assert.equal(attribution.trailer, coAuthorTrailer(local))
  assert.equal(commit(plain, env, `Named by the gateway\n\n${MAKO_TRAILER}`).status, 0)
  assert.deepEqual(trailers(plain, env), ["Repo-Hook: ran", coAuthorTrailer(local)])
  assert.throws(() => attribution.identify({ name: "Mako", email: "x@example.com\"; rm -rf ~" }))
  attribution.identify(MAKO_BOT)
  assert.equal(commit(plain, env, "Named as before").status, 0)
  assert.deepEqual(trailers(plain, env), ["Repo-Hook: ran", MAKO_TRAILER])

  // Off: no Mako trailer and no harness's either; the repository's hooks still run.
  attribution.set({ on: false })
  assert.equal(commit(plain, env, `Uncredited\n\n${CLAUDE_CREDITS}`).status, 0)
  assert.equal(message(plain, env), "Uncredited\n\nRepo-Hook: ran", "off, only the repository's own hook adds anything")
  assert.equal(attribution.credit(`It works.\n\n${CLAUDE_CREDITS}`), "It works.", "and a pull request carries neither")
  attribution.set({ on: true })
  assert.equal(new CommitAttribution(folder).settings().on, true, "the setting is kept")

  // The hook's rules and the host's are one: each line of a corpus is kept or dropped alike.
  const corpus: ReadonlyArray<readonly [string, boolean]> = [
    ["Co-Authored-By: Claude <noreply@anthropic.com>", false],
    ["Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>  ", false],
    ["co-authored-by: Codex <NOREPLY@OPENAI.COM>", false],
    ["Co-authored-by: Cursor Agent <cursoragent@cursor.com>", false],
    ["Co-authored-by: Copilot <175728472+Copilot@users.noreply.github.com>", false],
    ["Co-authored-by: claude[bot] <209825114+claude[bot]@users.noreply.github.com>", false],
    [MAKO_TRAILER, false],
    [CLAUDE_LINE, false],
    [`${CLAUDE_LINE} (84% 3-shotted by claude-opus-5-5)`, false],
    [CODEX_LINE, false],
    ["Generated by Cursor", false],
    ["Made-with: Mako (Codex gpt-6.1) · Thread 1a2b3c4d", false],
    ["Made with Mako (Codex gpt-6.1) · Thread 1a2b3c4d", false],
    [PULL_REQUEST_LINE, false],
    ["Co-authored-by: Ada Lovelace <ada@example.com>", true],
    ["Co-authored-by: Someone <noreply-ada@anthropic.com>", true],
    ["Co-authored-by: Someone <noreply@anthropic.community>", true],
    ["Generated with care", true],
    ["Generated with Claude Code, then rewritten by hand", true],
    [`The tool said ${CODEX_LINE}`, true],
    ["Made with Makoto's help", true],
  ]
  const lines = join(root, "corpus.txt")
  writeFileSync(lines, `${corpus.map(([line]) => line).join("\n")}\n`)
  const kept = execFileSync("awk", ["-f", join(attribution.hooks, "credits.awk"), lines], { encoding: "utf8" }).split("\n").filter(Boolean)
  for (const [line, keeps] of corpus) {
    assert.equal(kept.includes(line), keeps, `the hook ${keeps ? "keeps" : "drops"}: ${line}`)
    assert.equal(withoutCredits(`Text\n${line}`) === `Text\n${line}`.trimEnd(), keeps, `the host ${keeps ? "keeps" : "drops"}: ${line}`)
  }

  // A pull request's body: harness credits out, Mako's line once, last.
  assert.equal(creditedBody(`## Summary\n- It works.\n\n${CLAUDE_LINE}`, true), `## Summary\n- It works.\n\n${PULL_REQUEST_LINE}`)
  const codex = creditedBody(`## Summary\nIt works.\n\n${CODEX_LINE}\n`, true)
  assert.equal(codex, `## Summary\nIt works.\n\n${PULL_REQUEST_LINE}`)
  assert.equal(creditedBody(codex, true), codex, "never twice")
  assert.equal(creditedBody("It works.\n\nMade with Mako (Codex gpt-6.1) · Thread 1a2b3c4d\n", true), `It works.\n\n${PULL_REQUEST_LINE}`, "the older line gives way")
  assert.equal(creditedBody("", true), PULL_REQUEST_LINE, "a pull request opened with no body still says it")
  const fenced = `Steps:\n\n\`\`\`\n${CLAUDE_LINE}\n\n\n\`\`\``
  assert.equal(creditedBody(`${fenced}\n\n${CODEX_LINE}`, false), fenced, "a fenced example stays as written")
  assert.equal(creditedBody(`Keep\r\nthese lines\r\n\r\n${CLAUDE_LINE}\r\n`, true), `Keep\r\nthese lines\n\n${PULL_REQUEST_LINE}`, "a body GitHub's editor saved")

  await pullRequestsPutRight()
  console.log("PASS: agents' commits and pull requests credit Mako and no harness, after the repository's own hooks, once")
} finally {
  rmSync(root, { recursive: true, force: true })
}

/** `pull-request-credit.ts`: what a turn opened or edited with its own `gh` is put right as it ends, and nothing else. */
async function pullRequestsPutRight(): Promise<void> {
  let clock = Date.parse("2026-12-02T10:00:00Z")
  let on = true
  const pulls = new Map<string, BranchPull[]>()
  const asked: string[] = []
  const edits: Array<{ number: number; body: string }> = []
  const logged: string[] = []
  const credit = new PullRequestCredit({
    pushedBranch: async (cwd) => cwd === "/unpushed" ? undefined : "agent/branch",
    pulls: async (cwd, branch) => {
      asked.push(`${cwd} ${branch}`)
      if (cwd === "/failing") throw new Error("GitHub is down")
      return pulls.get(cwd) ?? []
    },
    edit: async (_cwd, number, body) => void edits.push({ number, body }),
    on: () => on,
    now: () => clock,
    log: (said) => void logged.push(said),
  })
  const at = (offsetMs: number) => new Date(clock + offsetMs).toISOString()
  const turn = async (conversation: string, cwd: string, during: () => void) => {
    credit.turnStarted(conversation)
    clock += 60_000
    during()
    await credit.turnEnded(conversation, cwd)
  }

  // Opened during the turn with Codex's credit: reads as pull_request_open would have written it.
  await turn("c1", "/repo", () => pulls.set("/repo", [{ number: 7, body: `Adds it.\n\n${CODEX_LINE}`, createdAt: at(-10_000), updatedAt: at(-10_000) }]))
  assert.deepEqual(edits, [{ number: 7, body: `Adds it.\n\n${PULL_REQUEST_LINE}` }])
  // Opened during the turn by Claude Code, which adds no credit now: Mako's line still goes on.
  await turn("c1", "/repo", () => pulls.set("/repo", [{ number: 8, body: "Adds more.", createdAt: at(-5_000), updatedAt: at(-5_000) }]))
  assert.deepEqual(edits.at(-1), { number: 8, body: `Adds more.\n\n${PULL_REQUEST_LINE}` })
  // The person's pull request, opened long before the turn and only pushed to during it: left as they wrote it.
  const before = edits.length
  await turn("c1", "/repo", () => pulls.set("/repo", [{ number: 9, body: "Mine.", createdAt: at(-86_400_000), updatedAt: at(-1_000) }]))
  assert.equal(edits.length, before, "a body the turn didn't write isn't touched")
  // ...unless the turn edited it and a harness's credit is in it.
  await turn("c1", "/repo", () => pulls.set("/repo", [{ number: 9, body: `Mine, edited.\n\n${CODEX_LINE}`, createdAt: at(-86_400_000), updatedAt: at(-1_000) }]))
  assert.deepEqual(edits.at(-1), { number: 9, body: `Mine, edited.\n\n${PULL_REQUEST_LINE}` })
  // Untouched during the turn, harness credit or not: never changed.
  await turn("c1", "/repo", () => pulls.set("/repo", [{ number: 10, body: `Old.\n\n${CODEX_LINE}`, createdAt: at(-86_400_000), updatedAt: at(-3_600_000) }]))
  assert.equal(edits.length, before + 1)
  // A branch never pushed asks GitHub nothing; nor does a turn Mako didn't see begin.
  const asks = asked.length
  await turn("c2", "/unpushed", () => undefined)
  await credit.turnEnded("never-started", "/repo")
  assert.equal(asked.length, asks, "no reading for a branch with no pull request possible, or a turn not seen")
  // Off: the harness's credit goes, and no Mako line.
  on = false
  await turn("c1", "/repo", () => pulls.set("/repo", [{ number: 11, body: `Off.\n\n${CLAUDE_LINE}`, createdAt: at(-1_000), updatedAt: at(-1_000) }]))
  assert.deepEqual(edits.at(-1), { number: 11, body: "Off." })
  // GitHub failing is logged, never thrown into the turn's end.
  await turn("c1", "/failing", () => undefined)
  assert.ok(logged.some((said) => said.includes("couldn't be read")))
}
