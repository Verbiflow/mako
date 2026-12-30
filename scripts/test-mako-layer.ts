import assert from "node:assert/strict"
import { HARNESS_BUILDS } from "@mako/host/harnesses/harness-builds"
import { storedDefinitions } from "./native-tools.ts"
import { NATIVE_CAPABILITIES, TOOL_FAMILIES, type LayerAdapter, type LayerCapabilities, type Replacement } from "@mako/host/contracts/mako-layer"
import type { RoutedThread } from "@mako/host/contracts/native-routing"
import { MAKO_COMPUTER_SERVER, MAKO_THREAD_SERVER, withoutInstructions } from "@mako/host/contracts/mcp-reach"
import { carriedBlocks, MAKO_SERVER_INSTRUCTIONS } from "@mako/host/contracts/primer"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { conversationServers, launchBlocks, launchInstructions, type ConversationTools } from "@mako/host/harnesses/live-driver"
import { layerOf } from "@mako/host/harnesses/mako-layer"
import { claudeLayer, type ClaudeLayerFragment } from "@mako/host/harnesses/claude/layer"
import { codexLayer } from "@mako/host/harnesses/codex/layer"
import { primerEntries } from "@mako/host/harnesses/codex/primer-cadence"
import { cursorLayer, type CursorLayerFragment } from "@mako/host/harnesses/cursor/layer"
import { opencodeLayer } from "@mako/host/harnesses/opencode/layer"
import { acpLayer } from "@mako/host/harnesses/acp-layer"
import { sessionMeta } from "@mako/host/harnesses/acp"
import { GROK_LAYER } from "@mako/host/harnesses/grok/layer"
import { DEVIN_LAYER } from "@mako/host/harnesses/devin/layer"
import { antigravityAcp } from "@mako/host/harnesses/antigravity/acp"
import { MAKO_TOOL_TIMEOUT_MS } from "@mako/host/tools/index"

/**
 * Servers and switches are what each driver built before the layer.
 * Instructions are the primer blocks (`launchInstructions`), which an
 * Apex's role changes. Compared as JSON so key order counts too.
 */
const same = <Value>(actual: Value, expected: Value, what: string) => assert.equal(JSON.stringify(actual), JSON.stringify(expected), what)

const grants: Array<ConversationTools | undefined> = [
  undefined,
  { token: "grant-a", computerUrl: "http://127.0.0.1:1/computer" },
  { token: "grant-b", computerUrl: "http://127.0.0.1:1/computer", makoUrl: "http://127.0.0.1:1/mako" },
]
const routings: Array<(() => RoutedThread) | undefined> = [undefined, () => ({ role: "thread" }), () => ({ role: "lead" })]
const acpRoutings = [
  { kind: "at-launch", via: "a switch", verified: { version: "1", how: "fixture" } },
  { kind: "per-call", via: "a hook", verified: { version: "1", how: "fixture" }, spawns: { start: "agents_start", tools: {} } },
  { kind: "instructions", reason: "fixture" },
] as const

let cases = 0
for (const tools of grants) for (const routing of routings) {
  const options = { conversationTools: tools, nativeRouting: routing }
  const servers = tools ? conversationServers(tools) : []
  // A Thread with `agents_start` takes the harness's own spawning and agent teams out, an Apex's or not.
  const off = routing !== undefined
  assert.deepEqual(layerOf(options).replaces.map(rule => rule.native), off ? ["spawn-subagent", "agent-team", "schedule-work", "worktree"] : [])
  const bearer = tools ? `Bearer ${tools.token}` : ""

  const claude = claudeLayer.apply(layerOf(options), "c")
  const claudeServers: ClaudeLayerFragment["servers"] = {}
  for (const { name, url } of servers) claudeServers[name] = { type: "http", url, headers: { Authorization: bearer }, timeout: MAKO_TOOL_TIMEOUT_MS }
  same(claude.servers, claudeServers, "claude servers")
  same(claude.append, launchInstructions(options), "claude append")
  for (const requested of [undefined, true, false])
    same(claude.agentTeams(requested), !off && requested === undefined ? undefined : requested && !off ? "1" : "0", "claude agent teams")

  const codex = codexLayer.apply(layerOf(options), "c")
  // With the primer on, Codex is served mako without its instructions and hears them once in its developer context.
  const carried = launchBlocks(options).some((block) => block.id === "routes") && servers.some((server) => server.name === MAKO_THREAD_SERVER)
  same(codex.servers, carried ? servers.map((server) => server.name === MAKO_THREAD_SERVER ? { ...server, url: withoutInstructions(server.url) } : server) : servers, "codex servers")
  // Each block an entry of its own, which Codex shows whole.
  const blocks = launchBlocks(options).map((block) => block.text)
  same(codex.instructions, blocks.length ? primerEntries(carried ? [...blocks, MAKO_SERVER_INSTRUCTIONS] : blocks) : undefined, "codex instructions")
  same(codex.config(), off ? { "agents.enabled": false, "features.multi_agent_v2": false } : {}, "codex config")

  const cursor = cursorLayer.apply(layerOf(options), "c")
  const cursorServers: CursorLayerFragment["servers"] = {}
  for (const { name, url } of servers) cursorServers[name] = { type: "http", url, headers: { Authorization: bearer } }
  same(cursor.servers, cursorServers, "cursor servers")
  same(cursor.noTask(), off || undefined, "cursor noTask")

  const opencode = opencodeLayer.apply(layerOf(options), "c")
  same(opencode.servers, servers.map(({ name, url }) => ({ name, config: { type: "remote", url, headers: { Authorization: bearer }, oauth: false } })), "opencode servers")

  for (const nativeRouting of acpRoutings) {
    const acp = acpLayer("acp", GROK_LAYER, nativeRouting).apply(layerOf(options), "c")
    same(acp.servers, servers.map(({ name, url }) => ({ type: "http", name, url, headers: [{ name: "Authorization", value: bearer }] })), "acp servers")
    same(acp.spawnsOff(), nativeRouting.kind === "at-launch" && off, "acp spawns")
  }
  cases += 1
}

// The contract's rules, on every harness's declaration.
const declared: Array<{ harness: string; capabilities: LayerCapabilities }> = [
  claudeLayer, codexLayer, cursorLayer, opencodeLayer,
  { harness: "grok", capabilities: GROK_LAYER },
  { harness: "devin", capabilities: DEVIN_LAYER },
  { harness: "antigravity", capabilities: antigravityAcp.layer },
]
for (const { harness, capabilities } of declared) {
  assert.equal(capabilities.personSetup, "kept", `${harness} keeps the person's setup`)
  const { instructions, toolServing, removal, interception, subagents, hooks } = capabilities
  for (const [name, support] of Object.entries({ instructions, toolServing, removal, interception, subagents, hooks }))
    assert.ok(support.kind === "native" ? support.how.length > 0 : support.kind === "fallback" ? support.loses.length > 0 : support.reason.length > 0, `${harness} says how it stands on ${name}`)
}
/**
 * How a replacement is carried out on a harness, as its capabilities declare: removed at launch only when it's `remove`
 * and the harness can; otherwise answered per call (refused for `intercept`, a note for `guide`) where the harness can;
 * otherwise named in the instructions.
 */
function replacementPath(capabilities: LayerCapabilities, strength: Replacement["strength"]): "removal" | "intercept" | "guide" | "words" {
  if (strength === "remove" && capabilities.removal.kind === "native") return "removal"
  if (capabilities.interception.kind !== "native") return "words"
  return strength === "guide" ? "guide" : "intercept"
}
// Antigravity has no switch for a native tool, so one Mako replaces is refused per call by its PreToolUse hook.
assert.deepEqual(declared.map(({ capabilities }) => replacementPath(capabilities, "remove")), ["removal", "removal", "removal", "removal", "removal", "removal", "intercept"])
assert.deepEqual(declared.map(({ capabilities }) => replacementPath(capabilities, "guide")), ["guide", "guide", "guide", "guide", "guide", "guide", "guide"])

// Every registered harness, as the host installs it, declares how it takes the layer and delivers Mako's servers by
// that declaration: an ACP agent through Mako's ACP adapter, any other through its own (`ADAPTERS`). A harness added
// to the registry without a delivery case here fails, as does one whose servers don't reach its launch.
const ADAPTERS = new Map([claudeLayer, codexLayer, cursorLayer, opencodeLayer].map((adapter): [string, LayerAdapter<unknown>] => [adapter.harness, adapter]))
const providerHost = createHarnessHost(detachedHarnessContext(new NativeStores(false)))
const full = layerOf({ conversationTools: grants[2], nativeRouting: routings[1] })
assert.deepEqual(full.servers.map((server) => server.name), [MAKO_COMPUTER_SERVER, MAKO_THREAD_SERVER], "a launch with a Thread's grant has both servers")
const registered = providerHost.liveDrivers.list()
assert.ok(registered.length >= 7, "every harness Mako ships is registered")
for (const driver of registered) {
  const harness = driver.provider
  // An older capture cannot establish which calls the current release can make.
  const versions = providerHost.updateSources.get(harness)?.versions
  const version = HARNESS_BUILDS.builds[harness]?.version ?? versions?.bundled?.version
  assert.ok(version && version === versions?.tested, `${harness} runs its tested version`)
  const captured = storedDefinitions(harness).find(each => each.version === version)
  assert.ok(captured?.configurations.length, `${harness} ${version} has a recorded tool inventory`)
  const capabilities = driver.layer
  assert.equal(capabilities.personSetup, "kept", `${harness} keeps the person's setup`)
  const { instructions, toolServing, environment, removal, interception, subagents, hooks } = capabilities
  for (const [name, support] of Object.entries({ instructions, toolServing, environment, removal, interception, subagents, hooks }))
    assert.ok(support.kind === "native" ? support.how.length > 0 : support.kind === "fallback" ? support.loses.length > 0 : support.reason.length > 0, `${harness} says how it stands on ${name}`)
  assert.equal(toolServing.kind, "native", `${harness} serves Mako's tools to its model`)
  assert.equal(environment.kind, "native", `${harness} gives the Thread's environment to the commands its agent runs`)
  const acp = providerHost.acpSources.get(harness)
  const adapter = acp ? acpLayer(harness, acp.layer, acp.nativeRouting) : ADAPTERS.get(harness)
  assert.ok(adapter, `${harness} has a delivery case in test-mako-layer.ts: an ACP source, or its LayerAdapter in ADAPTERS`)
  assert.equal(adapter.capabilities, capabilities, `${harness}'s driver declares the capabilities its adapter delivers by`)
  const fragment = JSON.stringify(adapter.apply(full, "c"))
  for (const server of full.servers)
    assert.ok(fragment.includes(JSON.stringify(server.name)) && fragment.includes(server.url), `${harness}'s launch carries Mako's ${server.name} server`)
  // A harness whose own slot holds Mako's blocks and doesn't show the server's instructions hears them in that slot.
  if (instructions.kind === "native" && capabilities.serverInstructions?.kind === "unread")
    assert.ok(carriedBlocks(capabilities).some((block) => block.id === "server"), `${harness} carries the server's instructions beside Mako's blocks`)
}

// Every native capability Mako replaces names a family Mako serves.
for (const [native, { by }] of Object.entries(NATIVE_CAPABILITIES)) assert.ok(by in TOOL_FAMILIES, `${native} is replaced by a family`)
const families = layerOf({ conversationTools: grants[2] }).servers.flatMap((server) => server.families)
assert.deepEqual([...families].sort(), Object.keys(TOOL_FAMILIES).sort(), "the two servers serve every family")

// Antigravity takes Mako's blocks into its own system prompt when its `initialize` offers it (1.5.16 does); an agent
// that doesn't hears them in Mako's note, as any ACP agent does.
const offers = { loadSession: true, _meta: { antigravity: { tier: true, systemPrompt: { append: true } } } }
const prompt = antigravityAcp.systemPrompt!
assert.equal(prompt.offered(offers), true, "1.5.16's initialize offers the append")
assert.equal(prompt.offered({ loadSession: true }), false, "an agent that offers nothing gets the note")
assert.equal(prompt.offered({ _meta: { antigravity: { systemPrompt: { append: false } } } }), false)
same(prompt.meta("Mako's blocks"), { antigravity: { systemPrompt: { append: "Mako's blocks" } } }, "the append rides the session request's _meta")
// agy 1.5.26 offers the servers a client hands it only by name, through `call_mcp_tool`, unless the session names them
// eager: every server Mako hands it is named, and the request's `_meta` keeps the append beside them.
const handed = ["mako", "mako-computer"].map((name) => ({ type: "http" as const, name, url: `http://127.0.0.1:1/${name}`, headers: [] }))
same(sessionMeta(antigravityAcp, undefined, true, handed, prompt.meta("Mako's blocks")),
  { antigravity: { eagerMcpServers: ["mako", "mako-computer"], systemPrompt: { append: "Mako's blocks" } } }, "every handed server is eager, beside the append")
assert.equal(sessionMeta(antigravityAcp, undefined, true, []), undefined, "no server handed, nothing to name")
assert.equal(antigravityAcp.layer.instructions.kind, "native")
// Its hooks are a `hooks.json` of Mako's, in a folder each launch routing calls adds as a workspace.
assert.equal(antigravityAcp.layer.hooks.kind, "native")
assert.equal(antigravityAcp.layer.interception.kind, "native")
assert.ok(antigravityAcp.hookWrites, "a launch whose hook gates its writes sends a turn's message at once")

console.log(`mako layer: ok (${cases} launches on every adapter)`)
