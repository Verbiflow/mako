import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { VOCABULARIES } from "@mako/sessions/harnesses"
import type { PreToolUseHookInput } from "@anthropic-ai/claude-agent-sdk"
import { z } from "zod"
import type { JsonObject } from "@mako/host/contracts/json"
import { AFTER_START } from "@mako/host/contracts/agent-tools"
import { nativeMessage, nativeSpawn, routedMessage, ROUTED_LEAD, spawnRefusal, WORKFLOW_INSTEAD, type NativeSpawnTools } from "@mako/host/contracts/native-routing"
import { CallBounds } from "@mako/host/harnesses/call-bounds"
import { claudeCallHooks } from "@mako/host/harnesses/claude/call-hooks"
import { CLAUDE_FIN_AGENT, CLAUDE_SPAWNS, CLAUDE_START_TOOL, claudeRoutedCall, claudeSpawn } from "@mako/host/harnesses/claude/routing"
import { AGY_SPAWNS } from "@mako/host/harnesses/antigravity/routing"
import { DEVIN_SPAWNS } from "@mako/host/harnesses/devin/routing"
import { OPENCODE_SPAWNS } from "@mako/host/harnesses/opencode/routing"
import { callGateAnswer, gateDenies, spawnGateRefusal } from "@mako/host/harnesses/call-gate"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { codexRoutingConfig } from "@mako/host/harnesses/codex/routing"
import { nativeRoutingReadings, type NativeRoutingSources } from "@mako/host/harnesses/native-routing"
import { layerOf, spawnsRemoved } from "@mako/host/harnesses/mako-layer"
import type { NativeRoutingCapability } from "@mako/host/contracts/native-routing"
import { DEVIN_ROUTED_MATCHER, DEVIN_WRITE_MATCHER, prepareDevinMcp } from "@mako/host/harnesses/devin/session-mcp"
import { storedDefinitions } from "./native-tools.ts"

const HookDecision = z.object({ hookSpecificOutput: z.object({ permissionDecision: z.string().optional() }).loose().optional() }).loose()

// Every call of Claude's `Agent` (`Task` before 2.1) and `Workflow` is a spawn, whatever it carries, but Mako's own
// `fin`, whose work is starting a Fin: in the turn or the background, Explore or any type, isolated, named.
const CLAUDE_CASES: { name: string; tool: string; input: JsonObject }[] = [
  { name: "a background agent, Claude's default", tool: "Agent", input: { subagent_type: "general-purpose", prompt: "p", description: "d" } },
  { name: "a background agent, said outright", tool: "Agent", input: { subagent_type: "general-purpose", prompt: "p", description: "d", run_in_background: true } },
  { name: "a foreground agent", tool: "Agent", input: { subagent_type: "general-purpose", prompt: "p", description: "d", run_in_background: false } },
  { name: "Explore in the turn", tool: "Agent", input: { subagent_type: "Explore", prompt: "p", description: "d", run_in_background: false } },
  { name: "Plan in the turn", tool: "Agent", input: { subagent_type: "Plan", prompt: "p", description: "d", run_in_background: false } },
  { name: "Explore in the background by default", tool: "Agent", input: { subagent_type: "Explore", prompt: "p", description: "d" } },
  { name: "an agent with no type", tool: "Agent", input: { prompt: "p", description: "d" } },
  { name: "a fork of the parent", tool: "Agent", input: { subagent_type: "fork", prompt: "p", description: "d" } },
  { name: "an agent in a worktree", tool: "Agent", input: { subagent_type: "general-purpose", prompt: "p", description: "d", isolation: "worktree" } },
  { name: "a remote agent", tool: "Agent", input: { subagent_type: "general-purpose", prompt: "p", description: "d", isolation: "remote" } },
  { name: "a named agent, a teammate", tool: "Agent", input: { subagent_type: "general-purpose", prompt: "p", description: "d", name: "reviewer" } },
  { name: "Task, the tool's name before Claude Code 2.1", tool: "Task", input: { subagent_type: "general-purpose", prompt: "p", description: "d" } },
  { name: "Task in the turn", tool: "Task", input: { subagent_type: "general-purpose", prompt: "p", description: "d", run_in_background: false } },
  { name: "a workflow, a script of agents", tool: "Workflow", input: { script: "x" } },
  { name: "a saved workflow", tool: "Workflow", input: { name: "review" } },
  { name: "arguments that don't parse", tool: "Agent", input: { subagent_type: 3 } },
]
for (const entry of CLAUDE_CASES) {
  const spawn = claudeSpawn(entry.tool, entry.input)
  assert.ok(spawn, `${entry.name}: a spawn`)
  assert.equal(spawnRefusal(spawn), routedMessage(CLAUDE_START_TOOL, entry.tool === "Workflow" ? WORKFLOW_INSTEAD : undefined), `${entry.name}: refused with the one message`)
}
assert.equal(claudeSpawn("Agent", { subagent_type: CLAUDE_FIN_AGENT, prompt: "p", description: "d" }), undefined, "Mako's own fin starts a Fin, so it goes")
for (const tool of ["Bash", "Read", "SendMessage", "TaskStop", "ListAgents", "Skill", "CronCreate", "ScheduleWakeup", "mcp__mako__agents_start"])
  assert.equal(claudeSpawn(tool, {}), undefined, `${tool} starts no native subagent`)

// agy's tools that start agents (`AGY_SPAWNS`), each call as its hook sends the arguments: every spawn is refused, with
// the same work as Mako's calls where its shape says more; a swarm action that starts no agent is no spawn.
const AGY_CASES: { name: string; tool: string; input: JsonObject; spawn: boolean; instead?: RegExp }[] = [
  { name: "a subagent", tool: "invoke_subagent", input: { TypeName: "self", Role: "Reviewer", Prompt: "p" }, spawn: true },
  { name: "a subagent in a branch", tool: "invoke_subagent", input: { TypeName: "self", Role: "Reviewer", Prompt: "p", Workspace: "branch" }, spawn: true },
  { name: "a swarm worker", tool: "swarm", input: { action: "add", name: "helper", brief: "b" }, spawn: true, instead: /^A swarm of 1 is one agents_start call, each worker's brief and task its brief\.objective/ },
  { name: "a swarm of two", tool: "swarm", input: { action: "add", name: "helper", n: 2, brief: "b" }, spawn: true, instead: /^A swarm of 2 is 2 agents_start calls, / },
  { name: "a swarm of three, its count as words", tool: "swarm", input: { action: "add", name: "helper", n: "3", brief: "b" }, spawn: true, instead: /^A swarm of 3 is 3 agents_start calls/ },
  { name: "a sharded swarm", tool: "swarm", input: { action: "add", name: "shard", tasks: ["a", "b", "c", "d"], brief: "b", workspace: "share" }, spawn: true, instead: /^A swarm of 4 is 4 agents_start calls/ },
  { name: "a swarm worker forked from the coordinator", tool: "swarm", input: { action: "add", name: "fork", fork: "coordinator", brief: "b" }, spawn: true },
  { name: "a swarm action a later build adds", tool: "swarm", input: { action: "spawn", name: "x" }, spawn: true },
  { name: "a swarm call with no action", tool: "swarm", input: {}, spawn: true },
  ...["status", "models", "model", "kill", "title"].map((action) => ({ name: `the swarm's ${action}`, tool: "swarm", input: { action, name: "helper" }, spawn: false })),
  { name: "a workflow", tool: "run_workflow", input: { Description: "d", Script: "await parallel(xs, lambda x: agent(x, schema={'type': 'string'}))" }, spawn: true, instead: /^A workflow's agents are agents_start calls: .* after, .*run_command \(python3\)\.$/ },
  { name: "a saved workflow", tool: "run_workflow", input: { ScriptPath: "/w/flow.py", Args: { n: 2 } }, spawn: true },
  { name: "a workflow that starts no agent", tool: "run_workflow", input: { Script: "print(1)" }, spawn: true },
]
for (const entry of AGY_CASES) {
  const spawn = nativeSpawn(AGY_SPAWNS, entry.tool, entry.input)
  if (!entry.spawn) {
    assert.equal(spawn, undefined, `${entry.name} starts no agent`)
    continue
  }
  assert.ok(spawn, `${entry.name}: a spawn`)
  const message = spawnRefusal(spawn)
  assert.ok(message.startsWith(ROUTED_LEAD) && message.includes("`agents_start` (mcp_mako_agents_start)"), `${entry.name}: the refusal names agents_start as agy does`)
  assert.doesNotMatch(message, /\n/, `${entry.name}: one line`)
  if (entry.instead) {
    assert.equal(message, routedMessage("mcp_mako_agents_start", spawn.instead))
    assert.match(spawn.instead ?? "", entry.instead, `${entry.name}: the same work as Mako's calls`)
  }
}
for (const tool of ["run_command", "send_message", "define_subagent", "manage_subagents", "manage_task", "mcp_mako_agents_start", "post_message"])
  assert.equal(nativeSpawn(AGY_SPAWNS, tool, {}), undefined, `${tool} starts no agent`)
assert.equal(nativeSpawn(AGY_SPAWNS, "toString", {}), undefined, "only the table's own names")
// Its send_message only reaches agents of its own, which never start here: refused naming agents_send as agy names it.
assert.ok(nativeMessage(AGY_SPAWNS, "send_message"))
for (const tool of ["run_command", "invoke_subagent", "mcp_mako_agents_send", "toString"]) assert.equal(nativeMessage(AGY_SPAWNS, tool), false, `${tool} isn't agy's message to its own agents`)
for (const [harness, spawns] of [["claude", CLAUDE_SPAWNS], ["devin", DEVIN_SPAWNS], ["opencode", OPENCODE_SPAWNS]] as const) assert.equal(spawns.messages, undefined, `${harness} refuses no message tool`)
{
  const refused = spawnGateRefusal(AGY_SPAWNS, "send_message", { Recipient: "fin:payments", Message: "m" }, "c") ?? ""
  assert.ok(refused.includes("`agents_send` (mcp_mako_agents_send)") && /forward: true/.test(refused) && /steer/.test(refused) && /interrupt/.test(refused), "the refusal says how to tell a Fin instead")
  assert.ok(!refused.startsWith(ROUTED_LEAD), "not drawn as an agent that didn't start")
  assert.doesNotMatch(refused, /\n/, "one line")
  assert.equal(spawnGateRefusal(CLAUDE_SPAWNS, "send_message", {}, "c"), undefined)
}

// Devin's and OpenCode's: their one spawn tool, by each name its hook sends.
for (const [harness, spawns, tools] of [["devin", DEVIN_SPAWNS, ["run_subagent"]], ["opencode", OPENCODE_SPAWNS, ["subagent", "task"]]] as const) {
  for (const tool of tools) assert.ok(nativeSpawn(spawns, tool, {}), `${harness}'s ${tool} is a spawn`)
  for (const tool of ["read_subagent", "exec", "shell", "read", "mcp_call_tool", "execute"]) assert.equal(nativeSpawn(spawns, tool, {}), undefined, `${harness}'s ${tool} starts no agent`)
}
assert.match(spawnRefusal(nativeSpawn(DEVIN_SPAWNS, "run_subagent", {})!), /`agents_start` \(mcp_call_tool with server_name "mako" and tool_name "agents_start"\)/)
assert.match(spawnRefusal(nativeSpawn(OPENCODE_SPAWNS, "subagent", {})!), /`agents_start` \(tools\.mako\.agents_start from execute, or mako_agents_start\)/)

// Each harness that decides each call declares its spawn tools once, in its `nativeRouting`: every tool its vocabulary
// draws as starting an agent is among them, and each of agy's is offered by its newest recorded build.
const drivers = createHarnessHost(detachedHarnessContext(new NativeStores(false))).liveDrivers.list()
{
  const declared = drivers.flatMap(({ provider, nativeRouting }) => nativeRouting.kind === "per-call" ? [[provider, nativeRouting.spawns] as const] : [])
  assert.deepEqual(declared.map(([provider]) => provider).sort(), ["antigravity", "claude", "devin", "opencode"])
  const tables = new Map<string, NativeSpawnTools>([["claude", CLAUDE_SPAWNS], ["antigravity", AGY_SPAWNS], ["devin", DEVIN_SPAWNS], ["opencode", OPENCODE_SPAWNS]])
  for (const [provider, spawns] of declared) assert.equal(spawns, tables.get(provider), `${provider} declares its own table`)
  for (const [harness, spawns] of declared) {
    const vocabulary = VOCABULARIES.find((each) => each.harness === harness)!
    const agents = Object.entries(vocabulary.tools).filter(([, tool]) => tool.kind === "agent").flatMap(([name, tool]) => [name, ...tool.aliases ?? []])
    assert.deepEqual(agents.filter((name) => !Object.hasOwn(spawns.tools, name)), [], `${harness}: a tool that starts an agent isn't in its nativeRouting.spawns`)
  }
  const agy = storedDefinitions("antigravity").at(-1)!
  for (const tool of Object.keys(AGY_SPAWNS.tools))
    assert.ok(agy.configurations.every((configuration) => tool in configuration.tools), `agy ${agy.version} offers ${tool}`)
}

// The refusal is one string for every harness: what the model reads first, Mako's tool as the harness names it, the
// shape of the same work as Mako's calls, and agents_start's own after-start words.
const message = routedMessage(CLAUDE_START_TOOL)
assert.equal(CLAUDE_START_TOOL, "mcp__mako__agents_start")
assert.ok(message.startsWith(ROUTED_LEAD))
assert.match(message, /Call `agents_start` \(mcp__mako__agents_start\) instead, once per worker, all in this one turn: brief\.objective .*, brief\.doneWhen .*, touches .* and workspace /)
assert.ok(message.endsWith(AFTER_START), "the message ends as agents_start's result does")
assert.doesNotMatch(message, /\n/, "one line")
assert.equal(spawnRefusal(claudeSpawn("Agent", { subagent_type: "general-purpose" })!), message)
assert.equal(routedMessage("x", "A swarm of 2 is 2 agents_start calls."), routedMessage("x").replace(" A quick look", " A swarm of 2 is 2 agents_start calls. A quick look"), "a tool's own words go after the shape")

// Claude's PreToolUse: the deny carries the message, and a denied call never reaches the call bounds, so it leaves nothing behind.
{
  const call = (tool: string, input: JsonObject, id: string): PreToolUseHookInput => ({
    hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, tool_use_id: id,
    session_id: "s", transcript_path: "/t", cwd: "/w",
  })
  const routing = { spawns: true, conversation: "c" }
  const inputs: JsonObject[] = [{ subagent_type: "general-purpose", run_in_background: false }, { subagent_type: "general-purpose" }, { subagent_type: "Explore", run_in_background: false }]
  for (const input of inputs)
    assert.deepEqual(claudeRoutedCall(routing, call("Agent", input, "a")), {
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: message },
    }, `${JSON.stringify(input)} is refused`)
  assert.equal(claudeRoutedCall(routing, call("Agent", { subagent_type: CLAUDE_FIN_AGENT }, "f")), undefined, "Mako's fin goes")
  assert.equal(claudeRoutedCall({ spawns: false, conversation: "c" }, call("Agent", { subagent_type: "general-purpose" }, "n")), undefined, "a launch without agents_start leaves spawns to Claude")

  const started: string[] = []
  const bounds = new CallBounds("c")
  const before = bounds.before.bind(bounds)
  bounds.before = (id, paths) => { started.push(id); before(id, paths) }
  const hooks = claudeCallHooks(bounds, { ...routing, calls: () => ({ folder: "/w" }) })
  const signal = new AbortController().signal
  const routed = await hooks.pre(call("Agent", { subagent_type: "general-purpose" }, "denied"), "denied", { signal })
  assert.equal(HookDecision.parse(routed).hookSpecificOutput?.permissionDecision, "deny")
  const polling = "until test -f ready; do read -t 5 < <(tail -f /dev/null 2>/dev/null) || true; done"
  const blocked = await hooks.pre(call("Bash", { command: polling, run_in_background: true }, "poll"), "poll", { signal })
  assert.equal(HookDecision.parse(blocked).hookSpecificOutput?.permissionDecision, "deny")
  assert.match(JSON.stringify(blocked), /mcp__mako__wait/)
  assert.deepEqual(await hooks.pre(call("Bash", { command: "ls" }, "kept"), "kept", { signal }), {})
  assert.deepEqual(started, ["kept"], "only the call that runs is bounded")
  assert.deepEqual(await claudeCallHooks(new CallBounds("c")).pre(call("Agent", {}, "x"), "x", { signal }), {}, "without routing nothing is denied")
}

// The gate the command hooks post to (Devin's, OpenCode's, and agy's through its named hooks) refuses a declared spawn
// before it runs, with the one message, in both spellings a hook reads; after the call, or with no table, it says nothing.
{
  const thread = { folder: "/w" }
  const devin = callGateAnswer("pre", { tool_name: "run_subagent", tool_input: { title: "t", task: "x" } }, thread, "c", undefined, DEVIN_SPAWNS)
  assert.ok(gateDenies(devin))
  assert.equal(devin.reason, spawnRefusal(nativeSpawn(DEVIN_SPAWNS, "run_subagent", {})!))
  assert.deepEqual(devin.hookSpecificOutput, { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: devin.reason })
  assert.ok(gateDenies(callGateAnswer("pre", { tool_name: "subagent", tool_input: { agent: "general", prompt: "p" } }, thread, "c", undefined, OPENCODE_SPAWNS)), "OpenCode's plugin reads the same deny")
  assert.deepEqual(callGateAnswer("post", { tool_name: "run_subagent", tool_input: {} }, thread, "c", undefined, DEVIN_SPAWNS), {}, "after the call there's nothing to refuse")
  assert.deepEqual(callGateAnswer("pre", { tool_name: "run_subagent", tool_input: {} }, thread, "c"), {}, "a harness that declares no table keeps its spawns")
  assert.deepEqual(callGateAnswer("pre", { tool_name: "read_subagent", tool_input: {} }, thread, "c", undefined, DEVIN_SPAWNS), {})
}

// The switches the at-launch harnesses take: on every Thread with agents_start, an Apex's or not.
assert.deepEqual(codexRoutingConfig("c", () => ({ role: "lead" })), { "agents.enabled": false, "features.multi_agent_v2": false })
assert.deepEqual(codexRoutingConfig("c", () => ({ role: "thread" })), { "agents.enabled": false, "features.multi_agent_v2": false })
assert.deepEqual(codexRoutingConfig("c", undefined), {})

// Devin's hook before a tool covers its spawn tool on every launch that routes calls, holding writes or not; the
// person's own config is copied, never changed, and has no switch of Mako's.
assert.match("run_subagent", new RegExp(DEVIN_ROUTED_MATCHER))
assert.match("exec", new RegExp(DEVIN_ROUTED_MATCHER))
assert.doesNotMatch("read", new RegExp(DEVIN_ROUTED_MATCHER))
assert.match("run_subagent", new RegExp(DEVIN_WRITE_MATCHER))
{
  const root = await mkdtemp(join(tmpdir(), "mako-native-routing-"))
  try {
    await mkdir(join(root, "devin"))
    await writeFile(join(root, "devin", "config.json"), JSON.stringify({ disabled_tools: ["webfetch"], permissions: { allow: ["Read(**)"] } }))
    const mako = { name: "mako", type: "http" as const, url: "http://127.0.0.1:4100/mako", headers: [{ name: "Authorization", value: "Bearer t" }] }
    const env: NodeJS.ProcessEnv = { XDG_CONFIG_HOME: root }
    const dispose = await prepareDevinMcp([mako], env, true)
    const written = JSON.parse(await readFile(join(env.XDG_CONFIG_HOME!, "devin", "config.json"), "utf8"))
    assert.equal(written.subagents_enabled, undefined, "Devin keeps its subagent tool, refused per call")
    assert.deepEqual(written.disabled_tools, ["webfetch"], "the person's settings stay")
    assert.equal(written.hooks.PreToolUse.at(-1).matcher, DEVIN_ROUTED_MATCHER)
    assert.equal(JSON.parse(await readFile(join(root, "devin", "config.json"), "utf8")).hooks, undefined, "the person's own file is unchanged")
    await dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

/**
 * Each at-launch control as recorded (`harness:native-tools`): the newest
 * definitions of each harness hold a routed configuration (`, lead`) beside
 * each of its own, which offers none of the harness's spawn tools that the
 * ordinary one offers. The per-call harnesses keep theirs offered, and
 * Cursor's definitions come from its SDK's schema, not a launch.
 */
const atLaunch = drivers.flatMap(({ provider, nativeRouting }) => nativeRouting.kind === "at-launch" ? [provider] : [])
assert.deepEqual(atLaunch.sort(), ["codex", "cursor", "grok"])
for (const harness of atLaunch.filter((each) => each !== "cursor")) {
  const newest = storedDefinitions(harness).at(-1)!
  const vocabulary = VOCABULARIES.find((each) => each.harness === harness)!
  const spawns = Object.entries(vocabulary.tools).filter(([, tool]) => tool.kind === "agent").flatMap(([name, tool]) => [name, ...tool.aliases ?? []])
  const apexes = newest.configurations.filter((configuration) => configuration.name.endsWith(", lead"))
  assert.ok(apexes.length, `${harness} ${newest.version} has no Apex configuration; record one with npm run harness:native-tools -- ${harness}`)
  for (const apex of apexes) {
    const ordinary = newest.configurations.find((configuration) => configuration.name === apex.name.slice(0, -", lead".length))
    assert.ok(ordinary, `${harness} ${apex.name} has no ordinary configuration beside it`)
    const offered = spawns.filter((name) => name in ordinary.tools)
    assert.deepEqual(spawns.filter((name) => name in apex.tools), [], `${harness} ${newest.version} offers ${offered.join(", ")} in ${apex.name}`)
  }
  assert.ok(newest.configurations.some((configuration) => spawns.some((name) => name in configuration.tools)), `${harness} ${newest.version}: an ordinary Thread keeps its spawn tool somewhere`)
}

// Diagnostics: a control holds on the version it was seen on, a shipped build reads as the one Mako ships.
{
  const checked = (version: string): NativeRoutingCapability => ({ kind: "at-launch", via: "a switch", verified: { version, how: "a check" } })
  const readers = [
    { provider: "same", nativeRouting: checked("1.0.0") },
    { provider: "moved", nativeRouting: checked("1.0.0") },
    { provider: "unread", nativeRouting: checked("1.0.0") },
    { provider: "shipped", nativeRouting: checked("2.0.0") },
    { provider: "spoken", nativeRouting: { kind: "instructions", reason: "no switch held" } satisfies NativeRoutingCapability },
  ]
  const installed = new Map([["same", "1.0.0"], ["moved", "1.1.0"]])
  const host: NativeRoutingSources = {
    liveDrivers: { list: () => readers },
    updateSources: { get: (harness) => harness === "shipped" ? { versions: { tested: "2.0.0", bundled: { package: "a-sdk", version: "0.2.0" } } } : undefined },
    launchReadings: { read: async (harness) => installed.get(harness) },
  }
  assert.equal(spawnsRemoved(layerOf({ nativeRouting: () => ({ role: "lead" }) }), "same", "a switch", "conversation"), true)
  assert.equal(spawnsRemoved(layerOf({ nativeRouting: () => ({ role: "thread" }) }), "same", "a switch", "conversation"), true, "an ordinary Thread's harness launches with its spawning off too")
  assert.equal(spawnsRemoved(layerOf({}), "same", "a switch", "conversation"), false)
  const readings = new Map((await nativeRoutingReadings(host)).map((reading) => [reading.harness, reading]))
  assert.deepEqual(Object.fromEntries([...readings].map(([harness, reading]) => [harness, reading.state])), { same: "control", moved: "unverified", unread: "unverified", shipped: "control", spoken: "instructions" })
  assert.equal(readings.get("moved")?.installed, "1.1.0")
  assert.equal(readings.get("unread")?.installed, undefined)
}

console.log("native routing: ok")
