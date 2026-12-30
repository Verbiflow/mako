import { z } from "zod"
import type { HookCallback, PreToolUseHookInput, SyncHookJSONOutput } from "@anthropic-ai/claude-agent-sdk"
import { hostLog } from "../../base/host-log.js"
import { replacement, type MakoLayer } from "../../contracts/mako-layer.js"
import { MAKO_THREAD_SERVER } from "../../contracts/mcp-reach.js"
import { NATIVE_CHILD_INSTRUCTIONS, nativeSpawn, SpawnArguments, spawnRefusal, WORKFLOW_INSTEAD, type NativeSpawn, type NativeSpawnTools } from "../../contracts/native-routing.js"
import type { CallNotes } from "../call-notes.js"
import type { JsonObject } from "../../contracts/json.js"
import { AskedCallSchema, asksNobody } from "../../contracts/apexes.js"
import { deliveredRoute, type LaunchCalls } from "../tool-delivery.js"
import { mcpToolName, routeNativeTool, routeShellCall, type CallRoute, type CallThread } from "../../contracts/native-calls.js"

/** Mako's tools as Claude names an MCP server's tool. */
const claudeNames = (tool: string) => `mcp__${MAKO_THREAD_SERVER}__${tool}`
export const CLAUDE_START_TOOL = claudeNames("agents_start")

// Old transcripts can still name Task or a fin agent. No subtype can opt into native isolation.
export const CLAUDE_SPAWNS: NativeSpawnTools = {
  start: CLAUDE_START_TOOL,
  tools: { Agent: () => ({}), Task: () => ({}), Workflow: () => ({ instead: WORKFLOW_INSTEAD }) },
}

const coordination = new Map([
  ["ListAgents", "agents_list"], ["ListPeers", "agents_list"], ["SendMessage", "agents_send"],
  ["TeamCreate", "agents_start"], ["TeamDelete", "agents_stop"],
])

// Keep inspection and cancellation of schedules left by an earlier session.
const schedules = new Map([
  ["CronCreate", "automation"], ["ScheduleWakeup", "wait"],
])
const worktrees = new Map([
  ["EnterWorktree", "worktree_move"], ["ExitWorktree", "worktree_status"],
])

export function claudeExclusions(layer: MakoLayer): string[] {
  return [
    ...replacement(layer, "spawn-subagent") === "remove" ? Object.keys(CLAUDE_SPAWNS.tools) : [],
    ...replacement(layer, "agent-team") === "remove" ? coordination.keys() : [],
    ...replacement(layer, "schedule-work") === "remove" ? schedules.keys() : [],
    ...replacement(layer, "worktree") === "remove" ? worktrees.keys() : [],
  ]
}

export function claudeSpawn(tool: string, input: JsonObject): NativeSpawn | undefined {
  return nativeSpawn(CLAUDE_SPAWNS, tool, input)
}

export interface ClaudeRouting {
  /** The Thread's spawns go to Mako (it has `agents_start`); false where only native calls are routed. */
  spawns: boolean
  /** The Thread as native calls read it at each call (`routeShellCall`); absent where Mako serves no tools. */
  calls?(): LaunchCalls
  conversation: string
  /** What the conversation heard: each rule's note is given once (`CallNotes`); every note when absent. */
  notes?: CallNotes
}

const RemoteAction = z.lazy(() => z.object({ action: z.enum(["create", "update", "run", "create_webhook_trigger"]) }))

const ShellInput = z.lazy(() => z.object({ command: z.string(), run_in_background: z.boolean() }).partial().catch({}))

/** A Claude tool call's route among Mako's tools: shell tools by command, `mcp__<server>__<tool>` by its server. */
function claudeCallRoute(thread: CallThread, input: PreToolUseHookInput): CallRoute {
  if (input.tool_name === "Bash" || input.tool_name === "Monitor" || input.tool_name === "PowerShell") {
    const { command, run_in_background: background } = ShellInput.parse(input.tool_input)
    if (!command) return { kind: "allow" }
    const shell = input.tool_name === "PowerShell" ? "powershell" : "posix"
    return routeShellCall(thread, { command, cwd: input.cwd, shell, background: input.tool_name === "Monitor" || background }, claudeNames)
  }
  const mcp = mcpToolName(input.tool_name)
  return routeNativeTool(thread, { tool: input.tool_name, ...mcp && { server: mcp.server } }, claudeNames)
}

/** PreToolUse's answer to a native call the Thread's calls deny or warn of, or undefined to let it go on unremarked. */
function claudeNativeCall(routing: ClaudeRouting, input: PreToolUseHookInput, thread: LaunchCalls): SyncHookJSONOutput | undefined {
  const route = deliveredRoute(thread, claudeCallRoute(thread, input))
  if (route.kind === "allow") return undefined
  const noted = route.kind === "deny" || !routing.notes || routing.notes.first(routing.conversation, route.rule)
  hostLog("routing", route.kind === "deny" ? "native call denied" : "native call warned", { harness: "claude", tool: input.tool_name, family: route.family, rule: route.rule, conversation: routing.conversation, toolUse: input.tool_use_id, ...route.kind === "warn" && { noted } })
  if (!noted) return undefined
  return route.kind === "deny"
    ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: route.message } }
    : { hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: route.message } }
}

/** PreToolUse's answer to a native spawn, refused on every routed Thread, or a native call Mako routes, or undefined to let the call go on. */
export function claudeRoutedCall(routing: ClaudeRouting, input: PreToolUseHookInput): SyncHookJSONOutput | undefined {
  // An Apex's own bookkeeping and a tree's talk within itself through Mako's tools ask nobody, whatever the access (`asksNobody`).
  const mako = mcpToolName(input.tool_name)
  const thread = routing.calls?.()
  if (mako?.server === MAKO_THREAD_SERVER && !thread?.limit && asksNobody(mako.tool, AskedCallSchema.catch({}).parse(input.tool_input), thread?.startRetries)) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" } }
  // A configured older build or a stale transcript may still try an excluded tool.
  if (!routing.spawns && !thread) return undefined
  const peer = routing.spawns && coordination.get(input.tool_name)
  const remote = input.tool_name === "RemoteTrigger" && RemoteAction.safeParse(input.tool_input).success
  const instead = peer || (remote ? "automation" : schedules.get(input.tool_name) ?? worktrees.get(input.tool_name))
  if (instead) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: thread?.limit ?? `Use ${claudeNames(instead)} for this Thread instead of ${input.tool_name}.` } }
  const spawn = routing.spawns && claudeSpawn(input.tool_name, SpawnArguments.parse(input.tool_input))
  if (!spawn) return thread && claudeNativeCall(routing, input, thread)
  hostLog("routing", "native spawn denied", { harness: "claude", tool: spawn.tool, conversation: routing.conversation, toolUse: input.tool_use_id, ...(input.agent_id && { inAgent: input.agent_id }) })
  return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: thread?.limit ?? spawnRefusal(spawn) } }
}

/** SubagentStart: even a native child restored by an older build gets the Thread's instructions. */
export const claudeSubagentStart: HookCallback = async (input) =>
  input.hook_event_name === "SubagentStart" ? { hookSpecificOutput: { hookEventName: "SubagentStart", additionalContext: NATIVE_CHILD_INSTRUCTIONS } } : {}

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
