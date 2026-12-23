/**
 * Another device's screen, end to end in one process without a capture or a network: this Mac's `DeviceScreens` (the
 * viewer's side) watching a device's `ScreenViews` (the served side) through a stand-in for the device's direct
 * route, with a fake picture source and a fake input. Checks that only a paired desktop's signed request opens a
 * screen, that a refusal reaches the window in words, that two windows share one watch, that input is taken only from
 * the device that opened the watch and reaches the device as the helper's batch, and that leaving ends the capture.
 */
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { test } from "node:test"
import { Inbox, Payload, type ClientSessionOverSockets, type MediaDelivery, type MediaStreamId, type MediaWatch, type Problem } from "@mako/protocol"
import { callDigest, newRunnerSigner, newNonce, signDeviceCall, signRunnerCert, type CarriedAuth } from "@mako/protocol/device-trust"
import { decodeControlVideo, type ControlVideoPacket } from "@mako/control-runtime/contracts"
import type { VideoSource } from "@mako/control-runtime/browser"
import { SCREEN_VIEW_ACTION, SCREEN_VIEW_THREAD, screenViewDigestParts, type ScreenInputEvent, type ScreenViewSource } from "@mako/host/contracts/screen-view"
import { ScreenViews } from "@mako/host/control/screen-view"
import { windowsInputBatch, windowsScanCode } from "@mako/host/control/screen-input"
import type { TrustCheck, TrustOutcome } from "@mako/host/control/device-trust"
import { DeviceScreens } from "@mako/host/usage/device-screens"

const viewerDevice = randomUUID()
const served = randomUUID()
const display: ScreenViewSource = { kind: "display" }

/** A runner certificate and signer, so a request carries an auth that parses as one; the stand-in trust decides. */
const runner = await newRunnerSigner(false)
const cert = await signRunnerCert({ env: "http://example.com", account: "account-1", issuer: { kind: "device", key: runner.id, device: viewerDevice }, runner: runner.spki, at: Date.now(), expires: Date.now() + 60_000 }, runner)
async function signed(call: { thread: string; action: string; digest: string }): Promise<CarriedAuth> {
  return { auth: await signDeviceCall({ cert, req: { device: served, thread: call.thread, action: call.action, digest: call.digest, nonce: newNonce(), at: Date.now() } }, runner) }
}

/** The device's trust: what it was asked, and the answer the test sets. */
const checks: TrustCheck[] = []
let answer: TrustOutcome = { run: true, trust: "free" }
const trust = {
  refresh: async () => undefined,
  check: async (call: TrustCheck) => {
    checks.push(call)
    return answer
  },
}

/** The picture: a key frame then deltas, as fast as the test asks, and whether it's been stopped. */
let captures = 0
let stopped = 0
let push: ((packet: ControlVideoPacket) => void) | undefined
const capture: VideoSource = async (consumer) => {
  captures++
  push = (packet) => consumer.unit(packet)
  return { stop: async () => void stopped++, resized: async () => undefined, key: () => undefined }
}
let sequence = 0
function frame(kind: "key" | "delta"): void {
  sequence++
  const common = { width: 64, height: 36, sequence, capturedAt: Date.now(), data: Uint8Array.of(sequence) }
  push?.(kind === "key" ? { ...common, kind, description: Uint8Array.of(1, 66, 0, 30) } : { ...common, kind })
}

/** The input the helper would have sent, by batch. */
const inputs: Uint8Array[] = []
const views = new ScreenViews({
  helper: () => undefined,
  input: true,
  trust: () => trust,
  capture: () => capture,
  inputFor: () => ({ send: (batch) => inputs.push(batch) > 0, close: () => undefined }),
})
const media = views.media()

let lastSession: string | undefined

/** The device's direct route, in process: each watch goes to the served side's media handler as `viewerDevice`'s. */
let watches = 0
function watchRuntime(request: { runtimeId: string; stream: MediaStreamId; request: Payload }): MediaWatch {
  assert.equal(request.runtimeId, `d-${served}`)
  watches++
  const stream = `served${randomUUID().replaceAll("-", "")}`
  const inbox = new Inbox<MediaDelivery>()
  const sender = {
    send: (data: Uint8Array) => {
      inbox.push({ kind: "data", data })
      return true
    },
    end: (problem?: Problem) => {
      inbox.push({ kind: "ended", ...(problem && { problem }) })
      inbox.close()
    },
  }
  media.watch(stream, request.request, sender, viewerDevice)
  return {
    next: (ms) => inbox.next(ms),
    update: (next) => media.watch(stream, next, sender, viewerDevice),
    ack: (received) => media.acked(stream, received),
    close: () => {
      media.unwatched(stream)
      inbox.close()
    },
  }
}
// SAFETY: DeviceScreens calls only watchRuntime of its session; the rest of a session is never reached here.
const session = { watchRuntime } as unknown as ClientSessionOverSockets
const screens = new DeviceScreens({
  session: async () => session,
  sign: async (_device, call) => signed(call),
  input: async (_device, watch, events) => {
    lastSession = watch
    views.input(viewerDevice, watch, events)
  },
})

/** This test's window opened the screen once: its reads go under that key. */
const key = screens.open(served, display)

/** The windows showing the screen now, to leave at the end. */
const showing = new Set<string>()

async function readUntil(viewer: string, enough: (packets: ControlVideoPacket[]) => boolean, ms = 3_000): Promise<ControlVideoPacket[]> {
  showing.add(viewer)
  const got: ControlVideoPacket[] = []
  for (const deadline = Date.now() + ms; Date.now() < deadline && !enough(got);) {
    const batch = await screens.read(served, display, key, viewer)
    got.push(...batch.packets.map((packet) => decodeControlVideo(packet)))
  }
  return got
}

test("a refused watch says why to the window, and the device captures nothing", async () => {
  answer = { run: false, refusal: "unpaired" as never, why: "This desktop isn't one of your trusted devices" }
  const viewer = randomUUID()
  let said: string | undefined
  for (const deadline = Date.now() + 3_000; !said && Date.now() < deadline;)
    said = await screens.read(served, display, key, viewer).then(() => undefined, (error: Error) => error.message)
  assert.equal(said, "This desktop isn't one of your trusted devices")
  assert.equal(captures, 0)
  const asked = checks.at(-1)!
  assert.equal(asked.via, `desktop:${viewerDevice}`)
  assert.equal(asked.action, SCREEN_VIEW_ACTION)
  assert.equal(asked.thread, SCREEN_VIEW_THREAD)
  assert.equal(asked.existingOnly, true, "a screen view never asks for or issues a grant")
  assert.ok(asked.carried?.auth, "the request carried the desktop's signature")
  screens.leave(served, display, viewer)
})

test("a grant to a Thread opens no screen: only a paired desktop's own request does", async () => {
  answer = { run: true, trust: "granted" }
  const viewer = randomUUID()
  let said: string | undefined
  for (const deadline = Date.now() + 6_000; !said && Date.now() < deadline;)
    said = await screens.read(served, display, key, viewer).then(() => undefined, (error: Error) => error.message)
  assert.match(said ?? "", /pair both computers/)
  assert.equal(captures, 0)
  screens.leave(served, display, viewer)
})

test("a paired desktop's two windows share one watch and one capture, each from a key frame", async () => {
  answer = { run: true, trust: "free" }
  const first = randomUUID()
  const before = watches
  // The window asks until the device's capture is up; then it's sent a key frame first.
  const opened = readUntil(first, (packets) => packets.length >= 2, 8_000)
  for (const deadline = Date.now() + 8_000; !push && Date.now() < deadline;) await new Promise((resolve) => setTimeout(resolve, 20))
  frame("key")
  frame("delta")
  const packets = await opened
  assert.deepEqual(packets.map((packet) => packet.kind).slice(0, 2), ["key", "delta"])
  assert.match(await checks.at(-1)!.digest(), /^[A-Za-z0-9_-]{43}$/, "the device checked the request's digest")
  const second = randomUUID()
  const joined = readUntil(second, (got) => got.some((packet) => packet.kind === "key"))
  frame("delta")
  frame("key")
  assert.ok((await joined).some((packet) => packet.kind === "key"), "a window that joins late starts from a key frame")
  assert.equal(watches - before, 1, "one watch for both windows")
  assert.equal(captures, 1, "one capture for both")
})

test("input reaches the device as the helper's batch, only under its window's key and from the device that opened the watch", async () => {
  const events: ScreenInputEvent[] = [
    { t: "move", x: 0.5, y: 1 },
    { t: "down", b: 2 },
    { t: "up", b: 2 },
    { t: "wheel", dx: 0, dy: -120 },
    { t: "key", code: "KeyA", down: true },
    { t: "key", code: "ArrowLeft", down: false },
    { t: "key", code: "NotAKey", down: true },
    { t: "text", text: "é" },
  ]
  // Reads and input go only under a key from the call that says who asks (`mako:screen-view-open`), and only for its screen.
  await assert.rejects(screens.read(served, display, randomUUID(), randomUUID()), /opens that screen again/)
  await assert.rejects(screens.input(served, display, randomUUID(), events), /opens that screen again/)
  await assert.rejects(screens.input(served, { kind: "display", index: 1 }, screens.open(served, display), events), /opens that screen again/)
  assert.equal(inputs.length, 0)
  await screens.input(served, display, screens.open(served, display), events)
  assert.equal(inputs.length, 1)
  assert.deepEqual([...inputs[0]!], [...windowsInputBatch(events)])
  // Another device naming the watch is refused before anything is sent, as is a watch that isn't open.
  assert.throws(() => views.input(randomUUID(), lastSession!, events), /isn't open from this device/)
  assert.throws(() => views.input(viewerDevice, randomUUID(), events), /isn't open from this device/)
  assert.equal(inputs.length, 1)
})

test("the helper's batch: five bytes an event, keys by scan code, an unknown key left out", () => {
  assert.equal(windowsScanCode("KeyA"), 0x1e)
  assert.equal(windowsScanCode("ArrowLeft"), 0xe04b)
  assert.equal(windowsScanCode("NotAKey"), undefined)
  assert.equal(windowsScanCode("constructor"), undefined, "nothing off the object's prototype")
  const batch = windowsInputBatch([{ t: "move", x: 1, y: 0 }, { t: "down", b: 4 }, { t: "key", code: "NotAKey", down: true }, { t: "key", code: "Enter", down: false }, { t: "wheel", dx: 0, dy: -1 }])
  assert.equal(batch.length % 5, 0)
  assert.deepEqual([...batch.slice(0, 5)], [1, 0xff, 0xff, 0, 0], "an absolute move spans the picture in sixteen bits")
  assert.deepEqual([...batch.slice(5, 10)], [3, 4, 0, 0, 0], "button 4 is the forward button")
  assert.deepEqual([...batch.slice(10, 15)], [7, 0, 0x1c, 0, 0], "Enter's release; the unknown key sent nothing")
  assert.deepEqual([...batch.slice(15, 20)], [5, 0, 0, 0xff, 0xff], "a wheel's amount is a signed sixteen bits")
})

test("the last window to leave ends the watch and the capture", async () => {
  const before = stopped
  for (const viewer of showing) screens.leave(served, display, viewer)
  for (const deadline = Date.now() + 3_000; stopped === before && Date.now() < deadline;) await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(stopped, before + 1)
  screens.close()
  views.close()
})

test("a watch still being checked takes the box asked meanwhile, and one left meanwhile never captures", async () => {
  /** The trust checks asked and not yet answered: the test answers each once the other side has arrived. */
  const asked: (() => void)[] = []
  const gated = { refresh: async () => undefined, check: async () => new Promise<TrustOutcome>((resolve) => asked.push(() => resolve({ run: true, trust: "free" }))) }
  const answerNext = async () => {
    for (const deadline = Date.now() + 3_000; asked.length === 0 && Date.now() < deadline;) await new Promise((resolve) => setTimeout(resolve, 10))
    asked.shift()?.()
  }
  let size: (() => unknown) | undefined
  let started = 0
  const source: VideoSource = async (consumer) => {
    started++
    size = () => consumer.size()
    return { stop: async () => undefined, resized: async () => undefined, key: () => undefined }
  }
  const raced = new ScreenViews({ helper: () => undefined, input: false, trust: () => gated, capture: () => source, inputFor: () => ({ send: () => true, close: () => undefined }) })
  const served = raced.media()
  const ended: (Problem | undefined)[] = []
  const sender = { send: () => true, end: (problem?: Problem) => void ended.push(problem) }
  const watch = async (box?: { width: number; height: number }) => {
    const id = randomUUID()
    const proof = await signed({ thread: SCREEN_VIEW_THREAD, action: SCREEN_VIEW_ACTION, digest: await callDigest(screenViewDigestParts({ session: id, source: display })) })
    return { id, request: Payload.of({ kind: "screen-view", session: id, source: display, ...(box && { box }), proof }) }
  }

  const left = await watch()
  served.watch("left", left.request, sender, viewerDevice)
  served.unwatched("left")
  await answerNext()
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(started, 0, "a viewer gone before its check ends starts no capture")

  const kept = await watch({ width: 320, height: 180 })
  served.watch("kept", kept.request, sender, viewerDevice)
  served.watch("kept", Payload.of({ kind: "screen-view", session: kept.id, source: display, box: { width: 640, height: 360 }, proof: null }), sender, viewerDevice)
  await answerNext()
  for (const deadline = Date.now() + 3_000; started === 0 && Date.now() < deadline;) await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(ended, [], "the box asked meanwhile isn't taken for a new unsigned watch")
  assert.equal(started, 1)
  assert.deepEqual(size?.(), { width: 640, height: 360 }, "the capture takes the box asked last")
  served.unwatched("kept")
  raced.close()
})
