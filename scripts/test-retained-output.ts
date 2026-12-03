import assert from "node:assert/strict"
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { RETAINED, retainText } from "@mako/host/base/retained-output"
import { startConversationMcp } from "@mako/host/tools/conversation-mcp"

/** A call's content, read for its texts. */
const Content = z.array(z.looseObject({ text: z.string().optional() }))
const contentOf = (content: Awaited<ReturnType<Client["callTool"]>>["content"]) => Content.parse(content)

const root = await mkdtemp(join(tmpdir(), "mako-retained-"))
try {
  const scratch = join(root, "scratch")

  // A text that fits is the reply as it is, and nothing is written.
  assert.equal(await retainText("short", scratch, "tool"), "short")
  await assert.rejects(readdir(scratch), "nothing written for a reply that fits")

  // Past 32,000 characters: kept whole in the scratch folder, the reply its first lines and the file's path.
  const long = Array.from({ length: 4_000 }, (_, index) => `row ${index} ${"x".repeat(20)}`).join("\n")
  const reply = await retainText(long, scratch, "thread_history")
  const [head, ...shown] = reply.split("\n")
  const file = /All of it is in (\S+): read the part you need from there\.$/.exec(head!)?.[1]
  assert.ok(file, head)
  assert.match(head!, /^4000 lines, \d+ characters; shown are its first \d+ lines\./)
  assert.equal(await readFile(file, "utf8"), long, "the file holds the whole text")
  assert.ok(file.startsWith(join(scratch, "tool-output", "thread_history-")))
  assert.ok(reply.length <= RETAINED.chars / 4 + 300, `${reply.length} characters`)
  assert.equal(shown[0], "row 0 xxxxxxxxxxxxxxxxxxxx")

  // The same answer again is the same file: a retried call leaves no litter.
  assert.equal(await retainText(long, scratch, "thread_history"), reply)
  assert.deepEqual(await readdir(join(scratch, "tool-output")), [file.split("/").at(-1)])

  // One long line (an agent tool's JSON) shows its first characters.
  const json = JSON.stringify({ rows: Array.from({ length: 3_000 }, (_, index) => ({ index, title: "a Fin's row" })) })
  const cut = await retainText(json, scratch, "agents_list")
  assert.match(cut.split("\n")[0]!, /^1 lines, \d+ characters; shown are its first 8000 characters\./)
  assert.equal(cut.split("\n")[1], json.slice(0, 8_000))

  // No scratch folder (a conversation without a Thread): the reply says the rest wasn't kept, and why.
  assert.match(await retainText(long, undefined, "tool"), /^4000 lines, \d+ characters; shown are its first \d+ lines\. The rest wasn't kept: this conversation has no scratch folder\.\n/)

  // Through the conversation's servers: the mako server over HTTP and in-process, and the computer server's call.
  const folders = new Map([["http", join(root, "http")], ["sdk", join(root, "sdk")]])
  const server = await startConversationMcp(
    { authorizeAgent() {} },
    async () => ({ content: [{ type: "text", text: long }] }),
    [(mcp) => mcp.registerTool("big_fixture", { description: "Answer a long text", inputSchema: {} }, async () => ({ content: [{ type: "text", text: long }, { type: "text", text: "and a short one" }] }))],
    undefined,
    undefined,
    (conversation) => folders.get(conversation),
  )
  try {
    const http = server.mint("binding-http", "http")
    const sdk = server.mint("binding-sdk", "sdk")
    const overHttp = new Client({ name: "http-agent", version: "1" })
    await overHttp.connect(new StreamableHTTPClientTransport(new URL(http.makoUrl!), { requestInit: { headers: { Authorization: `Bearer ${http.token}` } } }))
    const inProcess = new Client({ name: "sdk-agent", version: "1" })
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
    await (await sdk.makoServer!()).connect(serverSide)
    await inProcess.connect(clientSide)
    const computer = new Client({ name: "computer-agent", version: "1" })
    await computer.connect(new StreamableHTTPClientTransport(new URL(http.computerUrl), { requestInit: { headers: { Authorization: `Bearer ${http.token}` } } }))
    const texts = (result: Awaited<ReturnType<Client["callTool"]>>) => contentOf(result.content).map((item) => item.text)
    for (const [client, conversation] of [[overHttp, "http"], [inProcess, "sdk"]] as const) {
      const [first, second] = texts(await client.callTool({ name: "big_fixture", arguments: {} }))
      assert.ok(first!.includes(`All of it is in ${join(folders.get(conversation)!, "tool-output", "big_fixture-")}`), `${conversation}: ${first!.slice(0, 200)}`)
      assert.equal(second, "and a short one", "a text that fits is left as it is")
    }
    const [js] = texts(await computer.callTool({ name: "js", arguments: { code: "1" } }))
    assert.ok(js!.includes(`All of it is in ${join(folders.get("http")!, "tool-output", "js-")}`), js!.slice(0, 200))
    await Promise.all([overHttp.close(), inProcess.close(), computer.close()])
  } finally {
    server.close()
  }
} finally {
  await rm(root, { recursive: true, force: true })
}


console.log("Retained output: a long answer is kept in the Thread's scratch folder once per text, the reply its start and path, on the mako server over HTTP and in-process and the computer server")
