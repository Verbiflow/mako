import { z } from "zod"
import type { McpServer } from "@agentclientprotocol/sdk"
import { agyMcpName } from "@mako/sessions/harnesses"
import { AskedCallSchema, asksNobody } from "../contracts/apexes.js"
import { MAKO_THREAD_SERVER } from "../contracts/mcp-reach.js"
import { hostLog } from "../base/host-log.js"
import type { WriteHolds } from "./write-holds.js"
import { readOnlyCommand } from "../attribution/index.js"
import type { JsonObject, JsonValue } from "../contracts/json.js"
import type { CallNotes } from "./call-notes.js"
import { mcpToolName, routeNativeTool, routeShellCall, scriptFlag, type CallRoute, type CallThread } from "../contracts/native-calls.js"
import { routeNativeSpawn, type NativeSpawn, type RoutedThread } from "../contracts/native-routing.js"

/** A shell tool's command as one line: argv (`["bash", "-lc", "…"]`) reads as its script. */
const CommandLine = z.union([
  z.string(),
  z.array(z.string()).transform((argv) => {
    const script = argv.findIndex(scriptFlag)
    return script >= 0 && argv[script + 1] !== undefined ? argv[script + 1]! : argv.join(" ")
  }),
])

/**
 * One tool call as a harness's command hook posts it to the conversation
 * server (`/calls/<pre|post>`): Claude Code's hook event, which Devin and
 * Codex share.
 */
export const HookCall = z.lazy(() => z.object({
  tool_name: z.string().optional(),
  tool_input: z.object({ command: CommandLine.optional(), workdir: z.string().optional() }).loose().optional(),
  cwd: z.string().optional(),
}).loose())
export type HookCall = z.infer<typeof HookCall>

/**
 * How long a command hook's call may wait on Mako for a turn's checkpoint: under the 8 s each hook gives up after
 * (Codex's and Devin's `curl -m 8`, OpenCode's plugin's `AbortSignal.timeout(8000)`), so Mako lets it go first and
 * knows it went (`WriteHolds.beforeWrite`'s `withinMs`).
 */
export const CALL_GATE_HOLD_MS = 6_000

/** The tools hooks post that only read, across the harnesses whose hooks post here; any other may write. */
const READ_ONLY_TOOLS = new Set(["Read", "Glob", "Grep", "LS", "read", "glob", "grep", "list", "webfetch", "websearch", "codesearch", "todoread", "todowrite"])

/**
 * Whether a hooked call may change the workspace, so a turn's checkpoint holds it: any tool but one that only reads,
 * and a shell command but one the attribution journal reads as only reading (`ls`, `git status`), which goes at once.
 */
export function hookMayWrite(call: HookCall | undefined): boolean {
  if (READ_ONLY_TOOLS.has(call?.tool_name ?? "")) return false
  const command = call?.tool_input?.command
  return !(command && readOnlyCommand(command))
}

/** Whether a gate's answer refuses the call, which then never runs. */
export function gateDenies(answer: JsonObject): boolean {
  return answer.decision === "block"
}

/**
 * A hooked call's answer, given once its turn lets it go: a call that runs and may write waits for the turn's
 * checkpoint to hold the workspace (`WriteHolds`), at most `CALL_GATE_HOLD_MS`; a refused call, one after the tool
 * ran (`post`) and one that only reads are answered at once.
 */
export async function heldAnswer(holds: Pick<WriteHolds, "beforeWrite">, event: "pre" | "post" | "before", call: HookCall | undefined, answer: JsonObject, binding: string): Promise<JsonObject> {
  if (event !== "post" && !gateDenies(answer) && hookMayWrite(call)) await holds.beforeWrite(binding, undefined, CALL_GATE_HOLD_MS)
  return answer
}

/** A hooked call's route: a shell tool by its command, an MCP tool (`mcp__<server>__<tool>`) by its server. */
function hookRoute(call: HookCall, thread: CallThread): CallRoute {
  const command = call.tool_input?.command
  if (command) {
    const cwd = call.tool_input?.workdir ?? call.cwd ?? thread.folder
    return routeShellCall(thread, { command, ...cwd && { cwd } })
  }
  const mcp = mcpToolName(call.tool_name ?? "")
  return mcp ? routeNativeTool(thread, { tool: call.tool_name!, server: mcp.server }) : { kind: "allow" }
}

/**
 * What the hook prints for one call: a deny before it runs, a note after it
 * ran (or before it, for `before`), or nothing. A deny carries both spellings
 * a hook may answer with (`decision: "block"` and PreToolUse's
 * `permissionDecision`), so one answer serves every harness that reads either.
 * With `notes`, a rule's note is given once per conversation; a deny always.
 */
export function callGateAnswer(event: "pre" | "post" | "before", call: HookCall | undefined, thread: CallThread, conversation: string, notes?: CallNotes): JsonObject {
  if (!call) return {}
  // An Apex's own bookkeeping and a tree's talk within itself through Mako's tools ask nobody, whatever the access (`asksNobody`).
  const mako = mcpToolName(call.tool_name ?? "")
  if (event !== "post" && mako?.server === MAKO_THREAD_SERVER && asksNobody(mako.tool, AskedCallSchema.catch({}).parse(call.tool_input), thread.startRetries)) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" } }
  const route = hookRoute(call, thread)
  if (route.kind === "deny" && event !== "post") {
    hostLog("routing", "native call denied", { tool: call.tool_name, conversation, family: route.family, rule: route.rule })
    return { decision: "block", reason: route.message, hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: route.message } }
  }
  if (route.kind === "warn" && event !== "pre") {
    const noted = !notes || notes.first(conversation, route.rule)
    hostLog("routing", "native call warned", { tool: call.tool_name, conversation, family: route.family, rule: route.rule, noted })
    if (!noted) return {}
    return { hookSpecificOutput: { hookEventName: event === "before" ? "PreToolUse" : "PostToolUse", additionalContext: route.message } }
  }
  return {}
}

/**
 * Where a launch's command hooks post: the `mako` server's own address with `/calls` in place of `/mako`, and the
 * grant it's served with. Absent when the launch has no `mako` server.
 */
export function conversationCallGate(servers: readonly McpServer[]): { url: string; authorization: string } | undefined {
  for (const server of servers) {
    if (!("type" in server) || server.type !== "http" || server.name !== MAKO_THREAD_SERVER) continue
    const authorization = server.headers.find(({ name }) => name.toLowerCase() === "authorization")?.value
    const url = new URL(server.url)
    url.pathname = url.pathname.replace(/\/mako$/, "/calls")
    url.search = ""
    if (authorization) return { url: url.toString(), authorization }
  }
  return undefined
}

/**
 * One run of a hook that names its own event, as agy (1.5.22) sends each to the one command its `hooks.json` runs
 * for every event (`/calls/hook`): the event, the agent's conversation (a subagent's own, under its root's), the call
 * for a tool event, and for its Stop why its loop ended and whether background work still runs.
 */
const NamedHookRun = z.object({
  hookEventName: z.string(),
  conversationId: z.string().optional(),
  rootConversationId: z.string().optional(),
  cwd: z.string().optional(),
  toolCall: z.object({ name: z.string(), args: z.object({ CommandLine: z.string().optional(), Cwd: z.string().optional() }).loose().optional() }).optional(),
  terminationReason: z.string().optional(),
  fullyIdle: z.boolean().optional(),
  continuationActive: z.boolean().optional(),
}).loose()
type NamedHookRun = z.infer<typeof NamedHookRun>

/** The call as the gate reads one (`HookCall`): an MCP tool by Mako's name for it, the shell's line and folder. */
function namedHookCall(run: NamedHookRun): HookCall | undefined {
  if (!run.toolCall) return undefined
  const command = run.toolCall.args?.CommandLine
  const workdir = run.toolCall.args?.Cwd
  return { tool_name: agyMcpName(run.toolCall.name), tool_input: { ...command && { command }, ...workdir && { workdir } }, ...run.cwd && { cwd: run.cwd } }
}

/**
 * Routing notes waiting for the model's next request, for a harness whose model hears a note from a hook only there
 * (agy's PostInvocation): kept per agent, a subagent's apart from its parent's. One per host. Bounded: past `limit`
 * agents the oldest is dropped.
 */
export class PendingNotes {
  private readonly notes = new Map<string, string[]>()
  private readonly limit: number

  constructor(limit = 1_024) {
    this.limit = limit
  }

  add(agent: string, text: string): void {
    const notes = this.notes.get(agent) ?? []
    if (!notes.includes(text)) notes.push(text)
    this.notes.delete(agent)
    this.notes.set(agent, notes)
    if (this.notes.size > this.limit) this.notes.delete(this.notes.keys().next().value!)
  }

  take(agent: string): string[] {
    const notes = this.notes.get(agent) ?? []
    this.notes.delete(agent)
    return notes
  }
}

export interface NamedHookContext {
  thread: CallThread
  conversation: string
  binding: string
  notes: CallNotes
  pending: PendingNotes
  holds: Pick<WriteHolds, "beforeWrite">
  /** The words that send a Fin back to report before its turn ends (`Agents.finStop`), or undefined to let it end. */
  finStop?: () => string | undefined
  /** The Thread as native routing reads it, at each spawn (`routeNativeSpawn`); without it the harness's spawns go. */
  routing?: () => RoutedThread
}

/**
 * agy's spawn tool, as its hook names it, and Mako's `agents_start` as agy names an MCP tool. `invoke_subagent` holds
 * its turn until the subagent reports (the `subagent` and `subagent-wake` pairs, 1.5.22), so it's an ordinary spawn: an
 * Apex's is refused, an ordinary Thread's goes.
 */
export const AGY_SPAWN: NativeSpawn = { tool: "invoke_subagent", start: `mcp_${MAKO_THREAD_SERVER}_agents_start` }

/**
 * What a hook that names its event prints, in agy's words, or undefined for nothing, which leaves the call to agy's own
 * permissions and lets its turn end (`{}` would deny the call). Before a call: the routing's refusal as
 * `{decision: "deny", reason}` (an Apex's `invoke_subagent` too, naming `agents_start`), else, for a call that may write, nothing until the turn's checkpoint holds the
 * workspace (`heldAnswer`). After a shell or MCP call: its routing note, kept for the model's next request, which
 * PostInvocation adds as a system message. As the main agent's loop ends of itself with nothing running in the
 * background: the Fin's ask to report, `{decision: "continue", reason}`, once a turn (`Agents.finStop`).
 */
export async function namedHookAnswer(body: JsonValue, context: NamedHookContext): Promise<JsonObject | undefined> {
  const run = NamedHookRun.safeParse(body).data
  if (!run) return undefined
  const agent = `${context.conversation}/${run.conversationId ?? ""}`
  switch (run.hookEventName) {
    case "PreToolUse": {
      if (run.toolCall?.name === AGY_SPAWN.tool && context.routing) {
        const route = routeNativeSpawn(context.routing(), AGY_SPAWN)
        if (route.kind === "deny") {
          hostLog("routing", "native spawn denied", { tool: AGY_SPAWN.tool, conversation: context.conversation })
          return { decision: "deny", reason: route.message }
        }
      }
      const call = namedHookCall(run)
      const answer = callGateAnswer("pre", call, context.thread, context.conversation, context.notes)
      if (gateDenies(answer)) return { decision: "deny", reason: Refusal.safeParse(answer).data?.reason ?? "Mako's routing refused this call." }
      await heldAnswer(context.holds, "pre", call, answer, context.binding)
      return undefined
    }
    case "PostToolUse": {
      const note = Note.safeParse(callGateAnswer("post", namedHookCall(run), context.thread, context.conversation, context.notes)).data
      if (note) context.pending.add(agent, note.hookSpecificOutput.additionalContext)
      return undefined
    }
    case "PostInvocation": {
      const notes = context.pending.take(agent)
      return notes.length ? { injectSteps: notes.map((text) => ({ systemMessage: { systemMessage: text } })) } : undefined
    }
    case "Stop": {
      // A subagent's loop ending isn't the turn's; nor is one cancelled, failed or cut short, or one with work still running.
      const main = run.rootConversationId === undefined || run.rootConversationId === run.conversationId
      if (!main || run.terminationReason !== "NO_TOOL_CALL" || run.fullyIdle === false || run.continuationActive === true) return undefined
      const reason = context.finStop?.()
      return reason ? { decision: "continue", reason } : undefined
    }
    default:
      return undefined
  }
}

const Note = z.object({ hookSpecificOutput: z.object({ additionalContext: z.string() }) })
const Refusal = z.object({ reason: z.string() })
