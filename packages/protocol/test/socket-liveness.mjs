import assert from "node:assert/strict"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"
import { AnswerTime, Payload, PING, PONG, PROTOCOL_VERSION, answerTime, clientSessionOverSockets, connectingWithin, encodeGatewayClientFrame, runtimeLinkOverSocket, sendPing, sessionStream } from "../dist/index.js"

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
  // Round trips are read on the monotonic clock, which the mock timers don't move.
  t.mock.method(performance, "now", () => Date.now())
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
  // The gateway answers every ping, after whatever it sent before it.
  sockets[0].hear(PONG)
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
  for (const session of [first, second]) session.subscribe({ stream, after: 0 })
  // Each socket is in hand: a connection not yet open isn't asked.
  await tick(0)
  for (const session of [first, second]) session.probe(stream, 20)
  await tick(1)
  assert.deepEqual([direct.pings, gateway.pings], [1, 1])
  direct.hear(PONG)
  second.close()
  await tick(0)
  second.subscribe({ stream, after: 0 })
  await tick(0)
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

test("a call made while its socket is being asked whether it's alive waits: it's never written to a socket that stays silent, and is said never sent", async (t) => {
  const tick = clock(t)
  class Recording extends Socket {
    calls = 0
    send(data) {
      super.send(data)
      if (data !== PING) this.calls++
    }
  }
  const call = (id = crypto.randomUUID()) => ({
    v: PROTOCOL_VERSION, id, op: "host.live-prompt", input: Payload.of({}),
    target: { kind: "runtime", runtimeId: "device" }, actor: { kind: "client", client: "web", deviceId: "phone" },
    correlationId: crypto.randomUUID(), attempt: 1,
  })
  const silent = new Recording()
  const session = clientSessionOverSockets(() => silent)
  session.subscribe({ stream, after: 0 })
  await tick(1)
  session.wake(undefined, 700)
  const reply = session.call(call())
  await tick(699)
  assert.equal(silent.calls, 1, "only the subscription went out while the socket was asked")
  await tick(1)
  assert.deepEqual(silent.closes, [4000])
  assert.equal((await reply).problem.outcome, "not-applied")
  assert.equal(silent.calls, 1)

  const answering = new Recording()
  const again = clientSessionOverSockets(() => answering)
  again.subscribe({ stream, after: 0 })
  await tick(1)
  again.wake(undefined, 700)
  const id = crypto.randomUUID()
  const answered = again.call(call(id))
  await tick(100)
  assert.equal(answering.calls, 1)
  answering.hear(PONG)
  await tick(0)
  assert.equal(answering.calls, 2, "written once the socket answered")
  answering.hear(encodeGatewayClientFrame({ type: "reply", reply: { v: PROTOCOL_VERSION, id, ok: true, value: Payload.of({}) } }))
  assert.equal((await answered).ok, true)
  await tick(1000)
  assert.deepEqual(answering.closes, [])
})

/** The most a round trip is taken to be (heartbeat.ts's `ROUND_TRIP_MOST_MS`). */
const ROUND_TRIP_MOST_MS = 10_000
/** What a dial is given besides its round trips (heartbeat.ts's `DIAL_EXTRA_MS`). */
const DIAL_EXTRA_MS = 3_000

/** What `AnswerTime` gives after these round trips, worked out here as RFC 6298 says: the smoothed one plus four times its variation. */
function roundTripOf(samples) {
  let smoothed = samples[0]
  let variation = samples[0] / 2
  for (const ms of samples.slice(1)) {
    variation = 0.75 * variation + 0.25 * Math.abs(smoothed - ms)
    smoothed = 0.875 * smoothed + 0.125 * ms
  }
  return smoothed + 4 * variation
}

/** A socket a round trip of `roundTripMs` from the gateway, opening in `openMs` as a real dial takes more than one. */
class Slow extends Socket {
  readyState = 0
  answers = true
  constructor(openMs, roundTripMs) {
    super()
    this.roundTripMs = roundTripMs
    setTimeout(() => {
      this.readyState = 1
      this.dispatchEvent(new Event("open"))
    }, openMs)
  }
  send(data) {
    super.send(data)
    if (data === PING && this.answers) setTimeout(() => this.readyState === 1 && this.hear(PONG), this.roundTripMs)
  }
}

test("a connection seconds from the gateway isn't checked while it opens, answers its checks late and stays, and one that stops answering ends past the round trip its pongs showed", async (t) => {
  const tick = clock(t)
  const roundTripMs = 3_200
  const openMs = 2 * roundTripMs
  const heartbeatMs = 20_000
  const socket = new Slow(openMs, roundTripMs)
  const session = clientSessionOverSockets(() => socket, { heartbeatMs })
  session.subscribe({ stream, after: 0 })
  await tick(0)
  // A follower of a conversation at work, silent 3 s, probes; a network change wakes the session. Neither asks a
  // connection still opening: it was dropped before its answer could arrive, and so was every one after it.
  await tick(3_000)
  session.probe(stream, 1_500)
  session.wake()
  await tick(0)
  await tick(openMs - 3_000 - 1)
  assert.deepEqual([socket.pings, socket.closes], [0, []], "nothing is asked of a connection still opening")
  await tick(1)
  assert.deepEqual(socket.closes, [], "checked while it opened, it isn't dropped once open")
  // Opened: its opening bounds its round trip until a pong measures it.
  session.probe(stream, 1_500)
  await tick(0)
  assert.equal(socket.pings, 1)
  await tick(roundTripMs)
  assert.deepEqual(socket.closes, [], "a probe is answered a round trip later and the connection stays")
  // The heartbeat's ping is measured as the probe's was.
  await tick(heartbeatMs - roundTripMs)
  assert.equal(socket.pings, 2)
  await tick(roundTripMs)
  socket.answers = false
  await tick(800)
  session.probe(stream, 1_500)
  await tick(0)
  const answerMs = 1_500 + roundTripOf([roundTripMs, roundTripMs])
  assert.notEqual(answerMs, 1_500 + openMs, "only the pongs give this deadline")
  assert.notEqual(answerMs, 1_500 + roundTripOf([roundTripMs]), "only both pongs give this deadline")
  await tick(Math.ceil(answerMs) - 1)
  assert.deepEqual(socket.closes, [])
  await tick(1)
  assert.deepEqual(socket.closes, [4000], "one that stops answering ends past its round trip")
})

test("a connection whose path gets slower keeps up: its later pongs lengthen its checks' deadlines", async (t) => {
  const tick = clock(t)
  const heartbeatMs = 5_000
  const socket = new Slow(100, 100)
  const session = clientSessionOverSockets(() => socket, { heartbeatMs })
  session.subscribe({ stream, after: 0 })
  await tick(0)
  await tick(100)
  await tick(heartbeatMs)
  await tick(100)
  // A phone moves to a weak signal: the same connection now answers seconds later.
  socket.roundTripMs = 3_200
  await tick(heartbeatMs - 100)
  assert.equal(socket.pings, 2)
  await tick(3_200)
  session.probe(stream, 1_500)
  await tick(0)
  assert.equal(socket.pings, 3)
  await tick(3_200)
  assert.deepEqual(socket.closes, [], "the deadline follows the round trip the heartbeat measured")
})

test("pings out together are each answered in turn, and the round trip follows their answers up to its ceiling", () => {
  let now = 0
  const answer = new AnswerTime(() => now)
  answer.dialed()
  now = 6_400
  answer.opened()
  assert.equal(answer.within(1_500), 7_900, "until a pong, the opening bounds the round trip")
  now = 7_000
  answer.pinged()
  now = 8_000
  answer.pinged()
  now = 10_200
  answer.answered()
  assert.equal(answer.within(0), roundTripOf([3_200]), "the first pong answers the ping sent at 7 s")
  now = 10_500
  answer.pinged()
  now = 11_200
  answer.answered()
  assert.equal(answer.within(0), roundTripOf([3_200, 3_200]), "the second pong answers the ping sent at 8 s, not the one at 10.5 s")
  now = 13_700
  answer.answered()
  assert.equal(answer.within(0), roundTripOf([3_200, 3_200, 3_200]))
  answer.answered()
  assert.equal(answer.within(0), roundTripOf([3_200, 3_200, 3_200]), "a pong with no ping out measures nothing")
  now = 20_000
  answer.pinged()
  now += ROUND_TRIP_MOST_MS
  answer.answered()
  assert.equal(answer.within(0), roundTripOf([3_200, 3_200, 3_200]), "a ping answered at the ceiling measured a pause, not the path, and counts for nothing")
  const slept = new AnswerTime(() => now)
  slept.dialed()
  now += 3_600_000
  slept.opened()
  assert.equal(slept.within(1_500), 1_500 + ROUND_TRIP_MOST_MS, "a dial that spanned a pause bounds the round trip at the ceiling")
})

test("each answer moves the round trip as RFC 6298 says: the variation from the round trip before it, then an eighth of the way to the new one", () => {
  let now = 0
  const answer = new AnswerTime(() => now)
  const samples = [100, 3_200, 400, 9_000, 50]
  for (const [i, ms] of samples.entries()) {
    answer.pinged()
    now += ms
    answer.answered()
    assert.equal(answer.roundTrip(), Math.min(roundTripOf(samples.slice(0, i + 1)), ROUND_TRIP_MOST_MS), `after ${samples.slice(0, i + 1).join(", ")} ms`)
  }
})

test("a wake measures the round trip afresh: one slow answer before it doesn't keep later deadlines long", () => {
  let now = 0
  const answer = new AnswerTime(() => now)
  const answeredIn = (ms) => {
    answer.pinged()
    now += ms
    answer.answered()
  }
  for (let i = 0; i < 4; i++) answeredIn(50)
  answeredIn(8_000)
  const slow = answer.within(0)
  assert.ok(slow > 5_000, `one 8 s answer lengthens the deadline: ${slow} ms`)
  answer.restart()
  assert.equal(answer.within(0), slow, "until the next answer, a deadline runs past the last estimate")
  answeredIn(50)
  assert.equal(answer.within(0), roundTripOf([50]), "the first answer after a wake is the round trip")
  answeredIn(60)
  assert.equal(answer.within(0), roundTripOf([50, 60]), "and later ones smooth from it")
})

test("a restart counts only answers to pings sent since it: one already out measured the old path, or the pause", () => {
  let now = 0
  const answer = new AnswerTime(() => now)
  for (let i = 0; i < 4; i++) {
    answer.pinged()
    now += 63
    answer.answered()
  }
  const before = answer.within(0)
  // A heartbeat goes out; the machine stalls 6 s; the wake restarts the estimate and sends its own ping.
  answer.pinged()
  now += 6_000
  answer.restart()
  answer.pinged()
  answer.answered()
  assert.equal(answer.within(0), before, "the ping sent before the restart measures nothing")
  assert.equal(answer.current(), undefined, "nor does the estimate stand for the path until the wake's ping is answered")
  now += 50
  answer.answered()
  assert.equal(answer.within(0), roundTripOf([50]), "the wake's own answer is the round trip")
  assert.equal(answer.current(), roundTripOf([50]))
})

test("a round trip measured two heartbeats ago doesn't stand for the path now", () => {
  let now = 0
  const answer = new AnswerTime(() => now)
  answer.dialed()
  now += 200
  answer.opened()
  assert.equal(answer.current(), 200)
  now += 60_000
  assert.equal(answer.current(), 200)
  now += 1
  assert.equal(answer.current(), undefined)
  assert.equal(answer.within(0), 200, "its own probes still run past it")
})

test("round trips are read on the monotonic clock: a wall clock moved forward measures nothing", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] })
  const answer = new AnswerTime()
  answer.pinged()
  t.mock.timers.tick(5_000)
  answer.answered()
  assert.ok(answer.within(0) < 1_000, `the wall clock's 5 s aren't a round trip: ${answer.within(0)} ms`)
})

/** A socket whose path died before its upgrade was answered: it stays opening. */
class Never extends Socket {
  readyState = 0
}

test("a connection that never opens ends once it has been opening longer than a dial takes, and its socket is closed at once", async (t) => {
  const tick = clock(t)
  const socket = new Never()
  const session = clientSessionOverSockets(() => socket, { heartbeatMs: 25_000 })
  const subscription = session.subscribe({ stream, after: 0 })
  let endedAt
  subscription.next().then(() => {}, () => { endedAt = Date.now() })
  await tick(0)
  // With no other connection to the gateway to go by, a dial is given three round trips of the most one is taken to be.
  const openingMs = 1_500 + DIAL_EXTRA_MS + 3 * ROUND_TRIP_MOST_MS
  await tick(2_000)
  session.wake()
  // A follower of a conversation at work probes after each 3 s of silence.
  for (let at = 2_000; at <= openingMs; at += 3_000) {
    session.probe(stream, 1_500)
    await tick(3_000)
  }
  assert.equal(endedAt, undefined, "still within a dial's time")
  session.probe(stream, 1_500)
  await tick(0)
  assert.ok(endedAt !== undefined && endedAt > openingMs && endedAt <= openingMs + 3_000, `ended by the first probe past ${openingMs} ms: ${endedAt}`)
  assert.deepEqual(socket.closes, [4000], "its socket is closed though it never opened")
  assert.equal(socket.pings, 0)
})

test("a connection opening beside others that have shown the gateway's round trip is given a dial at the longest of theirs", async (t) => {
  const tick = clock(t)
  const sockets = { near: new Slow(100, 100), far: new Slow(1_000, 1_000), elsewhere: new Never() }
  const session = clientSessionOverSockets((endpoint) => sockets[endpoint.runtimeId])
  for (const runtime of ["near", "far"]) session.subscribe({ stream: sessionStream(runtime, "first"), after: 0 })
  await tick(0)
  await tick(1_000)
  for (const runtime of ["near", "far"]) session.probe(sessionStream(runtime, "first"), 1_500)
  await tick(0)
  // Each answer is timed when its tick ends: the nearer one's comes first.
  await tick(100)
  await tick(900)
  assert.notEqual(roundTripOf([100]), roundTripOf([1_000]))
  const shownMs = roundTripOf([1_000])
  const elsewhere = sessionStream("elsewhere", "first")
  session.subscribe({ stream: elsewhere, after: 0 })
  await tick(0)
  const openingMs = 1_500 + DIAL_EXTRA_MS + 3 * shownMs
  await tick(openingMs)
  session.probe(elsewhere, 1_500)
  await tick(0)
  assert.deepEqual(sockets.elsewhere.closes, [], "within three of the slower connection's round trips, a dial's extra and the slack")
  await tick(1)
  session.probe(elsewhere, 1_500)
  await tick(0)
  assert.deepEqual(sockets.elsewhere.closes, [4000], "past them, it won't open")
  assert.deepEqual([sockets.near.closes, sockets.far.closes], [[], []])
})

test("a session's first connection is given a dial at a round trip measured outside it, its token's request, no longer than the ceiling allows", async (t) => {
  const tick = clock(t)
  for (const [measuredMs, roundTripMs] of [[300, 300], [60_000, ROUND_TRIP_MOST_MS]]) {
    const socket = new Never()
    const session = clientSessionOverSockets(() => socket, { roundTrip: () => measuredMs })
    session.subscribe({ stream, after: 0 })
    await tick(0)
    const openingMs = 1_500 + DIAL_EXTRA_MS + 3 * roundTripMs
    await tick(openingMs)
    session.probe(stream, 1_500)
    await tick(0)
    assert.deepEqual(socket.closes, [], `within three of ${roundTripMs} ms and the slack`)
    await tick(1)
    session.probe(stream, 1_500)
    await tick(0)
    assert.deepEqual(socket.closes, [4000], `past them, after a measured ${measuredMs} ms`)
  }
})

test("a dial isn't timed at another connection's round trip that a wake restarted, but at the longest one standing", async (t) => {
  const tick = clock(t)
  const elsewhere = sessionStream("elsewhere", "first")
  /** A session whose near connection shows a 100 ms path; `restarted`: then a wake, whose answer the path withholds. */
  const near = async (options, restarted) => {
    const sockets = { near: new Slow(100, 100), elsewhere: new Never() }
    const session = clientSessionOverSockets((endpoint) => sockets[endpoint.runtimeId], options)
    session.subscribe({ stream: sessionStream("near", "first"), after: 0 })
    await tick(0)
    await tick(100)
    assert.equal(answerTime(sockets.near).current(), 100)
    if (restarted) {
      sockets.near.answers = false
      session.wake(undefined, 60_000)
    }
    session.subscribe({ stream: elsewhere, after: 0 })
    await tick(0)
    return { session, sockets }
  }
  /** Not dropped at `openingMs` after its dial, and dropped just past it. */
  const givenUpAt = async ({ session, sockets }, openingMs, why) => {
    await tick(openingMs)
    session.probe(elsewhere, 1_500)
    await tick(0)
    assert.deepEqual(sockets.elsewhere.closes, [], why)
    await tick(1)
    session.probe(elsewhere, 1_500)
    await tick(0)
    assert.deepEqual(sockets.elsewhere.closes, [4000], why)
    session.close()
  }
  await givenUpAt(await near({}, true), 1_500 + DIAL_EXTRA_MS + 3 * ROUND_TRIP_MOST_MS, "a restarted 100 ms stands for nothing: nothing measured, 10 s each")
  await givenUpAt(await near({ roundTrip: () => 1_000 }, false), 1_500 + DIAL_EXTRA_MS + 3 * 1_000, "the outside 1 s, longer than the near 100 ms")
  await givenUpAt(await near({ roundTrip: () => 50 }, false), 1_500 + DIAL_EXTRA_MS + 3 * 100, "the near 100 ms, longer than the outside 50 ms")
})

test("a connection that never opens ends with the quiet check though nothing else asks, and the next call dials afresh", async (t) => {
  const tick = clock(t)
  const sockets = [new Never(), new Socket()]
  const opened = []
  // The token's request took 100 ms: a dial is given 8.3 s with the quiet probe's slack, shorter than being quiet.
  const session = clientSessionOverSockets(() => { const socket = sockets[opened.length]; opened.push(socket); return socket }, { heartbeatMs: 25_000, roundTrip: () => 100 })
  const call = () => session.call({
    v: PROTOCOL_VERSION, id: crypto.randomUUID(), op: "files.read", input: Payload.of({}),
    target: { kind: "runtime", runtimeId: "device" }, actor: { kind: "client", client: "desktop", deviceId: "desktop" },
    correlationId: crypto.randomUUID(), attempt: 1,
  })
  // An idle conversation's read: no follower probes it, and no wake comes.
  const read = call()
  await tick(0)
  // Looked at every 5 s from its dial, with the quiet probe's 5 s slack.
  const openingMs = 5_000 + DIAL_EXTRA_MS + 3 * 100
  await tick(Math.floor(openingMs / 5_000) * 5_000)
  assert.deepEqual(sockets[0].closes, [], "still within a dial's time")
  await tick(5_000)
  assert.deepEqual(sockets[0].closes, [4000], "ended at the first look past it")
  const reply = await read
  assert.equal(!reply.ok && reply.problem.type, "urn:mako:problem:unavailable", "the read is answered, not left waiting")
  // A call is written only to an open socket: one that never opened sent nothing, so the call is safe to repeat.
  assert.equal(reply.problem.outcome, "not-applied", "said never sent")
  void call()
  await tick(0)
  assert.equal(opened.length, 2, "the next call dials afresh")
  session.close()
})

test("a connection's checks stop with it: none is left running once it closes, from either end", async (t) => {
  // On mock timers, so a check left running fails here rather than keeping the process alive. The quiet check looks at
  // its connection's opening each time it runs, and the heartbeat at its socket's state.
  const tick = clock(t)
  for (const end of ["session", "far end"]) {
    const socket = new Socket()
    let looks = 0
    let state = socket.readyState
    Object.defineProperty(socket, "readyState", { get: () => (looks++, state), set: (value) => { state = value } })
    const looked = t.mock.method(answerTime(socket), "opening")
    const session = clientSessionOverSockets(() => socket, { heartbeatMs: 25_000 })
    session.subscribe({ stream, after: 0 })
    await tick(0)
    await tick(5_000)
    assert.equal(looked.mock.callCount(), 1, `its quiet check runs (${end})`)
    const beforeBeat = looks
    await tick(20_000)
    assert.ok(looks > beforeBeat, `and its heartbeat (${end})`)
    if (end === "session") session.close()
    else socket.close(1006)
    await tick(0)
    const [quiet, beat] = [looked.mock.callCount(), looks]
    // In steps: a long tick runs an interval once, at its end.
    for (let at = 0; at < 60_000; at += 5_000) await tick(5_000)
    assert.equal(looked.mock.callCount(), quiet, `its quiet check stops once it's closed by the ${end}`)
    assert.equal(looks, beat, `and its heartbeat (${end})`)
    session.close()
  }
})

test("a connection dropped while it opened writes nothing, though its socket opens after: no call, subscription, watch, SSH stream or ping", async (t) => {
  const tick = clock(t)
  class Late extends Socket {
    readyState = 0
    frames = []
    send(data) {
      super.send(data)
      if (data !== PING) this.frames.push(data)
    }
    // Its dial goes on though it was closed, as a socket's can when the close reaches it late.
    close(code) {
      this.closes.push(code)
    }
    open() {
      this.readyState = 1
      this.dispatchEvent(new Event("open"))
    }
  }
  const sockets = []
  const dialed = []
  // The token's request took 100 ms: the quiet check gives each dial 8.3 s, and looks at 5 s and 10 s.
  const session = clientSessionOverSockets((endpoint) => {
    dialed.push(`${endpoint.kind} ${endpoint.runtimeId ?? endpoint.threadId}`)
    const socket = new Late()
    sockets.push(socket)
    return socket
  }, { heartbeatMs: 25_000, roundTrip: () => 100 })
  const read = session.call({
    v: PROTOCOL_VERSION, id: crypto.randomUUID(), op: "files.read", input: Payload.of({}),
    target: { kind: "runtime", runtimeId: "device" }, actor: { kind: "client", client: "desktop", deviceId: "desktop" },
    correlationId: crypto.randomUUID(), attempt: 1,
  })
  const subscription = session.subscribe({ stream, after: 0 })
  subscription.next().catch(() => undefined)
  session.watch({ threadId: "device", stream: "stream-m1", request: Payload.of({ width: 1 }) })
  session.ssh({ threadId: "device", stream: "stream-s1" })
  await tick(0)
  await tick(10_000)
  assert.deepEqual(dialed.sort(), ["runtime device", "thread device"], "one connection to the runtime and one to the Thread, each dialed once")
  assert.deepEqual(sockets.map((socket) => socket.closes), sockets.map(() => [4000]), "each dropped")
  const reply = await read
  assert.equal(!reply.ok && reply.problem.outcome, "not-applied", "the call said never sent")
  for (const socket of sockets) socket.open()
  // Past the silence that would drop a connection whose heartbeat ran, in steps: a long tick runs an interval once.
  for (let at = 0; at < 90_000; at += 5_000) await tick(5_000)
  assert.deepEqual(sockets.flatMap((socket) => socket.frames), [], "nothing written when the sockets open after all")
  assert.deepEqual(sockets.map((socket) => socket.pings), sockets.map(() => 0), "nor pinged")
  assert.deepEqual(sockets.map((socket) => socket.closes), sockets.map(() => [4000]), "and no heartbeat started on them")
  session.close()
})

/** A socket whose close the far end hasn't finished: `close` begins it (or, `stays`, leaves it open), `end` finishes it. */
class Ending extends Socket {
  frames = []
  stays = false
  send(data) {
    super.send(data)
    if (data !== PING) this.frames.push(data)
  }
  close(code) {
    this.closes.push(code)
    if (!this.stays) this.readyState = 2
  }
  end() {
    this.readyState = 3
    this.dispatchEvent(new Event("close"))
  }
}

const readCall = () => ({
  v: PROTOCOL_VERSION, id: crypto.randomUUID(), op: "files.read", input: Payload.of({}),
  target: { kind: "runtime", runtimeId: "device" }, actor: { kind: "client", client: "desktop", deviceId: "desktop" },
  correlationId: crypto.randomUUID(), attempt: 1,
})

test("a call its connection refuses to write, as its socket closes or after the session closed, is answered as never sent, unless a frame of it went", async (t) => {
  const tick = clock(t)
  for (const end of ["socket closing", "session closed"]) {
    const socket = new Ending()
    // Its socket stays open after the session closes it, so only the connection's own state can refuse the call.
    socket.stays = end === "session closed"
    const session = clientSessionOverSockets(() => socket, { heartbeatMs: 25_000 })
    const operation = readCall()
    const first = session.call(operation)
    await tick(0)
    assert.equal(socket.frames.length, 1, `the first is written (${end})`)
    if (end === "socket closing") socket.readyState = 2
    else session.close()
    // A repeat of the written call waits for the same answer, and a new call: both refused.
    const repeat = session.call({ ...operation, attempt: 2 })
    const second = session.call(readCall())
    await tick(0)
    assert.equal(socket.frames.length, 1, `neither is written (${end})`)
    socket.end()
    const [written, repeated, refused] = await Promise.all([first, repeat, second])
    assert.equal(!written.ok && written.problem.outcome, "unknown", `the written one may have run (${end})`)
    assert.equal(!repeated.ok && repeated.problem.outcome, "unknown", `so may its repeat, refused though it was (${end})`)
    assert.equal(!refused.ok && refused.problem.outcome, "not-applied", `the refused one never left (${end})`)
    session.close()
  }
})

test("a repeat a check holds, of a call already written, is answered unknown when the check ends the connection; a new call it held, never sent", async (t) => {
  const tick = clock(t)
  const socket = new Ending()
  const session = clientSessionOverSockets(() => socket, { heartbeatMs: 25_000 })
  const operation = readCall()
  const first = session.call(operation)
  await tick(0)
  assert.equal(socket.frames.length, 1, "the call is written")
  // A wake asks the connection whether it's alive; it never answers.
  session.wake()
  const repeat = session.call({ ...operation, attempt: 2 })
  const fresh = session.call(readCall())
  await tick(0)
  assert.equal(socket.frames.length, 1, "the repeat and the new call wait on the check")
  for (let at = 0; at < 10_000; at += 1_000) await tick(1_000)
  assert.deepEqual(socket.closes, [4000], "the check ended it")
  const [written, repeated, held] = await Promise.all([first, repeat, fresh])
  assert.equal(!written.ok && written.problem.outcome, "unknown", "the written one may have run")
  assert.equal(!repeated.ok && repeated.problem.outcome, "unknown", "so may its repeat, held though it was")
  assert.equal(!held.ok && held.problem.outcome, "not-applied", "the new call never left")
  session.close()
})

test("a repeat refused after its caller gave up on the written call is still answered unknown: a frame of it went", async (t) => {
  const tick = clock(t)
  const socket = new Ending()
  const session = clientSessionOverSockets(() => socket, { heartbeatMs: 25_000 })
  const operation = readCall()
  const givenUp = new AbortController()
  const first = session.call(operation, givenUp.signal)
  first.catch(() => undefined)
  await tick(0)
  assert.equal(socket.frames.length, 1, "the call is written")
  givenUp.abort()
  await assert.rejects(first)
  socket.readyState = 2
  const repeat = session.call({ ...operation, attempt: 2 })
  await tick(0)
  assert.equal(socket.frames.length, 1, "its repeat is refused")
  socket.end()
  const repeated = await repeat
  assert.equal(!repeated.ok && repeated.problem.outcome, "unknown", "the first may have run though no one waits on it")
  session.close()
})

test("a reply ends what a connection keeps of its call's frames: a repeat refused after it is answered as never sent", async (t) => {
  const tick = clock(t)
  const socket = new Ending()
  const session = clientSessionOverSockets(() => socket, { heartbeatMs: 25_000 })
  const operation = readCall()
  const first = session.call(operation)
  await tick(0)
  socket.hear(encodeGatewayClientFrame({ type: "reply", reply: { v: PROTOCOL_VERSION, id: operation.id, ok: true, value: Payload.of({}) } }))
  assert.equal((await first).ok, true, "answered")
  socket.readyState = 2
  const repeat = session.call({ ...operation, attempt: 2 })
  await tick(0)
  socket.end()
  const repeated = await repeat
  assert.equal(!repeated.ok && repeated.problem.outcome, "not-applied", "the repeat never left, and the answered call is no longer waited on")
  session.close()
})

test("heard()'s ping is counted like every other: its late pong doesn't time a later ping short", async (t) => {
  const tick = clock(t)
  const socket = new Ending()
  const session = clientSessionOverSockets(() => socket, { heartbeatMs: 1_000, silentMs: 60_000, quietMs: 60_000 })
  session.subscribe({ stream, after: 0 })
  await tick(0)
  const heard = session.heard(5_000)
  await tick(0)
  assert.equal(socket.pings, 1, "heard() pings at 0")
  await tick(1_000)
  assert.equal(socket.pings, 2, "the heartbeat pings at 1 s")
  await tick(100)
  // The gateway answers the first ping, 1.1 s after it was sent.
  socket.hear(PONG)
  assert.equal(await heard, true)
  const roundTrip = answerTime(socket).roundTrip()
  assert.ok(roundTrip !== undefined && roundTrip >= 1_100, `measured from heard()'s ping, not the heartbeat's 0.1 s before the pong: ${roundTrip}`)
  session.close()
})

test("an SSH stream's bytes go only while its connection can write: none as the socket closes, or once the session closed", async (t) => {
  const tick = clock(t)
  for (const end of ["socket closing", "session closed"]) {
    const socket = new Ending()
    // Its socket stays open after the session closes it, so only the connection's own state can refuse the bytes.
    socket.stays = end === "session closed"
    const session = clientSessionOverSockets(() => socket, { heartbeatMs: 25_000 })
    const ssh = session.ssh({ threadId: "device", stream: "stream-s1" })
    await tick(0)
    socket.hear(encodeGatewayClientFrame({ type: "ssh-opened", stream: "stream-s1" }))
    await ssh.opened
    const bytes = () => socket.frames.filter((frame) => frame instanceof Uint8Array).length
    ssh.send(new Uint8Array([1, 2, 3]))
    await tick(0)
    assert.equal(bytes(), 1, `written while it can (${end})`)
    if (end === "socket closing") socket.readyState = 2
    else session.close()
    ssh.send(new Uint8Array([4, 5, 6]))
    await tick(0)
    assert.equal(bytes(), 1, `none once it can't (${end})`)
    socket.end()
    session.close()
  }
})

test("a token's renewal goes only while its connection can write: none as the socket closes", async (t) => {
  const tick = clock(t)
  const socket = new Ending()
  const session = clientSessionOverSockets(() => socket, { heartbeatMs: 25_000, credential: { token: async () => "t", renewInMs: () => 5_000 } })
  session.subscribe({ stream, after: 0 })
  await tick(0)
  const renewals = () => socket.frames.filter((frame) => !(frame instanceof Uint8Array) && frame.includes('"renew"')).length
  await tick(5_000)
  assert.equal(renewals(), 1, "renewed while it can")
  socket.hear(encodeGatewayClientFrame({ type: "renewed", expiresAt: Math.floor(Date.now() / 1000) + 300 }))
  socket.readyState = 2
  await tick(5_000)
  assert.equal(renewals(), 1, "not once its socket is closing")
  socket.end()
  session.close()
})

test("a wake ends at once a connection not heard from in a heartbeat, opening or open", async (t) => {
  const tick = clock(t)
  const opening = new Never()
  const quiet = new Socket()
  const session = clientSessionOverSockets((endpoint) => (endpoint.runtimeId === "device" ? quiet : opening))
  session.subscribe({ stream, after: 0 })
  session.subscribe({ stream: sessionStream("elsewhere", "first"), after: 0 })
  await tick(0)
  await tick(30_000)
  session.wake()
  await tick(0)
  assert.deepEqual([opening.closes, quiet.closes], [[], []], "heard from, or dialed, within a heartbeat and its grace")
  await tick(1)
  session.wake()
  await tick(0)
  assert.deepEqual([opening.closes, quiet.closes], [[4000], [4000]], "past them, each ends at once, not when the first wake's probe runs out")
  assert.equal(quiet.pings, 1, "only the first wake asked")
})

test("a session closed while a connection opens closes its socket at once", async (t) => {
  const tick = clock(t)
  const socket = new Never()
  const session = clientSessionOverSockets(() => socket)
  session.subscribe({ stream, after: 0 })
  await tick(0)
  session.close()
  await tick(0)
  assert.deepEqual(socket.closes, [1000])
})

test("a wake measures each connection's round trip afresh from its answer", async (t) => {
  const tick = clock(t)
  const socket = new Slow(100, 100)
  const session = clientSessionOverSockets(() => socket)
  session.subscribe({ stream, after: 0 })
  await tick(0)
  await tick(100)
  // A stalled main process times one answer at 8 s.
  socket.roundTripMs = 8_000
  session.probe(stream, 9_000)
  await tick(0)
  await tick(8_000)
  socket.roundTripMs = 100
  session.wake()
  await tick(0)
  await tick(100)
  socket.answers = false
  session.probe(stream, 1_500)
  await tick(0)
  const answerMs = 1_500 + roundTripOf([100])
  await tick(Math.ceil(answerMs) - 1)
  assert.deepEqual(socket.closes, [])
  await tick(1)
  assert.deepEqual(socket.closes, [4000], "the answer after the wake, not the slow one before it, gives the deadline")
})

test("a runtime link's heartbeat and the probes of what keeps its connection are counted on one socket: neither's pong is taken for the other's", async (t) => {
  const tick = clock(t)
  const socket = new Socket()
  const link = runtimeLinkOverSocket(socket)
  answerTime(socket).dialed()
  await tick(6_000)
  answerTime(socket).opened()
  link.send({ type: "ping" })
  await tick(2_500)
  sendPing(socket)
  assert.equal(socket.pings, 2)
  await tick(700)
  socket.hear(PONG)
  await tick(2_500)
  socket.hear(PONG)
  assert.equal(answerTime(socket).within(0), roundTripOf([3_200, 3_200]), "each pong answers its own ping, sent 3.2 s before it")
})

test("a new connection's handshakes are given their round trips at the path's round trip, at most the most one is taken to be", () => {
  // TCP and TLS: two round trips, past what a dial costs besides (3 s).
  assert.equal(connectingWithin(50), 3_100)
  assert.equal(connectingWithin(6_000), 15_000)
  // Nothing measured, or a measure past the most a round trip is taken to be (10 s): as at 10 s.
  assert.equal(connectingWithin(undefined), 23_000)
  assert.equal(connectingWithin(60_000), 23_000)
})

/**
 * What reaches each mock socket below its messages, as the host's `SocketArrivals` reads a real one's connection, and
 * the turn after which what has come in has been read: held here until `read`, so a frame can be delivered first.
 */
function arrivalsOf({ seen = true } = {}) {
  const bytes = new WeakMap()
  const turns = []
  return {
    arrive(socket, count = 8) {
      bytes.set(socket, (bytes.get(socket) ?? 0) + count)
    },
    bytesArrived: (socket) => (seen ? bytes.get(socket) ?? 0 : undefined),
    afterIO: (run) => void turns.push(run),
    read() {
      for (const run of turns.splice(0)) run()
    },
  }
}

const liveCall = (id = crypto.randomUUID()) => ({
  v: PROTOCOL_VERSION, id, op: "host.live-prompt", input: Payload.of({}),
  target: { kind: "runtime", runtimeId: "device" }, actor: { kind: "client", client: "web", deviceId: "phone" },
  correlationId: crypto.randomUUID(), attempt: 1,
})

class Calls extends Socket {
  calls = 0
  send(data) {
    super.send(data)
    if (data !== PING) this.calls++
  }
}

test("bytes that reached a checked connection after its ping answer it, though not delivered yet, and what the check held goes", async (t) => {
  const tick = clock(t)
  const arrivals = arrivalsOf()
  const socket = new Calls()
  const session = clientSessionOverSockets(() => socket, { arrivals })
  session.subscribe({ stream, after: 0 })
  await tick(1)
  session.wake(undefined, 700)
  const reply = session.call(liveCall())
  await tick(1)
  assert.equal(socket.pings, 1)
  // Its answer reached the connection; this process's loop or threadpool hasn't delivered it.
  arrivals.arrive(socket)
  await tick(699)
  arrivals.read()
  await tick(0)
  assert.deepEqual(socket.closes, [], "a connection whose answer came in is kept")
  assert.equal(socket.calls, 2, "the call the check held is written")
  socket.hear(PONG)
  await tick(3_000)
  assert.deepEqual(socket.closes, [])
  session.close()
  void reply
})

test("a check is decided once what came in has been read: a frame delivered by then answers it", async (t) => {
  const tick = clock(t)
  const arrivals = arrivalsOf()
  const socket = new Socket()
  const session = clientSessionOverSockets(() => socket, { arrivals })
  session.subscribe({ stream, after: 0 })
  await tick(1)
  session.wake(undefined, 700)
  await tick(700)
  assert.deepEqual(socket.closes, [], "not decided before the turn that reads what came in")
  socket.hear(PONG)
  arrivals.read()
  await tick(0)
  assert.deepEqual(socket.closes, [])
  session.close()
})

test("bytes that came before a check's ping, or that can't be seen, don't answer it", async (t) => {
  const tick = clock(t)
  for (const [what, arrivals, before] of [["before the ping", arrivalsOf(), true], ["unseen", arrivalsOf({ seen: false }), false]]) {
    const socket = new Socket()
    const session = clientSessionOverSockets(() => socket, { arrivals })
    session.subscribe({ stream, after: 0 })
    await tick(1)
    if (before) arrivals.arrive(socket)
    session.wake(undefined, 700)
    await tick(1)
    if (!before) arrivals.arrive(socket)
    await tick(699)
    arrivals.read()
    await tick(0)
    assert.deepEqual(socket.closes, [4000], `bytes ${what}: a silent connection is ended at its deadline`)
  }
})

/** Every ping's answer reaches the connection and is never delivered, as behind a threadpool stuck for good. */
function stuckOn(arrivals) {
  return new (class extends Calls {
    send(data) {
      super.send(data)
      if (data === PING) arrivals.arrive(this)
    }
  })()
}

test("bytes that are never delivered keep a connection, at the host's own timings, only until nothing was heard for the silence its heartbeat allows", async (t) => {
  const tick = clock(t)
  const arrivals = arrivalsOf()
  const socket = stuckOn(arrivals)
  // The host's: a ping every 25 s, so nothing heard for 60 s ends a connection, and a quiet one is checked after 30 s.
  const heartbeatMs = 25_000
  const silentMs = heartbeatMs * 2 + 10_000
  const session = clientSessionOverSockets(() => socket, { arrivals, heartbeatMs })
  session.subscribe({ stream, after: 0 })
  await tick(1)
  session.wake(undefined, 1_500)
  let endedAt
  for (let ms = 0; ms < 2 * silentMs && endedAt === undefined; ms += 250) {
    await tick(250)
    arrivals.read()
    await tick(0)
    if (socket.closes.length) endedAt = ms + 250
  }
  assert.ok(socket.pings >= 3, `checks kept by bytes alone, more than once, before it ended (${socket.pings} pings)`)
  assert.ok(endedAt !== undefined && endedAt > silentMs && endedAt <= silentMs + heartbeatMs, `ended once nothing was heard for ${silentMs} ms, by the next heartbeat (${endedAt} ms)`)
  assert.deepEqual(socket.closes, [4000])
})

test("a check its bytes answered is over: a call after it goes straight out, and a later wake asks again", async (t) => {
  const tick = clock(t)
  const arrivals = arrivalsOf()
  const socket = stuckOn(arrivals)
  const session = clientSessionOverSockets(() => socket, { arrivals })
  session.subscribe({ stream, after: 0 })
  await tick(1)
  session.wake(undefined, 700)
  await tick(701)
  arrivals.read()
  await tick(0)
  assert.deepEqual(socket.closes, [], "kept by its bytes")
  const { pings, calls } = socket
  void session.call(liveCall())
  await tick(1)
  assert.equal(socket.calls, calls + 1, "a call after the decision isn't held")
  session.wake(undefined, 700)
  await tick(1)
  assert.equal(socket.pings, pings + 1, "a later wake pings again")
  session.close()
})
