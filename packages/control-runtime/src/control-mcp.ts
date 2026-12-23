import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"
import { programErrorText } from "@mako/control/program"
import { ControlJsInputSchema } from "./control-session-protocol.js"
import { controlJsDescription } from "./control-agent-docs.js"

const resultSchema = z.lazy(() => z.object({
  isError: z.boolean().optional(),
  content: z.array(
    z.discriminatedUnion("type", [
      z.object({ type: z.literal("text"), text: z.string() }),
      z.object({
        type: z.literal("image"),
        data: z.string(),
        mimeType: z.string(),
      }),
    ])
  ),
  _meta: z.record(z.string(), z.json()).optional(),
}))
import {
  failedJsAnswer,
  type ControlAgentRequest,
  type ControlAgentOperation,
} from "./control-agent.js"
export {
  controlAgent,
  JS_REPORT_META,
  type ControlAgentRequest,
  type ControlAgentOperation,
  type JsReport,
} from "./control-agent.js"

/** Transport adapter only. Borrows the owner's existing session through a typed
 * function or private socket client. Closing MCP never closes that session.
 * `listing` sees the server before any tool is registered, so it can wrap the
 * tools/list handler the SDK installs with the first one (the host's manifest
 * lists them compact this way). */
export function createControlMcpServer(
  request: ControlAgentRequest,
  listing?: (server: McpServer) => void
): McpServer {
  const server = new McpServer({ name: "mako-computer", version: "1.0.0" })
  listing?.(server)
  const invoke = async (
    operation: ControlAgentOperation,
    signal: AbortSignal
  ) => {
    try {
      return resultSchema.parse(await request(operation, signal))
    } catch (error) {
      if (operation.method === "js") return failedJsAnswer(error)
      return { isError: true, content: [{ type: "text" as const, text: programErrorText(error) }] }
    }
  }
  server.registerTool(
    "js",
    {
      description: controlJsDescription,
      inputSchema: ControlJsInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    (input, extra) => invoke({ method: "js", ...input }, extra.signal)
  )
  server.registerTool(
    "js_reset",
    {
      description:
        "Clear idle JS bindings and shared CLI state. Apps, tabs, leases and recordings survive. The next js call includes the guide. For lost docs alone use await control.rewriteDocumentation().",
      inputSchema: z.object({}).strict(),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    (_input, extra) => invoke({ method: "js-reset" }, extra.signal)
  )
  return server
}
