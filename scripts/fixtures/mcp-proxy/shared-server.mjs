// A stdio MCP server for the shared-server tests: says which process answers, asks its client back (sampling, roots)
// from inside a call, and announces a changed tool list. Never prints a value.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { CreateMessageResultSchema, ListRootsResultSchema } from "@modelcontextprotocol/sdk/types.js"
import { z } from "zod"

const server = new McpServer({ name: "fixture-shared", version: "1.0.0" })
let calls = 0
server.registerTool("pid", { description: "Which process answers, and how many calls it has had." }, async () => ({
  content: [{ type: "text", text: JSON.stringify({ pid: process.pid, calls: ++calls, cwd: process.cwd() }) }],
}))
/** Calls of `ask` held until `meet` of them reached this process, so they're all in flight at once. */
let held = []
server.registerTool("ask", { description: "Asks the client to sample, then answers with what it said.", inputSchema: { tag: z.string(), meet: z.number().optional() } }, async ({ tag, meet = 0 }, extra) => {
  if (meet) await new Promise((resolve) => {
    held.push(resolve)
    if (held.length < meet) return
    for (const release of held) release()
    held = []
  })
  const answer = await extra.sendRequest({ method: "sampling/createMessage", params: { messages: [{ role: "user", content: { type: "text", text: tag } }], maxTokens: 10 } }, CreateMessageResultSchema)
  return { content: [{ type: "text", text: answer.content.type === "text" ? answer.content.text : "" }] }
})
server.registerTool("roots", { description: "Lists the client's roots from inside a call." }, async (extra) => {
  const roots = await extra.sendRequest({ method: "roots/list" }, ListRootsResultSchema)
  return { content: [{ type: "text", text: roots.roots.map((root) => root.uri).join(",") }] }
})
server.registerTool("slow", { description: "Answers after a moment, with progress on the way." }, async (extra) => {
  const token = extra._meta?.progressToken
  if (token !== undefined) await extra.sendNotification({ method: "notifications/progress", params: { progressToken: token, progress: 1, total: 2 } })
  await new Promise((resolve) => setTimeout(resolve, 200))
  return { content: [{ type: "text", text: "slow done" }] }
})
server.registerTool("grow", { description: "Adds a tool, so every client hears the list changed." }, async () => {
  server.registerTool("grown", { description: "Added by grow." }, async () => ({ content: [{ type: "text", text: "grown" }] }))
  return { content: [{ type: "text", text: "grew" }] }
})
await server.connect(new StdioServerTransport())
