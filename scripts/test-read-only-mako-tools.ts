import { asksNobody } from "@mako/host/contracts/apexes"
import assert from "node:assert/strict"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import type { RequestPermissionRequest } from "@agentclientprotocol/sdk"
import { readOnlyMakoOption } from "@mako/host/harnesses/acp-access"
import { agyOwnTool, antigravityAcp } from "@mako/host/harnesses/antigravity/acp"
import { startConversationMcp } from "@mako/host/tools/conversation-mcp"
import { makoRegistrars } from "./lib/mako-tool-list.ts"

/**
 * Antigravity asks before every MCP tool, one its server lists as read-only too. An automation's run in Accept edits
 * stopped at `mcp_mako_worktree_status` on 2026-12-17 and waited there with nobody to allow it. Mako answers for its own
 * `mako` tools it lists as read-only to that very grant (`ToolGrant.readOnlyTool`), and for nothing else.
 */
const endpoint = await startConversationMcp({ authorizeAgent: () => {} }, async () => null, makoRegistrars("thread", { inRun: true }))
try {
  const grant = endpoint.mint("binding", "22222222-2222-4222-8222-222222222222")
  assert.equal(grant.readOnlyTool?.("worktree_status"), false, "nothing is read-only before the agent was listed it")
  const client = new Client({ name: "test", version: "1.0.0" })
  await client.connect(new StreamableHTTPClientTransport(new URL(grant.makoUrl!), { requestInit: { headers: { Authorization: `Bearer ${grant.token}` } } }))
  const { tools } = await client.listTools()
  await client.close()
  for (const tool of tools) assert.equal(grant.readOnlyTool?.(tool.name), tool.annotations?.readOnlyHint === true, `${tool.name} as it was listed`)
  assert.ok(tools.some((tool) => tool.name === "worktree_status" && tool.annotations?.readOnlyHint), "worktree_status only reads")
  const other = endpoint.mint("other", "33333333-3333-4333-8333-333333333333")
  assert.equal(other.readOnlyTool?.("worktree_status"), false, "each grant answers for its own listing")

  // The request as agy 1.5.32 sent it.
  const options = [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }]
  type Call = RequestPermissionRequest["toolCall"] & { name?: string }
  const asked = (name: string): Call => ({ toolCallId: "call_1", kind: "other", status: "pending", title: `Run ${name}`, name, rawInput: { toolSummary: "Check current worktree status" } })
  const servers = ["mako", "mako-computer", "linear"]
  const answer = (call: Call) => readOnlyMakoOption(antigravityAcp.asksReadOnlyTools!.tool(call, servers), grant.readOnlyTool, options)
  assert.equal(answer(asked("mcp_mako_worktree_status")), "allow", "the run goes on")
  for (const action of ["memory", "result"]) assert.equal(asksNobody("automation_run", { action }), true)
  for (const action of ["memory_edit", "update", "enable", undefined]) assert.equal(asksNobody("automation_run", { action }), false)
  assert.equal(asksNobody("automation", { action: "result" }), false)
  const memory = { ...asked("mcp_mako_automation_run"), rawInput: { action: "memory" } }
  assert.equal(answer(memory), "allow", "a run can read its own memory")
  assert.equal(readOnlyMakoOption(agyOwnTool(memory, servers), other.readOnlyTool, options), undefined, "a grant without the listing still asks")
  for (const writes of ["mcp_mako_worktree_move", "mcp_mako_pull_request_open", "mcp_mako_automation", "mcp_mako_call_tool"])
    assert.equal(answer(asked(writes)), undefined, `${writes} is the person's to allow`)
  for (const another of ["mcp_linear_worktree_status", "mcp_mako-computer_js", "run_command", "worktree_status", "mcp_mako_no_such_tool"])
    assert.equal(answer(asked(another)), undefined, `${another} isn't a read-only tool of Mako's`)
  assert.equal(answer({ toolCallId: "call_1", name: "call_mcp_tool", rawInput: { ServerName: "mako", ToolName: "worktree_status" } }), undefined, "a server of the person's own named mako")
  assert.equal(answer({ toolCallId: "call_1", title: "Run mcp_mako_worktree_status" }), undefined, "a title names nothing for sure")
  assert.equal(agyOwnTool(asked("mcp_mako_worktree_status"), ["mako", "mako_worktree"]), undefined, "another server could write the same name")
  assert.equal(agyOwnTool(asked("mcp_mako_worktree_status"), ["linear"]), undefined, "a launch Mako's server wasn't handed to")
  assert.equal(readOnlyMakoOption("worktree_status", grant.readOnlyTool, [...options, { optionId: "other" }]), undefined, "a choice that isn't allow or reject is a question")
  assert.equal(readOnlyMakoOption("worktree_status", undefined, options), undefined)
  console.log("PASS: Mako answers for its own read-only tools, and for no other")
} finally {
  endpoint.close()
}
