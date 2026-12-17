import assert from "node:assert/strict"
import { ControlFault, controlClient } from "@mako/control/control"
import { ControlSessions } from "@mako/host/control/sessions"
import type { JsonObject, JsonValue } from "@mako/host/contracts/json"
import { RemoteControl, RemoteControlHost } from "@mako/host/control/remote-control"
import { TicketedCommandSchema } from "@mako/protocol/device-control"
import { z } from "zod"

// Hold a read across a rebind, then lose a result. The worker is scripted so the old
// reply can arrive after its session exited. test-device-browser runs the real workers.
const signal = AbortSignal.timeout(30_000)
const caller = { thread: "one", label: "Test", tier: "ask" } as const
let answer = async (): Promise<JsonValue> => ({ apps: [] })
let launches = 0
let stops = 0
let binding = ""
const sessions = new ControlSessions(async () => undefined, async config => {
  binding = config.taskId
  launches++
  const exit = Promise.withResolvers<"stopped" | "failed">()
  return {
    launch: { bin: "", command: "", sessionFile: "" }, pid: undefined, exited: exit.promise,
    close: async () => exit.resolve("stopped"),
    request: async operation => {
      if (operation.method === "call") return answer()
      assert.equal(operation.method, "stop")
      stops++
      exit.resolve("stopped")
      return { stopped: true }
    },
  }
})
let allowed = true
const host = new RemoteControlHost(sessions.remote(() => undefined, () => true), () => "studio", {
  trust: {
    operationIdentity: async () => ({ env: "test", account: "one", device: "target" }),
    check: async call => {
      if (allowed) return { run: true, trust: "free" }
      assert.equal(call.needs, "computer")
      return { run: false, refusal: "grant-revoked", why: "revoked" }
    },
    approve: async () => assert.fail("only reads"),
    asked: () => "gone",
  },
})
const json = z.record(z.string(), z.json())
const run = (wire: JsonObject) => host.run("desktop:origin", caller, wire, signal)
let incompatible = false
let sent = 0
const remote = new RemoteControl({
  caller: () => caller,
  devices: async () => ({ current: "origin", devices: [{ id: "target", name: "studio", lastSeenAt: new Date().toISOString() }] }),
  dataDir: () => undefined,
  call: async (_, _channel, args) => {
    sent++
    const wire = TicketedCommandSchema.parse(args[1])
    assert.equal(wire.ticket.device, "target")
    assert.equal(wire.ticket.key, undefined)
    assert.equal(wire.ticket.turn, undefined)
    if (incompatible) throw new Error("This call cannot carry a device ticket.")
    return run(wire)
  },
})
const observer = controlClient((_action, args) => remote.call("local", "studio", json.parse(args.command), signal)).device("studio").observer()
try {
  assert.equal(sent, 0)
  incompatible = true
  await assert.rejects(observer.apps(), /cannot carry/)
  assert.equal(sent, 1, "never fall back to a persistent read")
  incompatible = false
  allowed = false
  await assert.rejects(observer.apps(), /revoked/)
  allowed = true
  const ticket = { device: "target", id: "a".repeat(43), expires: Date.now() + 60_000 }
  const wire = { action: "device-call", ticket, command: { action: "status" } }
  await assert.rejects(run({ ...wire, ticket: { ...ticket, device: "other" } }), /device account/)
  await assert.rejects(run({ ...wire, ticket: { ...ticket, expires: 1 } }), /expired/)
  const target = { kind: "window", pid: 42, window_id: 5 }
  for (const action of ["dispatch", "recording", "page", "connect", "exec", "xfer-plan", "net-open", "stop"]) {
    await assert.rejects(remote.call("local", "studio", { action: "device-call", observer: { action, target } }, signal), /host operation/)
  }
  await assert.rejects(run({ ...wire, command: { action: "recording", operation: "start", target } }), /cannot carry/)
  await assert.rejects(run({ ...wire, command: { action: "capture", target, options: { screenshot_out_file: "output" } } }), /cannot carry/)
  assert.equal(launches, 0)

  const entered = Promise.withResolvers<void>()
  const reading = Promise.withResolvers<JsonValue>()
  answer = () => { entered.resolve(); return reading.promise }
  const late = assert.rejects(observer.apps(), /ended during the read/)
  await entered.promise
  await sessions.stop(binding)
  const replacement = await sessions.start(binding)
  reading.resolve({ apps: [] })
  await late
  assert.equal(sessions.get(binding), replacement)
  assert.equal(stops, 0)
  await sessions.stop(binding)

  answer = async () => { throw new ControlFault("session-connection-failed", "lost reply", "unknown") }
  await assert.rejects(observer.windows(42), /lost reply/)
  assert.ok(sessions.running(binding))
  await assert.rejects(observer.status(), /already running/)
  assert.equal(stops, 0)
  console.log("Observer reads refused unsafe operations and stale authority. A late reply and an unknown result sent no stop.")
} finally {
  host.close()
  remote.close()
  await sessions.close()
}
