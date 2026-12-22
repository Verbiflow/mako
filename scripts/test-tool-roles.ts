import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import type { AgentToolRole } from "@mako/host/contracts/agent-tools"
import { registerAgentTools } from "@mako/host/conversations/agent-tools"
import { startConversationMcp } from "@mako/host/tools/conversation-mcp"
import { AgentsWorld } from "./lib/agents-world.ts"

/**
 * Which role the engine reads for each Thread, as its `mako` server's agents_* tools are listed (`Agents.toolRole`,
 * `ROLE_HIDES`; `test-tool-budget.ts` holds each role's tool set): a Thread with no Fins, then a lead once it starts
 * one, a worker Fin, a lead Fin (leading from its start), and a worker Fin once it starts a Fin of its own.
 */
const root = mkdtempSync(join(tmpdir(), "mako-tool-roles-"))
const world = new AgentsWorld({ root, script: () => "ok" })
try {
  const apex = await world.apex("claude", "full")
  assert.equal(world.agents.toolRole(apex.conversation), "thread", "a Thread with no Fins")

  const start = async (caller: typeof apex.caller, name: string, role?: "lead") => {
    const answer = await world.agents.start(caller, { brief: { objective: `Check ${name}` }, name, harness: "codex", cwd: root, clientKey: name, ...(role && { role }) })
    assert.ok(!("refused" in answer) && answer.conversation, JSON.stringify(answer))
    return answer.conversation
  }
  const worker = await start(apex.caller, "worker")
  assert.equal(world.agents.toolRole(apex.conversation), "lead", "a Thread that started a Fin")
  assert.equal(world.agents.toolRole(worker), "fin", "a worker Fin")

  const lead = await start(apex.caller, "lead", "lead")
  assert.equal(world.agents.toolRole(lead), "fin-lead", "a lead Fin leads from its start")

  await start(world.caller(worker), "helper")
  assert.equal(world.agents.toolRole(worker), "fin-lead", "a worker Fin that starts a Fin of its own")
  await world.settle(300, 30_000, "ignore")
  console.log("tool roles: thread, lead, fin, fin-lead read as each Thread stands")
} finally {
  await world.close()
  rmSync(root, { recursive: true, force: true })
}

/**
 * What a conversation's agent was listed is what it can call (`ConversationMcp.listed`): a harness lists Mako's tools
 * as it launches and never hears they changed. A Thread gathered under an Apex after it launched became a Fin while its
 * listing, made as a Thread of its own, had no agents_report; only a listing made since has it.
 */
{
  let role: AgentToolRole = "thread"
  // SAFETY: a listing only registers tools; nothing reads the door until a tool is called, and none is.
  const door = {} as Parameters<typeof registerAgentTools>[1]
  const servers = await startConversationMcp({ authorizeAgent() {} }, async () => null, [(server) => registerAgentTools(server, door, role)])
  try {
    const grant = servers.mint("binding", "conversation")
    const list = async () => {
      const server = await grant.makoServer!()
      const [serverEnd, clientEnd] = InMemoryTransport.createLinkedPair()
      const client = new Client({ name: "tool-roles", version: "0" })
      await Promise.all([server.connect(serverEnd), client.connect(clientEnd)])
      await client.listTools()
      await client.close()
      await server.close()
    }
    assert.equal(servers.listed("conversation"), undefined, "nothing is known listed before its harness asks")
    await list()
    assert.equal(servers.listed("conversation")?.has("agents_report"), false, "a Thread of its own is listed no agents_report")
    assert.equal(servers.listed("conversation")?.has("agents_send"), true)
    role = "fin"
    assert.equal(servers.listed("conversation")?.has("agents_report"), false, "gathered since, its listing still has none")
    await list()
    assert.equal(servers.listed("conversation")?.has("agents_report"), true, "a listing made as a Fin has it")
    assert.equal(servers.listed("another"), undefined, "another conversation's listing is its own")
    servers.revoke("binding", "conversation")
    assert.equal(servers.listed("conversation"), undefined, "a revoked grant's listing no longer counts")
    console.log("tool listings: what a conversation was listed, not what its Thread became since")
  } finally {
    servers.close()
  }
}
