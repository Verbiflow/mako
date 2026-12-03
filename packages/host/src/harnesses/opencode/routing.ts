import { MAKO_THREAD_SERVER } from "../../contracts/mcp-reach.js"
import type { NativeSpawnTools } from "../../contracts/native-routing.js"

/**
 * OpenCode's tool that starts an agent, as its plugin hooks name it (`subagent`, `task` before 2.2), and Mako's
 * `agents_start` as its model reaches an MCP tool: from `execute`'s code on 2.4, by its `<server>_<tool>` name before.
 * Its title, summary and compaction agents run no tool of the model's, so nothing here touches them.
 */
export const OPENCODE_SPAWNS: NativeSpawnTools = {
  start: `tools.${MAKO_THREAD_SERVER}.agents_start from execute, or ${MAKO_THREAD_SERVER}_agents_start`,
  tools: { subagent: () => ({}), task: () => ({}) },
}

/** Where OpenCode's refusal of a spawn was seen to work. */
export const OPENCODE_ROUTING_VERIFIED = { version: "2.1.4", how: "test:native-routing-live (2026-12-03), against the scripted model in a scratch home: on an ordinary Thread and an Apex its `subagent` call was refused by the plugin and the model read the agents_start message next, no subagent asked the model or was observed; with no Mako tools the child ran and was observed" }
