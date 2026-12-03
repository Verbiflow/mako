import { MAKO_THREAD_SERVER } from "../../contracts/mcp-reach.js"
import type { NativeSpawnTools } from "../../contracts/native-routing.js"

/**
 * Devin's tool that starts an agent, as its hooks name it, and Mako's `agents_start` as Devin's model reaches an MCP
 * tool (`mcp_call_tool`). `read_subagent` only reads one that ran, and its compaction and plan tools start none.
 */
export const DEVIN_SPAWNS: NativeSpawnTools = {
  start: `mcp_call_tool with server_name "${MAKO_THREAD_SERVER}" and tool_name "agents_start"`,
  tools: { run_subagent: () => ({}) },
}

/** Where Devin's refusal of a spawn was seen to work. */
export const DEVIN_ROUTING_VERIFIED = { version: "3000.10.23", how: "test:native-routing-live (2026-12-03), against the scripted model in a scratch home and a stand-in Windsurf API: on an ordinary Thread and an Apex its `run_subagent` reached the hook, was refused, and the model read the agents_start message next; no subagent was observed. With no Mako tools the child ran and was observed" }
