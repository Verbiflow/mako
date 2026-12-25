import "./lib/scratch-git.mjs"
import { execFile, spawn, type ChildProcess } from "node:child_process"
import { randomBytes, randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { parseArgs, promisify } from "node:util"
import { z } from "zod"
import { USER_AUTOMATIONS } from "@mako/host/contracts/automations"
import { invokeRuntime, probeRuntime, subscribeRuntime } from "@mako/host/transport/connection"
import { runtimeLocation } from "@mako/host/transport/service"
import { WAITING_SETTLE_MS } from "@mako/host/workspaces/loose-ends-github"
import { assertOwnHarnessStores } from "./lib/proof-host.ts"
import { removeScratch } from "./lib/scratch-processes.mjs"
import { scratchHostHome } from "./scratch-harness-home.ts"

/**
 * Loose ends against real GitHub: a scratch private repository made with the person's `gh` login (and deleted after),
 * two Threads of a host of its own in a scratch home whose pull requests wait on the person: one with a review comment
 * nobody answered (posted by the repository's own Actions workflow, as `github-actions[bot]`, a second identity), one
 * with a merge conflict. Spends model calls: two one-word seeding turns and one Loose ends run.
 *
 *   npx tsx scripts/prove-loose-ends-github.ts --out <folder> [--harness claude] [--repo <owner/name>] [--port 22613] [--stop <file>]
 *
 * `--repo` reuses a scratch repository an earlier run made and couldn't delete (gh's login lacks `delete_repo`): its
 * open pull requests are closed and its main replaced, so runs don't each leave one behind.
 *
 * 1. Both pull requests are open, the comment posted, the conflict made by a push to main.
 * 2. Run now: the gate (in the host, as the schedule runs it) lists both, with Open Thread and Open PR; the run's agent
 *    reads their Threads, reports them and keeps their keys in its memory.
 * 3. Run now again with nothing changed: the gate finds nothing new, so no Thread starts and no model is called, and
 *    what it asked GitHub was 304s only: no counted read, no GraphQL query.
 *
 * With `--port`, the host stays up behind a web desk on that port, to look at Automations, until `--stop` exists.
 * Evidence goes to `--out/findings.json`.
 */
const { values } = parseArgs({ options: { out: { type: "string" }, harness: { type: "string", default: "claude" }, repo: { type: "string" }, port: { type: "string" }, stop: { type: "string" } } })
if (!values.out) throw new Error("--out <folder> says where the proof's files go")
const out = resolve(values.out)
const harness = values.harness!
const repo = resolve(import.meta.dirname, "..")
const root = await mkdtemp(join(tmpdir(), "mako-prove-loose-ends-github-"))
const scratch = scratchHostHome(root)
const dataRoot = join(root, "data")
const project = join(root, "project")
const location = runtimeLocation(dataRoot)
const CLIENT = randomUUID()
const run = promisify(execFile)
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))
const FULL = new Map([["claude", "bypassPermissions"], ["codex", "access:full"], ["grok", "access:full"], ["devin", "bypass"], ["opencode", "access:full"]])

const Json = z.json()
type Json = z.infer<typeof Json>
const findings: { step: string; ok: boolean; evidence: Json }[] = []
async function found(step: string, ok: boolean, evidence: Json): Promise<void> {
  findings.push({ step, ok, evidence })
  console.log(`${ok ? "PROVED" : "NOT PROVED"} ${step}: ${JSON.stringify(evidence).slice(0, 800)}`)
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

let host: ChildProcess | undefined
let window: (() => void) | undefined
const call = (channel: string, args: unknown[]) => invokeRuntime(location.socket, CLIENT, channel, args)

const View = z.looseObject({ definition: z.looseObject({ id: z.string() }), local: z.looseObject({ enabled: z.boolean(), memory: z.looseObject({ text: z.string() }).optional() }), fingerprint: z.string() })
const Reading = z.looseObject({ projects: z.array(z.looseObject({ project: z.string(), automations: z.array(View) })) })
const Run = z.looseObject({
  occurrence: z.string(),
  status: z.string(),
  why: z.string().optional(),
  gate: z.looseObject({ key: z.string().optional(), context: Json.optional() }).optional(),
  thread: z.looseObject({ conversation: z.string(), request: z.string() }).optional(),
  report: z.object({ decision: z.string(), outcome: z.string(), title: z.string(), summary: z.string() }).optional(),
  usage: Json.optional(),
})
const Runs = z.array(Run)
const RunNow = z.union([z.looseObject({ run: Run }), z.looseObject({ refused: z.string() })])
const looseEnds = async () => Reading.parse(await call("mako:automations-read", [])).projects.find((each) => each.project === USER_AUTOMATIONS)?.automations.find((view) => view.definition.id === "loose-ends")
const runsOf = async () => Runs.parse(await call("mako:automations-runs", [USER_AUTOMATIONS, "loose-ends", 20]))
async function runNow(): Promise<z.infer<typeof Run>> {
  const view = await looseEnds()
  if (!view) throw new Error("Loose ends isn't there")
  const answer = RunNow.parse(await call("mako:automations-run-now", [USER_AUTOMATIONS, "loose-ends", `proof-${randomUUID()}`, view.fingerprint]))
  if ("refused" in answer) throw new Error(`Run now was refused: ${answer.refused}`)
  return answer.run
}
const Snapshot = z.looseObject({ requests: z.array(z.looseObject({ id: z.string(), status: z.string() })).default([]), blocks: z.array(z.looseObject({ type: z.string(), text: z.string().optional() })).default([]) })
const snapshot = async (conversation: string) => Snapshot.parse(await call("mako:live-snapshot", [conversation]))
const ENDED = new Set(["completed", "failed", "canceled", "interrupted", "uncertain"])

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

const Worktrees = z.looseObject({ worktrees: z.array(z.looseObject({ path: z.string(), branch: z.string(), thread: z.string().optional() })) })
const SummaryFile = z.looseObject({ worktrees: z.record(z.string(), z.looseObject({ summary: z.looseObject({ pull: z.looseObject({ number: z.number(), state: z.string() }).nullable().optional() }) })) })
const GateItems = z.looseObject({ items: z.array(z.looseObject({ key: z.string(), kind: z.string(), title: z.string().optional(), conversation: z.string().optional(), pull: z.looseObject({ number: z.number(), url: z.string() }).optional() })), github: Json.optional() })
const Kept = z.looseObject({ spent: z.number(), pulls: z.record(z.string(), z.looseObject({ readAt: z.number(), etag: z.string().optional(), mergeable: z.boolean().nullable() })) })
const OpenPulls = z.array(z.object({ number: z.number() }))
const Comment = z.array(z.looseObject({ id: z.number(), created_at: z.string(), user: z.looseObject({ login: z.string() }) }))

const WORKFLOW = `name: review
on: pull_request
permissions:
  pull-requests: write
jobs:
  comment:
    if: contains(github.event.pull_request.title, 'review me')
    runs-on: ubuntu-latest
    steps:
      - run: gh api "repos/\${{ github.repository }}/pulls/\${{ github.event.pull_request.number }}/comments" -f body="Why keep this note in the repository? Please answer before this merges." -f commit_id="\${{ github.event.pull_request.head.sha }}" -f path=NOTES.md -F line=1 -f side=RIGHT
        env:
          GH_TOKEN: \${{ github.token }}
`

let slug: string | undefined
const realEnv = { ...process.env }
const gh = (args: string[], cwd = root) => run("gh", args, { cwd, env: realEnv, maxBuffer: 8 * 1024 * 1024 })

try {
  await mkdir(out, { recursive: true })
  await Promise.all([mkdir(project, { recursive: true }), mkdir(location.directory, { recursive: true, mode: 0o700 })])
  // The person's gh login, for the scratch repository and the host's reads: kept only in the environment, never printed.
  const token = (await gh(["auth", "token"])).stdout.trim()
  const login = (await gh(["api", "user", "--jq", ".login"])).stdout.trim()
  if (values.repo) {
    slug = values.repo
    const open = OpenPulls.parse(JSON.parse((await gh(["pr", "list", "--repo", slug, "--state", "open", "--json", "number"])).stdout))
    for (const pull of open) await gh(["pr", "close", String(pull.number), "--repo", slug, "--delete-branch"])
  } else {
    slug = `${login}/mako-proof-loose-ends-${randomBytes(3).toString("hex")}`
    await gh(["repo", "create", slug, "--private", "--description", "A scratch repository for a proof of Mako's Loose ends; deleted after."])
  }
  const env: NodeJS.ProcessEnv = { ...scratch.env, GH_TOKEN: token, MAKO_DATA_ROOT: dataRoot, MAKO_WEB_SOCKET: location.socket, MAKO_TELEMETRY: "off", MAKO_PROD: "1" }
  // Pushes go through gh's credential helper, which reads GH_TOKEN: nothing is written to any git config.
  const git = (cwd: string, ...args: string[]) => run("git", ["-C", cwd, "-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential", "-c", "user.name=Proof", "-c", "user.email=proof@example.com", ...args], { env })
  await git(project, "init", "-q", "-b", "main")
  await writeFile(join(project, "README.md"), "# Notes app\n\nA scratch project for a proof of Mako's Loose ends.\n")
  await mkdir(join(project, ".github", "workflows"), { recursive: true })
  await writeFile(join(project, ".github", "workflows", "review.yml"), WORKFLOW)
  await git(project, "add", "-A")
  await git(project, "commit", "-qm", "Start")
  await git(project, "remote", "add", "origin", `https://github.com/${slug}.git`)
  await git(project, "push", "-q", "--force", "-u", "origin", "main")

  host = spawn(process.execPath, [join(repo, "packages/host/dist/mako-host.js")], { env, stdio: ["ignore", "ignore", "pipe"] })
  let errors = ""
  host.stderr?.on("data", (data: Buffer) => (errors = (errors + data.toString()).slice(-4_000)))
  await until("the host", async () => {
    if (host?.exitCode !== null) throw new Error(`The host exited: ${errors}`)
    return (await probeRuntime(location.socket, { timeoutMs: 500 })).state === "ready"
  }, 90_000)
  await assertOwnHarnessStores(call, dataRoot)
  // A window is open, as the person's Mako has one: the worktree summaries read pull requests only while one looks.
  window = subscribeRuntime(location.socket, CLIENT, () => {}, () => {}, { role: "window" })

  // 1. Two Threads, each in its own worktree, and a pull request from each one's branch.
  const reviewed = await threadInWorktree("Reply with the single word ready. Do nothing else.", "Keep a notes file")
  const conflicted = await threadInWorktree("Reply with the single word ready. Do nothing else.", "Rewrite the intro")
  const worktrees = Worktrees.parse(await call("mako:worktrees", [])).worktrees.filter((each) => existsSync(each.path))
  if (worktrees.length < 2) throw new Error(`Expected two worktrees: ${JSON.stringify(worktrees)}`)
  const first = worktrees[0]!
  const second = worktrees[1]!
  await writeFile(join(first.path, "NOTES.md"), "Remember to ship the closing line.\n")
  await git(first.path, "add", "-A")
  await git(first.path, "commit", "-qm", "Add a notes file")
  await git(first.path, "push", "-q", "--force", "-u", "origin", first.branch)
  const reviewUrl = (await gh(["pr", "create", "--repo", slug, "--head", first.branch, "--base", "main", "--title", "Add a notes file (review me)", "--body", "Opened by a Mako proof."])).stdout.trim()
  await writeFile(join(second.path, "README.md"), "# Notes app\n\nA scratch project, its intro rewritten on this branch.\n")
  await git(second.path, "commit", "-qam", "Rewrite the intro")
  await git(second.path, "push", "-q", "--force", "-u", "origin", second.branch)
  const conflictUrl = (await gh(["pr", "create", "--repo", slug, "--head", second.branch, "--base", "main", "--title", "Rewrite the intro", "--body", "Opened by a Mako proof."])).stdout.trim()
  await writeFile(join(project, "README.md"), "# Notes app\n\nA scratch project whose intro main rewrote first.\n")
  await git(project, "commit", "-qam", "Rewrite the intro on main")
  await git(project, "push", "-q", "origin", "main")
  const reviewNumber = Number(reviewUrl.split("/").at(-1))
  const comment = await until("the workflow's review comment", async () => Comment.parse(JSON.parse((await gh(["api", `repos/${slug}/pulls/${reviewNumber}/comments`])).stdout))[0], 600_000)
  await found("two pull requests wait: an unanswered review comment, and a conflict", true, { reviewUrl, conflictUrl, commentBy: comment.user.login, reviewed, conflicted })
  // The summaries the gate reads are the host's cache on disk: until both pull requests are in it.
  await until("both pull requests in the summaries on disk", async () => {
    await call("mako:worktree-summaries", []).catch(() => undefined)
    const file = SummaryFile.safeParse(JSON.parse(await readFile(join(dataRoot, "worktrees", "summaries.json"), "utf8").catch(() => "{}"))).data
    const pulls = Object.values(file?.worktrees ?? {}).flatMap((each) => (each.summary.pull?.state === "open" ? [each.summary.pull.number] : []))
    return pulls.length >= 2 ? pulls : undefined
  }, 300_000)
  // A reviewer's comment this new may be answered by a Thread at work on it: the gate waits it out.
  const settles = Date.parse(comment.created_at) + WAITING_SETTLE_MS + 15_000
  if (settles > Date.now()) {
    console.log(`waiting ${Math.round((settles - Date.now()) / 1000)} s for the comment to settle`)
    await pause(settles - Date.now())
  }

  // 2. Run now: the gate lists both; the run reads, reports and remembers.
  const started = await runNow()
  const items = GateItems.safeParse(started.gate?.context).data
  await found("the gate lists the unanswered comment and the conflict, each with its Thread and pull request", Boolean(items?.items.some((item) => item.kind === "pull-comments" && item.pull?.url === reviewUrl && [reviewed, conflicted].includes(item.conversation ?? ""))) && Boolean(items?.items.some((item) => item.kind === "pull-conflict" && item.pull?.url === conflictUrl && [reviewed, conflicted].includes(item.conversation ?? ""))), { items: Json.parse(JSON.parse(JSON.stringify(items?.items ?? []))), github: items?.github ?? null })
  if (started.status !== "fired" || !started.thread) throw new Error(`The run didn't start a Thread: ${JSON.stringify(started)}`)
  const runThread = started.thread.conversation
  const settled = await until("the Loose ends run to settle", async () => {
    const held = await snapshot(runThread).catch(() => undefined)
    console.log(`RUN ${held ? held.requests.map((request) => request.status).join(",") : "no snapshot"} · ${(held?.blocks.at(-1)?.text ?? "").slice(0, 160).replace(/\n/g, " ")}`)
    return (await runsOf()).find((each) => each.occurrence === started.occurrence && each.status !== "fired")
  }, 1_200_000)
  const reply = (await snapshot(runThread)).blocks.filter((block) => block.type === "text").map((block) => block.text ?? "").join("\n")
  const memory = (await looseEnds())?.local.memory?.text ?? ""
  await found("the run reported them, ended notify and kept their keys", settled.status === "completed" && settled.report?.decision === "notify", { status: settled.status, report: settled.report ?? null, usage: settled.usage ?? null, memory, reply: reply.slice(-2_000) })
  const keptPath = join(dataRoot, "automations", "loose-ends-github.json")
  const before = Kept.parse(JSON.parse(await readFile(keptPath, "utf8")))

  // 3. Nothing changed: no model call, and only 304s from GitHub. A run a day is Loose ends' limit, so Run now is
  // skipped before its gate; the gate itself, the real command the schedule runs, reads GitHub again.
  await pause(5_000)
  const again = await runNow()
  const gate = await run(process.execPath, [join(repo, "packages/client/dist/cli.js"), "diagnostics", "loose-ends", "--json"], { env }).then(({ stdout }) => ({ exit: 0, stdout }), (error: { code?: number; stdout?: string }) => ({ exit: error.code ?? -1, stdout: error.stdout ?? "" }))
  const printed = GateItems.safeParse(JSON.parse(gate.stdout || "{}")).data
  const after = Kept.parse(JSON.parse(await readFile(keptPath, "utf8")))
  const log = (await readFile(join(dataRoot, "logs", "host.log"), "utf8").catch(() => "")).split("\n").filter((line) => line.includes("loose ends read GitHub"))
  const reads = Object.entries(after.pulls).map(([key, entry]) => ({ key, etagKept: entry.etag === before.pulls[key]?.etag, readAgain: entry.readAt > (before.pulls[key]?.readAt ?? 0) }))
  await found("a second run with nothing changed starts no Thread and asks GitHub only for 304s", (again.status === "gate-skipped" || again.status === "skipped") && !again.thread && gate.exit === 1 && after.spent === before.spent && reads.every((each) => each.etagKept && each.readAgain), { status: again.status, why: again.why ?? null, gateExit: gate.exit, gateItems: printed?.items.length ?? null, github: printed?.github ?? null, spentBefore: before.spent, spentAfter: after.spent, reads, log: log.slice(-2) })

  if (values.port) {
    const { createServer } = await import("vite")
    const { webHostProxy } = await import("../electron/web-dev-proxy.mjs")
    const server = await createServer({ configFile: join(repo, "vite.config.ts"), root: repo, cacheDir: join(root, "vite"), define: { "import.meta.env.MAKO_MANUAL_RELOAD": "true", "import.meta.env.MAKO_SHARED_RUNTIME": "true", "import.meta.env.MAKO_CLIENT_PROFILE": JSON.stringify("proof"), "import.meta.env.MAKO_SOURCE_ROOT": JSON.stringify(repo) }, plugins: [webHostProxy(location.socket)], server: { host: "127.0.0.1", port: Number(values.port), strictPort: true } })
    await server.listen()
    console.log(`DESK ${server.resolvedUrls?.local[0]}`)
    const stop = resolve(values.stop ?? join(root, "stop"))
    console.log(`STOP ${stop}`)
    while (!existsSync(stop)) await pause(1_000)
    await server.close()
  }
} catch (error) {
  const dump = new Map<string, Json>([["error", error instanceof Error ? error.message : String(error)]])
  try {
    dump.set("runs", Json.parse(JSON.parse(JSON.stringify(await runsOf()))))
  } catch (reading) {
    dump.set("reading", String(reading))
  }
  const log = await readFile(join(dataRoot, "logs", "host.log"), "utf8").catch(() => "")
  dump.set("log", log.split("\n").filter((line) => /automation|gate|github|warn|error/i.test(line)).slice(-120).join("\n"))
  await writeFile(join(out, "failure.json"), JSON.stringify(Object.fromEntries(dump), null, 2))
  throw error
} finally {
  window?.()
  host?.kill("SIGTERM")
  await pause(2_000)
  // The scratch repository goes: deleting needs gh's delete_repo scope, which a login may not have.
  if (slug) {
    const deleted = await gh(["repo", "delete", slug, "--yes"]).then(() => "deleted", (error: { stderr?: string }) => `not deleted: ${(error.stderr ?? "").trim().split("\n")[0] ?? ""}`)
    await found("the scratch repository is gone", deleted === "deleted", { repository: slug, deleted })
  }
  scratch.dispose()
  await removeScratch(root).catch(() => undefined)
}
console.log(findings.every((each) => each.ok) ? "Loose ends on GitHub: proved" : "Loose ends on GitHub: NOT proved")
if (!findings.every((each) => each.ok)) process.exitCode = 1
