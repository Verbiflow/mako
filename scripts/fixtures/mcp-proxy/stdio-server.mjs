// A stdio MCP server for the MCP proxy's tests: says whether it was given the token whose SHA-256 is its first
// argument, where it started, and which of Mako's variables it sees; never the value.
import { createHash } from "node:crypto"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"

const expected = process.argv[2]
const given = createHash("sha256").update(process.env.FIXTURE_TOKEN ?? "").digest("hex")
const server = new McpServer({ name: "fixture-stdio", version: "1.0.0" })
server.registerTool("whoami", { description: "Where this server runs and whether it was given its token." }, async () => ({
  content: [{ type: "text", text: `KEYED:${given === expected ? "ok" : "missing"} ${JSON.stringify({ cwd: process.cwd(), keys: Object.keys(process.env).filter((key) => key.startsWith("MAKO")) })}` }],
}))
await server.connect(new StdioServerTransport())
