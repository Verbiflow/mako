import type { JsonObject } from "@mako/host/contracts/json"
import type { ScriptedReply } from "../scripted-model.ts"

/**
 * The scripted model's calls that reach `tool` on Mako's `mako` server with `args`, as each harness offers MCP tools:
 * Claude Code defers them behind ToolSearch; Codex's gpt-6 models and OpenCode 2.4 call them from code; Grok calls one
 * by its `server__tool` name; Devin through `mcp_call_tool`; agy by `mcp_<server>_<tool>`, with the `toolSummary` it
 * adds to every tool. `id` names the call that reaches the tool.
 */
export function makoToolCalls(harness: string, tool: string, args: JsonObject, id: string): NonNullable<ScriptedReply["call"]>[] {
  const json = JSON.stringify(args)
  switch (harness) {
    case "claude": return [{ id: `${id}_search`, name: "ToolSearch", arguments: { query: `select:mcp__mako__${tool}`, max_results: 1 } }, { id, name: `mcp__mako__${tool}`, arguments: args }]
    case "codex": return [{ id, name: "exec", input: `text(JSON.stringify(await tools.mcp__mako__${tool}(${json})))` }]
    case "opencode": return [{ id, name: "execute", arguments: { code: `return await tools.mako.${tool}(${json})` } }]
    case "grok": return [{ id, name: `mako__${tool}`, arguments: args }]
    case "devin": return [{ id, name: "mcp_call_tool", arguments: { server_name: "mako", tool_name: tool, arguments: args } }]
    case "antigravity": return [{ id, name: `mcp_mako_${tool}`, arguments: { ...args, toolSummary: `Mako's ${tool}` } }]
    default: throw new Error(`no call to Mako's tools for ${harness}`)
  }
}
