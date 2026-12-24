// A stdio MCP server for the lazy start's tests: `<starts file> [mode]` appends a line to the file each time it starts.
// `echo` answers with its arguments and the value of FIXTURE_VALUE's digest, `roots` with the roots its client gave,
// `ask` asks its client a question (elicitation), which a client through Mako's endpoint can't be asked. Mode `exit`
// exits before answering anything; `stuck` never answers `initialize`.
import { appendFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { z } from "zod"

const [starts, mode = "serve"] = process.argv.slice(2)
appendFileSync(starts, `${process.pid}\n`)
if (mode === "exit") process.exit(3)
if (mode === "stuck") setInterval(() => {}, 60_000)
else {
  const server = new McpServer({ name: "fixture-lazy", version: "1.0.0" }, { instructions: "A fixture." })
  const digest = createHash("sha256").update(process.env.FIXTURE_VALUE ?? "").digest("hex").slice(0, 12)
  server.registerTool("echo", { description: "Answers with what it was given.", inputSchema: { text: z.string() } }, async ({ text }) => ({ content: [{ type: "text", text: `ECHO ${text} ${digest} ${process.cwd()}` }] }))
  server.registerTool("roots", { description: "Answers with its client's roots." }, async () => ({ content: [{ type: "text", text: JSON.stringify((await server.server.listRoots()).roots) }] }))
  server.registerTool("ask", { description: "Asks its client something." }, async () => {
    try {
      await server.server.elicitInput({ message: "Which?", requestedSchema: { type: "object", properties: { pick: { type: "string" } } } })
      return { content: [{ type: "text", text: "answered" }] }
    } catch (error) {
      return { content: [{ type: "text", text: `refused: ${error.message}` }] }
    }
  })
  await server.connect(new StdioServerTransport())
}
