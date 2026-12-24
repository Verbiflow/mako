import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { z } from "zod"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { memorySecrets } from "@mako/host/base/secrets"
import { GrantedSecrets } from "@mako/host/base/secret-grants"
import { openedSecrets } from "@mako/host/base/host-secrets"
import { McpList } from "@mako/host/tools/mcp-list"
import { McpProxy, type HandedStdio } from "@mako/host/tools/mcp-proxy"
import { McpFailures, TRIES } from "@mako/host/tools/mcp-failures"
import { StdioListings, stdioKey } from "@mako/host/tools/stdio-listings"
import { ownStdioServers, throughMakoEndpoint } from "@mako/host/tools/handed-stdio"
import { startConversationMcp } from "@mako/host/tools/conversation-mcp"
import type { McpRegistrySnapshot, McpServerRecord } from "@mako/host/contracts/mcp-skills-integrations"

/**
 * A stdio server a harness would start itself, served on Mako's endpoint instead (`McpProxy.openStdio`, `LazyStdio`):
 * the first launch starts it as its harness connects and keeps what it answered; every launch after answers the
 * handshake and the listing from that and starts it only on the first call, with the same tools and the same answers.
 * A server that fails launch after launch waits, and is handed to no harness until it's tried again; one that asks its
 * client what Mako's endpoint can't pass on goes back to its harness.
 */
const root = await realpath(await mkdtemp(join(tmpdir(), "mako-lazy-stdio-")))
const checkout = join(root, "checkout")
await mkdir(checkout)
const conversation = "22222222-2222-4222-8222-222222222222"
const listingsFile = join(root, "mcp-stdio-listings.json")
const listings = new StdioListings(listingsFile)
let now = Date.now()
const failures = new McpFailures(join(root, "mcp-failures.json"), () => now)
const proxy = new McpProxy({ list: new McpList(join(root, "mcp-servers.json"), openedSecrets(() => new GrantedSecrets(memorySecrets()))), cwd: (id) => (id === conversation ? checkout : undefined), listings, failures })
const endpoint = await startConversationMcp({ authorizeAgent: () => {} }, async () => null, [], undefined, undefined, undefined, proxy)
const FIXTURE = join(import.meta.dirname, "fixtures", "mcp-proxy", "lazy-server.mjs")
const VALUE = "a-value-only-the-server-sees"
const digest = createHash("sha256").update(VALUE).digest("hex").slice(0, 12)

/** A server as a harness's file would hold it, and the file its starts are counted in. */
function server(name: string, mode = "serve") {
  const starts = join(root, `${name}.starts`)
  return {
    handed: { name, command: process.execPath, args: [FIXTURE, starts, mode], envNames: ["FIXTURE_VALUE"], values: async () => ({ FIXTURE_VALUE: VALUE }), env: { PATH: process.env.PATH ?? "", HOME: root } } satisfies HandedStdio,
    starts: async () => (await readFile(starts, "utf8").catch(() => "")).split("\n").filter(Boolean).length,
  }
}
let bindings = 0
async function launch(handed: HandedStdio) {
  const binding = `binding-${++bindings}`
  const grant = endpoint.mint(binding, conversation)
  const url = await grant.stdio!(handed)
  const connect = async () => {
    assert.ok(url, `${handed.name} is served on Mako's endpoint`)
    // As Claude Code does: it answers roots and elicitation.
    const client = new Client({ name: "harness", version: "1.0.0" }, { capabilities: { roots: {}, elicitation: {} } })
    await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${grant.token}` } } }))
    return client
  }
  /** One request as a harness posts it before connecting (Claude Code asks `server/discover` first). */
  const post = async (method: string) => {
    const response = await fetch(url!, { method: "POST", headers: { Authorization: `Bearer ${grant.token}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 7, method, params: {} }) })
    return { status: response.status, body: await response.json() }
  }
  return { url, connect, post, close: () => endpoint.revoke(binding, conversation) }
}
async function until(done: () => Promise<boolean>, what: string): Promise<void> {
  for (const started = Date.now(); !(await done()); await new Promise((resolve) => setTimeout(resolve, 20)))
    if (Date.now() - started > 10_000) throw new Error(`timed out waiting: ${what}`)
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 300))
const Text = z.array(z.object({ text: z.string() }).loose())
const text = (result: Awaited<ReturnType<Client["callTool"]>>) => Text.parse(result.content)[0]!.text

try {
  const lazy = server("lazy")
  // The first launch: nothing is kept, so it starts as its harness connects, and what it answers is kept.
  const first = await launch(lazy.handed)
  await until(async () => (await lazy.starts()) === 1, "the first launch starts it")
  const discovered = await first.post("server/discover")
  assert.equal(discovered.status, 200)
  const firstClient = await first.connect()
  const tools = (await firstClient.listTools()).tools.map((tool) => tool.name)
  assert.deepEqual(tools, ["echo", "roots", "ask"])
  const instructions = firstClient.getInstructions()
  assert.equal(text(await firstClient.callTool({ name: "echo", arguments: { text: "one" } })), `ECHO one ${digest} ${checkout}`, "started in the Thread's checkout with its own value")
  assert.equal(await lazy.starts(), 1)
  await firstClient.close()
  first.close()
  console.log("ok  a server with nothing kept starts as its harness connects, and what it answered is kept")

  // Every launch after: the handshake and the listing come from what was kept, and nothing starts until a call.
  const second = await launch(lazy.handed)
  assert.deepEqual(await second.post("server/discover"), discovered, "what's asked before the handshake is answered as the server answered it")
  const client = await second.connect()
  assert.deepEqual((await client.listTools()).tools.map((tool) => tool.name), tools, "the same tools")
  assert.equal(client.getInstructions(), instructions, "the same instructions")
  await settle()
  assert.equal(await lazy.starts(), 1, "connecting and listing started nothing")
  const called = performance.now()
  assert.equal(text(await client.callTool({ name: "echo", arguments: { text: "two" } })), `ECHO two ${digest} ${checkout}`, "the same answer")
  console.log(`ok  a launch with its listing kept starts the server on its first call (${Math.round(performance.now() - called)} ms), not as its harness connects`)
  assert.equal(await lazy.starts(), 2)
  assert.equal(JSON.parse(text(await client.callTool({ name: "roots", arguments: {} })))[0].uri, pathToFileURL(checkout).href, "a server that asks for roots hears the Thread's checkout")
  assert.equal(await lazy.starts(), 2, "one process for the launch")
  console.log("ok  a server that asks for its client's roots is told the Thread's checkout")
  await client.close()
  second.close()

  // Kept across hosts: a new host reads what this one learned.
  await listings.flush()
  const kept = await new StdioListings(listingsFile).get(stdioKey(lazy.handed))
  assert.ok(kept && Object.keys(kept.hello).length === 1 && kept.lists["tools/list"], "its handshake and listing are kept in the file")
  assert.ok(!JSON.stringify(kept).includes(VALUE) && !(await readFile(listingsFile, "utf8")).includes(VALUE), "no value is kept")
  console.log("ok  what a server answered is kept between hosts, and no value with it")

  // A server that asks its client what Mako's endpoint can't pass on goes back to its harness from the next launch.
  const asking = server("asking")
  const asked = await launch(asking.handed)
  const askClient = await asked.connect()
  assert.match(text(await askClient.callTool({ name: "ask", arguments: {} })), /^refused/)
  await askClient.close()
  asked.close()
  await until(async () => Boolean((await listings.get(stdioKey(asking.handed)))?.asks), "it's marked as asking")
  assert.equal((await launch(asking.handed)).url, undefined, "a server that asks is left to its harness")
  console.log("ok  a server that asks its client something Mako can't pass on is left to its harness from then on")

  // A server that fails launch after launch waits, then is tried again; a start that answers forgets its failures.
  const failing = server("failing", "exit")
  const key = stdioKey(failing.handed)
  for (let attempt = 1; attempt <= TRIES; attempt++) {
    const failed = await launch(failing.handed)
    await assert.rejects(failed.connect(), /failing didn't start: it exited before answering/, "its harness hears why it didn't start")
    await until(async () => (await failures.backoff(key)) !== undefined || attempt < TRIES, "it waits after its last try")
    failed.close()
  }
  const waiting = await failures.backoff(key)
  assert.ok(waiting, "it waits after failing every try")
  assert.equal(waiting.failures, TRIES)
  assert.equal(waiting.reason, "it exited before answering")
  assert.equal((await launch(failing.handed)).url, undefined, "a waiting server is handed to no launch")
  const startsWhileWaiting = await failing.starts()
  console.log(`ok  a server that fails ${TRIES} launches in a row waits, and says why: ${waiting.reason}`)
  // Its record in the snapshot says so, and the harness is told not to start its own copy.
  const file = join(root, "claude.json")
  await writeFile(file, JSON.stringify({ mcpServers: { failing: { command: failing.handed.command, args: failing.handed.args, env: { FIXTURE_VALUE: VALUE } }, lazy: { command: lazy.handed.command, args: lazy.handed.args, env: { FIXTURE_VALUE: VALUE } }, off: { command: "node", args: ["off.js"], disabled: true }, expands: { command: "node", args: ["x.js"], env: { TOKEN: "${TOKEN}" } } } }))
  const record = (name: string, extra: Partial<McpServerRecord> = {}): McpServerRecord => ({ id: name, name, transport: "stdio", command: name === "off" ? "node" : name === "expands" ? "node" : process.execPath, args: name === "off" ? ["off.js"] : name === "expands" ? ["x.js"] : name === "failing" ? failing.handed.args : lazy.handed.args, envNames: name === "off" ? [] : name === "expands" ? ["TOKEN"] : ["FIXTURE_VALUE"], headerNames: [], portable: false, origins: [{ provider: "claude", account: "default", scope: "user", provenance: file, ...name === "off" && { enabled: false } }], ...extra })
  const snapshot: McpRegistrySnapshot = { cwd: checkout, generatedAt: now, providers: [], servers: [record("failing", { waiting, availability: "unavailable" }), record("lazy"), record("off"), record("expands")] }
  const own = await ownStdioServers(snapshot, "claude", "named-map")
  assert.deepEqual(own.handed.map((each) => each.name), ["lazy"], "only a server written out whole, on and not waiting, is handed")
  assert.deepEqual(own.off.sort(), ["failing", "off"], "one shown off and one waiting are kept from starting")
  assert.deepEqual(await own.handed[0]!.values(), { FIXTURE_VALUE: VALUE }, "its values are read from its harness's file as it starts")
  console.log("ok  a harness's own servers: the whole ones are handed, one off or waiting is kept from starting, one that names a variable stays the harness's")

  // Try again forgets its failures: the next launch starts it.
  await failures.forgetNamed("failing")
  assert.equal(await failures.backoff(key), undefined)
  const retried = await launch(failing.handed)
  assert.ok(retried.url, "after Try again a launch hands it again")
  await until(async () => (await failing.starts()) > startsWhileWaiting, "it's tried again")
  retried.close()
  // And past its wait, a launch tries it once more by itself.
  for (let attempt = 0; attempt < TRIES; attempt++) await failures.failed(key, "failing", "it exited before answering")
  assert.ok(await failures.backoff(key))
  now += 11 * 60_000
  assert.equal(await failures.backoff(key), undefined, "ten minutes on it may be tried again")
  await failures.failed(key, "failing", "it exited before answering")
  now += 11 * 60_000
  assert.ok(await failures.backoff(key), "failing again, it waits twice as long")
  console.log("ok  Try again forgets a waiting server's failures, and one past its wait is tried again, waiting longer after each failure")

  // A projected server over ACP: handed on Mako's endpoint under its name, with the grant's token.
  const projected = await throughMakoEndpoint([{ name: "lazy", command: lazy.handed.command, args: [...lazy.handed.args], env: [{ name: "FIXTURE_VALUE", value: VALUE }] }, { type: "http", name: "remote", url: "https://example.com/mcp", headers: [] }], endpoint.mint("acp", conversation), {})
  assert.equal(projected[0]!.name, "lazy")
  assert.ok("type" in projected[0]! && projected[0].type === "http" && projected[0].url.includes("/servers/lazy") && projected[0].headers[0]!.name === "Authorization", "a stdio server is handed as Mako's endpoint")
  assert.ok(!JSON.stringify(projected).includes(VALUE), "with no value in what the harness is handed")
  assert.deepEqual(projected[1], { type: "http", name: "remote", url: "https://example.com/mcp", headers: [] }, "an HTTP server is handed as it was")
  endpoint.revoke("acp", conversation)
  console.log("ok  over ACP each stdio server is handed as Mako's endpoint, under its own name, with no value")

  // Antigravity measures each server's listing against its tool budget, then connects to what fits: one start, the
  // first launch's, and none at all once its listing is kept.
  const budget = server("budget")
  for (const at of [1, 2]) {
    const grant = endpoint.mint(`agy-${at}`, conversation)
    const handed = await throughMakoEndpoint([{ name: "budget", command: budget.handed.command, args: [...budget.handed.args], env: [{ name: "FIXTURE_VALUE", value: VALUE }] }], grant, {})
    const fitted = await grant.fitTools!(handed, 1_000_000, { cwd: checkout, env: {} })
    assert.deepEqual(fitted.map((each) => each.name), ["budget"], "its listing was measured and fits")
    const agy = new Client({ name: "antigravity", version: "1.0.0" })
    await agy.connect(new StreamableHTTPClientTransport(new URL(("url" in handed[0]! && handed[0].url) || ""), { requestInit: { headers: { Authorization: `Bearer ${grant.token}` } } }))
    assert.deepEqual((await agy.listTools()).tools.map((tool) => tool.name), ["echo", "roots", "ask"])
    await settle()
    assert.equal(await budget.starts(), 1, at === 1 ? "measuring and connecting started it once" : "a later launch measures and connects without starting it")
    await agy.close()
    endpoint.revoke(`agy-${at}`, conversation)
  }
  console.log("ok  a harness that measures its tool budget (Antigravity) starts each server once on its first launch, and not again until a call")
} finally {
  endpoint.close()
  await listings.flush()
  await rm(root, { recursive: true, force: true })
}
