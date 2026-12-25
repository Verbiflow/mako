// A stdio MCP server for the MCP proxy's tests: says whether it was given the token whose SHA-256 is its first
// argument, where it started, which of Mako's variables it sees, and the first folder on its PATH; never the value.
import { createHash } from "node:crypto"
import { basename, delimiter } from "node:path"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"

const expected = process.argv[2]
const given = createHash("sha256").update(process.env.FIXTURE_TOKEN ?? "").digest("hex")
// What the test's own seal gives every child it starts, besides what the host gave this one: the sealed tree's marker
// and the launch guard's shims first on the PATH (docs/development.md, "The seal").
const host = (key) => key.startsWith("MAKO") && key !== "MAKO_SEALED_HOME"
const hostPath = (process.env.PATH ?? "").split(delimiter).filter((folder) => !basename(folder).startsWith("mako-harness-shims-"))
const server = new McpServer({ name: "fixture-stdio", version: "1.0.0" })
server.registerTool("whoami", { description: "Where this server runs and whether it was given its token." }, async () => ({
  content: [{ type: "text", text: `KEYED:${given === expected ? "ok" : "missing"} ${JSON.stringify({ cwd: process.cwd(), keys: Object.keys(process.env).filter(host), path: hostPath[0] })}` }],
}))
await server.connect(new StdioServerTransport())
