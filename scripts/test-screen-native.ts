/**
 * Another device's screen over mako-screen (`docs/screen-native.md`), end to end in one process: this Mac's
 * `DeviceScreens` watching a device's `ScreenViews` through a stand-in for the direct route, as
 * scripts/test-screen-view.ts does, with each side offered mako-screen. First with a stand-in addon, to check what the
 * host does with it: the offer is signed with the watch, the device answers on the stream and nothing else crosses it,
 * frames reach the window as control video, input and key frames go to the addon, and a device without mako-screen or a
 * view that shows nothing falls back to the stream. Then with the real addon (`npm run build:screen-native`) and its
 * test pattern, over UDP between two sockets on this machine: real H.264 reaches the window.
 */
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir, type NetworkInterfaceInfo } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { Inbox, Payload, type MediaDelivery, type MediaStreamId, type MediaWatch, type Problem } from "@mako/protocol"
import { callDigest, newRunnerSigner, newNonce, signDeviceCall, signRunnerCert, type CarriedAuth } from "@mako/protocol/device-trust"
import { decodeControlVideo, type ControlVideoPacket } from "@mako/control-runtime/contracts"
import type { VideoSource } from "@mako/control-runtime/browser"
import { ScreenViewWatchSchema, screenViewDigestParts, type ScreenInputEvent, type ScreenViewSource, type ScreenViewWatch } from "@mako/host/contracts/screen-view"
import { ScreenViews } from "@mako/host/control/screen-view"
import type { TrustOutcome } from "@mako/host/control/device-trust"
import { DeviceScreens } from "@mako/host/usage/device-screens"
import {
  nativeCandidates,
  nativeScreensLoader,
  nativeScreensPath,
  type NativeFrame,
  type NativePeer,
  type NativeScreens,
  type NativeServerEvent,
} from "@mako/host/base/screen-native"

const viewerDevice = randomUUID()
const served = randomUUID()
const display: ScreenViewSource = { kind: "display" }

const runner = await newRunnerSigner(false)
const cert = await signRunnerCert({ env: "http://example.com", account: "account-1", issuer: { kind: "device", key: runner.id, device: viewerDevice }, runner: runner.spki, at: Date.now(), expires: Date.now() + 60_000 }, runner)
async function signed(call: { thread: string; action: string; digest: string }): Promise<CarriedAuth> {
  return { auth: await signDeviceCall({ cert, req: { device: served, thread: call.thread, action: call.action, digest: call.digest, nonce: newNonce(), at: Date.now() } }, runner) }
}

const until = async (done: () => boolean, ms = 3_000) => {
  for (const deadline = Date.now() + ms; !done() && Date.now() < deadline;) await new Promise((resolve) => setTimeout(resolve, 10))
  return done()
}

/** The old path's picture, for a device without mako-screen. */
let push: ((packet: ControlVideoPacket) => void) | undefined
const capture: VideoSource = async (consumer) => {
  push = (packet) => consumer.unit(packet)
  return { stop: async () => undefined, resized: async () => undefined, key: () => undefined }
}

/** Each watch's request and the digest the device checked for it. */
interface Asked {
  watch: ScreenViewWatch
  digest: string
}

/** A viewer's host and a device's, joined through the stand-in route, each offered its own mako-screen or none. */
function world(options: { served?: () => NativeScreens | undefined; viewer?: () => NativeScreens | undefined }) {
  const asked: Asked[] = []
  const trust = {
    refresh: async () => undefined,
    check: async (call: { digest: () => Promise<string> }): Promise<TrustOutcome> => {
      asked.at(-1)!.digest = await call.digest()
      return { run: true, trust: "free" }
    },
  }
  const gateway: ScreenInputEvent[][] = []
  const views = new ScreenViews({
    helper: () => undefined,
    input: true,
    trust: () => trust,
    capture: () => capture,
    inputFor: () => ({ send: () => true, close: () => undefined }),
    ...(options.served && { native: options.served }),
  })
  const media = views.media()
  const streams: Uint8Array[][] = []
  const watchRuntime = (request: { runtimeId: string; stream: MediaStreamId; request: Payload }): MediaWatch => {
    asked.push({ watch: ScreenViewWatchSchema.parse(request.request.decode()), digest: "" })
    const stream = `served${randomUUID().replaceAll("-", "")}`
    const inbox = new Inbox<MediaDelivery>()
    const sent: Uint8Array[] = []
    streams.push(sent)
    const sender = {
      send: (data: Uint8Array) => {
        sent.push(data)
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
  const screens = new DeviceScreens({
    session: async () => ({ watchRuntime }),
    sign: async (_device, call) => signed(call),
    input: async (_device, _watch, events) => void gateway.push([...events]),
    ...(options.viewer && { native: options.viewer }),
  })
  const key = screens.open(served, display)
  const read = async (viewer: string, enough: (packets: ControlVideoPacket[]) => boolean, ms = 3_000, box?: { width: number; height: number }) => {
    const got: ControlVideoPacket[] = []
    for (const deadline = Date.now() + ms; Date.now() < deadline && !enough(got);) {
      const batch = await screens.read(served, display, key, viewer, box)
      got.push(...batch.packets.map((packet) => decodeControlVideo(packet)))
    }
    return got
  }
  const close = () => {
    screens.close()
    views.close()
  }
  return { screens, views, key, asked, streams, gateway, read, close }
}

/** What a stand-in server was told, and its events for the test to send. */
interface StandInServer {
  joined: NativePeer[]
  left: number[]
  closed: boolean
  events: (event: NativeServerEvent) => void
}

/** What a stand-in viewer was told, and its frames and end for the test to deliver. */
interface StandInViewer {
  key: string
  connected?: NativePeer
  inputs: unknown[][]
  keyFrames: number
  sizes: [number, number][]
  closed: boolean
  frame: (frame: NativeFrame) => void
  end: (why: string) => void
}

/** A stand-in for the addon, both ends of it. */
function standIn() {
  const servers: StandInServer[] = []
  const viewers: StandInViewer[] = []
  const screens: NativeScreens = {
    server: (_options, events) => {
      const server: StandInServer = { joined: [], left: [], closed: false, events }
      servers.push(server)
      return {
        key: "a".repeat(64),
        get viewers() {
          return server.joined.length - server.left.length
        },
        join: (peer) => ({ id: server.joined.push(peer), port: 40_000 }),
        leave: (id) => void server.left.push(id),
        close: () => void (server.closed = true),
      }
    },
    viewer: (frame, end) => {
      const viewer: StandInViewer = { key: (viewers.length + 1).toString(16).padStart(64, "b"), inputs: [], keyFrames: 0, sizes: [], closed: false, frame, end }
      viewers.push(viewer)
      return {
        key: viewer.key,
        port: 40_001,
        get size() {
          return viewer.connected ? { width: 64, height: 36 } : null
        },
        connect: (peer) => void (viewer.connected = peer),
        input: (events) => void viewer.inputs.push([...events]),
        keyFrame: () => void viewer.keyFrames++,
        resize: (width, height) => void viewer.sizes.push([width, height]),
        close: () => void (viewer.closed = true),
      }
    },
  }
  return { screens, servers, viewers }
}

const reachable = nativeCandidates(1).length > 0
const description = Uint8Array.of(1, 66, 0, 30, 255, 225)

test("an address list: no loopback or link-local, IPv6 in brackets after IPv4, at most eight", () => {
  const address = (address: string, family: "IPv4" | "IPv6", internal = false): NetworkInterfaceInfo => family === "IPv4"
    ? { address, family, internal, netmask: "", mac: "", cidr: null }
    : { address, family, internal, netmask: "", mac: "", cidr: null, scopeid: 0 }
  const listed = nativeCandidates(9000, {
    lo0: [address("127.0.0.1", "IPv4", true), address("::1", "IPv6", true)],
    en0: [address("fe80::1", "IPv6"), address("2001:db8::5", "IPv6"), address("192.0.2.4", "IPv4")],
    utun: Array.from({ length: 9 }, (_, i) => address(`198.51.100.${i}`, "IPv4")),
  })
  assert.equal(listed.length, 8)
  assert.equal(listed[0], "192.0.2.4:9000")
  assert.ok(!listed.some((entry) => entry.startsWith("127.") || entry.includes("fe80")))
  assert.deepEqual(nativeCandidates(9000, { en0: [address("2001:db8::5", "IPv6")] }), ["[2001:db8::5]:9000"])
})

test("the offer is signed with the watch, the device answers once, and frames, input and key frames go through the addon", { skip: !reachable && "no network address to offer" }, async () => {
  const addon = standIn()
  const { screens, key, asked, streams, gateway, read, close } = world({ served: () => addon.screens, viewer: () => addon.screens })
  const first = randomUUID()
  const reading = read(first, (packets) => packets.length >= 2, 4_000, { width: 640, height: 360 })
  assert.ok(await until(() => Boolean(addon.viewers[0]?.connected)), "the viewer connected to the device's answer")
  const [watch] = asked
  const viewer = addon.viewers[0]!
  assert.equal(watch!.watch.native?.key, viewer.key)
  assert.deepEqual(watch!.watch.native?.candidates, nativeCandidates(40_001))
  assert.equal(watch!.digest, await callDigest(screenViewDigestParts(watch!.watch)), "the device checked a digest over the offer")
  assert.notEqual(await callDigest(screenViewDigestParts({ ...watch!.watch, native: { ...watch!.watch.native!, key: "c".repeat(64) } })), watch!.digest,
    "another key in the offer is another digest, so no one between them can put theirs in")
  assert.deepEqual(addon.servers[0]!.joined, [{ key: viewer.key, candidates: watch!.watch.native!.candidates, width: 640, height: 360 }])
  assert.equal(viewer.connected?.key, "a".repeat(64))
  assert.deepEqual(viewer.connected?.candidates, nativeCandidates(40_000))
  assert.deepEqual(viewer.connected && [viewer.connected.width, viewer.connected.height], [640, 360], "the viewer asks for its window's box")

  viewer.frame({ data: Uint8Array.of(0, 0, 0, 1, 0x65), description, key: true, id: 1, ageMs: 5 })
  viewer.frame({ data: Uint8Array.of(0, 0, 0, 1, 0x41), key: false, id: 2 })
  const packets = await reading
  assert.deepEqual(packets.map((packet) => packet.kind), ["key", "delta"])
  assert.deepEqual(packets[0]!.kind === "key" && [...packets[0]!.description], [...description])
  assert.deepEqual([packets[0]!.width, packets[0]!.height, packets[0]!.sequence], [64, 36, 1])
  assert.ok(Math.abs(Date.now() - 5 - packets[0]!.capturedAt) < 1_000, "captured when the device did, by the viewer's clock")
  assert.equal(streams[0]!.length, 1, "the stream carried the answer and nothing else")

  await screens.input(served, display, key, [{ t: "move", x: 0.5, y: 0.5 }])
  assert.deepEqual(viewer.inputs, [[{ t: "move", x: 0.5, y: 0.5 }]])
  assert.deepEqual(gateway, [], "input went over UDP, not as a call through the link")

  const second = randomUUID()
  const joined = read(second, (got) => got.length > 0, 2_000, { width: 640, height: 360 })
  assert.ok(await until(() => viewer.keyFrames > 0), "a window that joins late asks the device for a key frame")
  viewer.frame({ data: Uint8Array.of(0, 0, 0, 1, 0x65), description, key: true, id: 3 })
  assert.equal((await joined)[0]?.kind, "key")
  await screens.read(served, display, key, first, { width: 1280, height: 720 })
  assert.ok(await until(() => viewer.sizes.some(([w, h]) => w === 1280 && h === 720)), "a larger window resizes the device's encode")

  // The device's server says its viewer stopped answering: the watch ends, and the window watches again.
  addon.servers[0]!.events({ kind: "ended", id: 1, why: "no answer" })
  assert.ok(await until(() => addon.viewers.length === 2 && Boolean(addon.viewers[1]!.connected)), "a new watch with a new viewer")
  assert.ok(viewer.closed, "the old viewer closed")

  screens.leave(served, display, first)
  screens.leave(served, display, second)
  assert.ok(await until(() => addon.viewers[1]!.closed && addon.servers.every((server) => server.closed)), "the last window to leave closes both ends")
  close()
})

test("a device without mako-screen streams as before, and the viewer's addon is closed", async () => {
  const addon = standIn()
  const { read, asked, close } = world({ viewer: () => addon.screens })
  push = undefined
  const reading = read(randomUUID(), (packets) => packets.length >= 1, 4_000)
  assert.ok(await until(() => Boolean(push)), "the device captured the old way")
  push!({ kind: "key", width: 64, height: 36, sequence: 1, capturedAt: Date.now(), data: Uint8Array.of(1), description })
  assert.equal((await reading)[0]?.kind, "key")
  assert.equal(asked[0]!.watch.native !== undefined, reachable, "the offer went with the watch")
  assert.ok(addon.viewers.every((viewer) => viewer.closed && !viewer.connected))
  close()
})

test("a native view that shows nothing gives way to the stream through the link", { skip: !reachable && "no network address to offer" }, async () => {
  const addon = standIn()
  const { read, asked, close } = world({ served: () => addon.screens, viewer: () => addon.screens })
  push = undefined
  const viewer = randomUUID()
  // The window keeps reading as it would; the device's addon never delivers a frame.
  const reading = read(viewer, (packets) => packets.length >= 1, 9_000)
  assert.ok(await until(() => asked.length >= 2, 8_000), "watched again")
  assert.equal(asked[1]!.watch.native, undefined, "the second watch offers no native view")
  assert.ok(await until(() => Boolean(push)), "and the device captures the old way")
  push!({ kind: "key", width: 64, height: 36, sequence: 1, capturedAt: Date.now(), data: Uint8Array.of(1), description })
  assert.equal((await reading)[0]?.kind, "key")
  assert.ok(addon.viewers[0]!.closed)
  close()
})

test("a Mac update finds rustup even when Finder leaves Cargo off PATH", { skip: process.platform !== "darwin" }, () => {
  const home = mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR || tmpdir(), "screen-build-"))
  try {
    const script = join(home, "scripts/build-screen-native.mjs")
    const bin = join(home, ".cargo/bin")
    mkdirSync(bin, { recursive: true })
    mkdirSync(join(home, "scripts"))
    mkdirSync(join(home, "native/screen"), { recursive: true })
    writeFileSync(join(home, "native/screen/Cargo.toml"), "[workspace]")
    copyFileSync(new URL("./build-screen-native.mjs", import.meta.url), script)
    writeFileSync(join(bin, "cargo"), `#!/bin/sh
set -eu
[ "$1" != --version ] || exit 0
[ "$1" = build ]
mkdir -p "$CARGO_TARGET_DIR/addon"
printf addon > "$CARGO_TARGET_DIR/addon/libmako_screen_node.dylib"
`, { mode: 0o755 })
    execFileSync(process.execPath, [script, "--addon", "--if-fresh", "--require"], { env: { HOME: home, PATH: "/usr/bin:/bin" } })
    assert.equal(readFileSync(join(home, "build/mako-screen.node"), "utf8"), "addon")
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

const built = nativeScreensPath()
test("the real addon: its test pattern reaches the window as H.264 over UDP", { skip: (!built && "build/mako-screen.node isn't built (npm run build:screen-native)") || (!reachable && "no network address to offer") }, async () => {
  const real = nativeScreensLoader()()
  assert.ok(real, "the addon loads")
  // The device shares its test pattern instead of its display: nothing on this screen is read.
  const pattern: NativeScreens = { server: (options, events) => real.server({ ...options, source: "pattern" }, events), viewer: (frames, ended) => real.viewer(frames, ended) }
  const { screens, key, read, close } = world({ served: () => pattern, viewer: () => real })
  const started = Date.now()
  const packets = await read(randomUUID(), (got) => got.filter((packet) => packet.kind === "delta").length >= 10, 8_000)
  const keyed = packets.find((packet) => packet.kind === "key")
  assert.ok(keyed?.kind === "key", "a key frame arrived")
  assert.equal(keyed.description[0], 1, "with an avcC record")
  assert.deepEqual([keyed.width, keyed.height], [640, 360])
  assert.ok(packets.filter((packet) => packet.kind === "delta").length >= 10, "and the pattern's frames after it")
  // A frame is length-prefixed NAL units: the first length fits in what follows.
  const view = new DataView(keyed.data.buffer, keyed.data.byteOffset, keyed.data.byteLength)
  assert.ok(view.getUint32(0) + 4 <= keyed.data.byteLength)
  console.log(`[screen-native] ${packets.length} frames in ${Date.now() - started} ms, the first key frame ${keyed.data.byteLength} bytes`)
  await screens.input(served, display, key, [{ t: "move", x: 0.25, y: 0.75 }])
  close()
})
