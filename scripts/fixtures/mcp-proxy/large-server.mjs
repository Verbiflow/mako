// A stdio MCP server standing in for one of the person's own large servers: `<name> <tools> <bytes>` lists that many
// tools named `<name>_tool_<n>`, each about `bytes` long as listed (name, description and schema), with a few fields.
// A call answers `CALLED <server> <tool> <arguments>`, so a proof can tell which tool ran with what.
import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js"

const [name = "large", count = "10", bytes = "1500"] = process.argv.slice(2)
const words = "reads writes lists finds updates the record of a project issue page file table row"
const filler = (length) => {
  let text = ""
  while (text.length < length) text += `${words} `
  return text.slice(0, Math.max(0, length)).trim() + "."
}
const tools = Array.from({ length: Number(count) }, (_, index) => {
  const tool = { name: `${name}_tool_${index + 1}`, description: "", inputSchema: {
    type: "object",
    properties: { id: { type: "string", description: "The record's id." }, query: { type: "string", description: "What to look for." }, limit: { type: "number" } },
    required: ["id"],
  } }
  tool.description = `${name} tool ${index + 1}: ${filler(Number(bytes) - JSON.stringify(tool).length - 24)}`
  return tool
})
const server = new Server({ name, version: "1.0.0" }, { capabilities: { tools: {} } })
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }))
server.setRequestHandler(CallToolRequestSchema, async (request) => ({
  content: [{ type: "text", text: `CALLED ${name} ${request.params.name} ${JSON.stringify(request.params.arguments ?? {})}` }],
}))
await server.connect(new StdioServerTransport())
