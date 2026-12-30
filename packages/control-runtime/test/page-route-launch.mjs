import assert from "node:assert/strict"
import { syncBuiltinESMExports } from "node:module"
import net from "node:net"
import { mock } from "node:test"
import { ControlFault } from "@mako/control/control"
import { withControlProcesses } from "@mako/control-runtime/processes"
import { createControlSession } from "@mako/control-runtime/session"
import { browserControlClient } from "../dist/browser-control-client.js"
import { DriverNotDispatchedError } from "../dist/driver-broker-client.js"

const bundle_id = "com.example.fixture"
const launch = { action: "native", name: "launch_app", args: { bundle_id, page_route: true } }
const endpoint = "ws://127.0.0.1:9222/devtools/browser/fixture"
let opens = 0
const processes = {
  async command(file) {
    if (file === "/usr/bin/open") {
      opens++
      return { stdout: "", stderr: "" }
    }
    if (file === "/usr/sbin/lsof") return { stdout: "42", stderr: "" }
    assert.equal(file, "/usr/bin/osascript")
    return { stdout: JSON.stringify({ bundle_id, bundle_path: "/Applications/Fixture.app" }), stderr: "" }
  },
}

async function check(failure, reason) {
  opens = 0
  const stop = new AbortController()
  const driver = {
    async listTools() {
      return ["list_windows", "launch_app"].map(name => ({ name, inputSchema: { type: "object", properties: {} } }))
    },
    async callTool(name) {
      if (name === "launch_app") throw new DriverNotDispatchedError("Refused before sending")
      assert.equal(name, "list_windows")
      if (failure === "connect") {
        stop.abort()
        throw new DriverNotDispatchedError("Cancelled while connecting to list windows")
      }
      return { content: [], structuredContent: { windows: [{ window_id: 7 }] } }
    },
    onClose() {},
    async close() {},
  }
  const session = createControlSession({ command: "fixture", args: [] }, "page-route", async () => driver, {
    previewEnvironment: {},
    browserCall: failure === "rejected" ? async () => {
      throw new ControlFault("attach-denied", "Attachment refused", "rejected")
    } : browserControlClient({}),
  })
  try {
    // A direct launch refused before the broker write must leave the session usable.
    await assert.rejects(session.call({ ...launch, args: { bundle_id } }, AbortSignal.timeout(5000)), {
      code: "driver-unavailable", outcome: "not-dispatched",
    })
    // The queued call reaches freePort before the abort, but cannot yet have started open.
    const preflight = new AbortController()
    const pending = session.call(launch, preflight.signal)
    queueMicrotask(() => preflight.abort())
    await assert.rejects(pending, { outcome: "not-dispatched" })
    assert.equal(opens, 0)
    await assert.rejects(session.call(launch, stop.signal), { outcome: "unknown", message: reason })
    await assert.rejects(session.call(launch, AbortSignal.timeout(5000)), { code: "observation-required", outcome: "not-dispatched" })
    assert.equal(opens, 1, "never open a second instance after a failed follow-up")
  } finally {
    await session.close()
  }
}

try {
  mock.method(net, "createServer", () => ({
    once() {},
    listen(_port, _host, ready) { ready() },
    address: () => ({ port: 9222 }),
    close(done) { done() },
  }))
  syncBuiltinESMExports()
  mock.method(globalThis, "fetch", async () => Response.json({ webSocketDebuggerUrl: endpoint }))
  await withControlProcesses(processes, async () => {
    await check("unavailable", /browser control is not attached/)
    await check("connect", /Cancelled while connecting/)
    await check("rejected", /Attachment refused/)
  })
} finally {
  mock.restoreAll()
  syncBuiltinESMExports()
}
console.log("Page route launches stay uncertain after window discovery or browser attachment fails")
