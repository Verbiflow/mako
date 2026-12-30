import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { EventEmitter } from "node:events"
import { PassThrough } from "node:stream"
import { test } from "node:test"
import { controlFaultData } from "@mako/control/control"
import { createControlSession, DriverBroker } from "../dist/host.js"

const previewEnvironment = { MAKO_CONTROL_URL: "http://127.0.0.1", MAKO_CONTROL_TOKEN: randomUUID() }
const tree = Buffer.from(JSON.stringify([{ role: "button", name: "Go" }]))
function reply(id, verified = 0, body = Buffer.alloc(0)) {
  const header = Buffer.alloc(36)
  header.writeUInt32LE(id)
  header.writeInt32LE(1, 4)
  header.writeUInt32LE(verified, 12)
  header.writeBigUInt64LE(1n, 16)
  header.writeUInt32LE(body.length, 24)
  return Buffer.concat([header, body])
}

function fixture(t, mode = "ok", windowId = 7) {
  const task = randomUUID()
  const broker = new DriverBroker({ socket: async () => assert.fail("unexpected fallback") })
  const stats = { gates: 0, runs: 0, consumes: 0 }
  t.mock.method(globalThis, "fetch", async url => {
    if (new URL(url).pathname === "/computer-drive") stats.gates++
    return Response.json({ ok: true, value: { state: "active" } })
  })
  const running = Promise.withResolvers()
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    killed: false,
    // A descendant can keep stdout open after the worker is gone.
    kill() { this.killed = true; return true },
  })
  child.stdin.on("data", frame => {
    const id = frame.readUInt32LE(4)
    const command = frame.readUInt32LE(8)
    if (command === 8) return child.stdout.write(reply(id))
    if (command === 3) {
      const state = reply(id, 0, tree)
      return child.stdout.write(mode === "future" ? Buffer.concat([state, reply(id + 1, 1)]) : state)
    }
    assert.equal(command, 6)
    stats.runs++
    running.resolve()
    if (mode === "hold" || mode === "future") return
    const receipt = reply(id, 1)
    child.stdout.write(mode === "trailing" ? Buffer.concat([receipt, Buffer.from("!")]) : receipt)
  })
  const authority = { active: mode !== "inactive" }
  const receivers = new Set()
  const grant = {
    scope: "synthetic",
    target: { pid: 42, windowId, title: "Fixture", birthTicks: 1n, lifetime: 2n },
    active() {
      if (this !== undefined) receivers.add("active")
      return authority.active
    },
    launchPinnedWorker() {
      if (this !== undefined) receivers.add("launch")
      return child
    },
    input: {
      action: { button: "Go", label: "count", before: "0", after: "1" },
      consume() {
        if (this !== undefined) receivers.add("consume")
        stats.consumes++
        return mode !== "denied"
      },
    },
  }
  const session = createControlSession(broker.grantCu(task, grant), task, undefined, { previewEnvironment })
  const revoke = () => broker.revoke(task)
  t.after(async () => {
    await session.close()
    await broker.close()
    child.stdout.destroy()
  })
  const target = { pid: 42, window_id: windowId }
  const call = (name, args) => session.call({ action: "native", name, args }, new AbortController().signal)
  const read = async () => (await call("get_window_state", target)).elements[0].element_token
  const click = (element_token, args = target) => call("click", { ...args, element_token })
  const observe = () => session.call({ action: "observe", target: { kind: "window", ...target } }, new AbortController().signal)
  return { read, click, observe, stats, revoke, grant, child, receivers, authority, running: running.promise }
}
const denied = error => controlFaultData(error)?.outcome === "not-dispatched"
const unknown = error => controlFaultData(error)?.outcome === "unknown"

test("CU needs the current lease's token and explicitly supplied exact target before the gate", async t => {
  const a = fixture(t)
  const old = await a.read()
  a.revoke()
  const b = fixture(t, "ok", 8)
  const current = await b.read()
  assert.notEqual(current, old)
  await assert.rejects(b.click(old), denied)
  for (const args of [{}, { pid: 42 }, { window_id: 8 }, { pid: 0, window_id: 8 }, { pid: 42, window_id: -1 }])
    await assert.rejects(b.click(current, args), denied)
  assert.deepEqual(b.stats, { gates: 0, consumes: 0, runs: 0 })
  const results = await Promise.allSettled(Array.from({ length: 30 }, () => b.click(current)))
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1)
  assert.deepEqual(b.stats, { gates: 2, consumes: 1, runs: 1 })
})

test("CU aliases cannot cross sessions", async t => {
  const a = fixture(t)
  const first = (await a.observe()).nodes[0].ref
  a.revoke()
  const b = fixture(t)
  const second = (await b.observe()).nodes[0].ref
  assert.notEqual(first, second)
  await assert.rejects(b.click(first), denied)
  assert.equal(b.stats.gates, 0)
})

test("CU calls strict host functions without a grant, input or lease receiver", async t => {
  const f = fixture(t)
  f.grant.scope = "native"
  f.grant.target.windowId = 99
  f.grant.input.action.button = "Other"
  assert.equal((await f.click(await f.read())).verified, 1)
  assert.deepEqual([...f.receivers], [])
  assert.equal(f.stats.consumes, 1)
})

test("CU checks live authority independently of later grant edits", async t => {
  const f = fixture(t)
  const ref = await f.read()
  f.grant.active = () => true
  f.authority.active = false
  await assert.rejects(f.click(ref), denied)
  assert.equal(f.stats.consumes, 0)
  assert.equal(f.stats.runs, 0)
})

test("CU binds the original host callbacks", async t => {
  const f = fixture(t, "denied")
  f.grant.launchPinnedWorker = () => assert.fail("launcher replaced")
  const ref = await f.read()
  f.grant.input.consume = () => true
  await assert.rejects(f.click(ref), denied)
  assert.equal(f.stats.consumes, 1)
  assert.equal(f.stats.runs, 0)
})

test("CU cannot replace denied device authority with a new callback", async t => {
  const f = fixture(t, "inactive")
  f.grant.active = () => true
  await assert.rejects(f.read(), denied)
  assert.equal(f.child.killed, false)
})

test("CU refuses a future receipt bundled with a tree", async t => {
  const f = fixture(t, "future")
  await assert.rejects(f.read(), denied)
  assert.equal(f.child.killed, true)
  assert.equal(f.stats.runs, 0)
})

test("CU refuses unsolicited bytes between exchanges before spending approval", async t => {
  const f = fixture(t)
  const ref = await f.read()
  f.child.stdout.write(reply(3, 1))
  await assert.rejects(f.click(ref), denied)
  assert.equal(f.child.killed, true)
  assert.equal(f.stats.consumes, 0)
  assert.equal(f.stats.runs, 0)
})

test("CU reports unknown for a receipt followed by garbage", async t => {
  const f = fixture(t, "trailing")
  await assert.rejects(f.click(await f.read()), unknown)
  assert.equal(f.child.killed, true)
  assert.equal(f.stats.runs, 1)
})

for (const trigger of ["revoke", "timeout"]) {
  test("CU settles on " + trigger + " without waiting for worker EOF", async t => {
    const f = fixture(t, "hold")
    t.mock.timers.enable({ apis: ["setTimeout"] })
    const result = assert.rejects(f.click(await f.read()), unknown)
    await f.running
    if (trigger === "revoke") f.revoke()
    else t.mock.timers.tick(5000)
    assert.equal(f.child.killed, true)
    assert.equal(f.child.stdout.destroyed, true)
    await result
    assert.equal(f.stats.runs, 1)
  })
}
