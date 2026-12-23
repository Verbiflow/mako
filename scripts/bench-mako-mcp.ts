import { parseArgs } from "node:util"
import { performance } from "node:perf_hooks"
import { z } from "zod"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { AGENT_TOOL_ROLES, type AgentToolRole } from "@mako/host/contracts/agent-tools"
import { startConversationMcp, type MakoTools } from "@mako/host/tools/conversation-mcp"
import { makoRegistrars } from "./lib/mako-tool-list.ts"

/**
 * What the `mako` server costs the host's thread for each request an HTTP harness makes (Codex, Cursor, Grok,
 * OpenCode, agy, Devin): every POST to `/mako` builds a server and registers every tool before it answers. Prints how
 * long each registrar takes to register its tools, then the milliseconds of a `tools/call` to a tool that answers at
 * once and of a `tools/list`, over the loopback listener as a harness sends them, for one tool alone and for a role's
 * whole server, and the bytes each answers. Services are stubs (`makoRegistrars`): what's timed is the server, not a
 * tool's work.
 *
 * `--simulators` adds the simulator tools, as a Mac that runs simulators for a project that allows them lists them.
 *
 *   npm run bench:mako-mcp [-- --role fin] [--calls 200] [--lists 50] [--simulators]
 */
const { values } = parseArgs({
  options: {
    role: { type: "string", default: "fin" },
    calls: { type: "string", default: "200" },
    lists: { type: "string", default: "50" },
    simulators: { type: "boolean", default: false },
  },
})
const role = z.enum(AGENT_TOOL_ROLES).parse(values.role) satisfies AgentToolRole
const calls = z.coerce.number().int().positive().parse(values.calls)
const lists = z.coerce.number().int().positive().parse(values.lists)

const simulators = values.simulators
const REGISTRARS = ["workspace", "environment", "pull requests", "diff comments", "issues", "thread history", "show", "variables", "agents", "thread", ...simulators ? ["simulators"] : []]

const ping: MakoTools = (server, conversationId) => {
  server.registerTool("bench_ping", { description: "Answers at once.", inputSchema: { n: z.number().optional() } }, () => {
    conversationId()
    return { content: [{ type: "text", text: "pong" }] }
  })
}

function percentile(sorted: readonly number[], share: number): string {
  return (sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0).toFixed(2)
}

const rounds = 30
const spent = REGISTRARS.map(() => 0)
const registrars = makoRegistrars(role, { simulators })
for (let round = -5; round < rounds; round++)
  registrars.forEach((register, index) => {
    const started = performance.now()
    register(new McpServer({ name: "mako", version: "bench" }), () => "conversation", "conversation")
    if (round >= 0) spent[index]! += performance.now() - started
  })
console.log(`\n${role}: registering each registrar's tools, mean of ${rounds} builds after the first five`)
registrars.forEach((_, index) => console.log(`  ${REGISTRARS[index] ?? `registrar ${index}`}: ${(spent[index]! / rounds).toFixed(2)} ms`))
console.log(`  all: ${(spent.reduce((sum, each) => sum + each, 0) / rounds).toFixed(2)} ms`)

async function overHttp(label: string, tools: readonly MakoTools[]) {
  const servers = await startConversationMcp({ authorizeAgent() {} }, async () => null, tools)
  try {
    const grant = servers.mint("binding", "conversation")
    if (!grant.makoUrl) throw new Error("No mako server")
    const url = grant.makoUrl
    let id = 1
    const post = async (method: "tools/call" | "tools/list", params: { name?: string; arguments?: Record<string, number> }) => {
      const response = await fetch(url, {
        method: "POST",
        headers: { authorization: `Bearer ${grant.token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: id++, method, params }),
      })
      return response.text()
    }
    const time = async (what: string, request: () => Promise<string>, count: number) => {
      for (let warm = 0; warm < 10; warm++) await request()
      const ms: number[] = []
      let bytes = 0
      const cpu = process.cpuUsage()
      for (let each = 0; each < count; each++) {
        const started = performance.now()
        bytes = Buffer.byteLength(await request())
        ms.push(performance.now() - started)
      }
      const used = process.cpuUsage(cpu)
      ms.sort((a, b) => a - b)
      console.log(`  ${label} ${what}: p50 ${percentile(ms, 0.5)} ms, p95 ${percentile(ms, 0.95)} ms, ${((used.user + used.system) / count / 1000).toFixed(2)} ms of CPU, ${bytes} bytes`)
    }
    await time("tools/call", () => post("tools/call", { name: "bench_ping", arguments: {} }), calls)
    await time("tools/list", () => post("tools/list", {}), lists)
  } finally {
    servers.close()
  }
}

console.log(`\n${role}: each request over the loopback listener (both ends in this process)`)
await overHttp("one tool", [ping])
await overHttp(`${role}'s server`, [...makoRegistrars(role, { simulators }), ping])
