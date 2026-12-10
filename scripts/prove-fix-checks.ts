import "./lib/scratch-git.mjs"
import { execFile, spawn, type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { parseArgs, promisify } from "node:util"
import { z } from "zod"
import { USER_AUTOMATIONS } from "@mako/host/contracts/automations"
import { invokeRuntime, probeRuntime } from "@mako/host/transport/connection"
import { runtimeLocation } from "@mako/host/transport/service"
import { assertOwnHarnessStores } from "./lib/proof-host.ts"
import { removeScratch } from "./lib/scratch-processes.mjs"
import { scratchHostHome } from "./scratch-harness-home.ts"

/**
 * Fix failing checks, the default Mako turns on for every person, end to end on a real harness and model, on a host of
 * its own in a scratch home signed in as the person. GitHub is a stand-in `gh` (`GH_PATH`) over a bare repository the
 * project pushes to (its `origin` is a github.com address Git rewrites to that repository): it lists each pull request
 * this proof opens, and its one check runs the project's `check.js` on the head pushed, a pending check first, as CI
 * would. Nothing touches GitHub. Spends model calls: two short seeding turns, one fix turn and one fix run.
 *
 *   npx tsx scripts/prove-fix-checks.ts --out <folder> [--harness claude] [--port 22593] [--stop <file>]
 *
 * 1. A fresh profile has Fix failing checks on, as the person's own.
 * 2. A Thread's branch gets a commit that breaks the check, pushed, and a pull request. Its check goes pending, then
 *    fails: the Thread, idle, gets one message, fixes it and pushes, and the new head's check passes. No second message.
 * 3. Another Thread's pull request fails the same way after the Thread is archived: a run of the automation fixes it in
 *    the pull request's checkout and pushes, and its usage is kept (what sizes the token budget).
 *
 * With `--port`, a web desk on that port serves the host from the start, for screenshots, until the file `--stop` names
 * exists. Every step's evidence goes to `--out/findings.json`.
 */
const { values } = parseArgs({ options: { out: { type: "string" }, harness: { type: "string", default: "claude" }, port: { type: "string" }, stop: { type: "string" } } })
if (!values.out) throw new Error("--out <folder> says where the proof's files go")
const out = resolve(values.out)
const harness = values.harness!
const repo = resolve(import.meta.dirname, "..")
const root = await mkdtemp(join(tmpdir(), "mako-prove-fix-checks-"))
const scratch = scratchHostHome(root)
const dataRoot = join(root, "data")
const project = join(root, "project")
const remote = join(root, "remote.git")
const ghState = join(root, "gh-state.json")
const location = runtimeLocation(dataRoot)
const CLIENT = randomUUID()
const run = promisify(execFile)
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))
const FULL = new Map([["claude", "bypassPermissions"], ["codex", "access:full"], ["grok", "access:full"], ["devin", "bypass"], ["opencode", "access:full"]])

const Json = z.json()
type Json = z.infer<typeof Json>
// Evidence comes in as the JSON text of what the host answered and is kept as parsed JSON for whoever reads it.
const findings: { step: string; ok: boolean; evidence: Json }[] = []
async function found(step: string, ok: boolean, evidence: string): Promise<void> {
  findings.push({ step, ok, evidence: Json.parse(JSON.parse(evidence)) })
  console.log(`${ok ? "PROVED" : "NOT PROVED"} ${step}: ${evidence.slice(0, 800)}`)
  await writeFile(join(out, "findings.json"), JSON.stringify(findings, null, 2))
}

async function until<T>(what: string, read: () => Promise<T | undefined> | T | undefined, timeoutMs = 300_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  let failed: unknown
  for (;;) {
    let value: T | undefined
    try {
      value = await read()
    } catch (error) {
      failed = error
    }
    if (value !== undefined && value !== false) return value
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`, { cause: failed })
    await pause(3_000)
  }
}

/**
 * The stand-in `gh`: what Mako's reads and the pull request tools ask, answered from `gh-state.json` and the bare
 * repository. A head's check is pending for its first 20 seconds, then runs `node check.js` in an export of that head.
 */
const FAKE_GH = String.raw`
const { execFileSync } = require("node:child_process")
const { mkdtempSync, readFileSync, writeFileSync, rmSync } = require("node:fs")
const { join } = require("node:path")
const { tmpdir } = require("node:os")
const args = process.argv.slice(2)
const statePath = process.env.FAKE_GH_STATE, remote = process.env.FAKE_GH_REMOTE
const REPO = "proof/app", URL = "https://github.com/" + REPO
const state = JSON.parse(readFileSync(statePath, "utf8"))
const save = () => writeFileSync(statePath, JSON.stringify(state, null, 2))
const include = args.includes("--include")
const say = (body) => { process.stdout.write((include ? "HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n\r\n" : "") + JSON.stringify(body)); save(); process.exit(0) }
const missing = () => { process.stderr.write("gh: Not Found (HTTP 404)\n"); save(); process.exit(1) }
const headOf = (branch) => { try { return execFileSync("git", ["--git-dir", remote, "rev-parse", "refs/heads/" + branch], { encoding: "utf8" }).trim() } catch { return undefined } }
function checkOf(sha) {
  const now = Date.now()
  const kept = state.checks[sha] ??= { startedAt: now }
  if (!kept.result && now - kept.startedAt >= 20000) {
    const folder = mkdtempSync(join(tmpdir(), "fake-ci-"))
    try {
      execFileSync("sh", ["-c", "git --git-dir='" + remote + "' archive " + sha + " | tar -x -C '" + folder + "'"])
      try { kept.log = execFileSync(process.execPath, ["check.js"], { cwd: folder, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); kept.result = "success" }
      catch (error) { kept.log = String(error.stdout ?? "") + String(error.stderr ?? ""); kept.result = "failure" }
    } finally { rmSync(folder, { recursive: true, force: true }) }
    kept.completedAt = now
    state.runs.push({ id: 1000 + state.runs.length, sha })
  }
  return kept
}
const runOf = (sha) => state.runs.find((each) => each.sha === sha)
const pulls = () => state.pulls.map((pull) => ({ ...pull, head: headOf(pull.branch) })).filter((pull) => pull.head)
function contexts(sha) {
  const check = checkOf(sha)
  return [
    { __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: URL + "/actions/runs/1", startedAt: new Date(check.startedAt).toISOString(), completedAt: new Date(check.startedAt).toISOString(), checkSuite: { workflowRun: { workflow: { name: "CI" } } } },
    { __typename: "CheckRun", name: "test", status: check.result ? "COMPLETED" : "IN_PROGRESS", conclusion: check.result ? check.result.toUpperCase() : null, detailsUrl: URL + "/actions/runs/" + (runOf(sha)?.id ?? 0), startedAt: new Date(check.startedAt).toISOString(), completedAt: check.completedAt ? new Date(check.completedAt).toISOString() : null, checkSuite: { workflowRun: { workflow: { name: "CI" } } } },
  ]
}
const at = (pull) => new Date(pull.createdAt).toISOString()
function graphPull(pull) {
  return { number: pull.number, title: pull.title, body: "", state: "OPEN", isDraft: false, url: URL + "/pull/" + pull.number, headRefName: pull.branch, headRefOid: pull.head, baseRefName: "main", additions: 1, deletions: 1, changedFiles: 1, mergeable: "MERGEABLE", reviewDecision: null, createdAt: at(pull), updatedAt: new Date().toISOString(), isCrossRepository: false, author: { login: "proof" },
    latestReviews: { pageInfo: { hasNextPage: false }, nodes: [] }, commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { pageInfo: { hasNextPage: false }, nodes: contexts(pull.head) } } } }] } }
}
function restPull(pull) {
  return { number: pull.number, title: pull.title, html_url: URL + "/pull/" + pull.number, state: "open", draft: false, user: { login: "proof" }, created_at: at(pull), updated_at: new Date().toISOString(), closed_at: null, merged_at: null, head: { ref: pull.branch, sha: pull.head }, base: { ref: "main" }, requested_reviewers: [], body: "", additions: 1, deletions: 1, changed_files: 1, mergeable_state: "unstable" }
}
const field = (name) => { const at = args.findIndex((arg, index) => args[index - 1] === "-f" || args[index - 1] === "-F" ? arg.startsWith(name + "=") : false); return at < 0 ? undefined : args[at].slice(name.length + 1) }
if (args[0] === "--version") { process.stdout.write("gh version 2.60.0 (proof)\n"); process.exit(0) }
if (args[0] === "auth") { process.stdout.write("github.com\n  Logged in to github.com account proof\n"); process.exit(0) }
if (args[0] === "api" && args[1] === "graphql") {
  const query = field("query") ?? ""
  if (query.includes("pullRequests(")) say({ data: { repository: { pullRequests: { nodes: pulls().map((pull) => { const { latestReviews, commits, ...rest } = graphPull(pull); return rest }) } } } })
  if (query.includes("reviewThreads")) say({ data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] } } } } })
  const pull = pulls().find((each) => each.number === Number(field("number")))
  if (!pull) missing()
  say({ data: { repository: { pullRequest: graphPull(pull) } } })
}
if (args[0] === "api") {
  const path = args.find((arg, index) => index > 0 && !arg.startsWith("-") && !["-H", "--hostname"].includes(args[index - 1]) && !(args[index - 1] ?? "").startsWith("-H")) ?? ""
  const clean = path.replace("{owner}/{repo}", REPO).split("?")[0]
  if (clean === "user") say({ login: "proof", avatar_url: "https://example.com/proof.png" })
  if (clean === "repos/" + REPO) say({ full_name: REPO, html_url: URL, default_branch: "main", allow_squash_merge: true, allow_merge_commit: true, allow_rebase_merge: true })
  if (clean === "repos/" + REPO + "/pulls") say(path.includes("state=closed") ? [] : pulls().map(restPull))
  if (clean === "repos/" + REPO + "/issues") say([])
  let found = /^repos\/proof\/app\/pulls\/(\d+)(\/(files|reviews))?$/.exec(clean)
  if (found) { const pull = pulls().find((each) => each.number === Number(found[1])); if (!pull) missing(); say(found[3] ? [] : restPull(pull)) }
  found = /^repos\/proof\/app\/commits\/([0-9a-f]+)\/check-runs$/.exec(clean)
  if (found) say({ total_count: 2, check_runs: contexts(found[1]).map((each) => ({ name: each.name, status: each.status === "COMPLETED" ? "completed" : "in_progress", conclusion: each.conclusion?.toLowerCase() ?? null, html_url: each.detailsUrl })) })
  missing()
}
if (args[0] === "run" && args[1] === "list") {
  const branch = args[args.indexOf("--branch") + 1]
  const sha = headOf(branch)
  const listed = state.runs.filter((each) => sha && each.sha === sha).map((each) => ({ databaseId: each.id, headSha: each.sha, conclusion: state.checks[each.sha]?.result ?? null, workflowName: "CI", url: URL + "/actions/runs/" + each.id }))
  say(listed.reverse())
}
if (args[0] === "run" && args[1] === "view") {
  const id = Number(args[2] === "--job" ? args[3] : args[2])
  const kept = state.runs.find((each) => each.id === id)
  if (!kept) missing()
  process.stdout.write(String(state.checks[kept.sha]?.log ?? "").split("\n").map((line) => "test\tRun node check.js\t" + line).join("\n"))
  process.exit(0)
}
if (args[0] === "run" && args[1] === "rerun") {
  const kept = state.runs.find((each) => each.id === Number(args[2]))
  if (!kept) missing()
  state.checks[kept.sha] = { startedAt: Date.now() }
  state.reruns.push(kept.sha)
  save()
  process.exit(0)
}
if (args[0] === "pr" && args[1] === "view") {
  const number = /^\d+$/.test(args[2] ?? "") ? Number(args[2]) : undefined
  const branch = execFileSync("git", ["symbolic-ref", "--short", "HEAD"], { encoding: "utf8" }).trim()
  const pull = pulls().find((each) => number === undefined ? each.branch === branch : each.number === number)
  if (!pull) { process.stderr.write("no pull requests found for branch \"" + branch + "\"\n"); process.exit(1) }
  const graph = graphPull(pull)
  say({ ...graph, latestReviews: [], statusCheckRollup: contexts(pull.head).map((each) => ({ ...each, workflowName: "CI" })) })
}
if (args[0] === "pr" && args[1] === "list") say(pulls().map((pull) => { const { latestReviews, commits, ...rest } = graphPull(pull); return rest }))
process.stderr.write("the proof's gh doesn't answer: gh " + args.join(" ") + "\n")
process.exit(1)
`

let host: ChildProcess | undefined
const call = (channel: string, args: unknown[]) => invokeRuntime(location.socket, CLIENT, channel, args)
const View = z.looseObject({ definition: z.looseObject({ id: z.string(), name: z.string() }), local: z.looseObject({ enabled: z.boolean() }), standing: z.string(), shipped: z.literal(true).optional() })
const Reading = z.looseObject({ projects: z.array(z.looseObject({ project: z.string(), automations: z.array(View) })) })
const Run = z.looseObject({
  occurrence: z.string(),
  status: z.string(),
  why: z.string().optional(),
  checkout: z.looseObject({ folder: z.string(), branch: z.string(), worktree: z.literal(true).optional() }).optional(),
  thread: z.looseObject({ conversation: z.string(), request: z.string() }).optional(),
  report: z.looseObject({ decision: z.string(), outcome: z.string(), title: z.string(), summary: z.string() }).optional(),
  usage: z.looseObject({ tokens: z.number() }).optional(),
  result: z.looseObject({ status: z.string(), summary: z.string() }).optional(),
})
const ownAutomations = async () => Reading.parse(await call("mako:automations-read", [])).projects.find((each) => each.project === USER_AUTOMATIONS)?.automations ?? []
const Runs = z.array(Run)
const runsOf = async () => Runs.parse(await call("mako:automations-runs", [USER_AUTOMATIONS, "fix-checks", 20]))
const Snapshot = z.looseObject({
  requests: z.array(z.looseObject({ id: z.string(), status: z.string(), text: z.string().default(""), actor: z.looseObject({ kind: z.string(), name: z.string().optional() }).optional() })).default([]),
  blocks: z.array(z.looseObject({ type: z.string(), text: z.string().optional() })).default([]),
})
const snapshot = async (conversation: string) => Snapshot.parse(await call("mako:live-snapshot", [conversation]))
const ENDED = new Set(["completed", "failed", "canceled", "interrupted", "uncertain"])
const Worktrees = z.looseObject({ worktrees: z.array(z.looseObject({ path: z.string(), branch: z.string(), thread: z.string().optional() })) })
const GhState = z.looseObject({ pulls: z.array(z.looseObject({ number: z.number(), branch: z.string() })), checks: z.record(z.string(), z.looseObject({ result: z.string().optional() })), runs: z.array(Json), reruns: z.array(z.string()) })
const PullChecksState = z.looseObject({ heads: z.record(z.string(), z.looseObject({ did: z.string() })) })

/** A Thread of the person's in its own worktree, on full access; resolves with its conversation when its turn ends. */
async function threadInWorktree(text: string, title: string): Promise<string> {
  const conversationId = randomUUID()
  const request = randomUUID()
  const mode = FULL.get(harness)
  await call("mako:live-start", [harness, project, { conversationId, title, worktree: true, initialRequest: { id: request, text, attachments: [] }, ...mode && { modeId: mode } }])
  const status = await until(`${title} to end its turn`, async () => {
    const held = (await snapshot(conversationId)).requests.find((each) => each.id === request)
    return held && ENDED.has(held.status) ? held.status : undefined
  }, 600_000)
  if (status !== "completed") throw new Error(`${title} ended ${status}`)
  return conversationId
}

/** The worktree a conversation's Thread made: the one listed since `before`. */
async function newWorktree(before: ReadonlySet<string>) {
  const listed = Worktrees.parse(await call("mako:worktrees", [])).worktrees
  const made = listed.find((each) => !before.has(each.path) && existsSync(each.path))
  if (!made) throw new Error(`No new worktree: ${JSON.stringify(listed)}`)
  return made
}

async function openPull(number: number, branch: string, title: string): Promise<void> {
  const state = GhState.parse(JSON.parse(await readFile(ghState, "utf8")))
  state.pulls.push({ number, branch, title, createdAt: Date.now() })
  await writeFile(ghState, JSON.stringify(state, null, 2))
}

const remoteHead = async (branch: string, env: NodeJS.ProcessEnv) => (await run("git", ["--git-dir", remote, "rev-parse", `refs/heads/${branch}`], { env })).stdout.trim()
const BROKEN = "module.exports = (a, b) => a - b\n"

try {
  await mkdir(out, { recursive: true })
  await Promise.all([mkdir(project, { recursive: true }), mkdir(join(root, "bin"), { recursive: true }), mkdir(location.directory, { recursive: true, mode: 0o700 })])
  const gh = join(root, "bin", "gh")
  await writeFile(gh, `#!${process.execPath}\n${FAKE_GH}`)
  await chmod(gh, 0o755)
  await writeFile(ghState, JSON.stringify({ pulls: [], checks: {}, runs: [], reruns: [] }))
  // Git sends the project's github.com origin to the bare repository, the person's name on each commit.
  const gitconfig = join(root, "gitconfig")
  await writeFile(gitconfig, `[user]\n\tname = Proof\n\temail = proof@example.com\n[url "file://${remote}"]\n\tinsteadOf = https://github.com/proof/app.git\n[init]\n\tdefaultBranch = main\n`)
  const env: NodeJS.ProcessEnv = { ...scratch.env, MAKO_DATA_ROOT: dataRoot, MAKO_WEB_SOCKET: location.socket, MAKO_TELEMETRY: "off", MAKO_PROD: "1", GH_PATH: gh, FAKE_GH_STATE: ghState, FAKE_GH_REMOTE: remote, GIT_CONFIG_GLOBAL: gitconfig }
  const git = (cwd: string, ...args: string[]) => run("git", ["-C", cwd, ...args], { env })
  await run("git", ["init", "-q", "--bare", "-b", "main", remote], { env })
  await git(project, "init", "-q", "-b", "main")
  await writeFile(join(project, "add.js"), "module.exports = (a, b) => a + b\n")
  await writeFile(join(project, "check.js"), "const add = require(\"./add.js\")\nconst got = add(2, 3)\nif (got !== 5) {\n  console.error(`add(2, 3) returned ${got}, expected 5`)\n  process.exit(1)\n}\nconsole.log(\"add works\")\n")
  await writeFile(join(project, "README.md"), "# Adder\n\nCI runs `node check.js`.\n")
  await git(project, "add", "-A")
  await git(project, "commit", "-qm", "Start")
  await git(project, "remote", "add", "origin", "https://github.com/proof/app.git")
  await git(project, "push", "-q", "-u", "origin", "main")
  host = spawn(process.execPath, [join(repo, "packages/host/dist/mako-host.js")], { env, stdio: ["ignore", "ignore", "pipe"] })
  let errors = ""
  host.stderr?.on("data", (data: Buffer) => (errors = (errors + data.toString()).slice(-4_000)))
  await until("the host", async () => {
    if (host?.exitCode !== null) throw new Error(`The host exited: ${errors}`)
    return (await probeRuntime(location.socket, { timeoutMs: 500 })).state === "ready"
  }, 90_000)
  await assertOwnHarnessStores(call, dataRoot)
  // What an open desk does: it asks for the worktree summaries, which read each branch's pull request.
  const look = setInterval(() => void call("mako:worktree-summaries", []).catch(() => undefined), 30_000)
  look.unref()

  if (values.port) {
    const { createServer } = await import("vite")
    const { webHostProxy } = await import("../electron/web-dev-proxy.mjs")
    const server = await createServer({ configFile: join(repo, "vite.config.ts"), root: repo, cacheDir: join(root, "vite"), define: { "import.meta.env.MAKO_MANUAL_RELOAD": "true", "import.meta.env.MAKO_SHARED_RUNTIME": "true", "import.meta.env.MAKO_CLIENT_PROFILE": JSON.stringify("proof"), "import.meta.env.MAKO_SOURCE_ROOT": JSON.stringify(repo) }, plugins: [webHostProxy(location.socket)], server: { host: "127.0.0.1", port: Number(values.port), strictPort: true } })
    await server.listen()
    console.log(`DESK ${server.resolvedUrls?.local[0]} PROJECT ${project}`)
  }

  // 1. On for a fresh profile.
  const fresh = await ownAutomations()
  const fix = fresh.find((view) => view.definition.id === "fix-checks")
  await found("Fix failing checks is on for a fresh profile", fix?.local.enabled === true && fix.standing === "on" && fix.shipped === true, JSON.stringify(fresh.map((view) => ({ id: view.definition.id, enabled: view.local.enabled, standing: view.standing }))))

  // 2. A Thread's pull request fails; the Thread is told, fixes it and pushes.
  const before = new Set(Worktrees.parse(await call("mako:worktrees", [])).worktrees.map((each) => each.path))
  const told = await threadInWorktree("This checkout is for a change to add.js. Reply with the single word ready and do nothing else for now.", "Change add.js")
  const first = await newWorktree(before)
  // The pull request is listed once its branch is pushed; the push is what makes GitHub's list read again.
  await openPull(7, first.branch, "Change add")
  await writeFile(join(first.path, "add.js"), BROKEN)
  await git(first.path, "commit", "-qam", "Change add")
  await git(first.path, "push", "-q", "-u", "origin", `HEAD:${first.branch}`)
  const brokenHead = await remoteHead(first.branch, env)
  await found("a Thread's branch has a pull request whose check will fail", true, JSON.stringify({ conversation: told, branch: first.branch, head: brokenHead }))
  const message = await until("Mako's message in the Thread that opened it", async () => {
    const held = await snapshot(told)
    return held.requests.find((each) => each.text.startsWith("Checks failed on #7"))
  }, 900_000)
  await found("the Thread got one message with the failed check and the next step", message.text.includes(brokenHead.slice(0, 12)) && message.text.includes(": test.") && message.actor?.kind === "service", JSON.stringify({ text: message.text, actor: message.actor ?? null }))
  const fixedHead = await until("the Thread to push a fix", async () => {
    const head = await remoteHead(first.branch, env)
    const held = (await snapshot(told)).requests.find((each) => each.id === message.id)
    return head !== brokenHead && held && ENDED.has(held.status) ? head : undefined
  }, 1_200_000)
  const fixedCheck = await until("the fixed head's check to pass", async () => {
    await call("mako:worktree-summaries", []).catch(() => undefined)
    const state = GhState.parse(JSON.parse(await readFile(ghState, "utf8")))
    return state.checks[fixedHead]?.result
  }, 300_000)
  const reply = (await snapshot(told)).blocks.filter((block) => block.type === "text").map((block) => block.text ?? "").join("\n")
  await found("it fixed the check and pushed; the new head passes", fixedCheck === "success", JSON.stringify({ fixedHead, check: fixedCheck, reply: reply.slice(-1_500), addJs: (await run("git", ["--git-dir", remote, "show", `${fixedHead}:add.js`], { env })).stdout }))
  // Two more ticks: the failed head was handled once.
  await pause(5 * 60_000)
  const messages = (await snapshot(told)).requests.filter((each) => each.text.startsWith("Checks failed on #7"))
  const handled = PullChecksState.parse(JSON.parse(await readFile(join(dataRoot, "automations", "pull-checks.json"), "utf8")))
  await found("one message for the head; nothing for the green one", messages.length === 1 && handled.heads[`proof/app#7@${brokenHead}`]?.did === "sent", JSON.stringify({ messages: messages.length, heads: handled.heads }))

  // 3. The Thread is gone: a run fixes it in the pull request's checkout.
  const before2 = new Set(Worktrees.parse(await call("mako:worktrees", [])).worktrees.map((each) => each.path))
  const gone = await threadInWorktree("This checkout is for a second change to add.js. Reply with the single word ready and do nothing else.", "Second change")
  const second = await newWorktree(before2)
  await call("mako:thread-archive", [{ id: randomUUID(), target: { kind: "live", id: gone }, archived: true }])
  await openPull(8, second.branch, "Change add again")
  await writeFile(join(second.path, "add.js"), BROKEN)
  await git(second.path, "commit", "-qam", "Change add again")
  await git(second.path, "push", "-q", "-u", "origin", `HEAD:${second.branch}`)
  const brokenHead2 = await remoteHead(second.branch, env)
  const started = await until("a run of Fix failing checks", async () => (await runsOf())[0], 900_000)
  await found("an archived Thread's pull request starts a run in its checkout", started.status === "fired" && started.checkout?.branch === second.branch, JSON.stringify({ status: started.status, why: started.why ?? null, checkout: started.checkout ?? null }))
  const settled = await until("the run to settle", async () => {
    const each = (await runsOf()).find((kept) => kept.occurrence === started.occurrence)
    if (each?.thread) {
      const held = await snapshot(each.thread.conversation).catch(() => undefined)
      console.log(`RUN ${held ? held.requests.map((request) => request.status).join(",") : "no snapshot"} · ${(held?.blocks.at(-1)?.text ?? "").slice(0, 160).replace(/\n/g, " ")}`)
    }
    return each && each.status !== "fired" ? each : undefined
  }, 2_700_000)
  const head2 = await remoteHead(second.branch, env)
  const check2 = head2 === brokenHead2 ? undefined : await until("the run's head to pass", async () => {
    await call("mako:worktree-summaries", []).catch(() => undefined)
    return GhState.parse(JSON.parse(await readFile(ghState, "utf8"))).checks[head2]?.result
  }, 300_000)
  await found("the run pushed a fix that passes", head2 !== brokenHead2 && check2 === "success", JSON.stringify({ status: settled.status, head: head2, check: check2 ?? null, report: settled.report ?? null, result: settled.result ?? null }))
  await found("what the run spent, which sizes its token budget", (settled.usage?.tokens ?? 0) > 0, JSON.stringify({ usage: settled.usage ?? null }))

  if (values.port) {
    const stop = resolve(values.stop ?? join(root, "stop"))
    console.log(`STOP ${stop}`)
    while (!existsSync(stop)) await pause(1_000)
  }
  clearInterval(look)
} catch (error) {
  const dump = new Map<string, Json>([["error", error instanceof Error ? error.message : String(error)]])
  try {
    dump.set("runs", Json.parse(JSON.parse(JSON.stringify(await runsOf()))))
    dump.set("gh", Json.parse(JSON.parse(await readFile(ghState, "utf8"))))
    dump.set("pull-checks", Json.parse(JSON.parse(await readFile(join(dataRoot, "automations", "pull-checks.json"), "utf8").catch(() => "null"))))
  } catch (reading) {
    dump.set("reading", String(reading))
  }
  const log = await readFile(join(dataRoot, "logs", "host.log"), "utf8").catch(() => "")
  dump.set("log", log.split("\n").filter((line) => /automation|pull|github|warn|error/i.test(line)).slice(-150).join("\n"))
  await writeFile(join(out, "failure.json"), JSON.stringify(Object.fromEntries(dump), null, 2))
  throw error
} finally {
  host?.kill("SIGTERM")
  await pause(2_000)
  scratch.dispose()
  await removeScratch(root).catch(() => undefined)
}
console.log(findings.every((each) => each.ok) ? "Fix failing checks: proved" : "Fix failing checks: NOT proved")
if (!findings.every((each) => each.ok)) process.exitCode = 1
process.exit()
