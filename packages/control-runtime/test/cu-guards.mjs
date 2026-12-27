// Host-only opt-in must fail closed without any installed worker.
import assert from "node:assert/strict"
import { controlFaultData } from "@mako/control/control"
import { createControlSession, DriverBroker } from "../dist/host.js"

let starts = 0
const broker = new DriverBroker({ socket: async () => { starts++; return null } })
const grant = {
  scope: "synthetic",
  target: { pid: 42, windowId: 7, title: "Fixture", birthTicks: 1n, lifetime: 2n },
  launchPinnedWorker() { starts++; throw new Error("unexpected start") },
  active: () => false,
}
for (const scope of [undefined, "native", "linux-exact"]) {
  assert.throws(() => broker.grantCu("one", { ...grant, scope, active: () => true }), error =>
    controlFaultData(error)?.outcome === "not-dispatched")
}
const lease = broker.grantCu("one", grant)
assert.throws(() => broker.grantCu("two", grant))
assert.throws(() => createControlSession(lease, "two"))
assert.throws(() => createControlSession(lease, "one", undefined, { surface: "driver" }))
const session = createControlSession(lease, "one")
const target = { kind: "window", pid: 42, window_id: 7 }
try {
  for (const input of [
    { action: "dispatch", target, operation: { kind: "command", language: "shell", source: "true" } },
    { action: "native", name: "launch_app", args: { page_route: true } },
    { action: "observe", target },
  ]) {
    await assert.rejects(session.call(input, new AbortController().signal), error => {
      assert.deepEqual(controlFaultData(error), { code: "cu-unavailable", outcome: "not-dispatched" })
      return true
    })
  }
  await session.close()
  await assert.rejects(broker.grant("one"))
  await assert.rejects(broker.connect({ kind: "agent", label: "one" }))
  broker.revoke("one")
  broker.grantCu("two", grant)
  assert.equal(starts, 0)
} finally {
  await session.close()
  await broker.close()
}
