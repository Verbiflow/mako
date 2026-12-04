import "./lib/scratch-git.mjs"
// A Thread's target branch, proven on Mako's own pinned build of each harness as Mako's live driver launches it, in a
// sealed home against a scripted model (no account; nothing leaves this machine). The Thread works in its worktree;
// origin has a release branch it lacks. The model calls `worktree_update {base: "release/2"}`, which keeps the target
// and merges origin's release branch in, then `pull_request_open`, whose default base must be the target: a script
// standing in for `gh` records the `--base` it was given.
//
// Mako's own copies, as the pinned-builds rule says: downloaded and sha256-checked (`PinnedBuilds.install`) into
// `<root>/home/.mako/harness-builds` or the folder `MAKO_PROOF_BUILDS` names, named by `MAKO_HARNESS_BUILDS`; `PATH`
// holds the `gh` stand-in, a link to Node and the system's folders alone (`pinnedProofPath`), each launch's environment
// is `PinnedBuilds.launch`'s, and every harness process the run starts is Mako's copy by the executable the kernel ran
// (`HarnessProcesses`).
//
//   npx tsx scripts/prove-worktree-target-live.ts --root /tmp/target-proof [--keep] [--evidence <file>] [harness ...]
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { realpathSync } from "node:fs"
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { parseArgs } from "node:util"
import { z } from "zod"

const { values, positionals } = parseArgs({ allowPositionals: true, options: { root: { type: "string" }, keep: { type: "boolean", default: false }, evidence: { type: "string" } } })
assert.ok(values.root, "Pass --root <new scratch folder>")
const root = resolve(values.root)
const store = process.env.MAKO_PROOF_BUILDS ?? join(root, "home", ".mako", "harness-builds")
const bin = join(root, "bin")
const calls = join(root, "gh-calls.jsonl")
await mkdir(store, { recursive: true })
await mkdir(bin, { recursive: true })
// GitHub as a script, as test-git-actions.ts stands in for it: the repository, the signed-in person, and one pull request
// per branch, kept beside the calls it records, so `pr create`'s `--base` is read back.
await writeFile(join(bin, "gh"), `#!/usr/bin/env node
const { appendFileSync, existsSync, readFileSync, writeFileSync } = require("node:fs")
const { execFileSync } = require("node:child_process")
const args = process.argv.slice(2)
appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + "\\n")
const kept = ${JSON.stringify(join(root, "gh-pulls.json"))}
const pulls = existsSync(kept) ? JSON.parse(readFileSync(kept, "utf8")) : []
const branch = () => execFileSync("git", ["branch", "--show-current"], { encoding: "utf8" }).trim()
const out = (value) => process.stdout.write(typeof value === "string" ? value : JSON.stringify(value))
const flag = (name) => args[args.indexOf(name) + 1]
const [a, b] = args
if (a === "--version") out("gh version 2.0.0\\n")
else if (a === "api" && b === "user") out({ login: "you", id: 1 })
else if (a === "api" && b === "repos/{owner}/{repo}") out({ full_name: "o/r", html_url: "https://github.com/o/r", default_branch: "main", allow_squash_merge: true, allow_merge_commit: true, allow_rebase_merge: true })
else if (a === "api" && b.startsWith("repos/{owner}/{repo}/pulls")) out(pulls.filter((pull) => pull.headRefName === branch()).map((pull) => ({ number: pull.number, html_url: pull.url, state: "open", draft: false, title: pull.title, head: { ref: pull.headRefName }, base: { ref: pull.baseRefName } })))
else if (a === "pr" && b === "view") {
  const pull = pulls.find((each) => each.headRefName === branch())
  if (pull) out(pull)
  else { process.stderr.write("no pull requests found for branch " + branch() + "\\n"); process.exit(1) }
} else if (a === "pr" && b === "create") {
  const number = 7 + pulls.length
  pulls.push({ number, title: flag("--title"), body: flag("--body"), state: "OPEN", isDraft: false, url: "https://github.com/o/r/pull/" + number, headRefName: branch(), baseRefName: flag("--base"), mergeable: "MERGEABLE", reviewDecision: "", statusCheckRollup: [], latestReviews: [] })
  writeFileSync(kept, JSON.stringify(pulls))
  out("https://github.com/o/r/pull/" + number + "\\n")
} else { process.stderr.write("gh: not part of this proof\\n"); process.exit(1) }
`)
await chmod(join(bin, "gh"), 0o755)
const { HarnessProcesses, pinnedProofPath } = await import("./lib/pinned-processes.ts")
Object.assign(process.env, { MAKO_HARNESS_BUILDS: store, PATH: await pinnedProofPath(root, [bin]) })
// Mako's executable search reads NVM_BIN, where nvm keeps the person's global codex and grok.
for (const name of ["CODEX_EXECUTABLE", "CLAUDE_CODE_EXECUTABLE", "OPENCODE_BIN_PATH", "DEVIN_CLI_PATH", "NVM_BIN", "NVM_DIR", "NVM_INC"]) delete process.env[name]

const { PinnedBuilds, isPinnedBuild, pinnedExecutable } = await import("@mako/host/harnesses/pinned-builds")
const { HARNESS_BUILDS } = await import("@mako/host/harnesses/harness-builds")
const { claudeRuntime } = await import("@mako/host/harnesses/claude/runtime")
const { startConversationMcp } = await import("@mako/host/tools/conversation-mcp")
const { pullRequestTools, registerPullRequestTools } = await import("@mako/host/git/pull-request-tools")
const { registerWorkspaceTools, repositoryPlace, workspaceTools } = await import("@mako/host/workspaces/tools")
const { ThreadWorktreeService } = await import("@mako/host/workspaces/thread-worktrees")
const { ThreadStore } = await import("@mako/host/threads/store")
const { ThreadIdSchema } = await import("@mako/host/contracts/thread-identity")
const { Git } = await import("@mako/git")
const { admitted } = await import("./fixtures/admitted-start.ts")
const { sealedDrivers } = await import("./fixtures/sealed-drivers.ts")
const { sandboxed } = await import("./harness-sandbox.ts")
const { pointAt, SCRIPTED_GETS } = await import("./scripted-harness-env.ts")
const { scriptedModel } = await import("./scripted-model.ts")
type Call = NonNullable<import("./scripted-model.ts").ScriptedReply["call"]>

const ArgsSchema = z.array(z.string())
const HARNESSES = ["claude", "codex", "grok", "opencode"] as const
const harnesses = positionals.length ? positionals : [...HARNESSES]

/** A `mako` tool call, as each harness calls an MCP tool: Claude after ToolSearch loads it, Codex and OpenCode from code, Grok by `server__tool`. */
function call(harness: string, id: string, tool: string, input: Record<string, string>): Call[] {
  switch (harness) {
    case "claude": return [{ id: `${id}_search`, name: "ToolSearch", arguments: { query: `select:mcp__mako__${tool}`, max_results: 1 } }, { id, name: `mcp__mako__${tool}`, arguments: input }]
    case "codex": return [{ id, name: "exec", input: `text(JSON.stringify(await tools.mcp__mako__${tool}(${JSON.stringify(input)})))` }]
    case "opencode": return [{ id, name: "execute", arguments: { code: `return await tools.mako.${tool}(${JSON.stringify(input)})` } }]
    case "grok": return [{ id, name: `mako__${tool}`, arguments: input }]
    default: throw new Error(`no MCP call shape for ${harness}`)
  }
}

interface Run {
  harness: string
  version: string
  /** The target was kept for the Thread's worktree. */
  kept: boolean
  /** Origin's release fix was merged into the Thread's branch. */
  merged: boolean
  /** `gh pr create` was given the target as its base. */
  base: string | undefined
  /** Each harness process the run started, by the executable the kernel ran. */
  observed: string[]
  failures: string[]
}

const git = new Git()
const threads = new ThreadStore(join(root, "threads.sqlite"))
const worktrees = new ThreadWorktreeService(git, join(root, "mako-worktrees"), threads)
const folders = new Map<string, string>()
const cwd = (id: string) => folders.get(id)
const never = (): never => { throw new Error("not part of this proof") }
const workspace = workspaceTools({ git, cwd, worktrees, moves: { ask: never, answerFor: never }, changed: () => {} })
const pulls = pullRequestTools({ git, place: (id) => repositoryPlace(git, worktrees, id, folders.get(id)!), changed: () => {} })
const servers = await startConversationMcp({ authorizeAgent: () => {} }, async () => null, [
  (server, conversationId) => registerWorkspaceTools(server, workspace, conversationId),
  (server, conversationId) => registerPullRequestTools(server, pulls, conversationId, () => false),
])
const drivers = sealedDrivers()
const builds = new PinnedBuilds({ root: store, progress: () => {} })
const runs: Run[] = []

async function prove(harness: string, sandbox: import("./harness-sandbox.ts").Sandbox): Promise<Run> {
  const version = HARNESS_BUILDS.builds[harness]?.version ?? "none"
  const executable = pinnedExecutable(harness, process.env) ?? ""
  assert.ok(executable && isPinnedBuild(executable), `${harness} resolves Mako's copy, not ${executable}`)
  const run: Run = { harness, version, kept: false, merged: false, base: undefined, observed: [], failures: [] }

  // The project with origin, a release branch origin moved on, and the Thread's worktree with a commit of its own.
  const sh = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.email=p@example.com", "-c", "user.name=P", ...args], { cwd, env: { ...sandbox.env, PATH: process.env.PATH }, encoding: "utf8" }).trim()
  const project = sandbox.project
  const remote = join(sandbox.root, "origin.git")
  const worktree = join(sandbox.root, "worktree")
  await rm(join(project, ".git"), { recursive: true, force: true })
  sh(sandbox.root, "init", "-q", "-b", "main", project)
  await writeFile(join(project, "a.ts"), "export const a = 1\n")
  sh(project, "add", ".")
  sh(project, "commit", "-q", "-m", "base")
  sh(sandbox.root, "init", "-q", "--bare", remote)
  sh(project, "remote", "add", "origin", remote)
  sh(project, "branch", "release/2")
  sh(project, "push", "-q", "origin", "main", "release/2")
  sh(project, "checkout", "-q", "release/2")
  await writeFile(join(project, "fix.ts"), "export const fix = 1\n")
  sh(project, "add", ".")
  sh(project, "commit", "-q", "-m", "a release fix")
  sh(project, "push", "-q", "origin", "release/2")
  sh(project, "checkout", "-q", "main")
  sh(project, "branch", "-D", "release/2")
  const base = sh(project, "rev-parse", "HEAD")
  sh(project, "worktree", "add", "-q", "-b", `thread/${harness}`, worktree)
  await writeFile(join(worktree, "work.ts"), "export const work = 1\n")
  sh(worktree, "add", ".")
  sh(worktree, "commit", "-q", "-m", "the Thread's work")

  const id = randomUUID()
  threads.registerJournal({ conversationId: id, createdAt: Date.now(), bindings: [], harness }, { kind: "service", name: "migration" })
  const thread = ThreadIdSchema.parse(threads.journalPlacement(id)!.thread)
  threads.attachWorktree({ path: worktree, thread, repoRoot: project, project, branch: `thread/${harness}`, base })
  await worktrees.list()
  folders.set(id, worktree)

  const steps: Call[] = [
    ...call(harness, "call_target", "worktree_update", { base: "release/2" }),
    ...call(harness, "call_open", "pull_request_open", { title: "Ship the work on release 2", body: "## Summary\n- The work, on release 2" }),
  ]
  const bodies: string[] = []
  const next = (body: string) => {
    bodies.push(body)
    const step = steps.shift()
    return step ? { call: step } : { text: "Done." }
  }
  // The launch's environment as the host's is: Mako's copy's folder first on a PATH that holds nothing of the person's.
  const env: NodeJS.ProcessEnv = await builds.launch(harness, { ...sandbox.env, MAKO_HARNESS_BUILDS: store, PATH: process.env.PATH }, true)
  const model = await scriptedModel({ reply: next, answers: SCRIPTED_GETS })
  await pointAt(harness, sandbox, model.url, env, "target-probe")
  if (harness === "codex") env.CODEX_HOME = join(sandbox.home, ".codex")
  const driver = drivers.get(harness)
  assert.ok(driver, `no driver for ${harness}`)
  await writeFile(calls, "")
  await rm(join(root, "gh-pulls.json"), { force: true })
  // Claude's resolver runs the build Mako's Agent SDK package ships, of the pinned version, before any pinned copy.
  const claude = claudeRuntime(process.env)
  if (claude?.kind === "bundled") assert.ok(execFileSync(claude.executable, ["--version"], { encoding: "utf8" }).startsWith(`${HARNESS_BUILDS.builds.claude?.version} `), "the SDK's build is the pinned version")
  const watching = new HarnessProcesses(store, claude?.kind === "bundled" ? [claude.executable] : [])
  watching.start()
  try {
    await driver.start(worktree, admitted(harness, {
      conversationId: id, modeId: "access:full", conversationTools: servers.mint(id, id), nativeRouting: () => ({ role: "thread" as const }),
      emit: (event) => {
        if (event.type === "live-permission") {
          const option = event.request.options?.find((candidate) => /allow/i.test(`${candidate.kind} ${candidate.optionId}`)) ?? event.request.options?.[0]
          if (option) void Promise.resolve(driver.permission(id, event.request.id, { kind: "choice", optionId: option.optionId }, { assertCurrent() {}, report() {} })).catch(() => {})
        }
      },
      mcpSnapshot: async () => ({ cwd: worktree, generatedAt: Date.now(), servers: [], providers: [] }),
    }, { env }))
    await driver.prompt(id, "This work goes into release/2: update from it and open the pull request.", [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })
    const deadline = Date.now() + 180_000
    while (Date.now() < deadline && !(steps.length === 0 && bodies.at(-1)?.includes("pull/7"))) await delay(200)
    await delay(1_000)
  } finally {
    const observed = await watching.stop()
    run.observed = [...new Set(observed.map((each) => each.executable))]
    if (!observed.length) run.failures.push("no harness process was seen running under the proof")
    for (const each of observed) if (!each.pinned) run.failures.push(`${each.harness} ran ${each.executable}, not Mako's copy`)
    await Promise.resolve(driver.close(id)).catch(() => {})
    await model.close()
  }

  run.kept = (await worktrees.target(worktree)) === "release/2"
  run.merged = sh(worktree, "log", "--format=%s", "-n", "5").includes("a release fix")
  const created = (await readFile(calls, "utf8")).split("\n").filter(Boolean).map((line) => ArgsSchema.parse(JSON.parse(line))).find((args) => args[0] === "pr" && args[1] === "create")
  run.base = created ? created[created.indexOf("--base") + 1] : undefined
  if (!run.kept) run.failures.push("the target wasn't kept for the worktree")
  if (!run.merged) run.failures.push("origin's release fix wasn't merged into the Thread's branch")
  if (run.base !== "release/2") run.failures.push(`gh pr create was given base ${run.base ?? "none"}`)
  if (!bodies.some((body) => body.includes("now goes into release/2"))) run.failures.push("worktree_update's answer never reached the model")
  return run
}

try {
  for (const harness of harnesses) {
    await builds.install(harness)
    if (!drivers.get(harness)?.available(process.cwd())) throw new Error(`${harness}: Mako's copy is in place but its driver says it isn't available`)
    const run = await sandboxed("mako-target", harness, (sandbox) => prove(harness, sandbox))
    runs.push(run)
    console.log(`${run.failures.length ? "FAIL" : "PASS"} ${harness} ${run.version}: kept ${run.kept}, merged ${run.merged}, pull request base ${run.base}${run.failures.map((failure) => `\n  - ${failure}`).join("")}`)
  }
} finally {
  servers.close()
  for (const driver of drivers.values()) await driver.stop?.()
  threads.close()
  if (values.evidence) await writeFile(values.evidence, JSON.stringify(runs, null, 1))
  if (!values.keep) await rm(root, { recursive: true, force: true })
}
console.log(`\n| harness | pinned build | ran (from ps and lsof) | target kept | merged from origin/release/2 | pull request base |\n|---|---|---|---|---|---|\n${runs.map((run) => `| ${run.harness} | ${run.version} | ${run.observed.map((path) => path.replace(realpathSync(store), "<pinned>").replace(/^.*\/node_modules\//, "<Mako's Agent SDK>/")).join(", ")} | ${run.kept ? "yes" : "no"} | ${run.merged ? "yes" : "no"} | ${run.base ?? "none"} |`).join("\n")}`)
assert.deepEqual(runs.filter((run) => run.failures.length).map((run) => run.harness), [], "every harness set its target and opened its pull request against it")
