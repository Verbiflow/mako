import assert from "node:assert/strict"
import { mkdtemp, open, readFile, type FileHandle } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { setTimeout as delay } from "node:timers/promises"
import sharp from "sharp"
import { ControlRecording } from "../packages/control-runtime/src/control-recording.js"
import { readMp4 } from "../packages/control-runtime/src/mp4.js"
import { GLIDE_MAX_MS } from "../packages/control-runtime/src/recording-motion.js"

const directory = await mkdtemp(join(tmpdir(), "mako-recording-test-"))
const target = {
  kind: "page" as const,
  browser: "fixture",
  tab: "tab",
  generation: "one",
  lease: "lease",
}
let stops = 0
const recording = await ControlRecording.create(
  target,
  // Isolate page scaling from camera motion.
  { directory, maxDurationMs: 10_000, zoom: false },
  async () => {
    stops++
  }
)
const frame = async (color: string, width = 640, height = 480) =>
  (
    await sharp({
      create: { width, height, channels: 3, background: color },
    })
      .jpeg()
      .toBuffer()
  )
// The second frame's line in the timeline is written slowly, as a loaded runner writes it: the frame is the scene from
// the time it came, and the video shows it from then, not from when its line was written. Shown from then, it
// reached the video more than 40 ms late on a Linux runner (gate 23, 2026-12-09), and "New source pixels reach the video"
// failed one run in 80.
const handle = await open(join(directory, "probe"), "w")
// Every FileHandle shares this prototype, the recording's journal too.
const fileHandle: FileHandle = Object.getPrototypeOf(handle)
await handle.close()
const journalWrite = fileHandle.writeFile
let slowWrites = false
fileHandle.writeFile = async function (this: FileHandle, ...args: Parameters<FileHandle["writeFile"]>) {
  if (slowWrites) {
    // The new viewport is already visible when the journal stalls. This is still the same output pixel.
    recording.pointer({ x: 50, y: 50, pressed: false })
    await delay(200)
  }
  return journalWrite.apply(this, args)
}
await recording.frame(await frame("#3a2828", 480, 300), 1600, 1000)
await delay(80)
recording.pointer({ x: 100, y: 100, pressed: true })
await delay(80)
slowWrites = true
// A transient half-size viewport must not reinterpret an input from the previous picture.
await recording.frame(await frame("#283a28", 1600, 1000), 800, 500)
slowWrites = false
await delay(80)
recording.pointer({ x: 130, y: 90, pressed: false })
await delay(80)
assert.equal((await recording.stop()).status, "finalizing")
await recording.stop()
const result = await recording.settled()
assert.equal(result.status, "finished", result.error)
assert.equal(stops, 1, "stop is idempotent")
assert.ok(result.video)
assert.equal(result.frames, 2)
// Read back by the MP4 reader recordings check themselves with (no FFmpeg).
const video = await readMp4(result.video!)
assert.ok(video, "the recording is a readable MP4")
assert.match(video.codec ?? "", /^avc1\./, "H.264")
assert.equal(result.frameRate?.requestedFps, 60, "Browser recording targets 60 fps")
assert.equal(video.width, 1600)
assert.equal(video.height, 1000)
assert.ok(video.packets[0]?.key, "it starts at a key frame")
assert.ok(video.packets.every((packet, index) => index === 0 || packet.timestamp >= video.packets[index - 1]!.timestamp), "no reordered frames")
assert.ok(video.duration > 0.25)
const timeline = JSON.parse(await readFile(result.timeline!, "utf8"))
assert.equal(timeline.videoEncoding.codec, "h264")
assert.match(timeline.videoEncoding.encoder, process.platform === "darwin" ? /VideoToolbox/ : /OpenH264/)
assert.ok(
  Math.abs(video.duration - result.durationMs / 1000) < 0.05,
  "video duration preserves capture intervals within frame rounding"
)
assert.deepEqual(timeline.target, target)
assert.deepEqual(result.dimensions, { width: 1600, height: 1000 })
assert.deepEqual(timeline.frames.map((f: {width:number;height:number;viewportWidth:number;viewportHeight:number}) => [f.width,f.height,f.viewportWidth,f.viewportHeight]), [[480,300,1600,1000],[1600,1000,800,500]])
assert.equal(timeline.pointer.length, 3)
// Inspect decoded video, not just the event journal. Pointer coordinates are in
// the reported viewport even when the first JPEG has fewer pixels. The pointer
// glides into each target and lands as input does; before its glide there is none.
const snapshot = async (at: number) => {
  const { stdout } = await promisify(execFile)("ffmpeg", [
    "-v", "error", "-i", result.video!, "-vf", "fps=60", "-ss", String(at / 1000),
    "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1",
  ], { encoding: "buffer", maxBuffer: 8 * 1024 * 1024 })
  assert.equal(stdout.length, 1600 * 1000 * 3)
  return stdout
}
const hasCursor = (pixels: Buffer, x: number, y: number) => {
  let bright = 0
  for (let row = y - 5; row < y + 30; row++)
    for (let column = x - 6; column < x + 25; column++) {
      const offset = (row * 1600 + column) * 3
      if (pixels[offset]! > 180 && pixels[offset + 1]! > 180 && pixels[offset + 2]! > 180) bright++
    }
  return bright > 10
}
assert.equal(hasCursor(await snapshot(Math.max(0, timeline.pointer[0].at - GLIDE_MAX_MS - 40)), 100, 100), false)
const firstPointer = await snapshot(timeline.pointer[0].at + 40)
assert.equal(hasCursor(firstPointer, 100, 100), true, "Cursor uses viewport coordinates, not small JPEG coordinates")
assert.equal(hasCursor(firstPointer, 30, 30), false)
const movedPointer = await snapshot(timeline.pointer[2].at + 40)
assert.equal(hasCursor(movedPointer, 260, 180), true, "A new input uses its own viewport")
assert.equal(timeline.pointer[2].x, 130, "The dispatch journal keeps the original page coordinates")
assert.equal(hasCursor(movedPointer, 100, 100), false, "Cursor movement removes the old cursor")
const beforeChange = await snapshot(timeline.frames[1].at - 40)
const afterChange = await snapshot(timeline.frames[1].at + 40)
const resized = await snapshot(timeline.frames[1].at + 18)
assert.equal(hasCursor(resized, 100, 100), true, "The resting arrow stays at its original position across a resize")
assert.equal(hasCursor(resized, 200, 200), false)
const colorOffset = (500 * 1600 + 800) * 3
assert.ok(beforeChange[colorOffset]! > beforeChange[colorOffset + 1]!, "Future green pixels cannot replace the earlier red source")
assert.ok(afterChange[colorOffset + 1]! > afterChange[colorOffset]!, "New source pixels reach the video")
assert.ok(
  timeline.pointer.every(
    (point: { at: number }) => point.at <= timeline.durationMs
  )
)
const empty = await ControlRecording.create(
  target,
  { directory },
  async () => {}
)
await empty.stop("target closed")
const failure = await empty.settled()
assert.equal(failure.status, "failed")
assert.equal(failure.video, undefined)
console.log(
  JSON.stringify({
    passed: true,
    video: result.video,
    timeline: result.timeline,
    duration: video.duration,
  })
)

// A native stream must remain visible through the transparent cursor layer.
const nativeTarget = { kind: "window" as const, pid: 42, window_id: 7 }
const nativeRecording = await ControlRecording.create(
  nativeTarget,
  { directory },
  async () => {
    await nativeRecording.attachVideo(
      join(nativeRecording.directory, "recording.mp4")
    )
  }
)
await promisify(execFile)("ffmpeg", [
  "-v",
  "error",
  "-f",
  "lavfi",
  "-i",
  "color=c=0x304060:s=640x480:r=30:d=0.5",
  "-c:v",
  "libx264",
  "-pix_fmt",
  "yuv420p",
  join(nativeRecording.directory, "recording.mp4"),
])
const { mkdir, writeFile } = await import("node:fs/promises")
await mkdir(join(nativeRecording.directory, "turn-00001"))
await writeFile(
  join(nativeRecording.directory, "turn-00001", "action.json"),
  JSON.stringify({
    pointer_dispatches: [{ at_ms: 100, x: 0.5, y: 0.5, pressed: true }],
    click_point: { x: 1, y: 1 },
    result_error: false,
  })
)
await nativeRecording.stop()
const nativeReceipt = await nativeRecording.settled()
assert.equal(nativeReceipt.status, "finished", nativeReceipt.error)
const decoded = join(nativeRecording.directory, "decoded.png")
await promisify(execFile)("ffmpeg", [
  "-v",
  "error",
  "-ss",
  "0.2",
  "-i",
  nativeReceipt.video!,
  "-frames:v",
  "1",
  decoded,
])
const pixel = await sharp(decoded)
  .extract({ left: 10, top: 10, width: 1, height: 1 })
  .removeAlpha()
  .raw()
  .toBuffer()
assert.ok(
  Math.abs(pixel[0]! - 48) < 10 &&
    Math.abs(pixel[1]! - 64) < 10 &&
    Math.abs(pixel[2]! - 96) < 10,
  "native source pixels survive alpha overlay"
)
const nativeTimeline = JSON.parse(
  await readFile(nativeReceipt.timeline!, "utf8")
)
assert.equal(nativeTimeline.fps, 30, "Native output keeps the actual driver rate")
assert.deepEqual(
  nativeTimeline.pointer,
  [{ at: 100, x: 320, y: 240, pressed: true }],
  "only dispatch points enter native cursor overlay"
)
console.log(JSON.stringify({ nativeVideo: nativeReceipt.video, decoded }))

// A burst keeps only its latest queued frame, including when stop interrupts the timer.
// One burst: all three in the same tick. Awaited one by one, the second waited out the first's write, which on a loaded
// runner took past the 100 ms interval, so it had a slot of its own and three frames were kept.
const burst = [await frame("red"), await frame("green"), await frame("blue", 640, 478)] as const
const sampled = await ControlRecording.create(target, { directory, fps: 10 }, async () => {})
await Promise.all(burst.map((data) => sampled.frame(data, 640, 480)))
await sampled.stop()
const sampledResult = await sampled.settled()
assert.equal(sampledResult.status, "finished", sampledResult.error)
assert.equal(sampledResult.frames, 2)
assert.equal(sampledResult.sampledFrames, 1)
const sampledTimeline = JSON.parse(await readFile(sampledResult.timeline!, "utf8"))
assert.equal(sampledTimeline.frames.at(-1).height, 478, "Stop admits the latest source, not the older queued frame")
assert.equal(sampledTimeline.version, 4)
assert.ok(sampledTimeline.frames.every((entry: { file?: string }) => !entry.file), "Browser recording does not stage source files")
console.log("Recording sampling: bounded latest frame and final-frame flush passed")
