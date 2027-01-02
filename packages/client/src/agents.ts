import { ReportActionTargetSchema, ReportDispositionSchema } from "@mako/host/contracts/report-actions"
import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { extname } from "node:path"
import { parseArgs } from "node:util"
import { heavy } from "@mako/host/base/heavy-packages"
import type { AgentCaller } from "@mako/host/contracts/agents"
import { AGENT_TOOLS, ORCHESTRATION_INSTRUCTIONS, WAIT_LIMIT_MS, type AgentToolDefinition } from "@mako/host/contracts/agent-tools"
import { WAIT_TOOL, type TurnWaitInput } from "@mako/host/contracts/thread-tools"
import { SESSION_VARIABLE } from "@mako/host/contracts/thread-identity"
import { accountHarness, AgentAnswerSchema, agentToolText, registerAgentTools, type AgentToolDoor } from "@mako/host/conversations/agent-tools"
import { heardToolCalls, type ToolCallTold, type ToolDoor } from "@mako/host/base/tool-refusals"
import { registerThreadTools, ThreadMoveAnswerSchema } from "@mako/host/conversations/thread-move-tool"
import { z } from "zod"
import { localHost, type HostTransport } from "./transport.js"

export const AGENTS_HELP = `  mako agents start <harness> --brief-file <f> [--account <name>] [--model <id>] [--reasoning <level>] [--fast|--standard] [--rule <n>] [--access <tier>]
                    [--worktree --branch <b> | --base <b>] [--title <words>] [--name <n>] [--key <k>]
                    [--wait [--timeout <ms>]] [--wake decisions|finish|never] [--thread <ref|id|fin>]…
                    [--touches <path>]… [--proceed <why>]
  mako agents move <fin|all> <harness> [--account <name>] [--model <id>] [--reasoning <level>] [--fast|--standard] [--key <k>]
  mako agents list [--tree] [--ended] [--since <mark>] [--json]
  mako agents list --shiver | --apexes | --threads [words]
  mako agents status [--detail]
  mako agents read <fin> [--transcript | --actions] [--report <id>] [--after-ask <id>] [--after-action <id>]
  mako agents report <status> <summary> [--question <q>] [--action <words> --follow-up <target-json>] [--supersedes <id>]… [--key <k>]
  mako agents settle <fin> --report <id> --version <n> --target <json> --disposition <json> [--key <k>]
  mako agents wait [fin…] [--timeout <ms>]
  mako agents send <fin> [words…] [--forward] [--thread <ref|id|fin>]… [--key <k>]
  mako agents stop <fin|all> [--reason <words>]
  mako agents link <harness> <session> [--pid <n>]
  mako mcp [--cwd <folder>]   the same operations and the Thread tools (thread, settings, automation, apex, wait, …) as an MCP server on stdio

  A brief file ending .json is a brief ({objective, doneWhen, boundaries, output}); any other is its objective.
  The caller is the Session ${SESSION_VARIABLE} names, as in a Mako Thread's shell: an Apex, and each Thread it starts
  one of its Fins, named by its name, fin:<name> or its Thread ID. --key repeats a start, report or message.
  --touches names a file or directory the Fin will edit, one each; a start that overlaps another Fin's is refused
  until it's sent there, started after it, or started anyway with --proceed and why.
  --wait holds for the Fin's result (at most ${WAIT_LIMIT_MS / 1000} s); past that, the result starts the caller's next turn.
  list --since takes the previous mark with the same flags. Open decisions stay visible.
  send --forward passes on the person's message the caller's turn answers; any words go beneath it.`

const BriefSchema = z.object({ objective: z.string(), doneWhen: z.array(z.string()).optional(), boundaries: z.array(z.string()).optional(), output: z.string().optional() }).strict()

/**
 * Who a command speaks for: the Session `MAKO_SESSION_ID` names. The transport sends `MAKO_SESSION_PROOF` beside it,
 * set with it on that Session's agent, and the host takes the Session as verified only with it: a claim without it
 * labels the call and does nothing only that Session's lead may (`LEAD_ONLY`).
 */
function caller(): AgentCaller {
  const session = process.env[SESSION_VARIABLE]
  return session ? { kind: "agent", session } : { kind: "person" }
}

/**
 * Tells the host how a call of the `mako` command went, the tool and why it failed only (`mako:tool-told`), so it counts
 * with the `mako` server's (`ToolRefusals`). Its own failure goes unsaid: it's a count, never the call's answer.
 */
export async function toldHost(transport: HostTransport, door: ToolDoor, tool: string, code: string | undefined): Promise<void> {
  const call: ToolCallTold = { door, tool, ...(code !== undefined && { code }) }
  await transport.call("mako:tool-told", [caller(), call]).catch(() => undefined)
}

function door(transport: HostTransport, cwd: string): AgentToolDoor {
  return { invoke: async (channel, args) => AgentAnswerSchema.parse(await transport.call(channel, args)), caller, filled: () => ({ cwd }) }
}

async function brief(path: string) {
  const text = await readFile(path, "utf8")
  return extname(path) === ".json" ? BriefSchema.parse(JSON.parse(text)) : { objective: text.trim() }
}

function tool(verb: AgentToolDefinition["verb"]): AgentToolDefinition {
  const found = AGENT_TOOLS.find((definition) => definition.verb === verb)
  if (!found) throw new Error(`No agents operation ${verb}`)
  return found
}

const OPTIONS = {
  cwd: { type: "string" },
  socket: { type: "string" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
  "brief-file": { type: "string" },
  account: { type: "string" },
  model: { type: "string" },
  reasoning: { type: "string" },
  fast: { type: "boolean" },
  standard: { type: "boolean" },
  rule: { type: "string" },
  access: { type: "string" },
  worktree: { type: "boolean" },
  branch: { type: "string" },
  base: { type: "string" },
  title: { type: "string" },
  name: { type: "string" },
  key: { type: "string" },
  tree: { type: "boolean" },
  since: { type: "string" },
  ended: { type: "boolean" },
  shiver: { type: "boolean" },
  // `--crew`, the flag's name before the Shiver: agents briefed by those builds still pass it.
  crew: { type: "boolean" },
  apexes: { type: "boolean" },
  transcript: { type: "boolean" },
  actions: { type: "boolean" },
  report: { type: "string" },
  "after-ask": { type: "string" },
  "after-action": { type: "string" },
  action: { type: "string" },
  "follow-up": { type: "string" },
  version: { type: "string" },
  target: { type: "string" },
  disposition: { type: "string" },
  supersedes: { type: "string", multiple: true },
  question: { type: "string" },
  wait: { type: "boolean" },
  wake: { type: "string" },
  timeout: { type: "string" },
  reason: { type: "string" },
  pid: { type: "string" },
  forward: { type: "boolean" },
  threads: { type: "boolean" },
  thread: { type: "string", multiple: true },
  touches: { type: "string", multiple: true },
  proceed: { type: "string" },
  detail: { type: "boolean" },
} as const
type Parsed = ReturnType<typeof parseArgs<{ args: string[]; allowPositionals: true; options: typeof OPTIONS }>>

/** The Threads a start or a message attaches, one `--thread` each. */
function attached({ thread }: Parsed["values"]): { context?: { thread: string }[] } {
  return thread?.length ? { context: thread.map((ref) => ({ thread: ref })) } : {}
}

/** One `mako agents <verb>`: its input from the arguments, the same host call the in-Thread tool makes. */
async function input(verb: string, { values, positionals }: Parsed, cwd: string): Promise<{ tool: AgentToolDefinition | typeof WAIT_TOOL; input: object }> {
  const [first, second, ...more] = positionals
  if ((values.since !== undefined || values.ended) && (verb !== "list" || values.threads || values.apexes || values.shiver || values.crew))
    throw new Error("--since and --ended apply to agents list with children or --tree")
  switch (verb) {
    case "start": {
      if (!first || !values["brief-file"]) throw new Error("agents start needs a harness and --brief-file")
      if ((values.branch || values.base) && !values.worktree) throw new Error("--branch and --base name its worktree: add --worktree")
      if (values.branch && values.base) throw new Error("--branch or --base, not both")
      if (values.timeout && !values.wait) throw new Error("--timeout is how long --wait holds: add --wait")
      if (values.fast && values.standard) throw new Error("--fast or --standard, not both")
      return {
        tool: tool("start"),
        input: {
          harness: accountHarness(first, values.account),
          brief: await brief(values["brief-file"]),
          cwd,
          clientKey: values.key ?? randomUUID(),
          ...(values.account !== undefined && { account: values.account }),
          ...(values.model && { model: values.model }),
          ...(values.reasoning && { reasoning: values.reasoning }),
          ...((values.fast || values.standard) && { fast: Boolean(values.fast) }),
          ...(values.rule && { rule: Number(values.rule) }),
          ...(values.access && { access: values.access }),
          ...(values.worktree && { workspace: { ...(values.branch && { branch: values.branch }), ...(values.base && { base: values.base }) } }),
          ...(values.title && { title: values.title }),
          ...(values.name && { name: values.name }),
          ...(values.wait && { mode: "wait" }),
          ...(values.wake && { wake: values.wake }),
          ...(values.timeout && { timeoutMs: Number(values.timeout) }),
          ...(values.touches?.length && { touches: values.touches }),
          ...(values.proceed !== undefined && { proceed: values.proceed }),
          ...attached(values),
        },
      }
    }
    case "move": {
      if (!first || !second) throw new Error("agents move needs a Fin, or all, and a harness")
      if (values.fast && values.standard) throw new Error("--fast or --standard, not both")
      return {
        tool: tool("move"),
        input: {
          ...(first === "all" ? { all: true } : { child: first }),
          harness: accountHarness(second, values.account),
          clientKey: values.key ?? randomUUID(),
          ...(values.account !== undefined && { account: values.account }),
          ...(values.model && { model: values.model }),
          ...(values.reasoning && { reasoning: values.reasoning }),
          ...((values.fast || values.standard) && { fast: Boolean(values.fast) }),
        },
      }
    }
    case "list":
      return { tool: tool("list"), input: values.threads ? { scope: "threads", ...(positionals.length && { query: positionals.join(" ") }) } : values.apexes ? { scope: "apexes" } : values.shiver || values.crew ? { scope: "shiver" } : {
        ...(values.tree && { scope: "tree" }),
        ...(values.ended && { ended: true }),
        ...(values.since !== undefined && { since: values.since }),
      } }
    case "status":
      return { tool: tool("status"), input: values.detail ? { detail: true } : {} }
    case "read":
      if (!first) throw new Error("agents read needs a Fin")
      return { tool: tool("read"), input: { child: first, ...(values.transcript && { view: "transcript" }), ...(values.actions && { view: "actions" }), ...(values.report !== undefined && { report: values.report }), ...(values["after-ask"] !== undefined && { afterAsk: values["after-ask"] }), ...(values["after-action"] !== undefined && { afterAction: values["after-action"] }) } }
    case "report":
      if (!first || !second) throw new Error("agents report needs a status and a summary")
      return {
        tool: tool("report"),
        input: { status: first, summary: [second, ...more].join(" "), clientKey: values.key ?? randomUUID(), ...(values.question && { question: values.question }), ...(values.action && { action: values.action }), ...(values["follow-up"] !== undefined && { followUp: ReportActionTargetSchema.parse(JSON.parse(values["follow-up"])) }), ...(values.supersedes?.length && { supersedes: values.supersedes }) },
      }
    case "settle":
      if (!first || !values.report || !values.version || !values.target || !values.disposition)
        throw new Error("agents settle needs a Fin, --report, --version, --target JSON and --disposition JSON")
      return { tool: tool("settle"), input: { to: first, report: values.report, version: Number(values.version), target: ReportActionTargetSchema.parse(JSON.parse(values.target)), disposition: ReportDispositionSchema.parse(JSON.parse(values.disposition)), clientKey: values.key ?? randomUUID() } }
    case "wait":
      return {
        tool: WAIT_TOOL,
        input: {
          action: "hold",
          ...(positionals.length && { on: positionals.map(fin => ({ fin })) }),
          ...(values.timeout && { seconds: Number(values.timeout) / 1000 }),
        } satisfies TurnWaitInput,
      }
    case "send": {
      const words = [second, ...more].filter(Boolean).join(" ")
      if (!first || (!words && !values.forward)) throw new Error("agents send needs a Fin and words, or --forward")
      return {
        tool: tool("send"),
        input: { to: first, clientKey: values.key ?? randomUUID(), ...(values.forward && { forward: true }), ...(words && { text: words }), ...attached(values) },
      }
    }
    case "stop":
      if (!first) throw new Error("agents stop needs a Fin, or all")
      return { tool: tool("stop"), input: { child: first, ...(values.reason && { reason: values.reason }) } }
    case "link":
      if (!first || !second) throw new Error("agents link needs a harness and a session")
      return { tool: tool("link"), input: { harness: first, session: second, ...(values.pid && { pid: Number(values.pid) }) } }
    default:
      throw new Error(`no agents command ${verb}; mako --help lists them`)
  }
}

/**
 * `mako agents <verb>` and `mako mcp`, on this computer's host: parsed apart
 * from the conversation commands, whose options they don't share. A refusal
 * exits 1, as an answer that isn't the one asked for.
 */
export async function agentsMain(argv: string[]): Promise<void> {
  const parsed = parseArgs({ args: argv, allowPositionals: true, options: OPTIONS })
  const [command, verb, ...rest] = parsed.positionals
  if (parsed.values.help) return void process.stdout.write(`${AGENTS_HELP}\n`)
  const transport = localHost(parsed.values.socket ? { socket: parsed.values.socket } : {})
  const cwd = parsed.values.cwd ?? process.cwd()
  try {
    if (command === "mcp") return await serveAgentsMcp(transport, cwd)
    const named = verb === "wait" ? WAIT_TOOL.mcp.name : AGENT_TOOLS.find((definition) => definition.verb === verb)?.mcp.name ?? "agents"
    let call: Awaited<ReturnType<typeof input>>
    try {
      if (!verb) throw new Error("agents needs a command: start, move, list, read, report, settle, wait, send, stop or link")
      call = await input(verb, { ...parsed, positionals: rest }, cwd)
    } catch (error) {
      await toldHost(transport, "cli", named, "usage")
      throw error
    }
    const result = AgentAnswerSchema.parse(await transport.call(call.tool.channel, [caller(), call.input]))
    process.stdout.write(`${parsed.values.json ? JSON.stringify(result) : agentToolText(result, call.tool.mcp.name)}\n`)
    if (result.refused !== undefined) process.exitCode = 1
    await toldHost(transport, "cli", named, result.refused)
  } finally {
    transport.close()
  }
}

/** Every agents operation as an MCP server on stdio, until its client closes stdin. */
async function serveAgentsMcp(transport: HostTransport, cwd: string): Promise<void> {
  const { McpServer, StdioServerTransport } = await heavy.mcpStdio.load("mako mcp")
  const server = new McpServer({ name: "mako", version: "1.0.0" }, { instructions: ORCHESTRATION_INSTRUCTIONS })
  heardToolCalls(server, (tool, code) => void toldHost(transport, "mcp", tool, code))
  registerAgentTools(server, door(transport, cwd))
  registerThreadTools(server, { invoke: async (channel, args) => ThreadMoveAnswerSchema.parse(await transport.call(channel, args)), caller })
  const ended = new Promise<void>((resolve) => process.stdin.once("end", resolve))
  await server.connect(new StdioServerTransport())
  await ended
  await server.close()
}
