import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { BrowserVideo, type BrowserVideoViewer } from "@mako/control-runtime/browser"
import { VideoHelper, helperCapture, helperWindowSource, linuxDesktop, portalMonitor } from "@mako/control-runtime/desktop"
import { decodeControlVideo, type ControlVideoPacket } from "@mako/control-runtime/contracts"
import { writeFile } from "node:fs/promises"
import { pathToFileURL } from "node:url"
import { againBody, composedPictureBody, helperComposition, helperDraws, releaseBody, spriteBody } from "../packages/control-runtime/src/video-helper-composite.js"
import { HelperSprites } from "../packages/control-runtime/src/recording-encoder-process.js"
import { RECORDING_BACKGROUND, RecordingRenderer } from "../packages/control-runtime/src/recording-render.js"

/**
 * The video helper's Node side (`video-helper.ts`) against a fake that speaks its protocol (the real helpers have
 * their own checks: scripts/test-video-helper.mjs on Linux, scripts/test-video-helper-mac.mjs on a Mac): its
 * arguments, length-prefixed units in, framed commands out, its "ended:" line as the reason, and a capture that opens
 * on its first unit or refuses when the helper can't capture.
 */
const root = await mkdtemp(join(tmpdir(), "mako-video-helper-"))
const log = join(root, "log.jsonl")
process.env.FAKE_VIDEO_LOG = log
const fake = resolve("scripts/fixtures/fake-video-helper.mjs")
/** One line of the fake's log: its arguments when it started, or a command it read. */
interface Logged {
  args?: string[]
  type?: string
  length?: number
  width?: number
  height?: number
  bitrate?: number
  format?: number
  sequence?: number
  capturedAt?: number
  id?: number
  ground?: number[]
  canvas?: number[]
  sprites?: number[][]
  jpeg?: number
}
/**
 * The lines the fake has finished writing. `appendFileSync` makes the file and then writes to it, so a read between the
 * two finds it empty, and one during a write finds its line part-way (gate on Linux, 2026-12-08: "Unexpected end of
 * JSON input"): only lines ended with their newline are read.
 */
const read = (): Logged[] => (existsSync(log) ? readFileSync(log, "utf8").split("\n").slice(0, -1).map((line): Logged => JSON.parse(line)) : [])
const until = async (check: () => boolean, what: string) => {
  for (const deadline = Date.now() + 5000; Date.now() < deadline; await delay(10)) if (check()) return
  assert.fail(`timed out waiting until ${what}`)
}

// Pictures: each goes in framed with its format, sequence and time, and comes back as the unit made of it.
const units: ControlVideoPacket[] = []
let ended: string | undefined
const frames = new VideoHelper(fake, { kind: "frames" }, { fps: 30, quality: 70, keyint: 30, content: "screen" }, { unit: (packet) => units.push(packet), ended: (reason) => (ended = reason) })
await until(() => read().length > 0, "the helper started")
assert.deepEqual(read()[0], { args: ["frames", "--fps", "30", "--keyint", "30", "--quality", "70", "--content", "screen"] })
let taken = false
frames.picture("rgb", 41, 1234.5, Buffer.alloc(2 * 2 * 3), { width: 2, height: 2 }, () => (taken = true))
assert.equal(frames.ready, false, "a picture on its way holds the next")
await until(() => units.length === 1, "the unit for the picture")
assert.ok(taken && frames.ready)
assert.deepEqual([units[0]!.kind, units[0]!.sequence, units[0]!.capturedAt], ["key", 41, 1234.5])
frames.rate(1_500_000)
frames.box({ width: 640, height: 360 })
frames.box(undefined)
await until(() => read().length >= 5, "the commands")
assert.deepEqual(read().slice(1), [
  { type: "F", length: 17 + 12, format: 1, sequence: 41, capturedAt: 1234.5 },
  { type: "R", length: 4, bitrate: 1_500_000 },
  { type: "B", length: 4, width: 640, height: 360 },
  { type: "B", length: 4, width: 0, height: 0 },
])
frames.close()
await delay(200)
assert.equal(ended, undefined, "closing isn't an ending")

// What a helper composes is asked of it, never assumed: one too old to know `features` composes nothing, and one that
// names another version of the composed picture is sent finished pictures too.
const said = async (name: string, features: string | undefined) => {
  const path = join(root, `${name}.mjs`)
  await writeFile(path, `${features === undefined ? "delete process.env.FAKE_VIDEO_FEATURES" : `process.env.FAKE_VIDEO_FEATURES = ${JSON.stringify(features)}`}\nawait import(${JSON.stringify(pathToFileURL(fake).href)})\n`)
  return path
}
assert.equal(await helperComposition(await said("old", undefined)), undefined, "a helper without `features` composes nothing")
assert.equal(await helperComposition(await said("other", "{\"composite\":2}")), undefined, "nor one of another version")
assert.equal(await helperComposition(await said("broken", "not json")), undefined, "nor one whose answer can't be read")
const composing = await said("composing", "{\"composite\":1}")
assert.deepEqual(await helperComposition(composing), { reduce: false }, "one that doesn't say `reduce` composes pictures at their size or larger")
assert.deepEqual(await helperComposition(await said("reducing", "{\"composite\":1,\"reduce\":1}")), { reduce: true })

// Which pictures a composing helper is given: JPEGs kept at their size or enlarged (zoom) everywhere, reduced ones only
// where it reduces exactly, and never a PNG or a JPEG sharp would shrink on load (by three or more).
{
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0])
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47])
  const video = { width: 1280, height: 800 }
  for (const reduce of [false, true]) {
    assert.equal(helperDraws({ reduce }, jpeg, video, video), true, "1:1")
    assert.equal(helperDraws({ reduce }, jpeg, video, { width: 1920, height: 1200 }), true, "enlarged, as zoom draws it")
    assert.equal(helperDraws({ reduce }, jpeg, { width: 1920, height: 1200 }, video), reduce, "reduced")
    assert.equal(helperDraws({ reduce }, jpeg, { width: 3840, height: 2400 }, video), false, "shrunk on load")
    assert.equal(helperDraws({ reduce }, png, video, video), false, "not a JPEG")
  }
}

// Composed pictures: each sprite goes once, before the first picture that names it, and is named by id after; the
// sprites come in drawing order (the ripple under the pointer); past the budget the least recently drawn are released,
// never one the picture being sent needs.
{
  const start = read().length
  const helper = new VideoHelper(composing, { kind: "frames" }, { fps: 60 }, { unit: () => {}, ended: () => {} })
  const renderer = new RecordingRenderer()
  const sprites = new HelperSprites(60_000)
  const rest = { opacity: 1, blur: 0, scale: 1, lean: 0, stretch: 1, travel: 0, driftX: 0, driftY: 0 }
  const frame = { width: 640, height: 360 }
  const press = { at: 0, x: 200, y: 100, pressed: true }
  const timeline = [
    { at: 0, overlay: { pose: { ...rest, x: 200, y: 100 } } },
    { at: 40, overlay: { pose: { ...rest, x: 200, y: 100 }, press } },
    { at: 45, overlay: { pose: { ...rest, x: 200, y: 100 }, press } },
    { at: 600, overlay: { pose: { ...rest, x: 200, y: 100 }, caption: "Atlas" } },
    { at: 640, overlay: { pose: { ...rest, x: 220, y: 120, lean: 12, stretch: 1.1, travel: 30 }, zoom: { scale: 1.4, x: 220, y: 120 } } },
  ]
  const sent: { canvas: number[]; sprites: number[][] }[] = []
  for (const [index, { at, overlay }] of timeline.entries()) {
    const layout = await renderer.layout(frame, at, overlay, 640, 360)
    const ids = sprites.place(layout, (id, sprite) => helper.instruct("S", spriteBody(id, sprite.width, sprite.height, Buffer.alloc(sprite.width * sprite.height * 4))), (id) => helper.instruct("X", releaseBody(id)))
    sent.push({ canvas: [layout.canvas.width, layout.canvas.height, layout.canvas.left, layout.canvas.top], sprites: ids.map((item) => [item.id, item.left, item.top]) })
    await new Promise<void>((resolve, reject) =>
      helper.send(composedPictureBody(index + 1, at, { width: 640, height: 360, background: RECORDING_BACKGROUND, canvas: layout.canvas, sprites: ids, jpeg: index ? undefined : Buffer.from([0xff, 0xd8, 0xff, 0xd9]) }), (error) => (error ? reject(error) : resolve())))
  }
  await new Promise<void>((resolve, reject) => helper.send(againBody(9, 700), (error) => (error ? reject(error) : resolve())))
  await until(() => read().filter((entry, index) => index >= start && entry.type === "F").length === timeline.length + 1, "every composed picture")
  const log = read().slice(start).filter((entry) => !entry.args)
  // Each id is sent once, before any picture names it.
  const given = new Set<number>()
  for (const entry of log) {
    if (entry.type === "S") {
      assert.ok(!given.has(entry.id!), `sprite ${entry.id} is sent once`)
      given.add(entry.id!)
    }
    if (entry.type === "X") given.delete(entry.id!)
    for (const [id] of entry.sprites ?? []) assert.ok(given.has(id!), `sprite ${id} was given before a picture named it`)
  }
  const pictures = log.filter((entry) => entry.type === "F")
  assert.deepEqual(pictures.map((entry) => entry.format), [3, 3, 3, 3, 3, 4])
  assert.deepEqual(pictures.slice(0, -1).map((entry) => ({ canvas: entry.canvas, sprites: entry.sprites })), sent)
  assert.deepEqual(pictures.map((entry) => entry.jpeg), [4, 0, 0, 0, 0, undefined], "the page picture goes once; later pictures draw it again")
  assert.deepEqual(pictures[0]!.ground, [0x17, 0x16, 0x14])
  assert.equal(pictures[1]!.sprites!.length, 2, "a click draws its ripple and the pointer")
  assert.deepEqual(pictures[1]!.sprites![1], pictures[0]!.sprites![0], "the pointer over its ripple, the same sprite at the same place")
  assert.deepEqual(pictures[2]!.sprites!.map(([id]) => id), pictures[1]!.sprites!.map(([id]) => id), "a later ripple phase in the same sixteenth reuses its sprite")
  assert.ok(log.some((entry) => entry.type === "X"), "past its budget the helper is told to let old sprites go")
  assert.deepEqual(pictures[4]!.canvas!.slice(0, 2), [896, 504], "a zoom draws the page into a larger canvas")
  helper.close()
}

// A capture: open at its first unit, a key frame when asked, the box on resize; a helper that can't capture refuses.
const packets: ControlVideoPacket[] = []
const viewer: BrowserVideoViewer = { size: () => ({ width: 320, height: 200 }), backlog: () => 0, send: (bytes) => packets.push(decodeControlVideo(bytes)), ended: () => {} }
const video = new BrowserVideo({ encoded: helperCapture(fake, { kind: "window", windowId: 77 }) }, { fps: 30 })
const leave = await video.join(viewer)
assert.equal(packets[0]?.kind, "key")
// The helper starts at the viewer's box, and joining tells the open capture its viewers' box again (`BrowserVideo.join`),
// a command the fake may log before or after this reads: the start is the newest start, not the newest line.
const started = read().findLastIndex((entry) => entry.args)
assert.deepEqual(read()[started], { args: ["window", "77", "--fps", "30", "--box", "320x200"] })
await until(() => read().length > started + 1, "the viewers' box told to the open capture")
assert.deepEqual(read()[started + 1], { type: "B", length: 4, width: 320, height: 200 })
video.refresh(viewer)
await delay(1100)
video.refresh(viewer)
await until(() => read().some((entry) => entry.type === "K"), "a key frame asked of the helper")
await leave()
// The fake takes the window id 0 as one it can't capture.
await assert.rejects(new BrowserVideo({ encoded: helperCapture(fake, { kind: "window", windowId: 0 }) }).join(viewer), /That window is gone/)

// A portal capture: its source types and restore token file go to the helper as arguments.
const portal = new BrowserVideo({ encoded: helperCapture(fake, { kind: "portal", types: "monitor", restore: join(root, "portal", "token"), still: true, cursor: "embedded" }) }, { fps: 30 })
const leavePortal = await portal.join(viewer)
// The newest start line, not the newest line: joining tells the open capture its box again (`BrowserVideo.join`).
const portalStarted = read().findLastIndex((entry) => entry.args)
assert.deepEqual(read()[portalStarted], { args: ["portal", "--types", "monitor", "--restore", join(root, "portal", "token"), "--still", "screenshot", "--cursor", "embedded", "--fps", "30", "--box", "320x200"] })
await until(() => read().length > portalStarted + 1, "the viewers' box told to the open portal capture")
assert.deepEqual(read()[portalStarted + 1], { type: "B", length: 4, width: 320, height: 200 })
assert.ok(existsSync(join(root, "portal")), "the token's folder is made for the helper")
await leavePortal()

// Which desktop a Linux session is, from its environment, and how the helper shows a window on each.
assert.equal(linuxDesktop({ WAYLAND_DISPLAY: "wayland-0" }, "darwin"), undefined)
assert.equal(linuxDesktop({}, "linux"), undefined, "a server or a cloud machine's host has no desktop")
// A display alone is no person's desktop (xvfb-run, a container's Xvfb): a logged-in session names its type.
assert.equal(linuxDesktop({ DISPLAY: ":99" }, "linux"), undefined, "a bare display drives nothing")
assert.equal(linuxDesktop({ DISPLAY: ":0", XDG_SESSION_TYPE: "tty" }, "linux"), undefined, "a console session's display isn't one either")
assert.equal(linuxDesktop({ DISPLAY: ":0", MAKO_DESKTOP_CONTROL: "1" }, "linux")?.session, "x11", "startx's session opts in")
assert.equal(linuxDesktop({ DISPLAY: ":0", XDG_SESSION_TYPE: "x11", MAKO_SCREENLESS: "1" }, "linux"), undefined, "a screenless host drives no desktop")
const session = (env: NodeJS.ProcessEnv) => linuxDesktop({ XDG_SESSION_TYPE: env.WAYLAND_DISPLAY ? "wayland" : "x11", ...env }, "linux")
assert.deepEqual(session({ DISPLAY: ":0", XDG_CURRENT_DESKTOP: "XFCE" }), { session: "x11", compositor: "other", xwayland: false })
assert.deepEqual(session({ WAYLAND_DISPLAY: "wayland-0", DISPLAY: ":0", XDG_CURRENT_DESKTOP: "ubuntu:GNOME" }), { session: "wayland", compositor: "gnome", xwayland: true })
assert.deepEqual(session({ WAYLAND_DISPLAY: "wayland-0", XDG_CURRENT_DESKTOP: "KDE" }), { session: "wayland", compositor: "kde", xwayland: false })
assert.equal(session({ WAYLAND_DISPLAY: "wayland-1", SWAYSOCK: "/run/user/1000/sway-ipc.sock" })?.compositor, "wlroots")
assert.equal(session({ WAYLAND_DISPLAY: "wayland-1", XDG_CURRENT_DESKTOP: "Hyprland" })?.compositor, "wlroots")
if (process.platform === "linux") {
  const x11 = session({ DISPLAY: ":0" })
  const wayland = session({ WAYLAND_DISPLAY: "wayland-0", DISPLAY: ":0", XDG_CURRENT_DESKTOP: "GNOME" })
  assert.deepEqual(helperWindowSource(77, x11), { kind: "window", windowId: 77 })
  // On Wayland a driver's window id isn't an X window, even where XWayland runs: the person's shared monitor, its
  // token one per user, and a still screen's first frame from the Screenshot portal only on wlroots.
  assert.deepEqual(helperWindowSource(77, wayland), { kind: "portal", types: "monitor", restore: join(homedir(), ".local/state/mako/portal-monitor.token"), still: false })
  assert.equal(helperWindowSource(77, undefined), undefined, "no desktop, no helper capture")
} else {
  assert.deepEqual(helperWindowSource(77, undefined), { kind: "window", windowId: 77 })
}
const sway = session({ WAYLAND_DISPLAY: "wayland-1", SWAYSOCK: "/run/sway.sock" })!
assert.deepEqual(portalMonitor(sway, { XDG_STATE_HOME: "/state" }), { kind: "portal", types: "monitor", restore: join("/state", "mako", "portal-monitor.token"), still: true })
await rm(root, { recursive: true, force: true })
console.log("Video helper protocol: arguments, framed pictures and commands, units back, opening on the first unit, key asks, the helper's own reason for ending, portal arguments, the Linux desktop's capture route, and composed recording pictures negotiated with their sprites sent once passed")
