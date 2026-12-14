import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { z } from "zod"
import { controlClient } from "@mako/control/control"
import { aesSealer, fileKey } from "@mako/host/base/secrets"
import type { DeviceMcp } from "@mako/host/contracts/device-mcp"
import { DeviceAccess } from "@mako/host/control/device-access"
import { DeviceKeys } from "@mako/host/control/device-key"
import { DeviceOperations } from "@mako/host/control/device-operations"
import { TransferStore } from "@mako/host/control/device-transfer"
import { DeviceTrustHost } from "@mako/host/control/device-trust"
import { MachineRunner } from "@mako/host/control/machine-runner"
import { machineDeviceReach, reconcileDeviceCalls } from "@mako/host/control/machine-devices"
import { RemoteControl, RemoteControlHost } from "@mako/host/control/remote-control"
import { DEVICE_MCP_CHECK_PATH, DEVICE_MCP_HEADER, DeviceControlCallSchema, DeviceMcpCheckSchema, TicketedCommandSchema } from "@mako/protocol/device-control"
import { DEVICE_TRUST_KEYS_PATH, KeyEntrySchema, RunnerCertAskSchema, newKeyPair, signRunnerCert, softwareSigner, type KeyEntry } from "@mako/protocol/device-trust"

/** The gateway's HTTP and the OAuth service are isolated. The client, runner, desktop, approvals and sealed answers are real. */
export async function cloudMcp(root: string, mcp: DeviceMcp, fixture: {
  calls(): number
  afterList(fn: () => void): void
  sensitive(text: string): boolean
}) {
  const device = randomUUID()
  const account = randomUUID()
  const thread = randomUUID()
  const conversation = randomUUID()
  const machine = "m-0000000000000001"
  let runtime = machine + ".g1"
  const env = "https://gateway.example.com"
  const link = { machine, credential: randomUUID(), gatewayUrl: env }
  const platform = await softwareSigner(await newKeyPair())
  const access = new DeviceAccess(root)
  await access.setProtection("enforce")
  const keys: KeyEntry[] = []
  let owner: string = account
  let via: string = thread
  let reach = true
  let current = ""
  let checks = 0
  let lost = false
  let changed = Promise.withResolvers<void>()
  const trust = new DeviceTrustHost({
    userRoot: root, keys: new DeviceKeys({ userRoot: root }),
    platform: () => [platform],
    account: {
      devices: async () => [],
      facts: async () => ({ device, env, account: owner, name: "Mac" }),
      read: async () => ({ revision: keys.length, grants: [], revokes: [], pairings: [], keys }),
      post: async (path, body) => {
        if (path === DEVICE_TRUST_KEYS_PATH) keys.push(KeyEntrySchema.parse(body))
        else {
          assert.equal(path, DEVICE_MCP_CHECK_PATH)
          const check = DeviceMcpCheckSchema.parse(body)
          assert.equal(check.thread, thread)
          assert.equal(check.id, current)
          assert.equal(check.key, keys[0]?.key.id)
          checks++
          if (!reach || check.runtime !== runtime) return { ok: false, why: "Revoked" }
        }
        return { ok: true, revision: keys.length }
      },
    },
    mode: () => access.protection(), setMode: async () => assert.fail(),
    actsAlways: async () => true, setActAlways: async () => assert.fail(), prompt: async () => assert.fail(),
    changed: () => changed.resolve(),
  })
  await trust.refresh()
  const host = new RemoteControlHost({
    start: async () => assert.fail(), call: async () => assert.fail(), running: () => false, stop: async () => {},
  }, () => "Mac", { access, trust, mcp, operations: new DeviceOperations(join(root, "operations.sqlite"), aesSealer(fileKey(join(root, "answers")))) })
  const json = z.record(z.string(), z.json())
  const gateway: typeof fetch = async (url, init) => {
    const path = String(url)
    const body = String(init?.body)
    if (path.endsWith("/devices")) return Response.json({ devices: [{ id: device, name: "Mac", operations: true, kind: "desktop", link: { up: true, quiet: false, at: new Date().toISOString() } }] })
    if (path.endsWith("/runner-cert")) {
      assert.equal(new Headers(init?.headers).get(DEVICE_MCP_HEADER), "1")
      const { runner } = RunnerCertAskSchema.parse(JSON.parse(body))
      const at = Date.now()
      const cert = await signRunnerCert({ env, account, machine: runtime, thread, runner, issuer: { kind: "platform", key: platform.id }, at, expires: at + 3600000 }, platform)
      return Response.json({ cert })
    }
    assert.ok(path.endsWith("/devices/control") && !fixture.sensitive(body))
    const { caller, command } = DeviceControlCallSchema.parse(JSON.parse(body))
    const { ticket } = TicketedCommandSchema.parse(command)
    current = ticket.id
    assert.ok(ticket.key && ticket.turn?.conversation === conversation)
    assert.equal(caller.thread, thread)
    assert.equal(caller.tier, "ask")
    assert.equal(caller.auth?.grant, undefined)
    try {
      const value = await host.run(`cloud:${via}`, caller, json.parse(command), AbortSignal.timeout(10_000))
      assert.ok(!fixture.sensitive(JSON.stringify(value)))
      return Response.json(lost ? { ok: false, reason: "lost" } : { ok: true, value })
    } catch (error) {
      return Response.json({ ok: false, reason: "failed", why: String(error) })
    }
  }
  const create = () => {
    const remote = new RemoteControl({
      ...machineDeviceReach(() => link, new MachineRunner(() => link, gateway), gateway), activeRequest: () => "turn",
      caller: () => ({ thread: conversation, label: "Untrusted title", tier: "full" }),
      dataDir: () => root, store: new TransferStore(join(root, "store")),
    })
    return controlClient(async (_, params) => remote.call(conversation, "Mac", json.parse(params.command), AbortSignal.timeout(15_000))).device("Mac")
  }
  let client = create()
  const call = (key: string, id = 42) => client.mcp({ server: "issues", tool: "lookup", args: { id, project: "desk" }, reason: "Read issue 42", key })
  const share = async () => {
    const row = (await host.mcp.settings({ kind: "list" })).find((item) => !item.shared)
    assert.ok(row && row.source.includes(runtime) && row.thread === thread && row.label === thread)
    await host.mcp.settings({ kind: "share", id: row.id, variable: [] })
  }
  const approved = async (key: string, before = () => {}, answer: "once" | "deny" = "once") => {
    changed = Promise.withResolvers<void>()
    const result = call(key)
    await Promise.race([changed.promise, result.then(() => assert.fail("MCP ran without approval"))])
    const [ask] = (await trust.view()).asks
    assert.ok(ask?.call?.action === "mcp-call" && ask.call.what.includes("lookup") && ask.from === "cloud")
    assert.ok((await trust.act({ kind: "answer", ask: ask.id, answer: "always" })).error)
    before()
    await trust.act({ kind: "answer", ask: ask.id, answer })
    return result
  }
  const start = fixture.calls()
  try {
    via = "another"
    await assert.rejects(call("wrong"), /paired desktop/)
    via = thread
    await assert.rejects(call("new"), /no matching/)
    await share()
    await assert.rejects(call("changed", 43), /no matching/)
    await assert.rejects(approved("no", undefined, "deny"), /didn't allow/)
    await assert.rejects(approved("switch", () => { owner = "other" }), /account changed|context changed/)
    owner = account
    await assert.rejects(approved("reach", () => { reach = false }), /device access changed/)
    reach = true
    fixture.afterList(() => { reach = false })
    await assert.rejects(approved("fenced"), /unknown/)
    fixture.afterList(() => {})
    reach = true
    await assert.rejects(approved("fenced"), /unknown/)
    assert.equal(fixture.calls(), start)
    lost = true
    await assert.rejects(approved("lost"), /unknown/)
    lost = false
    assert.equal(await approved("lost"), "Issue answer")
    assert.equal(fixture.calls(), start + 1)
    const times = []
    const cpu = process.cpuUsage()
    for (let n = 0; n < 20; n++) {
      const at = performance.now()
      assert.equal(await approved(`new-${n}`), "Issue answer")
      times.push(performance.now() - at)
    }
    const used = process.cpuUsage(cpu)
    times.sort((a, b) => a - b)
    console.log("Cloud MCP, 20 in-process calls including local approval", { medianMs: times[9].toFixed(2), p95Ms: times[18].toFixed(2), cpuMs: (used.user + used.system) / 1000 })
    assert.ok(checks >= 40)
    const receipt = { device, id: current, action: "mcp-call" as const, state: "unknown" as const }
    assert.deepEqual(await reconcileDeviceCalls(link, thread, [receipt]), [receipt])
    await assert.rejects(approved("moving", () => { runtime = machine + ".g2" }), /device access changed/)
    client = create()
    await assert.rejects(call("lost"), /no matching/)
    await share()
    await assert.rejects(approved("lost"), /different request/)
    assert.equal(fixture.calls(), start + 21)
    assert.equal((await trust.view()).devices.flatMap((entry) => entry.grants).length, 0)
  } finally {
    host.close()
  }
}
