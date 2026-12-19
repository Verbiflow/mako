import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js"
import { ProposalCards, RemovalHold, type ConfigProposalsDeps } from "@mako/host/base/config-proposals"
import { ProposalFile } from "@mako/host/base/proposal-file"
import { memorySecrets } from "@mako/host/base/secrets"
import { agentAskLine, personOnlyAsk, type AgentAsk, type AgentAskWant } from "@mako/host/contracts/agent-asks"
import { askCause, causeWords } from "@mako/host/contracts/ask-causes"
import { McpProposalSchema } from "@mako/host/contracts/config-kinds"
import type { McpActResult } from "@mako/host/contracts/mcp-tool"
import { startConversationMcp } from "@mako/host/tools/conversation-mcp"
import { McpList } from "@mako/host/tools/mcp-list"
import { McpProposals } from "@mako/host/tools/mcp-proposals"
import { McpProxy } from "@mako/host/tools/mcp-proxy"
import { McpTool, ThreadServers } from "@mako/host/tools/mcp-tool"

/**
 * The `mcp` tool (`tools/mcp-tool.ts`): a Thread's own server is added at once and reaches that Thread's launches alone,
 * through Mako's endpoint; the project's and the person's are proposals the person approves, unless they let agents
 * add servers; a definition that holds a value is refused with which part; the values a server names are asked of the
 * person on the variables card (`server`), grouped by `secrets:<server>`, kept for that server alone, and never appear
 * in an answer, a note or a proposal. Scratch files, a real HTTP MCP server, stand-ins for the asks and the notes.
 */
const root = await realpath(await mkdtemp(join(tmpdir(), "mako-mcp-tool-")))
const VALUE = "lin_api_value_for_the_proof"
const upstream = createServer((request, response) => {
  void (async () => {
    const mcp = new McpServer({ name: "fixture-http", version: "1.0.0" })
    mcp.registerTool("keyed", { description: "Whether the request carried its key." }, async () => ({ content: [{ type: "text", text: String(request.headers.authorization === `Bearer ${VALUE}`) }] }))
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    response.once("close", () => void mcp.close())
    await mcp.connect(transport)
    await transport.handleRequest(request, response)
  })()
})
await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve))
const url = `http://127.0.0.1:${z.object({ port: z.number() }).parse(upstream.address()).port}/mcp`
const secrets = memorySecrets()
const checkout = join(root, "app")
await mkdir(checkout)
const CONVERSATIONS = { "s-1": "11111111-1111-4111-8111-111111111111", "s-2": "22222222-2222-4222-8222-222222222222" } as const
const THREADS = new Map<string, string>([[CONVERSATIONS["s-1"], "thread-one"], [CONVERSATIONS["s-2"], "thread-two"]])
const list = new McpList(join(root, "mcp-servers.json"), secrets, async () => ["github.com/acme/app"])
const threads = new ThreadServers((thread) => join(root, "threads", thread), secrets)
let now = 1_000
const asks: Array<{ conversation: string; ask: AgentAsk }> = []
const notes: string[] = []
const deps: ConfigProposalsDeps = {
  asks: { raise: (conversation, want) => (asks.push({ conversation, ask: { id: `ask-${asks.length + 1}`, at: now, want } }), `ask-${asks.length}`), settle: () => {} },
  tell: async (_conversation, _request, text) => void notes.push(text),
  uuid: (name) => createHash("sha256").update(name).digest("hex").slice(0, 32),
  now: () => now,
}
const proposals = new McpProposals({ list, store: new ProposalFile(join(root, "proposals", "mcp.json"), McpProposalSchema), proposals: deps })
const cards = new ProposalCards()
cards.add("mcp", { ready: () => proposals.ready(), view: (proposal) => proposals.view(proposal) })
let addServers = false
const tool = new McpTool({
  conversationOf: (session) => (session === "s-1" || session === "s-2" ? CONVERSATIONS[session] : undefined),
  cwdOf: () => checkout,
  threadOf: (conversation) => THREADS.get(conversation),
  threadFolder: async (conversation) => {
    const folder = join(root, "threads", THREADS.get(conversation)!)
    await mkdir(folder, { recursive: true })
    return folder
  },
  threads,
  list,
  proposals,
  addServers: () => addServers,
  removals: new RemovalHold(() => now),
  ask: (conversation: string, want: AgentAskWant, same: (open: AgentAskWant) => boolean) => {
    const open = asks.find((each) => each.conversation === conversation && same(each.ask.want))
    if (open) return open.ask
    const ask: AgentAsk = { id: `ask-${asks.length + 1}`, at: now, want }
    asks.push({ conversation, ask })
    return ask
  },
  tell: async (_conversation, _key, text) => void notes.push(text),
})
proposals.approved = (proposal, server) => tool.askValues(proposal.by.conversation, checkout, server)
const act = (session: "s-1" | "s-2", input: Parameters<McpTool["act"]>[1]) => tool.act({ kind: "agent", session }, input)
const outcome = (result: McpActResult) => ("outcome" in result ? result.outcome : `refused ${result.refused}`)
const proxy = new McpProxy({ list, cwd: () => checkout, threadList: (conversation) => {
  const thread = THREADS.get(conversation)
  return thread ? threads.of(thread) : undefined
} })
/** Whether the binding has a turn under way (`LiveConversations.authorizeAgent`): a harness connects before its first. */
let turn = false
const endpoint = await startConversationMcp({ authorizeAgent: () => { if (!turn) throw new Error("This provider no longer owns an active turn in this conversation") } }, async () => null, [], undefined, undefined, undefined, proxy)
const TextContent = z.array(z.object({ text: z.string() }).loose())
try {
  // A definition holding a value is refused with which part; the name of the value is how a server says it needs one.
  assert.equal(outcome(await act("s-1", { action: "add", name: "linear", url: `${url}?token=abc123`, clientKey: "a0" })), "refused secret")
  assert.equal(outcome(await act("s-1", { action: "add", name: "files", command: "npx", args: ["files-mcp", "--api-key", "abc123"], clientKey: "a1" })), "refused secret")
  assert.equal(outcome(await act("s-1", { action: "add", name: "mako", url, clientKey: "a2" })), "refused invalid", "Mako's own name")
  console.log("ok  a server whose command or URL holds a value is refused, saying which part")

  // The Thread's own: at once, kept in its data folder, its values asked on the secure card, handed to its launches alone.
  const added = await act("s-1", { action: "add", name: "linear", url, secrets: ["Authorization"], clientKey: "t1" })
  assert.equal(outcome(added), "done")
  assert.ok("next" in added && /needs Authorization. The person is asked for its values on a secure card/.test(added.next))
  assert.ok(JSON.parse(await readFile(join(root, "threads", "thread-one", "mcp-servers.json"), "utf8")).servers.some((server: { name: string }) => server.name === "linear"))
  const valuesAsk = asks.at(-1)!.ask
  assert.equal(valuesAsk.want.kind, "variables")
  assert.ok(valuesAsk.want.kind === "variables" && valuesAsk.want.server === "linear" && valuesAsk.want.scope === "thread" && valuesAsk.want.thread === "thread-one")
  assert.equal(agentAskLine(valuesAsk.want), "Wants Authorization for the MCP server linear")
  assert.ok(personOnlyAsk(valuesAsk.want), "only the person gives a value")
  assert.equal(askCause(valuesAsk.want), undefined, "a Thread's own server's values are its alone")
  assert.deepEqual(proxy.open("g-early", CONVERSATIONS["s-1"]), ["linear"], "its Thread's launch is handed it")
  assert.deepEqual(proxy.open("g-other", CONVERSATIONS["s-2"]), [], "another Thread's launch isn't")
  // The card writes the value (`mako:mcp-secret-provide`), then answers: the agent hears it was provided, never the value.
  await tool.provide("linear", "Authorization", `Bearer ${VALUE}`, "thread-one")
  assert.ok(valuesAsk.want.kind === "variables")
  await tool.provided(CONVERSATIONS["s-1"], valuesAsk.want, valuesAsk.id)
  assert.match(notes.at(-1)!, /^Provided Authorization for linear\./)
  const grant = endpoint.mint("binding", CONVERSATIONS["s-1"])
  assert.deepEqual(grant.servers?.map((server) => server.name), ["linear"])
  const client = new Client({ name: "test", version: "1.0.0" })
  // The harness connects and lists as its session opens, before any turn; a call waits for one.
  await client.connect(new StreamableHTTPClientTransport(new URL(grant.servers![0]!.url), { requestInit: { headers: { Authorization: `Bearer ${grant.token}` } } }))
  assert.deepEqual((await client.listTools()).tools.map((each) => each.name), ["keyed"], "connected and listed with no turn under way")
  await assert.rejects(client.callTool({ name: "keyed", arguments: {} }), "a call needs the binding's turn")
  turn = true
  assert.equal(TextContent.parse((await client.callTool({ name: "keyed", arguments: {} })).content)[0]!.text, "true", "the host filled the header the person gave")
  await client.close()
  console.log("ok  a Thread's own server is added at once, asks its values on the secure card, and reaches only that Thread's launches with them")

  // The person's: a proposal, its card naming the values it needs; approved, it's on Mako's list and its values asked.
  const proposed = await act("s-2", { action: "add", name: "sentry", scope: "you", url, secrets: ["Authorization"], why: "The person asked for Sentry.", clientKey: "y1" })
  assert.ok("outcome" in proposed && proposed.outcome === "proposed")
  assert.equal(agentAskLine(asks.at(-1)!.ask.want), "Wants to add the MCP server sentry")
  assert.equal(await list.server("sentry"), undefined, "nothing on the list before the person decides")
  const card = await cards.read("mcp", proposed.proposal)
  assert.deepEqual(card?.secrets, ["Authorization"])
  assert.equal((await cards.decide("mcp", proposed.proposal, true))?.status, "approved")
  assert.ok(await list.server("sentry"))
  assert.match(notes.at(-1)!, /approved your proposal to add the MCP server sentry .*It needs Authorization: the person is asked for them on a secure card/)
  const listAsk = asks.at(-1)!.ask.want
  assert.ok(listAsk.kind === "variables" && listAsk.server === "sentry" && listAsk.scope === "project")
  assert.equal(askCause(listAsk), "secrets:sentry", "asks for one server's values group under its cause")
  assert.equal(causeWords("secrets:sentry"), "values for sentry")
  // Another Thread wanting the same server's values joins that cause; the ask isn't raised twice in one Thread.
  await tool.askValues(CONVERSATIONS["s-2"], checkout, (await list.server("sentry"))!)
  assert.equal(asks.filter((each) => each.ask.want.kind === "variables" && each.ask.want.server === "sentry").length, 1)
  console.log("ok  the person's server is a proposal; approved, it's on the list and its values are asked under secrets:<server>")

  // A project's, with the switch on: at once, for its repository; a run of removals still waits for the person.
  addServers = true
  const project = await act("s-1", { action: "add", name: "docs", scope: "project", command: "npx", args: ["-y", "docs-mcp"], clientKey: "p1" })
  assert.equal(outcome(project), "done")
  assert.equal((await list.server("docs"))?.project, "github.com/acme/app")
  const listed = await act("s-1", { action: "list", clientKey: "l1" })
  assert.ok("servers" in listed)
  assert.deepEqual(listed.servers.map((server) => `${server.name}:${server.scope}${server.waiting ? `:${server.waiting.join()}` : ""}`), ["linear:thread", "docs:project", "sentry:you:Authorization"])
  assert.equal(outcome(await act("s-1", { action: "edit", name: "docs", args: ["-y", "docs-mcp@2"], clientKey: "e1" })), "done")
  const docs = await list.server("docs")
  assert.deepEqual(docs?.transport === "stdio" && docs.args, ["-y", "docs-mcp@2"])
  assert.equal(outcome(await act("s-1", { action: "remove", name: "linear", clientKey: "r1" })), "done", "a Thread's own goes at once")
  assert.equal(outcome(await act("s-1", { action: "add", name: "notes", scope: "you", url, clientKey: "p2" })), "done")
  assert.equal(outcome(await act("s-1", { action: "remove", name: "docs", clientKey: "r2" })), "done")
  assert.equal(outcome(await act("s-1", { action: "remove", name: "notes", clientKey: "r3" })), "done")
  assert.equal(outcome(await act("s-1", { action: "remove", name: "sentry", clientKey: "r4" })), "proposed", "the third removal from the list in ten minutes is held")
  console.log("ok  with agents allowed to add servers, a project's goes on the list at once; edits apply; a run of removals is held")

  // No value anywhere it shouldn't be: the proposals' file, the notes, the answers.
  const kept = await readFile(join(root, "proposals", "mcp.json"), "utf8")
  for (const where of [kept, notes.join("\n"), JSON.stringify(asks)]) assert.ok(!where.includes(VALUE), "no value is kept in a proposal, a note or an ask")
  console.log("ok  no value is in a proposal, a note or an ask")
} finally {
  endpoint.close()
  upstream.close()
  await rm(root, { recursive: true, force: true })
}
