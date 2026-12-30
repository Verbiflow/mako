import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import type { Tool } from "@modelcontextprotocol/sdk/types.js"
import type { AgentToolRole } from "@mako/host/contracts/agent-tools"
import { SimulatorTools } from "@mako/host/control/simulators/mcp"
import { registerAgentTools } from "@mako/host/conversations/agent-tools"
import { registerDesktopPeers } from "@mako/host/conversations/project-peers"
import { registerThreadHistoryTools } from "@mako/host/conversations/thread-history"
import { registerThreadTools } from "@mako/host/conversations/thread-move-tool"
import { registerPullRequestTools } from "@mako/host/git/pull-request-tools"
import { registerDiffCommentTools } from "@mako/host/git/diff-comments"
import { registerIssueTools } from "@mako/host/git/issue-tools"
import { registerShowTool } from "@mako/host/media/show-tool"
import { startConversationMcp, type MakoTools } from "@mako/host/tools/conversation-mcp"
import { registerEnvironmentTools } from "@mako/host/workspaces/environment-tools"
import { registerVariableTools } from "@mako/host/workspaces/project-variables"
import { registerWorkspaceTools } from "@mako/host/workspaces/tools"

interface ListingOptions { mail?: boolean; fullAccess?: boolean; inRun?: boolean; simulators?: boolean; beforeTurn?: boolean }

/** Every registrar the host hands the `mako` server, each over a stub that throws if a tool is called, for a Thread of `role`. */
export function makoRegistrars(role: AgentToolRole | undefined, options: ListingOptions = {}): MakoTools[] {
  const never = (): never => { throw new Error("A listing calls no tool") }
  // SAFETY: a listing only registers tools; nothing reads a service until a tool is called, and this stub throws if one is.
  const stub: never = new Proxy(never, { get: (_target, key) => (key === "then" ? undefined : stub), apply: never }) as never
  // One for every server, as the host builds it once.
  const simulators = new SimulatorTools(never, true)
  return [
    (server, conversationId) => registerWorkspaceTools(server, stub, conversationId),
    (server, conversationId) => registerEnvironmentTools(server, stub, conversationId),
    (server, conversationId) => registerPullRequestTools(server, stub, conversationId, () => options.fullAccess === true),
    (server, conversationId) => registerDiffCommentTools(server, stub, conversationId),
    (server, conversationId) => registerIssueTools(server, stub, conversationId, role),
    (server, conversationId) => registerThreadHistoryTools(server, stub, conversationId),
    (server, conversationId) => registerShowTool(server, stub, conversationId),
    (server, conversationId) => registerVariableTools(server, stub, conversationId),
    (server) => registerAgentTools(server, stub, role),
    (server) => registerThreadTools(server, stub, role, options.inRun),
    ...(options.mail ? [(server) => registerDesktopPeers(server, never, never)] satisfies MakoTools[] : []),
    // Before a turn, with no Session granted, the simulator registrar lists its tools and defers consent to the call.
    ...(options.simulators ? [(server) => simulators.register(server, { invoke: never, caller: never })] satisfies MakoTools[] : []),
  ]
}

/**
 * What an agent's `mako` server lists, built in memory as the host builds it (`startConversationMcp`'s in-process
 * server, every registrar the host hands it): tools/list and the server instructions, for a Thread of each role. The
 * registrars' services are never called by a listing, so each is a stub that answers nothing (`makoRegistrars`).
 * By default this is a regular Thread below full access, outside an automation and without simulators.
 */
export async function makoToolList(role: AgentToolRole | undefined, options: ListingOptions = {}): Promise<{ instructions: string; tools: Tool[] }> {
  const registrars = makoRegistrars(role, options)
  const servers = await startConversationMcp({
    authorizeAgent() {
      if (options.beforeTurn) throw new Error("No turn is active yet")
    },
  }, async () => null, registrars)
  try {
    const grant = servers.mint("binding", "conversation")
    const server: McpServer | undefined = await grant.makoServer?.()
    if (!server) throw new Error("No in-process mako server")
    const [serverEnd, clientEnd] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: "tool-budget", version: "0" })
    await Promise.all([server.connect(serverEnd), client.connect(clientEnd)])
    const { tools } = await client.listTools()
    const instructions = client.getInstructions() ?? ""
    await client.close()
    await server.close()
    return { instructions, tools }
  } finally {
    servers.close()
  }
}
