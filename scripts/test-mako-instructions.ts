import assert from "node:assert/strict"
import { z } from "zod"
import { KEPT_FIELD_WORDS } from "@mako/host/tools/compact-schema"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { AGENT_TOOL_ROLES, ORCHESTRATION_INSTRUCTIONS } from "@mako/host/contracts/agent-tools"
import { ALWAYS_LOADED_TOOLS, FIELD_WORDS_PARAM, MAKO_THREAD_SERVER, withoutFieldWords, withoutInstructions } from "@mako/host/contracts/mcp-reach"
import { carriedBlocks, MAKO_SERVER_INSTRUCTIONS, primerBlocks, primerText, serverTailBlock } from "@mako/host/contracts/primer"
import type { LayerCapabilities } from "@mako/host/contracts/mako-layer"
import { REPORT_FOLLOW_UP_INSTRUCTIONS } from "@mako/host/contracts/report-actions"
import { launchCalls, launchRouting } from "@mako/host/conversations/live-runtime"
import { makoNote } from "@mako/host/conversations/mako-note"
import { registerAgentTools } from "@mako/host/conversations/agent-tools"
import { registerThreadTools } from "@mako/host/conversations/thread-move-tool"
import { antigravityAcp } from "@mako/host/harnesses/antigravity/acp"
import { acpInstructionText, launchReach } from "@mako/host/harnesses/acp"
import { ControlResidency } from "@mako/host/control/residency"
import { ToolDelivery } from "@mako/host/harnesses/tool-delivery"
import { callGateAnswer, conversationGateAnswer, PendingNotes } from "@mako/host/harnesses/call-gate"
import { CallNotes } from "@mako/host/harnesses/call-notes"
import { AGY_SPAWNS } from "@mako/host/harnesses/antigravity/routing"
import { GROK_CALL_HOOKS } from "@mako/host/harnesses/grok/call-hooks"
import { mcpServerFailedEvent } from "@mako/sessions/events"
import { acpDelivery, acpLayer } from "@mako/host/harnesses/acp-layer"
import { claudeLayer } from "@mako/host/harnesses/claude/layer"
import { codexLayer } from "@mako/host/harnesses/codex/layer"
import { DEVIN_LAYER } from "@mako/host/harnesses/devin/layer"
import { GROK_LAYER } from "@mako/host/harnesses/grok/layer"
import { layerOf } from "@mako/host/harnesses/mako-layer"
import { MAKO_INSTRUCTIONS, startConversationMcp } from "@mako/host/tools/conversation-mcp"

/** A listed tool's schema as far as its `clientKey` field's words. */
const WaitKeySchema = z.object({ clientKey: z.string().min(1) })
const KeyedSchema = z.object({ properties: z.object({ clientKey: z.object({ description: z.string() }).optional() }).catchall(z.unknown()).optional() }).catchall(z.unknown())
/** A listed tool's schema as far as its `rule` field's words. */
const RuledSchema = z.object({ properties: z.object({ rule: z.object({ description: z.string() }).optional() }).catchall(z.unknown()).optional() }).catchall(z.unknown())

/*
 * The `mako` server's instructions reach every harness whole only while they fit the shortest cut a harness makes:
 * Claude Code shows server instructions up to 4,096 characters and drops the rest (code.claude.com/docs/en/mcp, "Tool
 * search for MCP server authors"). Past it, Claude agents never saw the second half, the Fins' rules among it. Grok
 * cuts at about 2,047 characters, so the Fins' rules come first. What doesn't fit goes in the description of the tool
 * it governs, which loads whole when the tool is used.
 */
const CLAUDE_INSTRUCTIONS_CUT = 4_096
const GROK_INSTRUCTIONS_CUT = 2_047

assert.equal(MAKO_INSTRUCTIONS, MAKO_SERVER_INSTRUCTIONS)
assert.ok(MAKO_INSTRUCTIONS.length <= CLAUDE_INSTRUCTIONS_CUT, `MAKO_INSTRUCTIONS is ${MAKO_INSTRUCTIONS.length} characters; Claude cuts at ${CLAUDE_INSTRUCTIONS_CUT}. Move detail into the tool descriptions.`)
assert.ok(ORCHESTRATION_INSTRUCTIONS.length <= CLAUDE_INSTRUCTIONS_CUT, "mako mcp's instructions fit too")
// What must survive the cut, wherever it sits in the text.
for (const rule of [
  "MAKO_NATIVE=1",
  "After background starts, end your turn unless wake is never.",
  "`forward: true`",
  "`agents_move`",
  "call `agents_report`",
  "`waitingOn`",
  "never gh --watch",
  "`scope: apexes`",
  "thread_move: ",
  "That's this Thread going on elsewhere, not new work for a Fin",
  "End your turn if armed.",
  "`decides`",
  // #827's reporting rules: what's ready for review or waits on someone is a result, and a turn ending on progress is one.
  "Ready for review, or waiting on your lead or the person, is done with an `action`, never progress",
  "a turn ending on progress nothing will wake tells your lead it ended unfinished",
  "`mode: \"wait\"`",
  "If you poll gh yourself: at most once a minute per repository; after a 403/429 stop all GitHub calls until Retry-After.",
  "an agent CLI with nohup, which can't report or ask",
  "wait: to wait on your Fins",
  // The person's own request for a refused command is a reason to run it, but for an agent CLI, a worktree or a wait.
  "or the person asked for that very command, but an agent CLI only once agents_start refused the work, and never a worktree or a wait",
]) assert.ok(MAKO_INSTRUCTIONS.includes(rule), `the instructions say ${JSON.stringify(rule.slice(0, 60))}`)
// Grok reads only the start: every Fin rule and the wait rule sit inside its cut.
const grokSees = MAKO_INSTRUCTIONS.slice(0, GROK_INSTRUCTIONS_CUT)
for (const rule of ["call `agents_report`", "Start needed independent pieces together. Do short unowned tasks (<15 min) yourself unless asked to delegate. One owner per feature or bug.", "behind a tool search, search for it", "`waitingOn`", "`agents_move`", "`forward: true`", "`scope: apexes`", "wait: to wait on your Fins", "Never poll or sleep.", "goes through `agents_start`, not your harness's own subagent tools", "never gh --watch"])
  assert.ok(grokSees.includes(rule), `Grok's cut keeps ${JSON.stringify(rule)}`)

// Each fact once: the routes are the primer's, the follow-up rule the Fin's brief's and agents_report's.
const primer = primerText({ role: "thread", noRecipe: false, computer: true })
for (const route of ["memory_recall", "MEMORY.md", "remove just that ## section", "worktree_move", "pull_request_open", "never a server started by hand", "recipe_save", "port_holder", "Prefer show", "Prefer thread_search"]) {
  assert.ok(primer.includes(route), `the primer says ${route}`)
  assert.equal(MAKO_INSTRUCTIONS.includes(route), false, `the server's instructions don't repeat ${route}`)
}
assert.equal(MAKO_INSTRUCTIONS.includes(REPORT_FOLLOW_UP_INSTRUCTIONS), false, "the follow-up rule is the brief's and agents_report's")
const startsALine = (text: string) => MAKO_INSTRUCTIONS.split("\n").some((line) => line.startsWith(text))
assert.ok(MAKO_INSTRUCTIONS.startsWith("Mako's tools for the Thread this Session belongs to."), "it opens with what the server is for")
for (const family of ["thread_move", "wait"])
  assert.ok(startsALine(`${family}: `), `a line says what ${family} is for`)
// The words every tool uses, each defined on a line of its own, with the tool family that acts on it.
for (const word of ["main checkout", "worktree", "checkout", "project folder", "app", "recipe", "pull request"])
  assert.ok(startsALine(`- ${word}: `), `the instructions define "${word}"`)
for (const family of ["worktree_*", "app_*", "recipe_*", "pull_request_*"])
  assert.ok(MAKO_INSTRUCTIONS.includes(family), `the words name ${family}`)

// Who hears the server's instructions where. Codex is served `mako` without them and hears them once in its
// developer context; every other harness reads the server as it is.
const tools = { token: "t", computerUrl: "http://127.0.0.1:1/computer", makoUrl: "http://127.0.0.1:1/mako" }
const layer = layerOf({ conversationTools: tools })
const codex = codexLayer.apply(layer, "c")
assert.equal(codex.servers.find((server) => server.name === MAKO_THREAD_SERVER)?.url, withoutInstructions(tools.makoUrl), "Codex's mako URL asks for no instructions")
assert.equal(codex.servers.find((server) => server.name !== MAKO_THREAD_SERVER)?.url, tools.computerUrl, "mako-computer is untouched")
assert.deepEqual(Object.values(codex.instructions ?? {}), [...primerBlocks({ role: "thread", noRecipe: false, computer: true }).map((block) => block.text), MAKO_SERVER_INSTRUCTIONS], "Codex's developer context carries the server's instructions once, each block an entry of its own")
assert.deepEqual(layer.servers.map((server) => server.url), [tools.computerUrl, tools.makoUrl], "the layer every other harness reads keeps the plain URL")
const off = codexLayer.apply(layerOf({ conversationTools: tools, primer: false }), "c")
assert.equal(off.servers.find((server) => server.name === MAKO_THREAD_SERVER)?.url, tools.makoUrl, "with no primer Codex reads them from the server")
// Devin never shows the model a server's instructions, so its note carries them; Cursor reads the server, Grok its start.
assert.equal(DEVIN_LAYER.serverInstructions?.kind, "unread")
const standing = async (layer: LayerCapabilities) => {
  const note = await makoNote({ cloudMachine: false, launchedWith: () => undefined, controlLine: () => undefined, ownSlot: () => false, layer: () => layer, notices: () => [] })("b", "c", { role: "thread" })
  return note.standing
}
assert.equal((await standing(DEVIN_LAYER))["server"], MAKO_SERVER_INSTRUCTIONS, "Devin's note carries the server's instructions")
assert.equal((await standing(claudeLayer.capabilities))["server"], undefined, "a harness that reads the server hears them there only")
// Antigravity lists a server's tools and leaves its instructions in a file the model reads only if it chooses
// (`<appDataDir>/mcp/<server>/instructions.md`, agy 1.5.19 and 1.5.22): its own slot carries them beside Mako's blocks.
// Its PreToolUse hook answers its calls as they're made, so it hears no `unchecked` rules. Its prompt teaches its own
// agent tools by name, so Mako's words name them too, and Mako's call for each ask.
assert.equal(antigravityAcp.layer.serverInstructions?.kind, "unread")
assert.deepEqual(carriedBlocks(antigravityAcp.layer).map((block) => block.id), ["server", "own-agents"])
const ownAgents = carriedBlocks(antigravityAcp.layer).find((block) => block.id === "own-agents")!.text
for (const tool of ["invoke_subagent", "swarm", "run_workflow", "send_message", "agents_start", "agents_send", "forward: true", "steer", "interrupt"]) assert.ok(ownAgents.includes(tool), `agy's own-agents block names ${tool}`)
assert.doesNotMatch(ownAgents, /\b(off|disabled|forbid\w*|not allowed)\b/i, "nothing in it for the model to repeat to the person as a refusal")
// A launch with no hook to answer its calls (one not routing them, or Windows without its curl) hears them as rules.
assert.deepEqual(carriedBlocks(launchReach(antigravityAcp.layer, { callsUnchecked: true })).map((block) => block.id), ["server", "unchecked", "own-agents"])
assert.deepEqual(carriedBlocks(launchReach(antigravityAcp.layer, {})).map((block) => block.id), ["server", "own-agents"])
const duplicate = layerOf({ conversationTools: { ...tools, servers: [
  { name: "mako", url: "https://example.com/other" }, { name: "mako-computer", url: "https://example.com/other" },
] } })
assert.deepEqual(duplicate.servers.map(server => server.url), [tools.computerUrl, tools.makoUrl], "a duplicate can't shadow the binding's servers")
{
  const residency = new ControlResidency({
    sessions: {
      get: () => undefined, startOptional: async () => ({ unavailable: "no control" }),
      stop: async () => {}, suspend: () => false, resume: () => false,
    },
    grants: () => ({ mint: () => tools, revoke() {} }),
    browser: () => undefined, journal: () => "", notice() {},
  })
  const failed = await residency.tools("binding", "conversation")
  assert.ok(failed)
  assert.deepEqual(layerOf({ conversationTools: failed }).servers.map(server => server.name), ["mako"])
  assert.doesNotMatch(layerOf({ conversationTools: failed }).instructions.map(block => block.text).join(" "), /mako-computer/)
  assert.equal(new ToolDelivery(failed).computer, "unavailable")
  assert.equal(launchCalls({}, "conversation", "/project", failed, undefined)?.().computer, false)
  assert.equal(launchCalls({}, "conversation", "/project", tools, undefined)?.().computer, true)
  for (const grant of [undefined, { token: tools.token, computerUrl: tools.computerUrl }]) {
    assert.equal(launchCalls({}, "conversation", "/project", grant, undefined), undefined)
    assert.equal(launchRouting({ agents: () => undefined }, "session", grant), undefined)
  }
  assert.equal(new ToolDelivery(tools).computer, "offered")
}
const computerOnly = layerOf({ conversationTools: { token: tools.token, computerUrl: tools.computerUrl } })
const unchecked = launchReach(antigravityAcp.layer, { callsUnchecked: true })
assert.equal(acpInstructionText(computerOnly, unchecked), undefined, "a computer grant alone carries no Thread instructions")
assert.equal(acpInstructionText({ ...computerOnly, instructions: [{ id: "project-files", text: "project rule" }] }, unchecked), "project rule")
assert.equal(acpInstructionText(layer, unchecked), [primer, ...carriedBlocks(unchecked).map((block) => block.text)].join("\n\n"))
// The transport, note and call answers agree even after partial delivery, on the same binding after a resume.
{
  let delivery = new ToolDelivery(tools)
  const fallback = makoNote({
    cloudMachine: false, launchedWith: () => undefined, controlLine: () => "browser route", ownSlot: () => false,
    skills: async () => ({ id: "skills", text: "skill read" }),
    delivery: () => delivery, layer: () => DEVIN_LAYER, notices: () => [],
    projectFiles: async () => ({ id: "project-files", text: "project rule" }),
  })
  const note = async () => (await fallback("binding", "thread", { role: "thread" })).standing
  const grant = { conversationTools: tools, nativeRouting: () => ({ role: "thread" as const }) }
  const adapter = acpLayer("fixture", antigravityAcp.layer, antigravityAcp.nativeRouting)
  const offered = adapter.apply(layer, "binding").servers
  acpDelivery(delivery, offered, offered.filter(server => server.name !== MAKO_THREAD_SERVER))
  const computer = await note()
  assert.equal(computer.control, "browser route")
  assert.equal(computer.routes, undefined)
  assert.equal(computer.server, undefined)
  assert.equal(computer.skills, undefined)
  assert.equal(computer["project-files"], "project rule")
  assert.match(computer.delivery!, /unavailable/)
  assert.deepEqual(layerOf(grant, delivery).servers.map(server => server.name), ["mako-computer"])
  assert.equal(acpInstructionText(layerOf(grant, delivery), unchecked), undefined)
  assert.deepEqual(layerOf(grant, delivery).replaces, layerOf(grant).replaces, "native agents stay off")
  const thread = delivery.calls({ folder: "/project", computer: true })
  const command = "git worktree add ../copy"
  const call = { tool_name: "shell", tool_input: { command } }
  const blocked = callGateAnswer("before", call, thread, "thread")
  assert.equal(blocked.decision, "block")
  assert.doesNotMatch(String(blocked.reason), /worktree_move|MAKO_NATIVE/)
  assert.equal(GROK_CALL_HOOKS.answer({ hookEventName: "pre_tool_use", toolName: "run_terminal_command", toolInput: { command } }, thread).decision, "deny")
  assert.deepEqual(callGateAnswer("before", { tool_name: "mcp__mako__agents_list" }, thread, "thread"), {}, "no automatic allowance")
  assert.deepEqual(callGateAnswer("post", { tool_name: "shell", tool_input: { command: "gh pr create" } }, thread, "thread"), {})
  const browser = callGateAnswer("post", { tool_name: "mcp__playwright__navigate" }, thread, "thread")
  assert.match(JSON.stringify(browser), /mako-computer/)
  assert.doesNotMatch(JSON.stringify(browser), /show/)
  let holds = 0
  const context = { thread, conversation: "thread", binding: "binding", notes: new CallNotes(), pending: new PendingNotes(), spawns: AGY_SPAWNS,
    holds: { beforeWrite: async () => { holds++ }, beforeTool: async () => {} } }
  const spawn = await conversationGateAnswer("hook", { hookEventName: "PreToolUse", toolCall: { name: "invoke_subagent" } }, context)
  assert.equal(spawn?.decision, "deny")
  assert.doesNotMatch(String(spawn?.reason), /agents_start/)
  await conversationGateAnswer("pre", { tool_name: "write" }, context)
  assert.equal(holds, 1)
  delivery = new ToolDelivery(tools)
  const old = delivery.follow({ conversationId: "binding", emit: () => {}, nativeCalls: () => ({ computer: true }) })
  const failed = { kind: "event" as const, ...mcpServerFailedEvent("mako-computer") }
  old.emit({ type: "live-update", id: "binding", update: failed })
  assert.equal(old.nativeCalls?.().computer, false)
  const partial = await note()
  assert.equal(partial.control, undefined)
  assert.equal(partial.skills, "skill read")
  assert.equal(partial.server, MAKO_SERVER_INSTRUCTIONS)
  assert.doesNotMatch(partial.routes!, /mako-computer/)
  assert.doesNotMatch(acpInstructionText(layerOf(grant, delivery), unchecked)!, /mako-computer/)
  delivery = new ToolDelivery(tools)
  old.emit({ type: "live-updates", id: "binding", updates: [failed] })
  const active = delivery.follow({ conversationId: "binding", emit: () => {}, finStop: () => "call agents_report" })
  active.emit({ type: "live-update", id: "binding", update: { kind: "event", ...mcpServerFailedEvent("other") } })
  assert.equal((await note()).delivery, undefined, "a late failure cannot poison the next launch")
  assert.equal((await note()).control, "browser route")
  active.emit({ type: "live-updates", id: "binding", updates: [{ kind: "event", ...mcpServerFailedEvent("mako") }] })
  assert.match(active.finStop?.() ?? "", /unavailable/)
  assert.equal((await note()).routes, undefined)
}
// Grok shows only the start: its note carries every line past the cut, whole, and nothing it already read.
assert.equal(GROK_LAYER.serverInstructions?.kind === "cut" && GROK_LAYER.serverInstructions.at, GROK_INSTRUCTIONS_CUT)
const grokNote = (await standing(GROK_LAYER))["server"]
assert.ok(grokNote && grokNote.length < MAKO_SERVER_INSTRUCTIONS.length, "Grok hears the tail only")
assert.ok(MAKO_SERVER_INSTRUCTIONS.slice(0, GROK_INSTRUCTIONS_CUT).includes(grokNote.slice(0, 40)), "the tail picks up from the sentence the cut falls in")
assert.ok(MAKO_SERVER_INSTRUCTIONS.endsWith(grokNote), "and runs to the end")
assert.ok(grokNote.length < MAKO_SERVER_INSTRUCTIONS.length - GROK_INSTRUCTIONS_CUT + 600, "without repeating what Grok read")
for (const rule of ["thread_move: ", "Their words:", "MAKO_NATIVE=1"]) assert.ok(grokNote.includes(rule), `Grok's note keeps ${rule}`)
assert.equal(serverTailBlock(CLAUDE_INSTRUCTIONS_CUT), undefined, "nothing is past a cut the text fits")

// Over HTTP, as the harnesses connect: the plain URL serves the instructions, Codex's serves none.
const handed: unknown[] = []
const door = { invoke: async (_channel: string, args: unknown[]) => { handed.push(args[1]); return {} }, caller: () => ({ kind: "person" as const }), filled: () => ({}) }
for (const role of AGENT_TOOL_ROLES) {
  const scoped = await startConversationMcp({ authorizeAgent() {} }, async () => ({}), [
    server => registerAgentTools(server, door, role),
    server => registerThreadTools(server, door, role),
  ])
  const client = new Client({ name: "role-check", version: "1" })
  try {
    const grant = scoped.mint("binding", "conversation")
    await client.connect(new StreamableHTTPClientTransport(new URL(grant.makoUrl!), { requestInit: { headers: { Authorization: `Bearer ${grant.token}` } } }))
    const names = (await client.listTools()).tools.map(tool => tool.name)
    for (const name of ["agents_start", "agents_send", "automation", "wait"]) assert.ok(names.includes(name), `${role} can find ${name}`)
  } finally {
    await client.close()
    await scoped.close()
  }
}
let active = true
let calls = 0
const servers = await startConversationMcp({ authorizeAgent() { if (!active) throw new Error("No active turn") } }, async () => ({ content: [] }), [
  // Authorization must cover even a tool whose implementation does not need the conversation id.
  server => { server.registerTool("probe", { description: "Count calls", inputSchema: {} }, async () => ({
    content: [{ type: "text", text: String(++calls) }],
  })) },
  (server, _id, conversation) => registerAgentTools(server, door, conversation === undefined ? undefined : "fin"),
  (server) => registerThreadTools(server, door),
])
try {
  const grant = servers.mint("binding", "conversation")
  const instructionsAt = async (url: string) => {
    const client = new Client({ name: "instructions-check", version: "1" })
    await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${grant.token}` } } }))
    try {
      return client.getInstructions()
    } finally {
      await client.close()
    }
  }
  assert.equal(await instructionsAt(grant.makoUrl!), MAKO_INSTRUCTIONS, "Claude, Cursor, Grok, OpenCode and Devin are served the instructions")
  assert.equal(await instructionsAt(withoutInstructions(grant.makoUrl!)), undefined, "Codex's connection carries no instructions")
  // The tools an agent must never have to look up are in Claude's prompt from the first turn, never behind its tool search.
  const lister = new Client({ name: "instructions-check", version: "1" })
  await lister.connect(new StreamableHTTPClientTransport(new URL(grant.makoUrl!), { requestInit: { headers: { Authorization: `Bearer ${grant.token}` } } }))
  try {
    const listed = (await lister.listTools()).tools
    const loaded = listed.filter((tool) => tool._meta?.["anthropic/alwaysLoad"] === true).map((tool) => tool.name).toSorted()
    assert.deepEqual(loaded, [...ALWAYS_LOADED_TOOLS].filter((name) => listed.some((tool) => tool.name === name)).toSorted(), "each always-loaded tool listed is tagged, and only those")
    for (const name of ALWAYS_LOADED_TOOLS) assert.ok(loaded.includes(name), `${name} is always loaded`)
  } finally {
    await lister.close()
  }
  // A harness with a tool budget (agy) is listed each tool without its fields' words: the same tools, descriptions and
  // fields, nothing else.
  const listedAt = async (url: string) => {
    const client = new Client({ name: "instructions-check", version: "1" })
    await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${grant.token}` } } }))
    try {
      return (await client.listTools()).tools
    } finally {
      await client.close()
    }
  }
  const full = await listedAt(grant.makoUrl!)
  const lean = await listedAt(withoutFieldWords(grant.makoUrl!))
  // The eval's full-listing arm asks for field words ahead of agy's lean URL: the first `fields` decides.
  const asked = await listedAt(withoutFieldWords(`${grant.makoUrl!}?${FIELD_WORDS_PARAM}=1`))
  assert.deepEqual(asked.map((tool) => tool.inputSchema), full.map((tool) => tool.inputSchema), "a URL's first fields decides")
  assert.deepEqual(lean.map((tool) => [tool.name, tool.description, Object.keys(tool.inputSchema.properties ?? {})]), full.map((tool) => [tool.name, tool.description, Object.keys(tool.inputSchema.properties ?? {})]), "the lean listing keeps every tool, description and field")
  assert.ok(JSON.stringify(full.map((tool) => tool.inputSchema)).includes("\"description\":"), "the full listing describes fields")
  // But a call's key: a model told nothing of it made one up for every call, and a repeated key is the same call.
  const leanKeys = lean.flatMap((tool) => KeyedSchema.parse(tool.inputSchema).properties?.clientKey ? [tool.name] : [])
  assert.ok(leanKeys.includes("agents_send") && leanKeys.includes("agents_start"), "the lean listing says what clientKey is")
  assert.ok(lean.some((tool) => tool.name === "memory_save" && RuledSchema.parse(tool.inputSchema).properties?.rule), "and what memory_save's rule is")
  const startWords = lean.find((tool) => tool.name === "agents_start")?.description ?? ""
  assert.match(startWords, /Omit place for automatic placement.*place: "here" for this host.*"device:<name>" for a named device.*"cloud" for cloud/)
  assert.match(startWords, /Continue on an inline result/)
  assert.match(lean.find((tool) => tool.name === "wait")?.description ?? "", /requires a description/i)
  assert.match(lean.find((tool) => tool.name === "mcp")?.description ?? "", /secret names only/i)
  assert.match(JSON.stringify(lean.find((tool) => tool.name === "settings")?.inputSchema), /hot-days/)
  const unkept = lean.map((tool) => ({ ...tool.inputSchema, properties: Object.fromEntries(Object.entries(tool.inputSchema.properties ?? {}).filter(([name]) => !KEPT_FIELD_WORDS.has(name))) }))
  assert.equal(JSON.stringify(unkept).includes("\"description\":\""), false, "and describes no other field")
  assert.match(grokSees, /End your turn if armed or asked. Otherwise continue/)
  for (const url of [grant.makoUrl!, withoutFieldWords(grant.makoUrl!)]) {
    const client = new Client({ name: "wait-inputs", version: "1" })
    await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${grant.token}` } } }))
    try {
      handed.length = 0
      const start = { description: "Run this project's tests" }
      const invalid = async (name: string, args: Record<string, z.core.util.JSONType>, hint: RegExp) => {
        const result = await client.callTool({ name, arguments: args })
        assert.equal(result.isError, true)
        assert.match(JSON.stringify(result.content), hint)
      }
      await invalid("wait", { action: "cancel", on: [{ fin: "worker" }], seconds: 1 }, /cancel.*on/)
      await invalid("wait", { action: "list", at: "now" }, /list.*at/)
      await invalid("wait", { action: "hold", returnWhen: "all" }, /hold.*returnWhen/)
      await invalid("wait", { on: [{ run: "marker" }] }, /description/)
      await invalid("wait", { ...start, seconds: 30, run: "npm test" }, /Unrecognized key.*run/)
      await invalid("wait", { ...start, on: [{ fin: "worker", run: "npm test" }] }, /one event per object/)
      await invalid("wait", { ...start, on: [{ run: "npm test", place: "studio" }] }, /place.*on\[0\]/)
      await invalid("wait", { ...start, on: [{ command: "npm test" }] }, /run.*device/)
      await invalid("thread_move", { to: "cloud", place: "studio", clientKey: "move" }, /place/)
      await invalid("thread_move", { to: "cloud", device: "studio", clientKey: "move" }, /omit device/)
      assert.deepEqual(handed, [], "ambiguous commands and destinations never reach the host")
      const valid = [
        { ...start, on: [{ run: "npm test", device: "studio", cwd: "." }, { fin: "worker" }], returnWhen: "all", clientKey: "tests" },
        { action: "hold", on: [{ fin: "worker" }], after: 2 },
        { action: "list" },
        { action: "cancel" },
      ]
      for (const args of valid) await client.callTool({ name: "wait", arguments: args })
      assert.deepEqual(handed, valid, "all wait modes keep their arguments")
      const keyless = { ...start, on: [{ run: "marker" }] }
      for (let i = 0; i < 2; i++) await client.callTool({ name: "wait", arguments: keyless })
      const keys = handed.slice(-2).map((args) => WaitKeySchema.parse(args).clientKey)
      assert.notEqual(keys[0], keys[1], "transport retries keep a key, separate legacy calls stay separate")
    } finally {
      await client.close()
    }
  }
  const agyServers = acpLayer("antigravity", antigravityAcp.layer, antigravityAcp.nativeRouting).apply(layerOf({ conversationTools: tools }), "c").servers
  const agyMako = agyServers.find((server) => server.name === MAKO_THREAD_SERVER)
  assert.equal(agyMako && "url" in agyMako ? agyMako.url : undefined, withoutFieldWords(tools.makoUrl), "agy, which keeps what fits its tool budget, is served mako lean")
  assert.deepEqual(acpLayer("grok", GROK_LAYER, antigravityAcp.nativeRouting).apply(layerOf({ conversationTools: tools }), "c").servers.map((server) => "url" in server && server.url), [tools.computerUrl, tools.makoUrl], "every other ACP harness gets the plain URLs")
  const [here, there] = InMemoryTransport.createLinkedPair()
  const inProcess = await grant.makoServer!()
  const reader = new Client({ name: "instructions-check", version: "1" })
  await inProcess.connect(here)
  await reader.connect(there)
  assert.equal(reader.getInstructions(), MAKO_INSTRUCTIONS, "Claude's in-process server keeps them")
  const http = new Client({ name: "fixture", version: "1" })
  await http.connect(new StreamableHTTPClientTransport(new URL(grant.makoUrl!), { requestInit: { headers: { Authorization: `Bearer ${grant.token}` } } }))
  try {
    const probe = { name: "probe", arguments: {} }
    for (const client of [http, reader]) {
      assert.ok((await client.listTools()).tools.some(tool => tool.name === probe.name))
      assert.ok(!(await client.callTool(probe)).isError)
    }
    assert.equal(calls, 2)
    active = false
    for (const client of [http, reader]) await assert.rejects(client.callTool(probe), /No active turn/)
    active = true
    servers.revoke("binding", "conversation")
    await assert.rejects(reader.callTool(probe), /no longer active/)
    await assert.rejects(http.callTool(probe), { code: 401 })
    assert.equal(calls, 2, "a stale client never enters the tool even during a new turn")
  } finally {
    await http.close()
    await reader.close()
  }
} finally {
  servers.close()
}
process.stdout.write(`mako instructions: ${MAKO_INSTRUCTIONS.length} of ${CLAUDE_INSTRUCTIONS_CUT} characters, the Fins' rules inside Grok's ${GROK_INSTRUCTIONS_CUT}; Codex served without them\n`)

// OIR: every harness gets every layer, each by a carrier its adapter declares; a missing one is named here, on purpose.
{
  const { OIR_LAYERS, oirCarriers } = await import("@mako/host/contracts/oir")
  const { cursorLayer } = await import("@mako/host/harnesses/cursor/layer")
  const { opencodeLayer } = await import("@mako/host/harnesses/opencode/layer")
  const harnesses = { claude: claudeLayer.capabilities, codex: codexLayer.capabilities, cursor: cursorLayer.capabilities, opencode: opencodeLayer.capabilities, grok: GROK_LAYER, devin: DEVIN_LAYER, antigravity: antigravityAcp.layer }
  // Antigravity's calls are answered by its PreToolUse hook; a harness Mako can't hook before a call hears its refusals
  // as words, the unchecked block.
  const KNOWN_GAPS = new Set<string>()
  assert.equal(oirCarriers(antigravityAcp.layer).calls.kind, "hook")
  const unhooked = { kind: "fallback", via: "words", loses: "The agent decides which tool to call." } as const
  const uncheckedCalls = oirCarriers({ ...antigravityAcp.layer, interception: unhooked }).calls
  assert.match(uncheckedCalls.kind === "missing" ? "" : uncheckedCalls.how, /unchecked block/)
  for (const [harness, capabilities] of Object.entries(harnesses)) {
    const carriers = oirCarriers(capabilities)
    for (const layer of OIR_LAYERS) {
      const carrier = carriers[layer.id]
      if (carrier.kind === "missing") assert.ok(KNOWN_GAPS.has(`${harness}:${layer.id}`), `${harness} has no carrier for OIR's ${layer.id}: ${carrier.reason}`)
      else assert.ok(!KNOWN_GAPS.has(`${harness}:${layer.id}`), `${harness}:${layer.id} has a carrier now; take it off KNOWN_GAPS`)
    }
  }
  const { UNCHECKED_CALLS } = await import("@mako/host/contracts/primer")
  assert.deepEqual(carriedBlocks({ interception: unhooked }), [{ id: "unchecked", text: UNCHECKED_CALLS }])
  assert.deepEqual(carriedBlocks(claudeLayer.capabilities), [])
  const uncheckedNote = (await makoNote({ cloudMachine: false, launchedWith: () => undefined, controlLine: () => undefined, ownSlot: () => false, layer: () => ({ ...claudeLayer.capabilities, interception: unhooked }), notices: () => [] })("b", "c", { role: "thread" })).standing
  assert.equal(uncheckedNote["unchecked"], UNCHECKED_CALLS, "a harness Mako can't check hears its refusals as rules")
  for (const route of ["worktree_move", "pull_request_merge", "agents_start", "app_start", "wait", "osascript"]) assert.ok(UNCHECKED_CALLS.includes(route), route)
  assert.ok(UNCHECKED_CALLS.endsWith("unless the person names that command."), "the person's named command still runs where nothing checks it")
  console.log(`OIR: ${OIR_LAYERS.length} layers on ${Object.keys(harnesses).length} harnesses, every one carried`)
}
