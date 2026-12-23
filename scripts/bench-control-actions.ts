/**
 * Where an agent's browser action spends its time, over a fixed set of flows (observe, click by locator, by ref and
 * at a point, setValue, pressKey, navigate, scroll, screenshot, and a click whose effect the agent waits for), run
 * through the surface agents use: the js tool against a scratch headless Chromium.
 *
 * Each action is split into:
 * - the tool round trip and the SDK call inside the cell (the difference is the program worker and the MCP hop);
 * - the Chrome DevTools Protocol calls it made: how many, which, and the time at least one was in flight;
 * - host timers that fired during it (sleeps and poll intervals), by requested delay;
 * - what's left: host work between round trips (session socket, parsing, scheduling).
 * It also reads the page's own clock: when the input event reached the page's handler, and how long after that the
 * call returned. Every run checks its effect (a counter, a value, a URL, a scroll position), so a run that "worked"
 * fast but did nothing counts as a failure, and the same flow twenty times is the determinism check.
 *
 * Run: npm run -s build:control-runtime && tsx scripts/bench-control-actions.ts [--runs 20] [--only <regex>] [--visible] [--pause <ms>] [--three <three.js build dir>] [--out results.json]
 * --three also measures a three.js scene's own frame rate (400 lit torus knots, a WebGL load like a real 3D page) in
 * the agent's tab: idle, while the agent acts on it, and after the agent pauses. Give it the `build` folder of the
 * `three` npm package; nothing is downloaded.
 * --visible opens the tab in the foreground. By default it opens in the background, as agents' tabs do, where Chrome hides
 * it and throttles its timers.
 * Chromium: CHROMIUM_EXECUTABLE, else Chrome for Testing or the system Chrome binary, always with a scratch profile.
 */
import sharp from "sharp"
import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { cpus, loadavg, platform, arch } from "node:os"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { z } from "zod"
import { createControlRuntime } from "@mako/control-runtime"
import { createControlMcpServer } from "@mako/control-runtime/mcp"
import { invokeControlSession, readControlSession, serveControlSession } from "@mako/control-runtime/session"
// The same module instance the runtime loads, so the patch below sees every call it makes.
import { ownProfileChromiumFlags } from "@mako/control-runtime/chromium-flags"
import { BrowserConnection } from "../packages/control-runtime/dist/browser-connection.js"

const { values: flags } = parseArgs({
  options: { out: { type: "string" }, runs: { type: "string" }, only: { type: "string" }, visible: { type: "boolean" }, pause: { type: "string" }, three: { type: "string" } },
})
const RUNS = Number(flags.runs ?? 20)
if (!Number.isSafeInteger(RUNS) || RUNS < 1) throw new Error("--runs must be a positive integer")
const WARMUP = 3
const PAUSE_MS = Number(flags.pause ?? 0)
const candidates = [
  process.env.CHROMIUM_EXECUTABLE,
  // The system Chrome binary, never its profile: Chrome for Testing hangs on every http navigation on some Macs.
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/google-chrome",
]
const executable = candidates.find((path) => path && existsSync(path))
if (!executable) {
  console.log("Cannot benchmark actions: no Chromium found; set CHROMIUM_EXECUTABLE")
  process.exit(1)
}

// ---- Instrumentation -------------------------------------------------------------------------------------------

interface CdpCall {
  method: string
  start: number
  end: number
}
const cdpLog: CdpCall[] = []
const originalSend = BrowserConnection.prototype.send
// Every argument passes through: the fifth, an input's dispatch guard, says when an event left, and a click waits for it.
BrowserConnection.prototype.send = function (this: BrowserConnection, method, params, signal, sessionId, guard) {
  const call: CdpCall = { method, start: performance.now(), end: Number.NaN }
  cdpLog.push(call)
  const result = originalSend.call(this, method, params, signal, sessionId, guard)
  const done = () => {
    call.end = performance.now()
  }
  result.then(done, done)
  return result
}

interface Fired {
  delay: number
  at: number
}
const firedTimers: Fired[] = []
const originalSetTimeout = globalThis.setTimeout
// Only timers that fire count: a guard that is cleared (a request's timeout) never waited for anything.
// SAFETY: the wrapper takes and returns exactly what setTimeout does; Node has no string handlers to pass through.
globalThis.setTimeout = ((handler: (...args: unknown[]) => void, delay?: number, ...rest: unknown[]) => {
  const wanted = Number(delay ?? 0)
  if (wanted < 5) return originalSetTimeout(handler, delay, ...rest)
  return originalSetTimeout(
    (...args: unknown[]) => {
      firedTimers.push({ delay: wanted, at: performance.now() })
      handler(...args)
    },
    delay,
    ...rest
  )
}) as typeof setTimeout

/** Time covered by at least one interval, clipped to [from, to]. */
function covered(intervals: Array<[number, number]>, from: number, to: number): number {
  const clipped = intervals
    .map(([a, b]): [number, number] => [Math.max(a, from), Math.min(b, to)])
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0])
  let total = 0
  let end = -Infinity
  let start = -Infinity
  for (const [a, b] of clipped) {
    if (a > end) {
      if (end > start) total += end - start
      start = a
      end = b
    } else end = Math.max(end, b)
  }
  if (end > start) total += end - start
  return total
}

// ---- Fixture ---------------------------------------------------------------------------------------------------

const appPage = `<!doctype html><title>Bench app</title>
<style>body{font:14px system-ui;margin:20px} #filler div{height:40px;border-bottom:1px solid #ddd}</style>
<script>
window.__events = [];
const mark = (type) => window.__events.push({ type, t: performance.timeOrigin + performance.now() });
addEventListener("mousedown", () => mark("mousedown"), true);
addEventListener("mouseup", () => mark("mouseup"), true);
addEventListener("click", () => mark("click"), true);
addEventListener("input", () => mark("input"), true);
addEventListener("keydown", () => mark("keydown"), true);
addEventListener("wheel", () => mark("wheel"), { capture: true, passive: true });
window.count = 0;
</script>
<main>
<button id="inc" onclick="window.count++;document.getElementById('out').textContent='Count '+window.count">Increment</button>
<span id="out">Count 0</span>
<button id="later" onclick="document.getElementById('status').textContent='Working';setTimeout(()=>document.getElementById('status').textContent='Done '+(window.saved=(window.saved||0)+1),150)">Save later</button>
<span id="status">Idle</span>
<p><label>Name <input id="name" aria-label="Name"></label></p>
<p><a href="/next">Next page</a></p>
<div id="filler">${Array.from({ length: 200 }, (_, i) => `<div>Row ${i}</div>`).join("")}</div>
</main>`
const nextPage = `<!doctype html><title>Bench next</title><link rel="stylesheet" href="/style.css">
<main><h1>Next</h1><img src="/pixel.png" width="10" height="10" alt="pixel"><p>Loaded.</p></main>`
// The only files the scene loads from the three.js build, so a request never names a path of its own.
const threeFiles = new Map(["three.module.js", "three.core.js"].map((name) => [`/three/${name}`, name]))
const scenePage = `<!doctype html><title>Bench scene</title><style>html,body{margin:0;overflow:hidden;background:#000}</style>
<button id="poke" style="position:fixed;left:8px;top:8px;z-index:1">Poke</button>
<script type="module">
import * as THREE from "/three/three.module.js";
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(innerWidth, innerHeight); document.body.appendChild(renderer.domElement);
const scene = new THREE.Scene(); const camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.1, 100); camera.position.z = 30;
scene.add(new THREE.HemisphereLight(0xffffff, 0x334455, 2));
const geometry = new THREE.TorusKnotGeometry(1, 0.3, 128, 32);
const meshes = [];
for (let i = 0; i < 400; i++) { const m = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: new THREE.Color().setHSL(i / 400, 0.6, 0.5), roughness: 0.4, metalness: 0.3 })); m.position.set((i % 20 - 10) * 2.5, (Math.floor(i / 20) - 10) * 2.5, 0); scene.add(m); meshes.push(m) }
window.sceneFrames = 0;
function tick(t) { for (const m of meshes) { m.rotation.x = t / 700; m.rotation.y = t / 900 } renderer.render(scene, camera); window.sceneFrames++; requestAnimationFrame(tick) }
requestAnimationFrame(tick);
const gl = renderer.getContext(); const info = gl.getExtension("WEBGL_debug_renderer_info");
window.glRenderer = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
</script>`
const pixel = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64"
)
const server = createServer((request, response) => {
  const path = (request.url ?? "/").split("?")[0]
  // A small, fixed server delay makes navigation's load depend on subresources, as real pages do.
  const send = (type: string, body: string | Buffer, delayMs = 0) =>
    originalSetTimeout(() => {
      response.writeHead(200, { "content-type": type, "cache-control": "no-store" })
      response.end(body)
    }, delayMs)
  if (path === "/app") send("text/html", appPage)
  else if (path === "/next") send("text/html", nextPage)
  else if (path === "/style.css") send("text/css", "h1{color:#345}", 20)
  else if (path === "/pixel.png") send("image/png", pixel, 20)
  else if (path === "/scene") send("text/html", scenePage)
  else if (flags.three && threeFiles.has(path))
    void readFile(join(flags.three, threeFiles.get(path) ?? "")).then(
      (body) => send("text/javascript", body),
      () => {
        response.writeHead(404)
        response.end()
      }
    )
  else {
    response.writeHead(404)
    response.end()
  }
})
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
// SAFETY: a server listening on a TCP port reports an AddressInfo, never a pipe name.
const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

// ---- Browser and runtime ---------------------------------------------------------------------------------------

const root = await mkdtemp(join(tmpdir(), "mako-bench-control-actions-"))
const chromium = spawn(
  executable,
  [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${join(root, "profile")}`,
    ...ownProfileChromiumFlags(),
    "--no-first-run",
    "--no-default-browser-check",
    "--window-size=1280,800",
    // A container without user namespaces can't start Chromium's sandbox; its runs say so in their flags.
    ...(process.env.CHROMIUM_FLAGS?.split(" ").filter(Boolean) ?? []),
    "about:blank",
  ],
  { stdio: ["ignore", "ignore", "pipe"] }
)
// A run that throws still ends its browser, so a failed run never leaves a headless Chromium behind.
process.on("exit", () => chromium.kill("SIGKILL"))
const endpoint = await new Promise<string>((done, fail) => {
  let stderr = ""
  const timer = originalSetTimeout(() => fail(new Error("Chromium startup timed out")), 20_000)
  chromium.once("exit", () => fail(new Error("Chromium exited before its endpoint")))
  chromium.stderr.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString()).slice(-16_384)
    const match = /DevTools listening on (ws:\/\/\S+)/.exec(stderr)
    if (match) {
      clearTimeout(timer)
      done(match[1]!)
    }
  })
})
const runtime = createControlRuntime({
  artifacts: join(root, "artifacts"),
  browsers: [{ id: "bench", name: "Bench Chromium", endpoint: async () => endpoint }],
})
const owner = await serveControlSession(runtime)
const descriptor = await readControlSession(owner.file)
const mcp = createControlMcpServer((operation, signal) =>
  invokeControlSession(descriptor, operation, signal ?? new AbortController().signal)
)
const client = new Client({ name: "bench-control-actions", version: "1" })
const [agentSide, serverSide] = InMemoryTransport.createLinkedPair()
await mcp.connect(serverSide)
await client.connect(agentSide)
const toolResult = z.object({
  isError: z.boolean().optional(),
  content: z.array(z.looseObject({ type: z.string(), text: z.string().optional() })),
})
async function runCell(code: string) {
  return toolResult.parse(await client.callTool({ name: "js", arguments: { code, timeout_ms: 30_000 } }))
}
async function js(code: string) {
  const result = await runCell(code)
  const text = result.content
    .filter((block) => block.type === "text")
    .map((block) => block.text ?? "")
    .join("\n")
  if (result.isError) throw new Error(text)
  return text
}
const lastLine = (text: string) => text.trim().split("\n").at(-1) ?? ""

// ---- Flows -----------------------------------------------------------------------------------------------------

interface Flow {
  name: string
  /** Run before each timed call; not timed. */
  setup?: string
  /** The timed SDK call. */
  call: string
  /** Returns true when the call had its effect. Not timed. */
  check: string
  /** Page event whose arrival time is reported, if the call sends input. */
  event?: string
  pixels?: boolean
}
const app = `${origin}/app`
const reset = `await state.tab.navigate(${JSON.stringify(app)}); await state.tab.evaluate("window.scrollTo(0,0)")`
const flows: Flow[] = [
  {
    name: "observe",
    setup: `state.label = await state.tab.evaluate("document.getElementById('inc').textContent='Fresh '+Math.random()")`,
    call: "state.observation = await state.tab.observe()",
    check: "state.observation.nodes.some(node => node.name === state.label && node.role === 'button' && node.ref)",
  },
  {
    name: "click by locator",
    setup: `state.before = await state.tab.evaluate("window.__events.length=0, window.count")`,
    call: `await state.tab.locator({role:"button",name:"Increment"}).click()`,
    check: `(await state.tab.evaluate("window.count")) === state.before + 1`,
    event: "click",
  },
  {
    name: "click by ref",
    setup: `state.before = await state.tab.evaluate("window.__events.length=0, window.count"); state.ref = (await state.tab.observe({match:{role:"button",name:"Increment"}})).nodes[0].ref`,
    call: "await state.tab.click(state.ref)",
    check: `(await state.tab.evaluate("window.count")) === state.before + 1`,
    event: "click",
  },
  {
    name: "click at a point",
    setup: `state.before = await state.tab.evaluate("window.__events.length=0, window.count"); state.at = await state.tab.evaluate("(()=>{const r=document.getElementById('inc').getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()"); state.shot = await state.tab.screenshot()`,
    call: "await state.tab.click({...state.at, view: state.shot.view})",
    check: `(await state.tab.evaluate("window.count")) === state.before + 1`,
    event: "click",
  },
  {
    name: "setValue by locator",
    setup: `state.text = "hello " + Math.random().toString(36).slice(2, 8); await state.tab.evaluate("window.__events.length=0, document.getElementById('name').value=''")`,
    call: `await state.tab.locator({role:"textbox",name:"Name"}).setValue(state.text)`,
    check: `(await state.tab.evaluate("document.getElementById('name').value")) === state.text`,
    event: "input",
  },
  {
    name: "pressKey into focused field",
    setup: `await state.tab.evaluate("window.__events.length=0, document.getElementById('name').value='', document.getElementById('name').focus()")`,
    call: `await state.tab.pressKey("a")`,
    check: `(await state.tab.evaluate("document.getElementById('name').value")) === "a"`,
    event: "keydown",
  },
  {
    name: "scroll 600 px",
    setup: `await state.tab.evaluate("window.__events.length=0, window.scrollTo(0,0)")`,
    call: "await state.tab.scroll({deltaY:600})",
    check: `(await state.tab.evaluate("window.scrollY")) >= 590`,
    event: "wheel",
  },
  {
    name: "navigate (load)",
    call: `await state.tab.navigate(${JSON.stringify(`${origin}/next`)})`,
    check: `(await state.tab.evaluate("location.pathname + ':' + document.readyState")) === "/next:complete"`,
  },
  {
    name: "screenshot",
    setup: `state.red = 255 - (state.red ?? 0); await state.tab.evaluate((red) => {
      const patch = document.createElement("div")
      patch.style.cssText = "position:fixed;inset:0 auto auto 0;width:64px;height:64px;background:rgb("+red+",0,0)"
      document.body.append(patch)
    }, state.red)`,
    call: "state.shot = await state.tab.screenshot()",
    check: "!!state.shot.view && state.shot.data.length > 0 && state.shot.coordinates.imageWidth > 0 && state.shot.coordinates.imageHeight > 0",
    pixels: true,
  },
  {
    name: "click then waitFor text (page answers in 150 ms)",
    setup: `state.later = (await state.tab.evaluate("window.__events.length=0, window.saved||0")) + 1`,
    call: `await state.tab.locator({role:"button",name:"Save later"}).click(); await state.tab.waitFor({text:"Done " + state.later})`,
    check: `(await state.tab.evaluate("document.getElementById('status').textContent")) === "Done " + state.later`,
    event: "click",
  },
  {
    name: "click then observe (a typical step)",
    setup: `state.before = await state.tab.evaluate("window.__events.length=0, window.count")`,
    call: `await state.tab.locator({role:"button",name:"Increment"}).click(); state.observation = await state.tab.observe()`,
    check: `(await state.tab.evaluate("window.count")) === state.before + 1 && state.observation.nodes.some(node => node.name === "Count " + (state.before + 1))`,
    event: "click",
  },
]

interface Sample {
  trip: number
  sdk: number
  cdpCalls: number
  cdpBusy: number
  cdpSum: number
  sleeps: number
  sleepCount: number
  other: number
  toEvent: number | null
  afterEvent: number | null
  ok: boolean
}
interface Spread {
  p50: number
  p95: number
  max: number
}
const round = (value: number) => Math.round(value * 10) / 10
function spread(values: number[]): Spread {
  const sorted = [...values].sort((a, b) => a - b)
  const at = (fraction: number) => sorted[Math.min(sorted.length - 1, Math.floor(fraction * sorted.length))] ?? Number.NaN
  return { p50: round(at(0.5)), p95: round(at(0.95)), max: round(sorted.at(-1) ?? Number.NaN) }
}

const opened = await js(
  `await control.connectBrowser("bench"); state.tab = await control.openTab({browser:"bench", url:${JSON.stringify(app)}${flags.visible ? ", background:false" : ""}}); await state.tab.waitFor({text:"Count 0"}); return "ok"`
)
if (!opened.includes("ok")) throw new Error(opened)

// Whether the agent's tab is hidden decides how fast its own timers run, so every run says which it measured.
const pageTimer = z
  .object({ timer150: z.number(), visibility: z.string() })
  .parse(
    JSON.parse(
      lastLine(
        await js(
          `const r = await state.tab.evaluate("new Promise(r=>{const t=performance.now();setTimeout(()=>r(JSON.stringify({timer150:Math.round(performance.now()-t), visibility:document.visibilityState})),150)})"); return r`
        )
      )
    )
  )
console.log(`Tab ${pageTimer.visibility}${flags.visible ? " (opened in the foreground)" : " (opened in the background, the default)"}: a 150 ms page timer fired after ${pageTimer.timer150} ms`)
const results: Record<string, { samples: Sample[]; methods: Record<string, number>; spreads: Record<string, Spread>; failures: number }> = {}
const only = flags.only ? new RegExp(flags.only, "i") : undefined
for (const flow of flows) {
  if (only && !only.test(flow.name)) continue
  const samples: Sample[] = []
  const methods: Record<string, number> = {}
  for (let run = -WARMUP; run < RUNS; run++) {
    await js(`${reset}; ${flow.setup ?? ""}; return "ready"`)
    // --pause: the agent stopped to think after setting up, so its action finds the page as a pause leaves it.
    if (PAUSE_MS > 0) await new Promise((resolve) => originalSetTimeout(resolve, PAUSE_MS))
    cdpLog.length = 0
    firedTimers.length = 0
    const hostStart = performance.timeOrigin + performance.now()
    const start = performance.now()
    const text = await js(`const started = performance.now(); ${flow.call}; return performance.now() - started`)
    const end = performance.now()
    const hostEnd = performance.timeOrigin + end
    const sdk = Number(lastLine(text))
    const calls = cdpLog.filter((call) => call.start >= start && call.start <= end)
    const busy = covered(
      calls.map((call): [number, number] => [call.start, Number.isNaN(call.end) ? end : call.end]),
      start,
      end
    )
    const timers = firedTimers.filter((timer) => timer.at >= start && timer.at <= end)
    const sleeps = timers.reduce((sum, timer) => sum + timer.delay, 0)
    let ok = lastLine(await js(`const ok = ${flow.check}; return ok`)) === "true"
    if (flow.pixels) {
      // Check the picture the agent actually got, outside the timed call. Each navigation changes the marker.
      const shot = await runCell("emitImage(state.shot); return state.red")
      const bytes = z.string().parse(shot.content.find((block) => block.type === "image")?.data)
      const pixel = await sharp(Buffer.from(bytes, "base64")).extract({ left: 16, top: 16, width: 1, height: 1 }).raw().toBuffer()
      const expected = Number(lastLine(shot.content.map((block) => block.text ?? "").join("\n").trim()))
      ok &&= !shot.isError && Math.abs(pixel[0]! - expected) <= 4 && pixel[1]! <= 4 && pixel[2]! <= 4
    }
    if (flow.event === "click") {
      const order = lastLine(await js(`return await state.tab.evaluate("window.__events.map(e=>e.type).join(',')")`))
      ok &&= order === "mousedown,mouseup,click"
    }
    let toEvent: number | null = null
    let afterEvent: number | null = null
    if (flow.event) {
      const at = Number(
        lastLine(await js(`const t = await state.tab.evaluate("(window.__events.find(e=>e.type==='${flow.event}')||{t:null}).t"); return t ?? "null"`))
      )
      if (Number.isFinite(at) && at > 0) {
        toEvent = at - hostStart
        afterEvent = hostEnd - at
      }
    }
    if (flow.event && toEvent === null) ok = false
    if (run < 0) {
      if (!ok) throw new Error(`Warmup failed for ${flow.name}`)
      continue
    }
    for (const call of calls) methods[call.method] = (methods[call.method] ?? 0) + 1
    samples.push({
      trip: end - start,
      sdk,
      cdpCalls: calls.length,
      cdpBusy: busy,
      cdpSum: calls.reduce((sum, call) => sum + ((Number.isNaN(call.end) ? end : call.end) - call.start), 0),
      sleeps,
      sleepCount: timers.length,
      other: end - start - busy,
      toEvent,
      afterEvent,
      ok,
    })
  }
  for (const method of Object.keys(methods)) methods[method] = round(methods[method]! / samples.length)
  const present = (values: Array<number | null>) => values.filter((value): value is number => value !== null)
  results[flow.name] = {
    samples,
    methods,
    failures: samples.filter((s) => !s.ok).length,
    spreads: {
      trip: spread(samples.map((s) => s.trip)),
      sdk: spread(samples.map((s) => s.sdk)),
      cdpCalls: spread(samples.map((s) => s.cdpCalls)),
      cdpBusy: spread(samples.map((s) => s.cdpBusy)),
      sleeps: spread(samples.map((s) => s.sleeps)),
      other: spread(samples.map((s) => s.other)),
      ...(present(samples.map((s) => s.toEvent)).length > 0 && {
        toEvent: spread(present(samples.map((s) => s.toEvent))),
        afterEvent: spread(present(samples.map((s) => s.afterEvent))),
      }),
    },
  }
  const { spreads, failures } = results[flow.name]!
  const show = (key: string) => {
    const value = spreads[key]
    return value ? `${value.p50}/${value.p95}` : "-"
  }
  console.log(
    `${flow.name.padEnd(48)} trip ${show("trip").padStart(13)}  sdk ${show("sdk").padStart(13)}  cdp ${show("cdpCalls").padStart(7)} calls ${show("cdpBusy").padStart(11)} ms  sleeps ${show("sleeps").padStart(11)}  other ${show("other").padStart(11)}  →event ${show("toEvent").padStart(11)}  event→ret ${show("afterEvent").padStart(11)}  fail ${failures}/${samples.length}`
  )
}

let sceneResult: { renderer: string; idleFps: number; actingFps?: number; pausedFps?: number } | undefined
// The step the scene phase is on, so a software renderer too slow to answer within a cell's 30 s names where it stopped.
let sceneStep = "load"
if (flags.three) {
  try {
    // Each phase counts the frames the page drew over two seconds, read on the page's own counter.
    const frames = async () => Number(lastLine(await js(`const n = await state.tab.evaluate("window.sceneFrames"); return n`)))
    await js(`await state.tab.navigate(${JSON.stringify(`${origin}/scene`)}); await state.tab.waitFor({selector:"canvas"}); return "ok"`)
    await new Promise((resolve) => originalSetTimeout(resolve, 2_500))
    sceneStep = "renderer"
    const renderer = lastLine(await js(`const r = await state.tab.evaluate("window.glRenderer"); return r`))
    const phase = async (during: () => Promise<void>) => {
      const before = await frames()
      const started = performance.now()
      await during()
      return round(((await frames()) - before) / ((performance.now() - started) / 1000))
    }
    const idle = () => new Promise<void>((resolve) => originalSetTimeout(resolve, 2_000))
    sceneStep = "idle"
    const idleFps = await phase(idle)
    // Under software GL the scene draws a frame every few seconds, and every screenshot waits for one, so the acting
    // phase would measure the renderer rather than the agent. Below 5 fps the scene result is the idle rate alone.
    if (idleFps < 5) sceneResult = { renderer, idleFps }
    else {
      sceneStep = "acting"
      // An agent working on the page: a click every 200 ms for two seconds, each after a small screenshot.
      const actingFps = await phase(async () => {
        const until = performance.now() + 2_000
        while (performance.now() < until) {
          await js(`await state.tab.click({x:20,y:20,view:(await state.tab.screenshot({maxSide:256})).view}); return "ok"`)
          await new Promise((resolve) => originalSetTimeout(resolve, 200))
        }
      })
      await idle()
      sceneResult = { renderer, idleFps, actingFps, pausedFps: await phase(idle) }
    }
    console.log(
      sceneResult.actingFps === undefined
        ? `three.js scene (${renderer}): ${idleFps} fps idle, too slow to measure while the agent acts`
        : `three.js scene (${renderer}): ${idleFps} fps idle, ${sceneResult.actingFps} fps while the agent acts, ${sceneResult.pausedFps} fps two seconds after it pauses`,
    )
  } catch (error) {
    if (!(error instanceof Error)) throw error
    console.log(`three.js scene: not measured, the ${sceneStep} step got no answer (${error.message.split("\n")[0]})`)
  }
}

const environment = {
  platform: platform(),
  arch: arch(),
  cpus: cpus().length,
  cpu: cpus()[0]?.model,
  loadavg: loadavg().map(round),
  browser: z
    .object({ Browser: z.string() })
    .safeParse(await fetch(`http://${new URL(endpoint).host}/json/version`).then((r) => r.json()).catch(() => null)).data?.Browser,
  runs: RUNS,
  visible: flags.visible === true,
  pauseMs: PAUSE_MS,
  chromiumFlags: [...ownProfileChromiumFlags(), process.env.CHROMIUM_FLAGS].filter(Boolean).join(" "),
  pageTimer,
}
console.log(`\n${environment.platform}/${environment.arch}, ${environment.cpus} CPUs, load ${environment.loadavg.join(" ")}; p50/p95 ms over ${RUNS} runs each`)
if (flags.out) await writeFile(flags.out, JSON.stringify({ environment, results, scene: sceneResult }, null, 2))

await client.close().catch(() => {})
await mcp.close().catch(() => {})
await owner.close()
await runtime.close?.()
chromium.kill("SIGKILL")
server.close()
await rm(root, { recursive: true, force: true }).catch(() => {})
process.exit(!Object.keys(results).length || Object.values(results).some((flow) => flow.failures) || (flags.three && !sceneResult) ? 1 : 0)
