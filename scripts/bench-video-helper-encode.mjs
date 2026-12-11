// The video helper (mako-video) as an encoder, on macOS (VideoToolbox) or Linux (OpenH264), through its Node side
// (`VideoHelper`). `npm run build:control-runtime` and `node scripts/build-video-helper.mjs` first. One JSON line.
//
//   node scripts/bench-video-helper-encode.mjs '{"mode":"frames|frames-recording|window","width":1280,"height":800,"fps":60,"seconds":10,"scene":"moving|still","helper":"build/mako-video"}'
//
//   frames            JPEGs in, as live video gets a screencast's frames (`helperLiveEncoder`): a distinct picture
//                     each slot, submitted at `fps`; submit to unit time, the helper's own encode p50/p95.
//   frames-recording  Raw RGB in at a constant quality with a key frame a second, as a recording's worker submits it.
//   window            macOS only: ScreenCaptureKit on a window this script opens itself (scripts/fixtures/mac-anim.swift,
//                     `width`×`height` points) and VideoToolbox. Needs Screen Recording for the process running it;
//                     without it the result says so. Linux's window and display capture is bench-video-helper.mjs.
import { execFileSync, spawn } from "node:child_process"
import { mkdtemp, rm } from "node:fs/promises"
import { loadavg, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { setTimeout as wait } from "node:timers/promises"
import sharp from "sharp"
import { VideoHelper } from "../packages/control-runtime/dist/desktop.js"
import { liveVideoBitrate } from "../packages/control-runtime/dist/contracts/control-video.js"
import { sampleProcesses } from "./lib/bench-media-processes.mjs"

const config = JSON.parse(process.argv[2])
const { mode, width, height, fps = 30, seconds = 10, scene = "moving" } = config
const repo = resolve(fileURLToPath(import.meta.url), "../..")
const helper = resolve(repo, config.helper ?? "build/mako-video")
const scratch = await mkdtemp(join(process.env.MAKO_BENCH_SCRATCH ?? tmpdir(), "mako-bench-helper-"))
const round = (value, places = 1) => (value === undefined || value === null || Number.isNaN(value) ? null : Math.round(value * 10 ** places) / 10 ** places)
const spread = (values) => {
  const sorted = [...values].sort((a, b) => a - b)
  const at = (p) => (sorted.length ? round(sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]) : null)
  return { p50: at(0.5), p95: at(0.95), max: sorted.length ? round(sorted.at(-1)) : null }
}
const machine = { platform: process.platform, arch: process.arch, loadAverageAtStart: loadavg().map((v) => round(v, 2)) }

let stderr = ""
const units = []
const children = []
let ended
const events = { unit: (packet) => units.push({ packet, at: performance.now() }), ended: (reason) => (ended = reason) }
const groups = { helper: () => ({ roots: [process.pid], filter: (row) => row.name.startsWith("mako-video") }), host: () => ({ match: (row) => row.pid === process.pid }) }

let result
try {
  if (mode === "window") result = await windowCapture()
  else result = await frames(mode === "frames-recording")
} finally {
  for (const child of children) child.kill("SIGKILL")
}
console.log(JSON.stringify({ ...config, helper: undefined, machine: { ...machine, loadAverageAtEnd: loadavg().map((v) => round(v, 2)) }, ...result }))
await rm(scratch, { recursive: true, force: true })
process.exit(0)

/** Sixty distinct pictures of the fixture's kind (moving blocks, a counter), or one for a still scene. */
async function pictures(raw) {
  const out = []
  for (let n = 0; n < (scene === "still" ? 1 : 60); n++) {
    const blocks = Array.from({ length: 6 }, (_, i) => `<rect x="${(n * 7 + i * 300) % width}" y="${(i * 220 + n * 3) % height}" width="260" height="160" fill="hsl(${(n * 2 + i * 60) % 360},70%,60%)"/>`).join("")
    const lines = Array.from({ length: 30 }, (_, i) => `<text x="24" y="${60 + i * 22}" font-size="14" fill="#222">${i + n} — the agent opened the settings page and changed field ${i}</text>`).join("")
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#f5f5f7"/>${blocks}${lines}<text x="${width - 300}" y="80" font-size="28" font-family="monospace">frame ${n}</text></svg>`
    const image = sharp(Buffer.from(svg)).flatten({ background: "#ffffff" })
    out.push(raw ? await image.removeAlpha().raw().toBuffer() : await image.jpeg({ quality: 90 }).toBuffer())
  }
  return out
}

async function frames(recording) {
  const inputs = await pictures(recording)
  const options = recording ? { fps, quality: process.platform === "darwin" ? 85 : 26, keyint: fps } : { fps, bitrate: liveVideoBitrate({ width, height }, fps), box: { width, height } }
  const video = new VideoHelper(helper, { kind: "frames" }, options, events)
  const submitted = new Map()
  const sampler = sampleProcesses(groups)
  const started = performance.now()
  let sequence = 0, skipped = 0
  const interval = 1000 / fps
  while (performance.now() - started < seconds * 1000) {
    const slot = started + sequence * interval
    if (performance.now() < slot) await wait(slot - performance.now())
    sequence++
    // As the product's encoders do: a picture only when the last is in the helper, else this slot is skipped.
    if (!video.ready) {
      skipped++
      continue
    }
    submitted.set(sequence, performance.now())
    const bytes = inputs[sequence % inputs.length]
    video.picture(recording ? "rgb" : "jpeg", sequence, Date.now(), bytes, recording ? { width, height } : undefined)
  }
  await wait(500)
  const elapsed = (performance.now() - started) / 1000
  const resources = sampler.stop()
  const summary = await closeAndSummary(video)
  const latency = units.map(({ packet, at }) => at - (submitted.get(packet.sequence) ?? at))
  const bytes = units.reduce((total, { packet }) => total + packet.data.length, 0)
  return {
    ended,
    slots: sequence,
    skippedNotReady: skipped,
    units: units.length,
    unitFps: round(units.length / elapsed),
    submitToUnitMs: spread(latency),
    mbitPerS: round((bytes * 8) / elapsed / 1e6, 2),
    helperSummary: summary,
    resources,
  }
}

async function closeAndSummary(video) {
  // VideoHelper keeps the tail of the helper's stderr (`said`); the helper's summary is its last JSON line.
  video.close()
  await Promise.race([video.exited, wait(3000)])
  stderr = video.said
  const line = String(stderr).split("\n").reverse().find((text) => text.startsWith("{"))
  return line ? JSON.parse(line) : undefined
}

async function windowCapture() {
  if (process.platform !== "darwin") throw new Error("window mode is macOS only; Linux uses bench-video-helper.mjs")
  const fixture = join(scratch, "mac-anim")
  execFileSync("xcrun", ["swiftc", "-O", "-o", fixture, join(repo, "scripts/fixtures/mac-anim.swift")], { stdio: ["ignore", "ignore", "inherit"] })
  const app = spawn(fixture, [String(scene === "still" ? 1 : fps), String(width), String(height), ...(scene === "still" ? ["still"] : [])], { stdio: ["ignore", "pipe", "ignore"] })
  children.push(app)
  const windowId = Number(await new Promise((done) => app.stdout.once("data", (data) => done(data.toString().trim()))))
  await wait(700)
  const video = new VideoHelper(helper, { kind: "window", windowId }, { fps, bitrate: liveVideoBitrate({ width: width * 2, height: height * 2 }, fps) }, events)
  const first = await Promise.race([new Promise((done) => {
    const check = setInterval(() => units.length && (clearInterval(check), done(true)), 20)
  }), wait(6000).then(() => false)])
  if (!first) {
    const summary = await closeAndSummary(video)
    return { captured: false, ended, reason: ended ?? "no unit within 6 s", helperStderr: String(stderr).slice(-400), helperSummary: summary }
  }
  await wait(1000)
  units.length = 0
  const sampler = sampleProcesses({ ...groups, fixture: () => ({ roots: [app.pid] }) })
  const started = performance.now()
  await wait(seconds * 1000)
  const elapsed = (performance.now() - started) / 1000
  const resources = sampler.stop()
  const ages = units.map(({ packet, at }) => at + performance.timeOrigin - packet.capturedAt)
  const summary = await closeAndSummary(video)
  return {
    captured: true,
    ended,
    units: units.length,
    unitFps: round(units.length / elapsed),
    size: units.length ? `${units[0].packet.width}x${units[0].packet.height}` : null,
    captureToUnitMs: spread(ages),
    mbitPerS: round((units.reduce((total, { packet }) => total + packet.data.length, 0) * 8) / elapsed / 1e6, 2),
    helperSummary: summary,
    resources,
  }
}
