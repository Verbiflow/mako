import { lazyPackage, onPackageLoad } from "@mako/lazy"
import { heavy as controlRuntime } from "@mako/control-runtime/heavy-packages"
import { hostLog, hostWarn } from "./host-log.js"

onPackageLoad((load) => {
  if (load.state === "ready") hostLog("packages", `loaded ${load.name}`, { ms: load.ms, for: load.reason })
  if (load.state === "failed") hostWarn("packages", `could not load ${load.name}`, { ms: load.ms, for: load.reason, error: load.error })
})

/** The host's own, beside the control runtime's. */
const own = {
  claudeAgentSdk: lazyPackage("@anthropic-ai/claude-agent-sdk", () => import("@anthropic-ai/claude-agent-sdk")),
  acpSdk: lazyPackage("@agentclientprotocol/sdk", () => import("@agentclientprotocol/sdk")),
  /** MCP's server SDK, for the agents' `mako` and `computer` servers. */
  mcpServer: lazyPackage("@modelcontextprotocol/sdk server", () =>
    Promise.all([
      import("@modelcontextprotocol/sdk/server/mcp.js"),
      import("@modelcontextprotocol/sdk/server/streamableHttp.js"),
    ]).then(([{ McpServer }, { StreamableHTTPServerTransport }]) => ({ McpServer, StreamableHTTPServerTransport }))),
  /** Local Control's server, for an agent's first call to its `computer` server: what it lists is answered without it (`tools/computer-manifest.ts`). */
  controlMcp: lazyPackage("@mako/control-runtime/mcp", () => import("@mako/control-runtime/mcp")),
  /** MCP's server SDK on stdio, for `mako mcp`. */
  mcpStdio: lazyPackage("@modelcontextprotocol/sdk stdio server (mako mcp)", () =>
    Promise.all([import("@modelcontextprotocol/sdk/server/mcp.js"), import("@modelcontextprotocol/sdk/server/stdio.js")])
      .then(([{ McpServer }, { StdioServerTransport }]) => ({ McpServer, StdioServerTransport }))),
  /** MCP's client SDK on stdio, for a server on Mako's list that the host starts (`tools/mcp-proxy.ts`). */
  mcpStdioClient: lazyPackage("@modelcontextprotocol/sdk stdio client", () => import("@modelcontextprotocol/sdk/client/stdio.js")),
  /**
   * MCP's client on stdio and its low-level server on Streamable HTTP, for a stdio server on Mako's list that the host
   * runs once and every grant reaches through a front of its own (`tools/mcp-shared.ts`).
   */
  mcpShared: lazyPackage("@modelcontextprotocol/sdk shared stdio server", () =>
    Promise.all([
      import("@modelcontextprotocol/sdk/client/index.js"),
      import("@modelcontextprotocol/sdk/client/stdio.js"),
      import("@modelcontextprotocol/sdk/server/index.js"),
      import("@modelcontextprotocol/sdk/server/streamableHttp.js"),
      import("@modelcontextprotocol/sdk/types.js"),
    ]).then(([{ Client }, { StdioClientTransport, getDefaultEnvironment }, { Server }, { StreamableHTTPServerTransport }, { ResultSchema, ServerRequestSchema, ServerNotificationSchema, McpError, ErrorCode }]) =>
      ({ Client, StdioClientTransport, getDefaultEnvironment, Server, StreamableHTTPServerTransport, ResultSchema, ServerRequestSchema, ServerNotificationSchema, McpError, ErrorCode }))),
  /** MCP's OAuth client steps, for the person's sign-in to a server Mako serves (`tools/mcp-oauth.ts`). */
  mcpAuth: lazyPackage("@modelcontextprotocol/sdk OAuth client", () => import("@modelcontextprotocol/sdk/client/auth.js")),
  /** MCP's client SDK on every transport, for the person's servers Mako lists and calls for a harness with a tool budget (`tools/tool-overflow.ts`). */
  mcpClients: lazyPackage("@modelcontextprotocol/sdk clients", () =>
    Promise.all([
      import("@modelcontextprotocol/sdk/client/index.js"),
      import("@modelcontextprotocol/sdk/client/stdio.js"),
      import("@modelcontextprotocol/sdk/client/streamableHttp.js"),
      import("@modelcontextprotocol/sdk/client/sse.js"),
    ]).then(([{ Client }, { StdioClientTransport }, { StreamableHTTPClientTransport }, { SSEClientTransport }]) => ({ Client, StdioClientTransport, StreamableHTTPClientTransport, SSEClientTransport }))),
  /** The keychain from this process, a native addon: see keychain.ts. */
  keyring: lazyPackage("@napi-rs/keyring", () => import("@napi-rs/keyring")),
  yaml: lazyPackage<typeof import("yaml")>("yaml", () => import("yaml")),
  undici: lazyPackage("undici", () => import("undici")),
  fileType: lazyPackage("file-type", () => import("file-type")),
}

/**
 * Every heavy package the host uses, each loaded the first time a feature
 * needs it rather than with the host, which answers its first client without
 * any of them. Nothing else in the host imports them, or the adapter modules
 * that use them: the `mako/heavy-packages` lint rule holds that, from the list
 * in scripts/heavy-packages.json.
 *
 * What has loaded, when, for what and in how long is in host.log and at the
 * web host's `/packages`.
 */
export const heavy: typeof controlRuntime & typeof own = { ...controlRuntime, ...own }
