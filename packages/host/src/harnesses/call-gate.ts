import { z } from "zod"
import type { McpServer } from "@agentclientprotocol/sdk"
import { agyMcpName, VOCABULARIES, type NativeTool } from "@mako/sessions/harnesses"
import { AskedCallSchema, asksNobody } from "../contracts/apexes.js"
import { MAKO_THREAD_SERVER } from "../contracts/mcp-reach.js"
import type { BuildGate } from "../contracts/build-gate.js"
import { hostLog } from "../base/host-log.js"
import type { WriteHolds } from "./write-holds.js"
import { readOnlyCommand } from "../attribution/index.js"
import type { JsonObject, JsonValue } from "../contracts/json.js"
import type { CallNotes } from "./call-notes.js"
import { mcpToolName, routeNativeTool, routeShellCall, type CallRoute, type CallThread } from "../contracts/native-calls.js"
import { deliveredRoute, type LaunchCalls } from "./tool-delivery.js"
import { messageRefusal, nativeMessage, nativeSpawn, scheduleRefusal, SpawnArguments, spawnRefusal, type NativeSpawnTools } from "../contracts/native-routing.js"

/**
 * One tool call as a harness's command hook posts it to the conversation
 * server (`/calls/<pre|post>`): Claude Code's hook event, which Devin and
 * Codex share.
 */
export const HookCall = z.lazy(() => z.object({
  tool_name: z.string().optional(),
  tool_input: z.object({ command: z.union([z.string(), z.array(z.string())]).optional(), workdir: z.string().optional() }).loose().optional(),
  cwd: z.string().optional(),
}).loose())
export type HookCall = z.infer<typeof HookCall>

/** The gate receives every kind of tool. An MCP tool's command field can be data, even a read-only example. */
const SHELL_TOOLS = new Set(VOCABULARIES.flatMap(({ tools }) =>
  Object.entries<NativeTool>(tools).flatMap(([name, tool]) => tool.kind === "shell" ? [name, ...tool.aliases ?? []] : [])
))

function shellCommand(call: HookCall | undefined): string | string[] | undefined {
  return call?.tool_name && SHELL_TOOLS.has(call.tool_name) ? call.tool_input?.command : undefined
}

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
  const command = shellCommand(call)
  return !(command && readOnlyCommand(Array.isArray(command) ? command.join(" ") : command))
}

/** Whether a gate's answer refuses the call, which then never runs. */
export function gateDenies(answer: JsonObject): boolean {
  return answer.decision === "block"
}

/**
 * A hooked call's answer, given once its turn lets it go: a call that runs and may write waits for the turn's
 * checkpoint to hold the workspace (`WriteHolds`), at most `CALL_GATE_HOLD_MS`; one that only reads waits too where the
 * launch holds every tool (`WriteHolds.beforeTool`). A refused call and one after the tool ran (`post`) are answered
 * at once.
 */
export async function heldAnswer(holds: Pick<WriteHolds, "beforeWrite" | "beforeTool">, event: "pre" | "post" | "before", call: HookCall | undefined, answer: JsonObject, binding: string): Promise<JsonObject> {
  if (event === "post" || gateDenies(answer)) return answer
  if (hookMayWrite(call)) await holds.beforeWrite(binding, undefined, CALL_GATE_HOLD_MS)
  else await holds.beforeTool(binding, undefined, CALL_GATE_HOLD_MS)
  return answer
}

/** A hooked shell call's line; undefined for any other tool. */
function hookShellLine(call: HookCall | undefined): string | undefined {
  const input = shellCommand(call)
  // Preserve argv boundaries so only the shell parser interprets a shell's -c. Git and rg have their own -c.
  return Array.isArray(input) ? input.map((word) => `'${word.replaceAll("'", "'\\''")}'`).join(" ") : input || undefined
}

/** The build lane at a gate (`BuildGate`), and how long the hook that posted lets a build wait there. */
export interface GateBuilds {
  gate: BuildGate
  waitMs: number
}

/**
 * Before a hooked shell call that goes runs: it waits for room on the machine (`BuildGate.enter`), within what its hook
 * allows, and is refused where there's none. After one ran: a build's slot frees. Any other call passes as it came.
 */
export async function gateBuild(builds: GateBuilds | undefined, event: "pre" | "post" | "before", call: HookCall | undefined, answer: JsonObject, conversation: string): Promise<JsonObject> {
  const line = builds && hookShellLine(call)
  if (!builds || !line) return answer
  if (event === "post") builds.gate.ended(conversation, line)
  else if (!gateDenies(answer)) {
    const pass = await builds.gate.enter(conversation, line, builds.waitMs)
    if (pass.kind === "refused") return gateRefusal(pass.reason)
  }
  return answer
}

/** A hooked call's route: a shell tool by its command, an MCP tool (`mcp__<server>__<tool>`) by its server. */
function hookRoute(call: HookCall, thread: CallThread, spawns?: NativeSpawnTools): CallRoute {
  const command = hookShellLine(call)
  if (command) {
    const cwd = call.tool_input?.workdir ?? call.cwd ?? thread.folder
    // Words given apart were joined here, quoted for `sh`; a line is the harness's own shell's.
    return routeShellCall(thread, { command, background: call.tool_input?.background === true, ...cwd && { cwd }, ...Array.isArray(call.tool_input?.command) && { shell: "posix" as const } })
  }
  if (call.tool_name && spawns?.computer?.includes(call.tool_name))
    return routeNativeTool(thread, { tool: call.tool_name, computer: true })
  const mcp = mcpToolName(call.tool_name ?? "")
  return mcp ? routeNativeTool(thread, { tool: call.tool_name!, server: mcp.server }) : { kind: "allow" }
}

/** A refusal as every hook's answer spells one: `decision: "block"` and PreToolUse's `permissionDecision`. */
export function gateRefusal(reason: string): JsonObject {
  return { decision: "block", reason, hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } }
}

/**
 * The refusal of a call of one of the harness's tools that start an agent (`spawns`, its `nativeRouting`'s), before it
 * runs, or undefined for any other call. Every spawn is refused: a Thread whose hooks post here has `agents_start`.
 * So is a message to one of its own agents (`spawns.messages`), which can't be there, naming `agents_send`.
 */
export function spawnGateRefusal(spawns: NativeSpawnTools | undefined, tool: string | undefined, input: JsonObject, conversation: string, agent?: string): string | undefined {
  if (spawns?.messages && tool && nativeMessage(spawns, tool)) {
    hostLog("routing", "native message denied", { tool, conversation, ...agent && { agent } })
    return messageRefusal(spawns.messages.send)
  }
  const schedule = spawns && tool && scheduleRefusal(spawns, tool, input)
  if (schedule) return schedule
  const spawn = spawns && tool ? nativeSpawn(spawns, tool, input) : undefined
  if (!spawn) return undefined
  hostLog("routing", "native spawn denied", { tool: spawn.tool, conversation, ...agent && { agent } })
  return spawnRefusal(spawn)
}

/**
 * What the hook prints for one call: a deny before it runs, a note after it
 * ran (or before it, for `before`), or nothing. A deny carries both spellings
 * a hook may answer with (`decision: "block"` and PreToolUse's
 * `permissionDecision`), so one answer serves every harness that reads either.
 * With `notes`, a rule's note is given once per conversation; a deny always.
 * With `spawns`, the harness's tools that start an agent (its `nativeRouting`'s, where it decides each call) are
 * refused before they run.
 */
export function callGateAnswer(event: "pre" | "post" | "before", call: HookCall | undefined, thread: LaunchCalls, conversation: string, notes?: CallNotes, spawns?: NativeSpawnTools): JsonObject {
  if (!call) return {}
  const spawned = event === "post" ? undefined : spawnGateRefusal(spawns, call.tool_name, SpawnArguments.parse(call.tool_input), conversation)
  if (spawned) return gateRefusal(thread.limit ?? spawned)
  // An Apex's own bookkeeping and a tree's talk within itself through Mako's tools ask nobody, whatever the access (`asksNobody`).
  const mako = mcpToolName(call.tool_name ?? "")
  if (!thread.limit && event !== "post" && mako?.server === MAKO_THREAD_SERVER && asksNobody(mako.tool, AskedCallSchema.catch({}).parse(call.tool_input), thread.startRetries)) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" } }
  const route = deliveredRoute(thread, hookRoute(call, thread, spawns))
  if (route.kind === "deny" && event !== "post") {
    hostLog("routing", "native call denied", { tool: call.tool_name, conversation, family: route.family, rule: route.rule })
    return gateRefusal(route.message)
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
const NamedHookRun = z.lazy(() => z.object({
  hookEventName: z.string(),
  conversationId: z.string().optional(),
  rootConversationId: z.string().optional(),
  cwd: z.string().optional(),
  toolCall: z.object({ name: z.string(), args: z.object({ CommandLine: z.string().optional(), Cwd: z.string().optional() }).loose().optional() }).optional(),
  terminationReason: z.string().optional(),
  fullyIdle: z.boolean().optional(),
  continuationActive: z.boolean().optional(),
}).loose())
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
  private readonly reminders = new Map<string, string>()
  private readonly limit: number

  constructor(limit = 1_024) {
    this.limit = limit
  }

  // Only the offer identity survives between events. Read the file at injection, after any edits.
  offer(agent: string, key: string): void {
    this.reminders.delete(agent)
    this.reminders.set(agent, key)
    if (this.reminders.size > this.limit) this.reminders.delete(this.reminders.keys().next().value!)
  }

  claim(agent: string, key: string): boolean {
    if (this.reminders.get(agent) !== key) return false
    return this.reminders.delete(agent)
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

interface NamedHookContext {
  thread: LaunchCalls
  conversation: string
  binding: string
  notes: CallNotes
  pending: PendingNotes
  holds: Pick<WriteHolds, "beforeWrite" | "beforeTool">
  /** The words that send a Fin back to report before its turn ends (`Agents.finStop`), or undefined to let it end. */
  finStop?: () => string | undefined
  /** What a Thread whose context was just compacted hears of its notes, once (`Agents.keptNotes`). */
  keptNotes?: { key: string; take(): string | undefined }
  /** The harness's tools that can start agents, as its `nativeRouting` declares them, each refused; without it they go. */
  spawns?: NativeSpawnTools
  /** The build lane, where builds wait for room before they run (`gateBuild`); without it they go at once. */
  builds?: GateBuilds
}

/**
 * What a hook that names its event prints, in agy's words, or undefined for nothing, which leaves the call to agy's own
 * permissions and lets its turn end (`{}` would deny the call). Before a call: the routing's refusal as
 * `{decision: "deny", reason}` (a native spawn's too, naming `agents_start`), else, for a call that may write, nothing until the turn's checkpoint holds the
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
      const spawned = spawnGateRefusal(context.spawns, run.toolCall?.name, SpawnArguments.parse(run.toolCall?.args), context.conversation, run.conversationId)
      if (spawned) return { decision: "deny", reason: context.thread.limit ?? spawned }
      const call = namedHookCall(run)
      const answer = await gateBuild(context.builds, "pre", call, callGateAnswer("pre", call, context.thread, context.conversation, context.notes), context.conversation)
      if (gateDenies(answer)) return { decision: "deny", reason: Refusal.safeParse(answer).data?.reason ?? "Mako's routing refused this call." }
      await heldAnswer(context.holds, "pre", call, answer, context.binding)
      return undefined
    }
    case "PostToolUse": {
      const call = namedHookCall(run)
      const answer = callGateAnswer("post", call, context.thread, context.conversation, context.notes)
      await gateBuild(context.builds, "post", call, answer, context.conversation)
      const note = Note.safeParse(answer).data
      if (note) context.pending.add(agent, note.hookSpecificOutput.additionalContext)
      if (context.keptNotes && (run.rootConversationId === undefined || run.rootConversationId === run.conversationId))
        context.pending.offer(agent, context.keptNotes.key)
      return undefined
    }
    case "PostInvocation": {
      const notes = context.pending.take(agent)
      if (context.keptNotes && context.pending.claim(agent, context.keptNotes.key)) {
        const words = context.keptNotes.take()
        if (words) notes.push(words)
      }
      return notes.length ? { injectSteps: notes.map((text) => ({ systemMessage: { systemMessage: text } })) } : undefined
    }
    case "Stop": {
      // A subagent's loop ending isn't the turn's; nor is one cancelled, failed or cut short, or one with work still running.
      const main = run.rootConversationId === undefined || run.rootConversationId === run.conversationId
      if (!main || run.terminationReason !== "NO_TOOL_CALL" || run.fullyIdle === false || run.continuationActive === true) return undefined
      const reason = context.finStop?.()
      return reason ? { decision: "continue", reason: context.thread.limit ?? reason } : undefined
    }
    default:
      return undefined
  }
}

/**
 * What the conversation server answers one hook's post with (`/calls/<event>`), for the host and for a check that
 * stands in for it alike: a hook that names its event by `namedHookAnswer`, any other by `callGateAnswer`, a build
 * held for its slot (`gateBuild`), and a call that goes and may write held for its turn's checkpoint (`heldAnswer`).
 */
export async function conversationGateAnswer(event: "pre" | "post" | "before" | "hook", body: JsonValue, context: NamedHookContext): Promise<JsonObject | undefined> {
  if (event === "hook") return namedHookAnswer(body, context)
  const call = HookCall.safeParse(body).data
  // A build waits for its slot first, so the checkpoint that follows holds the workspace as it runs.
  const answer = await gateBuild(context.builds, event, call, callGateAnswer(event, call, context.thread, context.conversation, context.notes, context.spawns), context.conversation)
  return heldAnswer(context.holds, event, call, withKeptNotes(event, answer, context.keptNotes), context.binding)
}

/** The answer to a call that goes, with what the Thread has to hear of its notes: only where a hook's words reach the model. */
function withKeptNotes(event: "pre" | "post" | "before", answer: JsonObject, keptNotes: NamedHookContext["keptNotes"]): JsonObject {
  if (event === "pre" || gateDenies(answer)) return answer
  const kept = keptNotes?.take()
  if (!kept) return answer
  const said = Note.safeParse(answer).data?.hookSpecificOutput.additionalContext
  return { ...answer, hookSpecificOutput: { hookEventName: event === "before" ? "PreToolUse" : "PostToolUse", ...HookOutput.parse(answer.hookSpecificOutput), additionalContext: said ? `${said}\n\n${kept}` : kept } }
}

const HookOutput = z.lazy(() => z.object({}).loose().catch({}))
const Note = z.lazy(() => z.object({ hookSpecificOutput: z.object({ additionalContext: z.string() }) }))
const Refusal = z.lazy(() => z.object({ reason: z.string() }))
