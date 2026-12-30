import assert from "node:assert/strict"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import type { Json } from "@mako/protocol"
import { z } from "zod"
import { RETAINED, RETAINED_PREVIEW } from "@mako/host/base/retained-output"
import { refusalCode } from "@mako/host/base/tool-refusals"
import { agentToolText, registerAgentTools } from "@mako/host/conversations/agent-tools"
import { registerThreadTools } from "@mako/host/conversations/thread-move-tool"
import { SimulatorTools } from "@mako/host/control/simulators/mcp"
import { startConversationMcp } from "@mako/host/tools/conversation-mcp"

// The real MCP registrars over synthetic host replies. Count invocations even when the result can't be stored.
const root = await mkdtemp(join(tmpdir(), "mako-objects-"))
const blocked = join(root, "not-a-directory")
await writeFile(blocked, "")
let reply: Record<string, Json> | Error = {}
let calls = 0
const invoke = async () => {
  calls++
  if (reply instanceof Error) throw reply
  return reply
}
const endpoint = await startConversationMcp({ authorizeAgent() {} }, async () => null, [
  (server, session, conversation, pages) => {
    const caller = () => ({ kind: "agent" as const, session: session() })
    const role = conversation === "missing" ? "fin" : "lead"
    registerThreadTools(server, { caller, invoke }, role)
    registerAgentTools(server, { pages, caller, invoke, filled: () => ({}) }, role)
    new SimulatorTools(id => ({ session: id, thread: id, folder: root }), true).register(server, { caller, invoke })
    server.registerTool("call_tool", {}, async () => ({ content: [{ type: "text", text: JSON.stringify(reply) }] }))
  },
], undefined, undefined, id => id === "missing" ? undefined : id === "blocked" ? blocked : root, undefined, undefined, id => id)

const result = z.object({ isError: z.boolean().optional(), content: z.tuple([z.object({ text: z.string() })]) })
const overflow = z.looseObject({ overflow: z.looseObject({ chars: z.number(), file: z.string().optional(), unkept: z.string().optional() }) })
const problem = "The outcome is unknown. Do not retry."
const huge = "🧪\n".repeat(12_000) + problem
const move = { to: "cloud", clientKey: "example" }
let otherGrant: string | undefined
try {
  for (const storage of ["saved", "missing", "blocked"]) {
    const client = new Client({ name: storage, version: "1" })
    const grant = endpoint.mint("binding-" + storage, storage)
    if (storage === "saved") {
      await client.connect(new StreamableHTTPClientTransport(new URL(grant.makoUrl!), { requestInit: { headers: { Authorization: `Bearer ${grant.token}` } } }))
    } else {
      const [a, b] = InMemoryTransport.createLinkedPair()
      await (await grant.makoServer!()).connect(a)
      await client.connect(b)
    }
    const checkListing = async (reader: Client) => {
      const tool = (await reader.listTools()).tools.find(tool => tool.name === "agents_list")
      assert.ok(tool?.inputSchema.properties?.cursor)
      assert.match(tool.description ?? "", /since/)
    }
    await checkListing(client)
    const call = async (name: string, args: Record<string, Json>, failed = false) => {
      const before = calls
      const answer = result.parse(await client.callTool({ name, arguments: args }))
      assert.equal(calls - before, name === "call_tool" ? 0 : 1, name)
      assert.equal(!!answer.isError, failed, name)
      return answer.content[0].text
    }
    const check = async (name: string, args: Record<string, Json>, original = JSON.stringify(reply), code?: string) => {
      const text = await call(name, args, code !== undefined)
      if (code) assert.equal(refusalCode({ content: [{ text }], isError: true }, name), code)
      const prefix = code && name !== "agents_status" ? `refused: ${code}\n` : ""
      assert.ok(text.startsWith(prefix + "{"), name + " lost its JSON body")
      assert.ok(text.length <= RETAINED_PREVIEW)
      const summary = overflow.parse(JSON.parse(text.slice(prefix.length)))
      assert.equal(summary.overflow.chars, original.length)
      if (name === "agents_read") {
        assert.equal(summary.overflow.file, undefined)
        assert.match(summary.overflow.unkept!, /Scoped read/)
        assert.equal(summary.truncated, true)
      } else if (storage === "saved") {
        assert.equal(await readFile(summary.overflow.file!, "utf8"), original)
      } else {
        assert.equal(summary.overflow.file, undefined)
        assert.match(summary.overflow.unkept!, storage === "missing" ? /no scratch/ : /failed/)
      }
      return summary
    }
    try {
      const exact = { outcome: "unsettled", reason: "" }
      exact.reason = "x".repeat(RETAINED.chars - JSON.stringify(exact).length - problem.length) + problem
      reply = exact
      assert.equal(await call("thread_move", move), JSON.stringify(exact))
      exact.reason = "x" + exact.reason
      const uncertain = await check("thread_move", move)
      assert.equal(uncertain.outcome, "unsettled")
      assert.match(z.string().parse(uncertain.reason), /Do not retry/)

      reply = { refused: "kept-here", why: huge }
      const refused = await check("thread_move", move, "refused: kept-here\n" + JSON.stringify(reply), "kept-here")
      assert.equal(refused.refused, "kept-here")
      assert.match(z.string().parse(refused.why), /Do not retry/)
      reply = { refused: "access", why: huge }
      assert.equal((await check("agents_status", {}, JSON.stringify(reply), "access")).refused, "access")
      reply = new Error(huge)
      const failure = await check("agents_status", {}, JSON.stringify({ error: huge }), "failed")
      assert.match(z.string().parse(failure.error), /Do not retry/)

      reply = { child: "worker", name: "review", state: { kind: "working" }, unconfirmed: problem, text: huge,
        pending: { asks: [{ id: "report", question: "Which ref?", on: "lead" }] },
        actions: { total: 40, items: Array.from({ length: 40 }, (_, i) => ({ report: String(i), action: "A".repeat(350) })) } }
      const read = await check("agents_read", { child: "worker" })
      assert.equal(read.unconfirmed, problem)
      assert.deepEqual(read.pending, reply.pending)
      assert.deepEqual(read.actions, { total: 40 })

      reply = { stopped: ["one"], pending: Array.from({ length: 122 }, (_, i) => ({ name: "check-" + i, why: problem.repeat(8) })) }
      const stop = await check("agents_stop", { child: "all" })
      assert.deepEqual(stop.overflow.counts, { stopped: 1, pending: 122 })
      assert.ok(JSON.stringify(stop).includes(problem))
      reply = { moved: Array.from({ length: 122 }, (_, i) => ({
        child: "worker-" + i, name: "worker-" + i, from: "one", harness: "two", state: i === 121 ? "moving" : "moved",
        hears: "Reading task " + i + " with context" + " and details".repeat(22),
      })), left: [{ name: "busy", refused: "busy", why: "Still at work." }] }
      const moved = await check("agents_move", { all: true, harness: "two", clientKey: "example" }, agentToolText(reply, "agents_move"))
      assert.deepEqual(moved.overflow.counts, { moved: 122, left: 1, moving: 1 })
      assert.deepEqual(moved.left, reply.left)
      if (storage !== "saved") assert.deepEqual(moved.movingExample, { name: "worker-121", state: "moving" })
      reply = { children: [{ name: "worker", unconfirmed: problem, report: { line: huge } }] }
      const list = await check("agents_list", {}, agentToolText(reply, "agents_list"))
      assert.deepEqual(list.overflow.counts, { children: 1, unconfirmed: 1 })
      if (storage !== "saved") assert.deepEqual(list.unconfirmedExample, { name: "worker", unconfirmed: problem })

      const children = Array.from({ length: 184 }, (_, index) => ({
        child: "worker-" + index, name: "fin-" + index, state: { kind: "working", step: "Checking " + "x".repeat(210) },
        ...(index === 181 && { pendingActions: 1 }), ...(index === 182 && { pendingQuestions: 2 }),
      }))
      reply = { children, mark: "life:1", unchanged: 4, tree: { working: 184 } }
      const first = await check("agents_list", { scope: "tree", since: "life:0" }, agentToolText(reply, "agents_list"))
      assert.equal(first.mark, "life:1")
      assert.equal(first.unchanged, 4)
      assert.deepEqual(first.tree, reply.tree)
      assert.equal(z.object({ children: z.number() }).parse(first.overflow.counts).children, 184)
      const page = z.object({ mark: z.literal("life:1"), children: z.array(z.object({ child: z.string() })).nonempty(), more: z.object({ cursor: z.string() }).optional() })
      const start = page.parse(first)
      assert.ok(start.more)
      assert.deepEqual(start.children.slice(0, 2).map(row => row.child), ["worker-181", "worker-182"])
      reply = { children: [], mark: "life:2" }
      if (storage === "saved") {
        const lean = new Client({ name: "lean", version: "1" })
        const url = new URL(grant.makoUrl!)
        url.searchParams.set("fields", "0")
        await lean.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization: `Bearer ${grant.token}` } } }))
        try {
          await checkListing(lean)
          const answer = result.parse(await lean.callTool({ name: "agents_list", arguments: start.more }))
          assert.equal(page.parse(JSON.parse(answer.content[0].text)).children[0]?.child, children[start.children.length - 2]?.child)
        } finally {
          await lean.close()
        }
      }
      const continued = async (args: Record<string, Json>, failed = false) => {
        const before = calls
        const answer = result.parse(await client.callTool({ name: "agents_list", arguments: args }))
        assert.equal(calls, before)
        assert.equal(!!answer.isError, failed)
        const text = answer.content[0].text
        assert.ok(text.length <= RETAINED_PREVIEW)
        return text
      }
      if (otherGrant) await continued({ cursor: otherGrant }, true)
      otherGrant = start.more.cursor
      await continued({ cursor: "bad" }, true)
      await continued({ ...start.more, scope: "shiver" }, true)
      const seen = [...start.children]
      let more = start.more
      for (let i = 0; i < children.length; i++) {
        const next = page.parse(JSON.parse(await continued(more)))
        seen.push(...next.children)
        if (!next.more) break
        more = next.more
      }
      assert.equal(seen.length, children.length)
      assert.deepEqual(new Set(seen.map(row => row.child)), new Set(children.map(row => row.child)))
      assert.equal(seen.at(-1)?.child, "worker-183")

      reply = { you: "review", shiver: children.map(({ name, state }) => ({ name, state })) }
      const peers = await check("agents_list", { scope: "shiver" }, agentToolText(reply, "agents_list"))
      assert.equal(peers.you, "review")
      assert.ok(Array.isArray(peers.shiver) && peers.shiver.length)
      assert.ok(peers.more && !peers.mark)
      assert.doesNotMatch(String(peers.next), /since/)

      const reports = Array.from({ length: 122 }, (_, i) => ({
        child: "00000000-0000-4000-8000-" + String(i).padStart(12, "0"), name: "inspect-workspace-" + i,
        at: 1760212101000 + i, status: i === 121 ? "needs-input" : "done", line: i === 121 ? "Which branch?" : "x".repeat(160),
      }))
      reply = { outcome: "held", reports, cursor: reports.at(-1)!.at, timedOut: false }
      const wait = await check("wait", { action: "hold" })
      assert.deepEqual(wait.overflow.reportStatus, { done: 121, "needs-input": 1 })
      assert.equal(wait.timedOut, false)
      assert.equal(wait.cursor, reply.cursor)
      if (storage !== "saved") assert.deepEqual(wait.reportExample, reports.at(-1))

      reply = { outcome: "proposed", status: "pending", proposal: "request", expiresAt: "2030-01-01", diff: { prompt: huge }, next: "Wait for approval." }
      const proposal = await check("automation", { action: "create", clientKey: "example" })
      assert.equal(proposal.proposal, "request")
      assert.equal(proposal.status, "pending")
      assert.equal(proposal.next, reply.next)

      reply = { what: "console", cursor: 300, state: Array.from({ length: 300 }, (_, cursor) => ({ cursor, at: cursor, level: "info", text: "log".repeat(40) })) }
      const consoleRead = await check("simulator_read", { simulator: "sim", host: "host", what: "console" })
      assert.equal(consoleRead.cursor, 300)
      assert.equal(consoleRead.what, "console")
      assert.deepEqual(consoleRead.overflow.counts, { state: 300 })
      reply = { path: join(root, "shot.png"), width: 400, height: 800, inline: { type: "image/png", data: "AAAA".repeat(10_000) } }
      const shot = await check("simulator_shot", { simulator: "sim", host: "host", inline: true })
      assert.equal(shot.path, reply.path)
      assert.ok(!("inline" in shot), "no fragment of the inline bytes")
      assert.match(await call("call_tool", {}), /^1 lines, /, "forwarded text keeps its own format")
      reply = new Error(JSON.stringify({ outcome: "done", message: huge }))
      assert.match(await call("thread_move", move, true), /^1 lines, /, "a thrown message is prose even when it looks like a receipt")
    } finally {
      await client.close()
    }
  }
} finally {
  endpoint.close()
  await rm(root, { recursive: true, force: true })
}
console.log("Structured MCP replies passed on HTTP and in-process, with and without scratch.")
