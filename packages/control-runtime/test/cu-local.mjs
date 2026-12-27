import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { createServer } from "node:http"
import { join, isAbsolute } from "node:path"
import { controlFaultData } from "@mako/control/control"
import { createControlSession, DriverBroker } from "../dist/host.js"

const directory = process.argv[2]
assert.ok(isAbsolute(directory))
const port = Number(process.env.MAKO_THREAD_PORT)
assert.ok(Number.isInteger(port) && port > 0)
const token = randomUUID()
let paused = false
let checks = 0
const gate = createServer(async (request, response) => {
  if (request.url !== "/computer-drive" || request.headers.authorization !== "Bearer " + token)
    return response.writeHead(403).end()
  let body = ""
  for await (const chunk of request) body += chunk
  assert.deepEqual(JSON.parse(body), { pid: 42, windowId: target.windowId, tool: "click" })
  if (request.headers["x-mako-drive"] === "check") checks++
  response.end(JSON.stringify({ ok: true, value: paused && request.headers["x-mako-drive"] === "check" ?
    { state: "paused", input: "key" } : { state: "active" } }))
})
const previewEnvironment = { MAKO_CONTROL_URL: "http://127.0.0.1:" + port, MAKO_CONTROL_TOKEN: token }
const target = { pid: 42, title: "Fixture", windowId: 0x10000000000001, birthTicks: 0x20000000000002n, lifetime: 0x8000000000000003n }
const action = { button: "Go", label: "count", before: "0", after: "1" }
const fault = (code, outcome = "not-dispatched") => error => {
  assert.deepEqual(controlFaultData(error), { code, outcome })
  return true
}
let fallback = 0
const broker = new DriverBroker({ socket: async () => { fallback++; return null } })
async function run(test, options = {}) {
  const task = randomUUID()
  const controller = new AbortController()
  let audit = ""
  let launches = 0
  let consumed = 0
  let child
  let closed
  const lease = broker.grantCu(task, {
    scope: "synthetic",
    target: { ...target, ...options.target },
    launchPinnedWorker() {
      launches++
      child = spawn(join(directory, "worker"), [], {
        env: { MD_ADAPTER: join(directory, options.legacy ? "md_fake.so" : "md_local.so"), ...(options.kill && { DROP_RECEIPT: "1" }), ...(options.stopAfter && { HOLD_RECEIPT: "1" }) },
        stdio: "pipe",
      })
      child.stderr.on("data", bytes => {
        audit += bytes
        if (options.stopAfter) controller.abort()
      })
      closed = once(child, "close")
      return child
    },
    active: (label, window) => label === task && window.pid === target.pid && !options.denied,
    ...(!options.readOnly && { input: {
      action: { ...action, ...options.action },
      consume() {
        consumed++
        if (options.abort) controller.abort()
        if (options.revoke) broker.revoke(task)
        return !options.used
      },
    } }),
  })
  assert.throws(() => createControlSession(lease, "other", undefined, { previewEnvironment }))
  if (!options.readOnly) assert.throws(() => createControlSession(lease, task))
  assert.throws(() => broker.grantCu("other", { scope: "synthetic", target }))
  const session = createControlSession(lease, task, undefined, { previewEnvironment })
  const call = (name, args = {}) => session.call({ action: "native", name, args: { pid: 42, window_id: target.windowId, ...args } }, controller.signal)
  const read = () => call("get_window_state")
  const click = element_token => call("click", { element_token })
  try {
    await test({ read, click, call, lease, task, session })
    assert.equal(consumed, Number(options.consume ?? false))
    assert.equal(launches, Number(!options.cold))
  } finally {
    await session.close()
    broker.revoke(task)
    await closed
    assert.equal(audit, options.sent ? "sent\n" : "")
  }
}
await once(gate.listen(port, "127.0.0.1"), "listening")
try {
  await run(async ({ read, click, task, lease }) => {
    assert.throws(() => createControlSession(lease, task, undefined, { previewEnvironment }))
    await assert.rejects(broker.connect({ kind: "agent", label: task }))
    await assert.rejects(broker.grant(task))
    const state = await read()
    assert.equal(state.generation, "9007199254740993")
    assert.equal(state.elements[0].label, "Go")
    const ref = state.elements[0].element_token
    paused = true
    await assert.rejects(click(ref), fault("person-paused"))
    paused = false
    assert.equal((await click(ref)).verified, 1)
    assert.equal((await read()).elements[0].element_token, undefined)
    await assert.rejects(click(ref), fault("cu-unavailable"))
  }, { consume: true, sent: true })
  assert.equal(checks, 2)
  for (const options of [{ legacy: true }, { target: { birthTicks: 1n } }, { target: { lifetime: 1n } }, { denied: true, cold: true }])
    await run(({ read }) => assert.rejects(read(), fault("cu-unavailable")), options)
  await run(({ call }) => assert.rejects(call("get_window_state", { window_id: 7 }), fault("cu-unavailable")), { cold: true })
  await run(({ call }) => assert.rejects(call("get_window_state", { command: "other" }), fault("cu-unavailable")), { cold: true })
  await run(async ({ read, click }) => {
    const first = await read()
    await read()
    await assert.rejects(click(first.elements[0].element_token), fault("cu-unavailable"))
  })
  await run(async ({ read }) => assert.equal((await read()).elements[0].element_token, undefined), { readOnly: true })
  for (const options of [{ used: true }, { abort: true }, { revoke: true }, { kill: true }, { stopAfter: true }, { action: { after: "2" } }]) {
    const unknown = Boolean(options.kill || options.action || options.stopAfter)
    await run(async ({ read, click, task }) => {
      const ref = (await read()).elements[0].element_token
      await assert.rejects(click(ref), unknown ? fault("cu-unconfirmed", "unknown") : fault("cu-unavailable"))
      if (unknown) {
        await assert.rejects(broker.grant(task))
        if (!options.stopAfter) await assert.rejects(click(ref), fault("observation-required"))
      }
    }, { ...options, consume: true, sent: unknown })
  }
  const samples = []
  const window = { kind: "window", pid: target.pid, window_id: target.windowId }
  for (let i = 0; i < 30; i++) {
    await run(async ({ session }) => {
      const signal = new AbortController().signal
      const start = performance.now()
      const state = await session.call({ action: "observe", target: window }, signal)
      assert.equal(state.nodes[0].name, "Go")
      const observed = performance.now()
      const receipt = await session.call({ action: "dispatch", target: window, operation: { kind: "activate", ref: state.nodes[0].ref } }, signal)
      assert.equal(receipt.status, "dispatched")
      const end = performance.now()
      samples.push({ read: observed - start, press: end - observed, total: end - start })
    }, { consume: true, sent: true })
  }
  assert.equal(fallback, 0)
  console.log(JSON.stringify(samples))
  console.log("CU local grant checks passed")
} finally {
  await broker.close()
  gate.close()
}
