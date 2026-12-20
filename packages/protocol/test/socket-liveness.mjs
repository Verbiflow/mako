import assert from "node:assert/strict"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"
import { Payload, PING, PONG, PROTOCOL_VERSION, clientSessionOverSockets, encodeGatewayClientFrame, sessionStream } from "../dist/index.js"

class Socket extends EventTarget {
  readyState = 1
  pings = 0
  closes = []
  send(data) {
    if (data === PING) this.pings++
  }
  hear(data) {
    this.dispatchEvent(new MessageEvent("message", { data }))
  }
  close(code) {
    this.closes.push(code)
    this.readyState = 3
    this.dispatchEvent(new Event("close"))
  }
}

const stream = sessionStream("device", "first")
const other = sessionStream("device", "second")
function clock(t) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"] })
  return async (ms) => {
    t.mock.timers.tick(ms)
    await setImmediate()
  }
}

test("staggered followers and wakes share one ping and the earliest deadline, including a lost call", async (t) => {
  const tick = clock(t)
  const socket = new Socket()
  const session = clientSessionOverSockets(() => socket, { wakeProbeMs: 300 })
  const first = session.subscribe({ stream, after: 0 })
  const second = session.subscribe({ stream: other, after: 0 })
  const reply = session.call({
    v: PROTOCOL_VERSION, id: crypto.randomUUID(), op: "files.read", input: Payload.of({}),
    target: { kind: "runtime", runtimeId: "device" }, actor: { kind: "client", client: "desktop", deviceId: "desktop" },
    correlationId: crypto.randomUUID(), attempt: 1,
  })
  await tick(1)
  session.wake()
  session.wake()
  await tick(50)
  session.probe(stream, 100)
  first.close()
  await tick(50)
  for (let i = 0; i < 100; i++) session.probe(other, 100)
  session.wake()
  await tick(49)
  assert.equal(socket.pings, 1)
  assert.deepEqual(socket.closes, [])
  await tick(1)
  assert.deepEqual(socket.closes, [4000])
  assert.equal((await reply).problem.outcome, "unknown")
  await assert.rejects(second.next(), { name: "LinkClosedError" })
  await tick(500)
  assert.deepEqual(socket.closes, [4000])
})

test("any incoming frame answers only this socket and a fresh check can fail in the same clock tick", async (t) => {
  const tick = clock(t)
  const sockets = [new Socket(), new Socket()]
  const session = clientSessionOverSockets(endpoint => sockets[endpoint.kind === "thread" ? 1 : 0])
  session.subscribe({ stream, after: 0 })
  session.subscribe({ stream: "thread:another", after: 0 })
  await tick(1)
  session.wake()
  session.probe(stream, 40)
  await tick(0)
  sockets[0].hear(encodeGatewayClientFrame({ type: "event", event: { v: PROTOCOL_VERSION, stream, seq: 1, at: new Date().toISOString(), event: Payload.of({}) } }))
  await tick(3000)
  assert.deepEqual(sockets.map(s => s.closes), [[], [4000]])
  session.probe(stream, 50)
  await tick(0)
  sockets[0].hear(PONG)
  session.probe(stream, 50)
  await tick(50)
  assert.deepEqual(sockets[0].closes, [4000])
})

test("a wake after a long absence gives a silent socket only its shorter answer time, and a later ordinary wake can't lengthen it", async (t) => {
  const tick = clock(t)
  const socket = new Socket()
  const session = clientSessionOverSockets(() => socket, { wakeProbeMs: 3_000 })
  const followed = session.subscribe({ stream, after: 0 })
  await tick(1)
  session.wake(undefined, 700)
  session.wake()
  await tick(699)
  assert.equal(socket.pings, 1)
  assert.deepEqual(socket.closes, [])
  await tick(1)
  assert.deepEqual(socket.closes, [4000])
  await assert.rejects(followed.next(), { name: "LinkClosedError" })
})

test("a socket that answers within the shorter time after a long absence stays", async (t) => {
  const tick = clock(t)
  const socket = new Socket()
  const session = clientSessionOverSockets(() => socket, { wakeProbeMs: 3_000 })
  session.subscribe({ stream, after: 0 })
  await tick(1)
  session.wake(undefined, 700)
  await tick(300)
  socket.hear(PONG)
  await tick(3_000)
  assert.deepEqual(socket.closes, [])
})

test("the quiet check tightens a wake deadline and the heartbeat sends no competing ping", async (t) => {
  const tick = clock(t)
  const socket = new Socket()
  const session = clientSessionOverSockets(() => socket, { heartbeatMs: 50, quietMs: 30, quietCheckMs: 40, quietProbeMs: 25 })
  session.subscribe({ stream, after: 0 })
  await tick(1)
  session.wake()
  await tick(40)
  await tick(24)
  assert.equal(socket.pings, 1)
  assert.deepEqual(socket.closes, [])
  await tick(1)
  assert.deepEqual(socket.closes, [4000])
})

test("close, replacement and a late open cannot carry a check across sockets", async (t) => {
  const tick = clock(t)
  const old = new Socket(), next = new Socket(), late = new Socket()
  const opening = Promise.withResolvers()
  const available = [old, next, opening.promise]
  const session = clientSessionOverSockets(() => available.shift())
  session.subscribe({ stream, after: 0 })
  await tick(1)
  session.probe(stream, 20)
  await tick(1)
  old.close(1006)
  session.subscribe({ stream, after: 0 })
  await tick(1)
  session.probe(stream, 60)
  await tick(1)
  old.hear(PONG)
  await tick(30)
  assert.deepEqual(next.closes, [])
  await tick(30)
  assert.deepEqual(next.closes, [4000])
  assert.deepEqual(old.closes, [1006])
  session.subscribe({ stream, after: 0 })
  session.probe(stream, 50)
  session.close()
  opening.resolve(late)
  await tick(100)
  assert.equal(late.pings, 0)
  assert.deepEqual(late.closes, [1000])
})

test("two routes to one runtime keep separate checks and a closed session can connect again", async (t) => {
  const tick = clock(t)
  const direct = new Socket(), gateway = new Socket(), replacement = new Socket()
  const sockets = [gateway, replacement]
  const first = clientSessionOverSockets(() => direct)
  const second = clientSessionOverSockets(() => sockets.shift())
  for (const session of [first, second]) {
    session.subscribe({ stream, after: 0 })
    session.probe(stream, 20)
  }
  await tick(1)
  assert.deepEqual([direct.pings, gateway.pings], [1, 1])
  direct.hear(PONG)
  second.close()
  await tick(0)
  second.subscribe({ stream, after: 0 })
  second.probe(stream, 50)
  await tick(25)
  assert.deepEqual(gateway.closes, [1000])
  assert.deepEqual(replacement.closes, [])
  direct.hear(PONG)
  await tick(25)
  assert.deepEqual(replacement.closes, [4000])
  assert.deepEqual(direct.closes, [])
  first.close()
})
