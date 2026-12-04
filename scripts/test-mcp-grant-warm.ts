import assert from "node:assert/strict"
import { packageLoads } from "@mako/lazy"
import { startConversationMcp } from "@mako/host/tools/conversation-mcp"

/**
 * The MCP SDK loads beside a harness's start, from its grant, not in its first request: a cold host spent 80 to 760 ms
 * there, which held the request and, on Grok, left the first turn without Mako's tools (#1734). Opening the server
 * loads none of it, so a host's own start pays nothing.
 */
const sdk = () => packageLoads().find((load) => load.name === "@modelcontextprotocol/sdk server")
const tools = await startConversationMcp({ authorizeAgent: () => {} }, async () => null, [(server) => {
  server.registerTool("probe", { description: "probe", inputSchema: {} }, async () => ({ content: [{ type: "text", text: "ok" }] }))
}])
try {
  assert.equal(sdk()?.state, "unloaded", "opening the servers loads no MCP SDK")
  const grant = tools.mint("binding", "conversation")
  const loading = sdk()
  assert.ok(loading?.state === "loading" || loading?.state === "ready", "a grant starts loading it at once")
  assert.equal(loading.reason, "a harness's grant")
  for (const deadline = Date.now() + 10_000; sdk()?.state !== "ready" && Date.now() < deadline;) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(sdk()?.state, "ready", "before the harness asks")
  const response = await fetch(grant.makoUrl!, {
    method: "POST",
    headers: { authorization: `Bearer ${grant.token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } }),
  })
  assert.equal(response.status, 200, "and the first request is answered from it")
  console.log("MCP grant warm: opening the servers loads no SDK; a grant loads it beside the harness's start, so its first request finds it")
} finally {
  tools.close()
}
