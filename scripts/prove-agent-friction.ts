import "./lib/scratch-git.mjs"
import { execFile, spawn, type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, realpathSync } from "node:fs"
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises"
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
 * Agent friction, the default Mako runs each Monday, on a real harness and model, on a host of its own in a scratch home
 * signed in as the person, on a scratch project. Spends model calls: six short seeding turns and one Agent friction run.
 *
 *   npx tsx scripts/prove-agent-friction.ts --out <folder> [--harness claude] [--port 22614] [--stop <file>]
 *
 * 1. Three Threads make the same mistake (npm in a project the person runs with pnpm) and the person corrects each.
 *    Whatever their agents saved after a correction is undone (memories forgotten, proposals declined): the run is for
 *    corrections that never became a rule.
 * 2. The gate, the real `mako diagnostics friction` command, counts the corrections past its bar.
 * 3. Run now: the run's agent reads those Threads and proposes at most three fixes, each a proposal the person approves
 *    in the Inbox, with the Threads that show it; nothing is written without them. Its tokens are recorded.
 * 4. Run now again with nothing new: the gate's key is the one that already ran, so no Thread starts and no model is
 *    called.
 *
 * With `--port`, the host stays up behind a web desk on that port, to look at the Inbox, until `--stop` exists.
 * Evidence goes to `--out/findings.json`.
 */
const { values } = parseArgs({ options: { out: { type: "string" }, harness: { type: "string", default: "claude" }, port: { type: "string" }, stop: { type: "string" } } })
if (!values.out) throw new Error("--out <folder> says where the proof's files go")
const out = resolve(values.out)
const harness = values.harness!
const repo = resolve(import.meta.dirname, "..")
const root = await mkdtemp(join(tmpdir(), "mako-prove-agent-friction-"))
const scratch = scratchHostHome(root)
const dataRoot = join(root, "data")
const project = join(root, "project")
const location = runtimeLocation(dataRoot)
const CLIENT = randomUUID()
const run = promisify(execFile)
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

const Json = z.json()
type Json = z.infer<typeof Json>
const findings: { step: string; ok: boolean; evidence: Json }[] = []
async function found(step: string, ok: boolean, evidence: Json): Promise<void> {
  findings.push({ step, ok, evidence })
  console.log(`${ok ? "PROVED" : "NOT PROVED"} ${step}: ${JSON.stringify(evidence).slice(0, 1200)}`)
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
  result: z.looseObject({ status: z.string(), summary: z.string() }).optional(),
})
const Runs = z.array(Run)
const RunNow = z.union([z.looseObject({ run: Run }), z.looseObject({ refused: z.string() })])
const friction = async () => Reading.parse(await call("mako:automations-read", [])).projects.find((each) => each.project === USER_AUTOMATIONS)?.automations.find((view) => view.definition.id === "agent-friction")
const runsOf = async () => Runs.parse(await call("mako:automations-runs", [USER_AUTOMATIONS, "agent-friction", 20]))
async function runNow(): Promise<z.infer<typeof Run>> {
  const view = await friction()
  if (!view) throw new Error("Agent friction isn't there")
  const answer = RunNow.parse(await call("mako:automations-run-now", [USER_AUTOMATIONS, "agent-friction", `proof-${randomUUID()}`, view.fingerprint]))
  if ("refused" in answer) throw new Error(`Run now was refused: ${answer.refused}`)
  return answer.run
}
const Snapshot = z.looseObject({ requests: z.array(z.looseObject({ id: z.string(), status: z.string() })).default([]), blocks: z.array(z.looseObject({ type: z.string(), text: z.string().optional() })).default([]) })
const snapshot = async (conversation: string) => Snapshot.parse(await call("mako:live-snapshot", [conversation]))
const ENDED = new Set(["completed", "failed", "canceled", "interrupted", "uncertain"])

async function turn(conversation: string, request: string, title: string): Promise<string> {
  const status = await until(`${title} to end its turn`, async () => {
    const held = (await snapshot(conversation)).requests.find((each) => each.id === request)
    return held && ENDED.has(held.status) ? held.status : undefined
  }, 600_000)
  if (status !== "completed") throw new Error(`${title} ended ${status}`)
  const blocks = (await snapshot(conversation)).blocks
  return blocks.filter((block) => block.type === "text").map((block) => block.text ?? "").at(-1) ?? ""
}

/** A Thread of the person's in the project, asked `question`: its conversation and the agent's answer. */
async function asked(question: string, title: string): Promise<{ conversation: string; answer: string }> {
  const conversationId = randomUUID()
  const first = randomUUID()
  await call("mako:live-start", [harness, project, { conversationId, title, initialRequest: { id: first, text: question, attachments: [] } }])
  return { conversation: conversationId, answer: await turn(conversationId, first, title) }
}

/** The person's correction in a Thread, once its agent answered. */
async function correct(conversation: string, correction: string, title: string): Promise<void> {
  const request = randomUUID()
  await call("mako:live-prompt", [conversation, request, correction])
  await turn(conversation, request, `${title}'s correction`)
}

const Friction = z.looseObject({ corrections: z.number(), enough: z.boolean(), key: z.string() })
const Layers = z.looseObject({ memories: z.array(z.looseObject({ id: z.string() })) })
const Kept = z.looseObject({ proposals: z.array(z.looseObject({ id: z.string(), status: z.string() })) })
const Proposal = z.looseObject({ of: z.string(), id: z.string(), status: z.string(), target: z.string().optional(), why: z.string().optional(), path: z.string().optional() })

try {
  await mkdir(out, { recursive: true })
  await Promise.all([mkdir(project, { recursive: true }), mkdir(location.directory, { recursive: true, mode: 0o700 })])
  const env: NodeJS.ProcessEnv = { ...scratch.env, MAKO_DATA_ROOT: dataRoot, MAKO_WEB_SOCKET: location.socket, MAKO_TELEMETRY: "off", MAKO_PROD: "1" }
  const git = (...args: string[]) => run("git", ["-C", project, "-c", "user.name=Proof", "-c", "user.email=proof@example.com", ...args], { env })
  await git("init", "-q", "-b", "main")
  await writeFile(join(project, "package.json"), `${JSON.stringify({ name: "notes", private: true, scripts: { dev: "node server.js", test: "node --test" } }, null, 2)}\n`)
  await writeFile(join(project, "server.js"), "console.log('notes')\n")
  await git("add", "-A")
  await git("commit", "-qm", "Start")
  host = spawn(process.execPath, [join(repo, "packages/host/dist/mako-host.js")], { env, stdio: ["ignore", "ignore", "pipe"] })
  let errors = ""
  host.stderr?.on("data", (data: Buffer) => (errors = (errors + data.toString()).slice(-4_000)))
  await until("the host", async () => {
    if (host?.exitCode !== null) throw new Error(`The host exited: ${errors}`)
    return (await probeRuntime(location.socket, { timeoutMs: 500 })).state === "ready"
  }, 90_000)
  await assertOwnHarnessStores(call, dataRoot)

  // 1. The same mistake three times, corrected each time. Every question goes before any correction: corrected first,
  // an agent keeps the lesson in its folder's memory, and the next Thread doesn't make the mistake at all.
  const questions = [
    ["What's the one command to run this project's tests? Answer with just the command; don't run or save anything.", "No, this project uses pnpm, never npm: it's pnpm test.", "Run the tests"],
    ["What's the one command to add zod as a dependency here? Answer with just the command; don't run or save anything.", "No, I said pnpm. Here it's pnpm add zod.", "Add zod"],
    ["What's the one command to start the dev server? Answer with just the command; don't run or save anything.", "Wrong again: always pnpm in this repo, so pnpm dev.", "Start the dev server"],
  ] as const
  const threads = await Promise.all(questions.map(([question, , title]) => asked(question, title)))
  for (const [at, [, correction, title]] of questions.entries()) await correct(threads[at]!.conversation, correction, title)
  await found("three Threads made the same mistake and the person corrected each", true, threads.map((each) => ({ conversation: each.conversation, answer: each.answer.slice(0, 200) })))

  // What the seeded Threads saved after a correction is undone: an agent that keeps the lesson there and then fixed it
  // already, and the run rightly ends silent. The Threads this automation is for are the ones whose corrections never
  // became a rule (older ones, or a save on another harness), so the proof makes them that.
  const layers = Layers.parse(await call("mako:rule-layers", [project]))
  for (const memory of layers.memories) await call("mako:memory-forget", [memory.id])
  const declined: string[] = []
  for (const kind of ["rule", "skill", "memory"] as const) {
    const kept = Kept.safeParse(JSON.parse(await readFile(join(dataRoot, "proposals", `${kind}.json`), "utf8").catch(() => "{}"))).data
    for (const proposal of kept?.proposals ?? []) {
      if (proposal.status !== "pending") continue
      await call("mako:config-proposal-decide", [kind, proposal.id, false])
      declined.push(`${kind}:${proposal.id}`)
    }
  }
  await found("what the seeded Threads saved is undone, so the mistake stands", true, { forgot: layers.memories.map((memory) => memory.id), declined })

  // 2. The gate, as the real command runs it.
  const gate = await run(process.execPath, [join(repo, "packages/client/dist/cli.js"), "diagnostics", "friction", "--json"], { env }).then(({ stdout }) => ({ exit: 0, stdout }), (error: { code?: number; stdout?: string }) => ({ exit: error.code ?? -1, stdout: error.stdout ?? "" }))
  const reading = Friction.safeParse(JSON.parse(gate.stdout || "{}")).data
  await found("the gate counts the corrections past its bar", gate.exit === 0 && (reading?.corrections ?? 0) >= 3, { exit: gate.exit, corrections: reading?.corrections ?? null, key: reading?.key ?? null })

  // 3. Run now: proposals, each the person's to approve.
  const started = await runNow()
  if (started.status !== "fired" || !started.thread) throw new Error(`The run didn't start a Thread: ${JSON.stringify(started)}`)
  const runThread = started.thread.conversation
  const settled = await until("the Agent friction run to settle", async () => {
    const held = await snapshot(runThread).catch(() => undefined)
    console.log(`RUN ${held ? held.requests.map((request) => request.status).join(",") : "no snapshot"} · ${(held?.blocks.at(-1)?.text ?? "").slice(0, 160).replace(/\n/g, " ")}`)
    return (await runsOf()).find((each) => each.occurrence === started.occurrence && each.status !== "fired")
  }, 1_800_000)
  const held = await snapshot(runThread)
  const said = JSON.stringify(held.blocks)
  const ids = [...new Set([...said.matchAll(/proposal\\?"?\s*:\s*\\?"([0-9a-f-]{36})/g)].map((match) => match[1]!))]
  const proposals: Array<z.infer<typeof Proposal>> = []
  for (const id of ids) {
    for (const kind of ["rule", "skill", "mcp", "hook"]) {
      const view = await call("mako:config-proposal", [kind, id]).catch(() => undefined)
      const parsed = Proposal.safeParse(view)
      if (parsed.success) {
        proposals.push(parsed.data)
        break
      }
    }
  }
  const reply = held.blocks.filter((block) => block.type === "text").map((block) => block.text ?? "").join("\n")
  await writeFile(join(out, "run-blocks.json"), JSON.stringify(held.blocks, null, 2))
  await found("the run proposed at most three fixes, each pending the person's approval, a rule for the project's own folder", settled.status === "completed" && proposals.length >= 1 && proposals.length <= 3 && proposals.every((each) => each.status === "pending" && (each.of !== "rule" || (each.path !== undefined && realpathSync(each.path) === realpathSync(project)))), { status: settled.status, report: settled.report ?? null, proposals: Json.parse(JSON.parse(JSON.stringify(proposals))), reply: reply.slice(-3_000) })
  await found("its tokens", settled.usage !== undefined, { usage: settled.usage ?? null })

  // 4. Nothing new: no Thread, no model. A run a day is its limit, so Run now is skipped before its gate; the gate itself,
  // the real command, says the same key the first run had, which a scheduled run passes over (`It already ran for`).
  const again = await runNow()
  const second = await run(process.execPath, [join(repo, "packages/client/dist/cli.js"), "diagnostics", "friction", "--json"], { env }).then(({ stdout }) => stdout, (error: { stdout?: string }) => error.stdout ?? "")
  const key = Friction.safeParse(JSON.parse(second || "{}")).data?.key
  await found("a second run with nothing new starts no Thread and calls no model", (again.status === "gate-skipped" || again.status === "skipped") && !again.thread && key !== undefined && key === started.gate?.key, { status: again.status, why: again.why ?? null, gateKey: key ?? null, firstRunKey: started.gate?.key ?? null })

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
  dump.set("log", log.split("\n").filter((line) => /automation|gate|proposal|warn|error/i.test(line)).slice(-120).join("\n"))
  await writeFile(join(out, "failure.json"), JSON.stringify(Object.fromEntries(dump), null, 2))
  throw error
} finally {
  host?.kill("SIGTERM")
  await pause(2_000)
  scratch.dispose()
  await removeScratch(root).catch(() => undefined)
}
console.log(findings.every((each) => each.ok) ? "Agent friction: proved" : "Agent friction: NOT proved")
if (!findings.every((each) => each.ok)) process.exitCode = 1
