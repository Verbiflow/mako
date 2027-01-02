import assert from "node:assert/strict"
import { z } from "zod"
import { Tiktoken } from "js-tiktoken/lite"
import o200kBase from "js-tiktoken/ranks/o200k_base"
import { AGENT_TOOL_ROLES, AGENT_TOOLS, ROLE_HIDES, type AgentToolRole } from "@mako/host/contracts/agent-tools"
import { SIMULATOR_TOOLS } from "@mako/host/contracts/simulators"
import { THREAD_TOOLS } from "@mako/host/contracts/thread-tools"
import { antigravityAcp } from "@mako/host/harnesses/antigravity/acp"
import { compactSchema, compactToolLists } from "@mako/host/tools/compact-schema"
import { COMPUTER_MANIFEST } from "@mako/host/tools/computer-manifest"
import { listedBytes, OVERFLOW_RESERVE } from "@mako/host/tools/tool-overflow"
import { agentToolSchema } from "@mako/host/conversations/agent-tools"
import { threadToolSchema } from "@mako/host/conversations/thread-move-tool"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js"
import { makoRegistrars, makoToolList } from "./lib/mako-tool-list.ts"
import { controlReplDocumentation } from "../packages/control-runtime/src/control-agent-docs.ts"

/**
 * What Mako's `mako` server costs an agent's context, per role, held under fixed ceilings: the server instructions and
 * each tool as tools/list sends it, in o200k_base tokens. Harnesses load these per tool (Claude's ToolSearch, Codex's
 * lookup, Cursor's and Grok's tool search) or the whole server at once (Devin's listing), so each tool and each role's
 * total have a ceiling. They sit well above today's sizes: an ordinary wording change passes, a tool or role that
 * balloons fails. Each role's tool set is held exactly.
 *
 *   tsx scripts/test-tool-budget.ts            check
 *   tsx scripts/test-tool-budget.ts --table    print each role's tools and totals as Markdown
 */

/** A role's whole server, instructions included: about 18,000 tokens today. */
const ROLE_CEILING = 22_000
/** Any one tool: the largest, agents_start, is about 1,500 tokens today. */
const TOOL_CEILING = 2_000
/** The server instructions: about 750 tokens today. */
const INSTRUCTIONS_CEILING = 1_200

/** mako-computer's listing (`js`, `js_reset`): 417 tokens today. */
const COMPUTER_CEILING = 520
/** The documentation mako-computer's first `js` answer carries: about 990 tokens today. */
const COMPUTER_DOCUMENTATION_CEILING = 1_300

const encoder = new Tiktoken(o200kBase)

interface Cost { tokens: number; bytes: number }
interface RoleCost { total: Cost; instructions: Cost; tools: Record<string, Cost> }

const cost = (text: string): Cost => ({ tokens: encoder.encode(text).length, bytes: Buffer.byteLength(text) })

async function measure(role: AgentToolRole): Promise<RoleCost> {
  const { instructions, tools } = await makoToolList(role)
  const each = Object.fromEntries(tools.map((tool) => [tool.name, cost(JSON.stringify(tool))]))
  const sum = (key: keyof Cost) => Object.values(each).reduce((total, one) => total + one[key], 0)
  const told = cost(instructions)
  return { total: { tokens: sum("tokens") + told.tokens, bytes: sum("bytes") + told.bytes }, instructions: told, tools: each }
}

const measured = Object.fromEntries(await Array.fromAsync(AGENT_TOOL_ROLES, async (role) => [role, await measure(role)] as const))

// Each role is offered every agents_* tool but those it hides, and every other tool alike.
const everyAgentTool = AGENT_TOOLS.map((tool) => tool.mcp.name)
const others = Object.keys(measured["fin-lead"].tools).filter((name) => !name.startsWith("agents_"))
for (const role of AGENT_TOOL_ROLES) {
  const hidden = new Set(ROLE_HIDES[role].map((verb) => `agents_${verb}`))
  // Every role is listed apex: a Fin's role is read once, and a Fin that starts Fins later keeps notes it writes with it.
  // A Fin links no issue: the Thread its work is for does (`registerIssueTools`).
  // Nor is a Fin listed the person's look (`notForFins`): the Thread the person talks to changes it.
  const theirs = role === "fin" || role === "fin-lead" ? others : [...others, "issue_link", "appearance_set"]
  assert.deepEqual(Object.keys(measured[role].tools).sort(), [...theirs, ...everyAgentTool.filter((name) => !hidden.has(name))].sort(), `${role}'s tools`)
}
assert.deepEqual(ROLE_HIDES.thread, ["report"], "a top-level Thread has nobody above it to report to")
assert.deepEqual(ROLE_HIDES.lead, ["report"], "nor does one with Fins")
// A harness lists a launch's tools once: a Thread that starts its first Fin mid-launch settles with what it was listed,
// and a Fin that does answers, links, moves and settles with it, so neither loses those verbs before it has Fins.
assert.deepEqual(ROLE_HIDES.fin, [], "a Fin keeps every verb: it may start or link Fins of its own mid-launch")
assert.deepEqual(ROLE_HIDES["fin-lead"], [], "a Fin that is an Apex of its own reports and keeps every Apex tool")

// What a listing says that leaving it out says too goes (`compactSchema`, `compactToolLists`): the SDK's default task
// support on every tool (420 tokens a role), zod's safe-integer bounds, and a pattern a format says (670 tokens).
for (const role of AGENT_TOOL_ROLES) {
  const { tools } = await makoToolList(role)
  const listed = JSON.stringify(tools)
  const description = (name: string) => tools.find(tool => tool.name === name)?.description ?? ""
  assert.match(description("agents_settle"), /full access.*"land".*checks.*queue/)
  assert.match(description("pull_request_merge"), /^Call only when the user asks/)
  if (role === "fin" || role === "fin-lead") assert.match(description("agents_report"), /headCommit.*draft, ready or queued/)
  assert.doesNotMatch(listed, /"taskSupport":"forbidden"/, `${role}'s listing leaves out the default task support`)
  assert.doesNotMatch(listed, new RegExp(String(Number.MAX_SAFE_INTEGER)), `${role}'s listing leaves out safe-integer bounds`)
  assert.doesNotMatch(listed, /"format":"(uuid|date-time)","pattern"/, `${role}'s listing leaves out the patterns of uuid and date-time`)
  assert.match(listed, /"format":"uuid"/, `${role}'s listing keeps each format`)
}

/** A role's tools as the SDK lists them, uncompacted: each tool's annotations as its registrar gave them. */
async function sdkAnnotations(role: AgentToolRole): Promise<Map<string, ToolAnnotations>> {
  const server = new McpServer({ name: "mako", version: "budget" })
  for (const register of makoRegistrars(role)) register(server, () => "conversation", "conversation")
  const [serverEnd, clientEnd] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: "tool-budget", version: "0" })
  await Promise.all([server.connect(serverEnd), client.connect(clientEnd)])
  const { tools } = await client.listTools()
  await client.close()
  await server.close()
  return new Map(tools.map((tool) => [tool.name, { ...tool.annotations }]))
}

// Annotations leave out each hint equal to what MCP says its absence means (`DEFAULT_HINTS`: readOnlyHint false,
// destructiveHint true, idempotentHint false, openWorldHint true), about 370 tokens a role, and keep every hint that
// differs: Claude Code and Mako (`ToolGrant.readOnlyTool`) read readOnlyHint for approvals.
const DEFAULTS = new Map([["readOnlyHint", false], ["destructiveHint", true], ["idempotentHint", false], ["openWorldHint", true]])
/** A role's annotations as listed, in UTF-8 bytes: about 3,150 today, 4,500 with the default hints. */
const ANNOTATIONS_CEILING = 3_400
for (const role of AGENT_TOOL_ROLES) {
  const { tools } = await makoToolList(role)
  const registered = await sdkAnnotations(role)
  for (const tool of tools) {
    const given = registered.get(tool.name) ?? {}
    const expected = Object.fromEntries(Object.entries(given).filter(([hint, value]) => DEFAULTS.get(hint) !== value))
    assert.deepEqual({ ...tool.annotations }, expected, `${role} ${tool.name} lists each hint that differs from its default, and only those`)
  }
  const readOnly = (names: Iterable<[string, ToolAnnotations | undefined]>) => [...names].filter(([, hints]) => hints?.readOnlyHint === true).map(([name]) => name).sort()
  assert.deepEqual(readOnly(tools.map((tool) => [tool.name, tool.annotations])), readOnly(registered), `${role}'s read-only tools still say so`)
  assert.ok(readOnly(registered).length > 10, `${role} has read-only tools to hold`)
  const bytes = tools.reduce((sum, tool) => sum + (tool.annotations ? Buffer.byteLength(JSON.stringify(tool.annotations)) : 0), 0)
  assert.ok(bytes <= ANNOTATIONS_CEILING, `${role}'s annotations are ${bytes} bytes, ceiling ${ANNOTATIONS_CEILING}: list only the hints that differ from their defaults`)
}

// An HTTP harness's every request builds a `mako` server (`startConversationMcp`). The agents and Thread tools' schemas,
// each converted from its host call's (3-8 ms a tool, 77-160 ms a request in all; `npm run bench:mako-mcp`), are built
// once and handed to every server after.
assert.deepEqual(AGENT_TOOLS.filter((tool) => agentToolSchema(tool) !== agentToolSchema(tool)).map((tool) => tool.mcp.name), [], "each agents tool's schema is built once (agentToolSchema)")
assert.deepEqual(THREAD_TOOLS.filter((tool) => threadToolSchema(tool) !== threadToolSchema(tool)).map((tool) => tool.mcp.name), [], "each Thread tool's schema is built once (threadToolSchema)")

if (process.argv.includes("--table")) {
  for (const role of AGENT_TOOL_ROLES) {
    const { total, instructions, tools } = measured[role]
    console.log(`\n### ${role}: ${Object.keys(tools).length} tools, ${total.tokens.toLocaleString("en")} tokens (${total.bytes.toLocaleString("en")} bytes) with instructions (${instructions.tokens})\n`)
    console.log("| tool | tokens | bytes |\n|---|---:|---:|")
    for (const [name, one] of Object.entries(tools).sort(([, a], [, b]) => b.tokens - a.tokens)) console.log(`| \`${name}\` | ${one.tokens} | ${one.bytes} |`)
  }
}

const over: string[] = []
for (const role of AGENT_TOOL_ROLES) {
  const { total, instructions, tools } = measured[role]
  if (total.tokens > ROLE_CEILING) over.push(`${role} total: ${total.tokens} tokens, ceiling ${ROLE_CEILING}`)
  if (instructions.tokens > INSTRUCTIONS_CEILING) over.push(`${role} instructions: ${instructions.tokens} tokens, ceiling ${INSTRUCTIONS_CEILING}`)
  for (const [name, one] of Object.entries(tools)) if (one.tokens > TOOL_CEILING) over.push(`${role} ${name}: ${one.tokens} tokens, ceiling ${TOOL_CEILING}`)
}
assert.deepEqual(over, [], `Mako's tool definitions grew past their ceilings. Shorten them:\n${over.join("\n")}`)
for (const role of AGENT_TOOL_ROLES) console.log(`${role}: ${Object.keys(measured[role].tools).length} tools, ${measured[role].total.tokens} tokens (ceiling ${ROLE_CEILING})`)

// mako-computer, every Thread's other server: its listing is compact as the mako server's is (`compactToolLists`, so
// none of what leaving out says: no `$schema`, default `execution`, safe-integer bound or default hint), and its first answer's
// documentation stays a page.
const computer = cost(JSON.stringify(COMPUTER_MANIFEST.tools))
const documentation = cost(controlReplDocumentation)
assert.doesNotMatch(JSON.stringify(COMPUTER_MANIFEST.tools), /"\$schema"|"taskSupport"|9007199254740991|"readOnlyHint":false|"destructiveHint":true/, "mako-computer is listed compact (node scripts/computer-manifest.mjs)")
assert.ok(computer.tokens <= COMPUTER_CEILING, `mako-computer's listing is ${computer.tokens} tokens, ceiling ${COMPUTER_CEILING}: shorten js's description`)
assert.ok(documentation.tokens <= COMPUTER_DOCUMENTATION_CEILING, `mako-computer's documentation is ${documentation.tokens} tokens, ceiling ${COMPUTER_DOCUMENTATION_CEILING}: move detail into a control.help topic`)
console.log(`mako-computer: ${COMPUTER_MANIFEST.tools.length} tools, ${computer.tokens} tokens (ceiling ${COMPUTER_CEILING}); first answer's documentation ${documentation.tokens} tokens (ceiling ${COMPUTER_DOCUMENTATION_CEILING})`)

// A harness that keeps only what fits its tool budget (agy, `toolBudget`) is listed each tool without its fields' words
// (`withoutFieldWords`): every role's whole listing, as agy keeps a tool (name, description, schema), fits with room for
// mako-computer, agy's own per-tool fields and some of the person's servers. Past it, agy drops the largest unnamed:
// agents_start first.
const budget = antigravityAcp.layer.toolBudget!.bytes
const LEAN_SHARE = 0.87
/**
 * What Mako's own servers may take of agy's budget with every tool a role has in every Thread, mako-computer and the
 * overflow tools' reserve, so at least 15% of it is left for the person's servers. The optional groups (simulators
 * where the project allows them, project mail where eligible, `automation_run` in a run) are on top of it, within the whole budget.
 */
const OWN_SHARE = 0.85
const pct = (bytes: number) => `${Math.round((1 - bytes / budget) * 1000) / 10}%`
const Json = z.json()
const Input = z.looseObject({ type: z.literal("object"), properties: z.record(z.string(), z.looseObject({})).optional() })
const optional = ["project_peers", "project_send", "project_inbox", "project_checkpoint", "automation_run", ...SIMULATOR_TOOLS.map((tool) => tool.mcp.name)]
// Before a turn, the registrars can lack a role. They then list the union of all roles, including agents_report and issue_link.
for (const role of [...AGENT_TOOL_ROLES, undefined]) {
  const label = role ?? "unclassified"
  const { tools } = await makoToolList(role, { fullAccess: true, inRun: true, simulators: true, mail: true, beforeTurn: role === undefined })
  const compact = tools.map((tool) => ({ ...tool, inputSchema: Input.parse(compactSchema(Json.parse(tool.inputSchema), true, false)) }))
  const names = new Set((role === undefined ? AGENT_TOOL_ROLES : [role]).flatMap((known) => Object.keys(measured[known].tools)))
  assert.deepEqual(compact.map((tool) => tool.name).sort(), [...names, ...optional].sort(), `${label}'s tools with optional groups`)
  const regular = compact.filter((tool) => names.has(tool.name))
  for (const name of ["pull_request_open", "pull_request_merge"]) {
    const tool = regular.find((each) => each.name === name)
    assert.match(JSON.stringify(tool?.inputSchema), /only when the person has chosen it/, `${name} keeps the condition for using the app`)
  }
  const description = (name: string) => regular.find((tool) => tool.name === name)?.description ?? ""
  if (role === undefined) {
    assert.match(description("pull_request_merge"), /^Call only when the user asks/, "before the turn, full access cannot yet be confirmed")
  }
  assert.match(description("thread_search"), /thread_read.*tree or project/i)
  assert.match(description("thread_read"), /thread project.*sessions.*next as cursor/i)
  assert.match(description("worktree_move"), /In this Thread's worktree already, it moves that worktree onto the new branch/)
  assert.match(description("agents_start"), /workspace\.base.*workspace\.branch/)
  assert.match(description("agents_read"), /omit view.*actions.*exact Thread ID/)
  assert.match(description("wait"), /Fin not at work is left out.*finished Fin.*agents_read/)
  assert.match(description("agents_settle"), /full access.*"land".*checks.*queue/, "the decision survives stripping field descriptions")
  if (role !== undefined) assert.match(description("pull_request_merge"), /this Thread is on full access/)
  assert.match(description("pull_request_status"), /finished jobs.*pass repository/)
  assert.match(description("pull_request_merge"), /queued.*nothing was queued.*uncertain/)
  const lean = listedBytes(regular)
  assert.ok(lean <= budget * LEAN_SHARE, `${label}'s lean listing is ${lean} bytes, over ${Math.round(LEAN_SHARE * 100)}% of agy's ${budget}: shorten the largest descriptions`)
  // clientKey keeps its field guidance and bounds, including the project mailbox's retry key.
  for (const tool of compact) {
    const schema = structuredClone(tool.inputSchema)
    if (tool.name === "project_send") {
      assert.deepEqual(schema.properties?.clientKey, { type: "string", minLength: 1, maxLength: 256 })
      delete schema.properties?.clientKey
    }
    const rest = JSON.stringify(schema)
    assert.doesNotMatch(rest, /"(maxLength|minLength|maximum|minimum|exclusiveMinimum|maxItems|minItems)"|"additionalProperties":false/, `${label}'s lean bounds for ${tool.name}`)
  }
  const always = lean + listedBytes(COMPUTER_MANIFEST.tools) + OVERFLOW_RESERVE
  assert.ok(always <= budget * OWN_SHARE, `${label}'s lean listing with mako-computer and more_tools comes to ${always} bytes, over ${Math.round(OWN_SHARE * 100)}% of agy's ${budget}: the person's servers lose their room`)
  // Count UTF-8 bytes exactly as fitTools does. Optional tools also compete with the two overflow tools.
  const own = listedBytes(compact) + listedBytes(COMPUTER_MANIFEST.tools) + OVERFLOW_RESERVE
  assert.ok(own <= budget, `${label}'s lean listing with optional tools, mako-computer and more_tools comes to ${own} bytes, past agy's ${budget}`)
  console.log(`${label} for agy: ${lean} bytes without field words, ${always} with mako-computer and more_tools (${pct(always)} left), ${own} with optional tools too (${pct(own)} left; budget ${budget})`)
}

// A bound left out of the lean listing is still the server's: a call past it is refused, saying which.
{
  const server = compactToolLists(new McpServer({ name: "mako", version: "test" }), { fieldWords: false })
  server.registerTool("bounded", { inputSchema: z.object({ name: z.string().min(1).max(3), count: z.int().positive().max(4).optional() }).strict() }, () => ({ content: [{ type: "text", text: "ok" }] }))
  const [serverEnd, clientEnd] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: "test", version: "1.0.0" })
  await Promise.all([server.connect(serverEnd), client.connect(clientEnd)])
  const [listed] = (await client.listTools()).tools
  assert.deepEqual(listed?.inputSchema, { type: "object", properties: { name: { type: "string" }, count: { type: "integer" } }, required: ["name"] }, "the lean listing says each field's type alone")
  for (const [args, said] of [[{ name: "four" }, /<=3 characters at name/], [{ name: "ok", count: 9 }, /<=4 at count/], [{ name: "ok", extra: 1 }, /Unrecognized key.*extra/]] as const) {
    const refused = await client.callTool({ name: "bounded", arguments: args })
    assert.ok(refused.isError && said.test(JSON.stringify(refused.content)), `${JSON.stringify(args)} is refused by name: ${JSON.stringify(refused.content)}`)
  }
  await client.close()
}
