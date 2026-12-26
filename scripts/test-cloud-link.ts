import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { channel, subscribe } from "node:diagnostics_channel"
import { once } from "node:events"
import { closeSync, mkdtempSync, openSync, rmSync } from "node:fs"
import { open as openFile, type FileHandle } from "node:fs/promises"
import { createRequire } from "node:module"
import { Socket as NetSocket } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mock } from "node:test"
import { setTimeout as sleep } from "node:timers/promises"
import { WebSocketServer, type WebSocket as ServerSocket } from "ws"
import { z } from "zod"
import { clientSessionOverSockets, PING, PONG, PROBE_ANSWER_MS, sessionStream, SILENT_WHILE_WORKING_MS } from "@mako/protocol"
import { CloudLink, type CloudLinkOptions } from "../packages/host/src/usage/cloud-link.ts"
import { SocketArrivals } from "../packages/host/src/usage/socket-arrivals.ts"

// Long enough that a runner stalled for a second can't make a link look silent, or an answer late.
const SILENT_MS = 3_000
const ANSWER_MS = 1_500
/** A hang guard: what the probe or a reach opens comes well before the 25 s heartbeat would find a link dead. */
const OPENS_MS = 20_000

/** Round trips are read on the monotonic clock, which the mock timers don't move: it follows their clock here. */
function mockMonotonic(): void {
  mock.method(performance, "now", () => Date.now())
}

/** Timers run first after a stall. Deliver queued socket events before the check phase. */
async function advance(ms: number, queued?: () => void): Promise<void> {
  mock.timers.tick(ms)
  queued?.()
  await new Promise<void>((resolve) => setImmediate(resolve))
}

/** Idle accounts keep their old cadence; only current ownership waits get immediate probes. */
async function heartbeatDeadline(): Promise<void> {
  const original = globalThis.WebSocket
  class Socket extends EventTarget {
    static readonly OPEN = 1
    static readonly CONNECTING = 0
    static readonly CLOSED = 3
    static readonly all: Socket[] = []
    readyState = Socket.CONNECTING
    answers = false
    pings = 0
    readonly at = Date.now()
    constructor() {
      super()
      Socket.all.push(this)
      queueMicrotask(() => { this.readyState = Socket.OPEN; this.dispatchEvent(new Event("open")) })
    }
    send(data: string): void {
      if (data !== PING) return
      this.pings += 1
      if (this.answers) this.dispatchEvent(new MessageEvent("message", { data: PONG }))
    }
    close(): void { this.readyState = Socket.CLOSED; this.dispatchEvent(new Event("close")) }
  }
  mock.timers.enable({ apis: ["Date", "setTimeout"] })
  mockMonotonic()
  mock.method(Math, "random", () => 0.5)
  Reflect.set(globalThis, "WebSocket", Socket)
  let waiting = false, readings = 0
  const options = {
    name: "account", url: new URL("http://127.0.0.1/fixture"), token: async () => "fixture",
    refused() {}, removed() {}, signedIn: () => true, onState() {}, attach: () => ({ close() {} }),
    waiting: () => { readings += 1; return waiting },
  }
  const idle = new CloudLink(options)
  const failing = new CloudLink(options)
  try {
    idle.start()
    await advance(0)
    const first = Socket.all[0]!
    const idleReadings = readings
    await advance(5_000)
    assert.equal(readings, idleReadings, "an idle link has no short polling timer")
    assert.equal(first.pings, 0, "idle accounts have no five-second heartbeat")
    await advance(20_000)
    assert.equal(first.pings, 1, "idle accounts retain the 25-second heartbeat")
    waiting = true
    idle.checkWaiting()
    assert.equal(first.pings, 2, "new ownership work probes at once")
    idle.checkWaiting()
    idle.checkWaiting()
    assert.equal(first.pings, 2, "many held turns share one outstanding probe")
    await advance(1_000)
    first.dispatchEvent(new MessageEvent("message", { data: '{"type":"renewed"}' }))
    await advance(2_000)
    assert.equal(first.readyState, Socket.OPEN, "any inbound replay proves liveness, without a pong")
    first.answers = true
    await advance(2_000)
    assert.equal(first.pings, 3, "only an ongoing wait keeps the short cadence")
    await advance(3_000)
    waiting = false
    idle.checkWaiting()
    const pings = first.pings, settledReadings = readings
    await advance(5_000)
    assert.equal(readings, settledReadings, "settled ownership cancels short timer wakeups as well as pings")
    assert.equal(first.pings, pings, "settled ownership cancels the short timer")
    idle.stop()
    const delayed = new CloudLink(options)
    try {
      delayed.start()
      await advance(0)
      const socket = Socket.all.at(-1)!
      // Any frame answers a probe. Not a pong: one delivered seconds after its ping would rightly lengthen later
      // deadlines by the round trip it measured, and these are about which frame counts, not how long one has.
      const reply = () => socket.dispatchEvent(new MessageEvent("message", { data: '{"type":"renewed"}' }))
      waiting = true
      delayed.checkWaiting()
      await advance(3_100, reply)
      assert.equal(socket.readyState, Socket.OPEN, "a queued ownership reply wins over a late timer")
      await advance(1_900)
      assert.equal(socket.pings, 2, "the original five-second cadence continues")
      await advance(3_000, () => {
        waiting = false
        delayed.checkWaiting()
        waiting = true
        delayed.checkWaiting()
      })
      assert.equal(socket.readyState, Socket.OPEN, "a cancelled deadline cannot close a new wait on the same link")
      reply()
      delayed.checkWaiting()
      assert.equal(socket.pings, 3, "a prompt reply doesn't cause a burst of probes")
      await advance(3_000)
      assert.equal(socket.readyState, Socket.OPEN, "a frame just after the ping in the same millisecond counts")
      reply()
      delayed.checkWaiting()
      await advance(3_000)
      assert.equal(socket.readyState, Socket.CLOSED, "a frame just before the ping in the same millisecond cannot answer it")
    } finally { delayed.stop(); waiting = false }
    const unnotified = new CloudLink(options)
    try {
      unnotified.start()
      await advance(0)
      const socket = Socket.all.at(-1)!
      waiting = true
      // A missed ownership-change notification must not disable both heartbeat policies.
      await advance(24_999)
      assert.equal(socket.pings, 0, "an unannounced wait adds no idle timer wakeups")
      await advance(1)
      assert.equal(socket.pings, 1, "keepalive starts the missing ownership probe")
      await advance(2_999)
      assert.equal(socket.readyState, Socket.OPEN)
      await advance(1)
      assert.equal(socket.readyState, Socket.CLOSED, "the recovered probe enforces its three-second deadline")
      await advance(250)
      assert.notEqual(Socket.all.at(-1), socket, "an unanswered unannounced wait reconnects")
    } finally { unnotified.stop() }
    // Each link receives an initial replay but never a PONG. Its next probe times out after it has been open >5s.
    // That timeout must never reset the growing backoff just because the open time exceeded STABLE_MS.
    waiting = true
    failing.start()
    await advance(0)
    const start = Socket.all.length - 1
    const backoffs = [250, 1_000, 2_000, 5_000, 10_000, 30_000, 30_000]
    for (const backoff of backoffs) {
      const current = Socket.all.at(-1)!
      assert.equal(current.pings, 1, "a replacement with work waiting probes immediately")
      await advance(1_000)
      current.dispatchEvent(new MessageEvent("message", { data: '{"type":"renewed"}' }))
      await advance(2_000)
      assert.equal(current.readyState, Socket.OPEN)
      await advance(2_000)
      assert.equal(current.pings, 2)
      // A reply from an old socket cannot settle this connection's new probe.
      first.dispatchEvent(new MessageEvent("message", { data: PONG }))
      await advance(3_000)
      assert.equal(current.readyState, Socket.CLOSED, "the current missing reply reaches its deadline")
      await advance(backoff)
      assert.notEqual(Socket.all.at(-1), current, "the successor opens at the growing backoff")
    }
    const gaps = Socket.all.slice(start + 1).map((socket, n) => socket.at - Socket.all[start + n]!.at)
    assert.deepEqual(gaps, backoffs.map(delay => 8_000 + delay), "unanswered links grow to the 30-second backoff cap")
    // No frame at all: the opening handshake is not a probe answer, even in the same millisecond.
    const unanswered = Socket.all.at(-1)!
    await advance(3_000)
    assert.equal(unanswered.readyState, Socket.CLOSED)
    await advance(30_000)
    waiting = false
    failing.checkWaiting()
    const unproven = Socket.all.at(-1)!
    await advance(8_000)
    unproven.close()
    const beforeUnproven = Socket.all.length
    await advance(29_999)
    assert.equal(Socket.all.length, beforeUnproven, "open time without any inbound frame is not stability")
    await advance(1)
    const proven = Socket.all.at(-1)!
    proven.answers = true
    waiting = true
    failing.checkWaiting()
    await advance(5_000)
    await advance(3_000)
    proven.close()
    const beforeHealthy = Socket.all.length
    await advance(249)
    assert.equal(Socket.all.length, beforeHealthy)
    await advance(1)
    assert.equal(Socket.all.length, beforeHealthy + 1, "a genuinely answered, stable connection resets ordinary drop backoff")
    failing.stop()
    const opened = Socket.all.length
    await advance(60_000)
    assert.equal(Socket.all.length, opened, "Stop cancels probes and reconnects")
    const runtime = new CloudLink({ ...options, name: "runtime", waiting: undefined })
    try {
      runtime.start()
      await advance(0)
      const socket = Socket.all.at(-1)!
      await advance(25_000)
      assert.equal(socket.pings, 1)
      await advance(25_000)
      assert.equal(socket.pings, 2)
      await advance(25_000)
      assert.equal(socket.readyState, Socket.CLOSED, "idle links retain their old 60-second silence policy")
    } finally { runtime.stop() }
    const paused = new CloudLink({ ...options, name: "runtime", waiting: undefined })
    try {
      paused.start()
      await advance(0)
      const socket = Socket.all.at(-1)!
      await advance(25_000)
      await advance(50_000, () => socket.dispatchEvent(new MessageEvent("message", { data: PONG })))
      assert.equal(socket.readyState, Socket.OPEN, "an overdue idle heartbeat also reads its queued reply")
    } finally { paused.stop() }
    const changed = new CloudLink({ ...options, name: "runtime", waiting: undefined })
    try {
      changed.start()
      await advance(0)
      const socket = Socket.all.at(-1)!
      // Any frame answers a probe; not a pong, whose late arrival would measure a slow round trip (above).
      const reply = () => socket.dispatchEvent(new MessageEvent("message", { data: '{"type":"renewed"}' }))
      reply()
      changed.wake()
      assert.equal(socket.pings, 0, "checking reachability alone leaves a recent link alone")
      changed.wake("network")
      await advance(500)
      changed.wake("network")
      assert.equal(socket.pings, 1, "network wakes share one immediate probe even after a recent frame")
      await advance(1_000, reply)
      assert.equal(socket.readyState, Socket.OPEN, "a queued answer keeps the original connection")
      await advance(6_000)
      assert.equal(socket.pings, 1, "a wake starts no periodic traffic")
      reply()
      changed.probeIfSilent(SILENT_WHILE_WORKING_MS, PROBE_ANSWER_MS)
      changed.wake("network")
      assert.equal(socket.pings, 2, "the wake advances a deferred watched check")
      await advance(1_499)
      changed.wake("network")
      assert.equal(socket.readyState, Socket.OPEN)
      await advance(1)
      assert.equal(socket.readyState, Socket.CLOSED, "another wake cannot extend an unanswered deadline")
      await advance(1)
      assert.notEqual(Socket.all.at(-1), socket)
      changed.quiet()
      const connections = Socket.all.length
      changed.wake("path")
      await advance(500)
      assert.equal(Socket.all.length, connections, "losing the route at sleep doesn't reopen the quiet runtime")
      changed.wake("network")
      await advance(1)
      assert.equal(Socket.all.length, connections + 1, "an explicit wake still opens it")
    } finally { changed.stop() }
    const watched = new CloudLink({ ...options, name: "runtime", waiting: undefined })
    const sent = () => watched.probeIfSilent(SILENT_WHILE_WORKING_MS, PROBE_ANSWER_MS)
    try {
      watched.start()
      await advance(0)
      const socket = Socket.all.at(-1)!
      // Any frame answers a probe; not a pong, whose late arrival would measure a slow round trip (above).
      const heard = () => socket.dispatchEvent(new MessageEvent("message", { data: '{"type":"renewed"}' }))
      sent()
      await advance(SILENT_WHILE_WORKING_MS)
      assert.equal(socket.pings, 1)
      // A busy host resumes with the answer already waiting for I/O and the deadline overdue.
      await advance(PROBE_ANSWER_MS + 100, heard)
      assert.equal(socket.readyState, Socket.OPEN, "a queued answer survives a delayed timer turn")
      sent()
      await advance(1_000)
      heard()
      sent()
      sent()
      await advance(SILENT_WHILE_WORKING_MS - 1)
      assert.equal(socket.pings, 1, "an intervening answer cancels the first check")
      await advance(1)
      assert.equal(socket.pings, 2, "the last update after that answer still gets one probe")
      await advance(1)
      heard()
      sent()
      await advance(SILENT_WHILE_WORKING_MS)
      assert.equal(socket.pings, 3, "a send just after an answer gets its own check")
      await advance(PROBE_ANSWER_MS - 1)
      assert.equal(socket.readyState, Socket.OPEN, "the whole answer window is available")
      await advance(1)
      assert.equal(socket.readyState, Socket.CLOSED, "a genuinely unanswered link drops after I/O")
      await advance(1)
      const replacement = Socket.all.at(-1)!
      assert.notEqual(replacement, socket)
      await advance(2 * SILENT_WHILE_WORKING_MS)
      assert.equal(replacement.pings, 0, "a new link has no watched traffic until a new send")
    } finally { watched.stop() }
  } finally {
    idle.stop()
    failing.stop()
    Reflect.set(globalThis, "WebSocket", original)
    mock.timers.reset()
    mock.restoreAll()
  }
}

await heartbeatDeadline()

/** What `AnswerTime` gives after these round trips, worked out here as RFC 6298 says: the smoothed one plus four times its variation. */
function roundTripOf(samples: number[]): number {
  let smoothed = samples[0]!
  let variation = smoothed / 2
  for (const ms of samples.slice(1)) {
    variation = 0.75 * variation + 0.25 * Math.abs(smoothed - ms)
    smoothed = 0.875 * smoothed + 0.125 * ms
  }
  return smoothed + 4 * variation
}

/**
 * A link seconds from the cloud (a satellite, a phone on a weak signal): its connection opens in two round trips, as a
 * real dial takes more than one, and answers each ping a round trip later. Every probe waits its slack past the round
 * trip its pongs have shown, so a healthy connection is kept however it's probed (ownership waiting, a wake, a watched
 * send, a pause), and one that stops answering is still replaced, its slack past that round trip later. A fixed deadline
 * shorter than the round trip replaced it at every probe, and each replacement cut off the reads under way: a watcher
 * never opened a conversation.
 */
async function slowPath(): Promise<void> {
  const ROUND_TRIP_MS = 3_200
  const OPEN_MS = 2 * ROUND_TRIP_MS
  /** What a network change's probe has past the round trip (cloud-link's `RESUME_PROBE_MS`). */
  const WAKE_SLACK_MS = 1_500
  const original = globalThis.WebSocket
  class Socket extends EventTarget {
    static readonly OPEN = 1
    static readonly CONNECTING = 0
    static readonly CLOSED = 3
    static readonly all: Socket[] = []
    readyState = Socket.CONNECTING
    answers = true
    pings = 0
    roundTripMs = ROUND_TRIP_MS
    constructor() {
      super()
      Socket.all.push(this)
      setTimeout(() => {
        if (this.readyState !== Socket.CONNECTING) return
        this.readyState = Socket.OPEN
        this.dispatchEvent(new Event("open"))
      }, OPEN_MS)
    }
    send(data: string): void {
      if (data !== PING) return
      this.pings += 1
      if (this.answers) setTimeout(() => this.readyState === Socket.OPEN && this.dispatchEvent(new MessageEvent("message", { data: PONG })), this.roundTripMs)
    }
    close(): void { this.readyState = Socket.CLOSED; this.dispatchEvent(new Event("close")) }
  }
  mock.timers.enable({ apis: ["Date", "setTimeout"] })
  mockMonotonic()
  mock.method(Math, "random", () => 0.5)
  Reflect.set(globalThis, "WebSocket", Socket)
  let waiting = true
  const link = new CloudLink({
    name: "account", url: new URL("http://127.0.0.1/fixture"), token: async () => "fixture",
    refused() {}, removed() {}, signedIn: () => true, onState() {}, attach: () => ({ close() {} }),
    waiting: () => waiting,
  })
  try {
    link.start()
    await advance(0)
    const socket = Socket.all[0]!
    assert.equal(link.roundTrip(), undefined, "nothing shown while it opens")
    await advance(OPEN_MS)
    assert.equal(link.roundTrip(), OPEN_MS, "its opening bounds its round trip until a pong")
    assert.equal(socket.pings, 1, "ownership waiting probes the new connection at once")
    await advance(ROUND_TRIP_MS - 100)
    await advance(100)
    assert.equal(socket.readyState, Socket.OPEN, "a slow connection's late answer to ownership's probe keeps it")
    assert.equal(link.roundTrip(), roundTripOf([ROUND_TRIP_MS]), "then its answers give it")
    waiting = false
    link.checkWaiting()
    link.wake("network")
    assert.equal(socket.pings, 2)
    await advance(ROUND_TRIP_MS - 100)
    await advance(100)
    assert.equal(socket.readyState, Socket.OPEN, "a slow connection's late answer to a network change's probe keeps it")
    link.probeIfSilent(SILENT_WHILE_WORKING_MS, PROBE_ANSWER_MS)
    await advance(SILENT_WHILE_WORKING_MS)
    assert.equal(socket.pings, 3)
    await advance(ROUND_TRIP_MS - 100)
    await advance(100)
    assert.equal(socket.readyState, Socket.OPEN, "a slow connection's late answer to a watched send's probe keeps it")
    const woken = link.reconnect()
    await advance(ROUND_TRIP_MS - 100)
    await advance(100)
    assert.equal(await woken, "kept", "a slow connection that survived a pause is kept")
    assert.equal(Socket.all.length, 2, "only the pause's spare was opened beside it")
    assert.equal(socket.pings, 4)
    // The network changes to a faster one: the wake's answer measures the round trip afresh, not smoothed into the old.
    socket.roundTripMs = 400
    link.wake("network")
    // Until then it shows no round trip, for another connection's dial to be timed at: the old path's is no measure.
    assert.equal(link.roundTrip(), undefined, "a network change leaves nothing shown until its answer")
    await advance(400)
    assert.equal(socket.pings, 5)
    assert.equal(link.roundTrip(), roundTripOf([400]), "the network change's answer shows the new path's round trip")
    socket.answers = false
    link.wake("network")
    // The wake's answer, measured afresh, gives the deadline: not the slower ones before it, nor the opening.
    const replacedMs = WAKE_SLACK_MS + roundTripOf([400])
    assert.notEqual(Math.ceil(replacedMs), Math.ceil(WAKE_SLACK_MS + roundTripOf([ROUND_TRIP_MS, ROUND_TRIP_MS, ROUND_TRIP_MS, ROUND_TRIP_MS, 400])))
    await advance(Math.ceil(replacedMs) - 1)
    assert.equal(socket.readyState, Socket.OPEN)
    await advance(1)
    assert.equal(socket.readyState, Socket.CLOSED, "one that stops answering is replaced its slack past its round trip")
    // Its replacement is dialed after the backoff's first step, and opens; a watched send's probe measures it at the old
    // round trip.
    await advance(1_000)
    await advance(OPEN_MS)
    const next = Socket.all.at(-1)!
    assert.equal(next.readyState, Socket.OPEN)
    link.probeIfSilent(SILENT_WHILE_WORKING_MS, PROBE_ANSWER_MS)
    await advance(SILENT_WHILE_WORKING_MS)
    await advance(ROUND_TRIP_MS)
    // The machine pauses and comes back on a faster network: the pause's answer measures the round trip afresh.
    next.roundTripMs = 200
    const back = link.reconnect()
    assert.equal(link.roundTrip(), undefined, "a pause leaves nothing shown until its answer")
    await advance(200)
    assert.equal(await back, "kept")
    assert.equal(link.roundTrip(), roundTripOf([200]), "the pause's answer shows the path's round trip")
    next.answers = false
    link.probeIfSilent(SILENT_WHILE_WORKING_MS, PROBE_ANSWER_MS)
    await advance(SILENT_WHILE_WORKING_MS)
    const lostMs = PROBE_ANSWER_MS + roundTripOf([200])
    assert.notEqual(Math.ceil(lostMs), Math.ceil(PROBE_ANSWER_MS + roundTripOf([ROUND_TRIP_MS, 200])))
    await advance(Math.ceil(lostMs) - 1)
    assert.equal(next.readyState, Socket.OPEN)
    await advance(1)
    assert.equal(next.readyState, Socket.CLOSED, "the deadline runs past the round trip measured since the pause")
  } finally {
    link.stop()
    Reflect.set(globalThis, "WebSocket", original)
    mock.timers.reset()
    mock.restoreAll()
  }
}

await slowPath()

/**
 * A machine's link as it wakes (`reconnect`): a connection that survived the pause is kept the moment its ping is
 * answered; one the far end reset is replaced at once, not a backoff step later; one that never answers is replaced
 * when the probe runs out. Its successor is opened beside the probe, at the wake, and nothing runs on it (it isn't
 * attached) until the probed connection is known gone, so a connection that survived is never replaced; a successor
 * not needed closes unused. Each says how the link came back, which the wake's chores wait for.
 */
async function wakeProbe(): Promise<void> {
  const original = globalThis.WebSocket
  type Answer = "pong" | "reset" | "silent"
  /** How long the far end takes to reset a connection the pause ended (on staging, 40 to 140 ms), or to answer one that survived. */
  const RESET_MS = 40
  const PONG_MS = 20
  class Socket extends EventTarget {
    static readonly OPEN = 1
    static readonly CONNECTING = 0
    static readonly CLOSING = 2
    static readonly CLOSED = 3
    static readonly all: Socket[] = []
    /** How many of the next connections fail before they open, as one can right after a resume. */
    static failing = 0
    readyState = Socket.CONNECTING
    answer: Answer = "pong"
    constructor() {
      super()
      Socket.all.push(this)
      const fails = Socket.failing > 0
      if (fails) Socket.failing -= 1
      queueMicrotask(() => {
        if (this.readyState !== Socket.CONNECTING) return
        if (fails) return this.close()
        this.readyState = Socket.OPEN
        this.dispatchEvent(new Event("open"))
      })
    }
    send(data: string): void {
      if (data !== PING || this.answer === "silent") return
      if (this.answer === "pong") return void setTimeout(() => this.dispatchEvent(new MessageEvent("message", { data: PONG })), PONG_MS)
      setTimeout(() => this.close(), RESET_MS)
    }
    close(): void {
      if (this.readyState === Socket.CLOSED) return
      this.readyState = Socket.CLOSED
      this.dispatchEvent(Object.assign(new Event("close"), { code: 1006 }))
    }
  }
  mock.timers.enable({ apis: ["Date", "setTimeout"] })
  mockMonotonic()
  mock.method(Math, "random", () => 0.5)
  Reflect.set(globalThis, "WebSocket", Socket)
  const logged: string[] = []
  const attached: unknown[] = []
  const link = new CloudLink({
    name: "runtime", url: new URL("http://127.0.0.1/fixture"), token: async () => "fixture",
    refused() {}, removed() {}, signedIn: () => true, onState() {}, attach: (socket) => (attached.push(socket), { close() {} }), log: (message) => logged.push(message),
  })
  try {
    link.start()
    await advance(0)
    assert.equal(attached.length, 1)
    const heard: string[] = []
    /** The connection the link runs on now: the fixture's socket it attached last. */
    const current = () => {
      const socket = Socket.all.find((each) => each === attached.at(-1))
      assert.ok(socket)
      return socket
    }
    const woke = async (answer: Answer) => {
      current().answer = answer
      void link.reconnect().then((how) => heard.push(how))
      await advance(0)
      await advance(0)
    }

    await woke("pong")
    await advance(PONG_MS)
    assert.deepEqual(heard, ["kept"], "an answered ping keeps the connection at once")
    assert.equal(attached.length, 1, "nothing replaced a connection that survived")
    assert.equal(Socket.all.length, 2, "its successor was opened beside the probe")
    assert.equal(Socket.all[1]!.readyState, Socket.CLOSED, "and closed unused once the probe was answered")

    const beforeReset = Socket.all.length
    await woke("reset")
    const spare = Socket.all[beforeReset]!
    assert.equal(spare.readyState, Socket.OPEN, "the successor opens at the wake, before the reset is known")
    assert.equal(attached.length, 1, "and nothing runs on it while the probed connection may have survived")
    await advance(RESET_MS)
    assert.deepEqual(heard, ["kept", "replaced"], "a reset connection is replaced by the successor opened already")
    assert.equal(attached.at(-1), spare, "which is the link's connection now")
    assert.equal(Socket.all.length, beforeReset + 1, "with no connection opened after the reset")
    assert.ok(logged.some((line) => line.endsWith("connection closed")))

    const beforeSilent = Socket.all.length
    await woke("silent")
    await advance(1_499)
    assert.deepEqual(heard, ["kept", "replaced"], "an unanswered connection is given the probe's whole 1.5 s")
    assert.equal(attached.length, 2, "and its successor waits unattached all that while")
    await advance(1)
    assert.deepEqual(heard, ["kept", "replaced", "replaced"], "then it's replaced")
    assert.equal(attached.at(-1), Socket.all[beforeSilent], "by the successor opened at the wake")
    assert.equal(Socket.all.length, beforeSilent + 1)

    // A wake asked again while one probes settles the first as down, and its successor closes; the second carries on.
    const probed = current()
    probed.answer = "silent"
    void link.reconnect().then((how) => heard.push(how))
    await advance(0)
    const firstSpare = Socket.all.at(-1)!
    await woke("pong")
    await advance(PONG_MS)
    assert.deepEqual(heard.slice(3), ["down", "kept"])
    assert.equal(firstSpare.readyState, Socket.CLOSED, "the superseded wake's successor closed unused")
    assert.equal(attached.at(-1), probed, "and the connection that answered is still the link's")

    await woke("silent")
    const unused = Socket.all.at(-1)!
    await advance(1_600, () => probed.dispatchEvent(new MessageEvent("message", { data: PONG })))
    assert.equal(heard.at(-1), "kept", "a queued wake reply wins over a late timer")
    assert.equal(current(), probed)
    assert.equal(unused.readyState, Socket.CLOSED, "the late timer leaves no spare open")

    await woke("silent")
    const simultaneous = Socket.all.at(-1)!
    const beforeClose = attached.length
    await advance(1_500, () => probed.close())
    assert.equal(heard.at(-1), "replaced")
    assert.equal(current(), simultaneous, "a close at the deadline takes the spare")
    assert.equal(attached.length, beforeClose + 1, "the expired callback cannot replace it again")

    // Right after a resume the network may not be up: the successor and the try after the reset both fail before they
    // open, and the next try comes at the backoff's first step, not its second.
    const beforeFailing = Socket.all.length
    Socket.failing = 2
    await woke("reset")
    await advance(RESET_MS)
    assert.equal(Socket.all.length, beforeFailing + 2, "the successor and the try after the reset")
    await advance(249)
    assert.equal(Socket.all.length, beforeFailing + 2)
    await advance(1)
    assert.equal(Socket.all.length, beforeFailing + 3, "tried again a quarter second later")
    assert.equal(heard.at(-1), "down", "the wake hears its link didn't come back at once")
    assert.equal(attached.at(-1), Socket.all.at(-1), "and the link runs on the next try")
    const back = current()

    // An idle heartbeat falls due while the wake still has half a second to hear back.
    back.answer = "silent"
    await advance(25_000)
    await advance(25_000)
    await advance(24_000)
    await woke("silent")
    const overlapping = Socket.all.at(-1)!
    await advance(1_000)
    assert.equal(current(), back, "the idle heartbeat cannot cut a wake short")
    await advance(500, () => back.dispatchEvent(new MessageEvent("message", { data: PONG })))
    assert.equal(heard.at(-1), "kept")
    assert.equal(overlapping.readyState, Socket.CLOSED)

    void link.reconnect().then((how) => heard.push(`stopped ${how}`))
    await advance(0)
    const stoppedSpare = Socket.all.at(-1)!
    await advance(1_500, () => link.stop())
    assert.ok(heard.includes("stopped down"), "a stop settles a wake that waited")
    assert.equal(stoppedSpare.readyState, Socket.CLOSED, "and closes its successor")
  } finally {
    link.stop()
    Reflect.set(globalThis, "WebSocket", original)
    mock.timers.reset()
    mock.restoreAll()
  }
}

await wakeProbe()

/** What a link's log line carries. */
type LogFields = NonNullable<Parameters<NonNullable<CloudLinkOptions["log"]>>[1]>

/** A socket that can't be seen below its messages (`socket-arrivals`): every probe judges by messages, as before. */
async function unseenArrivals(): Promise<void> {
  const original = globalThis.WebSocket
  class Socket extends EventTarget {
    static readonly OPEN = 1
    static readonly CONNECTING = 0
    static readonly CLOSED = 3
    readyState = Socket.CONNECTING
    constructor() {
      super()
      queueMicrotask(() => { this.readyState = Socket.OPEN; this.dispatchEvent(new Event("open")) })
    }
    send(): void {}
    close(): void { this.readyState = Socket.CLOSED; this.dispatchEvent(new Event("close")) }
  }
  mock.timers.enable({ apis: ["Date", "setTimeout"] })
  Reflect.set(globalThis, "WebSocket", Socket)
  const lines: Array<{ message: string; fields: LogFields }> = []
  const link = new CloudLink({
    name: "runtime", url: new URL("http://127.0.0.1/fixture"), token: async () => "fixture", refused() {}, removed() {},
    signedIn: () => true, onState() {}, attach: () => ({ close() {} }), log: (message, fields = {}) => lines.push({ message, fields }),
  })
  try {
    link.start()
    await advance(0)
    assert.deepEqual(lines.find((line) => line.message === "cloud runtime: connected")?.fields, { extensions: "none", arrivals: "unseen" }, "said once it connected")
    link.probeIfSilent(0, ANSWER_MS)
    await advance(ANSWER_MS + 100)
    assert.equal(lines.find((line) => line.message.endsWith("replacing it"))?.fields.arrivals, "unseen", "an unanswered probe says what reached its socket couldn't be seen")
  } finally {
    link.stop()
    Reflect.set(globalThis, "WebSocket", original)
    mock.timers.reset()
  }
}

await unseenArrivals()

/**
 * What waits on `reach` hears the link opened before the probe ownership work waiting sends as it opens, which waits
 * for its connection to be joined (on the account's link, the one link with both).
 */
async function reachBeforeOpeningProbe(): Promise<void> {
  const original = globalThis.WebSocket
  const sent: string[] = []
  class Socket extends EventTarget {
    static readonly OPEN = 1
    static readonly CONNECTING = 0
    static readonly CLOSED = 3
    readyState = Socket.CONNECTING
    constructor() {
      super()
      queueMicrotask(() => { this.readyState = Socket.OPEN; this.dispatchEvent(new Event("open")) })
    }
    send(data: string): void { sent.push(data) }
    close(): void { this.readyState = Socket.CLOSED; this.dispatchEvent(new Event("close")) }
  }
  mock.timers.enable({ apis: ["Date", "setTimeout"] })
  Reflect.set(globalThis, "WebSocket", Socket)
  const link = new CloudLink({
    name: "account", url: new URL("http://127.0.0.1/fixture"), token: async () => "fixture", refused() {}, removed() {},
    signedIn: () => true, onState() {}, attach: () => ({ close() {} }), waiting: () => true,
  })
  try {
    link.start()
    let sentAtReach: number | undefined
    const reached = link.reach().then(() => { sentAtReach = sent.length })
    await advance(0)
    await reached
    assert.equal(sentAtReach, 0, "a reach hears the link opened before ownership's probe goes out")
    assert.deepEqual(sent, [PING], "then ownership's probe goes out")
  } finally {
    link.stop()
    Reflect.set(globalThis, "WebSocket", original)
    mock.timers.reset()
  }
}

/**
 * A minute of bytes waiting undelivered is one this process ran through: a pause of more than a minute just after a
 * probe first found them, with ownership work waiting, counts for no more than the probes' own cadence. Every ping's
 * answer reaches the connection and none is delivered, as behind a threadpool held past one deadline, then the pause.
 */
async function pauseAfterFinding(): Promise<void> {
  const original = globalThis.WebSocket
  let bytes = 0
  class Socket extends EventTarget {
    static readonly OPEN = 1
    static readonly CONNECTING = 0
    static readonly CLOSED = 3
    static readonly all: Socket[] = []
    readyState = Socket.CONNECTING
    constructor() {
      super()
      Socket.all.push(this)
      queueMicrotask(() => { this.readyState = Socket.OPEN; this.dispatchEvent(new Event("open")) })
    }
    send(data: string): void { if (data === PING) bytes += 10 }
    close(): void { this.readyState = Socket.CLOSED; this.dispatchEvent(new Event("close")) }
  }
  mock.timers.enable({ apis: ["Date", "setTimeout"] })
  mockMonotonic()
  Reflect.set(globalThis, "WebSocket", Socket)
  const lines: Array<{ message: string; fields: LogFields }> = []
  const link = new CloudLink({
    name: "account", url: new URL("http://127.0.0.1/fixture"), token: async () => "fixture", refused() {}, removed() {},
    signedIn: () => true, onState() {}, waiting: () => true,
    attach: () => ({ close() {} }),
    arrivals: { bytesArrived: () => bytes, watched: 1 },
    log: (message, fields = {}) => lines.push({ message, fields }),
  })
  const waits = () => lines.filter((line) => /ownership waits/.test(line.message))
  const replaced = () => waits().find((line) => /reconnecting/.test(line.message))
  const run = async (ms: number) => { for (let at = 0; at < ms; at += 1_000) await advance(1_000) }
  try {
    link.start()
    await advance(0)
    await advance(4_000)
    assert.deepEqual(waits().map((line) => line.message), ["cloud account: answered while ownership waits, before this host read it; kept"], "a probe found its answer read and not delivered")
    mock.timers.setTime(Date.now() + 61_000)
    await advance(0)
    await advance(4_000)
    assert.equal(replaced(), undefined, `a pause just after it doesn't count as a minute undelivered (${JSON.stringify(replaced()?.fields)})`)
    // Most of a minute more of findings, then a frame delivered: the minute starts over at the next finding.
    await run(40_000)
    assert.equal(replaced(), undefined)
    Socket.all.at(-1)?.dispatchEvent(new MessageEvent("message", { data: PONG }))
    await run(40_000)
    assert.equal(replaced(), undefined, "a delivered frame starts the minute over")
    await run(30_000)
    assert.equal(replaced()?.fields.arrivals, "undelivered", "a minute of findings after it replaces the link")
  } finally {
    link.stop()
    Reflect.set(globalThis, "WebSocket", original)
    mock.restoreAll()
    mock.timers.reset()
  }
}

/**
 * On a slow path a threadpool stuck for good keeps no link longer than on a fast one. Pongs that take 8 s put
 * ownership's probe deadline past 10 s, so its findings come 15 s apart; each of those gaps is time this process ran
 * through, and the link is replaced a minute after its bytes were first found undelivered, as on a fast path.
 */
async function slowPathStuck(): Promise<void> {
  const original = globalThis.WebSocket
  const pongMs = 8_000
  const cadenceMs = 5_000
  let bytes = 0
  let stuck = false
  class Socket extends EventTarget {
    static readonly OPEN = 1
    static readonly CONNECTING = 0
    static readonly CLOSED = 3
    readyState = Socket.CONNECTING
    constructor() {
      super()
      queueMicrotask(() => { this.readyState = Socket.OPEN; this.dispatchEvent(new Event("open")) })
    }
    send(data: string): void {
      if (data !== PING) return
      bytes += 10
      setTimeout(() => { if (!stuck) this.dispatchEvent(new MessageEvent("message", { data: PONG })) }, pongMs)
    }
    close(): void { this.readyState = Socket.CLOSED; this.dispatchEvent(new Event("close")) }
  }
  mock.timers.enable({ apis: ["Date", "setTimeout"] })
  mockMonotonic()
  Reflect.set(globalThis, "WebSocket", Socket)
  const lines: Array<{ message: string; fields: LogFields; at: number }> = []
  const link = new CloudLink({
    name: "account", url: new URL("http://127.0.0.1/fixture"), token: async () => "fixture", refused() {}, removed() {},
    signedIn: () => true, onState() {}, waiting: () => true,
    attach: () => ({ close() {} }),
    arrivals: { bytesArrived: () => bytes, watched: 1 },
    log: (message, fields = {}) => lines.push({ message, fields, at: Date.now() }),
  })
  const run = async (ms: number) => { for (let at = 0; at < ms; at += 100) await advance(100) }
  try {
    link.start()
    await advance(0)
    // Two minutes of 8 s pongs: the connection's round trip settles there.
    await run(120_000)
    assert.deepEqual(lines.filter((line) => /reconnecting/.test(line.message)), [], "a slow path's pongs keep its link")
    stuck = true
    const from = lines.length
    await run(200_000)
    const after = lines.slice(from)
    const first = after.find((line) => /before this host read it; kept/.test(line.message))
    const gone = after.find((line) => /unanswered while ownership waits; reconnecting/.test(line.message))
    assert.ok(first && Number(first.fields.answerMs) > 2 * cadenceMs, `the slow path's probe waits past two cadences (${JSON.stringify(first?.fields)})`)
    assert.ok(gone, "a threadpool stuck for good replaces the link")
    assert.equal(gone.fields.arrivals, "undelivered", "as its bytes waited undelivered")
    const sinceFirstMs = gone.at - first.at
    assert.ok(sinceFirstMs >= 60_000 && sinceFirstMs <= 60_000 + cadenceMs + 1_000,
      `the stuck threadpool's bound on a slow path: replaced a minute after its answers were first found undelivered (${sinceFirstMs} ms)`)
  } finally {
    link.stop()
    Reflect.set(globalThis, "WebSocket", original)
    mock.restoreAll()
    mock.timers.reset()
  }
}

/**
 * A reach of an open link gone quiet, as after a pause, asks it before replacing it: its answer may have reached the
 * connection and wait undelivered. A reach while a wake's probe asks it waits for that probe; one with none asks it as a
 * wake would. Only a connection that doesn't answer is replaced, and the reach hears of the one after it. The account's
 * link is reached (`reach`); the runtime's is woken as a reach (`wake()`, as `reachAccount` does), which the same rule
 * holds to, though nothing waits to hear how it came back. A wake asks the link first as the desktop's resume does
 * (`wake("network")`, a probe) and as a cloud machine's does (`reconnect`).
 */
async function reachQuietLink(name: string, ask: (link: CloudLink) => Promise<boolean> | undefined): Promise<void> {
  const original = globalThis.WebSocket
  // Bytes reach a connection on each ping while it answers, and none of them is delivered: its answer is held.
  const answering = new Set<Socket>()
  // Keyed by whatever socket the link asks about, so the link's own type needs no cast to look one up.
  const arrived = new Map<unknown, number>()
  // While set, a connection the link dials is refused before it opens.
  let refusing = false
  class Socket extends EventTarget {
    static readonly OPEN = 1
    static readonly CONNECTING = 0
    static readonly CLOSED = 3
    static readonly all: Socket[] = []
    readyState = Socket.CONNECTING
    constructor() {
      super()
      Socket.all.push(this)
      arrived.set(this, 0)
      queueMicrotask(() => {
        if (refusing) return this.close()
        this.readyState = Socket.OPEN
        this.dispatchEvent(new Event("open"))
      })
    }
    send(data: string): void { if (data === PING && answering.has(this)) arrived.set(this, (arrived.get(this) ?? 0) + 10) }
    close(): void { this.readyState = Socket.CLOSED; this.dispatchEvent(new Event("close")) }
  }
  mock.timers.enable({ apis: ["Date", "setTimeout"] })
  mockMonotonic()
  Reflect.set(globalThis, "WebSocket", Socket)
  const lines: string[] = []
  const link = new CloudLink({
    name, url: new URL("http://127.0.0.1/fixture"), token: async () => "fixture", refused() {}, removed() {},
    signedIn: () => true, onState() {},
    attach: () => ({ close() {} }),
    arrivals: { bytesArrived: (socket) => arrived.get(socket), watched: 1 },
    log: (message, fields) => lines.push(`${Date.now()} ${message} ${JSON.stringify(fields)}`),
  })
  // Past the longest a probe waits, its round trip at the most it's taken to be.
  const settle = async () => { for (let at = 0; at < 15_000; at += 100) await advance(100) }
  // The held answer is delivered at last: the link is heard, and a later pause finds it quiet afresh.
  const delivered = async (socket: Socket) => {
    socket.dispatchEvent(new MessageEvent("message", { data: PONG }))
    await advance(0)
  }
  // Asks the link, and says later whether it answered `expected` (by default, that the link is there); a wake answers
  // nothing to wait on.
  const asked = () => {
    const answered = ask(link)
    let opened: boolean | undefined
    void answered?.then((value) => { opened = value })
    return (expected = true) => answered === undefined || opened === expected
  }
  const quiet = async () => {
    // Quieter than a heartbeat allows a heard link, not yet the minute that replaces a silent one.
    mock.timers.setTime(Date.now() + 40_000)
    await advance(0)
  }
  try {
    link.start()
    await advance(0)
    const first = Socket.all[0]!
    answering.add(first)
    assert.equal(link.heard, true)

    await quiet()
    assert.equal(link.heard, false, "a link quiet through a pause isn't heard")
    const woken = link.reconnect()
    const duringWake = asked()
    await settle()
    assert.equal(await woken, "kept", `a reach while a wake's probe asks the ${name} link leaves that probe to decide (${lines.join("; ")})`)
    assert.ok(duringWake(), "and hears the link it kept")
    assert.equal(first.readyState, Socket.OPEN, "whose connection stays open")
    await delivered(first)

    // The desktop's own resume: a network change's probe asks the link (`wake("network")`), and a turn reaches it then.
    await quiet()
    link.wake("network")
    const duringProbe = asked()
    await settle()
    assert.equal(first.readyState, Socket.OPEN, `a reach while a network change's probe asks the ${name} link keeps its connection (${lines.join("; ")})`)
    assert.ok(duringProbe(), "and answers that the link is there")
    await delivered(first)

    // A reach joins a wake's ask, and a newer wake asks again before the first is decided.
    await quiet()
    const superseded = link.reconnect()
    const joined = asked()
    const again = link.reconnect()
    await settle()
    assert.equal(await superseded, "down", "the wake a newer one asked over hears no more of the link")
    assert.equal(await again, "kept")
    assert.ok(joined(), `a reach that joined it hears how the newer wake found the ${name} link (${lines.join("; ")})`)
    assert.equal(first.readyState, Socket.OPEN)
    await delivered(first)

    await quiet()
    const whileQuiet = asked()
    await settle()
    assert.equal(first.readyState, Socket.OPEN, `a reach of a quiet ${name} link whose answer reached it keeps its connection (${lines.join("; ")})`)
    assert.ok(whileQuiet(), "and answers that the link is there")
    await delivered(first)

    answering.delete(first)
    await quiet()
    const silent = asked()
    await settle()
    assert.equal(first.readyState, Socket.CLOSED, `a quiet ${name} link that doesn't answer is replaced`)
    assert.equal(link.heard, true, "by a connection that opened")
    assert.ok(silent(), "and the reach hears the connection after it opened")

    // Quiet and dead, and nothing the link dials opens: the reach answers that the link is down.
    const second = Socket.all.find((socket) => socket.readyState === Socket.OPEN)
    assert.ok(second && second !== first)
    refusing = true
    await quiet()
    const down = asked()
    await settle()
    assert.equal(second.readyState, Socket.CLOSED, `a quiet ${name} link that doesn't answer is replaced though nothing opens (${lines.join("; ")})`)
    assert.equal(link.heard, false)
    assert.ok(down(false), "and the reach answers that the link is down")
  } finally {
    link.stop()
    Reflect.set(globalThis, "WebSocket", original)
    mock.restoreAll()
    mock.timers.reset()
  }
}

await pauseAfterFinding()
await slowPathStuck()
await reachBeforeOpeningProbe()
await reachQuietLink("account", (link) => link.reach())
await reachQuietLink("runtime", (link) => { link.wake(); return undefined })

/**
 * A reach joins a wake, and a newer wake asks while the probed connection is closing (the cloud's close frame is in,
 * its close event not yet): the newer wake finds the link not open and waits for the next connection, and the reach
 * that joined the first hears of that one. It answers true once a connection opens, and false when none can; either
 * way it answers by the deadline, rather than never.
 */
async function joinedReachWhileClosing(opens: boolean): Promise<void> {
  const original = globalThis.WebSocket
  let refusing = false
  class Socket extends EventTarget {
    static readonly OPEN = 1
    static readonly CONNECTING = 0
    static readonly CLOSING = 2
    static readonly CLOSED = 3
    static readonly all: Socket[] = []
    readyState = Socket.CONNECTING
    constructor() {
      super()
      Socket.all.push(this)
      queueMicrotask(() => {
        if (refusing) return this.close()
        this.readyState = Socket.OPEN
        this.dispatchEvent(new Event("open"))
      })
    }
    send(): void {}
    close(): void {
      if (this.readyState === Socket.CLOSED) return
      this.readyState = Socket.CLOSED
      this.dispatchEvent(new Event("close"))
    }
  }
  mock.timers.enable({ apis: ["Date", "setTimeout"] })
  mockMonotonic()
  Reflect.set(globalThis, "WebSocket", Socket)
  const lines: string[] = []
  const link = new CloudLink({
    name: "account", url: new URL("http://127.0.0.1/fixture"), token: async () => "fixture", refused() {}, removed() {},
    signedIn: () => true, onState() {},
    attach: () => ({ close() {} }),
    arrivals: { bytesArrived: () => 0, watched: 1 },
    log: (message, fields) => lines.push(`${Date.now()} ${message} ${JSON.stringify(fields)}`),
  })
  const run = async (ms: number) => { for (let at = 0; at < ms; at += 100) await advance(100) }
  try {
    link.start()
    await advance(0)
    const first = Socket.all[0]!
    mock.timers.setTime(Date.now() + 40_000)
    await advance(0)
    const superseded = link.reconnect()
    let reached: boolean | undefined
    void link.reach().then((opened) => { reached = opened })
    first.readyState = Socket.CLOSING
    refusing = !opens
    const again = link.reconnect()
    await run(200)
    first.close()
    // Past the longest a wake's probe waits, its round trip at the most it's taken to be.
    await run(15_000)
    assert.equal(await superseded, "down")
    assert.equal(await again, opens ? "replaced" : "down")
    assert.equal(reached, opens, `a reach that joined a wake asked over while its connection closed answers ${opens} (${lines.join("; ")})`)
  } finally {
    link.stop()
    Reflect.set(globalThis, "WebSocket", original)
    mock.restoreAll()
    mock.timers.reset()
  }
}

await joinedReachWhileClosing(true)
await joinedReachWhileClosing(false)

/**
 * What `SocketArrivals` joins, told of connections made up here on the HTTP client's own channels: a WebSocket is
 * joined to the one live connection at its end, a destroyed one says nothing, and one that closed isn't watched.
 */
async function arrivalsGuards(): Promise<void> {
  const end = { address: "127.0.0.1", family: "IPv4", port: 9 }
  const connection = () => {
    const socket = new NetSocket()
    Reflect.set(socket, "address", () => end)
    return socket
  }
  const connected = (socket: NetSocket) => channel("undici:client:connected").publish({ socket })
  const opened = (websocket: WebSocket) => channel("undici:websocket:open").publish({ address: end, websocket })
  // Real WebSockets, to a port nothing answers on: only what's published here joins them.
  const websockets: WebSocket[] = []
  const websocket = () => {
    const made = new WebSocket("ws://127.0.0.1:9/")
    websockets.push(made)
    return made
  }
  const arrivals = new SocketArrivals()
  try {
    const only = connection()
    connected(only)
    assert.equal(arrivals.watched, 1, "a connection the HTTP client opened is watched")
    const joined = websocket()
    opened(joined)
    assert.equal(arrivals.bytesArrived(joined), 0, "a WebSocket is joined to the one connection at its end")
    const closed = once(only, "close")
    only.destroy()
    assert.equal(arrivals.bytesArrived(joined), undefined, "a destroyed connection says nothing of what reaches it")
    await closed
    assert.equal(arrivals.watched, 0, "a connection that closed is no longer watched")

    // Destroyed, its close not yet come: not a second connection at the end, which would leave the WebSocket unjoined.
    const stale = connection()
    const live = connection()
    connected(stale)
    connected(live)
    stale.destroy()
    const beside = websocket()
    opened(beside)
    assert.equal(arrivals.bytesArrived(beside), 0, "a destroyed connection at the same end isn't taken for another")
    const gone = Promise.all([once(stale, "close"), once(live, "close")])
    live.destroy()
    await gone
    assert.equal(arrivals.watched, 0)

    arrivals.close()
    connected(connection())
    assert.equal(arrivals.watched, 0, "once closed, it watches nothing new")
  } finally {
    arrivals.close()
    for (const made of websockets) made.close()
  }
}

await arrivalsGuards()

/**
 * A peer in a process of its own, so it answers while this one's loop or threadpool is held, as the cloud does. Like
 * the cloud it compresses what it sends, so its pong is inflated on the threadpool, three trips in a row, before it's
 * delivered.
 */
const COMPRESSING_PEER = `
const { WebSocketServer } = require(process.env.PEER_WS)
const server = new WebSocketServer({ host: "127.0.0.1", port: 0, perMessageDeflate: { threshold: 0 } })
let answers = true
process.on("message", (message) => { answers = message.answers; process.send({ answers }) })
server.on("listening", () => process.send({ port: server.address().port }))
server.on("connection", (socket) => socket.on("message", (data) => {
  if (String(data) === process.env.PEER_PING && answers) socket.send(process.env.PEER_PONG)
}))
`
const PeerListeningSchema = z.object({ port: z.number() })
const ConnectedMessageSchema = z.object({ socket: z.instanceof(NetSocket) })

/** How long a gateway session's check here allows past its connection's round trip. */
const SESSION_ANSWER_MS = 700
/** How often a link's heartbeat looks (cloud-link's `PING_MS`). */
const PING_EVERY_MS = 25_000
/** How often a link is probed while ownership work waits (cloud-link's `WAITING_PING_MS`). */
const WAITING_EVERY_MS = 5_000

/** What each probe of a link has: past its connection's round trip, the slack cloud-link gives it. */
const SLACK_MS = { probe: ANSWER_MS, wake: 1_500, ownership: 3_000 } as const
type Asked = keyof typeof SLACK_MS
const ASKED = { probe: "a watched send's probe", wake: "a wake's probe", ownership: "ownership's probe" } as const satisfies Record<Asked, string>
type Line = { message: string; fields: LogFields; at: number }

/**
 * Probes of links to a peer that compresses what it sends, timed for real. A healthy link whose answer reached its
 * connection by the deadline is kept, however this process was held: its loop past the deadline by a little or a lot,
 * or its threadpool, which inflates the answer, released just after the deadline or stuck for good. A silent one is
 * replaced at its deadline, as before, whatever its threadpool does. Each probe is on a link of its own, so its
 * connection's round trip is one no other case's hold measured.
 */
async function heldPeer(): Promise<void> {
  const peer = spawn(process.execPath, ["-e", COMPRESSING_PEER], {
    stdio: ["ignore", "inherit", "inherit", "ipc"],
    env: { ...process.env, PEER_WS: createRequire(import.meta.url).resolve("ws"), PEER_PING: PING, PEER_PONG: PONG },
  })
  const answering = async (answers: boolean) => {
    const told = once(peer, "message")
    peer.send({ answers })
    await told
  }
  const [listening] = await once(peer, "message")
  const { port } = PeerListeningSchema.parse(listening)
  /** What reaches each link's connection, shared by every link here as a host's links share one. */
  const arrivals = new SocketArrivals()
  /** Holds this process's loop, as a busy turn of the desk's does: nothing here runs, the peer goes on. */
  const hold = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
  /**
   * The threadpool taken up, as the desk's own file work does: opens of a pipe nothing writes to yet. Windows has no
   * such pipe, and its cases are left out there.
   */
  const pools = process.platform !== "win32"
  const folder = mkdtempSync(join(tmpdir(), "cloud-link-"))
  const pipe = join(folder, "pool")
  if (pools) execFileSync("mkfifo", [pipe])
  let opening: Array<Promise<FileHandle>> = []
  const takePool = () => { opening = Array.from({ length: Number(process.env.UV_THREADPOOL_SIZE ?? 4) }, () => openFile(pipe, "r")) }
  const freePool = async () => {
    closeSync(openSync(pipe, "w"))
    for (const reader of await Promise.all(opening)) await reader.close()
    opening = []
  }
  /** The next connection opened is given a twin at its local end, as a proxy's tunnel shares one with what's inside. */
  let twinned: NetSocket | undefined
  let twinNext = false
  subscribe("undici:client:connected", (message) => {
    if (!twinNext) return
    twinNext = false
    const { socket } = ConnectedMessageSchema.parse(message)
    twinned = new NetSocket()
    Reflect.set(twinned, "address", () => socket.address())
    channel("undici:client:connected").publish({ socket: twinned })
  })

  /** One link to the peer, asked as `asked` once it opened; `during` runs just after, given the deadline. */
  const probe = async (asked: Asked, answers: boolean, during: (deadlineMs: number) => void = () => {}, twin = false) => {
    let attached = 0
    let waiting = false
    const lines: Line[] = []
    const link = new CloudLink({
      name: "held", url: new URL(`http://127.0.0.1:${port}/`), token: async () => "token", refused() {}, removed() {}, onState() {},
      signedIn: () => true, waiting: () => waiting, arrivals, attach: () => { attached += 1; return { close() {} } },
      log: (message, fields = {}) => lines.push({ message, fields, at: Date.now() }),
    })
    await answering(true)
    twinNext = twin
    try {
      link.start()
      const opened = Date.now() + OPENS_MS
      while (attached === 0 && Date.now() < opened) await sleep(5)
      assert.equal(attached, 1, "the link opened")
      await sleep(20)
      await answering(answers)
      const deadlineMs = SLACK_MS[asked] + (link.roundTrip() ?? 0)
      const askedAt = Date.now()
      if (asked === "probe") link.probeIfSilent(0, ANSWER_MS)
      else if (asked === "wake") void link.reconnect()
      else { waiting = true; link.checkWaiting() }
      during(deadlineMs)
      const replaced = () => lines.find((line) => /replacing it|reconnecting/.test(line.message))
      while (!replaced() && Date.now() - askedAt < deadlineMs + 1_500) await sleep(5)
      const line = replaced()
      const connected = lines.find((each) => each.message === "cloud held: connected")?.fields
      return { kept: line === undefined, replacedMs: line && line.at - askedAt, arrivals: line?.fields.arrivals, connected, deadlineMs }
    } finally {
      link.stop()
      twinned?.destroy()
      twinned = undefined
    }
  }
  const replacedInTime = (result: Awaited<ReturnType<typeof probe>>, what: string) => {
    assert.ok(result.replacedMs !== undefined && result.replacedMs >= result.deadlineMs - 20 && result.replacedMs <= result.deadlineMs + 500,
      `${what}: replaced at its deadline (${result.replacedMs} ms, deadline ${Math.round(result.deadlineMs)} ms)`)
  }
  /**
   * A link that opens while ownership work waits, whose first probe goes out as it opens: the loop is held from just
   * after its opening until `pastMs` past that probe's deadline.
   */
  const openingProbe = async (pastMs: number) => {
    let attached = 0
    const lines: Line[] = []
    const link = new CloudLink({
      name: "held", url: new URL(`http://127.0.0.1:${port}/`), token: async () => "token", refused() {}, removed() {}, onState() {},
      signedIn: () => true, waiting: () => true, arrivals, attach: () => { attached += 1; return { close() {} } },
      log: (message, fields = {}) => lines.push({ message, fields, at: Date.now() }),
    })
    await answering(true)
    try {
      link.start()
      const opened = Date.now() + OPENS_MS
      while (attached === 0 && Date.now() < opened) await new Promise<void>((resolve) => setImmediate(resolve))
      assert.equal(attached, 1, "the link opened")
      const heldAt = Date.now()
      hold(SLACK_MS.ownership + (link.roundTrip() ?? 0) + pastMs)
      const replaced = () => lines.find((line) => /reconnecting/.test(line.message))
      while (!replaced() && Date.now() - heldAt < SLACK_MS.ownership + 1_500) await sleep(5)
      return { kept: replaced() === undefined, arrivals: replaced()?.fields.arrivals, connected: lines.find((each) => each.message === "cloud held: connected")?.fields }
    } finally {
      link.stop()
    }
  }
  /**
   * A gateway session's check, on a connection to the same peer as the host's sessions make them, asked as a wake
   * asks, with this process's loop held from just after its ping went out until well past its deadline. Says whether its
   * connection was kept. `seen`: the session is given the host's `arrivals`.
   */
  const sessionCheck = async (answers: boolean, seen: boolean) => {
    await answering(true)
    let dropped = 0
    const session = clientSessionOverSockets(() => new WebSocket(`ws://127.0.0.1:${port}/`), {
      ...(seen && { arrivals }),
      onDrop: () => { dropped += 1 },
    })
    try {
      session.subscribe({ stream: sessionStream("device", "held"), after: 0 })
      assert.equal(await session.heard?.(OPENS_MS), true, "the session's connection opened and was heard")
      await answering(answers)
      session.wake(undefined, SESSION_ANSWER_MS)
      // Its ping is written once its open socket's promise answers, a microtask on.
      await Promise.resolve()
      hold(SESSION_ANSWER_MS + 2_000)
      await sleep(1_000)
      return dropped === 0
    } finally {
      session.close()
    }
  }
  /** Just past each deadline: a decision a little late was where a healthy link was still replaced. */
  const PAST_MS = [15, 35, 55, 75, 95]
  try {
    for (const asked of ["probe", "wake", "ownership"] as const) {
      const silent = await probe(asked, false)
      replacedInTime(silent, `${ASKED[asked]}, unanswered`)
      assert.equal(silent.arrivals, "none", `${ASKED[asked]}, unanswered, says nothing reached its connection`)
      const { watched, ...said } = silent.connected ?? {}
      assert.deepEqual(said, { extensions: "permessage-deflate", arrivals: "seen" }, "each connection says what it negotiated, once")
      assert.ok(Number(watched) >= 1, `and how many connections the host watches (${watched})`)
      for (const pastMs of PAST_MS) {
        const held = await probe(asked, true, (deadlineMs) => hold(deadlineMs + pastMs))
        assert.ok(held.kept, `${ASKED[asked]}, answered while this process's loop was held ${pastMs} ms past its deadline, keeps the link`)
      }
      const longHeld = await probe(asked, true, (deadlineMs) => hold(deadlineMs + 2_000))
      assert.ok(longHeld.kept, `${ASKED[asked]}, answered while the loop was held seconds past its deadline, keeps the link`)
    }
    for (const pastMs of [15, 95]) {
      const first = await openingProbe(pastMs)
      assert.equal(first.connected?.arrivals, "seen")
      assert.ok(first.kept, `ownership's probe as a link opens, answered while the loop was held ${pastMs} ms past its deadline, keeps the link (${first.arrivals})`)
    }

    if (pools) for (const pastMs of PAST_MS) {
      const pooled = await probe("probe", true, (deadlineMs) => { takePool(); setTimeout(() => void freePool(), deadlineMs + pastMs) })
      while (opening.length) await sleep(5)
      assert.ok(pooled.kept, `a link answered while the threadpool was taken until ${pastMs} ms past the deadline is kept`)
    }
    if (pools) {
      const stuck = await probe("probe", false, () => takePool())
      await freePool()
      replacedInTime(stuck, "a silent link whose threadpool is stuck")
    }

    assert.ok(await sessionCheck(true, true), "a gateway session's connection that answered while the loop was held past its check is kept")
    assert.ok(!(await sessionCheck(false, true)), "a silent one is ended")
    assert.ok(!(await sessionCheck(true, false)), "without the host's arrivals, a check is answered by delivered frames alone")

    const unjoined = await probe("probe", false, () => {}, true)
    assert.equal(unjoined.connected?.arrivals, "unseen", "a connection that shares its end with another isn't joined to either")
    replacedInTime(unjoined, "a silent link whose arrivals can't be seen")
    assert.equal(unjoined.arrivals, "unseen")
    /** Real I/O goes on under the mock clock: turns of the loop until `done`, within a hang guard on the real one. */
    const until = async (done: () => boolean, what: string) => {
      const guard = performance.now() + OPENS_MS
      while (!done() && performance.now() < guard) await new Promise<void>((resolve) => setImmediate(resolve))
      assert.ok(done(), what)
    }
    // Answers that reach the connection but are never delivered, its threadpool stuck for good: they keep it only for a
    // minute from when a probe first finds them undelivered, whether ownership work waits or not. On the mock clock,
    // past a real compressing peer.
    const undelivered = async (waits: boolean) => {
      let attached = 0
      let socket: WebSocket | undefined
      let pings = 0
      const lines: Line[] = []
      mock.timers.enable({ apis: ["Date", "setTimeout"] })
      const link = new CloudLink({
        name: "held", url: new URL(`http://127.0.0.1:${port}/`), token: async () => "token", refused() {}, removed() {}, onState() {},
        signedIn: () => true, waiting: () => waits, arrivals,
        attach: (opened) => {
          attached += 1
          socket = opened
          const send = opened.send.bind(opened)
          Reflect.set(opened, "send", (data: string) => { pings += 1; send(data) })
          return { close() {} }
        },
        log: (message, fields = {}) => lines.push({ message, fields, at: Date.now() }),
      })
      const bytes = () => arrivals.bytesArrived(socket!) ?? 0
      try {
        await answering(true)
        link.start()
        await until(() => attached === 1, "the link opened")
        const openedAt = Date.now()
        takePool()
        assert.notEqual(arrivals.bytesArrived(socket!), undefined, "what reaches its connection is seen")
        if (!waits) link.probeIfSilent(0, ANSWER_MS)
        // Each ping's answer reaches the connection, in real time, before the mock clock moves on.
        let answered = 0
        let read = bytes()
        const answers = async () => {
          for (; answered < pings; answered += 1) {
            await until(() => bytes() > read, "each answer reached the connection")
            read = bytes()
          }
        }
        await until(() => pings > 0, "the link was probed")
        await answers()
        const kept = waits ? "cloud held: answered while ownership waits, before this host read it; kept" : "cloud held: answered before this host read it; kept"
        const gone = () => lines.find((line) => /reconnecting|replacing it/.test(line.message))
        for (let second = 0; second < 90 && !gone(); second += 1) {
          mock.timers.tick(1_000)
          for (let turn = 0; turn < 5; turn += 1) await new Promise<void>((resolve) => setImmediate(resolve))
          await answers()
        }
        const firstKept = lines.find((line) => line.message === kept)
        assert.ok(firstKept, "an answer not yet delivered keeps it")
        return { goneMs: gone() && gone()!.at - openedAt, sinceKeptMs: gone() && gone()!.at - firstKept.at, line: gone() }
      } finally {
        link.stop()
        mock.timers.reset()
        await freePool()
      }
    }
    if (pools) {
      const idle = await undelivered(false)
      assert.equal(idle.line?.message, "cloud held: nothing heard for a minute; reconnecting")
      assert.ok(idle.goneMs !== undefined && idle.goneMs > 60_000 && idle.goneMs <= 60_000 + PING_EVERY_MS, `replaced once nothing was delivered for a minute (${idle.goneMs} ms)`)
      const waiting = await undelivered(true)
      assert.equal(waiting.line?.message, "cloud held: unanswered while ownership waits; reconnecting", "ownership work waiting doesn't hold off the minute")
      assert.equal(waiting.line?.fields.arrivals, "undelivered", "it says its answers reached the connection but weren't delivered")
      assert.ok(waiting.sinceKeptMs !== undefined && waiting.sinceKeptMs >= 60_000 && waiting.sinceKeptMs <= 60_000 + WAITING_EVERY_MS + 1_000,
        `the stuck threadpool's bound: while ownership work waits, replaced a minute after its answers were first found undelivered (${waiting.sinceKeptMs} ms)`)
      assert.ok(waiting.goneMs !== undefined && waiting.goneMs <= 60_000 + 2 * WAITING_EVERY_MS + SLACK_MS.ownership + 1_000, `and within about a minute of the threadpool sticking (${waiting.goneMs} ms)`)
    }

    // A link that survived a pause of more than a minute while ownership work waited: what it was asked just before
    // was answered during the pause, and the answer is read off its connection, not yet delivered, as the pause ends.
    // Nothing went undelivered while this process ran, so it's kept. The pause is the mock clock jumping, which leaves
    // every timer overdue, as a pause does; the answer reaches the connection while this process's loop is held.
    {
      let attached = 0
      let waiting = false
      const lines: Line[] = []
      mock.timers.enable({ apis: ["Date", "setTimeout"] })
      const link = new CloudLink({
        name: "held", url: new URL(`http://127.0.0.1:${port}/`), token: async () => "token", refused() {}, removed() {}, onState() {},
        signedIn: () => true, waiting: () => waiting, arrivals, attach: () => { attached += 1; return { close() {} } },
        log: (message, fields = {}) => lines.push({ message, fields, at: Date.now() }),
      })
      try {
        await answering(true)
        link.start()
        await until(() => attached === 1 && lines.some((line) => line.message === "cloud held: connected"), "the link opened")
        waiting = true
        // Twice: what a probe found waiting undelivered before the pause before this one was delivered since, so it
        // doesn't count toward this one's minute.
        for (const pause of ["first", "second"]) {
          const asked = lines.length
          const decided = () => lines.find((line, at) => at >= asked && /ownership waits/.test(line.message))
          link.checkWaiting()
          hold(300)
          mock.timers.setTime(Date.now() + 61_000)
          mock.timers.tick(0)
          await until(() => decided() !== undefined, "ownership's probe was decided")
          assert.equal(decided()?.message, "cloud held: answered while ownership waits, before this host read it; kept",
            `a link that answered across the ${pause} pause of more than a minute is kept (${JSON.stringify(decided()?.fields)})`)
          await until(() => link.heard, "its answer was delivered")
        }
      } finally {
        link.stop()
        mock.timers.reset()
      }
    }

    console.log("Cloud link: to a compressing peer, a link that answered is kept however this process's loop or threadpool held its answer; a silent one is replaced at its deadline")
  } finally {
    if (opening.length) await freePool()
    rmSync(folder, { recursive: true })
    arrivals.close()
    peer.kill()
  }
}

await heldPeer()

const server = new WebSocketServer({ host: "127.0.0.1", port: 0 })
await once(server, "listening")
const { port } = z.object({ port: z.number() }).parse(server.address())
/** Each connection the link opened, in order: whether it answers a ping (a stalled one doesn't), and how many it was sent. */
type Served = { socket: ServerSocket; answers: boolean; pings: number }
const served: Served[] = []
server.on("connection", (socket) => {
  const connection: Served = { socket, answers: true, pings: 0 }
  served.push(connection)
  socket.on("message", (data) => {
    if (data.toString() !== PING) return
    connection.pings += 1
    if (connection.answers) socket.send(PONG)
  })
})

/** The link's side of each connection, once it's open and attached. */
const attached: WebSocket[] = []
let onAttached: (() => void) | undefined
const link = new CloudLink({
  name: "test",
  url: new URL(`http://127.0.0.1:${port}/`),
  token: async () => "token",
  refused: () => {},
  attach: (socket) => {
    attached.push(socket)
    onAttached?.()
    return { close: () => {} }
  },
  removed: () => {},
  onState: () => {},
  signedIn: () => true,
})

const nextAttached = (count: number) =>
  attached.length >= count
    ? Promise.resolve()
    : new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`connection ${count} never opened within ${OPENS_MS / 1_000} s`)), OPENS_MS)
        onAttached = () => {
          if (attached.length < count) return
          clearTimeout(timer)
          resolve()
        }
      })

async function until(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + OPENS_MS
  while (!check() && Date.now() < deadline) await sleep(5)
  assert.ok(check(), what)
}

/** The cloud says something on the newest connection, and the link has heard it. */
const heard = async () => {
  const socket = attached.at(-1)!
  const arrived = once(socket, "message")
  served.at(-1)!.socket.send('{"type":"renewed","expiresAt":0}')
  await arrived
}

try {
  link.start()
  await nextAttached(1)

  // Heard from just now, then stalled: the send is too soon after to ask, so it's asked once silent long enough, and
  // replaced unanswered, though nothing more went out.
  await heard()
  served[0]!.answers = false
  const sentAt = Date.now()
  link.probeIfSilent(SILENT_MS, ANSWER_MS)
  await nextAttached(2)
  const replacedMs = Date.now() - sentAt
  assert.equal(served[0]!.pings, 1, "the stalled link was asked once")
  assert.ok(replacedMs >= SILENT_MS + ANSWER_MS - 20, `replaced only after it was silent and unanswered (${replacedMs} ms)`)

  // A link that answers when asked is kept.
  await heard()
  link.probeIfSilent(SILENT_MS, ANSWER_MS)
  await sleep(SILENT_MS + ANSWER_MS + 200)
  assert.equal(served[1]!.pings, 1, "the answering link was asked once")
  assert.equal(served.length, 2, "and kept")

  // Heard from again before it was silent long enough: not asked.
  await heard()
  link.probeIfSilent(SILENT_MS, ANSWER_MS)
  await sleep(SILENT_MS / 2)
  await heard()
  await sleep(SILENT_MS + ANSWER_MS)
  assert.equal(served[1]!.pings, 1, "a link heard from since isn't asked")
  assert.equal(served.length, 2, "nor replaced")

  // Reached while heard: answered at once, nothing replaced.
  assert.equal(await link.reach(), true)
  assert.equal(served.length, 2)

  // Dropped, its next try a backoff step away: reached, it connects now and says so.
  served[1]!.socket.terminate()
  await until(() => !link.heard, "the drop is heard")
  assert.equal(await link.reach(), true, "it opened")
  assert.equal(served.length, 3)

  // Closed for a sleep, its next try 30 s away: reached, it connects now, well before then.
  link.quiet()
  await until(() => !link.heard, "the close is heard")
  const hold = setTimeout(() => assert.fail("the reach waited for the 30 s hold"), OPENS_MS)
  assert.equal(await link.reach(), true, "it opened")
  clearTimeout(hold)
  await nextAttached(4)
  assert.equal(served.length, 4)

  // Offline: the try can't open, and says so.
  server.close()
  served[3]!.socket.terminate()
  await until(() => !link.heard, "the drop is heard")
  // The link's timers don't keep a process alive, and with the server closed nothing else does.
  const held = setTimeout(() => assert.fail("the try never said"), 2_000)
  assert.equal(await link.reach(), false, "it couldn't open")
  clearTimeout(held)

  console.log("Cloud link: a send into a link heard from recently asks it once it's silent long enough; unanswered, it's replaced; reached, a link that's down tries at once and says whether it opened")
} finally {
  link.stop()
  for (const connection of served) connection.socket.terminate()
  server.close()
}
