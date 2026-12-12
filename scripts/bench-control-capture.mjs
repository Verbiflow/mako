// A tab's media through the product's own code, on macOS or Linux, against a scratch Chromium this script starts
// (its own user-data-dir, headless) and a self-contained fixture page: a canvas animating every frame with a 16-bit frame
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
//              (MAKO_VIDEO_HELPER), one in-process viewer at the window's size: received fps, frame age, bandwidth.
//
// Every mode samples CPU and RSS of this process (the host side), the helper and Chromium by role.
import { spawn } from "node:child_process"
import { once } from "node:events"
import { copyFile, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { loadavg, tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as wait } from "node:timers/promises"
import WebSocket from "ws"
import { annexB, counter, decodeCounters, decodeVideo, distinctness, spread } from "./lib/bench-media-frames.mjs"
import { sampleProcesses } from "./lib/bench-media-processes.mjs"
import { ownProfileChromiumFlags } from "@mako/control-runtime/chromium-flags"

const config = JSON.parse(process.argv[2])
const { mode, width, height, fps = 60, seconds = 10, scene = "moving", chrome } = config
if (config.exportVideo && !process.env.MAKO_BENCH_SAVE_VIDEO) throw new Error("exportVideo needs MAKO_BENCH_SAVE_VIDEO for offline decoding")
const scratch = await mkdtemp(join(process.env.MAKO_BENCH_SCRATCH ?? process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "mako-bench-capture-"))
const step = (what) => process.env.MAKO_BENCH_DEBUG && console.error(`[capture] ${what}`)
const round = (value, places = 1) => (value === undefined || value === null || Number.isNaN(value) ? null : Math.round(value * 10 ** places) / 10 ** places)
// The fixture: 16 cells of 32×24 CSS px at the top left carry the frame counter, most significant bit first.
const PAGE = `<!doctype html><meta charset="utf-8"><title>media bench</title><body style="margin:0;background:#fff;font:14px sans-serif;overflow:hidden">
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
  for (let bit = 0; bit < 16; bit++) { x.fillStyle = (n >> (15 - bit)) & 1 ? '#fff' : '#000'; x.fillRect(bit * 32, 0, 32, 12); x.fillStyle = (n >> (15 - bit)) & 1 ? '#000' : '#fff'; x.fillRect(bit * 32, 12, 32, 12) }
  t.scrollTop = (n * 2) % 8000
  if (scene !== 'still') requestAnimationFrame(draw)
}
draw()
</script>`
// A data URL keeps the fixture independent of network access.
const url = `data:text/html;base64,${Buffer.from(PAGE).toString("base64")}`

// The scratch Chromium: its own profile, headless. Its window is sized so the viewport is `width`×`height` (headless
// Chrome takes some of the window's height for itself): started once to measure that, then again at the right size.
const root = process.getuid?.() === 0
function launch(windowWidth, windowHeight, profile) {
  const child = spawn(chrome, [
    "--headless=new", `--user-data-dir=${profile}`, ...ownProfileChromiumFlags(), `--remote-debugging-port=${process.env.MAKO_BENCH_PORT ?? 0}`, `--window-size=${windowWidth},${windowHeight}`,
    "--no-first-run", "--no-default-browser-check", "--disable-background-timer-throttling", "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows", "--hide-scrollbars", "--mute-audio", ...(root ? ["--no-sandbox"] : []), "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] })
  return new Promise((done, fail) => {
    let text = ""
    const timer = setTimeout(() => {
      child.kill("SIGTERM")
      fail(new Error("Chromium did not start within 30 seconds"))
    }, 30_000)
    child.once("error", error => { clearTimeout(timer); fail(error) })
    child.once("exit", () => {
      clearTimeout(timer)
      fail(new Error("Chromium exited during launch"))
    })
    child.stderr.on("data", (chunk) => {
      text += chunk
      const found = /DevTools listening on (ws:\/\/\S+)/.exec(text)
      if (found) {
        clearTimeout(timer)
        child.stderr.removeAllListeners("data")
        child.stderr.resume()
        done({ child, endpoint: found[1] })
      }
    })
  })
}
let browserProcess, endpoint
async function stopBrowser() {
  if (!browserProcess || browserProcess.exitCode !== null || browserProcess.signalCode !== null) return
  const exited = once(browserProcess, "exit")
  browserProcess.kill("SIGTERM")
  await exited
}

const groups = { helper: process.env.MAKO_BENCH_BINARY ?? process.env.MAKO_VIDEO_HELPER }
try {
  ;({ child: browserProcess, endpoint } = await launch(width, height, join(scratch, "measure")))
  const measured = await session({ probe: true })
  const [innerWidth, innerHeight] = (await measured.page("Runtime.evaluate", { expression: "[innerWidth, innerHeight]", returnByValue: true })).result.value
  measured.close()
  await stopBrowser()
  ;({ child: browserProcess, endpoint } = await launch(width + width - innerWidth, height + height - innerHeight, join(scratch, "profile")))
  groups.chromium = browserProcess.pid
  const info = await session({ infoOnly: true })
  const { gpu } = await info.send("SystemInfo.getInfo")
  const { glRenderer, glVendor } = gpu.auxAttributes
  const { product } = await info.send("Browser.getVersion")
  info.close()
  const machine = { platform: process.platform, arch: process.arch, cpus: (await import("node:os")).availableParallelism(), loadAverageAtStart: loadavg().map((v) => round(v, 2)),
    chromium: product, gpu: { glRenderer, glVendor, features: gpu.featureStatus }, node: process.version }

  let result
  if (mode === "cdp") result = await cdp()
  else if (mode === "recording") result = await recording()
  else if (mode === "video") result = await video()
  else throw new Error(`unknown mode ${mode}`)
  console.log(JSON.stringify({ ...config, chrome: undefined, machine: { ...machine, loadAverageAtEnd: loadavg().map((v) => round(v, 2)) }, ...result }))
} finally {
  await stopBrowser()
  await rm(scratch, { recursive: true, force: true })
}

/** A flat CDP session on a new tab of the scratch browser. */
async function session({ probe = false, infoOnly = false } = {}) {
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
  if (infoOnly) return { send, close: () => socket.close() }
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
    return { page, send, close: () => socket.close() }
  }
  await page("Page.navigate", { url })
  step("navigated")
  await wait(1500)
  return { page, on: (listen) => listeners.push(listen), close: async () => {
    await send("Target.closeTarget", { targetId })
    socket.close()
  } }
}

async function cdp() {
  const tab = await session()
  const viewport = (await tab.page("Runtime.evaluate", { expression: "[innerWidth, innerHeight, devicePixelRatio, window.__bench.rate]", returnByValue: true })).result.value
  step("viewport")
  const sharp = (await import("sharp")).default
  // The screencast, as BrowserCapture asks for it.
  const frames = []
  let active = false
  tab.on((message, at, wireBytes) => {
    if (message.method !== "Page.screencastFrame") return
    const { data, metadata, sessionId } = message.params
    void tab.page("Page.screencastFrameAck", { sessionId })
    if (!active) return
    frames.push({ at, wall: performance.timeOrigin + at, timestamp: metadata.timestamp * 1000, data, base64: data.length, wireBytes })
  })
  await tab.page("Page.startScreencast", { format: "jpeg", quality: 90, maxWidth: width, maxHeight: height, everyNthFrame: 1 })
  await wait(2000)
  const sampler = await sampleProcesses(groups)
  active = true
  const started = performance.now()
  await wait(seconds * 1000)
  const elapsed = (performance.now() - started) / 1000
  active = false
  const sample = frames[0]?.data
  await tab.page("Page.stopScreencast")
  const resources = await sampler.stop()
  const pageRate = (await tab.page("Runtime.evaluate", { expression: "window.__bench.rate", returnByValue: true })).result.value
  const counters = []
  const gaps = frames.slice(1).map((frame, i) => frame.at - frames[i].at)
  // Chrome's frame timestamp can lead the frame's arrival (it is the compositor's frame time, not when the JPEG was
  // made), so the latency is timed from the page's own draw of the frame each picture shows: its counter, read from
  // the strip, against the time the page drew it.
  const stampLead = frames.map((frame) => frame.wall - frame.timestamp)
  const drawn = (await tab.page("Runtime.evaluate", { expression: "Array.from(window.__bench.drawn)", returnByValue: true })).result.value
  const latency = []
  for (const frame of frames) {
    const jpeg = Buffer.from(frame.data, "base64")
    const counter = await readCounter(sharp, jpeg)
    if (drawn[counter]) {
      counters.push(counter)
      latency.push(frame.wall - drawn[counter])
    }
    frame.bytes = jpeg.length
    frame.data = undefined
  }
  const jpegBytes = frames.map((frame) => frame.bytes)
  // Decode a reference JPEG outside the timed capture.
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
  // Close the first animated tab so the product screenshot has the same fixture load as the raw capture.
  await tab.close()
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
      ...distinctness(counters, elapsed),
      frames: frames.length,
      unreadable: frames.length - latency.length,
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
  const sampler = await sampleProcesses(groups)
  const started = performance.now()
  const receipt = await product.command({ action: "recording", target: product.target, operation: "start",
    options: { directory, fps, idle: "keep", maxSide: Math.max(width, height), maxDurationMs: (seconds + 60) * 1000 } })
  await wait(seconds * 1000)
  const stopAsked = performance.now()
  let status = await product.command({ action: "recording", target: product.target, operation: "stop", id: receipt.id })
  while (["recording", "finalizing"].includes(status.status)) {
    await wait(200)
    status = await product.command({ action: "recording", target: product.target, operation: "status", id: receipt.id })
  }
  const finalizeMs = performance.now() - stopAsked
  const elapsed = (performance.now() - started) / 1000
  const resources = await sampler.stop()
  const timeline = status.timeline ? JSON.parse(await readFile(status.timeline, "utf8")) : undefined
  if (status.video && process.env.MAKO_BENCH_SAVE_VIDEO) await copyFile(status.video, process.env.MAKO_BENCH_SAVE_VIDEO)
  const decoded = status.video && !config.exportVideo ? decodeVideo(status.video, width) : undefined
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
    resources,
  }
}

async function video() {
  const { BrowserVideo } = await import("../packages/control-runtime/dist/browser.js")
  const { decodeControlVideo } = await import("../packages/control-runtime/dist/contracts.js")
  const product = await productBrowser()
  const { browser, target } = product
  const source = []
  let measuring = false
  const media = new BrowserVideo({
    frames: async ({ frame, ended, size }) => ({
      stop: await browser.previewStream("bench", target, () => {}, picture => {
        if (measuring) source.push({ stamp: picture.capturedAt, bytes: picture.bytes.length })
        frame(picture)
      }, ended, size),
      resized: () => browser.previewResized("bench", target),
    }),
  }, { fps })
  const stats = { units: 0, bytes: 0, keys: 0, lag: [], first: undefined, firstVideo: undefined, size: undefined, gaps: [], lastAt: undefined }
  const packets = []
  let endedWith, finished = false
  const joined = performance.now()
  const leave = await media.join({
    size: () => ({ width, height }),
    backlog: () => 0,
    send: (bytes) => {
      if (finished) return
      const packet = decodeControlVideo(bytes)
      const now = performance.now()
      stats.first ??= Math.round(now - joined)
      if (packet.kind === "poster") return
      stats.firstVideo ??= Math.round(now - joined)
      packets.push(packet)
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
  const sampler = await sampleProcesses(groups)
  measuring = true
  const warmup = packets.length
  Object.assign(stats, { units: 0, bytes: 0, keys: 0, lag: [], gaps: [], lastAt: undefined })
  const started = performance.now()
  await wait(seconds * 1000)
  const elapsed = (performance.now() - started) / 1000
  measuring = false
  finished = true
  const resources = await sampler.stop()
  await leave()
  media.close()
  product.close()
  const stream = join(scratch, "live.h264")
  if (!packets.length) throw new Error(endedWith ?? "No live video during startup or measurement")
  await writeFile(stream, annexB(packets))
  if (config.exportVideo) await copyFile(stream, process.env.MAKO_BENCH_SAVE_VIDEO)
  const scale = packets[0].width / width
  const received = packets.slice(warmup)
  const backwards = (items, key) => items.filter((item, i) => i && item[key] < items[i - 1][key]).length
  const counters = config.exportVideo ? undefined : decodeCounters(stream, scale, packets.length)
  return {
    ended: endedWith,
    source: { frames: source.length, jpegBytes: source.reduce((sum, frame) => sum + frame.bytes, 0), timestampRegressions: backwards(source, "stamp") },
    sequenceRegressions: backwards(received, "sequence"),
    timestampRegressions: backwards(received, "capturedAt"),
    decodeWindow: { scale, packets: packets.length, warmup, elapsed },
    decoded: counters && distinctness(counters.slice(warmup), elapsed),
    receivedFps: round(stats.units / elapsed),
    keys: stats.keys,
    mbitPerS: round((stats.bytes * 8) / elapsed / 1e6, 2),
    frameAgeMs: spread(stats.lag),
    gapMs: spread(stats.gaps),
    firstPacketMs: stats.first,
    firstVideoMs: stats.firstVideo,
    size: stats.size,
    resources,
  }
}

/** The fixture's frame counter from a picture of the page at its own size: 16 cells of 32×24 px along the top. */
async function readCounter(sharp, bytes) {
  const { data, info } = await sharp(bytes).extract({ left: 0, top: 0, width: 512, height: 24 }).greyscale().raw().toBuffer({ resolveWithObject: true })
  return counter(data, info.width, info.height)
}
