import { cloudMcp } from "./test-device-mcp-cloud.js"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { controlClient } from "@mako/control/control"
import { aesSealer, fileKey, memorySecrets } from "@mako/host/base/secrets"
import { DeviceMcpActSchema } from "@mako/host/contracts/device-mcp"
import { hostCallReplay } from "@mako/host/contracts/host-call-policy"
import { RuntimeDisconnectedError } from "@mako/host/contracts/host-connection"
import type { JsonObject } from "@mako/host/contracts/json"
import type { McpListServer } from "@mako/host/contracts/mcp-skills-integrations"
import { DeviceAccess } from "@mako/host/control/device-access"
import { DeviceOperations } from "@mako/host/control/device-operations"
import { TransferStore } from "@mako/host/control/device-transfer"
import { RemoteCallerSchema, RemoteControl, RemoteControlHost, type RemoteCaller } from "@mako/host/control/remote-control"
import { remoteCallDigest } from "@mako/host/control/remote-call-digest"
import { McpOAuth } from "@mako/host/tools/mcp-oauth"
import { McpProxy } from "@mako/host/tools/mcp-proxy"
import { TicketedCommandSchema } from "@mako/protocol/device-control"
import { MemoryNonceBook, carry, newKeyPair, newNonce, signDeviceCall, signRunnerCert, softwareSigner, verifyDeviceCall } from "@mako/protocol/device-trust"

const root = mkdtempSync(join(tmpdir(), "device-mcp-"))
const access = new DeviceAccess(root)
const db = join(root, "operations.sqlite")
const key = aesSealer(fileKey(join(root, "answers")))
const env = "https://gateway.example.com"
const account = "fixture"
const device = randomUUID()
const from = randomUUID()
let thread = randomUUID()
const label = "Issue check"
const context = { env, account, device }
const signer = async () => softwareSigner(await newKeyPair())
const [mac, pc, runner] = await Promise.all([signer(), signer(), signer()])
const at = Date.now()
const expires = at + 600_000
const cert = await signRunnerCert({ env, account, issuer: { kind: "device", key: pc.id, device: from }, runner: runner.spki, at, expires }, pc)
const live = new Map([[pc.id, { id: pc.id, spki: pc.spki, device: from, name: "PC", posture: "file" as const }]])
const nonces = new MemoryNonceBook(Date.now)
let revoked = false
let tier: RemoteCaller["tier"] = "full"
let mode: "observe" | "off" | "enforce" = "enforce"
let approval = true
let beforeApproval = async () => {}
const asked: string[] = []
const secrets = memorySecrets()
const marker = randomUUID()
const issuer = "https://login.example.com/"
const endpointMarker = randomUUID()
const url = `https://issues.example.com/mcp/${endpointMarker}`
const server = "issues"
const tool = "lookup"
const args = { id: 42, project: "desk" }
const request = { server, tool, args, reason: "Read issue 42", key: "lookup-42" }
const login = async (signedInAt: number) => secrets.write("mcp-oauth", server, JSON.stringify({
  issuer, resource: url, signedInAt, redirectUri: "https://example.com/", client: { client_id: "test" }, tokens: { access_token: marker },
}))
const oauth = new McpOAuth({ secrets, endpoint: () => undefined, openUrl: async () => assert.fail() })
const original: McpListServer = { name: server, url, auth: "oauth", enabled: true, transport: "http", secrets: [] }
let registry: McpListServer[] = [original]
let response = "ok"
let listed = tool
let fieldType = "integer"
let afterList = () => {}
let onSend = async () => {}
let calls = 0
let posts = 0
let valid = true
const json = z.record(z.string(), z.json())
const proxy = new McpProxy({
  cwd: () => undefined,
  list: { listed: async () => registry, signInKey: (name) => name, served: () => [], values: async () => assert.fail() },
  threadList: () => assert.fail(),
  oauth,
  fetch: async (target, init) => {
    posts++
    valid &&= String(target) === url && init?.redirect === "error" && new Headers(init.headers).get("authorization") === `Bearer ${marker}`
    const message = json.parse(JSON.parse(String(init?.body)))
    const answer = (result: JsonObject) => Response.json({ jsonrpc: "2.0", id: message.id, result })
    switch (message.method) {
      case "initialize": return answer({ protocolVersion: "2025-11-25", serverInfo: { name: server, version: "1" }, capabilities: { tools: {} } })
      case "notifications/initialized": return new Response(null, { status: 202 })
      case "tools/list":
        afterList()
        return answer({ tools: [{ name: listed, inputSchema: { type: "object", properties: { id: { type: fieldType }, project: { type: "string" } }, required: ["id"] } }] })
      case "tools/call": {
        calls++
        const params = json.parse(message.params)
        assert.equal(params.name, tool)
        assert.deepEqual(params.arguments, args)
        await onSend()
        if (response === "interrupted") throw new Error(marker)
        if (response === "401") return new Response(marker, { status: 401 })
        const text = response === "echo" ? marker : response === "huge" ? "x".repeat(300_000) : response === "long" ? "x".repeat(32_769) : "Issue answer"
        return answer({ content: [{ type: "text", text }], structuredContent: { ignored: marker } })
      }
      default: return assert.fail()
    }
  },
})
const makeHost = () => new RemoteControlHost({
  start: async () => assert.fail(), call: async () => assert.fail(), running: () => false, stop: async () => {},
}, () => "Mac", {
  access, mcp: proxy.deviceTools(), operations: new DeviceOperations(db, key),
  trust: {
    deviceToolCaller: (id, key) => id === from && key === pc.id && !revoked ? "PC" : undefined,
    operationAllowed: () => !revoked, operationIdentity: async () => context, asked: () => "gone",
    check: async (call) => {
      if (mode === "off") return { run: true, trust: "unchecked" }
      const verdict = await verifyDeviceCall(call.carried?.auth, {
        ...context, own: mac, live, nonces, now: Date.now(), revoked: () => revoked, platform: [],
      }, { thread: call.thread, needs: call.needs, action: call.action, digest: await call.digest() })
      if (verdict.ok && mode === "enforce") return { run: true, trust: "free" }
      if (mode === "observe" || verdict.ok) return { run: true, trust: "would-refuse", grant: verdict.grant }
      return { run: false, refusal: verdict.refusal, why: verdict.why }
    },
    approve: async (call) => {
      asked.push(call.call.what)
      await beforeApproval()
      return approval ? { run: true, by: "once" } : { run: false, why: "denied" }
    },
  },
})
let host = makeHost()
let via = `desktop:${from}`
let lost = false
let tamper = false
let lastId = ""
let sent = 0
let clean = true
const callerDevice = (operations?: boolean) => new RemoteControl({
  devices: async () => ({ current: from, devices: [{ id: device, name: "Mac", operations, link: { up: true, at: new Date().toISOString(), quiet: false } }] }),
  caller: () => ({ thread, label, tier }),
  authorize: async (_id, target, caller, command) => carry(await signDeviceCall({
    cert, req: { device: target.id, thread, action: String(command.action), digest: await remoteCallDigest(caller, command), nonce: newNonce(), at: Date.now() },
  }, runner)),
  call: async (_target, _channel, payload, signal) => {
    sent++
    const encoded = JSON.stringify(payload)
    clean &&= !encoded.includes(marker) && !encoded.includes(endpointMarker)
    const caller = RemoteCallerSchema.parse(payload[0])
    const wire = json.parse(payload[1])
    if (wire.action === "device-call") {
      const envelope = TicketedCommandSchema.parse(wire)
      lastId = envelope.ticket.id
      if (tamper) wire.command = { ...envelope.command, tool: "delete" }
    }
    const answer = await host.run(via, caller, wire, signal)
    clean &&= !JSON.stringify(answer).includes(marker)
    if (lost) throw new RuntimeDisconnectedError(true)
    return answer
  },
  dataDir: () => root, store: new TransferStore(join(root, "store")),
})
const remote = callerDevice()
const conversation = randomUUID()
const local = (command: JsonObject, signal = AbortSignal.timeout(30_000)) => remote.call(conversation, "Mac", command, signal)
const control = controlClient(async (action, params) => {
  assert.equal(action, "device")
  assert.equal(params.device, "Mac")
  return local(json.parse(params.command))
})
const client = control.device("Mac")
const call = (key: string) => client.mcp({ ...request, key })
const receipt = (id = lastId) => local({ action: "device-receipt", effect: "mcp-call", id, request: { action: "mcp-call", server, tool, args, reason: request.reason } })
const rows = () => host.mcp.settings({ kind: "list" })
const lookup = async () => {
  const row = (await rows()).find((item) => item.tool === tool && item.thread === thread)
  assert.ok(row)
  return row
}
const share = async () => {
  const row = await lookup()
  assert.ok(!row.shared && row.source === "PC" && row.host === "issues.example.com")
  assert.ok(!JSON.stringify(row).includes(marker))
  await assert.rejects(host.mcp.settings({ kind: "share", id: row.id, variable: ["project"] }), /Refresh/)
  await host.mcp.settings({ kind: "share", id: row.id, variable: ["id"] })
}
const remove = async () => {
  await host.mcp.settings({ kind: "remove", id: (await lookup()).id })
}
try {
  mkdirSync(join(root, "devices"), { recursive: true })
  await login(at - 1_000)
  await assert.rejects(control.mcp(request), /another device/)
  for (const bad of [{ key: " " }, { url }, { command: "ignored" }, { headers: {} }, { args: { token: "data" } }, { args: { id: 3.5 } }, { args: { id: "x".repeat(65) } }, { args: { id: { value: 2 } } }]) {
    await assert.rejects(local(json.parse({ action: "mcp-call", ...request, ...bad })), /Name a shared/)
  }
  await assert.rejects(callerDevice(false).call(conversation, "Mac", { action: "mcp-call", ...request }, AbortSignal.timeout(30_000)), /Update Mako/)
  assert.equal(hostCallReplay("mako:device-mcp"), "never")
  assert.throws(() => DeviceMcpActSchema.parse({ kind: "share", id: randomUUID(), server, tool, url, variable: [] }))
  await assert.rejects(host.mcp.settings({ kind: "share", id: randomUUID(), variable: [] }), /Refresh/)
  assert.equal(sent, 0)
  await assert.rejects(call("missing"), /no matching/)
  assert.deepEqual(await rows(), [])
  await access.setProtection("enforce")
  await assert.rejects(call("pending"), /no matching/)
  assert.equal(posts, 0)
  const stale = await lookup()
  await login(at - 1_000)
  await assert.rejects(host.mcp.settings({ kind: "share", id: stale.id, variable: [] }), /Refresh/)
  await remove()
  await assert.rejects(call("pending"), /no matching/)
  await share()
  const originalThread = thread
  thread = randomUUID()
  await assert.rejects(call("another-thread"), /no matching/)
  thread = originalThread
  await assert.rejects(client.mcp({ ...request, args: { ...args, project: "other" } }), /no matching/)
  await assert.rejects(client.mcp({ ...request, tool: "write" }), /no matching/)
  await assert.rejects(client.mcp({ ...request, server: "other" }), /no matching/)
  via = "desktop:another"
  await assert.rejects(call("wrong"), /paired desktop/)
  via = "cloud:thread"
  await assert.rejects(call("cloud"), /paired desktop/)
  via = `desktop:${from}`
  tamper = true
  await assert.rejects(call("tampered"), /request-mismatch/)
  tamper = false
  tier = "plan"
  await assert.rejects(call("plan"), /paired desktop/)
  tier = "full"
  mode = "observe"
  await assert.rejects(call("files"), /no matching/)
  mode = "off"
  await assert.rejects(call("off"), /no matching/)
  mode = "enforce"
  for (const entry of [{ ...original, url: issuer }, { ...original, project: "local" }, { ...original, secrets: ["Header"] }, { ...original, enabled: false }]) {
    registry = [entry]
    await assert.rejects(call("changed"), /no matching/)
  }
  registry = [original]
  tier = "ask"
  approval = false
  await assert.rejects(call("denied"), /Nothing ran/)
  assert.deepEqual(asked, [`MCP issues / lookup ${JSON.stringify(args)}`])
  approval = true
  beforeApproval = remove
  await assert.rejects(call("removed"), /context changed/)
  beforeApproval = async () => {}
  assert.equal(posts, 0)
  await assert.rejects(call("fresh"), /no matching/)
  await share()
  const begin = performance.now()
  assert.equal(await call("first"), "Issue answer")
  const cold = performance.now() - begin
  assert.equal(calls, 1)
  assert.equal(posts, 4)
  tier = "full"
  lost = true
  await assert.rejects(call("lost"), /same key/)
  lost = false
  assert.deepEqual(await receipt(), { state: "answered" })
  const lostId = lastId
  // A refresh upgrades an older record using its original version for the durable login.
  const kept = (await secrets.read("mcp-oauth", server))!
  await secrets.write("mcp-oauth", server, JSON.stringify({ ...json.parse(JSON.parse(kept.value)), login: kept.version }))
  assert.deepEqual(await receipt(lostId), { state: "answered" })
  assert.equal(await call("lost"), "Issue answer")
  await access.setProtection("observe")
  await assert.rejects(receipt(lostId), /no matching/)
  await access.setProtection("enforce")
  context.account = "changed"
  assert.deepEqual(await rows(), [])
  await assert.rejects(receipt(lostId))
  await assert.rejects(call("lost"))
  context.account = account
  registry = [{ ...original, enabled: false }]
  await assert.rejects(receipt(lostId), /no matching/)
  registry = [original]
  host.close()
  host = makeHost()
  assert.equal(await call("lost"), "Issue answer")
  await assert.rejects(client.mcp({ ...request, key: "lost", args: { ...args, id: 43 } }), /different request/)
  assert.equal(calls, 2)
  await assert.rejects(local({ action: "device-receipt", effect: "mcp-call", id: lostId }), /paired desktop/)
  await remove()
  await assert.rejects(receipt(lostId), /no matching/)
  await assert.rejects(call("lost"), /no matching/)
  await share()
  assert.deepEqual(await receipt(lostId), { state: "unknown" })
  await assert.rejects(call("lost"), /different request/)
  revoked = true
  await assert.rejects(call("lost"), /no matching/)
  await assert.rejects(receipt(lostId), /no matching/)
  revoked = false
  await access.set(false)
  await assert.rejects(call("lost"), /turned that off/)
  await access.set(true)
  fieldType = "string"
  await assert.rejects(call("wrong-type"), /unknown/)
  fieldType = "integer"
  listed = "other"
  await assert.rejects(call("wrong-tool"), /unknown/)
  listed = tool
  afterList = () => { revoked = true }
  await assert.rejects(call("revoke-during"), /unknown/)
  afterList = () => {}
  revoked = false
  assert.equal(calls, 2)
  for (response of ["echo", "long", "huge", "401", "interrupted"]) {
    const before: number = calls
    await assert.rejects(call(response), (error) => String(error).includes("unknown") && !String(error).includes(marker))
    assert.deepEqual(await receipt(), { state: "unknown" })
    await assert.rejects(call(response), /unknown/)
    assert.equal(calls, before + 1)
  }
  response = "ok"
  const started = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  onSend = async () => { started.resolve(); await finish.promise }
  const controller = new AbortController()
  const interrupted = local({ ...request, action: "mcp-call", key: "stopped" }, controller.signal)
  await started.promise
  controller.abort()
  finish.resolve()
  await assert.rejects(interrupted, /unknown/)
  await assert.rejects(call("stopped"), /unknown/)
  const held = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let running = 0
  onSend = async () => {
    if (++running === 4) held.resolve()
    await release.promise
  }
  const active = Promise.all([1, 2, 3, 4].map((n) => call(`held-${n}`)))
  try {
    await held.promise
    await assert.rejects(call("fifth"), /Too many/)
    assert.equal(running, 4)
  } finally {
    release.resolve()
    await active
  }
  onSend = async () => {}
  const entries = await access.recent(100)
  assert.ok(entries.some((entry) => entry.outcome === "done" && entry.approval === "once" && entry.what === "issues / lookup" && !entry.grant))
  assert.ok(entries.some((entry) => entry.outcome === "refused" && entry.approval === "denied"))
  assert.ok(!JSON.stringify(entries).includes(marker) && !JSON.stringify(entries).includes("Issue answer") && !JSON.stringify(entries).includes("desk"))
  assert.ok(!readFileSync(db).includes("Issue answer") && !readFileSync(db).includes(marker))
  const samples = async (recover: boolean) => {
    const times: number[] = []
    for (let i = 0; i < 30; i++) {
      const started = performance.now()
      assert.equal(await call(recover ? "unique-0" : `unique-${i}`), "Issue answer")
      times.push(performance.now() - started)
    }
    times.sort((a, b) => a - b)
    return { median: times[14].toFixed(2), p95: times[28].toFixed(2) }
  }
  const unique = await samples(false)
  const total = calls
  const recovered = await samples(true)
  assert.equal(calls, total)
  assert.ok(clean && valid)
  const saved = lastId
  assert.deepEqual(await receipt(saved), { state: "answered" })
  await login(at - 2_000)
  assert.ok((await lookup()).unavailable)
  await assert.rejects(receipt(saved), /no matching/)
  await assert.rejects(call("unique-0"), /no matching/)
  await Promise.all(Array.from({ length: 40 }, (_, n) =>
    assert.rejects(client.mcp({ ...request, tool: `request-${n}` }), /no matching/)))
  assert.equal((await rows()).filter((row) => !row.shared).length, 32)
  assert.equal(calls, total)
  await cloudMcp(join(root, "cloud"), proxy.deviceTools(), { calls: () => calls, afterList: (fn) => { afterList = fn }, sensitive: (text) => text.includes(marker) || text.includes(endpointMarker) })
  console.log("Device MCP passed. Local signed calls in ms, 30 each, mock HTTP", { cold: cold.toFixed(2), unique, recovered })
} finally {
  host.close()
  rmSync(root, { recursive: true, force: true })
}
