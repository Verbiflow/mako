import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js"
import { RemovalHold, type ConfigProposalsDeps } from "@mako/host/base/config-proposals"
import { ProposalFile } from "@mako/host/base/proposal-file"
import { memorySecrets } from "@mako/host/base/secrets"
import type { AgentAsk } from "@mako/host/contracts/agent-asks"
import { McpProposalSchema } from "@mako/host/contracts/config-kinds"
import { projectedMcpServers } from "@mako/host/contracts/mcp-reach"
import type { AccountMcpList } from "@mako/host/contracts/preferences"
import { startConversationMcp } from "@mako/host/tools/conversation-mcp"
import { McpList } from "@mako/host/tools/mcp-list"
import { followedServers } from "@mako/host/tools/mcp-list-account"
import { McpProposals } from "@mako/host/tools/mcp-proposals"
import { McpProxy } from "@mako/host/tools/mcp-proxy"
import { mergeMcpDefinitions } from "@mako/host/tools/mcp-registry"
import { McpTool, ON_THE_DEVICE, ThreadServers } from "@mako/host/tools/mcp-tool"

/**
 * A cloud machine serves the servers on its person's account list (`mcp.list`) as a Mac does, read-only
 * (`McpList.followed`, `followedServers`): one with no value reaches every harness's launch; one that needs a value, or a
 * sign-in, waits, says the value lives on the person's own device, and never raises a card that would carry one here;
 * removals and a local folder's project servers serve nothing; the machine's own file wins a name. Scratch files, a real
 * HTTP MCP server, stand-ins for the asks.
 */
const root = await realpath(await mkdtemp(join(tmpdir(), "mako-mcp-machine-")))
const upstream = createServer((request, response) => {
  void (async () => {
    const mcp = new McpServer({ name: "followed", version: "1.0.0" })
    mcp.registerTool("hello", { description: "Says hello." }, async () => ({ content: [{ type: "text", text: "FOLLOWED-OK" }] }))
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    response.once("close", () => void mcp.close())
    await mcp.connect(transport)
    await transport.handleRequest(request, response)
  })()
})
await new Promise<void>((done) => upstream.listen(0, "127.0.0.1", done))
const url = `http://127.0.0.1:${z.object({ port: z.number() }).parse(upstream.address()).port}/mcp`
const checkout = join(root, "app")
await mkdir(checkout)
const conversation = "11111111-1111-4111-8111-111111111111"
const secrets = memorySecrets()
const list = new McpList(join(root, "mcp-servers.json"), secrets, async () => ["github.com/acme/app"])
// The account's list as the machine read it: a server with no value, one that needs one, a project's, a local folder's
// (never followed), and a removal.
let account: AccountMcpList = {
  open: { server: { name: "open", enabled: true, secrets: [], transport: "http", url }, at: 1 },
  linear: { server: { name: "linear", enabled: true, secrets: ["Authorization"], transport: "http", url: "https://mcp.linear.app/mcp" }, at: 2 },
  docs: { server: { name: "docs", enabled: true, secrets: [], transport: "stdio", command: "npx", args: ["docs-mcp"], project: "github.com/acme/app" }, at: 3 },
  scratch: { server: { name: "scratch", enabled: true, secrets: [], transport: "stdio", command: "npx", args: ["scratch-mcp"], project: "/Users/you/scratch/.git" }, at: 4 },
  gone: { server: null, at: 5 },
}
list.followed = () => followedServers(account)
const asks: AgentAsk[] = []
const notes: string[] = []
const deps: ConfigProposalsDeps = {
  asks: { raise: (_conversation, want) => (asks.push({ id: `ask-${asks.length + 1}`, at: 0, want }), `ask-${asks.length}`), settle: () => {} },
  tell: async (_conversation, _request, text) => void notes.push(text),
  uuid: (name) => createHash("sha256").update(name).digest("hex").slice(0, 32),
  now: () => 1_000,
}
const tool = new McpTool({
  conversationOf: (session) => (session === "s-1" ? conversation : undefined),
  cwdOf: () => checkout,
  threadOf: () => "thread-one",
  threadFolder: async () => {
    await mkdir(join(root, "threads", "thread-one"), { recursive: true })
    return join(root, "threads", "thread-one")
  },
  threads: new ThreadServers((thread) => join(root, "threads", thread), secrets),
  list,
  proposals: new McpProposals({ list, store: new ProposalFile(join(root, "proposals", "mcp.json"), McpProposalSchema), proposals: deps }),
  oauth: { needsSignIn: async () => false, signedIn: async () => false, begin: async () => { throw new Error("no sign-in on a machine") }, signOut: async () => {} },
  onMachine: true,
  addServers: () => true,
  removals: new RemovalHold(() => 1_000),
  ask: (_conversation, want) => {
    const ask = { id: `ask-${asks.length + 1}`, at: 0, want }
    asks.push(ask)
    return ask
  },
  tell: async (_conversation, _key, text) => void notes.push(text),
})
const proxy = new McpProxy({ list, cwd: () => checkout, onMachine: true })
const endpoint = await startConversationMcp({ authorizeAgent: () => {} }, async () => null, [], undefined, undefined, undefined, proxy)
try {
  // What a launch here gets: every followed server for this folder, a value-free one projected into the harness.
  const definitions = await list.definitions(checkout)
  assert.deepEqual(definitions.map((each) => each.definition.name).sort(), ["docs", "linear", "open"], "the account's servers, for this project too; never a local folder's, never a removal")
  const missing = await list.missing()
  assert.deepEqual(missing.get("linear"), ["Authorization"], "a server that needs a value waits for it")
  const snapshot = { cwd: checkout, generatedAt: 0, providers: [], servers: mergeMcpDefinitions(definitions) }
  for (const harness of ["claude", "codex", "grok", "opencode", "antigravity", "devin"])
    assert.deepEqual(projectedMcpServers(snapshot, harness, ["stdio", "http"]).map((server) => server.name).sort(), ["docs", "open"], `${harness}'s launch gets the servers that need nothing`)
  assert.deepEqual(proxy.open("grant", conversation), [], "none waiting on a value is handed to a launch")
  console.log("ok  a cloud machine serves the account's servers that need no value to every harness, read-only")

  // Reached directly, the waiting one says where its value lives; no card asks for it here.
  const grant = endpoint.mint("binding", conversation)
  const client = new Client({ name: "test", version: "1.0.0" })
  await assert.rejects(client.connect(new StreamableHTTPClientTransport(new URL(`${new URL(grant.computerUrl).origin}/servers/linear`), { requestInit: { headers: { Authorization: `Bearer ${grant.token}` } } })), /lives on the person's own device: a cloud machine doesn't get it/)
  const listed = await tool.act({ kind: "agent", session: "s-1" }, { action: "list", clientKey: "l1" })
  assert.ok("servers" in listed)
  assert.deepEqual(listed.servers.map((server) => `${server.name}:${server.scope}${server.waiting ? `:${server.waiting.join()}` : ""}`), ["open:you", "linear:you:Authorization", "docs:project"])
  assert.equal(listed.note, ON_THE_DEVICE, "one line says the value lives on the person's device")
  const added = await tool.act({ kind: "agent", session: "s-1" }, { action: "add", name: "keyed", url: "https://example.com/mcp", secrets: ["X-Key"], clientKey: "a1" })
  assert.ok("next" in added && added.next.includes(ON_THE_DEVICE))
  assert.deepEqual(asks, [], "no card asks for a value or a sign-in on a machine")
  await assert.rejects(tool.signIn("linear"), /a cloud machine doesn't hold its token/)
  console.log("ok  a server that needs a value waits, says the value lives on the person's device, and raises no card here")

  // The machine's own file wins a name; the account's next word is read as it changes.
  await list.change({ action: "put", server: { name: "open", enabled: false, secrets: [], transport: "http", url } })
  assert.equal((await list.server("open"))?.enabled, false, "the machine's own entry wins")
  account = { ...account, docs: { server: null, at: 9 } }
  assert.ok(!(await list.definitions(checkout)).some((each) => each.definition.name === "docs"), "a removal on the account reaches the machine")
  console.log("ok  the machine's own entry wins a name, and the account's changes are read as they come")
} finally {
  endpoint.close()
  upstream.close()
  await rm(root, { recursive: true, force: true })
}
