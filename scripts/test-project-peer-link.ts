import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { z } from "zod"
import { ListedSessionSchema } from "@mako/protocol/thread-listing"
import { unwatchedWork } from "@mako/host/base/event-loop"
import { HostMethods } from "@mako/host/transport/methods"
import { decodeRuntimeValue } from "@mako/host/contracts/runtime-value"
import { hostCallReplay } from "@mako/host/contracts/host-call-policy"
import { declareProjectMail, samePin } from "@mako/host/conversations/project-enrollment"
import { projectPeerLink } from "@mako/host/conversations/project-peer-link"
import { makoNote } from "@mako/host/conversations/mako-note"
import { peerScope, ProjectPeers, projectNotice, registerProjectPeers } from "@mako/host/conversations/project-peers"

const projectId = "github.com/acme/project"
const owner = "account"
const pin = () => ({ thread: randomUUID(), session: randomUUID(), generation: 1, device: randomUUID() })
const a = pin()
const b = pin()
const outside = pin()
const pins = [a, b]
const rows = [...pins, outside].map(p => ListedSessionSchema.parse({
  thread: p.thread, session: p.session, generation: p.generation, conversation: randomUUID(),
  title: p === b ? "Builder" : "Tester", harness: "codex", state: "idle", project: { identity: projectId, folder: "/fixture" },
  listedAt: new Date().toISOString(), createdAt: new Date().toISOString(), activityAt: new Date().toISOString(), runsOn: { kind: "device", deviceId: p.device },
}))
const message = { to: b.thread, topic: "build", kind: "evidence", text: "fixture evidence", clientKey: "one" }
const methods = new Map<string, HostMethods>()
const cursorPage = z.object({ cursor: z.uuid() })
const result = z.array(z.object({ text: z.string() }))
const peerWrite = z.object({ message: z.object({}) })
let lost = false
let probes = 0
let sends = 0
let listings = 0
let offline = false
let accountOffline = false
let held: Promise<void> | undefined
let directCalls = 0
let bytes = 0
let via = "desktop"
let signed = true
let changed = false
let beforeWrite: (() => void) | undefined

const root = mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR || tmpdir(), "mail-link-"))

async function device(here: typeof a, title: string, enrollment = randomUUID()) {
  const box = new ProjectPeers(join(root, here.device + ".sqlite"))
  const table = new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: value => value,
    breadcrumb() {}, declaring: async () => {}, work: unwatchedWork })
  methods.set(here.device, table)
  declareProjectMail(table, async () => ({ revision: "test", enabled: true, restricted: false }))
  const access = [{ threadId: here.thread, action: "read" }]
  for (const via of ["gateway:web:", "gateway:desktop:", "gateway:runtime:"])
    await assert.rejects(table.invoke("mako:project-mail", access, via + a.device), /own windows/)
  await assert.rejects(table.invoke("mako:project-mail", access, "desk", false, undefined, { sessionProof: "fixture" }), /desktop/)
  await table.invoke("mako:project-mail", access, "desk")
  assert.equal(hostCallReplay("mako:project-mail"), "never")
  const grant = { projectId, threadId: here.thread, enrollment, account: JSON.stringify([owner]) }
  const state = { owner, live: true, allowed: true, paired: true, grant }
  const read = async () => ({
    projectId, threads: [{ threadId: here.thread, title, parentThreadId: randomUUID() }],
    claims: [{ ownerThreadId: b.thread, path: "src/build" }, { ownerThreadId: outside.thread, path: "src/build" }],
  })
  const canContact = (from: string, to: string) => state.allowed && from === a.thread && to === b.thread
  const link = projectPeerLink(table, box, {
    read, permits: (project, from, to) => project === projectId && canContact(from.thread, to.thread),
    local: p => state.live && samePin(p, here) ? grant : undefined,
    trust: { projectDevice: () => state.paired ? "Paired" : undefined, refresh: async () => {}, callerAuth: async () => ({}), check: async () => ({ run: true, trust: signed ? "free" : "unchecked" }) },
    account: () => ({
      owner: state.owner, device: here.device, current: () => state.owner === owner,
      listings: async () => {
        listings++
        if (accountOffline) throw new Error("Account offline")
        return rows
      },
      direct: async (target, args, current) => {
        assert.ok(current())
        directCalls++
        bytes += Buffer.byteLength(JSON.stringify(args))
        if (held) await held
        if (offline) throw new Error("Offline")
        const write = peerWrite.safeParse(args[0]).success
        if (!write) probes++
        if (write) {
          sends++
          beforeWrite?.()
        }
        const value = await methods.get(target)!.invoke("mako:project-peer", [...args], "gateway:" + via + ":" + here.device)
        if (changed) state.owner = "other"
        if (write && lost) throw new Error("Lost reply")
        bytes += Buffer.byteLength(JSON.stringify(value))
        return decodeRuntimeValue(value)
      },
    }),
  })
  const server = new McpServer({ name: "project", version: "test" })
  const client = new Client({ name: "fixture", version: "test" })
  const [one, two] = InMemoryTransport.createLinkedPair()
  const authority = { caller: () => state.live && state.owner === owner ? grant : undefined, read, canContact, link }
  registerProjectPeers(server, box, authority)
  const note = makoNote({
    cloudMachine: false, ownSlot: () => true, controlLine: () => undefined, launchedWith: () => undefined,
    notices: () => [], projectNotice: () => box.waiting(here.thread) ? projectNotice(box, async () => ({ grant, authority })) : undefined,
  })
  await Promise.all([server.connect(one), client.connect(two)])
  return {
    state, box, authority,
    prompt: () => note("binding", here.thread, { role: "thread" }),
    async call(name: string, args: Record<string, string> = {}) {
      const response = await client.callTool({ name, arguments: args })
      return result.parse(response.content)[0].text
    },
    async close() { await client.close(); await server.close(); box.close() },
  }
}

const first = await device(a, "Tester")
let second = await device(b, "Builder")
const initialRecipient = second.state.grant.enrollment
const search = () => first.call("project_peers", { query: "src/build" })
try {
  assert.equal(hostCallReplay("mako:project-peer"), "never")
  assert.match(await second.call("project_inbox"), /"messages":\[\]/)
  assert.equal(listings, 0)
  assert.doesNotMatch(await first.call("project_peers", { query: "irrelevant" }), /Builder/)
  assert.equal(probes, 0)
  assert.match(await first.call("project_peers", { query: "builder" }), /Builder/)
  assert.equal(probes, 1)
  rows.push({ ...rows[1], session: randomUUID() })
  assert.doesNotMatch(await search(), /Builder/)
  rows.pop()
  await assert.rejects(methods.get(b.device)!.invoke("mako:project-peer", [{}, {}], "gateway:runtime:gateway:machine"))
  assert.match(await search(), /Builder/)
  assert.doesNotMatch(await search(), new RegExp(outside.thread))
  assert.match(await second.call("project_send", { ...message, to: a.thread }), /access/)
  signed = false
  assert.doesNotMatch(await search(), /Builder/)
  signed = true
  via = "web"
  assert.doesNotMatch(await search(), /Builder/)
  via = "desktop"
  second.state.allowed = false
  assert.match(await first.call("project_send", message), /access/)
  second.state.allowed = true
  rows[1].generation++
  assert.doesNotMatch(await search(), /Builder/)
  rows[1].generation--
  second.state.paired = false
  assert.doesNotMatch(await search(), /Builder/)
  second.state.paired = true
  beforeWrite = () => { second.state.grant.enrollment = randomUUID() }
  assert.match(await first.call("project_send", message), /access/)
  beforeWrite = undefined
  second.state.grant.enrollment = initialRecipient
  assert.equal(sends, 1)
  sends = 0
  offline = true
  assert.doesNotMatch(await search(), /Builder/)
  offline = false
  lost = true
  assert.match(await first.call("project_send", message), /unknown/)
  assert.equal(sends, 1)
  lost = false
  assert.match(await first.call("project_send", { ...message, clientKey: "large", text: "é".repeat(4097) }), /too_large/)
  assert.match(await first.call("project_send", message), /replay/)
  assert.match(await first.call("project_send", { ...message, text: "changed" }), /conflict/)
  assert.equal((await second.call("project_inbox")).match(/fixture evidence/g)?.length, 1)
  for (const mode of ["slow", "offline"] as const) {
    const gate = Promise.withResolvers<void>()
    offline = mode === "offline"
    held = offline ? undefined : gate.promise
    const requests = directCalls
    const payload = bytes
    const reads: number = listings
    const start = performance.now()
    const prompt = await second.prompt()
    console.log({ mode, ms: performance.now() - start, calls: directCalls - requests, bytes: bytes - payload,
      listings: listings - reads, context: Buffer.byteLength(prompt.projectNotice?.text ?? "") })
    assert.equal(directCalls, requests)
    assert.equal(listings, reads)
    assert.equal(bytes, payload)
    const notice = prompt.projectNotice
    assert.ok(notice && notice.text.includes("project_inbox"))
    assert.ok(!notice.text.includes(a.thread))
    assert.doesNotMatch(notice.text, /build|fixture evidence/)
    if (mode === "slow") {
      second.state.live = false
      assert.equal(notice.submit(), false)
      second.state.live = true
    } else assert.ok(notice.submit())
    held = undefined
    gate.resolve()
  }
  assert.match(await second.call("project_inbox"), /access/)
  assert.equal((await second.prompt()).projectNotice, undefined)
  const writes = sends
  const attempts = directCalls
  await second.close()
  second = await device(b, "Builder", initialRecipient)
  assert.equal((await second.prompt()).projectNotice, undefined)
  second.box.reconnected(outside.device)
  assert.equal((await second.prompt()).projectNotice, undefined)
  offline = false
  second.box.reconnected(a.device)
  const restored = (await second.prompt()).projectNotice
  assert.ok(restored && restored.text.includes("project_inbox"))
  assert.doesNotMatch(restored.text, /build|fixture evidence/)
  assert.ok(restored.submit())
  second.box.reconnected(a.device)
  second.box.reconnected()
  assert.equal((await second.prompt()).projectNotice, undefined)
  assert.equal(directCalls, attempts)
  assert.equal(sends, writes)
  assert.match(await second.call("project_inbox"), /fixture evidence/)
  accountOffline = true
  assert.match(await second.call("project_inbox"), /Account offline/)
  assert.equal((await second.prompt()).projectNotice, undefined)
  accountOffline = false
  second.box.reconnected()
  assert.ok((await second.prompt()).projectNotice?.submit())
  assert.equal((await second.prompt()).projectNotice, undefined)
  // A failed explicit read followed by a successful catch-up cancels the reminder.
  offline = true
  assert.match(await second.call("project_inbox"), /access/)
  offline = false
  second.box.reconnected()
  assert.match(await second.call("project_inbox"), /fixture evidence/)
  assert.equal((await second.prompt()).projectNotice, undefined)
  first.state.live = false
  assert.doesNotMatch(await second.call("project_inbox"), /fixture evidence/)
  assert.equal((await second.prompt()).projectNotice, undefined)
  first.state.live = true
  second.state.paired = false
  assert.doesNotMatch(await second.call("project_inbox"), /fixture evidence/)
  second.state.paired = true
  const caughtUp = await second.call("project_inbox")
  assert.equal(caughtUp.match(/fixture evidence/g)?.length, 1)
  assert.equal((await second.prompt()).projectNotice, undefined)
  const progress = { ...message, kind: "progress", text: "same progress" }
  for (let i = 0; i < 32; i++)
    assert.match(await first.call("project_send", { ...progress, clientKey: "progress-" + i }), i ? /coalesced/ : /stored/)
  const cursor = cursorPage.parse(JSON.parse(await second.call("project_inbox"))).cursor
  assert.match(await second.call("project_checkpoint", { cursor }), /saved/)
  const retired = await first.call("project_send", { ...progress, clientKey: "progress-32" })
  const prefix = /retired:([0-9a-f]{32})/.exec(retired)?.[1]
  assert.ok(prefix)
  assert.equal(await first.call("project_send", message), retired)
  assert.match(await first.call("project_send", { ...message, kind: "blocker", text: "new blocker", clientKey: prefix + ":fresh" }), /stored/)
  const resumed = await second.call("project_inbox")
  assert.match(resumed, /new blocker/)
  assert.doesNotMatch(resumed, /fixture evidence/)
  // One already verified remote row, a synthetic backlog, then an urgent local finding.
  const local = randomUUID()
  const grant = second.state.grant
  const view = await second.authority.read()
  view.threads.push({ threadId: local, title: "Local", parentThreadId: randomUUID() })
  const scope = peerScope(grant, view)
  const members = new Map(scope.members).set(a.thread, "Tester")
  const authority = { ...second.authority, read: async () => view, canContact: (sender: string) => sender === local }
  const resolve = async () => ({ grant, authority })
  const total = 1000
  for (let i = 1; i < total; i++) {
    assert.equal(second.box.send({ ...scope, members, self: a.thread }, {
      ...message, kind: "evidence", text: "remote ".repeat(128), clientKey: prefix + ":busy-" + i,
    }), "stored")
  }
  assert.equal(second.box.send({ ...scope, self: local }, {
    ...message, kind: "blocker", text: "Local failure", clientKey: prefix + ":local",
  }), "stored")
  const calls = directCalls
  const started = performance.now()
  const cpu = process.cpuUsage()
  const batch = await projectNotice(second.box, resolve)
  assert.ok(batch && batch.text.includes("Local failure"))
  assert.doesNotMatch(batch.text, /new blocker|remote /)
  assert.equal(batch.text.match(/other desktops/g)?.length, 1)
  assert.ok(batch.submit())
  const spent = process.cpuUsage(cpu)
  const elapsed = performance.now() - started
  assert.equal(second.box.waiting(b.thread), false)
  assert.equal(directCalls, calls)
  let retained = 0
  let after: string | undefined
  for (;;) {
    const page = second.box.read({ ...scope, members }, after)
    retained += page.messages.length
    after = page.cursor
    if (!page.more) break
  }
  assert.equal(retained, total + 1)
  console.log({ retained, elapsed, cpuMs: (spent.user + spent.system) / 1000, contextBytes: Buffer.byteLength(batch.text) })
  // A progress-only page can fail before the cursor reaches a later finding.
  assert.ok(after)
  second.box.checkpoint(scope, after)
  const remote = { ...scope, members, self: a.thread }
  for (let i = 0; i < 50; i++)
    assert.equal(second.box.send(remote, { ...message, kind: "progress", text: String(i), clientKey: prefix + ":update-" + i }), "stored")
  assert.equal(second.box.send(remote, { ...message, kind: "blocker", clientKey: prefix + ":later" }), "stored")
  assert.ok((await second.prompt()).projectNotice?.submit())
  offline = true
  assert.match(await second.call("project_inbox"), /access/)
  assert.equal((await second.prompt()).projectNotice, undefined)
  offline = false
  second.box.reconnected(a.device)
  assert.ok((await second.prompt()).projectNotice?.submit())
  const firstPage = cursorPage.parse(JSON.parse(await second.call("project_inbox")))
  const lastPage = await second.call("project_inbox", { after: firstPage.cursor })
  assert.match(lastPage, /fixture evidence/)
  offline = true
  assert.match(await second.call("project_inbox"), /access/)
  assert.match(await second.call("project_checkpoint", { cursor: cursorPage.parse(JSON.parse(lastPage)).cursor }), /saved/)
  offline = false
  second.box.reconnected(a.device)
  assert.equal((await second.prompt()).projectNotice, undefined)
  changed = true
  assert.doesNotMatch(await search(), /Builder/)
  console.log("Cross-parent MCP discovery, direction, revocation, reconnect, loss and late account change passed")
} finally {
  await first.close()
  await second.close()
  rmSync(root, { recursive: true, force: true })
}

const bounded = new ProjectPeers(":memory:")
try {
  const scope = { project: projectId, self: a.thread, members: new Map([[a.thread, "Tester"], [b.thread, "Builder"]]) }
  const progress = { ...message, kind: "progress" as const }
  for (let key = 0; key < 32; key++) {
    assert.equal(bounded.send(scope, { ...progress, clientKey: String(key) }), key ? "coalesced" : "stored")
  }
  assert.equal(bounded.send(scope, progress), "full")
  assert.equal(bounded.send(scope, { ...progress, clientKey: "0" }), "replay")
} finally {
  bounded.close()
}
