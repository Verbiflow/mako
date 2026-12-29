// A recording's pictures composed by the video helper: the host hands it the screencast JPEG, registers each sprite
// once, and sends only where they go; a helper that can't compose gets rendered pictures, as before. And the helper's
// composed pictures look like the TypeScript renderer's (scripts/prove-recording-composite.ts measures this on real
// screencast frames).
//
// Runs against the real helper (node scripts/build-video-helper.mjs), through a shim that records what the host sends.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import sharp from "sharp"
import { ControlRecording } from "../packages/control-runtime/src/control-recording.js"
import { readMp4 } from "../packages/control-runtime/src/mp4.js"
import { HelperSprites, premultiply } from "../packages/control-runtime/src/recording-encoder-process.js"
import { RECORDING_BACKGROUND, RecordingRenderer, type RecordingOverlay } from "../packages/control-runtime/src/recording-render.js"
import { composedPictureBody, helperCommandHeader, helperComposition, helperDraws, spriteBody, releaseBody } from "../packages/control-runtime/src/video-helper-composite.js"
import { videoHelperExecutable } from "../packages/control-runtime/src/video-helper.js"

const helper = videoHelperExecutable()
const composition = helper && process.platform !== "win32" ? await helperComposition(helper) : undefined
if (!helper || !composition) {
  console.log("Recording composite: skipped, no composing video helper here (node scripts/build-video-helper.mjs)")
  process.exit(0)
}
const root = await mkdtemp(join(tmpdir(), "mako-recording-composite-"))

/** A shim in front of the real helper that copies what the host writes to `log`; `features` fails when `old`. */
async function shim(name: string, log: string, old: boolean | "browser-only") {
  const path = join(root, `${name}-mako-video`)
  const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`
  await writeFile(path, `#!/bin/sh
if [ "$1" = features ]; then
  echo probe >> ${quote(log + ".features")}
  ${old === "browser-only" ? `echo '{"composite":1,"reduce":1}'; exit 0` : old ? 'echo "usage: mako-video display|window <id>|frames" >&2; exit 64' : `exec ${quote(helper!)} features`}
fi
tee ${quote(log)} | ${quote(helper!)} "$@"
`, { mode: 0o700 })
  return path
}

interface Command {
  type: string
  body: Buffer
}
function commands(bytes: Buffer) {
  const list: Command[] = []
  for (let at = 0; at + 5 <= bytes.length; ) {
    const length = bytes.readUInt32BE(at + 1)
    list.push({ type: String.fromCharCode(bytes[at]!), body: bytes.subarray(at + 5, at + 5 + length) })
    at += 5 + length
  }
  return list
}

const page = async (width: number, height: number, hue: number) =>
  sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect width="100%" height="100%" fill="hsl(${hue},40%,92%)"/>
    <rect x="${width / 10}" y="${height / 8}" width="${width / 3}" height="${height / 4}" fill="hsl(${hue + 120},70%,45%)"/>
    <text x="${width / 10}" y="${height * 0.6}" font-family="sans-serif" font-size="${Math.round(height / 18)}" fill="#202020">Settings · Profile · field ${hue}</text>
    ${Array.from({ length: 24 }, (_, index) => `<line x1="${width / 2}" y1="${index * (height / 24)}" x2="${width}" y2="${index * (height / 24) + 20}" stroke="#333"/>`).join("")}
  </svg>`))
    .jpeg({ quality: 90 })
    .toBuffer()

/** Records a short browser recording through a shim, with a click and typed keys, and returns what the host sent. */
async function record(name: string, old: boolean) {
  const log = join(root, `${name}.bin`)
  const previous = process.env.MAKO_VIDEO_HELPER
  process.env.MAKO_VIDEO_HELPER = await shim(name, log, old)
  try {
    const directory = join(root, name)
    const target = { kind: "page" as const, browser: "fixture", tab: "tab", generation: "one", lease: "lease" }
    // SVG text rasterization alone took 9.5 seconds on a loaded Mac. Prepare both source pictures before
    // starting the recording clock so this checks the encoder and its transport.
    const first = await page(960, 600, 30)
    const second = await page(960, 600, 200)
    const recording = await ControlRecording.create(target, { directory, maxDurationMs: 10_000 }, async () => {})
    assert.equal(await readFile(log + ".features", "utf8"), "probe\n", "capabilities are known before capture starts")
    await recording.frame(first, 960, 600)
    await delay(60)
    recording.pointer({ x: 200, y: 160, pressed: false })
    await delay(120)
    recording.pointer({ x: 480, y: 300, pressed: true })
    recording.pointer({ x: 480, y: 300, pressed: false })
    await recording.frame(second, 960, 600)
    recording.key({ text: "Atlas" })
    await delay(400)
    await recording.stop()
    const result = await recording.settled()
    assert.equal(result.status, "finished", result.error)
    const video = await readMp4(result.video!)
    assert.ok(video?.packets.length, "the recording is a playable video")
    assert.equal(video.width, 960)
    if (!old) await copyFile(result.video!, join(root, "moving.mp4"))
    return commands(await readFile(log))
  } finally {
    if (previous === undefined) delete process.env.MAKO_VIDEO_HELPER
    else process.env.MAKO_VIDEO_HELPER = previous
  }
}

{
  const sent = await record("composing", false)
  const pictures = sent.filter((command) => command.type === "F")
  assert.ok(pictures.length > 2)
  assert.ok(pictures.every((command) => command.body[0] === 3 || command.body[0] === 4), "a composing helper gets the JPEG and placements, never rendered pixels")
  // Each sprite is registered once while it's held, before any picture names it.
  const held = new Set<number>()
  for (const command of sent) {
    if (command.type === "S") {
      const id = command.body.readUInt32BE(0)
      assert.ok(!held.has(id), `sprite ${id} registered twice`)
      held.add(id)
    } else if (command.type === "X") held.delete(command.body.readUInt32BE(0))
    else if (command.type === "F" && command.body[0] === 3) {
      const count = command.body.readUInt16BE(28)
      for (let index = 0; index < count; index++) assert.ok(held.has(command.body.readUInt32BE(30 + index * 12)), "a picture names only held sprites")
    }
  }
  const named = pictures.filter((command) => command.body[0] === 3 && command.body.readUInt16BE(28) > 0)
  assert.ok(named.length, "the pointer is placed as a sprite")
  // The same JPEG goes once: later pictures of it say "the last page again".
  const jpegs = pictures.filter((command) => command.body[0] === 3).map((command) => command.body.readUInt32BE(30 + command.body.readUInt16BE(28) * 12))
  assert.equal(jpegs.filter((length) => length > 0).length, 2, "each screencast JPEG crosses once")
}

{
  const sent = await record("old", true)
  const pictures = sent.filter((command) => command.type === "F")
  assert.ok(pictures.length > 2)
  assert.ok(pictures.every((command) => command.body[0] === 1), "a helper without the capability gets rendered pictures")
  assert.ok(!sent.some((command) => command.type === "S" || command.type === "X"), "and no sprites")
}

// The previous Mac and Linux helpers know browser sprites, but only accept whole RGBA pictures over a video.
// At both versions a stationary pointer still needs a picture at every timestamp of the moving source.
if (process.platform === "darwin" || process.platform === "linux") {
  const previous = process.env.MAKO_VIDEO_HELPER
  const times: number[][] = []
  try {
    for (const sprites of [false, true]) {
      const name = sprites ? "overlay" : "sheets"
      const log = join(root, `${name}.bin`)
      process.env.MAKO_VIDEO_HELPER = await shim(name, log, sprites ? false : "browser-only")
      const target = { kind: "window" as const, pid: 42, window_id: 7 }
      const native = await ControlRecording.create(target, { directory: join(root, name), fps: 30, idle: "keep" }, async () => {
        await native.attachVideo(join(native.directory, "recording.mp4"))
      })
      await copyFile(join(root, "moving.mp4"), join(native.directory, "recording.mp4"))
      native.pointer({ x: 240, y: 100, pressed: true })
      await native.stop()
      const result = await native.settled()
      assert.equal(result.status, "finished", result.error)
      const sent = commands(await readFile(log))
      const pictures = sent.filter(({ type }) => type === "F")
      assert.ok(pictures.length > 2)
      assert.equal(sent.some(({ type }) => type === "S"), sprites)
      if (process.platform === "linux") {
        assert.equal(sent[0]?.type, "V", "the Linux decoder gets a base before its first overlay")
        assert.ok(sent.filter(({ type }) => type === "V").length > 1, "the source advances under the pointer")
      }
      assert.ok(pictures.every(({ body }) => sprites ? body[0] === 3 && body.length < 256 : body[0] === 2))
      const video = await readMp4(result.video!)
      assert.equal(video?.packets.length, pictures.length)
      times.push(video!.packets.map((packet) => packet.timestamp))
    }
    assert.deepEqual(times[1], times[0], "the overlay kept the same source clock")
  } finally {
    if (previous === undefined) delete process.env.MAKO_VIDEO_HELPER
    else process.env.MAKO_VIDEO_HELPER = previous
  }
}

// Pixels: the helper's composed picture against the TypeScript renderer's, at the video's size, smaller and larger.
{
  const renderer = new RecordingRenderer()
  const child = spawn(helper, ["draw", "--fps", "60"], { stdio: ["pipe", "pipe", "inherit"] })
  let buffer = Buffer.alloc(0)
  const waiting: ((picture: Buffer) => void)[] = []
  child.stdout.on("data", (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk])
    while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32BE(0)) {
      const picture = buffer.subarray(12, 4 + buffer.readUInt32BE(0))
      buffer = buffer.subarray(4 + buffer.readUInt32BE(0))
      waiting.shift()?.(picture)
    }
  })
  const send = (type: "F" | "S" | "X", body: Buffer) => {
    child.stdin.write(helperCommandHeader(type, body.length))
    child.stdin.write(body)
  }
  const sprites = new HelperSprites()
  const width = 960,
    height = 600
  let sequence = 0
  for (const [jpegWidth, jpegHeight] of [[960, 600], [1440, 900], [640, 400], [1920, 1200], [1280, 720], [961, 601]] as const) {
    const jpeg = await page(jpegWidth, jpegHeight, jpegWidth % 360)
    const frame = { width: jpegWidth, height: jpegHeight, viewportWidth: width, viewportHeight: height }
    const pose = (x: number, y: number, lean: number) => ({ x, y, opacity: 1, blur: 0, scale: 1, lean, stretch: 1.08, travel: 30, driftX: 0, driftY: 0 })
    const overlays: RecordingOverlay[] = [
      { pose: pose(300, 200, 12) },
      { pose: pose(480, 300, 0), press: { x: 480, y: 300, at: 0, pressed: true }, caption: "Atlas ⏎" },
    ]
    for (const [index, overlay] of overlays.entries()) {
      const at = 120 * index
      if (index === 1) overlay.zoom = { scale: 1.17, x: 440, y: 170 }
      const layout = await renderer.layout(frame, at, overlay, width, height)
      // A reduced picture goes to the helper only where it says it reduces exactly (arm64); elsewhere the host renders it.
      const reduced = jpegWidth > width
      assert.equal(helperDraws(composition, jpeg, frame, layout.canvas), !reduced || composition.reduce, `${jpegWidth}×${jpegHeight} goes where the helper's features say`)
      if (reduced && !composition.reduce) {
        console.log(`Recording composite: ${jpegWidth}×${jpegHeight} into ${width}×${height} is rendered by the host here; this helper doesn't declare reduce`)
        continue
      }
      const ids = sprites.place(layout, (id, sprite) => send("S", spriteBody(id, sprite.width, sprite.height, premultiply(sprite))), (id) => send("X", releaseBody(id)))
      const drawn = new Promise<Buffer>((resolve) => waiting.push(resolve))
      send("F", composedPictureBody(++sequence, at, { width, height, background: RECORDING_BACKGROUND, canvas: layout.canvas, sprites: ids, jpeg }))
      const native = await drawn
      const typescript = await renderer.render(jpeg, frame, at, overlay, width, height, "rgb")
      assert.equal(native.length, typescript.length)
      let max = 0,
        sum = 0
      for (let at = 0; at < native.length; at++) {
        const difference = Math.abs(native[at]! - typescript[at]!)
        max = Math.max(max, difference)
        sum += difference
      }
      // JPEG decoders round their inverse DCT a level or two apart, and the blend rounds where libvips truncates.
      assert.ok(max <= 6 && sum / native.length < 0.05, `${jpegWidth}×${jpegHeight}, overlay ${index}: max ${max}, mean ${(sum / native.length).toFixed(4)}`)
    }
  }
  child.stdin.end()
}

await rm(root, { recursive: true, force: true })
console.log("Recording composite: the helper composes the JPEG with sprites registered once; an old helper gets rendered pictures; both look the same")
