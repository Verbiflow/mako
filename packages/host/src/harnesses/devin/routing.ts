import { MAKO_THREAD_SERVER } from "../../contracts/mcp-reach.js"
import type { NativeSpawnTools } from "../../contracts/native-routing.js"

/**
 * Devin's tool that starts an agent, as its hooks name it, and Mako's `agents_start` as Devin's model reaches an MCP
 * tool (`mcp_call_tool`). `read_subagent` only reads one that ran, and its compaction and plan tools start none.
 */
export const DEVIN_SPAWNS: NativeSpawnTools = {
  start: `mcp_call_tool with server_name "${MAKO_THREAD_SERVER}" and tool_name "agents_start"`,
  computer: ["computer"],
  tools: { run_subagent: () => ({}) },
}

/** Where Devin's refusal of a spawn was seen to work. */
export const DEVIN_ROUTING_VERIFIED = { version: "3000.18.13", how: "On macOS with a sealed home and scripted Windsurf API (2026-12-30), new and resumed ACP requests omitted run_subagent and read_subagent. A forced spawn was unavailable and no child was observed. Without Mako's tools both names were offered and the child ran. The hook refusal was verified separately on 3000.10.23." }
