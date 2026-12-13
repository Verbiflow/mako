#!/usr/bin/env tsx
// Proves a recording's pictures look the same composed in the video helper as rendered by sharp on the host
// (recording-render.ts), frame by frame, on real screencast JPEGs.
//
//   npx tsx scripts/prove-recording-composite.ts [--out <dir>] [--helper <mako-video>] [--chrome <executable>] [--frames N]
//
// A scratch Chromium (its own profile, headless, with ownProfileChromiumFlags) draws a busy page, and its screencast
// sends JPEGs as a recording receives them: 1920×1080 at a device pixel ratio of 1, and 1280×800 at 2 (whose JPEGs
// Chrome sends larger than the video, so every picture is resized). One timeline of pointer moves, a click, typed keys
// and the zoom that follows a click runs over each, through the product's own motion code (recordingPointerAt, captionAt,
// zoomAt). Each frame is rendered twice: by RecordingRenderer as the TypeScript path does, and by the helper's `draw`
// mode, which composes exactly as it does before encoding and writes the RGB out instead. The helper is driven by the
// product's own wire code (HelperSprites, composedPictureBody).
//
// It writes summary.json and summary.md (max and mean channel error and PSNR, by case and overall) and, for a frame of
// each case, the two renders and their difference ×32 as PNGs. Separately it compares the page picture alone (no
// sprites) with sharp's resize, so a difference in the page's decode or scale shows apart from the blend.
import assert from "node:assert/strict"
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import sharp from "sharp"
import { z } from "zod"
import { ownProfileChromiumFlags } from "@mako/control-runtime/chromium-flags"
import { RECORDING_BACKGROUND, RecordingRenderer, type RecordingOverlay } from "../packages/control-runtime/src/recording-render.js"
import { HelperSprites, premultiply } from "../packages/control-runtime/src/recording-encoder-process.js"
import { againBody, composedPictureBody, helperCommandHeader, releaseBody, spriteBody } from "../packages/control-runtime/src/video-helper-composite.js"
import { captionAt, recordingPointerAt, zoomAt, type KeySample, type PointerSample } from "../packages/control-runtime/src/recording-motion.js"

const flag = (name: string) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.split("=").slice(1).join("=")
const repo = resolve(import.meta.dirname, "..")
const out = resolve(flag("out") ?? join(process.env.MAKO_THREAD_DATA_DIR ?? tmpdir(), "recording-composite-proof"))
const helperPath = resolve(flag("helper") ?? join(repo, "build", "mako-video"))
const frameCount = Number(flag("frames") ?? 150)
const scratch = mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "mako-composite-proof-"))
mkdirSync(out, { recursive: true })
assert.ok(existsSync(helperPath), `no helper at ${helperPath}: node scripts/build-video-helper.mjs`)

function chromeExecutable() {
  const named = flag("chrome") ?? process.env.MAKO_BENCH_CHROME
  if (named) return named
  if (process.platform === "linux") return "/usr/bin/chromium"
  const cache = join(homedir(), "Library/Caches/ms-playwright")
  const builds = existsSync(cache) ? readdirSync(cache).filter((name) => /^chromium-\d+$/.test(name)).sort().reverse() : []
  for (const build of builds) {
    const app = join(cache, build, "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing")
    if (existsSync(app)) return app
  }
  throw new Error("no scratch Chromium: pass --chrome or set MAKO_BENCH_CHROME (npx playwright install chromium)")
}

// A page with what recordings show: text, coloured blocks, gradients and thin lines, moving every frame.
const PAGE = `<!doctype html><body style="margin:0;font:15px sans-serif;overflow:hidden;background:linear-gradient(120deg,#f4f1ea,#dfe8f1)">
<canvas id=c style="position:absolute;inset:0;width:100vw;height:100vh"></canvas>
<div id=t style="position:absolute;left:40px;top:60px;width:520px;height:640px;overflow:hidden;color:#1d1d1f"></div>
<script>
const c = document.getElementById('c'), x = c.getContext('2d'), t = document.getElementById('t')
t.innerHTML = Array.from({length: 300}, (_, i) => '<div style="color:hsl(' + (i * 37 % 360) + ',60%,32%)">' + i + ' The agent opened settings and changed field ' + i + '</div>').join('')
let n = 0
function draw() {
  n++
  c.width = innerWidth * devicePixelRatio; c.height = innerHeight * devicePixelRatio
  x.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0)
  for (let i = 0; i < 7; i++) { x.fillStyle = 'hsl(' + ((n * 3 + i * 51) % 360) + ',70%,55%)'; x.fillRect(620 + (n * 5 + i * 170) % (innerWidth - 700), 80 + (i * 110 + n * 2) % (innerHeight - 200), 150, 90) }
  x.strokeStyle = '#333'; for (let i = 0; i < 40; i++) { x.beginPath(); x.moveTo(600, 400 + i * 9); x.lineTo(innerWidth - 20, 380 + i * 9 + (n % 30)); x.stroke() }
  t.scrollTop = (n * 2) % 6000
  requestAnimationFrame(draw)
}
draw()
</script>`

/** A DevTools message: a reply to a command, or an event. */
const CdpMessage = z.lazy(() => z.object({
  id: z.number().optional(),
  error: z.object({ message: z.string() }).optional(),
  result: z.json().optional(),
  method: z.string().optional(),
  sessionId: z.string().optional(),
  params: z.json().optional(),
}))
const ScreencastFrame = z.lazy(() => z.object({
  data: z.string(),
  sessionId: z.number(),
  metadata: z.object({ deviceWidth: z.number(), deviceHeight: z.number(), pageScaleFactor: z.number(), offsetTop: z.number() }),
}))
const CreatedTarget = z.lazy(() => z.object({ targetId: z.string() }))
const AttachedSession = z.lazy(() => z.object({ sessionId: z.string() }))
type CdpParams = { [key: string]: string | number | boolean | CdpParams }
type CdpMessage = z.infer<typeof CdpMessage>

interface Captured {
  jpeg: Buffer
  width: number
  height: number
  viewportWidth: number
  viewportHeight: number
  pageScaleFactor: number
  offsetTop: number
}

/** `count` screencast frames of the page at a viewport and device pixel ratio, as a recording subscribes to them. */
async function capture(viewport: { width: number; height: number; scale: number }, most: { width: number; height: number }, count: number): Promise<Captured[]> {
  const profile = join(scratch, `profile-${viewport.width}-${viewport.scale}`)
  const browser = spawn(chromeExecutable(), [
    "--headless=new", `--user-data-dir=${profile}`, ...ownProfileChromiumFlags(), "--remote-debugging-port=0", `--window-size=${viewport.width},${viewport.height}`, `--force-device-scale-factor=${viewport.scale}`,
    "--no-first-run", "--no-default-browser-check", "--hide-scrollbars", "--mute-audio", ...(process.getuid?.() === 0 ? ["--no-sandbox"] : []), "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] })
  try {
    const endpoint = await new Promise<string>((done, fail) => {
      let text = ""
      const timer = setTimeout(() => fail(new Error(`Chromium didn't start: ${text.slice(-400)}`)), 30_000)
      browser.stderr.on("data", (chunk: Buffer) => {
        text += chunk
        const found = /DevTools listening on (ws:\/\/\S+)/.exec(text)
        if (found) {
          clearTimeout(timer)
          done(found[1]!)
        }
      })
    })
    const socket = new WebSocket(endpoint)
    await new Promise((done, fail) => {
      socket.onopen = done
      socket.onerror = fail
    })
    let id = 0
    const waiting = new Map<number, { settle: (reply: CdpMessage) => void }>()
    const frames: Captured[] = []
    let sessionId = ""
    let enough!: () => void
    const done = new Promise<void>((resolve) => (enough = resolve))
    const send = (method: string, params: CdpParams = {}, session?: string) =>
      new Promise<CdpMessage["result"]>((resolve, reject) => {
        const message = ++id
        waiting.set(message, { settle: (reply) => (reply.error ? reject(new Error(`${method}: ${reply.error.message}`)) : resolve(reply.result)) })
        // A command to the browser goes without a session; one to a page names its session.
        socket.send(JSON.stringify(session ? { id: message, method, params, sessionId: session } : { id: message, method, params }))
      })
    socket.onmessage = (event) => {
      const message = CdpMessage.parse(JSON.parse(String(event.data)))
      const request = message.id ? waiting.get(message.id) : undefined
      if (request) {
        waiting.delete(message.id!)
        request.settle(message)
      }
      if (message.method === "Page.screencastFrame" && message.sessionId === sessionId) {
        const { data, metadata, sessionId: ack } = ScreencastFrame.parse(message.params)
        send("Page.screencastFrameAck", { sessionId: ack }, sessionId).catch(() => {})
        // The first frames can come before the page's first draw at the emulated size.
        if (metadata.deviceWidth === viewport.width && frames.length < count + 20)
          frames.push({ jpeg: Buffer.from(data, "base64"), width: 0, height: 0, viewportWidth: metadata.deviceWidth, viewportHeight: metadata.deviceHeight, pageScaleFactor: metadata.pageScaleFactor, offsetTop: metadata.offsetTop })
        if (frames.length >= count + 20) enough()
      }
    }
    const page = join(scratch, "page.html")
    writeFileSync(page, PAGE)
    const { targetId } = CreatedTarget.parse(await send("Target.createTarget", { url: `file://${page}` }))
    sessionId = AttachedSession.parse(await send("Target.attachToTarget", { targetId, flatten: true })).sessionId
    await send("Emulation.setDeviceMetricsOverride", { width: viewport.width, height: viewport.height, deviceScaleFactor: viewport.scale, mobile: false }, sessionId)
    await send("Page.enable", {}, sessionId)
    // As the product asks for a recording's frames (browser-capture.ts): JPEG at 90, at most the largest consumer.
    await send("Page.startScreencast", { format: "jpeg", quality: 90, maxWidth: most.width, maxHeight: most.height, everyNthFrame: 1 }, sessionId)
    await done
    socket.close()
    // The frames after the page settled.
    const kept = frames.slice(20)
    for (const frame of kept) {
      const meta = await sharp(frame.jpeg).metadata()
      frame.width = meta.width!
      frame.height = meta.height!
    }
    return kept
  } finally {
    browser.kill("SIGKILL")
  }
}

/** The helper in `draw` mode: commands in, each picture's RGB out. */
class Drawer {
  readonly child: ChildProcessWithoutNullStreams
  private buffer = Buffer.alloc(0)
  private readonly pictures: Buffer[] = []
  private wake = () => {}
  constructor() {
    this.child = spawn(helperPath, ["draw", "--fps", "60"], { stdio: ["pipe", "pipe", "pipe"] })
    this.child.stderr.on("data", () => {})
    this.child.stdout.on("data", (chunk: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, chunk])
      while (this.buffer.length >= 4 && this.buffer.length >= 4 + this.buffer.readUInt32BE(0)) {
        const length = this.buffer.readUInt32BE(0)
        this.pictures.push(this.buffer.subarray(4, 4 + length))
        this.buffer = this.buffer.subarray(4 + length)
        this.wake()
      }
    })
  }
  send(type: "F" | "S" | "X", body: Buffer) {
    this.child.stdin.write(helperCommandHeader(type, body.length))
    this.child.stdin.write(body)
  }
  next(): Promise<Buffer> {
    return new Promise((resolve) => {
      const take = () => (this.pictures.length ? resolve(this.pictures.shift()!.subarray(8)) : (this.wake = take))
      take()
    })
  }
  close() {
    this.child.stdin.end()
  }
}

interface Difference {
  max: number
  mean: number
  squared: number
  values: number
  differing: number
}
const compare = (a: Buffer, b: Buffer): Difference => {
  assert.equal(a.length, b.length)
  let max = 0,
    sum = 0,
    squared = 0,
    differing = 0
  for (let index = 0; index < a.length; index++) {
    const difference = Math.abs(a[index]! - b[index]!)
    if (difference > max) max = difference
    sum += difference
    squared += difference * difference
    if (difference) differing++
  }
  return { max, mean: sum / a.length, squared, values: a.length, differing }
}
const psnr = (difference: { squared: number; values: number }) =>
  difference.squared ? 10 * Math.log10((255 * 255) / (difference.squared / difference.values)) : Infinity

/** A timeline over `duration` ms in the view: glides, a click with its ripple and zoom, typed keys, another glide. */
function timeline(view: { width: number; height: number }) {
  const at = (x: number, y: number) => ({ x: view.width * x, y: view.height * y })
  const pointers: PointerSample[] = [
    { at: 100, ...at(0.2, 0.3), pressed: false },
    { at: 650, ...at(0.55, 0.45), pressed: false },
    { at: 900, ...at(0.55, 0.45), pressed: true },
    { at: 960, ...at(0.55, 0.45), pressed: false },
    { at: 1900, ...at(0.8, 0.75), pressed: false },
  ]
  const keys: KeySample[] = [{ at: 1200, text: "Atlas" }, { at: 1500, key: "⏎" }]
  return { pointers, keys }
}

const renderer = new RecordingRenderer()
interface CaseResult {
  frames: number
  max: number
  mean: number
  psnr: number
  differingValues: number
  values: number
}
interface ScenarioResult {
  jpeg: string
  video: string
  spritesSent: number
  results: Map<string, CaseResult>
}
const cases = new Map<string, ScenarioResult>()
const lines = ["| Scenario | Case | Frames | Max | Mean | PSNR dB | Differing values |", "| --- | --- | --- | --- | --- | --- | --- |"]
// A recording is the viewport's CSS size; Chrome sends JPEGs up to the largest consumer's size, so at a device pixel ratio
// of 2 the page can arrive larger than the video and every picture is scaled down.
const scenarios = [
  { name: "dpr1-1920x1080", viewport: { width: 1920, height: 1080, scale: 1 }, most: { width: 1920, height: 1080 } },
  { name: "dpr2-1280x800", viewport: { width: 1280, height: 800, scale: 2 }, most: { width: 1920, height: 1080 } },
  { name: "dpr2-1280x800-device-pixels", viewport: { width: 1280, height: 800, scale: 2 }, most: { width: 2560, height: 1600 } },
]
for (const scenario of scenarios) {
  const captured = await capture(scenario.viewport, scenario.most, frameCount)
  for (const zooms of [false, true]) await prove(`${scenario.name}${zooms ? "-zoom" : ""}`, captured, scenario.viewport, zooms)
}

async function prove(name: string, frames: Captured[], viewport: { width: number; height: number }, zooms: boolean) {
  const width = viewport.width,
    height = viewport.height
  const { pointers, keys } = timeline({ width, height })
  const drawer = new Drawer()
  const sprites = new HelperSprites()
  const totals = new Map<string, Difference & { frames: number }>()
  const add = (name: string, difference: Difference) => {
    const total = totals.get(name) ?? { max: 0, mean: 0, squared: 0, values: 0, differing: 0, frames: 0 }
    total.max = Math.max(total.max, difference.max)
    total.mean += difference.mean * difference.values
    total.squared += difference.squared
    total.values += difference.values
    total.differing += difference.differing
    total.frames++
    totals.set(name, total)
  }
  const sampled = new Set<string>()
  let lastJpeg: Buffer | undefined
  let sequence = 0
  for (const [index, captured] of frames.entries()) {
    const at = (index * 2500) / frames.length
    const frame = { width: captured.width, height: captured.height, viewportWidth: captured.viewportWidth, viewportHeight: captured.viewportHeight, pageScaleFactor: captured.pageScaleFactor, offsetTop: captured.offsetTop }
    const view = { width: captured.viewportWidth, height: captured.viewportHeight }
    // As ControlRecording.overlayAt builds it.
    const motion = recordingPointerAt(pointers, at, view)
    const overlay: RecordingOverlay = {}
    if (motion.pose) overlay.pose = motion.pose
    if (motion.press) overlay.press = motion.press
    const caption = captionAt(keys, at)
    if (caption) overlay.caption = caption
    const zoom = zooms ? zoomAt(pointers, at) : undefined
    if (zoom) overlay.zoom = zoom
    const layout = await renderer.layout(frame, at, overlay, width, height)
    const ids = sprites.place(layout, (id, sprite) => drawer.send("S", spriteBody(id, sprite.width, sprite.height, premultiply(sprite))), (id) => drawer.send("X", releaseBody(id)))
    const jpeg = lastJpeg?.equals(captured.jpeg) ? undefined : captured.jpeg
    lastJpeg = captured.jpeg
    drawer.send("F", composedPictureBody(++sequence, at, { width, height, background: RECORDING_BACKGROUND, canvas: layout.canvas, sprites: ids, jpeg }))
    const native = await drawer.next()
    const typescript = await renderer.render(captured.jpeg, frame, at, overlay, width, height, "rgb")
    const difference = compare(typescript, native)
    // The page alone: the helper with no sprites against sharp's resize and window, raw.
    drawer.send("F", composedPictureBody(++sequence, at, { width, height, background: RECORDING_BACKGROUND, canvas: layout.canvas, sprites: [] }))
    const page = await drawer.next()
    const background = { ...RECORDING_BACKGROUND, alpha: 1 }
    const reference = await sharp(captured.jpeg).resize(layout.canvas.width, layout.canvas.height, { fit: "contain", background })
      .extract({ left: layout.canvas.left, top: layout.canvas.top, width, height }).removeAlpha().raw().toBuffer()
    const pageDifference = compare(reference, page)
    const cases = [
      "all",
      ...(overlay.zoom ? ["zoom"] : []),
      ...(overlay.press && at - overlay.press.at < 520 ? ["ripple"] : []),
      ...(overlay.caption ? ["caption"] : []),
      ...(!overlay.zoom && !overlay.caption && overlay.pose ? ["pointer"] : []),
    ]
    for (const label of cases) {
      add(label, difference)
      add(`${label}, page alone`, pageDifference)
      if (label !== "all" && !sampled.has(label) && index > 2) {
        sampled.add(label)
        const save = (pixels: Buffer, file: string) => sharp(pixels, { raw: { width, height, channels: 3 } }).png().toFile(join(out, `${name}-${label}-${file}.png`))
        const amplified = Buffer.alloc(typescript.length)
        for (let at = 0; at < amplified.length; at++) amplified[at] = Math.min(255, Math.abs(typescript[at]! - native[at]!) * 32)
        await Promise.all([save(typescript, "typescript"), save(native, "helper"), save(amplified, "difference-x32")])
      }
    }
  }
  drawer.send("F", againBody(++sequence, 3000))
  await drawer.next()
  drawer.close()
  const results = new Map<string, CaseResult>()
  for (const [label, total] of totals) {
    const entry: CaseResult = { frames: total.frames, max: total.max, mean: Number((total.mean / total.values).toFixed(4)), psnr: Number(psnr(total).toFixed(1)), differingValues: total.differing, values: total.values }
    results.set(label, entry)
    lines.push(`| ${name} (JPEG ${frames[0]!.width}×${frames[0]!.height} → ${width}×${height}) | ${label} | ${entry.frames} | ${entry.max} | ${entry.mean} | ${entry.psnr} | ${entry.differingValues} of ${entry.values} |`)
  }
  cases.set(name, { jpeg: `${frames[0]!.width}x${frames[0]!.height}`, video: `${width}x${height}`, spritesSent: sprites.sent, results })
}
const summary = {
  helper: helperPath,
  platform: `${process.platform}-${process.arch}`,
  sharp: sharp.versions.sharp,
  vips: sharp.versions.vips,
  cases: Object.fromEntries([...cases].map(([name, scenario]) => [name, { ...scenario, results: Object.fromEntries(scenario.results) }])),
}
writeFileSync(join(out, "summary.json"), JSON.stringify(summary, null, 2))
writeFileSync(join(out, "summary.md"), `${lines.join("\n")}\n`)
console.log(lines.join("\n"))
console.log(`evidence: ${out}`)
rmSync(scratch, { recursive: true, force: true })
