import assert from "node:assert/strict"
import { mkdtemp, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { MAKO_COMPUTER_SERVER, MAKO_THREAD_SERVER, withoutFieldWords } from "@mako/host/contracts/mcp-reach"
import { antigravityAcp } from "@mako/host/harnesses/antigravity/acp"
import { startConversationMcp } from "@mako/host/tools/conversation-mcp"
import { fitTools, ToolListings, listedBytes, OVERFLOW_RESERVE, type HandedServer } from "@mako/host/tools/tool-overflow"
import { makoRegistrars } from "./lib/mako-tool-list.ts"

/**
 * A harness that keeps only what fits its tool budget (agy) is handed Mako's own servers and those of the person's that
 * fit, in order; the rest are reached through `mako`'s `more_tools` and `call_tool`, which Mako serves by running them
 * itself (`tools/tool-overflow.ts`). The person's servers here are stdio fixtures of a given size.
 */
const root = await realpath(await mkdtemp(join(tmpdir(), "mako-tool-overflow-")))
const fixture = join(import.meta.dirname, "fixtures", "mcp-proxy", "large-server.mjs")
const stdio = (name: string, tools: number, bytes: number): HandedServer => ({ name, command: process.execPath, args: [fixture, name, String(tools), String(bytes)], env: [] })
const budget = antigravityAcp.layer.toolBudget!.bytes
const endpoint = await startConversationMcp({ authorizeAgent: () => {} }, async () => null, makoRegistrars("thread", { fullAccess: true }))
const launch = { cwd: root, env: { PATH: process.env.PATH } }
const TextContent = z.array(z.object({ type: z.literal("text"), text: z.string() }).loose())
const text = (result: Awaited<ReturnType<Client["callTool"]>>) => TextContent.parse(result.content).map((each) => each.text).join("\n")

async function connect(url: string, token: string): Promise<Client> {
  const client = new Client({ name: "test", version: "1.0.0" })
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }))
  return client
}

try {
  const conversation = "22222222-2222-4222-8222-222222222222"
  const grant = endpoint.mint("binding", conversation)
  assert.ok(grant.makoUrl && grant.fitTools)
  const headers = [{ name: "Authorization", value: `Bearer ${grant.token}` }]
  const mako: HandedServer = { type: "http", name: MAKO_THREAD_SERVER, url: withoutFieldWords(grant.makoUrl), headers }
  const computer: HandedServer = { type: "http", name: MAKO_COMPUTER_SERVER, url: grant.computerUrl, headers }
  const small = stdio("small", 2, 400)
  const large = ["alpha", "beta", "gamma"].map((name) => stdio(name, 10, 1500))
  const missing: HandedServer = { name: "gone", command: join(root, "no-such-server"), args: [], env: [] }
  // A failed measurement of either built-in used to admit 61,494 bytes against a 56,000 byte budget.
  class Measurements extends ToolListings {
    failed?: string
    override async own(server: HandedServer) {
      if (server.name === this.failed) throw new Error("unavailable")
      return { tools: [], at: 0, bytes: server.name === MAKO_THREAD_SERVER ? 42_000 : 1494 }
    }
    override async listing(server: HandedServer) {
      return { tools: [], at: 0, bytes: server === small ? 10_706 : 18_000 }
    }
  }
  const measurements = new Measurements()
  const fit = (others: HandedServer[], limit = budget) => fitTools([mako, computer, ...others], limit, launch, measurements)
  assert.equal((await fit([small])).bytes, budget)
  assert.equal((await fit([small], budget - 1)).kept.length, 1)
  for (const failed of [mako, computer]) {
    measurements.failed = failed.name
    for (const others of [[large[0]!], [small, ...large], []]) {
      const result = await fit(others)
      assert.deepEqual(result.handed.map(({ name }) => name), [mako.name, computer.name])
      assert.deepEqual(result.kept.map(({ server }) => server.name), others.map(({ name }) => name))
      assert.equal(result.bytes, budget)
    }
  }

  // One URL can serve different grants. Even a cached tools/list must not bypass the grant.
  const listings = new ToolListings()
  const remote = { ...mako, name: "remote" }
  assert.ok(await listings.listing(remote, launch))
  const denied = await listings.listing({ ...remote, headers: [{ name: "Authorization", value: "" }] }, launch)
  assert.ok(!denied, "a different grant gets no tools")

  const handed = await grant.fitTools([mako, computer, small, ...large, missing], budget, launch)
  assert.deepEqual(handed.map((server) => server.name), [MAKO_THREAD_SERVER, MAKO_COMPUTER_SERVER, "small"], "Mako's own first, then what fits; the large and the unreachable stay out")
  console.log("ok  Mako's servers and a small server of the person's are handed; three large ones and an unreachable one aren't")

  const client = await connect(mako.url, grant.token)
  const { tools } = await client.listTools()
  const reach = tools.filter((tool) => tool.name === "more_tools" || tool.name === "call_tool")
  assert.equal(reach.length, 2, "mako lists more_tools and call_tool")
  const more = reach.find((tool) => tool.name === "more_tools")!
  for (const name of ["alpha", "beta", "gamma", "gone", "beta_tool_7"]) assert.ok(more.description?.includes(name), `more_tools names ${name}`)
  assert.ok(listedBytes(reach) <= OVERFLOW_RESERVE, `the two tools list ${listedBytes(reach)} bytes, within the ${OVERFLOW_RESERVE} kept for them`)
  const computerClient = await connect(grant.computerUrl, grant.token)
  const handedBytes = listedBytes(tools) + listedBytes((await computerClient.listTools()).tools) + 2 * 400
  await computerClient.close()
  assert.ok(handedBytes < budget, `what's handed lists ${handedBytes} bytes of agy's ${budget}`)
  console.log(`ok  mako lists more_tools and call_tool (${listedBytes(reach)} bytes), naming every server and tool kept out`)

  const found = text(await client.callTool({ name: "more_tools", arguments: { words: "beta_tool_7" } }))
  assert.match(found, /## beta beta_tool_7\nbeta tool 7:/)
  assert.match(found, /input: \{"type":"object"/)
  const searched = text(await client.callTool({ name: "more_tools", arguments: { words: "gamma record", server: "gamma" } }))
  assert.match(searched, /## gamma gamma_tool_1/)
  assert.doesNotMatch(searched, /alpha/)
  const everything = text(await client.callTool({ name: "more_tools", arguments: {} }))
  assert.match(everything, /- alpha alpha_tool_10: alpha tool 10:/)
  assert.match(everything, /gone couldn't be reached/)
  console.log("ok  more_tools finds a tool by name or words and gives its description and schema; an unreachable server says so")

  const called = text(await client.callTool({ name: "call_tool", arguments: { server: "beta", tool: "beta_tool_7", arguments: { id: "x1" } } }))
  assert.equal(called, `CALLED beta beta_tool_7 {"id":"x1"}`)
  const wrong = await client.callTool({ name: "call_tool", arguments: { server: "small", tool: "small_tool_1" } })
  assert.equal(wrong.isError, true, "a server that was handed isn't reached here")
  console.log("ok  call_tool runs a kept server's tool with its arguments")
  await client.close()

  // Room for everything: nothing is kept, and mako lists neither tool.
  const roomy = endpoint.mint("binding-roomy", conversation)
  const roomyMako: HandedServer = { type: "http", name: MAKO_THREAD_SERVER, url: withoutFieldWords(roomy.makoUrl!), headers: [{ name: "Authorization", value: `Bearer ${roomy.token}` }] }
  assert.deepEqual((await roomy.fitTools!([roomyMako, small, large[0]!], 200_000, launch)).map((server) => server.name), [MAKO_THREAD_SERVER, "small", "alpha"])
  const roomyClient = await connect(roomyMako.url, roomy.token)
  assert.ok(!(await roomyClient.listTools()).tools.some((tool) => tool.name === "more_tools" || tool.name === "call_tool"))
  await roomyClient.close()
  console.log("ok  with room for every server, all are handed and mako lists no more_tools")

  // By priority: room for one large server goes to the first.
  const ordered = endpoint.mint("binding-ordered", conversation)
  const orderedMako: HandedServer = { type: "http", name: MAKO_THREAD_SERVER, url: withoutFieldWords(ordered.makoUrl!), headers: [{ name: "Authorization", value: `Bearer ${ordered.token}` }] }
  const makoBytes = listedBytes((await (await connect(orderedMako.url, ordered.token)).listTools()).tools)
  const room = makoBytes + OVERFLOW_RESERVE + 16_000
  assert.deepEqual((await ordered.fitTools!([orderedMako, large[2]!, large[0]!, small], room, launch)).map((server) => server.name), [MAKO_THREAD_SERVER, "gamma", "small"])
  console.log("ok  servers fit in the order given: the first large one, then a small one that still fits")

  // However many servers are kept, the two tools stay within what's kept for them.
  const crowded = endpoint.mint("binding-crowded", conversation)
  const crowdedMako: HandedServer = { type: "http", name: MAKO_THREAD_SERVER, url: withoutFieldWords(crowded.makoUrl!), headers: [{ name: "Authorization", value: `Bearer ${crowded.token}` }] }
  const many = Array.from({ length: 60 }, (_, index): HandedServer => ({ name: `a-server-with-a-rather-long-name-${index}`, command: join(root, "no-such-server"), args: [], env: [] }))
  await crowded.fitTools!([crowdedMako, ...large, ...many], budget, launch)
  const crowdedClient = await connect(crowdedMako.url, crowded.token)
  const crowdedReach = (await crowdedClient.listTools()).tools.filter((tool) => tool.name === "more_tools" || tool.name === "call_tool")
  assert.ok(listedBytes(crowdedReach) <= OVERFLOW_RESERVE, `with 63 servers kept the two tools list ${listedBytes(crowdedReach)} bytes`)
  assert.match(crowdedReach.find((tool) => tool.name === "more_tools")!.description!, /alpha \(10 tools\).*and \d+ more/)
  await crowdedClient.close()
  console.log(`ok  with 63 servers kept, more_tools counts them and lists ${listedBytes(crowdedReach)} bytes`)

  // A revoked grant's kept servers are closed, and its tools answer nothing.
  endpoint.revoke("binding", conversation)
  await assert.rejects(connect(mako.url, grant.token))
  console.log("ok  a revoked grant reaches no kept server")
} finally {
  endpoint.close()
  await rm(root, { recursive: true, force: true })
}
