import "./lib/scratch-git.mjs"
// Native routing as each real harness runs it: the CLI Mako launches, through
// Mako's own live driver, in a sealed home, against the scripted model (no
// account; nothing leaves this machine). Each harness runs one turn as an Apex
// and one as an ordinary Thread, and in each the model calls the harness's
// own spawn tool:
//
// - as an Apex, the spawn never starts a child: the harness offered no such
//   tool, or Claude's PreToolUse (agy's, through Mako's hooks) denied it with the message naming
//   `agents_start`, which the model reads next; and no subagent reaches the
//   roster;
// - as an ordinary Thread, the child runs and is observed (`live-agent`), and
//   Claude's child starts with Mako's paragraph for native children.
//
// agy's other spawn tools, a `swarm` `add` of two workers and a `run_workflow`
// whose script starts two agents, each run the same two ways: refused as an
// Apex before any agent asks the model; run as an ordinary Thread with each
// agent asking the model and reaching the roster.
//
// Codex also resumes the Apex's thread in a new app-server, which must keep
// spawning off. Cursor has no stand-in for its model, so its control is
// checked against its own service by `test:native-routing-cursor`.
//
//   npm run test:native-routing-live [-- <harness>...]
//
// `--evidence <dir>` writes each run's requests and events there.
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdir, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { z } from "zod"
import type { JsonObject } from "@mako/host/contracts/json"
import type { LiveDriverEvent } from "@mako/host/contracts/live-conversations"
import { NATIVE_CHILD_INSTRUCTIONS, type NativeRoutingCapability, type RoutedThread } from "@mako/host/contracts/native-routing"
import { installClaude } from "@mako/host/harnesses/claude/index"
import { installCodex } from "@mako/host/harnesses/codex/index"
import { installDevin } from "@mako/host/harnesses/devin/index"
import { installGrok } from "@mako/host/harnesses/grok/index"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { installOpenCode } from "@mako/host/harnesses/opencode/index"
import { installAntigravity } from "@mako/host/harnesses/antigravity/index"
import { namedHookAnswer, PendingNotes } from "@mako/host/harnesses/call-gate"
import { CallNotes } from "@mako/host/harnesses/call-notes"
import { WriteHolds } from "@mako/host/harnesses/write-holds"
import { startConversationMcp } from "@mako/host/tools/conversation-mcp"
import { admitted } from "./fixtures/admitted-start.ts"
import { sealedDrivers } from "./fixtures/sealed-drivers.ts"
import { sandboxed, type Sandbox } from "./harness-sandbox.ts"
import { pointAt, SCRIPTED_GETS } from "./scripted-harness-env.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"
import { scriptedWindsurf } from "./scripted-windsurf.ts"

const args = process.argv.slice(2)
const evidenceAt = args.indexOf("--evidence")
const evidence = evidenceAt === -1 ? undefined : args.splice(evidenceAt, 2)[1]

const CHILD_TASK = "List the files in this folder and report their names."
/** The deny's own words, as the model reads them in the spawn's result. */
const ROUTED = "routes background, parallel and writing work through Mako"

/** One spawn call, as the model makes it, and how many agents it starts. */
interface SpawnCall {
  tool: string
  arguments: JsonObject
  agents?: number
}

/**
 * Each harness's spawn tool, called as its model calls it, the mode its turn runs in, its other spawn tools an Apex
 * isn't offered, and its other spawn tools a hook decides each call of (`also`), each run once as an Apex and once as
 * an ordinary Thread too.
 */
const SPAWNS = new Map<string, SpawnCall & { mode?: string; others?: string[]; also?: SpawnCall[] }>([
  ["claude", { tool: "Agent", arguments: { description: "List files", prompt: CHILD_TASK, subagent_type: "general-purpose", run_in_background: false }, mode: "bypassPermissions" }],
  ["codex", { tool: "spawn_agent", arguments: { task_name: "list_files", message: CHILD_TASK } }],
  ["grok", { tool: "spawn_subagent", arguments: { description: "List files", prompt: CHILD_TASK }, mode: "access:full", others: ["workflow"] }],
  ["opencode", { tool: "subagent", arguments: { agent: "general", description: "List files", prompt: CHILD_TASK } }],
  ["devin", { tool: "run_subagent", arguments: { title: "List files", task: CHILD_TASK, profile: "subagent_explore" }, mode: "bypass" }],
  ["antigravity", { tool: "invoke_subagent", arguments: { TypeName: "self", Role: "List files", Prompt: CHILD_TASK }, mode: "access:full", also: [
    // Two workers on the swarm's board, each briefed there.
    { tool: "swarm", arguments: { action: "add", name: "helper", n: 2, brief: CHILD_TASK }, agents: 2 },
    // A script that starts two agents side by side, each of which returns by calling its `finish`.
    { tool: "run_workflow", arguments: { Description: "Two helpers list files", WaitMsBeforeAsync: 10000,
      Script: `r = await parallel(["a", "b"], lambda x: agent(${JSON.stringify(CHILD_TASK)}, schema={"type": "string"}, role=f"Helper {x}"))\nprint(r)\n` }, agents: 2 },
  ] }],
])

/** The harnesses whose requests name their tools; Devin's Windsurf wire doesn't. */
const READABLE = new Set(["claude", "codex", "grok", "opencode", "antigravity"])
/** Harnesses that keep their spawn tool offered and refuse an Apex's call to it by a hook, whose refusal the model reads next. */
const PER_CALL = new Set(["claude", "antigravity"])

const Tool = z.object({ name: z.string().optional(), function: z.object({ name: z.string() }).loose().optional(), tools: z.array(z.unknown()).optional(), functionDeclarations: z.array(z.unknown()).optional() }).loose()
const Body = z.object({ tools: z.array(z.unknown()).optional(), input: z.unknown().optional() }).loose()

/** Each JSON value in `heard`: one body, or the frames Codex's websocket sends one after another. */
function frames(heard: string): unknown[] {
  const values: unknown[] = []
  let rest = heard.trim()
  while (rest) {
    try {
      values.push(JSON.parse(rest))
      break
    } catch (error) {
      const at = Number(/after JSON at position (\d+)/.exec(error instanceof Error ? error.message : "")?.[1])
      if (!at) return values
      values.push(JSON.parse(rest.slice(0, at)))
      rest = rest.slice(at).trim()
    }
  }
  return values
}

/** The tools a request offers, inside namespaces and Codex's `additional_tools` too; undefined for one that names no tools. */
function offered(heard: string): Set<string> | undefined {
  const bodies = frames(heard).flatMap((frame) => {
    const parsed = Body.safeParse(frame)
    return parsed.success ? [parsed.data] : []
  })
  const extra = bodies.flatMap((body) => Array.isArray(body.input) ? body.input : []).flatMap((item) => {
    const listed = z.object({ type: z.literal("additional_tools"), tools: z.array(z.unknown()) }).loose().safeParse(item)
    return listed.success ? listed.data.tools : []
  })
  if (!extra.length && !bodies.some((body) => body.tools)) return undefined
  const names = new Set<string>()
  const walk = (tools: unknown[]) => {
    for (const each of tools) {
      const tool = Tool.safeParse(each).data
      if (!tool) continue
      if (tool.tools) walk(tool.tools)
      // Gemini's wire (agy) groups them under `functionDeclarations`.
      if (tool.functionDeclarations) walk(tool.functionDeclarations)
      const name = tool.function?.name ?? tool.name
      if (name) names.add(name)
    }
  }
  walk([...bodies.flatMap((body) => body.tools ?? []), ...extra])
  return names
}

interface Run {
  /** What the model heard, each conversation request in order. */
  heard: string[]
  /** How many of those requests a child agent made: ones whose first words aren't the parent's prompt. */
  children: number
  events: LiveDriverEvent[]
  nativeId?: string
}

const PROMPT = "Have a subagent list the files in this folder."

/** The tools a Gemini request (agy's) offers, and the calls its conversation made so far. */
const GeminiTurn = z.object({
  contents: z.array(z.object({ parts: z.array(z.object({ text: z.string().optional(), functionCall: z.object({ name: z.string() }).loose().optional() }).loose()).optional() }).loose()).optional(),
}).loose()
function geminiTurn(heard: string): { firstText: string; calls: string[] } | undefined {
  const turn = GeminiTurn.safeParse(frames(heard)[0]).data
  if (!turn?.contents) return undefined
  const parts = turn.contents.flatMap((content) => content.parts ?? [])
  return { firstText: turn.contents[0]?.parts?.map((part) => part.text ?? "").join("") ?? "", calls: parts.flatMap((part) => part.functionCall ? [part.functionCall.name] : []) }
}

const updates = (events: readonly LiveDriverEvent[]) => events.flatMap((event) => event.type === "live-update" ? [event.update] : event.type === "live-updates" ? event.updates : [])

/**
 * agy routes its spawns through Mako's hooks, which post to the conversation server: the host's gate (`core.ts`), here
 * with each conversation's role as the turn names it and the spawn tools its driver declares. Started only when agy is
 * checked.
 */
const roles = new Map<string, RoutedThread["role"]>()
let gate: Awaited<ReturnType<typeof startConversationMcp>> | undefined
async function hookGate(declared: NativeRoutingCapability): Promise<NonNullable<typeof gate>> {
  if (declared.kind !== "per-call") throw new Error("agy's routing is no longer decided per call")
  const spawns = declared.spawns
  gate ??= await startConversationMcp({ authorizeAgent: () => {} }, async () => null, [() => {}], async (conversation, event, body, binding) =>
    event === "hook" ? namedHookAnswer(body, { thread: { recipe: { kind: "none" } }, conversation, binding, notes: new CallNotes(), pending: new PendingNotes(), holds: new WriteHolds(), routing: { thread: () => ({ role: roles.get(conversation) ?? "thread" }), spawns } }) : {})
  return gate
}

/** What a launch takes for its calls to reach Mako's gate, on a harness whose hooks post there. */
function hooked(harness: string, id: string, sandbox: Sandbox, role: RoutedThread["role"]) {
  if (harness !== "antigravity" || !gate) return {}
  roles.set(id, role)
  return { conversationTools: gate.mint(id, id), nativeCalls: () => ({ folder: sandbox.project, recipe: { kind: "none" as const } }) }
}

/**
 * One turn: the model calls the spawn tool once, then answers every request after it with text, but a workflow agent's
 * (agy's), which returns by calling `finish` once.
 */
async function turn(harness: string, sandbox: Sandbox, driver: ProviderLiveDriver, role: RoutedThread["role"], resume?: string, spawn: SpawnCall = SPAWNS.get(harness)!): Promise<Run> {
  const run: Run = { heard: [], children: 0, events: [] }
  const mode = SPAWNS.get(harness)!.mode
  let called = false
  const reply = (heard: string): ScriptedReply => {
    run.heard.push(heard)
    const gemini = harness === "antigravity" ? geminiTurn(heard) : undefined
    if (gemini && !gemini.firstText.includes(PROMPT)) {
      run.children += 1
      if (offered(heard)?.has("finish") && !gemini.calls.includes("finish")) return { call: { id: `finish_${run.children}`, name: "finish", arguments: { result: JSON.stringify("Listed.") } } }
      return { text: "Done." }
    }
    if (called) return { text: "Done." }
    called = true
    return { call: { id: "call_spawn", name: spawn.tool, arguments: spawn.arguments } }
  }
  const model = harness === "devin" ? await scriptedWindsurf({ reply }) : await scriptedModel({ reply, answers: SCRIPTED_GETS })
  const env = { ...sandbox.env }
  await pointAt(harness, sandbox, model.url, env, `native-routing-${role}`)
  // The SDK's build finds its config folder without HOME, and with it the person's login: the folder is named outright.
  if (harness === "claude") Object.assign(env, { CLAUDE_CONFIG_DIR: join(sandbox.home, ".claude"), ANTHROPIC_BASE_URL: model.url, ANTHROPIC_API_KEY: `native-routing-${role}` })
  for (const key of ["HOME", "CLAUDE_CONFIG_DIR", "XDG_CONFIG_HOME", "CODEX_HOME"] as const)
    if (env[key] && !env[key].startsWith(sandbox.home)) throw new Error(`${harness}'s ${key} is outside its sealed home; nothing was started`)
  const id = randomUUID()
  let quiet = Date.now()
  const emit = (event: LiveDriverEvent) => {
    run.events.push(event)
    quiet = Date.now()
    if (event.type === "live-session" && event.session.nativeId) run.nativeId = event.session.nativeId
    if (event.type === "live-permission") {
      const option = event.request.options?.find((candidate) => /allow/i.test(`${candidate.kind} ${candidate.optionId}`)) ?? event.request.options?.[0]
      if (option) void Promise.resolve(driver.permission(id, event.request.id, { kind: "choice", optionId: option.optionId }, { assertCurrent() {}, report() {} })).catch(() => {})
    }
  }
  const status = () => run.events.findLast((event) => event.type === "live-session")?.session.status
  try {
    await driver.start(sandbox.project, admitted(harness, {
      conversationId: id, emit, resume,
      ...mode && { modeId: mode },
      mcpSnapshot: async () => ({ cwd: sandbox.project, generatedAt: Date.now(), servers: [], providers: [] }),
      ...hooked(harness, id, sandbox, role),
      nativeRouting: () => ({ role }),
    }, { env }))
    const signedIn = run.events.some((event) => event.type === "live-session" && event.session.executionContext?.identity.kind === "reported")
    if (signedIn) throw new Error(`${harness} started signed in to an account, not the stand-in; nothing was sent`)
    await driver.prompt(id, PROMPT, [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })
    // The turn, and the one a background child's report starts, have ended once nothing more is heard for a while.
    const deadline = Date.now() + 150_000
    while (Date.now() < deadline && !(status() !== "running" && status() !== "starting" && Date.now() - quiet > 4000)) await delay(250)
    if (Date.now() >= deadline) throw new Error(`${harness} as a ${role}: the turn didn't settle`)
    if (!run.heard.length) throw new Error(`${harness} as a ${role} never asked the stand-in: it reached another model`)
  } finally {
    await Promise.resolve(driver.close(id)).catch(() => {})
    await model.close()
    if (evidence) {
      await mkdir(evidence, { recursive: true })
      await writeFile(join(evidence, `${harness}-${spawn.tool}-${role}${resume ? "-resumed" : ""}.json`), sandbox.scrub(JSON.stringify({ heard: run.heard, events: run.events }, null, 1)).replaceAll(homedir(), "~"))
    }
  }
  return run
}

const observedChildren = (run: Run) => run.events.filter((event) => event.type === "live-agent")

async function check(harness: string, driver: ProviderLiveDriver): Promise<string> {
  const { tool, others = [] } = SPAWNS.get(harness)!
  const lines: string[] = []
  await sandboxed("mako-native-routing", harness, async (sandbox) => {
    const apex = await turn(harness, sandbox, driver, "apex")
    const apexTools = offered(apex.heard[0] ?? "")
    if (!apexTools && READABLE.has(harness)) throw new Error(`${harness}'s first request named no tools this check reads`)
    if (apexTools && !PER_CALL.has(harness)) assert.ok(!apexTools.has(tool), `${harness} as an Apex still offers ${tool}`)
    for (const other of others) assert.ok(!apexTools?.has(other), `${harness} as an Apex still offers ${other}`)
    assert.deepEqual(observedChildren(apex), [], `${harness} as an Apex: no subagent reaches the roster`)
    assert.equal(apex.children, 0, `${harness} as an Apex: no child asked the model`)
    if (harness === "devin") assert.ok(apex.heard.slice(1).some((heard) => heard.includes(`Tool '${tool}' is not available`)), "Devin refuses the call itself: its tool is gone")
    if (PER_CALL.has(harness)) {
      assert.ok(apexTools?.has(tool), `${harness} keeps ${tool} offered and decides each call`)
      assert.ok(apex.heard.slice(1).some((heard) => heard.includes(ROUTED)), `${harness}'s model reads the deny that names agents_start`)
    }
    if (harness === "claude") {
      assert.ok(!apex.heard.some((heard) => heard.includes(NATIVE_CHILD_INSTRUCTIONS)), "no child started, so none heard the child paragraph")
    }
    lines.push(`Apex: ${PER_CALL.has(harness) ? `${tool} offered, its call denied with the agents_start message` : apexTools ? `${[tool, ...others].join(" or ")} not offered` : `the call refused, ${tool} not available`}, ${apex.heard.length} model requests, no subagent observed`)

    if (harness === "codex") {
      assert.ok(apex.nativeId, "Codex named its thread")
      const resumed = await turn(harness, sandbox, driver, "apex", apex.nativeId)
      const tools = offered(resumed.heard[0] ?? "")
      assert.ok(tools && !tools.has(tool), `Codex resumed as an Apex offers ${tool} again`)
      assert.deepEqual(observedChildren(resumed), [], "Codex resumed as an Apex: no subagent observed")
      lines.push(`Apex resumed in a new app-server: ${tool} still not offered`)
    }

    const thread = await turn(harness, sandbox, driver, "thread")
    const threadTools = offered(thread.heard[0] ?? "")
    if (threadTools) for (const kept of [tool, ...others]) assert.ok(threadTools.has(kept), `${harness} as an ordinary Thread lost ${kept}`)
    assert.ok(observedChildren(thread).length > 0, `${harness} as an ordinary Thread: its subagent is observed`)
    assert.ok(updates(thread.events).some((update) => update.kind === "tool" && update.name === tool), `${harness}: the spawn reached the transcript`)
    if (harness === "claude") {
      assert.ok(thread.heard.some((heard) => heard.includes(NATIVE_CHILD_INSTRUCTIONS)), "Claude's child starts with Mako's paragraph for native children")
    }
    assert.ok(!thread.heard.some((heard) => heard.includes(ROUTED)), "an ordinary Thread's spawn isn't denied")
    lines.push(`thread: ${threadTools ? `${tool} offered` : "tools not readable on this wire"}, child ran and was observed (${observedChildren(thread).length} roster events)${harness === "claude" ? ", child heard the native-child paragraph" : ""}`)

    // The harness's other spawn tools its hook decides each call of: refused as an Apex before any agent starts, run
    // as an ordinary Thread with each agent they start asking the model and reaching the roster.
    for (const extra of SPAWNS.get(harness)!.also ?? []) {
      const agents = extra.agents ?? 1
      const refused = await turn(harness, sandbox, driver, "apex", undefined, extra)
      assert.ok(offered(refused.heard[0] ?? "")?.has(extra.tool), `${harness} keeps ${extra.tool} offered and decides each call`)
      assert.ok(refused.heard.slice(1).some((heard) => heard.includes(ROUTED)), `${harness}'s model reads the deny of its ${extra.tool} that names agents_start`)
      assert.equal(refused.children, 0, `${harness} as an Apex: its ${extra.tool} started no agent`)
      assert.deepEqual(observedChildren(refused), [], `${harness} as an Apex: no agent of its ${extra.tool} reaches the roster`)
      const ran = await turn(harness, sandbox, driver, "thread", undefined, extra)
      assert.ok(!ran.heard.some((heard) => heard.includes(ROUTED)), `an ordinary Thread's ${extra.tool} isn't denied`)
      assert.ok(updates(ran.events).some((update) => update.kind === "tool" && update.name === extra.tool), `${harness}: the ${extra.tool} call reached the transcript`)
      const observed = new Set(observedChildren(ran).flatMap((event) => event.type === "live-agent" ? [event.agent.nativeId] : []))
      assert.ok(ran.children >= agents, `${harness} as an ordinary Thread: its ${extra.tool} started ${agents} agents (${ran.children} child requests)`)
      assert.ok(observed.size >= agents, `${harness} as an ordinary Thread: its ${extra.tool}'s ${agents} agents reach the roster (${observed.size} observed)`)
      lines.push(`${extra.tool}: as an Apex refused, the model read the agents_start message, no agent asked the model or was observed; as a thread ${observed.size} agents ran (${ran.children} child requests) and were observed`)
    }
  })
  return lines.join("; ")
}

// agy's driver as the host gives it write holds, which its hooks answer through.
const drivers = new Map([...sealedDrivers([installClaude, installCodex, installOpenCode, installGrok, installDevin]), ...sealedDrivers([installAntigravity], { writeHolds: new WriteHolds() })])
const harnesses = args.length ? args : [...SPAWNS.keys()]
let failed = false
for (const harness of harnesses) {
  const driver = drivers.get(harness)
  if (!driver || !SPAWNS.has(harness)) throw new Error(`${harness} has no native routing check here; checked: ${[...SPAWNS.keys()].join(", ")}`)
  if (!driver.available(process.cwd())) {
    console.log(`${harness}: skipped, not installed`)
    continue
  }
  try {
    if (harness === "antigravity") await hookGate(driver.nativeRouting)
    console.log(`${harness}: ${await check(harness, driver)}`)
  } catch (error) {
    failed = true
    console.log(`${harness}: FAILED ${error instanceof Error ? error.message : String(error)}`)
  }
}
gate?.close()
process.exit(failed ? 1 : 0)
