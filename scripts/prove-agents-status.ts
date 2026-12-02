import "./lib/scratch-git.mjs"
import { execFile, spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdir, readdir, rm, symlink, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { delimiter, dirname, join } from "node:path"
import { promisify, parseArgs } from "node:util"
import { Tiktoken } from "js-tiktoken/lite"
import o200kBase from "js-tiktoken/ranks/o200k_base"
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
 * `agents_status` on a real host of this checkout's build, in a scratch home: a real OpenCode whose model is the
 * scripted model. Its Apex starts six Fins through Mako's tools, each scripted into a state (one done, one done with a
 * decision for the person, one failed, two at work on a slow answer and one queued behind them for a slot, the host's
 * Fins at once held to two), then calls `agents_status` as its harness calls any Mako tool, through Code Mode. What it
 * reads is checked against the host's own calls: each Fin's state as the Apex's roster says it, and the spend each
 * conversation's turns measured (`mako:live-snapshot`), summed by model.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/prove-agents-status.ts --root <empty folder> [--opencode 2.2.3] [--report <file>] [--keep]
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
const encoder = new Tiktoken(o200kBase)

const scratch = seedScratchHome(root, {}, { keep: values.keep })
scratchKeychain(scratch.home)
const home = scratch.home
const checks: Array<{ ok: boolean; what: string }> = []
const check = <Found>(what: string, ok: boolean, detail?: Found) => {
  checks.push({ ok, what })
  console.log(ok ? `PASS ${what}` : `FAIL ${what} ${JSON.stringify(detail)?.slice(0, 600)}`)
}

/** What each `tool <token>` turn's call answered, by its token. */
const answers = new Map<string, string>()
const TOOL = /Call the Mako tool ([a-z_]+) with ([A-Za-z0-9_-]+) \(proof ([a-z0-9-]+)\)/g
const FIN = /You're fin:([a-z0-9-]+),/
const AnswerOf = z.object({ content: z.string() }).loose()
/** What each Fin reports, by its name; `busy-*` answer slowly instead, and stay at work. */
const REPORTS = {
  done: { status: "done", summary: "Shipped the parser fix.", artifacts: [{ kind: "pull-request", ref: "https://github.com/acme/app/pull/41" }] },
  decide: { status: "done", summary: "Both layouts work.", question: "Which layout ships?", options: [{ label: "Grid" }, { label: "List" }], decides: "person" },
  broke: { status: "failed", summary: "The migration can't run: the table is locked." },
} satisfies Record<string, JsonObject>
const reportOf = (fin: string): JsonObject | undefined => (fin === "done" || fin === "decide" || fin === "broke" ? REPORTS[fin] : undefined)
const execute = (id: string, code: string): ScriptedReply => ({ call: { id, name: "execute", arguments: { code } } })
const model = await scriptedModel({
  aside: "Status proof",
  reply: (text): ScriptedReply => {
    const fin = FIN.exec(text)?.[1]
    if (fin) {
      if (fin.startsWith("busy")) return { text: "Still working through the suite, one file at a time.", pace: 30_000 }
      const report = reportOf(fin)
      if (!report) return { text: "OK" }
      const id = `call_report_${fin}`
      return text.includes(`"${id}"`) ? { text: "Reported." } : execute(id, `return await tools.mako.agents_report(${JSON.stringify({ ...report, clientKey: `report-${fin}` })})`)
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
await writeFile(join(home, ".config", "opencode", "opencode.json"), JSON.stringify({ $schema: "https://opencode.ai/config.json", enabled_providers: ["anthropic"], provider: { anthropic: { options: { baseURL: `${model.url}/v1`, apiKey: "status-proof" } } } }, null, 2))

const project = join(home, "projects", "status-proof")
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
// Two Fins at once here, so a third waits for a slot.
const hostEnv: NodeJS.ProcessEnv = { ...installEnv, PATH: [join(opencodePrefix, "bin"), tools, "/usr/bin", "/bin"].join(delimiter), MAKO_SCREENLESS: "1", OPENCODE_DISABLE_MODELS_FETCH: "1", MAKO_FIN_SLOTS: "2" }
assertScratchEnvironment(hostEnv, "the status proof's host")

// SAFETY: the electron package's main export is the path of its executable.
const electron = createRequire(import.meta.url)("electron") as string
const dataRoot = join(home, "Library", "Application Support", "mako-status-proof", "profile")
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

/** The answer as the tool said it: the parts this proof reads of `AgentsStatus`. */
const StatusSchema = z.looseObject({
  fins: z.object({ total: z.number(), needs: z.number(), working: z.number(), queued: z.number(), idle: z.number(), failed: z.number(), done: z.number() }),
  waits: z.record(z.string(), z.number()).optional(),
  room: z.looseObject({ here: z.object({ working: z.number(), of: z.number() }).optional() }),
  list: z.array(z.looseObject({ name: z.string(), state: z.string(), wait: z.string().optional(), why: z.string().optional() })),
  spend: z.looseObject({ models: z.array(z.looseObject({ harness: z.string(), model: z.string(), tokens: z.number(), usd: z.number() })), basis: z.string(), unread: z.number().optional() }),
  harnesses: z.array(z.looseObject({ harness: z.string(), working: z.number() })),
})
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const Spend = z.object({ provider: z.string(), model: z.string().optional(), tokens: z.object({ input: z.number(), output: z.number(), cacheRead: z.number(), cacheWrite: z.number() }).loose().optional(), cost: z.number().optional(), estimate: z.object({ amount: z.number() }).loose().optional() }).loose()
const Snapshot = z.object({
  threadId: z.string().optional(),
  requests: z.array(z.object({ id: z.string(), status: z.string(), spend: Spend.optional() }).loose()).default([]),
  nativeAgents: z.object({ agents: z.array(z.object({ child: z.object({ name: z.string().optional(), conversation: z.string().optional(), state: z.object({ kind: z.string() }).loose().optional() }).loose().optional() }).loose()) }).loose().optional(),
}).loose()
const snapshot = async (id: string) => Snapshot.parse(await call("mako:live-snapshot", [id]))
const until = async (ok: () => Promise<boolean>, ms = 60_000) => {
  for (const deadline = Date.now() + ms; ; await pause(500)) {
    if (await ok().catch(() => false)) return true
    if (Date.now() > deadline) return false
  }
}

let turns = 0
/** A turn of the Apex whose agent calls one Mako tool: its answer, as the tool's text. */
async function tool(conversation: string, name: string, input: JsonObject): Promise<string> {
  const token = `t${++turns}`
  await call("mako:live-prompt", [conversation, randomUUID(), `Call the Mako tool ${name} with ${Buffer.from(JSON.stringify(input)).toString("base64url")} (proof ${token})`, []])
  for (const deadline = Date.now() + 3 * 60_000; !answers.has(token); await pause(300))
    if (Date.now() > deadline) throw new Error(`${name} never answered ${JSON.stringify(input)}: ${JSON.stringify((await snapshot(conversation)).requests.slice(-2))}`)
  // Its turn ends before the next is sent, so the next prompt isn't queued behind it.
  await until(async () => (await snapshot(conversation)).requests.every((request) => request.status !== "dispatching" && request.status !== "queued"), 60_000)
  return answers.get(token) ?? ""
}
const fins = async (conversation: string) => new Map(((await snapshot(conversation)).nativeAgents?.agents ?? []).flatMap((agent) => agent.child?.name ? [[agent.child.name, agent.child] as const] : []))

async function runProof() {
  await call("mako:open-tab", [{ cwd: project }])
  const apex = randomUUID()
  const first = randomUUID()
  await call("mako:live-start", ["opencode", project, { conversationId: apex, title: "Status proof Apex", modeId: accessModeId("full"), initialRequest: { id: first, text: "Say OK.", attachments: [] } }])
  check("the Apex's first turn ends", await until(async () => (await snapshot(apex)).requests.find((request) => request.id === first)?.status === "completed", 2 * 60_000), (await snapshot(apex)).requests)

  const start = async (name: string, extra: JsonObject = {}) => {
    const text = await tool(apex, "agents_start", { brief: { objective: `Status proof: ${name}.` }, harness: "opencode", name, clientKey: `start-${name}`, ...extra })
    check(`agents_start ${name} answers`, !text.startsWith("refused"), text)
  }
  // One at a time: the host runs two Fins at once, and the two that stay at work come after these.
  for (const name of ["done", "decide", "broke"]) {
    await start(name)
    check(`${name} reports and ends`, await until(async () => (await fins(apex)).get(name)?.state?.kind === "ended", 3 * 60_000), [...(await fins(apex))])
  }
  await start("busy-1")
  await start("busy-2")
  check("two Fins at work", await until(async () => {
    const now = await fins(apex)
    return ["busy-1", "busy-2"].every((name) => now.get(name)?.state?.kind === "working")
  }, 2 * 60_000), [...(await fins(apex))])
  await start("waits", { queue: true })

  // The spend each conversation's turns measured, as the app reads it, summed by model: before the status call and after.
  const measure = async () => {
    const roster = await fins(apex)
    const conversations = [apex, ...[...roster.values()].flatMap((child) => (child.conversation ? [child.conversation] : []))]
    const measured = new Map<string, number>()
    for (const conversation of conversations)
      for (const request of (await snapshot(conversation)).requests) {
        const spend = request.spend
        if (!spend?.tokens) continue
        const key = `${spend.provider}/${spend.model ?? "unknown"}`
        measured.set(key, (measured.get(key) ?? 0) + spend.tokens.input + spend.tokens.output + spend.tokens.cacheRead + spend.tokens.cacheWrite)
      }
    return measured
  }
  const before = await measure()
  const text = await tool(apex, "agents_status", {})
  console.log(text)
  const status = StatusSchema.parse(JSON.parse(text.slice(text.indexOf("{"))))
  const roster = await fins(apex)
  check("the counts: 1 needs the person, 2 at work, 1 queued, 1 failed, 1 done", JSON.stringify(status.fins) === JSON.stringify({ total: 6, needs: 1, working: 2, queued: 1, idle: 0, failed: 1, done: 1 }), { status: status.fins, roster: [...roster].map(([name, child]) => [name, child.state?.kind]) })
  check("the queued one waits for a slot", status.waits?.slot === 1 && status.list.find((each) => each.name === "waits")?.wait === "slot", status.waits)
  check("the compact list names what isn't done", JSON.stringify(status.list.map((each) => each.name).sort()) === JSON.stringify(["broke", "busy-1", "busy-2", "decide", "waits"]), status.list.map((each) => each.name))
  check("the decision is the person's, with its question", status.list.find((each) => each.name === "decide")?.state === "needs" && /Which layout ships/.test(status.list.find((each) => each.name === "decide")?.why ?? ""), status.list.find((each) => each.name === "decide"))
  check("the host's room: 2 of 2 at once here", status.room.here?.working === 2 && status.room.here.of === 2, status.room)

  const after = await measure()
  const said = new Map(status.spend.models.map((each) => [`${each.harness}/${each.model}`, each.tokens]))
  // Every turn measured before the call is in it, and nothing past what was measured after it (the status call's own
  // turn, and the two at work, run on between).
  const within = [...after.keys()].every((key) => (before.get(key) ?? 0) <= (said.get(key) ?? 0) && (said.get(key) ?? 0) <= after.get(key)!) && [...said.keys()].every((key) => after.has(key))
  check("the spend by model holds every turn the conversations measured", within && before.size > 0, { before: [...before], said: [...said], after: [...after] })
  check("a cheap model's spend is a fraction of a cent, not $0", status.spend.models.every((each) => each.usd > 0), status.spend.models)
  check("each model's spend is in USD at API prices, said so", status.spend.basis.includes("API prices") && status.spend.models.every((each) => each.usd >= 0), status.spend)
  check("no Thread of the Shiver was left unread", status.spend.unread === undefined, status.spend)
  check("the harness OpenCode is listed with its Fins at work", status.harnesses.some((each) => /opencode/i.test(each.harness) && each.working === 2), status.harnesses)
  const tokens = encoder.encode(text).length
  check(`the compact answer is small: ${text.length} characters, ${tokens} tokens for 6 Fins`, tokens < 900)
  const detail = await tool(apex, "agents_status", { detail: true })
  const detailTokens = encoder.encode(detail).length
  check(`detail names all 6 Fins: ${detail.length} characters, ${detailTokens} tokens`, StatusSchema.parse(JSON.parse(detail.slice(detail.indexOf("{")))).list.length === 6, detail.slice(0, 400))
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
if (values.report) await writeFile(values.report, `${JSON.stringify({ summary, checks }, null, 2)}\n`)
if (!values.keep) await rm(root, { recursive: true, force: true })
console.log(summary)
process.exit(failure || passed !== checks.length ? 1 : 0)
