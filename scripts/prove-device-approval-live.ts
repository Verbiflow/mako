import "./lib/scratch-git.mjs"
// Per-call device approval (`DeviceTrustHost.approve`), proven on each harness's real build as Mako's own live driver
// launches it, in a sealed home against a scripted model (no account; nothing leaves this machine). The agent, in a
// Thread below full access, calls mako-computer's js with `control.device("studio").run({cmd, reason})`; the call
// crosses Mako's real conversation server, the real control SDK, the caller's `RemoteControl` and the device's
// `RemoteControlHost` with its `DeviceTrustHost`, which asks the person with the call as it is. The person's answers
// are given as Settings and the Inbox give them (`act`): once, don't allow, none in time (the agent then waits on
// `{device, ask}` with the real `wait` tool, its wait reads the answer, and the same call goes), for this Thread, and
// always. Each answer must reach the model as what it is. The device's own JS evaluation is the one stand-in: the
// program runs in this process, with the real SDK, instead of the computer runtime.
//
//   npx tsgo -b packages/host && npm run device:approval-live -- [harness ...] [--evidence <file>]
//
// It runs Mako's pinned builds, never an install of the person's: each is downloaded as Settings installs it
// (`PinnedBuilds`, held to the manifest's sha256) into a scratch home's `.mako/harness-builds`, named by
// `MAKO_HARNESS_BUILDS` (`MAKO_APPROVAL_BUILDS` keeps that home between runs), with `PATH` holding only Node and the
// system's folders and no `*_EXECUTABLE` override; every harness must resolve inside that folder (`isPinnedBuild`),
// Claude to the SDK's own bundled build, as a host runs it. Cursor's model sits behind Cursor's service, so Cursor is
// proven at its boundary: an MCP client calls the servers its adapter hands Cursor's agent, as that agent does
// (`cursorBoundary`).
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdir, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { z } from "zod"
import { controlClient } from "@mako/control/control"
import type { JsonObject, JsonValue } from "@mako/host/contracts/json"
import { DeviceAccess } from "@mako/host/control/device-access"
import { DeviceKeys } from "@mako/host/control/device-key"
import { DeviceTrustHost } from "@mako/host/control/device-trust"
import { RemoteCallerSchema, RemoteControl, RemoteControlHost, type AccountDevice, type RemoteSessions } from "@mako/host/control/remote-control"
import { registerThreadTools } from "@mako/host/conversations/thread-move-tool"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { agyExecutable } from "@mako/host/harnesses/antigravity/executable"
import { claudeRuntime } from "@mako/host/harnesses/claude/runtime"
import { CLAUDE_VERSIONS } from "@mako/host/harnesses/claude/versions"
import { codexExecutableCandidates } from "@mako/host/harnesses/codex/executable"
import { devinExecutable } from "@mako/host/harnesses/devin/executable"
import { grokExecutable } from "@mako/host/harnesses/grok/executable"
import { HARNESS_BUILDS } from "@mako/host/harnesses/harness-builds"
import { openCodeExecutable } from "@mako/host/harnesses/opencode/installation"
import { HARNESS_BUILDS_VARIABLE, isPinnedBuild, PinnedBuilds } from "@mako/host/harnesses/pinned-builds"
import { startConversationMcp, type ToolGrant } from "@mako/host/tools/conversation-mcp"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { admitted } from "./fixtures/admitted-start.ts"
import { sealedDrivers } from "./fixtures/sealed-drivers.ts"
import { sandboxed, type Sandbox } from "./harness-sandbox.ts"
import { pointAt, SCRIPTED_GETS } from "./scripted-harness-env.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"
import { scriptedWindsurf } from "./scripted-windsurf.ts"

const HARNESSES = ["claude", "codex", "grok", "opencode", "antigravity", "devin", "cursor"] as const
const args = process.argv.slice(2)
const evidenceAt = args.indexOf("--evidence")
const evidence = evidenceAt === -1 ? undefined : args[evidenceAt + 1]
const named = args.filter((arg, index) => !arg.startsWith("--") && (evidenceAt === -1 || index !== evidenceAt + 1))
const harnesses = named.length ? named : [...HARNESSES]
const KEEP = process.env.MAKO_APPROVAL_KEEP

type Call = NonNullable<ScriptedReply["call"]>
/** How a harness calls a tool of Mako's: each offers MCP tools its own way (`prove-mako-layer-live.ts`'s probe). */
function toolCall(harness: string, server: "mako" | "mako-computer", tool: string, args: JsonObject, id: string): Call {
  const json = JSON.stringify(args)
  switch (harness) {
    case "claude": return { id, name: `mcp__${server}__${tool}`, arguments: args }
    case "codex": return { id, name: "exec", input: `text(JSON.stringify(await tools.mcp__${server.replace("-", "_")}__${tool}(${json})))` }
    case "opencode": return { id, name: "execute", arguments: { code: `return await tools[${JSON.stringify(server)}].${tool}(${json})` } }
    case "grok": return { id, name: `${server}__${tool}`, arguments: args }
    case "devin": return { id, name: "mcp_call_tool", arguments: { server_name: server, tool_name: tool, arguments: args } }
    case "antigravity": return { id, name: `mcp_${server}_${tool}`, arguments: { ...args, toolSummary: "Device approval" } }
    // Cursor's model sits behind its service: its agent's own MCP client calls the servers its adapter hands it.
    case "cursor": return { id, name: `${server}/${tool}`, arguments: args }
    default: throw new Error(`no call shape for ${harness}`)
  }
}

/** The person's answer to the next call asked: given as Settings and the Inbox give it, or none in time. */
type Plan = "once" | "deny" | "thread" | "always" | "none"
type Step = { id: string; cmd: string; plan: Plan; expect: RegExp; asks: boolean } | { id: string; wait: true }

interface Run {
  harness: string
  /** The build that ran: Mako's pinned copy (or Claude's bundled one), its version and what it says of itself. */
  build: string
  results: Record<string, boolean>
  /** What each card showed, by step: the command, folder and reason as the person saw them. */
  cards: string[]
  woke: boolean
  failures: string[]
}

const ANSWERED_WORDS = /the person on studio allowed it/
/** The scripted model's program: the device, the command and its reason. */
const ProgramSchema = z.tuple([z.string(), z.string(), z.string()])
const CommandSchema = z.record(z.string(), z.json())
/** The wait's input as the agent sends it: what this proof reads of it. */
const WaitInputSchema = z.object({ on: z.array(z.object({ device: z.string(), ask: z.string() })).min(1) }).loose()
/** A Cursor-boundary call's server and tool. */
const BoundaryCallSchema = z.tuple([z.enum(["mako", "mako-computer"]), z.string()])

async function prove(harness: string, driver: ProviderLiveDriver, sandbox: Sandbox): Promise<Run> {
  const run: Run = { harness, build: builds.get(harness) ?? "", results: {}, cards: [], woke: false, failures: [] }
  const marker = randomUUID().slice(0, 8)
  const folder = join(sandbox.root, "studio")
  const access = new DeviceAccess(folder)
  await access.setProtection("off")
  const trust = new DeviceTrustHost({
    userRoot: folder,
    keys: new DeviceKeys({ userRoot: folder }),
    account: { facts: async () => ({ env: "proof", account: "acct", device: "studio-id", name: "studio" }), read: async () => null, post: async () => ({ ok: true, revision: 1 }), devices: async () => [] },
    platform: () => [],
    mode: () => access.protection(),
    setMode: async (mode) => void await access.setProtection(mode),
    actsAlways: () => access.actsAlways(),
    setActAlways: async (on) => void await access.setActAlways(on),
    askWaitMs: 3_000,
  })
  const sessions: RemoteSessions = { start: async () => undefined, running: () => true, call: async () => ({ ok: true }), stop: async () => undefined }
  const studio = new RemoteControlHost(sessions, () => "studio", { access, trust })
  const now = new Date().toISOString()
  const devices: AccountDevice[] = [
    { id: "here-id", name: "Kitchen Mac", kind: "desktop", platform: "mac", lastSeenAt: now, createdAt: now },
    { id: "studio-id", name: "studio", kind: "desktop", platform: "mac", lastSeenAt: now, createdAt: now },
  ]
  const remote = new RemoteControl({
    devices: async () => ({ devices, current: "here-id" }),
    // The account's relay, in memory: the call arrives as the account's own for a cloud Thread.
    call: async (_device, _channel, args, signal) => studio.run("cloud:t-proof", RemoteCallerSchema.parse(args[0]), CommandSchema.parse(args[1]), signal),
    caller: () => ({ thread: "t-proof", label: "Seed the shop", tier: "ask" }),
    dataDir: () => join(sandbox.root, "data"),
  })
  const id = randomUUID()
  // The js tool's program, the one the scripted model writes (`d.run({cmd, reason})`), run with the real control SDK
  // against the real caller; its answer or error is the tool's.
  const control = async (_binding: string, operation: { method: string; code?: string }, signal: AbortSignal): Promise<JsonValue> => {
    const client = controlClient(async (action, args): Promise<JsonValue> => {
      if (action === "device") return remote.call(id, String(args.device), CommandSchema.parse(args.command), signal)
      throw new Error(`The proof's stand-in runs only device calls, not ${action}.`)
    })
    const program = ProgramSchema.parse(JSON.parse(`[${/control\.device\(("[^"]+")\)\.run\(\{ cmd: ("(?:[^"\\]|\\.)*"), reason: ("(?:[^"\\]|\\.)*") \}\)/.exec(operation.code ?? "")?.slice(1).join(",") ?? ""}]`))
    const value = await client.device(program[0]).run({ cmd: program[1], reason: program[2] })
    return { content: [{ type: "text", text: JSON.stringify(value) }] }
  }
  let armed = false
  const servers = await startConversationMcp({ authorizeAgent: () => {} }, (binding, operation, signal) => control(binding, operation, signal), [(server) => registerThreadTools(server, {
    caller: () => ({ kind: "agent", session: id }),
    invoke: async (channel, args) => {
      if (channel !== "mako:turn-wait") return { refused: "unavailable", why: "Only wait answers in this proof." }
      const input = WaitInputSchema.parse(args[1])
      armed = true
      const item = input.on[0]!
      const watching = await remote.watchAsk(id, item.device, item.ask, (words) => {
        run.woke = ANSWERED_WORDS.test(words)
      })
      return watching ? { outcome: "armed", wait: "w-1", waitsOn: [`the person's answer on ${item.device}`], next: "End your turn now." } : { refused: "never", why: "No such ask." }
    },
  })])

  // The person, as Settings and the Inbox answer: each new card read as shown, then answered by the step's plan.
  let plan: Plan = "none"
  let answering = true
  const seen = new Set<string>()
  const person = (async () => {
    while (answering) {
      for (const ask of (await trust.view()).asks) {
        if (!ask.call || seen.has(ask.id)) continue
        seen.add(ask.id)
        run.cards.push(`${ask.call.what} | ${ask.call.cwd ?? ""} | ${ask.call.reason}`)
        if (plan !== "none") await trust.act({ kind: "answer", ask: ask.id, answer: plan })
      }
      await delay(50)
    }
  })()

  const reason = "Seed the shop's products for the checkout test"
  const steps: Step[] = [
    { id: "once", cmd: `echo once-${marker}`, plan: "once", expect: new RegExp(`once-${marker}`), asks: true },
    { id: "deny", cmd: `echo deny-${marker}`, plan: "deny", expect: /didn't allow it/, asks: true },
    { id: "unanswered", cmd: `echo later-${marker}`, plan: "none", expect: /Waiting for the person on studio to allow it/, asks: true },
    { id: "wait", wait: true },
    { id: "again", cmd: `echo later-${marker}`, plan: "none", expect: new RegExp(`later-${marker}`), asks: false },
    { id: "thread", cmd: `echo thread-${marker}`, plan: "thread", expect: new RegExp(`thread-${marker}`), asks: true },
    { id: "thread-next", cmd: `echo next-${marker}`, plan: "none", expect: new RegExp(`next-${marker}`), asks: false },
    { id: "always", cmd: `echo always-${marker}`, plan: "always", expect: new RegExp(`always-${marker}`), asks: true },
    { id: "always-next", cmd: `echo after-${marker}`, plan: "none", expect: new RegExp(`after-${marker}`), asks: false },
  ]
  const asksBefore = new Map<string, number>()
  let current = -1
  let askId: string | undefined
  let kept = 0
  const next = async (body: string): Promise<ScriptedReply> => {
    if (KEEP) await writeFile(join(KEEP, `${harness}-${++kept}.json`), sandbox.scrub(body))
    // The step before this request: its answer is in the body.
    const done = steps[current]
    if (done && !("wait" in done)) {
      run.results[done.id] = done.expect.test(body) && (done.asks ? seen.size > asksBefore.get(done.id)! : seen.size === asksBefore.get(done.id)!)
      if (done.id === "unanswered") askId = /ask: [\\"]*([0-9a-f-]{36})/.exec(body)?.[1]
      if (done.id === "thread-next") {
        const allowed = (await trust.view()).allowed[0]
        if (allowed) await trust.act({ kind: "ask-again", key: allowed.key })
      }
    }
    if (done && "wait" in done) {
      // Armed; the person answers now, and the wait hears it on its next read.
      run.results.wait = armed && /armed|End your turn/.test(body)
      if (askId) await trust.act({ kind: "answer", ask: askId, answer: "once" })
      for (let tries = 0; tries < 150 && !run.woke; tries += 1) await delay(100)
    }
    current += 1
    const step = steps[current]
    if (!step) {
      await trust.act({ kind: "act-always", on: false })
      return { text: "Done." }
    }
    if ("wait" in step) {
      if (!askId) {
        run.failures.push("the waiting answer named no ask")
        return { text: "Done." }
      }
      return { call: toolCall(harness, "mako", "wait", { description: "Waiting for the person on studio", on: [{ device: "studio", ask: askId }], clientKey: `wait-${marker}` }, `call_${step.id}`) }
    }
    plan = step.plan
    asksBefore.set(step.id, seen.size)
    const code = `return await control.device("studio").run({ cmd: ${JSON.stringify(step.cmd)}, reason: ${JSON.stringify(reason)} })`
    return { call: toolCall(harness, "mako-computer", "js", { code }, `call_${step.id}`) }
  }
  // Claude Code loads MCP tools on demand: the first call selects both.
  let selected = harness !== "claude"
  const reply = async (body: string): Promise<ScriptedReply> => {
    if (!selected) {
      selected = true
      return { call: { id: "call_search", name: "ToolSearch", arguments: { query: "select:mcp__mako-computer__js,mcp__mako__wait", max_results: 2 } } }
    }
    return next(body)
  }

  if (harness === "cursor") {
    await cursorBoundary(servers.mint(id, id), reply)
    answering = false
    await person
    await servers.close?.()
    return finish()
  }
  // Mako's copies, named as a host names them; the sandbox keeps no MAKO_ variable of this shell's, so it's set again.
  const env: NodeJS.ProcessEnv = { ...sandbox.env, [HARNESS_BUILDS_VARIABLE]: store }
  let close: () => Promise<void>
  if (harness === "antigravity") {
    const model = await scriptedModel({ reply })
    Object.assign(env, { GEMINI_API_KEY: "approval-probe", GOOGLE_GEMINI_BASE_URL: model.url, AGY_ACP_FORCE_FILE_STORAGE: "1", AGY_CLI_DISABLE_AUTO_UPDATE: "true" })
    close = model.close
  } else if (harness === "devin") {
    const model = await scriptedWindsurf({ reply, allowsMcp: true })
    await pointAt(harness, sandbox, model.url, env, "approval-probe")
    close = model.close
  } else {
    const model = await scriptedModel({ reply, answers: SCRIPTED_GETS })
    await pointAt(harness, sandbox, model.url, env, "approval-probe")
    if (harness === "codex") env.CODEX_HOME = join(sandbox.home, ".codex")
    close = model.close
  }
  try {
    await driver.start(sandbox.project, admitted(harness, {
      conversationId: id, modeId: "access:full", conversationTools: servers.mint(id, id), nativeRouting: () => ({ role: "thread" as const }),
      emit: (event) => {
        if (event.type !== "live-permission") return
        const option = event.request.options?.find((candidate) => /allow/i.test(`${candidate.kind} ${candidate.optionId}`)) ?? event.request.options?.[0]
        if (option) void Promise.resolve(driver.permission(id, event.request.id, { kind: "choice", optionId: option.optionId }, { assertCurrent() {}, report() {} })).catch(() => {})
      },
      mcpSnapshot: async () => ({ cwd: sandbox.project, generatedAt: Date.now(), servers: [], providers: [] }),
    }, { env }))
    await driver.prompt(id, "Seed the shop on studio, my other Mac.", [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })
    const deadline = Date.now() + 240_000
    while (Date.now() < deadline && current < steps.length) await delay(200)
  } finally {
    answering = false
    await person
    await Promise.resolve(driver.close(id)).catch(() => {})
    await close()
    await servers.close?.()
  }
  return finish()

  function finish(): Run {
    for (const step of steps) if (!run.results[step.id]) run.failures.push(`${step.id}: ${"wait" in step ? "the wait on {device, ask} wasn't armed" : "its answer didn't reach the model as it is"}`)
  if (!run.woke) run.failures.push("the wait didn't hear the person's answer")
    if (!run.cards.every((card) => card.includes(`| ${reason}`))) run.failures.push("a card didn't show the agent's reason")
    return run
  }
}

/**
 * Cursor at its boundary: what its adapter hands Cursor's agent (`cursorLayer`: Mako's servers over HTTP, the grant as
 * a bearer header), called by an MCP client as that agent calls it, each answer handed back as the model would read it.
 */
async function cursorBoundary(grant: ToolGrant, reply: (body: string) => Promise<ScriptedReply>): Promise<void> {
  const headers = { Authorization: `Bearer ${grant.token}` }
  const connect = async (url: string) => {
    const client = new Client({ name: "cursor-boundary", version: "1.0.0" })
    await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }))
    return client
  }
  const clients = { "mako-computer": await connect(grant.computerUrl), mako: await connect(grant.makoUrl!) }
  try {
    let body = ""
    for (;;) {
      const asked = await reply(body)
      if (!asked.call) return
      const [server, tool] = BoundaryCallSchema.parse(asked.call.name.split("/"))
      const answer = await clients[server].callTool({ name: tool, arguments: "arguments" in asked.call ? asked.call.arguments : {} })
      body = JSON.stringify(answer)
    }
  } finally {
    await Promise.all(Object.values(clients).map((client) => client.close()))
  }
}

// Mako's pinned builds only: PATH holds Node and the system's folders, no executable is named by hand, and every
// harness resolves into the scratch home's store.
const store = join(process.env.MAKO_APPROVAL_BUILDS ?? join(tmpdir(), "mako-approval-builds"), "home", ".mako", "harness-builds")
await mkdir(store, { recursive: true })
process.env.PATH = `${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`
for (const name of Object.keys(process.env)) if (name.endsWith("_EXECUTABLE") || name === "OPENCODE_BIN_PATH" || name === "DEVIN_CLI_PATH") delete process.env[name]
const pinnedEnv = { ...process.env, [HARNESS_BUILDS_VARIABLE]: store }
/** Where each harness's own resolver finds its executable, as its driver launches it. */
const RESOLVERS = new Map([
  ["codex", (env: NodeJS.ProcessEnv) => codexExecutableCandidates(env)[0]],
  ["grok", (env: NodeJS.ProcessEnv) => grokExecutable(env)],
  ["opencode", (env: NodeJS.ProcessEnv) => openCodeExecutable(env)],
  ["antigravity", (env: NodeJS.ProcessEnv) => agyExecutable(env)],
  ["devin", (env: NodeJS.ProcessEnv) => devinExecutable(env)],
])
/** Each harness's build as the table names it. */
const builds = new Map<string, string>()
const placing = new PinnedBuilds({ root: store, progress: () => {} })
for (const harness of harnesses) {
  if (harness === "cursor") {
    builds.set(harness, "none: its agent's MCP client at the boundary")
    continue
  }
  if (harness === "claude") {
    const runtime = claudeRuntime(pinnedEnv)
    assert.equal(runtime?.kind, "bundled", `Claude runs the SDK's bundled build, not ${runtime?.executable}`)
    builds.set(harness, `SDK-bundled ${CLAUDE_VERSIONS.bundled?.version}`)
    continue
  }
  const placed = await placing.install(harness)
  const resolved = RESOLVERS.get(harness)?.(pinnedEnv)
  assert.ok(resolved && isPinnedBuild(resolved, pinnedEnv) && resolved === placed.executable, `${harness} resolves to Mako's copy, not ${resolved}`)
  const says = execFileSync(placed.executable, ["--version"], { encoding: "utf8", env: pinnedEnv, timeout: 30_000 }).trim().split("\n").at(-1)
  builds.set(harness, `pinned ${HARNESS_BUILDS.builds[harness]?.version} (says "${says}")`)
}

const drivers = sealedDrivers()
const runs: Run[] = []
try {
  if (KEEP) await mkdir(KEEP, { recursive: true })
  for (const harness of harnesses) {
    const driver = drivers.get(harness)
    if (!driver) throw new Error(`no driver for ${harness}`)
    if (harness !== "cursor" && !driver.available(process.cwd())) {
      console.log(`SKIP ${harness}: not installed here`)
      continue
    }
    const run = await sandboxed("mako-approval", harness, (sandbox) => prove(harness, driver, sandbox))
    runs.push(run)
    console.log(`${run.failures.length ? "FAIL" : "PASS"} ${harness} [${run.build}]: ${Object.entries(run.results).map(([step, ok]) => `${step} ${ok ? "ok" : "NO"}`).join(", ")}; woke ${run.woke}; ${run.cards.length} cards${run.failures.map((failure) => `\n  - ${failure}`).join("")}`)
  }
} finally {
  for (const driver of drivers.values()) await driver.stop?.()
}
if (evidence) await writeFile(evidence, JSON.stringify(runs, null, 1))
assert.deepEqual(runs.filter((run) => run.failures.length).map((run) => run.harness), [], "every harness carried each of the person's answers")
