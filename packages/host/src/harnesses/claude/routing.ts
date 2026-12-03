import { z } from "zod"
import type { AgentDefinition, HookCallback, PreToolUseHookInput, SyncHookJSONOutput } from "@anthropic-ai/claude-agent-sdk"
import { FIN_SUBAGENT } from "../../contracts/primer.js"
import { hostLog } from "../../base/host-log.js"
import { MAKO_THREAD_SERVER } from "../../contracts/mcp-reach.js"
import { NATIVE_CHILD_INSTRUCTIONS, nativeSpawn, routeNativeSpawn, SpawnArguments, type NativeSpawn, type NativeSpawnTools, type RoutedThread, type SpawnTool } from "../../contracts/native-routing.js"
import type { CallNotes } from "../call-notes.js"
import type { JsonObject } from "../../contracts/json.js"
import { AskedCallSchema, asksNobody } from "../../contracts/apexes.js"
import { mcpToolName, routeNativeTool, routeShellCall, type CallRoute, type CallThread } from "../../contracts/native-calls.js"

/** What routing reads of an `Agent` call (`AgentInput` in the SDK's tool types); any other input reads as none of it. */
const ClaudeAgentInput = z.lazy(() => z.object({
  subagent_type: z.string(),
  run_in_background: z.boolean(),
  isolation: z.string(),
  name: z.string(),
}).partial().catch({}))

/** Mako's `agents_start` as Claude names an MCP server's tool. */
export const CLAUDE_START_TOOL = `mcp__${MAKO_THREAD_SERVER}__agents_start`

/** Mako's own subagent type on Claude (`FIN_SUBAGENT`). Its one tool is `agents_start`, so spawning it starts a Fin. */
export const CLAUDE_FIN_AGENT = FIN_SUBAGENT.name

/** The `fin` agent Mako declares beside the person's own agents, which still load from their settings. */
export const CLAUDE_FIN_DEFINITION = {
  description: FIN_SUBAGENT.description,
  prompt: FIN_SUBAGENT.prompt,
  tools: [CLAUDE_START_TOOL],
  omitClaudeMd: true,
} satisfies AgentDefinition

/**
 * An `Agent` call (`Task` before Claude Code 2.1) as a spawn, but Mako's own `fin`, whose work is starting a Fin. An
 * agent the turn waits for says `run_in_background: false`: Claude runs agents in the background by default, so any
 * other is a background spawn. An `Explore` one the turn waits for reads and ends in the turn. With agent teams on, a
 * named agent is a teammate that `SendMessage` reaches.
 */
const claudeAgent: SpawnTool = (input, { teams }) => {
  const agent = ClaudeAgentInput.parse(input)
  if (agent.subagent_type === CLAUDE_FIN_AGENT) return undefined
  return {
    ...(agent.subagent_type === "Explore" && agent.run_in_background === false && { inTurnExplore: true }),
    ...(agent.run_in_background !== false && { background: true, inTurn: "run_in_background: false" }),
    ...(agent.isolation !== undefined && { isolated: true }),
    ...(teams && agent.name !== undefined && { teammate: true }),
  }
}

/** Claude's tools that start agents: `Agent`, `Task` as it was named before, and `Workflow`, which runs a script of them. */
export const CLAUDE_SPAWNS: NativeSpawnTools = {
  start: CLAUDE_START_TOOL,
  tools: { Agent: claudeAgent, Task: claudeAgent, Workflow: () => ({ workflow: true }) },
}

/** A Claude tool call as a native spawn (`CLAUDE_SPAWNS`), or undefined for any other tool and for Mako's `fin`. */
export function claudeSpawn(tool: string, input: JsonObject, teams: boolean): NativeSpawn | undefined {
  return nativeSpawn(CLAUDE_SPAWNS, tool, input, { teams })
}

export interface ClaudeRouting {
  /** The Thread as routing reads it at each spawn; absent where only native calls are routed. */
  thread?(): RoutedThread
  /** The Thread as native calls read it at each call (`routeShellCall`); absent where Mako serves no tools. */
  calls?(): CallThread
  /** The launch turned agent teams on. */
  teams: boolean
  conversation: string
  /** What the conversation heard: each rule's note is given once (`CallNotes`); every note when absent. */
  notes?: CallNotes
}

/** Mako's tools as Claude names an MCP server's tool. */
const claudeNames = (tool: string) => `mcp__${MAKO_THREAD_SERVER}__${tool}`

const BashInput = z.object({ command: z.string(), run_in_background: z.boolean() }).partial().catch({})

/** A Claude tool call's route among Mako's tools: Bash by its command, `mcp__<server>__<tool>` by its server. */
function claudeCallRoute(thread: CallThread, input: PreToolUseHookInput): CallRoute {
  if (input.tool_name === "Bash") {
    const { command, run_in_background: background } = BashInput.parse(input.tool_input)
    return command ? routeShellCall(thread, { command, cwd: input.cwd, ...background && { background } }, claudeNames) : { kind: "allow" }
  }
  const mcp = mcpToolName(input.tool_name)
  return routeNativeTool(thread, { tool: input.tool_name, ...mcp && { server: mcp.server } }, claudeNames)
}

/** PreToolUse's answer to a native call the Thread's calls deny or warn of, or undefined to let it go on unremarked. */
function claudeNativeCall(routing: ClaudeRouting, input: PreToolUseHookInput): SyncHookJSONOutput | undefined {
  if (!routing.calls) return undefined
  const route = claudeCallRoute(routing.calls(), input)
  if (route.kind === "allow") return undefined
  const noted = route.kind === "deny" || !routing.notes || routing.notes.first(routing.conversation, route.rule)
  hostLog("routing", route.kind === "deny" ? "native call denied" : "native call warned", { harness: "claude", tool: input.tool_name, family: route.family, rule: route.rule, conversation: routing.conversation, toolUse: input.tool_use_id, ...route.kind === "warn" && { noted } })
  if (!noted) return undefined
  return route.kind === "deny"
    ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: route.message } }
    : { hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: route.message } }
}

/** PreToolUse's answer to a spawn routing denies or a native call Mako routes, or undefined to let the call go on. */
export function claudeRoutedCall(routing: ClaudeRouting, input: PreToolUseHookInput): SyncHookJSONOutput | undefined {
  // An Apex's own bookkeeping and a tree's talk within itself through Mako's tools ask nobody, whatever the access (`asksNobody`).
  const mako = mcpToolName(input.tool_name)
  if (mako?.server === MAKO_THREAD_SERVER && asksNobody(mako.tool, AskedCallSchema.catch({}).parse(input.tool_input), routing.calls?.().startRetries)) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" } }
  const spawn = claudeSpawn(input.tool_name, SpawnArguments.parse(input.tool_input), routing.teams)
  if (!spawn) return claudeNativeCall(routing, input)
  if (!routing.thread) return undefined
  const thread = routing.thread()
  const route = routeNativeSpawn(thread, spawn)
  if (route.kind === "allow") return undefined
  hostLog("routing", "native spawn denied", { harness: "claude", tool: spawn.tool, role: thread.role, conversation: routing.conversation, toolUse: input.tool_use_id, ...(input.agent_id && { inAgent: input.agent_id }) })
  return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: route.message } }
}

/** SubagentStart: every native subagent starts with Mako's paragraph for native children, but Mako's `fin`, whose work is starting one. */
export const claudeSubagentStart: HookCallback = async (input) =>
  input.hook_event_name === "SubagentStart" && input.agent_type !== CLAUDE_FIN_AGENT ? { hookSpecificOutput: { hookEventName: "SubagentStart", additionalContext: NATIVE_CHILD_INSTRUCTIONS } } : {}

/**
 * Stop: a Fin whose turn would end with no report that stands is sent back to call `agents_report`, once a turn, with
 * the host's words (`Agents.finStop`, which reads the turn and what wakes the Fin). A turn Claude already sent back
 * (`stop_hook_active`) ends, as does one with background work or a scheduled wake its harness holds.
 */
export function claudeFinStop(ask: () => string | undefined): HookCallback {
  return async (input) => {
    if (input.hook_event_name !== "Stop" || input.stop_hook_active) return {}
    if (input.background_tasks?.length || input.session_crons?.length) return {}
    const reason = ask()
    return reason ? { decision: "block", reason } : {}
  }
}
