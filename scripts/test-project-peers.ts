import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { z } from "zod"
import { ProjectPeers, peerScope, registerProjectPeers, type PeerGrant } from "@mako/host/conversations/project-peers"

const discovery = z.object({ peers: z.array(z.object({ id: z.string() })), next: z.string().optional() })
const content = z.array(z.object({ text: z.string() }))
const root = mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR || tmpdir(), "peer-mail-"))
const path = join(root, "mail.sqlite")
const threads = [
  { threadId: "tester", title: "Image testing", parentThreadId: "A" },
  { threadId: "renderer", title: "Image drawing", parentThreadId: "B" },
  { threadId: "other", title: "Independent Thread" },
]
const claims = [{ ownerThreadId: "renderer", path: "src/render" }, { ownerThreadId: "outside", path: "src/render" }]
const grant = { account: "account", projectId: "one", enrollment: "epoch", threadId: "tester" }
const view = { projectId: "one", threads, claims }
const tester = peerScope(grant, view)
const members = new Map(tester.members)
assert.equal(members.has("outside"), false)
const renderer = { ...tester, members, self: "renderer" }
const other = { ...tester, self: "other" }
const mail = { to: renderer.self, topic: "image", kind: "progress", text: "Reproduced on device", clientKey: "first" } as const
let peers = new ProjectPeers(path)
try {
  let listed = threads
  let active = true
  let blocked = false
  let revokeOnRead = false
  async function connect(authenticated: PeerGrant) {
    const server = new McpServer({ name: "project", version: "test" })
    const client = new Client({ name: "fixture", version: "test" })
    const [a, b] = InMemoryTransport.createLinkedPair()
    registerProjectPeers(server, peers, {
      caller: () => active ? authenticated : undefined,
      async read(threadId) {
        assert.equal(threadId, authenticated.threadId)
        if (revokeOnRead) active = false
        return { ...view, threads: listed }
      },
      canContact: (from, to) => !blocked && from === tester.self && (to === renderer.self || to.startsWith("peer-")),
    })
    await Promise.all([server.connect(a), client.connect(b)])
    const call = async (name: string, args: Record<string, string | boolean | undefined>) => {
      const answer = await client.callTool({ name, arguments: args })
      return content.parse(answer.content)[0].text
    }
    return { client, call, async close() { await client.close(); await server.close() } }
  }
  const sender = await connect(grant)
  const receiver = await connect({ ...grant, threadId: renderer.self })
  const outsider = await connect({ ...grant, threadId: other.self })
  const { call, client } = sender
  try {
    assert.deepEqual((await client.listTools()).tools.map(tool => tool.name), ["project_peers", "project_send", "project_inbox", "project_checkpoint"])
    assert.match(await call("project_peers", { query: "render" }), /renderer/)
    assert.doesNotMatch(await call("project_peers", { query: "render" }), /Independent/)
    for (const extra of [{ from: "other" }, { forward: true }, { deliver: "interrupt" }, { approve: true }, { project: "two" }])
      await call("project_send", { ...mail, ...extra })
    assert.deepEqual(peers.read(renderer).messages, [])
    blocked = true
    assert.doesNotMatch(await call("project_peers", { query: "render" }), /renderer/)
    assert.match(await call("project_send", mail), /access/)
    blocked = false
    revokeOnRead = true
    assert.match(await call("project_send", mail), /access/)
    active = true
    revokeOnRead = false
    assert.deepEqual(peers.read(renderer).messages, [])
    assert.match(await call("project_send", mail), /stored/)
    for (const changed of [{ account: "another" }, { enrollment: "later" }]) {
      const isolated = await connect({ ...grant, ...changed, threadId: renderer.self })
      try {
        assert.doesNotMatch(await isolated.call("project_inbox", {}), /Reproduced/)
      } finally {
        await isolated.close()
      }
    }
    listed = [...threads, ...Array.from({ length: 1000 }, (_, i) => ({ threadId: "peer-" + i, title: "Shared topic" }))]
    const seen = new Set<string>()
    let after: string | undefined
    do {
      const page = discovery.parse(JSON.parse(await call("project_peers", { query: "Shared", ...(after && { after }) })))
      for (const peer of page.peers) {
        assert.ok(!seen.has(peer.id))
        seen.add(peer.id)
      }
      after = page.next
    } while (after)
    assert.equal(seen.size, 1000)
    active = false
    assert.match(await call("project_peers", { query: "render" }), /access/)
    active = true
    assert.doesNotMatch(await outsider.call("project_inbox", {}), /Reproduced/)
    blocked = true
    assert.doesNotMatch(await receiver.call("project_inbox", {}), /Reproduced/)
    blocked = false
    assert.match(await receiver.call("project_inbox", {}), /Reproduced/)
    const checkpoint = peers.read(renderer).cursor
    assert.ok(checkpoint)
    assert.match(await receiver.call("project_checkpoint", { cursor: checkpoint }), /saved/)
    assert.doesNotMatch(await receiver.call("project_inbox", {}), /Reproduced/)
  } finally {
    await Promise.all([sender.close(), receiver.close(), outsider.close()])
  }
  peers.close()
  peers = new ProjectPeers(path)
  assert.equal(peers.send(tester, mail), "replay")
  assert.equal(peers.send(tester, { ...mail, to: "other" }), "conflict")
  assert.equal(peers.send(tester, { ...mail, text: "changed" }), "conflict")
  for (const to of ["tester", "missing", "all"]) assert.equal(peers.send(tester, { ...mail, to }), "access")
  assert.deepEqual(peers.read({ ...renderer, project: "two" }).messages, [])
  assert.equal(peers.send(other, { ...mail, kind: "evidence" }), "stored")
  const first = peers.read(renderer, "start")
  assert.equal(first.messages.length, 2)
  assert.ok(first.cursor)
  assert.throws(() => peers.read(other, first.cursor))
  assert.equal(peers.send(tester, { ...mail, clientKey: "second" }), "coalesced")
  assert.deepEqual(peers.read(renderer, first.cursor).messages, [])
  for (const kind of ["blocker", "progress", "evidence", "resolved"] as const)
    assert.equal(peers.send(tester, { ...mail, kind, clientKey: kind }), "stored")
  const delta = peers.read(renderer, first.cursor)
  assert.deepEqual(delta.messages.map(message => message.kind), ["blocker", "progress", "evidence", "resolved"])
  peers.checkpoint(renderer, first.cursor)
  peers.close()
  peers = new ProjectPeers(path)
  assert.deepEqual(peers.read(renderer), delta, "restart without the cursor resumes after acknowledged mail")
  assert.ok(delta.cursor)
  assert.throws(() => peers.checkpoint(other, delta.cursor!))
  peers.checkpoint(renderer, delta.cursor)
  peers.checkpoint(renderer, first.cursor)
  assert.deepEqual(peers.read(renderer).messages, [], "an old acknowledgment cannot rewind the checkpoint")
  assert.equal(peers.read(renderer, "start").messages.length, 6)
  // The tester is still eligible but its old destination no longer is. No automatic reroute.
  const revoked = peerScope(grant, { projectId: "one", threads: threads.filter(t => t.threadId !== renderer.self), claims })
  const sourceRef = { project: "a".repeat(64), thread: randomUUID(), artifact: randomUUID(), revision: "b".repeat(64), kind: "evidence" }
  const pointer = { ...mail, kind: "evidence", clientKey: "case-17", text: JSON.stringify(sourceRef) } as const
  assert.equal(peers.send(revoked, pointer), "access")
  assert.equal(peers.send(tester, pointer), "stored")
  peers.close()
  peers = new ProjectPeers(path)
  assert.equal(peers.send(tester, pointer), "replay")
  const received = peers.read(renderer)
  assert.equal(received.messages.length, 1)
  const [evidence] = received.messages
  assert.ok(evidence.id)
  assert.equal(evidence.from, tester.self)
  assert.equal(evidence.text, pointer.text)
  assert.deepEqual(JSON.parse(evidence.text), sourceRef)
  assert.equal(peers.read(renderer).messages[0].id, evidence.id)
  assert.deepEqual(peers.read(other).messages, [])
  peers.checkpoint(renderer, evidence.id)
  assert.deepEqual(peers.read(renderer).messages, [])
  console.log({ evidence: evidence.id, recipient: renderer.self, entries: received.messages.length })
  members.delete("tester")
  assert.equal(peers.send({ ...tester, members }, mail), "access")
  assert.deepEqual(peers.read(renderer, "start").messages.map(message => message.from), ["other"])
  for (const size of [186, 471, 1000]) {
    const target = { ...renderer, project: String(size) }
    const begun = performance.now()
    for (let i = 0; i < size; i++) {
      const self = "fin-" + i
      members.set(self, self)
      const source = { ...target, self }
      assert.equal(peers.send(source, mail), "stored")
      assert.equal(peers.send(source, { ...mail, clientKey: "again" }), "coalesced")
    }
    const written = performance.now()
    let page = peers.read(target)
    let bytes = Buffer.byteLength(JSON.stringify(page))
    const messages = [...page.messages]
    while (page.more) {
      page = peers.read(target, page.cursor)
      bytes += Buffer.byteLength(JSON.stringify(page))
      messages.push(...page.messages)
    }
    assert.equal(new Set(messages.map(row => row.from)).size, size)
    assert.equal(messages.length, size)
    const empty = peers.read(target, page.cursor)
    assert.deepEqual(empty.messages, [])
    console.log({ size, writeMs: written - begun, readMs: performance.now() - written, bytes, caughtUpBytes: Buffer.byteLength(JSON.stringify(empty)) })
  }
} finally {
  peers.close()
  rmSync(root, { recursive: true, force: true })
}
