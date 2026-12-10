import "./lib/scratch-git.mjs"
import { execFile, spawn, type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readFile, utimes, writeFile } from "node:fs/promises"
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
 * Loose ends, the default Mako turns on for every person, on a real harness and model, on a host of its own in a scratch
 * home signed in as the person, on a scratch project. Spends model calls: two short seeding turns and one Loose ends run.
 *
 *   npx tsx scripts/prove-loose-ends.ts --out <folder> [--harness claude] [--port 22440]
 *
 * 1. A fresh profile has Loose ends and Agent friction on, as the person's own.
 * 2. Run now with nothing left behind: the gate finds nothing, the run is skipped and no Thread or model call is made.
 * 3. Two Threads leave work behind: one uncommitted change in its worktree, one branch merged with its worktree still
 *    here. Their journals are dated three days back, as if the person left them then.
 * 4. Run now: the gate finds both; the run's agent reads their Threads, reports them, ends notify, and its usage is kept.
 * 5. The next morning's gate, the real `mako diagnostics loose-ends` command: what the run reported is in its memory, so
 *    it finds nothing new and exits 1, and that run would start nothing.
 *
 * With `--port`, the host stays up afterwards behind a web desk on that port, to look at Automations, until the file
 * `--stop` names exists.
 * Every step's evidence goes to `--out/findings.json`.
 */
const { values } = parseArgs({ options: { out: { type: "string" }, harness: { type: "string", default: "claude" }, port: { type: "string" }, stop: { type: "string" } } })
if (!values.out) throw new Error("--out <folder> says where the proof's files go")
const out = resolve(values.out)
const harness = values.harness!
const repo = resolve(import.meta.dirname, "..")
const root = await mkdtemp(join(tmpdir(), "mako-prove-loose-ends-"))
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
    await pause(2_000)
  }
}

let host: ChildProcess | undefined
const call = (channel: string, args: unknown[]) => invokeRuntime(location.socket, CLIENT, channel, args)

const View = z.looseObject({ definition: z.looseObject({ id: z.string(), name: z.string() }), local: z.looseObject({ enabled: z.boolean(), memory: z.looseObject({ text: z.string() }).optional() }), standing: z.string(), fingerprint: z.string(), shipped: z.literal(true).optional() })
const Reading = z.looseObject({ projects: z.array(z.looseObject({ project: z.string(), automations: z.array(View) })) })
const Run = z.looseObject({
  occurrence: z.string(),
  status: z.string(),
  why: z.string().optional(),
  gate: z.looseObject({ key: z.string().optional(), context: Json.optional() }).optional(),
  thread: z.looseObject({ conversation: z.string(), request: z.string() }).optional(),
  report: z.object({ decision: z.string(), outcome: z.string(), title: z.string(), summary: z.string() }).optional(),
  usage: z.object({ tokens: z.number() }).optional(),
  result: z.looseObject({ status: z.string(), summary: z.string() }).optional(),
})
const RunNow = z.union([z.looseObject({ run: Run }), z.looseObject({ refused: z.string() })])
const ownAutomations = async () => Reading.parse(await call("mako:automations-read", [])).projects.find((each) => each.project === USER_AUTOMATIONS)?.automations ?? []
const looseEnds = async () => (await ownAutomations()).find((view) => view.definition.id === "loose-ends")
const Runs = z.array(Run)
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

/** A Thread of the person's in its own worktree, its first message `text`, on full access; resolves when its turn ends. */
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

const Worktrees = z.looseObject({ worktrees: z.array(z.looseObject({ path: z.string(), branch: z.string() })) })
const HeldSummaries = z.array(z.looseObject({ path: z.string(), changes: z.number().optional(), landing: z.looseObject({ kind: z.string() }).optional() }))
const SummaryFile = z.looseObject({ worktrees: z.record(z.string(), z.looseObject({ summary: z.looseObject({ changes: z.number(), landing: z.looseObject({ kind: z.string() }) }) })) })
const GateItems = z.looseObject({ items: z.array(z.looseObject({ kind: z.string(), title: z.string().optional() })) })
const GoalOf = z.looseObject({ goal: z.looseObject({ status: z.string(), tokensUsed: z.number().optional(), tokenBudget: z.number().optional() }).optional() })

try {
  await mkdir(out, { recursive: true })
  await Promise.all([mkdir(project, { recursive: true }), mkdir(location.directory, { recursive: true, mode: 0o700 })])
  const env: NodeJS.ProcessEnv = { ...scratch.env, MAKO_DATA_ROOT: dataRoot, MAKO_WEB_SOCKET: location.socket, MAKO_TELEMETRY: "off", MAKO_PROD: "1" }
  const git = (...args: string[]) => run("git", ["-C", project, ...args], { env })
  await git("init", "-q", "-b", "main")
  await writeFile(join(project, "README.md"), "# Notes app\n\nA scratch project for a proof of Mako's Loose ends.\n")
  await git("add", "-A")
  await git("-c", "user.name=Proof", "-c", "user.email=proof@example.com", "commit", "-qm", "Start")
  host = spawn(process.execPath, [join(repo, "packages/host/dist/mako-host.js")], { env, stdio: ["ignore", "ignore", "pipe"] })
  let errors = ""
  host.stderr?.on("data", (data: Buffer) => (errors = (errors + data.toString()).slice(-4_000)))
  await until("the host", async () => {
    if (host?.exitCode !== null) throw new Error(`The host exited: ${errors}`)
    return (await probeRuntime(location.socket, { timeoutMs: 500 })).state === "ready"
  }, 90_000)
  await assertOwnHarnessStores(call, dataRoot)

  // 1. On for a fresh profile.
  const fresh = await ownAutomations()
  await found("on for a fresh profile", fresh.length === 2 && fresh.every((view) => view.local.enabled && view.standing === "on" && view.shipped), fresh.map((view) => ({ id: view.definition.id, enabled: view.local.enabled, standing: view.standing, shipped: view.shipped ?? false })))

  // 2. Nothing left behind: no Thread, no model.
  const empty = await runNow()
  await found("nothing found costs no model call", empty.status === "gate-skipped" && !empty.thread, { status: empty.status, why: empty.why ?? null, thread: empty.thread?.conversation ?? null })

  // 3. Two Threads leave work behind.
  const unsaved = await threadInWorktree("Write a file named TODO.md at the root of this checkout listing three next steps for rewriting the README (one line each). Don't commit it and don't do anything else. Then say done.", "Plan the README rewrite")
  const merged = await threadInWorktree("Append the line `Built with care.` to README.md and commit it with the message `Add a closing line`. Don't do anything else. Then say done.", "Add a closing line")
  const worktrees = Worktrees.parse(await call("mako:worktrees", []))
  // The second Thread's worktree is the one with a commit main doesn't have.
  let mergedTree: (typeof worktrees.worktrees)[number] | undefined
  for (const each of worktrees.worktrees) {
    if (!existsSync(each.path)) continue
    const { stdout } = await run("git", ["-C", each.path, "log", "--oneline", "main..HEAD"], { env })
    if (stdout.trim()) mergedTree = each
  }
  if (!mergedTree) throw new Error(`No worktree for the second Thread: ${JSON.stringify(worktrees)}`)
  await git("-c", "user.name=Proof", "-c", "user.email=proof@example.com", "merge", "-q", "--no-edit", mergedTree.branch)
  // The summaries the gate reads are the host's cache: read them until both worktrees have theirs.
  await until("worktree summaries", async () => {
    const held = HeldSummaries.parse(await call("mako:worktree-summaries", []))
    const ready = held.filter((each) => worktrees.worktrees.some((tree) => tree.path === each.path))
    return ready.some((each) => (each.changes ?? 0) > 0) && ready.some((each) => each.landing?.kind === "merged") ? ready : undefined
  }, 120_000)
  // The host writes that cache to disk half a minute after a change; the gate reads the file.
  await until("the summaries on disk", async () => {
    const file = SummaryFile.safeParse(JSON.parse(await readFile(join(dataRoot, "worktrees", "summaries.json"), "utf8").catch(() => "{}"))).data
    const held = Object.values(file?.worktrees ?? {}).map((each) => each.summary)
    return held.some((each) => each.changes > 0) && held.some((each) => each.landing.kind === "merged") ? true : undefined
  }, 120_000)
  // As if the person left them three days ago.
  const back = new Date(Date.now() - 3 * 24 * 3_600_000)
  for (const conversation of [unsaved, merged]) await utimes(join(dataRoot, "conversations", `${conversation}.sqlite`), back, back)
  await found("two Threads left work behind", true, { unsaved, merged, branch: mergedTree.branch })

  // 4. Found, read, reported.
  const started = await runNow()
  if (started.status !== "fired" || !started.thread) throw new Error(`The run didn't start a Thread: ${JSON.stringify(started)}`)
  for (const conversation of [unsaved, merged]) await utimes(join(dataRoot, "conversations", `${conversation}.sqlite`), back, back)
  const runThread = started.thread.conversation
  const settled = await until("the Loose ends run to settle", async () => {
    const held = await snapshot(runThread).catch(() => undefined)
    console.log(`RUN ${held ? held.requests.map((request) => request.status).join(",") : "no snapshot"} · ${held?.blocks.length ?? 0} blocks · ${(held?.blocks.at(-1)?.text ?? "").slice(0, 160).replace(/\n/g, " ")}`)
    return (await runsOf()).find((each) => each.occurrence === started.occurrence && each.status !== "fired")
  }, 1_200_000)
  const reply = (await snapshot(started.thread.conversation)).blocks.filter((block) => block.type === "text").map((block) => block.text ?? "").join("\n")
  const items = GateItems.safeParse(started.gate?.context).data?.items ?? []
  await found("the gate found the seeded loose ends", items.some((item) => item.kind === "unsaved-work") && items.some((item) => item.kind === "merged-worktree"), items.map((item) => ({ kind: item.kind, title: item.title ?? null })))
  await found("the run reported them and ended notify", settled.status === "completed" && settled.report?.decision === "notify", { status: settled.status, report: settled.report ?? null, reply: reply.slice(-2_000) })
  await found("its usage was kept", (settled.usage?.tokens ?? 0) > 0, { usage: settled.usage ?? null })
  const memory = (await looseEnds())?.local.memory?.text ?? ""
  await found("its memory holds what it reported", memory.length > 0, { memory })

  // 5. Nothing new: what it reported is in its memory, so the gate (the real command) finds nothing and exits 1.
  const gate = await run(process.execPath, [join(repo, "packages/client/dist/cli.js"), "diagnostics", "loose-ends", "--json"], { env }).then(() => 0, (error: { code?: number }) => error.code ?? -1)
  await found("the next morning's gate finds nothing new, so its run stays silent", gate === 1 && memory.length > 0, { exit: gate })
  const goal = GoalOf.parse(await call("mako:live-snapshot", [runThread])).goal
  await found("what its goal counted against the budget", true, { goal: goal ? Json.parse(JSON.parse(JSON.stringify(goal))) : null })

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
  // What the host held when it failed, before its scratch goes.
  const dump = new Map<string, Json>([["error", error instanceof Error ? error.message : String(error)]])
  try {
    dump.set("runs", Json.parse(JSON.parse(JSON.stringify(await runsOf()))))
    for (const each of await runsOf()) {
      if (!each.thread) continue
      const held = await snapshot(each.thread.conversation)
      dump.set(`thread ${each.occurrence}`, { requests: held.requests.map((request) => ({ id: request.id, status: request.status })), blocks: held.blocks.slice(-12).map((block) => ({ type: block.type, text: (block.text ?? "").slice(0, 600) })) })
    }
  } catch (reading) {
    dump.set("reading", String(reading))
  }
  const log = await readFile(join(dataRoot, "logs", "host.log"), "utf8").catch(() => "")
  dump.set("log", log.split("\n").filter((line) => /automation|gate|warn|error/i.test(line)).slice(-120).join("\n"))
  await writeFile(join(out, "failure.json"), JSON.stringify(Object.fromEntries(dump), null, 2))
  throw error
} finally {
  host?.kill("SIGTERM")
  await pause(2_000)
  scratch.dispose()
  await removeScratch(root).catch(() => undefined)
}
console.log(findings.every((each) => each.ok) ? "Loose ends: proved" : "Loose ends: NOT proved")
if (!findings.every((each) => each.ok)) process.exitCode = 1
