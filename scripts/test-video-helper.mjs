// The Linux video helper (native/video-linux/mako-video.c) through its Node side (`video-helper.ts`) and
// `BrowserVideo`, on an Xvfb screen. Linux with the helper's build dependencies, Xvfb and FFmpeg (whose decoder
// checks the stream; nothing ships it); scripts/test-video-helper.sh runs it in a container from a Mac.
//
//   1. A display: a key frame with its avcC first, then a unit for each change at the asked rate, every one decodable.
//   2. A still screen sends nothing and the helper uses no CPU; a viewer asking again gets a key frame of it.
//   3. A smaller box gives a key frame at that size.
//   4. A window covered by another: its own pixels, never the cover's; its end ends the video.
//   5. Pictures in (a JPEG, raw RGB): one unit each.
//   6. A recording's composed pictures (native/video-composite/composite.h): `features` names the version; `draw` mode
//      writes a JPEG's page, decoded as sharp decodes it, with a sprite blended at its place; sprites, pictures and
//      "again" are taken in order; a picture naming a sprite let go ends the helper, saying why. Encoded, the again
//      is a unit at its own time and no key frame.
// CI starts this with Node directly, past the .npmrc that loads the guard into what npm starts: it seals itself first.
import "./lib/harness-launch-guard.mjs?seal-only"
import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { BrowserVideo } from "../packages/control-runtime/dist/browser.js"
import { VideoHelper, helperCapture } from "../packages/control-runtime/dist/desktop.js"
import { decodeControlVideo } from "../packages/control-runtime/dist/contracts/control-video.js"
import { againBody, composedPictureBody, helperCommandHeader, releaseBody, spriteBody } from "../packages/control-runtime/dist/video-helper-composite.js"
import sharp from "sharp"

const repo = resolve(fileURLToPath(import.meta.url), "../..")
const wait = (ms) => new Promise((done) => setTimeout(done, ms))
async function until(read, check, what, ms = 10_000) {
  for (const deadline = Date.now() + ms; ; await wait(25)) {
    const value = read()
    if (check(value)) return value
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`)
  }
}
const helper = "/tmp/mako-video"
const composite = join(repo, "native/video-composite")
const libraries = execFileSync("pkg-config", ["--cflags", "--libs", "x11", "xext", "xdamage", "xfixes", "xcomposite", "openh264", "libturbojpeg"]).toString().trim().split(/\s+/)
execFileSync("gcc", ["-O2", "-Wall", "-Werror", "-o", helper, join(repo, "native/video-linux/mako-video.c"), join(composite, "composite.c"), join(composite, "scale.c"), `-I${composite}`, ...libraries, "-lyuv", "-lm"])
execFileSync("gcc", ["-O2", "-o", "/tmp/xanim", join(repo, "scripts/fixtures/xanim.c"), "-lX11"])
process.env.DISPLAY = ":98"
const children = [spawn("Xvfb", [":98", "-screen", "0", "1280x800x24", "-nolisten", "tcp"], { stdio: "ignore" })]
await wait(800)
async function app(...args) {
  const child = spawn("/tmp/xanim", args, { stdio: ["ignore", "pipe", "ignore"] })
  children.push(child)
  const id = Number(await new Promise((done) => child.stdout.once("data", (data) => done(data.toString().trim()))))
  return { child, id }
}
/** The helper's CPU seconds, from /proc. */
function helperCpu() {
  let ticks = 0
  for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    try {
      if (!readFileSync(`/proc/${pid}/cmdline`, "utf8").startsWith(helper)) continue
      const fields = readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1].split(" ")
      ticks += Number(fields[11]) + Number(fields[12])
    } catch {}
  }
  return ticks / 100
}
/** The units as Annex B, decoded by FFmpeg: the frame count, and the last frame's RGB at a point. */
function decode(packets, at) {
  const parts = []
  for (const packet of packets) {
    if (packet.kind === "key") {
      const d = packet.description, sps = d[6] << 8 | d[7], pps = d[9 + sps] << 8 | d[10 + sps]
      parts.push(Buffer.from([0, 0, 0, 1]), d.subarray(8, 8 + sps), Buffer.from([0, 0, 0, 1]), d.subarray(11 + sps, 11 + sps + pps))
    }
    for (let i = 0; i < packet.data.length;) {
      const length = (packet.data[i] << 24 | packet.data[i + 1] << 16 | packet.data[i + 2] << 8 | packet.data[i + 3]) >>> 0
      parts.push(Buffer.from([0, 0, 0, 1]), packet.data.subarray(i + 4, i + 4 + length))
      i += 4 + length
    }
  }
  writeFileSync("/tmp/check.h264", Buffer.concat(parts))
  const frames = Number(execFileSync("ffprobe", ["-v", "error", "-count_frames", "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", "/tmp/check.h264"], { encoding: "utf8" }).trim())
  const last = packets.at(-1)
  const rgb = execFileSync("ffmpeg", ["-v", "error", "-i", "/tmp/check.h264", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], { maxBuffer: 1 << 30 })
  const frame = rgb.subarray(rgb.length - last.width * last.height * 3)
  const offset = ((at?.[1] ?? 0) * last.width + (at?.[0] ?? 0)) * 3
  return { frames, pixel: [...frame.subarray(offset, offset + 3)], size: [last.width, last.height] }
}
const viewer = (box) => {
  const packets = []
  const state = { box, ended: undefined }
  return {
    packets,
    state,
    handle: { size: () => state.box, backlog: () => 0, send: (bytes) => packets.push(decodeControlVideo(bytes)), ended: (reason) => (state.ended = reason) },
  }
}

try {
  // 1.
  const moving = await app("30", "1280", "800")
  const display = new BrowserVideo({ encoded: helperCapture(helper, { kind: "display" }) }, { fps: 30 })
  const watcher = viewer(undefined)
  const leave = await display.join(watcher.handle)
  await until(() => watcher.packets, (sent) => sent.length > 0, "the first unit")
  assert.equal(watcher.packets[0].kind, "key")
  const before = watcher.packets.length
  await wait(2000)
  const rate = (watcher.packets.length - before) / 2
  assert.ok(rate >= 15 && rate <= 31, `units follow the screen's changes, at most 30 a second: ${rate}`)
  const decoded = decode(watcher.packets)
  assert.equal(decoded.frames, watcher.packets.length, "every unit decodes")
  assert.deepEqual(decoded.size, [1280, 800])
  console.log(`  display: ${rate} units/s at 1280x800, all ${decoded.frames} decode`)

  // 2.
  moving.child.kill("SIGKILL")
  await app("1", "1280", "800", "still")
  await wait(700)
  const stillFrom = watcher.packets.length
  const cpu0 = helperCpu()
  await wait(2000)
  const idleCpu = helperCpu() - cpu0
  assert.ok(watcher.packets.length - stillFrom <= 1, `a still screen sends nothing: ${watcher.packets.length - stillFrom} units in 2 s`)
  assert.ok(idleCpu <= 0.02, `the helper sleeps while nothing changes: ${idleCpu} CPU s in 2 s`)
  display.refresh(watcher.handle)
  await until(() => watcher.packets.slice(stillFrom), (sent) => sent.some((packet) => packet.kind === "key"), "a key frame of the still screen")
  console.log(`  still: 0 units, ${(idleCpu * 50).toFixed(1)}% CPU; a key frame when asked`)

  // 3.
  watcher.state.box = { width: 640, height: 400 }
  const resizedFrom = watcher.packets.length
  await display.resized()
  const small = await until(() => watcher.packets.slice(resizedFrom), (sent) => sent.some((packet) => packet.kind === "key"), "a key frame at the smaller box")
  assert.deepEqual([small.at(-1).width, small.at(-1).height], [640, 400])
  await leave()
  display.close()

  // 4.
  const target = await app("30", "640", "400")
  const windowVideo = new BrowserVideo({ encoded: helperCapture(helper, { kind: "window", windowId: target.id }) }, { fps: 30 })
  const windowWatcher = viewer(undefined)
  await windowVideo.join(windowWatcher.handle)
  await until(() => windowWatcher.packets, (sent) => sent.length > 0, "the window's first unit")
  await app("1", "400", "300", "red")
  await wait(1000)
  const covered = decode(windowWatcher.packets, [100, 200])
  assert.deepEqual(covered.size, [640, 400], "the window's own size")
  assert.notDeepEqual(covered.pixel.map((value) => value > 200), [true, false, false], `the covering window never shows: ${covered.pixel}`)
  target.child.kill("SIGKILL")
  await until(() => windowWatcher.state.ended, Boolean, "the window's end to end the video")
  assert.match(windowWatcher.state.ended, /window closed/)
  console.log(`  window: its own pixels under a cover (${covered.pixel}), its end ends the video`)

  // 5.
  const units = []
  let ended
  const frames = new VideoHelper(helper, { kind: "frames" }, { fps: 30 }, { unit: (packet) => units.push(packet), ended: (reason) => (ended = reason) })
  const jpeg = execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x240", "-frames:v", "1", "-f", "mjpeg", "pipe:1"])
  frames.picture("jpeg", 7, 1234.5, jpeg)
  await until(() => units, (sent) => sent.length === 1, "a unit for the JPEG")
  assert.deepEqual([units[0].kind, units[0].sequence, units[0].capturedAt, units[0].width, units[0].height], ["key", 7, 1234.5, 320, 240])
  frames.picture("rgb", 8, 1240, Buffer.alloc(100 * 50 * 3, 128), { width: 100, height: 50 })
  await until(() => units, (sent) => sent.length === 2, "a unit for the raw picture")
  assert.deepEqual([units[1].kind, units[1].width, units[1].height], ["key", 100, 50], "a new size starts with a key frame")
  frames.close()
  assert.equal(ended, undefined)

  // 6.
  const features = JSON.parse(execFileSync(helper, ["features"], { encoding: "utf8" }).trim())
  assert.equal(features.composite, 1, "features names the composite version")
  // scale.c reduces exactly as sharp does on arm64 and x86-64 (scripts/test-video-composite-scale.mjs); elsewhere the host does.
  assert.equal(features.reduce, ["arm64", "x64"].includes(process.arch) ? 1 : 0, "features says reduce only where it is exact")
  const [pageWidth, pageHeight] = [64, 48]
  const page = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${pageWidth}" height="${pageHeight}">
    <defs><linearGradient id="g"><stop offset="0" stop-color="#1e6bd6"/><stop offset="1" stop-color="#f0c419"/></linearGradient></defs>
    <rect width="100%" height="100%" fill="url(#g)"/><circle cx="40" cy="20" r="12" fill="#c0392b"/><rect x="6" y="30" width="20" height="9" fill="#2c3e50"/>
  </svg>`)).jpeg({ quality: 80 }).toBuffer()
  // sharp's decode is the page's reference: the helper decodes with the same library's accurate DCT.
  const reference = await sharp(page).removeAlpha().raw().toBuffer()
  // A 5×3 sprite of premultiplied R,G,B,A: opaque, half covered and clear pixels.
  const [spriteWidth, spriteHeight] = [5, 3]
  const sprite = Buffer.alloc(spriteWidth * spriteHeight * 4)
  for (let index = 0; index < spriteWidth * spriteHeight; index++) {
    const alpha = [255, 128, 0, 200, 64][index % 5]
    sprite.set([Math.round(250 * alpha / 255), Math.round(20 * alpha / 255), Math.round(90 * alpha / 255), alpha], index * 4)
  }
  /** The page with the sprite over it at each place, clipped: premultiplied over opaque, rounded to the nearest level. */
  const expected = (...places) => {
    const picture = Buffer.from(reference)
    for (const [left, top] of places) {
      for (let y = 0; y < spriteHeight; y++)
        for (let x = 0; x < spriteWidth; x++) {
          const [px, py] = [left + x, top + y]
          if (px < 0 || py < 0 || px >= pageWidth || py >= pageHeight) continue
          const source = (y * spriteWidth + x) * 4, keep = 255 - sprite[source + 3]
          for (let c = 0; c < 3; c++) {
            const at = (py * pageWidth + px) * 3 + c
            picture[at] = sprite[source + c] + Math.floor((picture[at] * keep + 127) / 255)
          }
        }
    }
    return picture
  }
  const drawer = spawn(helper, ["draw"], { stdio: ["pipe", "pipe", "pipe"] })
  let drawnBytes = Buffer.alloc(0)
  let said = ""
  drawer.stderr.on("data", (chunk) => (said += chunk))
  drawer.stdout.on("data", (chunk) => (drawnBytes = Buffer.concat([drawnBytes, chunk])))
  const exited = new Promise((done) => drawer.once("close", done))
  const send = (type, body) => drawer.stdin.write(Buffer.concat([helperCommandHeader(type, body.length), body]))
  const pictures = () => {
    const list = []
    for (let at = 0; at + 4 <= drawnBytes.length && at + 4 + drawnBytes.readUInt32BE(at) <= drawnBytes.length; at += 4 + drawnBytes.readUInt32BE(at)) {
      const length = drawnBytes.readUInt32BE(at)
      list.push({ width: drawnBytes.readUInt16BE(at + 4), height: drawnBytes.readUInt16BE(at + 6), sequence: drawnBytes.readUInt32BE(at + 8), rgb: drawnBytes.subarray(at + 12, at + 4 + length) })
    }
    return list
  }
  const layout = (sprites, jpeg) => ({ width: pageWidth, height: pageHeight, background: { r: 9, g: 9, b: 11 }, canvas: { width: pageWidth, height: pageHeight, left: 0, top: 0 }, sprites, jpeg })
  send("S", spriteBody(7, spriteWidth, spriteHeight, sprite))
  send("F", composedPictureBody(1, 100, layout([{ id: 7, left: 21, top: 13 }, { id: 7, left: -2, top: pageHeight - 2 }], page)))
  send("X", releaseBody(7))
  // The last page again, with no JPEG and no sprite: the sprite let go is gone, the page kept.
  send("F", composedPictureBody(2, 133, layout([])))
  send("F", againBody(3, 166))
  const drawn = await until(pictures, (list) => list.length === 3, "three drawn pictures")
  assert.deepEqual(drawn.map((picture) => [picture.width, picture.height, picture.sequence]), [[64, 48, 1], [64, 48, 2], [64, 48, 3]])
  const differences = (a, b) => a.reduce((count, value, index) => count + (value !== b[index] ? 1 : 0), 0)
  const placed = expected([21, 13], [-2, pageHeight - 2])
  assert.ok(differences(placed, reference) > 20, "the expected picture shows both sprites")
  assert.equal(differences(drawn[0].rgb, placed), 0, "the sprite blended at its places, one clipped, over the page as sharp decodes it")
  assert.equal(differences(drawn[1].rgb, reference), 0, "a picture without a JPEG composes the last page, and a released sprite is gone")
  assert.ok(drawn[2].rgb.equals(drawn[1].rgb), "again is the last picture at its new sequence")
  // A picture that names a sprite it wasn't given (released) ends the helper, and says why.
  send("F", composedPictureBody(4, 200, layout([{ id: 7, left: 0, top: 0 }])))
  await exited
  assert.match(said, /^ended: A composed picture named a sprite/m)
  assert.equal(pictures().length, 3)

  const encodedUnits = []
  let encodedEnded
  const encoding = new VideoHelper(helper, { kind: "frames" }, { fps: 30 }, { unit: (packet) => encodedUnits.push(packet), ended: (reason) => (encodedEnded = reason) })
  encoding.instruct("S", spriteBody(9, spriteWidth, spriteHeight, sprite))
  encoding.send(composedPictureBody(11, 500, layout([{ id: 9, left: 30, top: 30 }], page)), () => {})
  encoding.send(againBody(12, 533), () => {})
  encoding.instruct("X", releaseBody(9))
  await until(() => encodedUnits, (sent) => sent.length === 2, "a unit for the composed picture and one for its again")
  assert.deepEqual(encodedUnits.map((unit) => [unit.kind, unit.sequence, unit.capturedAt, unit.width, unit.height]), [["key", 11, 500, 64, 48], ["delta", 12, 533, 64, 48]])
  encoding.key()
  await until(() => encodedUnits, (sent) => sent.length === 3, "a key frame of the kept picture")
  assert.deepEqual([encodedUnits[2].kind, encodedUnits[2].sequence], ["key", 12])
  encoding.close()
  assert.equal(encodedEnded, undefined)
  console.log("  composite: features 1; draw composes a sprite over a JPEG exactly; S, X, F3 and F4 in order; again encodes as a delta")
  console.log("video helper passed")
} finally {
  for (const child of children.reverse()) child.kill("SIGKILL")
}
process.exit(0)
