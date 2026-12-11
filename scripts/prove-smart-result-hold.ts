import "./lib/scratch-git.mjs"
import { execFile, spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdir, readdir, rm, symlink, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { delimiter, dirname, join } from "node:path"
import { promisify, parseArgs } from "node:util"
import { z } from "zod"
import { holdHostLease } from "@mako/host/base/host-idle"
import { accessModeId } from "@mako/host/contracts/access"
import type { JsonObject } from "@mako/host/contracts/json"
import { invokeRuntime, runtimeInfo } from "@mako/host/transport/connection"
import { hostCommand, runtimeLocation } from "@mako/host/transport/service"
import { assertOwnHarnessStores } from "./lib/proof-host.ts"
import { assertScratchEnvironment, scratchInstall, scratchKeychain, seedScratchHome } from "./scratch-harness-home.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"

/**
 * An Apex's Fins' results on a real host of this checkout's build, in a scratch home: a real OpenCode whose model is
 * the scripted model, with Mako's own five-minute hold (`HOLD_RESULTS_MS`). The Apex starts its Fins through Mako's
 * tools; one stays at work the whole run, so a result that asks nothing is held for it. Checked, each against when the
 * Fin reported and when the Apex's turn carrying its result began (`mako:live-snapshot`):
 *
 * - the first result wakes the Apex at once;
 * - a result it doesn't need is held;
 * - the result of the Fin it waits on (`wait`) reaches it at once, in one turn with the wait's note and what was held;
 * - a Fin answering the message the Apex sent it reaches it at once;
 * - while the person watches the Apex's Thread (`mako:thread-watched`), a result reaches it at once;
 * - and with nobody watching, the next is held again, and goes when the last Fin stops.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/prove-smart-result-hold.ts --root <empty folder> [--opencode 2.2.3] [--report <file>] [--keep]
 *
 * Build first (`npm run build:electron`): the host runs from `dist-electron` and `packages/host/dist`.
 */
const { values } = parseArgs({
  options: {
    root: { type: "string" },
    opencode: { type: "string", default: "2.2.3" },
    report: { type: "string" },
    keep: { type: "boolean", default: false },
  },
})
const root = values.root
if (!root) throw new Error("name an empty folder with --root")
await mkdir(root, { recursive: true })
if ((await readdir(root)).length) throw new Error(`${root} isn't empty: give the proof a folder of its own`)
const run = promisify(execFile)

const scratch = seedScratchHome(root, {}, { keep: values.keep })
scratchKeychain(scratch.home)
const home = scratch.home
const checks: Array<{ ok: boolean; what: string }> = []
const check = <Found>(what: string, ok: boolean, detail?: Found) => {
  checks.push({ ok, what })
  console.log(ok ? `PASS ${what}` : `FAIL ${what} ${JSON.stringify(detail)?.slice(0, 600)}`)
}
const timeline: Array<{ at: number; what: string }> = []
const began = Date.now()
const mark = (what: string, at = Date.now()) => {
  timeline.push({ at: at - began, what })
  console.log(`${((at - began) / 1000).toFixed(1).padStart(6)} s  ${what}`)
}

const answers = new Map<string, string>()
const TOOL = /Call the Mako tool ([a-z_]+) with ([A-Za-z0-9_-]+) \(proof ([a-z0-9-]+)\)/g
const FIN = /You're fin:([a-z0-9-]+),/
const AnswerOf = z.object({ content: z.string() }).loose()
/**
 * How long each Fin thinks before it reports, as words of reasoning streamed one every `pace` ms: `slow` stays at work
 * the whole run; the others report once the Apex's turn that started them is over.
 */
const THINKS = {
  slow: { words: 90, pace: 8_000 },
  early: { words: 1, pace: 0 },
  held: { words: 10, pace: 3_000 },
  waited: { words: 15, pace: 4_000 },
  watched: { words: 4, pace: 3_000 },
  quiet: { words: 4, pace: 3_000 },
} satisfies Record<string, { words: number; pace: number }>
const thinksOf = (fin: string): { words: number; pace: number } => Object.entries(THINKS).find(([name]) => name === fin)?.[1] ?? { words: 1, pace: 0 }
const execute = (id: string, code: string): ScriptedReply => ({ call: { id, name: "execute", arguments: { code } } })
const thinking = (words: number) => Array.from({ length: words }, (_, i) => `step${i + 1}`).join(" ")
const report = (id: string, summary: string, think: { words: number; pace: number }): ScriptedReply => ({
  ...(think.words > 1 && { reasoning: thinking(think.words), pace: think.pace }),
  ...execute(id, `return await tools.mako.agents_report(${JSON.stringify({ status: "done", summary, clientKey: id })})`),
})
const model = await scriptedModel({
  aside: "Result hold proof",
  reply: (text): ScriptedReply => {
    const fin = FIN.exec(text)?.[1]
    if (fin) {
      // Its lead's message after its first result: a second pass, answered a few seconds on.
      if (text.includes("Second pass")) {
        const id = `call_report_${fin}_again`
        return text.includes(`"${id}"`) ? { text: "Reported." } : report(id, `Second pass of ${fin}: the cache key is fixed.`, { words: 4, pace: 2_000 })
      }
      const id = `call_report_${fin}`
      if (text.includes(`"${id}"`)) return { text: "Reported." }
      return report(id, `${fin} is checked: nothing to fix.`, thinksOf(fin))
    }
    const asked = [...text.matchAll(TOOL)].at(-1)
    if (!asked) return { text: "OK" }
    const [, tool, input, token] = asked
    const id = `call_tool_${token}`
    if (!text.includes(`"${id}"`)) return execute(id, `return await tools.mako.${tool}(${Buffer.from(input!, "base64url").toString()})`)
    const at = text.lastIndexOf(`"tool_use_id":"${id}"`)
    const found = /"content":("(?:[^"\\]|\\.)*")/.exec(text.slice(at))
    if (found && !answers.has(token!)) answers.set(token!, AnswerOf.safeParse({ content: JSON.parse(found[1]!) }).data?.content ?? "")
    return { text: `done ${token}` }
  },
})
await mkdir(join(home, ".config", "opencode"), { recursive: true })
await writeFile(join(home, ".config", "opencode", "opencode.json"), JSON.stringify({ $schema: "https://opencode.ai/config.json", enabled_providers: ["anthropic"], provider: { anthropic: { options: { baseURL: `${model.url}/v1`, apiKey: "hold-proof" } } } }, null, 2))

const project = join(home, "projects", "hold-proof")
await mkdir(project, { recursive: true })
await writeFile(join(project, "README.md"), "A proof's project.\n")
await run("git", ["-C", project, "init", "-q", "-b", "main"], { env: { ...scratch.env } })
await run("git", ["-C", project, "add", "-A"], { env: { ...scratch.env } })
await run("git", ["-C", project, "-c", "user.name=proof", "-c", "user.email=proof@example.invalid", "commit", "-qm", "start"], { env: { ...scratch.env } })

// The host's PATH: this run's own tools and the system's, and nothing else, so no harness of the person's is found.
const tools = join(home, "proof-tools")
await mkdir(tools, { recursive: true })
await symlink(process.execPath, join(tools, "node"))
await symlink(join(dirname(process.execPath), "npm"), join(tools, "npm"))
const opencodePrefix = join(home, "opencode")
const { NVM_BIN: _theirs, ...scratchEnv } = scratch.env
const installEnv: NodeJS.ProcessEnv = { ...scratchEnv, NPM_CONFIG_PREFIX: join(home, "npm"), PATH: [tools, "/usr/bin", "/bin"].join(delimiter) }
await scratchInstall("npm", ["install", "-g", "--prefix", opencodePrefix, "--allow-scripts=@opencode/cli", `@opencode/cli@${values.opencode}`], { env: installEnv })
const hostEnv: NodeJS.ProcessEnv = { ...installEnv, PATH: [join(opencodePrefix, "bin"), tools, "/usr/bin", "/bin"].join(delimiter), MAKO_SCREENLESS: "1", OPENCODE_DISABLE_MODELS_FETCH: "1", MAKO_FIN_SLOTS: "8" }
assertScratchEnvironment(hostEnv, "the result hold proof's host")

// SAFETY: the electron package's main export is the path of its executable.
const electron = createRequire(import.meta.url)("electron") as string
const dataRoot = join(home, "Library", "Application Support", "mako-hold-proof", "profile")
const command = hostCommand({ executable: electron, args: [process.cwd()], env: { ...hostEnv, MAKO_DATA_ROOT: dataRoot, MAKO_WEB_SOCKET: runtimeLocation(dataRoot).socket } })
const host = spawn(command.executable, command.args, { env: command.env, stdio: "ignore" })
for (const deadline = Date.now() + 60_000; !(await runtimeInfo(runtimeLocation(dataRoot).socket).catch(() => null)); ) {
  if (Date.now() > deadline) throw new Error(`the host didn't start within a minute; its log is ${join(dataRoot, "logs", "host.log")}`)
  await new Promise((resolve) => setTimeout(resolve, 250))
}
const release = await holdHostLease(runtimeLocation(dataRoot).directory)
const client = randomUUID()
const call = (channel: string, args: unknown[]) => invokeRuntime(runtimeLocation(dataRoot).socket, client, channel, args)
await assertOwnHarnessStores(call, dataRoot)

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const Snapshot = z.object({
  requests: z.array(z.object({ id: z.string(), status: z.string(), text: z.string().default(""), dispatchedAt: z.number().optional(), createdAt: z.number().optional(), digest: z.unknown().optional() }).loose()).default([]),
  nativeAgents: z.object({ agents: z.array(z.object({ child: z.object({ name: z.string().optional(), state: z.object({ kind: z.string() }).loose().optional() }).loose().optional() }).loose()) }).loose().optional(),
}).loose()
const snapshot = async (id: string) => Snapshot.parse(await call("mako:live-snapshot", [id]))
const until = async (ok: () => Promise<boolean>, ms = 60_000) => {
  for (const deadline = Date.now() + ms; ; await pause(250)) {
    if (await ok().catch(() => false)) return true
    if (Date.now() > deadline) return false
  }
}

let turns = 0
/** A turn of the Apex whose agent calls one Mako tool: its answer, as the tool's text. */
async function tool(conversation: string, name: string, input: JsonObject): Promise<string> {
  const token = `t${++turns}`
  await call("mako:live-prompt", [conversation, randomUUID(), `Call the Mako tool ${name} with ${Buffer.from(JSON.stringify(input)).toString("base64url")} (proof ${token})`, []])
  for (const deadline = Date.now() + 3 * 60_000; !answers.has(token); await pause(200))
    if (Date.now() > deadline) throw new Error(`${name} never answered ${JSON.stringify(input)}: ${JSON.stringify((await snapshot(conversation)).requests.slice(-2))}`)
  await until(async () => (await snapshot(conversation)).requests.every((request) => request.status !== "dispatching" && request.status !== "queued"), 60_000)
  return answers.get(token) ?? ""
}

/** Each Fin's state by name, as the Apex's roster says it. */
const states = async (conversation: string) => new Map(((await snapshot(conversation)).nativeAgents?.agents ?? []).flatMap((agent) => agent.child?.name ? [[agent.child.name, agent.child.state?.kind ?? ""] as const] : []))
/** The Apex's first turn after `since` whose words name the Fin, sent: when it went. */
const heardAt = async (conversation: string, fin: string, since: number) =>
  (await snapshot(conversation)).requests.filter((request) => request.dispatchedAt !== undefined && request.dispatchedAt >= since && request.text.includes(`"${fin}"`)).sort((left, right) => left.dispatchedAt! - right.dispatchedAt!)[0]

/**
 * When a Fin's row first reads ended (polled each 250 ms), after `since` for a second pass. Its harness turn ends a few
 * seconds after its report, so a result sent at once reaches the Apex before this: its latency here is negative.
 */
async function reportedAt(conversation: string, fin: string, since: number, ms = 3 * 60_000): Promise<number | undefined> {
  let at: number | undefined
  await until(async () => {
    const state = (await states(conversation)).get(fin)
    if (state === "ended" && Date.now() >= since) at = Date.now()
    return at !== undefined
  }, ms)
  return at
}

const latencies: Record<string, number> = {}
async function runProof() {
  await call("mako:open-tab", [{ cwd: project }])
  const apex = randomUUID()
  const first = randomUUID()
  await call("mako:live-start", ["opencode", project, { conversationId: apex, title: "Result hold proof Apex", modeId: accessModeId("full"), initialRequest: { id: first, text: "Say OK.", attachments: [] } }])
  check("the Apex's first turn ends", await until(async () => (await snapshot(apex)).requests.find((request) => request.id === first)?.status === "completed", 2 * 60_000))
  const start = async (name: string) => {
    const text = await tool(apex, "agents_start", { brief: { objective: `Hold proof: check ${name}.` }, harness: "opencode", name, clientKey: `start-${name}` })
    check(`agents_start ${name} answers`, !text.startsWith("refused"), text)
    mark(`the Apex started ${name}`)
  }
  /** The Fin's result and the Apex's turn that carried it: how long between, and that turn's words. */
  const needed = async (name: string, fin: string, since: number): Promise<string | undefined> => {
    const at = await reportedAt(apex, fin, since)
    if (at === undefined) {
      check(`${fin} reported`, false)
      return undefined
    }
    mark(`${fin}'s row reads ended`, at)
    const heard = await until(async () => (await heardAt(apex, fin, since)) !== undefined, 6 * 60_000)
    const turn = await heardAt(apex, fin, since)
    if (!heard || !turn) {
      check(`the Apex heard ${fin}`, false)
      return undefined
    }
    mark(`the Apex's turn carrying ${fin} began`, turn.dispatchedAt!)
    latencies[name] = turn.dispatchedAt! - at
    return turn.text
  }
  const held = async (fin: string, since: number) => {
    const at = await reportedAt(apex, fin, since)
    if (at === undefined) return false
    mark(`${fin}'s row reads ended`, at)
    await pause(15_000)
    const heard = await heardAt(apex, fin, since)
    const queued = (await snapshot(apex)).requests.some((request) => request.status === "held" && request.digest !== undefined && request.text.includes(`"${fin}"`))
    mark(`15 s on, ${fin} is ${heard ? "heard" : queued ? "held in the Apex's queue" : "nowhere"}`)
    return !heard && queued
  }

  await start("slow")
  const t0 = Date.now()
  await start("early")
  const earlyText = await needed("first", "early", t0)
  check(`the first result wakes the Apex at once (${latencies.first} ms)`, earlyText !== undefined && latencies.first! < 5_000, latencies)
  await until(async () => (await snapshot(apex)).requests.every((request) => request.status !== "dispatching"), 60_000)

  const t1 = Date.now()
  await start("held")
  await start("waited")
  const armed = await tool(apex, "wait", { on: [{ fin: "waited" }], description: "Waiting for the waited Fin", clientKey: "wait-waited" })
  check("the wait is armed", armed.includes("armed"), armed)
  mark("the Apex armed wait on waited, and its turn ended")
  check("a result the Apex doesn't need is held for the Fin still at work", await held("held", t1))
  const waitedText = await needed("waited", "waited", t1)
  check(`the waited-for result reaches the Apex at once (${latencies.waited} ms)`, waitedText !== undefined && latencies.waited! < 5_000, latencies)
  check("in one turn with the held result and the wait's note", waitedText !== undefined && waitedText.includes(`"held"`) && waitedText.includes("Waiting for the waited Fin"), waitedText?.slice(0, 600))
  await until(async () => (await snapshot(apex)).requests.every((request) => request.status !== "dispatching"), 60_000)

  const t2 = Date.now()
  const sent = await tool(apex, "agents_send", { to: "early", text: "Second pass: recheck the cache key.", clientKey: "again", expects: "answer" })
  check("agents_send answers", !sent.startsWith("refused"), sent)
  mark("the Apex sent early a second pass, expecting an answer")
  await until(async () => (await states(apex)).get("early") !== "ended", 30_000)
  const answerText = await needed("answer", "early", t2)
  check(`the Fin's answer reaches the Apex at once (${latencies.answer} ms)`, answerText !== undefined && latencies.answer! < 5_000 && answerText.includes("Second pass of early"), latencies)
  await until(async () => (await snapshot(apex)).requests.every((request) => request.status !== "dispatching"), 60_000)

  await call("mako:thread-watched", [apex, true])
  mark("a window says the person watches the Apex's Thread")
  const t3 = Date.now()
  await start("watched")
  const watchedText = await needed("watched", "watched", t3)
  check(`while the person watches, a result reaches the Apex at once (${latencies.watched} ms)`, watchedText !== undefined && latencies.watched! < 5_000, latencies)
  await call("mako:thread-watched", [apex, false])
  mark("the window says the person stopped watching")
  await until(async () => (await snapshot(apex)).requests.every((request) => request.status !== "dispatching"), 60_000)

  const t4 = Date.now()
  await start("quiet")
  check("nobody watching, the next result is held again", await held("quiet", t4))
  const t5 = Date.now()
  const stopped = await tool(apex, "agents_stop", { child: "slow", reason: "The proof is over." })
  mark("the Apex stopped slow, its last Fin at work")
  const lastHeard = await until(async () => (await heardAt(apex, "quiet", t4)) !== undefined, 60_000)
  const lastTurn = await heardAt(apex, "quiet", t4)
  if (lastTurn) mark("the Apex's turn carrying quiet began", lastTurn.dispatchedAt!)
  check("with none at work, the held result goes", lastHeard && (lastTurn?.dispatchedAt ?? 0) >= t5, { stopped: stopped.slice(0, 200) })
}

let failure: unknown
try {
  await runProof()
} catch (error) {
  failure = error
  console.error(error)
}
const exited = host.exitCode === null && host.signalCode === null ? new Promise((resolve) => host.once("exit", resolve)) : Promise.resolve()
host.kill("SIGTERM")
await exited
await release?.()
await model.close()
scratch.dispose()
const passed = checks.filter((each) => each.ok).length
const summary = `${passed} of ${checks.length} checks passed${failure ? ", and the run stopped early" : ""}`
if (values.report) await writeFile(values.report, `${JSON.stringify({ summary, latencies, timeline, checks }, null, 2)}\n`)
if (!values.keep) await rm(root, { recursive: true, force: true })
console.log(`LATENCIES ${JSON.stringify(latencies)}`)
console.log(summary)
process.exit(failure || passed !== checks.length ? 1 : 0)
