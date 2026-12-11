// A tab's media through the product's own code, on macOS or Linux, against a scratch Chromium this script starts
// (its own user-data-dir, headless) and a fixture page it serves: a canvas animating every frame with a 16-bit frame
// counter drawn as black and white cells along its top, so a decoded picture says which page frame it shows.
// `npm run build:control-runtime` first; `scripts/bench-control-media.mjs` runs the matrix. Prints one JSON line.
//
//   node scripts/bench-control-capture.mjs '{"mode":"cdp|recording|video","width":1280,"height":800,"fps":60,"seconds":10,"scene":"moving|still","chrome":"<executable>"}'
//
//   cdp        Page.startScreencast as BrowserCapture asks for it (JPEG q90, everyNthFrame 1, acked at once): frames,
//              distinct frames, capture to host latency (the frame's compositor timestamp to its arrival here), bytes
//              as base64 and decoded, decode cost of one frame in sharp. Then Page.captureScreenshot as JPEG and PNG,
//              raw, and the product's `screenshot` action end to end.
//   recording  The product's recording (BrowserService `recording`, idle kept) for `seconds`, then the MP4 decoded:
//              frames, frames whose pixels differ from the one before, and distinct fixture counters.
//   video      The remote viewer's path: BrowserVideo on the shared screencast, encoded by the video helper
//              (MAKO_VIDEO_HELPER), one in-process viewer at the window's size: shown fps, frame age, bandwidth.
//
// Every mode samples CPU and RSS of this process (the host side), the helper and Chromium by role.
import { execFileSync, spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdtemp, readFile, rm, stat } from "node:fs/promises"
import { loadavg, tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as wait } from "node:timers/promises"
import WebSocket from "ws"
import { chromiumRole, sampleProcesses } from "./lib/bench-media-processes.mjs"
import { ownProfileChromiumFlags } from "@mako/control-runtime/chromium-flags"

const config = JSON.parse(process.argv[2])
const { mode, width, height, fps = 60, seconds = 10, scene = "moving", chrome } = config
const scratch = await mkdtemp(join(process.env.MAKO_BENCH_SCRATCH ?? tmpdir(), "mako-bench-capture-"))
const step = (what) => process.env.MAKO_BENCH_DEBUG && console.error(`[capture] ${what}`)
const round = (value, places = 1) => (value === undefined || value === null || Number.isNaN(value) ? null : Math.round(value * 10 ** places) / 10 ** places)
const percentile = (values, p) => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted.length ? round(sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]) : null
}
const spread = (values) => ({ p50: percentile(values, 50), p95: percentile(values, 95), max: values.length ? round(Math.max(...values)) : null })

// The fixture: 16 cells of 32×24 CSS px at the top left carry the frame counter, most significant bit first.
const PAGE = `<!doctype html><title>media bench</title><body style="margin:0;background:#fff;font:14px sans-serif;overflow:hidden">
<canvas id=c style="position:absolute;inset:0;width:100vw;height:100vh"></canvas>
<div id=t style="position:absolute;left:24px;top:48px;width:560px;height:700px;overflow:hidden;color:#222"></div>
<script>
const scene = ${JSON.stringify(scene)}
const c = document.getElementById('c'), x = c.getContext('2d'), t = document.getElementById('t')
t.innerHTML = Array.from({length: 400}, (_, i) => '<div>' + i + ' — the agent opened the settings page and changed the value of field ' + i + '</div>').join('')
let n = 0, painted = 0
window.__bench = { rate: 0, drawn: new Float64Array(65536) }
setInterval(() => { window.__bench.rate = painted; painted = 0 }, 1000)
function draw() {
  n++; painted++
  window.__bench.drawn[n & 0xffff] = performance.timeOrigin + performance.now()
  const w = c.width = innerWidth * devicePixelRatio, h = c.height = innerHeight * devicePixelRatio
  x.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0)
  x.fillStyle = '#f5f5f7'; x.fillRect(0, 0, innerWidth, innerHeight)
  for (let i = 0; i < 6; i++) { x.fillStyle = 'hsl(' + ((n * 2 + i * 60) % 360) + ',70%,60%)'; x.fillRect((n * 7 + i * 300) % innerWidth, 40 + (i * 220 + n * 3) % (innerHeight - 40), 260, 160) }
  x.fillStyle = '#000'; x.font = '28px monospace'; x.fillText('frame ' + n, innerWidth - 300, 80)
  for (let bit = 0; bit < 16; bit++) { x.fillStyle = (n >> (15 - bit)) & 1 ? '#fff' : '#000'; x.fillRect(bit * 32, 0, 32, 24) }
  t.scrollTop = (n * 2) % 8000
  if (scene !== 'still') requestAnimationFrame(draw)
}
draw()
</script>`
// A data: URL, not a loopback server: Chrome for Testing on a Mac with its firewall on never reached a loopback HTTP
// server (its navigation hung before any request), and the page needs nothing from a network.
const url = `data:text/html;base64,${Buffer.from(PAGE).toString("base64")}`

// The scratch Chromium: its own profile, headless. Its window is sized so the viewport is `width`×`height` (headless
// Chrome takes some of the window's height for itself): started once to measure that, then again at the right size.
const root = process.getuid?.() === 0
function launch(windowWidth, windowHeight, profile) {
  const child = spawn(chrome, [
    "--headless=new", `--user-data-dir=${profile}`, ...ownProfileChromiumFlags(), "--remote-debugging-port=0", `--window-size=${windowWidth},${windowHeight}`,
    "--no-first-run", "--no-default-browser-check", "--disable-background-timer-throttling", "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows", "--hide-scrollbars", "--mute-audio", ...(root ? ["--no-sandbox"] : []), "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] })
  return new Promise((done, fail) => {
    let text = ""
    const timer = setTimeout(() => fail(new Error(`Chromium didn't start: ${text.slice(-500)}`)), 30_000)
    child.stderr.on("data", (chunk) => {
      text += chunk
      const found = /DevTools listening on (ws:\/\/\S+)/.exec(text)
      if (found) {
        clearTimeout(timer)
        done({ child, endpoint: found[1] })
      }
    })
  })
}
let { child: browserProcess, endpoint } = await launch(width, height, join(scratch, "measure"))
const measured = await session({ probe: true })
const [innerWidth, innerHeight] = (await measured.page("Runtime.evaluate", { expression: "[innerWidth, innerHeight]", returnByValue: true })).result.value
measured.close()
browserProcess.kill("SIGKILL")
;({ child: browserProcess, endpoint } = await launch(width + width - innerWidth, height + height - innerHeight, join(scratch, "profile")))
step(`chromium at ${endpoint}`)
const version = await (await fetch(endpoint.replace("ws://", "http://").replace(/\/devtools\/.*/, "/json/version"))).json()

const groups = {
  host: () => ({ match: (row) => row.pid === process.pid }),
  helper: () => ({ roots: [process.pid], filter: (row) => row.name.startsWith("mako-video") }),
  chromium: () => ({ roots: [browserProcess.pid], split: (row) => chromiumRole(row.command) }),
}
const machine = { platform: process.platform, arch: process.arch, cpus: (await import("node:os")).availableParallelism(), loadAverageAtStart: loadavg().map((v) => round(v, 2)),
  chromium: version.Browser, node: process.version }

let result
try {
  if (mode === "cdp") result = await cdp()
  else if (mode === "recording") result = await recording()
  else if (mode === "video") result = await video()
  else throw new Error(`unknown mode ${mode}`)
} finally {
  browserProcess.kill("SIGKILL")
}
console.log(JSON.stringify({ ...config, chrome: undefined, machine: { ...machine, loadAverageAtEnd: loadavg().map((v) => round(v, 2)) }, ...result }))
await rm(scratch, { recursive: true, force: true }).catch(() => {})
process.exit(0)

/** A flat CDP session on a new tab of the scratch browser. */
async function session({ probe = false } = {}) {
  const socket = new WebSocket(endpoint, { perMessageDeflate: false, maxPayload: 256 * 1024 * 1024 })
  await new Promise((done, fail) => (socket.once("open", done), socket.once("error", fail)))
  let id = 0
  const pending = new Map(), listeners = []
  socket.on("message", (data) => {
    const at = performance.now()
    const message = JSON.parse(data.toString())
    if (message.id !== undefined) {
      const waiter = pending.get(message.id)
      pending.delete(message.id)
      if (message.error) waiter?.fail(new Error(`${waiter.method}: ${message.error.message}`))
      else waiter?.done(message.result)
    } else for (const listen of listeners) listen(message, at, data.length)
  })
  const send = (method, params = {}, sessionId) => new Promise((done, fail) => {
    const next = ++id
    const timer = setTimeout(() => (pending.delete(next), fail(new Error(`${method} timed out after 20 s`))), 20_000)
    pending.set(next, { done: (value) => (clearTimeout(timer), done(value)), fail: (error) => (clearTimeout(timer), fail(error)), method })
    socket.send(JSON.stringify({ id: next, method, params, ...(sessionId && { sessionId }) }))
  })
  step("session")
  const { targetId } = await send("Target.createTarget", { url: "about:blank" })
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true })
  const page = (method, params) => send(method, params, sessionId)
  step("attached")
  await page("Page.enable")
  step("enabled")
  if (probe) {
    // Measured on a loaded page: about:blank can report the window's size before its first layout.
    await page("Page.navigate", { url: "data:text/html,<body style=margin:0>" })
    await wait(500)
    return { page, close: () => socket.close() }
  }
  await page("Page.navigate", { url })
  step("navigated")
  await wait(1500)
  return { page, on: (listen) => listeners.push(listen), close: () => socket.close() }
}

async function cdp() {
  const tab = await session()
  const viewport = (await tab.page("Runtime.evaluate", { expression: "[innerWidth, innerHeight, devicePixelRatio, window.__bench.rate]", returnByValue: true })).result.value
  step("viewport")
  const sharp = (await import("sharp")).default
  // The screencast, as BrowserCapture asks for it.
  const frames = []
  let sample
  tab.on((message, at, wireBytes) => {
    if (message.method !== "Page.screencastFrame") return
    const { data, metadata, sessionId } = message.params
    void tab.page("Page.screencastFrameAck", { sessionId })
    frames.push({ at, wall: performance.timeOrigin + at, timestamp: metadata.timestamp * 1000, data, base64: data.length, wireBytes, hash: createHash("sha1").update(data).digest("hex") })
    if (frames.length === 30) sample = data
  })
  await tab.page("Page.startScreencast", { format: "jpeg", quality: 90, maxWidth: width, maxHeight: height, everyNthFrame: 1 })
  await wait(2000)
  frames.length = 0
  const sampler = sampleProcesses(groups)
  const started = performance.now()
  await wait(seconds * 1000)
  const elapsed = (performance.now() - started) / 1000
  const resources = sampler.stop()
  await tab.page("Page.stopScreencast")
  const pageRate = (await tab.page("Runtime.evaluate", { expression: "window.__bench.rate", returnByValue: true })).result.value
  let distinct = 0, last
  for (const frame of frames) {
    if (frame.hash === last) continue
    distinct++
    last = frame.hash
  }
  const gaps = frames.slice(1).map((frame, i) => frame.at - frames[i].at)
  // Chrome's frame timestamp can lead the frame's arrival (it is the compositor's frame time, not when the JPEG was
  // made), so the latency is timed from the page's own draw of the frame each picture shows: its counter, read from
  // the strip, against the time the page drew it.
  const stampLead = frames.map((frame) => frame.wall - frame.timestamp)
  const drawn = (await tab.page("Runtime.evaluate", { expression: "Array.from(window.__bench.drawn)", returnByValue: true })).result.value
  const latency = []
  for (const frame of frames) {
    const counter = await readCounter(sharp, Buffer.from(frame.data, "base64"))
    if (drawn[counter]) latency.push(frame.wall - drawn[counter])
    frame.data = undefined
  }
  const jpegBytes = frames.map((frame) => Math.floor((frame.base64 * 3) / 4))
  // One frame's decode in sharp, as the recording worker and preview sizing pay it.
  let decodeMs
  if (sample) {
    const bytes = Buffer.from(sample, "base64")
    const times = []
    for (let i = 0; i < 20; i++) {
      const t0 = performance.now()
      await sharp(bytes).raw().toBuffer()
      times.push(performance.now() - t0)
    }
    decodeMs = spread(times.slice(5))
  }
  const base64Ms = []
  if (sample) for (let i = 0; i < 50; i++) {
    const t0 = performance.now()
    Buffer.from(sample, "base64")
    base64Ms.push(performance.now() - t0)
  }
  step("screencast done")
  // Screenshots, raw CDP: JPEG q80 (the action's default quality) and PNG with optimizeForSpeed (what the action takes).
  const shot = async (params, count) => {
    const times = [], sizes = []
    for (let i = 0; i < count; i++) {
      const t0 = performance.now()
      let data
      try {
        ;({ data } = await tab.page("Page.captureScreenshot", params))
      } catch (error) {
        return { error: error.message, done: times.length }
      }
      times.push(performance.now() - t0)
      sizes.push(data.length)
    }
    return { ms: spread(times), base64Kb: round(sizes.reduce((a, b) => a + b, 0) / sizes.length / 1024), bytesKb: round((sizes.reduce((a, b) => a + b, 0) / sizes.length) * 0.75 / 1024) }
  }
  const screenshots = {
    jpeg80: await shot({ format: "jpeg", quality: 80, captureBeyondViewport: false }, 15),
    jpeg90: await shot({ format: "jpeg", quality: 90, captureBeyondViewport: false }, 15),
    pngFast: await shot({ format: "png", optimizeForSpeed: true, captureBeyondViewport: false }, 10),
    png: await shot({ format: "png", captureBeyondViewport: false }, 5),
  }
  tab.close()
  // The product's screenshot action end to end (its CDP capture, sharp re-encode and checks), on the same browser.
  const product = await productBrowser()
  const action = async (format) => {
    const times = [], sizes = []
    for (let i = 0; i < 10; i++) {
      const t0 = performance.now()
      let shotResult
      try {
        shotResult = await product.command({ action: "screenshot", target: product.target, format })
      } catch (error) {
        return { error: String(error?.message ?? error).split("\n")[0], afterMs: round(performance.now() - t0), done: times.length }
      }
      times.push(performance.now() - t0)
      sizes.push(JSON.stringify(shotResult).length)
    }
    return { ms: spread(times), resultKb: round(sizes.reduce((a, b) => a + b, 0) / sizes.length / 1024) }
  }
  screenshots.actionJpeg = await action("jpeg")
  screenshots.actionPng = await action("png")
  product.close()
  return {
    viewport,
    pageFps: pageRate,
    screencast: {
      fps: round(frames.length / elapsed),
      distinctFps: round(distinct / elapsed),
      gapMs: spread(gaps),
      drawToHostMs: spread(latency),
      drawToHostSamples: latency.length,
      chromeTimestampToHostMs: spread(stampLead),
      jpegKb: round(jpegBytes.reduce((a, b) => a + b, 0) / Math.max(1, jpegBytes.length) / 1024),
      base64Kb: round(frames.reduce((a, b) => a + b.base64, 0) / Math.max(1, frames.length) / 1024),
      wireMbitPerS: round((frames.reduce((a, b) => a + b.wireBytes, 0) * 8) / elapsed / 1e6),
      sharpDecodeMs: decodeMs,
      base64DecodeMs: spread(base64Ms),
    },
    screenshots,
    resources,
  }
}

/** The product's BrowserService on the scratch browser, reached directly over CDP, with one tab open on the fixture. */
async function productBrowser() {
  const { BrowserService } = await import("../packages/control-runtime/dist/browser.js")
  const { BrowserCommandSchema, BrowserTargetSchema } = await import("../packages/control-runtime/dist/contracts.js")
  const browser = new BrowserService([{ id: "chromium:bench", name: "Scratch Chromium", kind: "chromium", transport: "direct", requiresApproval: false, endpoint: async () => endpoint }],
    { preferencePath: join(scratch, "preferences.json") })
  const command = (input) => browser.execute("bench", BrowserCommandSchema.parse(input), AbortSignal.timeout(60_000))
  step("product connect")
  await command({ action: "connect", browser: "chromium:bench" })
  const { navigation: _, ...opened } = await command({ action: "open", browser: "chromium:bench", url })
  const target = BrowserTargetSchema.parse(opened)
  await wait(1500)
  return { browser, command, target, close: () => browser.close() }
}

async function recording() {
  const product = await productBrowser()
  const directory = join(scratch, "recording")
  const sampler = sampleProcesses(groups)
  const started = performance.now()
  const receipt = await product.command({ action: "recording", target: product.target, operation: "start",
    options: { directory, fps, idle: "keep", maxSide: Math.max(width, height), maxDurationMs: (seconds + 60) * 1000 } })
  await wait(seconds * 1000)
  let status = await product.command({ action: "recording", target: product.target, operation: "stop", id: receipt.id })
  const stopAsked = performance.now()
  while (["recording", "finalizing"].includes(status.status)) {
    await wait(200)
    status = await product.command({ action: "recording", target: product.target, operation: "status", id: receipt.id })
  }
  const finalizeMs = performance.now() - stopAsked
  const resources = sampler.stop()
  const elapsed = (performance.now() - started) / 1000
  const timeline = status.timeline ? JSON.parse(await readFile(status.timeline, "utf8")) : undefined
  const decoded = status.video ? decodeVideo(status.video) : undefined
  const videoBytes = status.video ? (await stat(status.video)).size : undefined
  product.close()
  const { target: _t, directory: _d, video: _v, poster: _p, timeline: _l, ...kept } = status
  return {
    receipt: kept,
    finalizeMs: round(finalizeMs),
    wallSeconds: round(elapsed),
    videoMbitPerS: videoBytes && status.encodedDurationMs ? round((videoBytes * 8) / (status.encodedDurationMs / 1000) / 1e6, 2) : null,
    timeline: timeline && { encodingTiming: { ...timeline.encodingTiming, progress: undefined }, frameRate: timeline.frameRate, sourceFrames: Array.isArray(timeline.frames) ? timeline.frames.length : timeline.frames, encodedFrames: timeline.encodedFrames, submittedFrames: timeline.submittedFrames,
    },
    decoded,
    helperSummary: await helperSummaries(),
    resources,
  }
}

/**
 * The MP4 decoded at its own frame times (no rate conversion): frames, frames whose pixels differ from the one before
 * (an MD5 of each decoded frame), and distinct fixture counters read from the cell strip.
 */
function decodeVideo(file) {
  const probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-select_streams", "v", "-count_frames", "-show_entries", "stream=nb_read_frames,width,height,avg_frame_rate,r_frame_rate,codec_name,duration", "-of", "json", file], { encoding: "utf8" }))
  const stream = probe.streams[0]
  const md5 = execFileSync("ffmpeg", ["-v", "error", "-i", file, "-fps_mode", "passthrough", "-an", "-f", "framemd5", "-"], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 })
  const hashes = md5.split("\n").filter((line) => line && !line.startsWith("#")).map((line) => line.split(",").at(-1).trim())
  let changed = 0, last
  for (const hash of hashes) {
    if (hash === last) continue
    changed++
    last = hash
  }
  // The counter strip, scaled as the video was: 16 cells across 512 CSS px of a `width`-wide page.
  const scale = stream.width / width
  const stripWidth = Math.round(512 * scale), stripHeight = Math.max(2, Math.round(24 * scale) & ~1)
  const raw = execFileSync("ffmpeg", ["-v", "error", "-i", file, "-fps_mode", "passthrough", "-an", "-vf", `crop=${stripWidth}:${stripHeight}:0:0,format=gray`, "-f", "rawvideo", "-"], { maxBuffer: 1024 * 1024 * 1024 })
  const frameBytes = stripWidth * stripHeight
  const counters = []
  for (let at = 0; at + frameBytes <= raw.length; at += frameBytes) {
    let value = 0
    for (let bit = 0; bit < 16; bit++) {
      const x = Math.floor((bit * 32 + 16) * scale), y = Math.floor(stripHeight / 2)
      value = (value << 1) | (raw[at + y * stripWidth + x] > 127 ? 1 : 0)
    }
    counters.push(value)
  }
  let distinct = 0, held = 0, longestHold = 0, previous
  const seen = new Set()
  for (const value of counters) {
    if (value !== previous) {
      distinct++
      held = 0
      previous = value
    }
    seen.add(value)
    longestHold = Math.max(longestHold, ++held)
  }
  const duration = Number(stream.duration)
  return {
    codec: stream.codec_name, size: `${stream.width}x${stream.height}`, durationS: round(duration, 2), frames: Number(stream.nb_read_frames),
    encodedFps: round(Number(stream.nb_read_frames) / duration), changedFrames: changed, changedFps: round(changed / duration),
    distinctCounters: distinct, distinctFps: round(distinct / duration), uniqueCounters: seen.size, longestHoldFrames: longestHold,
    counterSpan: counters.length ? counters.at(-1) - counters[0] : 0,
  }
}

async function video() {
  const { BrowserVideo } = await import("../packages/control-runtime/dist/browser.js")
  const { decodeControlVideo } = await import("../packages/control-runtime/dist/contracts.js")
  const product = await productBrowser()
  const { browser, target } = product
  const media = new BrowserVideo({
    frames: async ({ frame, ended, size }) => ({
      stop: await browser.previewStream("bench", target, () => {}, frame, ended, size),
      resized: () => browser.previewResized("bench", target),
    }),
  }, { fps })
  const stats = { units: 0, bytes: 0, keys: 0, lag: [], first: undefined, firstVideo: undefined, size: undefined, gaps: [], lastAt: undefined }
  let endedWith
  const joined = performance.now()
  const leave = await media.join({
    size: () => ({ width, height }),
    backlog: () => 0,
    send: (bytes) => {
      const packet = decodeControlVideo(bytes)
      const now = performance.now()
      stats.first ??= Math.round(now - joined)
      if (packet.kind === "poster") return
      stats.firstVideo ??= Math.round(now - joined)
      stats.units++
      stats.bytes += bytes.byteLength
      if (packet.kind === "key") stats.keys++
      stats.size = `${packet.width}x${packet.height}`
      stats.lag.push(Date.now() - packet.capturedAt)
      if (stats.lastAt !== undefined) stats.gaps.push(now - stats.lastAt)
      stats.lastAt = now
    },
    ended: (reason) => (endedWith = reason),
  })
  await wait(2000)
  Object.assign(stats, { units: 0, bytes: 0, keys: 0, lag: [], gaps: [] })
  const sampler = sampleProcesses(groups)
  const started = performance.now()
  await wait(seconds * 1000)
  const elapsed = (performance.now() - started) / 1000
  const resources = sampler.stop()
  await leave()
  media.close()
  product.close()
  await wait(500)
  return {
    ended: endedWith,
    shownFps: round(stats.units / elapsed),
    keys: stats.keys,
    mbitPerS: round((stats.bytes * 8) / elapsed / 1e6, 2),
    frameAgeMs: spread(stats.lag),
    gapMs: spread(stats.gaps),
    firstPaintMs: stats.first,
    firstVideoMs: stats.firstVideo,
    size: stats.size,
    helperSummary: await helperSummaries(),
    resources,
  }
}

/** The helper's own summaries (frames, encode p50/p95), where the driver's wrapper logged its stderr. */
async function helperSummaries() {
  const log = process.env.MAKO_BENCH_HELPER_LOG
  if (!log) return undefined
  try {
    return (await readFile(log, "utf8")).split("\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line)).slice(-3)
  } catch {
    return undefined
  }
}

/** The fixture's frame counter from a picture of the page at its own size: 16 cells of 32×24 px along the top. */
async function readCounter(sharp, bytes) {
  const { data, info } = await sharp(bytes).extract({ left: 0, top: 0, width: 512, height: 24 }).greyscale().raw().toBuffer({ resolveWithObject: true })
  let value = 0
  for (let bit = 0; bit < 16; bit++) value = (value << 1) | (data[12 * info.width + bit * 32 + 16] > 127 ? 1 : 0)
  return value
}
