import "./lib/scratch-git.mjs"
// Native routing as each real harness runs it: the CLI Mako launches, through
// Mako's own live driver, in a sealed home, against the scripted model (no
// account; nothing leaves this machine). Each harness runs one turn as an
// ordinary Thread and one as an Apex, each with Mako's tools and its hooks
// posting to a stand-in of the host's gate (`conversationGateAnswer`), and in
// each the model calls the harness's own spawn tool. On both the spawn never
// starts a child: a harness that decides each call (`per-call`) kept the tool
// offered and refused the call with the words naming `agents_start`
// (`ROUTED_LEAD`), which the model reads next; one switched at launch
// offered no such tool. No subagent asks the model or reaches the roster.
//
// A third turn launches with no Mako tools, so nothing routes: the child runs
// and is observed (`live-agent`), which shows the roster still sees a native
// agent that runs anyway.
//
// agy's other spawn tools, a `swarm` `add` of two workers and a `run_workflow`
// whose script starts two agents, each run the same three ways.
//
// Codex also resumes the routed thread in a new app-server, which must keep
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
import { ROUTED_LEAD, type RoutedThread } from "@mako/host/contracts/native-routing"
import { installClaude } from "@mako/host/harnesses/claude/index"
import { installCodex } from "@mako/host/harnesses/codex/index"
import { installDevin } from "@mako/host/harnesses/devin/index"
import { installGrok } from "@mako/host/harnesses/grok/index"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { installOpenCode } from "@mako/host/harnesses/opencode/index"
import { installAntigravity } from "@mako/host/harnesses/antigravity/index"
import { conversationGateAnswer, PendingNotes } from "@mako/host/harnesses/call-gate"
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
/** The refusal's own first words, as the model reads them in the spawn's result. */
const ROUTED = ROUTED_LEAD

/** One spawn call, as the model makes it, and how many agents it starts. */
interface SpawnCall {
  tool: string
  arguments: JsonObject
  agents?: number
}

/**
 * Each harness's spawn tool, called as its model calls it, the mode its turn runs in, its other spawn tools a routed
 * launch isn't offered, and its other spawn tools a hook decides each call of (`also`), each run the same three ways.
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
 * The host's gate for hooks that post to the conversation server (agy's, Codex's, Devin's, OpenCode's), answering as
 * `core.ts` does with the spawn tools the harness's driver declares. Started once, for every harness checked.
 */
const gate = await startConversationMcp({ authorizeAgent: () => {} }, async () => null, [() => {}], async (conversation, event, body, binding) => {
  const harness = harnessOf.get(conversation)
  const declared = harness === undefined ? undefined : drivers.get(harness)?.nativeRouting
  return conversationGateAnswer(event, body, { thread: { folder: folders.get(conversation) ?? "", recipe: { kind: "none" } }, conversation, binding, notes: new CallNotes(), pending: new PendingNotes(), holds: new WriteHolds(), ...declared?.kind === "per-call" && { spawns: declared.spawns } })
})
const harnessOf = new Map<string, string>()
const folders = new Map<string, string>()

/** How a turn launches: as a Thread with Mako's tools in either role, or with none, where nothing routes. */
type Launch = RoutedThread["role"] | "unrouted"

/** What a launch takes for Mako's tools and its calls to reach the gate, as the host gives a Thread with Mako's tools. */
function routed(harness: string, id: string, sandbox: Sandbox, launch: Launch) {
  if (launch === "unrouted") return {}
  harnessOf.set(id, harness)
  folders.set(id, sandbox.project)
  return {
    nativeRouting: () => ({ role: launch }),
    // Claude's routing is its own process's; the rest post their hooks to the gate.
    ...harness !== "claude" && { conversationTools: gate.mint(id, id), nativeCalls: () => ({ folder: sandbox.project, recipe: { kind: "none" as const } }) },
  }
}

/**
 * One turn: the model calls the spawn tool once, then answers every request after it with text, but a workflow agent's
 * (agy's), which returns by calling `finish` once.
 */
async function turn(harness: string, sandbox: Sandbox, driver: ProviderLiveDriver, launch: Launch, resume?: string, spawn: SpawnCall = SPAWNS.get(harness)!): Promise<Run> {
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
  await pointAt(harness, sandbox, model.url, env, `native-routing-${launch}`)
  // The SDK's build finds its config folder without HOME, and with it the person's login: the folder is named outright.
  if (harness === "claude") Object.assign(env, { CLAUDE_CONFIG_DIR: join(sandbox.home, ".claude"), ANTHROPIC_BASE_URL: model.url, ANTHROPIC_API_KEY: `native-routing-${launch}` })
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
      ...routed(harness, id, sandbox, launch),
    }, { env }))
    const signedIn = run.events.some((event) => event.type === "live-session" && event.session.executionContext?.identity.kind === "reported")
    if (signedIn) throw new Error(`${harness} started signed in to an account, not the stand-in; nothing was sent`)
    await driver.prompt(id, PROMPT, [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })
    // The turn, and the one a background child's report starts, have ended once nothing more is heard for a while.
    const deadline = Date.now() + 150_000
    while (Date.now() < deadline && !(status() !== "running" && status() !== "starting" && Date.now() - quiet > 4000)) await delay(250)
    if (Date.now() >= deadline) throw new Error(`${harness} as ${launch}: the turn didn't settle`)
    if (!run.heard.length) throw new Error(`${harness} as ${launch} never asked the stand-in: it reached another model`)
  } finally {
    await Promise.resolve(driver.close(id)).catch(() => {})
    await model.close()
    if (evidence) {
      await mkdir(evidence, { recursive: true })
      await writeFile(join(evidence, `${harness}-${spawn.tool}-${launch}${resume ? "-resumed" : ""}.json`), sandbox.scrub(JSON.stringify({ heard: run.heard, events: run.events }, null, 1)).replaceAll(homedir(), "~"))
    }
  }
  return run
}

const observedChildren = (run: Run) => run.events.filter((event) => event.type === "live-agent")

/** A routed turn's spawn: refused by the harness's hook, or never offered, and no child asked the model or was observed. */
function assertRefused(harness: string, driver: ProviderLiveDriver, run: Run, launch: Launch, tool: string, others: readonly string[]): string {
  const perCall = driver.nativeRouting.kind === "per-call"
  const tools = offered(run.heard[0] ?? "")
  if (!tools && READABLE.has(harness)) throw new Error(`${harness}'s first request named no tools this check reads`)
  if (perCall) {
    if (tools) assert.ok(tools.has(tool), `${harness} keeps ${tool} offered and decides each call`)
    assert.ok(run.heard.slice(1).some((heard) => heard.includes(ROUTED)), `${harness} as ${launch}: the model reads the refusal of its ${tool} that names agents_start`)
  } else {
    if (tools) for (const name of [tool, ...others]) assert.ok(!tools.has(name), `${harness} as ${launch} still offers ${name}`)
    if (harness === "devin") assert.ok(run.heard.slice(1).some((heard) => heard.includes(`Tool '${tool}' is not available`)), "Devin refuses the call itself: its tool is gone")
  }
  assert.equal(run.children, 0, `${harness} as ${launch}: its ${tool} started no agent that asked the model`)
  assert.deepEqual(observedChildren(run), [], `${harness} as ${launch}: no agent of its ${tool} reaches the roster`)
  return `${launch}: ${perCall ? `${tool}${tools ? " offered," : ""} its call refused with the agents_start message` : tools ? `${[tool, ...others].join(" or ")} not offered` : `${tool} refused as not available`}, ${run.heard.length} model requests, no subagent`
}

async function check(harness: string, driver: ProviderLiveDriver): Promise<string> {
  const { tool, others = [] } = SPAWNS.get(harness)!
  const lines: string[] = []
  await sandboxed("mako-native-routing", harness, async (sandbox) => {
    for (const launch of ["thread", "lead"] as const) {
      const run = await turn(harness, sandbox, driver, launch)
      lines.push(assertRefused(harness, driver, run, launch, tool, others))
      if (harness === "codex" && launch === "thread") {
        assert.ok(run.nativeId, "Codex named its thread")
        const resumed = await turn(harness, sandbox, driver, launch, run.nativeId)
        lines.push(`resumed in a new app-server: ${assertRefused(harness, driver, resumed, launch, tool, others)}`)
      }
    }

    // With no Mako tools nothing routes: the child runs, and the roster sees it.
    const free = await turn(harness, sandbox, driver, "unrouted")
    const freeTools = offered(free.heard[0] ?? "")
    if (freeTools) for (const kept of [tool, ...others]) assert.ok(freeTools.has(kept), `${harness} with no Mako tools lost ${kept}`)
    assert.ok(observedChildren(free).length > 0, `${harness} with no Mako tools: its subagent is observed`)
    assert.ok(updates(free.events).some((update) => update.kind === "tool" && update.name === tool), `${harness}: the spawn reached the transcript`)
    assert.ok(!free.heard.some((heard) => heard.includes(ROUTED)), "a launch with no Mako tools isn't refused")
    lines.push(`unrouted: child ran and was observed (${observedChildren(free).length} roster events)`)

    // The harness's other spawn tools its hook decides each call of: refused on both roles before any agent starts,
    // run with no Mako tools with each agent they start asking the model and reaching the roster.
    for (const extra of SPAWNS.get(harness)!.also ?? []) {
      const agents = extra.agents ?? 1
      for (const launch of ["thread", "lead"] as const) {
        const refused = await turn(harness, sandbox, driver, launch, undefined, extra)
        assertRefused(harness, driver, refused, launch, extra.tool, [])
      }
      const ran = await turn(harness, sandbox, driver, "unrouted", undefined, extra)
      assert.ok(!ran.heard.some((heard) => heard.includes(ROUTED)), `an unrouted ${extra.tool} isn't refused`)
      assert.ok(updates(ran.events).some((update) => update.kind === "tool" && update.name === extra.tool), `${harness}: the ${extra.tool} call reached the transcript`)
      const observed = new Set(observedChildren(ran).flatMap((event) => event.type === "live-agent" ? [event.agent.nativeId] : []))
      assert.ok(ran.children >= agents, `${harness} unrouted: its ${extra.tool} started ${agents} agents (${ran.children} child requests)`)
      assert.ok(observed.size >= agents, `${harness} unrouted: its ${extra.tool}'s ${agents} agents reach the roster (${observed.size} observed)`)
      lines.push(`${extra.tool}: refused on a Thread and an Apex, no agent asked the model or was observed; unrouted ${observed.size} agents ran (${ran.children} child requests) and were observed`)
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
    console.log(`${harness}: ${await check(harness, driver)}`)
  } catch (error) {
    failed = true
    console.log(`${harness}: FAILED ${error instanceof Error ? error.message : String(error)}`)
  }
}
gate.close()
process.exit(failed ? 1 : 0)
