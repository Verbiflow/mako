import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { MachinePeerAskSchema, MachinePeerReplySchema, type MachineContact, type MachinePeerAsk } from "@mako/protocol/machine-peer"
import { machinePeerLink } from "@mako/host/conversations/machine-peer"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { ProjectPeers, peerScope, registerProjectPeers } from "@mako/host/conversations/project-peers"

const pin = () => ({ session: randomUUID(), thread: randomUUID(), generation: 1 })
for (const sender of ["desktop", "cloud"] as const) {
  const contact: MachineContact = {
    project: "github.com/acme/app", account: randomUUID(), enrollment: randomUUID(), sender,
    desktop: { ...pin(), device: randomUUID() }, expires: Date.now() + 60_000,
    cloud: { ...pin(), host: "t-cloud", machine: "m-0000000000000001", runtimeGeneration: 3, assignment: 2 },
  }
  const retired = "retired:" + randomUUID().replaceAll("-", "")
  const action = { kind: "receipt", ticket: randomUUID(), result: retired }
  assert.ok(MachinePeerAskSchema.safeParse({ contact, action }).success)
  assert.equal(MachinePeerReplySchema.parse(retired), retired)
  assert.equal(MachinePeerReplySchema.safeParse("retired:invalid").success, false)
  const to = sender === "desktop" ? "cloud" : "desktop"
  const grant = (side: "desktop" | "cloud") => ({
    account: contact.account, projectId: contact.project, enrollment: contact.enrollment, threadId: contact[side].thread,
  })
  const from = grant(sender)
  const recipient = grant(to)
  const message = { to: recipient.threadId, kind: "progress", text: "test", clientKey: randomUUID(), topic: "test" } as const
  const ticket = randomUUID()
  const sent: MachinePeerAsk["action"]["kind"][] = []
  let enabled = false
  let revoke = false
  let receipt: string | undefined
  const mailbox = new ProjectPeers(":memory:")
  const link = (side: "desktop" | "cloud") => machinePeerLink(mailbox, {
    side,
    local: () => enabled ? grant(side) : undefined,
    async post(path, { action }) {
      assert.equal(path, side === "desktop" ? "/v1/accounts/" + contact.account + "/project-peer" : "/v1/machines/" + contact.cloud.machine + "/project-peer")
      sent.push(action.kind)
      if (action.kind === "send") {
        assert.equal(action.message.clientKey, message.clientKey)
        if (!receipt) throw new Error("Lost reply")
        return Response.json(receipt)
      }
      if (action.kind === "take") {
        if (revoke) enabled = false
        return Response.json({ ticket, message })
      }
      return Response.json(action.kind === "receipt" ? "idle" : { ticket })
    },
  }, contact)
  const reader = link(to)
  const writer = link(sender)
  assert.equal(await reader.listen(), "access")
  assert.equal(await writer.send(from, message, () => true), "access")
  assert.deepEqual(sent, [])
  enabled = true
  const view = { projectId: contact.project, threads: [{ threadId: from.threadId, title: "self" }], claims: [] }
  assert.equal((await writer.members(from, "to", () => true, view)).has(message.to), false)
  assert.equal((await writer.members(from, "from", () => true, view)).has(message.to), true)
  assert.equal(await reader.send(recipient, { ...message, to: from.threadId }, () => true), "access")
  assert.equal(await writer.send(from, message, () => true), "unknown")
  assert.deepEqual(sent, ["probe", "probe", "send"])
  for (const result of [retired, "too_large"]) {
    receipt = result
    const before: number = sent.length
    assert.equal(await writer.send(from, message, () => true), result)
    assert.deepEqual(sent.slice(before), ["probe", "send"])
  }
  receipt = undefined
  const scope = peerScope(recipient, { ...view, threads: [...view.threads, { threadId: message.to, title: "to" }] })
  revoke = true
  assert.equal(await reader.listen(), "access")
  assert.equal(mailbox.read(scope).messages.length, 0)
  revoke = false
  enabled = true
  assert.equal(await reader.listen(), "stored")
  assert.equal(await reader.listen(), "replay")
  const inbox = mailbox.read(scope)
  assert.equal(inbox.messages.length, 1)
  assert.equal(inbox.messages[0]?.from, from.threadId)
  async function tools(side: "cloud" | "desktop") {
    const server = new McpServer({ name: "peer", version: "test" })
    const client = new Client({ name: "peer", version: "test" })
    const [a, b] = InMemoryTransport.createLinkedPair()
    const caller = grant(side)
    registerProjectPeers(server, mailbox, {
      caller: () => enabled ? caller : undefined,
      read: async () => ({ ...view, threads: [{ threadId: caller.threadId, title: "self" }] }),
      canContact: (source, target) => source === from.threadId && target === recipient.threadId,
      link: link(side),
    })
    await Promise.all([server.connect(a), client.connect(b)])
    const call = async (name: string, args: Record<string, string>) => JSON.stringify((await client.callTool({ name, arguments: args })).content)
    try {
      if (side === sender) {
        assert.ok((await call("project_peers", { query: message.to })).includes(message.to))
        assert.match(await call("project_send", message), /unknown/)
      } else {
        assert.ok((await call("project_inbox", {})).includes(from.threadId))
        enabled = false
        assert.match(await call("project_inbox", {}), /access/)
      }
    } finally {
      await client.close()
      await server.close()
    }
  }
  await tools(sender)
  await tools(to)
  mailbox.close()
}
