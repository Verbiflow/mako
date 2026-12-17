import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { controlClient } from "@mako/control/control"
import { BrowserService } from "@mako/control-runtime/browser"
import { ControlWorkers } from "@mako/control-runtime/session-launch"
import { untilStopped } from "@mako/host/base/host-stopping"
import { DeviceAccess } from "@mako/host/control/device-access"
import { OwnerUnavailableError } from "@mako/host/contracts/host-connection"
import { RemoteControl, RemoteCallerSchema, RemoteControlHost } from "@mako/host/control/remote-control"
import { startControlService } from "@mako/host/control/service"
import { ControlSessions } from "@mako/host/control/sessions"
import { browserFixture } from "./browser-control-fixture.js"

// The worker needs enough space under its private root for a Unix socket name.
const temporary = process.env.MAKO_TEST_CONTROL_ROOT ?? (process.platform === "win32" || Buffer.byteLength(tmpdir()) <= 24 ? tmpdir() : "/tmp")
const root = await mkdtemp(join(temporary, "remote-"))
const fixture = await browserFixture(Number(process.env.MAKO_TEST_BROWSER_PORT ?? 0))
const browsers = new BrowserService([fixture.definition])
let relays = 0
const service = await startControlService(browsers, (conversation, binding) => {
  assert.equal(conversation, "source")
  assert.equal(binding, "local")
}, undefined, {
  devices: async () => ++relays,
  device: async (id, name, asked, signal) => {
    relays++
    return remote.call(id, name, asked, signal)
  },
})
const observing = Promise.withResolvers<void>()
const resumeObserver = Promise.withResolvers<void>()
const sessions = new ControlSessions(async binding => {
  if (binding.startsWith("observer:")) {
    observing.resolve()
    await resumeObserver.promise
  }
  return undefined
}, undefined, new ControlWorkers({ cleanup: { scope: "owned", root } }))
const access = new DeviceAccess(root)
const host = new RemoteControlHost(sessions.remote(() => service, () => access.elsewhere()), () => "studio", {
  access,
  trust: {
    operationIdentity: async () => ({ env: "test", account: "one", device: "destination" }),
    check: async () => ({ run: true, trust: "free" }),
    approve: async () => ({ run: false, why: "not approved" }),
    asked: () => "gone",
  },
})
const command = z.record(z.string(), z.json())
const signal = AbortSignal.timeout(30_000)
const caller = { thread: "one", label: "Test", tier: "full" } as const
// Exercise both real workers over their private sockets. Only the account
// link is simulated. Like a desktop relay, the receiver has its own deadline.
const binding = "remote:cloud:source-host:one"
let turn: string | null = "active"
let endWhileSigning = false
let drop = false
let forwarded = 0
let onCancel: (() => void) | undefined
const remote = new RemoteControl({
  devices: async () => ({
    current: "origin",
    devices: [{ id: "destination", name: "studio", kind: "desktop", lastSeenAt: new Date().toISOString() }],
  }),
  caller: id => id === "source" ? caller : undefined,
  dataDir: () => root,
  activeRequest: () => turn,
  authorize: async () => {
    if (endWhileSigning) turn = null
    return undefined
  },
  call: async (device, channel, args, deadline) => {
    assert.equal(channel, "mako:control-remote")
    assert.equal(device.id, "destination")
    const actor = RemoteCallerSchema.parse(args[0])
    assert.deepEqual(actor, caller)
    const asked = command.parse(args[1])
    if (asked.action === "dispatch") forwarded++
    if (onCancel) deadline.addEventListener("abort", onCancel, { once: true })
    const result = await host.run("cloud:source-host", actor, asked, signal)
    if (drop && asked.action === "dispatch") {
      drop = false
      throw new OwnerUnavailableError(true)
    }
    return result
  },
})
const throughWorker = (lifetime: AbortSignal) =>
  controlClient((action, args) => sessions.call("local", { action, ...args }, lifetime)).device("studio")
const client = controlClient(async (action, args) => {
  assert.equal(action, "device")
  return host.run("cloud:source-host", caller, command.parse(args.command), signal)
}).device("studio")

try {
  const probe = service.remoteBrowser("probe", () => {})
  const request = async (path: string) => {
    const response = await fetch(new URL(path, probe.url), {
      method: "POST", headers: { authorization: "Bearer " + probe.token }, body: JSON.stringify({ action: "status" }),
    })
    await response.body?.cancel()
    return response.status
  }
  for (const path of ["/device", "/devices", "/computer-drive", "/computer-pointer", "/computer-observation"])
    assert.equal(await request(path), 403)
  await service.revoke("probe", "probe")
  assert.equal(await request("/browser"), 401)
  assert.equal((await client.browsers()).available, true)
  assert.equal(fixture.connections(), 0)
  await assert.rejects(host.run("cloud:source-host", caller, { action: "devices" }, signal), /only from a Mako task/)
  assert.equal(relays, 0)
  await assert.rejects(host.run("cloud:source-host", { ...caller, tier: "plan" }, { action: "connect", browser: "fixture" }, signal))
  assert.equal(fixture.connections(), 0)
  await client.connectBrowser("fixture")
  const tab = await client.openTab({ browser: "fixture" })
  await assert.rejects(host.run("cloud:two", { ...caller, thread: "two" }, {
    action: "page", name: "select", args: { browser: "fixture", tab: tab.target.tab },
  }, signal), /leased|held|owned|another|already|use/i)
  assert.equal(fixture.targets.size, 1)
  await sessions.start("local", service.mint("source", "local"), () => service.revoke("source", "local"))
  assert.equal(tab.target.kind, "page")
  // A normal session owns a tab and another Thread has a live worker. A verifier
  // must leave both alone, even when its own read is still starting.
  await sessions.call("local", { action: "status" }, signal)
  const beforeObserver = (await sessions.processes()).bindings
  const observer = throughWorker(signal).observer()
  const started = performance.now()
  const read = observer.status()
  await untilStopped(observing.promise, signal)
  const during = (await sessions.processes()).bindings
  assert.equal(Object.keys(during).length, Object.keys(beforeObserver).length + 1)
  await assert.rejects(remote.call("source", "studio", { action: "device-call", observer: { action: "status" } }, signal), /already running/)
  assert.deepEqual((await sessions.processes()).bindings, during)
  resumeObserver.resolve()
  assert.equal(command.parse(await read).version, 2)
  assert.deepEqual((await sessions.processes()).bindings, beforeObserver)
  console.log(`An isolated observer read and worker exit took ${Math.round(performance.now() - started)} ms including a concurrent refusal. Other bindings survived.`)
  const peer = throughWorker(signal).tab(tab.target)
  const inputs = () => fixture.calls.filter(c => c.method === "Input.dispatchKeyEvent").map(c => c.params.type)
  const { kind: _kind, ...lease } = tab.target
  const review = () => browsers.borrow("review", lease.browser, lease.tab, signal, lease, "review")
  const left = await review()
  const right = await review()
  const receipt = await peer.pressKey("Enter")
  assert.equal(receipt.actor, "agent")
  assert.equal(receipt.device, "studio")
  assert.deepEqual(inputs(), ["keyDown", "keyUp"])
  await left.release()
  assert.ok(right.current())
  await right.release()
  const picker = await browsers.borrow("picker", lease.browser, lease.tab, signal, lease)
  await assert.rejects(tab.pressKey("Enter"), { code: "target-busy", outcome: "not-dispatched" })
  await picker.release()
  const popup = { targetId: "popup", openerId: lease.tab, type: "page", url: "about:blank", title: "Late" }
  fixture.emit(fixture.sessionFor(lease.tab)!, "Target.targetCreated", { targetInfo: popup })
  await peer.observe()
  const { events } = z.object({ events: z.array(z.object({ method: z.string(), params: command })) }).parse(await peer.events())
  assert.deepEqual(events.filter(e => e.method === "mako.input").map(e => e.params), [
    { actor: "agent", action: "press" }, { actor: "person", action: "pick", pick: 1 },
  ])
  assert.deepEqual(events.find(e => e.method === "Target.targetCreated")?.params, { targetInfo: popup })
  const acted = (await access.recent()).filter(e => e.action === "dispatch" && e.outcome === "done")
  assert.deepEqual(acted.map(e => [e.via, e.thread, e.label]), [["source-host", "one", "Test"]])
  console.log("Two passive previews, a picker and a delayed popup left exactly one successful Thread dispatch in the device audit")

  await assert.rejects(throughWorker(AbortSignal.abort()).tab(tab.target).pressKey("Enter"), { outcome: "not-dispatched" })
  assert.equal(forwarded, 1)
  drop = true
  await assert.rejects(peer.pressKey("Enter"), { outcome: "unknown" })
  assert.deepEqual(inputs(), ["keyDown", "keyUp", "keyDown", "keyUp"])
  const sibling = await client.openTab({ browser: "fixture" })
  assert.equal(sibling.target.kind, "page")
  await throughWorker(signal).tab(sibling.target).observe()
  const mustObserve = { code: "observation-required", outcome: "not-dispatched" }
  await assert.rejects(peer.pressKey("Enter"), mustObserve)
  await assert.rejects(peer.raw("press", { key: "Enter" }), mustObserve)
  assert.equal(forwarded, 2, "no replay after losing the receiver's result")
  await peer.observe()
  console.log("An already cancelled input stayed local. A lost result after key-up stayed unknown until a fresh observation")

  const held = fixture.holdNextInput("keyDown")
  const stop = new AbortController()
  const cancelled = Promise.withResolvers<void>()
  onCancel = cancelled.resolve
  const stopped = assert.rejects(throughWorker(stop.signal).tab(tab.target).pressKey("Enter"), { outcome: "unknown" })
  await untilStopped(held.dispatched, signal)
  const active = (await sessions.processes()).bindings
  await remote.call("source", "studio", { action: "device-call", observer: { action: "status" } }, signal)
  assert.deepEqual((await sessions.processes()).bindings, active, "no change during key-down")
  stop.abort()
  await stopped
  await untilStopped(cancelled.promise, signal)
  onCancel = undefined
  held.complete()
  await assert.rejects(peer.pressKey("Enter"), mustObserve)
  await peer.observe()
  assert.equal(forwarded, 3)
  assert.deepEqual(inputs(), ["keyDown", "keyUp", "keyDown", "keyUp", "keyDown", "keyUp"])
  console.log("Caller cancellation reached the sending host after key-down. The independent receiver finished once")

  const before = inputs()
  const delayed = fixture.holdNextProof()
  const refused = assert.rejects(tab.pressKey("Enter"), { outcome: "not-dispatched" })
  const resume = await untilStopped(delayed, signal)
  await access.set(false)
  resume()
  await refused
  assert.deepEqual(inputs(), before, "the receiving device switched off while the input check was pending")
  await assert.rejects(client.browsers(), /turned that off/)
  await assert.rejects(observer.status(), /turned that off/)
  await assert.rejects(sessions.call(binding, { action: "targets", kind: "browsers" }, signal), /stopped taking calls/)
  await access.set(true)
  const checking = fixture.holdNextProof()
  const revoked = assert.rejects(tab.pressKey("Enter"))
  const late = await untilStopped(checking, signal)
  await sessions.stop(binding)
  late()
  await revoked
  assert.deepEqual(inputs(), before, "ending the binding interrupted pending browser input")
  assert.equal(browsers.hasBinding(lease), false)
  assert.equal(fixture.targets.size, 0)
  // The turn ended during signing. No call should reach the account link.
  endWhileSigning = true
  const input = { action: "dispatch", target: { kind: "window", pid: 41, window_id: 7 }, operation: { kind: "press-key", key: "Enter" } }
  await assert.rejects(observer.status(), /calling turn ended/)
  turn = "active"
  await assert.rejects(remote.call("source", "studio", input, signal), /calling turn ended/)
  assert.equal(forwarded, 3)

  // The receiving switch went off while its worker started.
  const opening = new RemoteControlHost({
    running: () => false,
    start: async () => { await access.set(false) },
    call: async () => assert.fail("No input should reach the worker"),
    stop: async () => {},
  }, () => "studio", { access })
  try {
    await assert.rejects(opening.run("cloud:source-host", caller, input, signal), /stopped taking calls/)
  } finally {
    opening.close()
    await access.recent()
  }
  console.log("Receiving switch and session Stop each blocked delayed input. Remote discovery, task ownership, denied relay and tab cleanup passed")
} finally {
  resumeObserver.resolve()
  remote.close()
  host.close()
  await sessions.close()
  service.close()
  await fixture.close()
  await rm(root, { recursive: true, force: true })
}
