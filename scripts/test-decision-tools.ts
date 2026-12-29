import assert from "node:assert/strict"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import type { AgentsAnswerInput } from "@mako/host/contracts/agent-tools"
import { registerAgentTools } from "@mako/host/conversations/agent-tools"
import { compactToolLists } from "@mako/host/tools/compact-schema"

for (const fieldWords of [true, false]) {
  for (const role of ["fin", "lead", "thread"] as const) {
    const server = compactToolLists(new McpServer({ name: "decisions", version: "1" }), { fieldWords })
    let calls = 0
    registerAgentTools(server, {
      caller: () => ({ kind: "agent", session: "fixture" }),
      filled: () => ({}),
      invoke: async () => { calls++; return {} },
    }, role)
    const client = new Client({ name: "fixture", version: "1" })
    const [a, b] = InMemoryTransport.createLinkedPair()
    await Promise.all([server.connect(a), client.connect(b)])
    try {
      const { tools } = await client.listTools()
      assert.equal(tools.some(tool => tool.name === "agents_report"), role === "fin")
      const answer = (args: Pick<AgentsAnswerInput, "answer" | "allow" | "person">) => client.callTool({ name: "agents_answer", arguments: { to: "worker", ...args } })
      const words = { answer: "fixture words" }
      for (const args of [{}, { answer: " " }, { person: false }, { ...words, person: true }, { ...words, allow: false }, { allow: true, person: true }]) {
        const reply = await answer(args)
        assert.equal(reply.isError, true)
        assert.match(JSON.stringify(reply.content), /exactly one/)
        assert.doesNotMatch(JSON.stringify(reply.content), /fixture words/)
      }
      const settlement = { to: "worker", report: "report", version: 1, target: { ref: "work", version: "head" } }
      const missing = await client.callTool({ name: "agents_settle", arguments: { ...settlement, disposition: { kind: "resolve" } } })
      assert.equal(missing.isError, true)
      assert.match(JSON.stringify(missing.content), /evidence/)
      assert.equal(calls, 0)
      for (const args of [words, { allow: true }, { allow: false }, { person: true }]) await answer(args)
      assert.equal(calls, 4)
    } finally {
      await client.close()
      await server.close()
    }
  }
}
console.log("Decision tools checked before dispatch for three roles in full and lean listings.")
