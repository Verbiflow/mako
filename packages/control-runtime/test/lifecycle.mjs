import assert from "node:assert/strict"
import { controlClient, ControlFault } from "@mako/control/control"
import { createControlSession } from "@mako/control-runtime/host"

let release
let entered
const connecting = new Promise(resolve => { entered = resolve })
const delayed = new Promise(resolve => { release = resolve })
let closed = 0
let calls = 0
const driver = {
  listTools: async () => { calls++; return [] },
  callTool: async () => { calls++; return {} },
  onClose() {},
  close: async () => { closed++ },
}
const session = createControlSession({ command: "fixture", args: [] }, "close-during-start", async () => {
  entered()
  await delayed
  return driver
}, { surface: "driver", previewEnvironment: {} })
const starting = session.reference()
const reported = starting.then(value => assert.match(value, /closed during startup/))
await connecting
const closing = session.close()
release()
await Promise.all([closing, reported])
await session.close()
assert.equal(closed, 1)
assert.equal(calls, 0)
console.log("Native connection finishing after close is disposed once before any driver call")

// A native driver on another device can answer after the sending worker
// loses its link. A queued raw call shares the same window guard as the SDK.
{
  const entered = Promise.withResolvers()
  const delayed = Promise.withResolvers()
  const inputs = []
  const remote = createControlSession(undefined, "remote-stop", undefined, {
    previewEnvironment: {},
    deviceCall: async (route, { device, command }) => {
      assert.equal(route, "device")
      if (command.action === "observe") return {
        target: command.target, observation: "one", nodes: [], lines: [],
        coverage: { complete: true, omitted: null, textComplete: true },
      }
      inputs.push([device, command.action])
      entered.resolve()
      return delayed.promise
    },
  })
  try {
    const signal = AbortSignal.timeout(5000)
    const client = controlClient((action, args) => remote.call({ action, ...args }, signal))
    const at = { pid: 41, window_id: 7 }
    const win = client.device("Studio").window(at)
    const lost = assert.rejects(win.pressKey("Enter"), { outcome: "unknown" })
    await entered.promise
    const blocked = { code: "observation-required", outcome: "not-dispatched" }
    const queued = assert.rejects(client.device("studio").window(at).raw("press_key", { key: "Enter" }), blocked)
    delayed.reject(new ControlFault("timed-out", "Lost result", "unknown"))
    await Promise.all([lost, queued])
    await client.device("other").window(at).observe()
    await assert.rejects(win.pressKey("Enter"), blocked)
    assert.deepEqual(inputs, [["Studio", "dispatch"]])
    await win.observe()
    console.log("A missing remote native receipt blocks queued input until the exact device and window are observed")
  } finally {
    await remote.close()
  }
}
