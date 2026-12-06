// Measures Electron main, renderer and host during a scripted session of a built Mako checkout on a scratch profile.
//   cd <tree> && npx tsx /tmp/perf-electron-scratch/measure.mjs <tree> <out> [--phases=startup,idle,turn,switch,files,terminal] [--churn=300]
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdir, readFile, writeFile, cp } from "node:fs/promises"
import { readdirSync, readlinkSync } from "node:fs"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

const tree = resolve(process.argv[2])
const out = resolve(process.argv[3])
const flag = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
const phases = (flag("phases") ?? "startup,idle,turn,switch,files,terminal").split(",")
const CHURN = Number(flag("churn") ?? 300)
const { PackagedApp } = await import(join(tree, "scripts/lib/packaged-app.mjs"))
const { default: WebSocket } = await import(join(tree, "node_modules/ws/index.js"))
await mkdir(out, { recursive: true })

const workspace = join(out, "project")
await mkdir(workspace, { recursive: true })
await cp(process.env.MEASURE_MEDIA ?? join(process.env.HOME, "perf-electron-proof/media"), join(workspace, "media"), { recursive: true })
await writeFile(join(workspace, "README.md"), "A scratch project for measuring Mako's desktop.\n")
const git = (...args) => execFileSync("git", ["-C", workspace, ...args], { stdio: "pipe" })
try { git("rev-parse", "HEAD") } catch { git("init", "-q", "-b", "main"); git("add", "-A"); git("-c", "user.name=fixture", "-c", "user.email=fixture@example.com", "commit", "-q", "-m", "fixture") }

const INSPECT = 9300 + Math.floor(Math.random() * 500)
const packagedApp = flag("app")
const electronBin = join(tree, "node_modules/electron/dist", (await readFile(join(tree, "node_modules/electron/path.txt"), "utf8")).trim())
const spawnedAt = Date.now()
const pkg = packagedApp
  ? new PackagedApp({ executable: join(packagedApp, "Contents/MacOS/Mako"), args: [`--inspect=127.0.0.1:${INSPECT}`], root: out, workspace })
  : new PackagedApp({ executable: electronBin, args: [`--inspect=127.0.0.1:${INSPECT}`, tree], env: { MAKO_PROD: "1" }, root: out, workspace })
const report = { tree, startedAt: new Date().toISOString(), phases: {} }

// ---- main-process inspector
let main
async function connectMain() {
  for (let i = 0; i < 150; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${INSPECT}/json/list`)).json()
      const ws = new WebSocket(list[0].webSocketDebuggerUrl)
      await new Promise((r, j) => { ws.once("open", r); ws.once("error", j) })
      let n = 0
      const pending = new Map()
      ws.on("message", (d) => { const m = JSON.parse(d.toString()); if (m.id) { pending.get(m.id)?.(m); pending.delete(m.id) } })
      return {
        ws,
        async eval(expression) {
          const id = ++n
          const reply = await new Promise((r) => { pending.set(id, r); ws.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } })) })
          if (reply.error || reply.result?.exceptionDetails) {
            const alive = (() => { try { process.kill(pkg.child.pid, 0); return true } catch { return false } })()
            const log = await readFile(join(pkg.clientFolder, "logs", "desktop.log"), "utf8").catch(() => "")
            console.log("main eval failed", JSON.stringify(reply.error ?? reply.result.exceptionDetails).slice(0, 400), "main alive:", alive, "exit:", pkg.child?.exitCode, pkg.child?.signalCode, "\n" + log.split("\n").slice(-25).join("\n"))
            return null
          }
          return reply.result.result.value
        },
      }
    } catch { await delay(100) }
  }
  console.log("no main inspector: main's own counters are skipped")
  const none = { ws: { close() {} }, async eval() { return null } }
  return none
}

const PROBE = `(() => {
  if (globalThis.__perf) return "again"
  const { monitorEventLoopDelay, performance } = process.getBuiltinModule("node:perf_hooks")
  const dc = process.getBuiltinModule("node:diagnostics_channel")
  const electron = process.getBuiltinModule("node:module").createRequire(process.execPath)("electron")
  const size = (v) => v === undefined ? 0 : typeof v === "string" ? v.length : (v instanceof Uint8Array ? v.byteLength : JSON.stringify(v)?.length ?? 0)
  let s
  const fresh = () => ({ at: performance.now(), cpu: process.cpuUsage(), sends: {}, sendBytes: 0, sendCount: 0, invokes: {}, invokeCount: 0, invokeArgBytes: 0, invokeReplyBytes: 0, invokeMs: [], http: {}, holds: [], maxSendBytes: 0 })
  const h = monitorEventLoopDelay({ resolution: 5 }); h.enable()
  s = fresh()
  // Holds: a 10 ms ticker that arrives late.
  let last = performance.now()
  setInterval(() => { const now = performance.now(); const gap = now - last - 10; if (gap > 30) s.holds.push(Math.round(gap)); last = now }, 10).unref()
  const proto = Object.getPrototypeOf(electron.webContents.getAllWebContents()[0] ?? {})
  if (proto.send && !proto.__perfSend) {
    const send = proto.send
    proto.__perfSend = true
    proto.send = function (channel, ...args) { const b = size(args[0]); s.sends[channel] = (s.sends[channel] ?? 0) + 1; s.sendCount++; s.sendBytes += b; if (b > s.maxSendBytes) s.maxSendBytes = b; return send.call(this, channel, ...args) }
  }
  const handlers = electron.ipcMain._invokeHandlers
  for (const [channel, fn] of handlers) handlers.set(channel, async (event, ...args) => {
    const t = performance.now(); s.invokes[channel] = (s.invokes[channel] ?? 0) + 1; s.invokeCount++; s.invokeArgBytes += size(args)
    try { const r = await fn(event, ...args); s.invokeReplyBytes += size(r); return r } finally { s.invokeMs.push(performance.now() - t) }
  })
  dc.subscribe("http.client.request.start", ({ request }) => { const p = "/" + (request.path ?? "").split("?")[0].split("/")[1]; s.http[p] = (s.http[p] ?? 0) + 1 })
  const pct = (a, p) => { if (!a.length) return 0; const b = [...a].sort((x, y) => x - y); return Math.round(b[Math.min(b.length - 1, Math.floor(p * b.length))] * 10) / 10 }
  globalThis.__perf = {
    reset() { h.reset(); s = fresh(); return true },
    read() {
      const secs = (performance.now() - s.at) / 1000
      const cpu = process.cpuUsage(s.cpu)
      const metrics = electron.app.getAppMetrics().map((m) => ({ pid: m.pid, type: m.type, name: m.name, cpuSec: m.cpu.cumulativeCPUUsage, wsMB: Math.round(m.memory.workingSetSize / 1024) }))
      const mem = process.memoryUsage()
      return {
        secs: Math.round(secs * 10) / 10,
        mainCpuPct: Math.round((cpu.user + cpu.system) / 1e4 / secs * 10) / 10,
        eld: { p50: Math.round(h.percentile(50) / 1e5) / 10, p99: Math.round(h.percentile(99) / 1e5) / 10, max: Math.round(h.max / 1e5) / 10 },
        holds: s.holds.length, longestHold: Math.max(0, ...s.holds), holds100: s.holds.filter((x) => x >= 100).length,
        sends: s.sends, sendCount: s.sendCount, sendsPerSec: Math.round(s.sendCount / secs * 10) / 10, sendKB: Math.round(s.sendBytes / 1024), maxSendKB: Math.round(s.maxSendBytes / 1024),
        invokes: s.invokes, invokeCount: s.invokeCount, invokesPerSec: Math.round(s.invokeCount / secs * 10) / 10, invokeArgKB: Math.round(s.invokeArgBytes / 1024), invokeReplyKB: Math.round(s.invokeReplyBytes / 1024),
        invokeMs: { p50: pct(s.invokeMs, 0.5), p95: pct(s.invokeMs, 0.95), max: pct(s.invokeMs, 1) },
        http: s.http,
        mainHeapMB: Math.round(mem.heapUsed / 1048576), mainRssMB: Math.round(mem.rss / 1048576), mainExternalMB: Math.round(mem.external / 1048576),
        windows: electron.BrowserWindow.getAllWindows().map((w) => ({ id: w.id, visible: w.isVisible(), title: w.getTitle() })),
        webContents: electron.webContents.getAllWebContents().map((w) => ({ id: w.id, type: w.getType(), url: w.getURL().slice(0, 80), pid: w.getOSProcessId() })),
        metrics,
      }
    },
    timing() { return { timeOrigin: performance.timeOrigin, nodeTiming: performance.nodeTiming.toJSON(), now: performance.now() } },
  }
  return "installed"
})()`

function fds(pid) {
  if (!pid) return null
  if (process.platform === "linux") {
    try {
      const by = { total: 0 }
      for (const fd of readdirSync(`/proc/${pid}/fd`)) {
        let target = "?"
        try { target = readlinkSync(`/proc/${pid}/fd/${fd}`) } catch {}
        const kind = target.startsWith("socket:") ? "socket" : target.startsWith("pipe:") ? "pipe" : target.startsWith("anon_inode:") ? target.slice(11) : target.startsWith("/dev/shm") || target.includes("memfd:") ? "shm" : target.startsWith("/") ? "file" : "other"
        by[kind] = (by[kind] ?? 0) + 1
        by.total++
      }
      return by
    } catch { return null }
  }
  try {
    const lines = execFileSync("lsof", ["-n", "-p", String(pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().split("\n").slice(1)
    const real = lines.filter((l) => /^\S+\s+\d+\s+\S+\s+\d+/.test(l))
    const by = {}
    for (const l of real) { const t = l.split(/\s+/)[4]; by[t] = (by[t] ?? 0) + 1 }
    return { total: real.length, ...by }
  } catch { return null }
}
const cpuSeconds = (pid) => { try { const t = execFileSync("ps", ["-o", "time=", "-p", String(pid)], { encoding: "utf8" }).trim().replace(/^(\d+)-/, (_, d) => `${Number(d) * 24}:`); return t.split(":").reduce((a, x) => a * 60 + Number(x), 0) } catch { return null } }
/** The window's renderer: from main's own list, or else the main process's child of type renderer. */
function rendererOf(mainPid) {
  try { return Number(execFileSync("pgrep", ["-P", String(mainPid), "-f", "--type=renderer"], { encoding: "utf8" }).trim().split("\n")[0]) || undefined } catch { return undefined }
}
const rssMB = (pid) => { try { return Math.round(Number(execFileSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }).trim()) / 1024) } catch { return null } }

let rendererPid
async function snapshot(label) {
  const m = (await main.eval("globalThis.__perf?.read()")) ?? { webContents: [], metrics: [] }
  const mainPid = pkg.child.pid
  rendererPid = m.webContents.find((w) => w.type === "window")?.pid ?? rendererOf(mainPid)
  const hostPid = pkg.hostPid
  const sample = { label, ...m, fds: { main: fds(mainPid), renderer: fds(rendererPid), host: fds(hostPid) }, rss: { main: rssMB(mainPid), renderer: rssMB(rendererPid), host: rssMB(hostPid) }, hostCpuSec: cpuSeconds(hostPid) }
  return sample
}
async function phase(name, run) {
  if (!phases.includes(name)) return
  console.log(`-- ${name}`)
  const hostCpu = cpuSeconds(pkg.hostPid)
  const metricsBefore = (await main.eval("globalThis.__perf?.read()"))?.metrics ?? []
  await main.eval("globalThis.__perf?.reset()")
  const t = Date.now()
  const extra = await run()
  const s = await snapshot(name)
  s.wallSec = (Date.now() - t) / 1000
  s.hostCpuPct = Math.round((s.hostCpuSec - hostCpu) / s.wallSec * 1000) / 10
  s.processCpuPct = s.metrics.map((x) => { const b = metricsBefore.find((y) => y.pid === x.pid); return { type: x.type, pid: x.pid, pct: b ? Math.round((x.cpuSec - b.cpuSec) / s.wallSec * 1000) / 10 : null, wsMB: x.wsMB } })
  delete s.metrics
  s.extra = extra
  report.phases[name] = s
  console.log(JSON.stringify({ name, secs: s.secs, mainCpuPct: s.mainCpuPct, eld: s.eld, holds: s.holds, longestHold: s.longestHold, sendsPerSec: s.sendsPerSec, sendKB: s.sendKB, invokes: s.invokeCount, invokeMs: s.invokeMs, http: s.http, fds: { m: s.fds.main?.total, r: s.fds.renderer?.total, h: s.fds.host?.total }, rss: s.rss, procs: s.processCpuPct }))
  await writeFile(join(out, "report.json"), JSON.stringify(report, null, 2))
}

const evalR = (e) => pkg.evaluate(e)
try {
  const mainWait = connectMain().then(async (m) => { main = m; await m.eval(PROBE).catch(() => undefined) })
  const launched = await pkg.start()
  await mainWait
  // The probe may have run before the first window existed; install again now that one does.
  await main.eval("delete globalThis.__perf; 0")
  console.log("probe", await main.eval(PROBE))
  if (process.env.MEASURE_GC) console.log("gc exposed:", await pkg.evaluate("typeof gc"))
  report.launch = launched

  // ---- startup
  {
    const timing = (await main.eval("globalThis.__perf?.timing()")) ?? {}
    const paint = await evalR(`(() => ({ timeOrigin: performance.timeOrigin, paints: performance.getEntriesByType("paint").map((p) => [p.name, p.startTime]), nav: performance.getEntriesByType("navigation").map((n) => ({ domInteractive: n.domInteractive, domContentLoaded: n.domContentLoadedEventEnd, load: n.loadEventEnd }))[0] }))()`)
    const log = await readFile(join(pkg.clientFolder, "logs", "desktop.log"), "utf8").catch(() => "")
    report.startup = { spawnedAt, mainTimeOrigin: timing.timeOrigin, nodeTiming: timing.nodeTiming, rendererTimeOrigin: paint.timeOrigin, paints: paint.paints, nav: paint.nav,
      mainOriginToRendererOriginMs: Math.round(paint.timeOrigin - timing.timeOrigin),
      spawnToFcpMs: Math.round(paint.timeOrigin + (paint.paints.find((p) => p[0] === "first-contentful-paint")?.[1] ?? 0) - spawnedAt),
      spawnToComposerMs: launched ? Date.now() - spawnedAt : null, desktopLogHead: log.split("\n").slice(0, 12) }
    console.log("startup", JSON.stringify(report.startup))
  }
  await phase("idle", async () => { await delay(15_000) })

  const conversations = []
  await phase("turn", async () => {
    const t0 = Date.now()
    const conversationId = randomUUID(); const requestId = randomUUID()
    conversations.push(conversationId)
    await pkg.bridge("liveStart", ["claude", workspace, { conversationId, title: "Measure stream", initialRequest: { id: requestId, text: "Without using any tools, write a numbered list of 120 short lines, each a different fact about rivers. Then stop.", attachments: [] } }])
    let status
    for (const end = Date.now() + 240_000; Date.now() < end;) {
      const snap = await pkg.bridge("liveSnapshot", [conversationId]).catch(() => undefined)
      status = snap?.requests?.find((r) => r.id === requestId)?.status
      if (["completed", "failed", "uncertain", "interrupted"].includes(status)) break
      await delay(1000)
    }
    return { status, turnMs: Date.now() - t0 }
  })

  if (phases.includes("switch")) {
    // Two more Threads to move between, started quietly.
    for (let i = 0; i < 2; i++) {
      const conversationId = randomUUID(); const requestId = randomUUID()
      conversations.push(conversationId)
      await pkg.bridge("liveStart", ["claude", workspace, { conversationId, title: `Measure ${i}`, initialRequest: { id: requestId, text: `Reply with the single word ok${i}.`, attachments: [] } }])
    }
    await delay(15_000)
  }
  await phase("switch", async () => {
    const ids = await evalR(`[...document.querySelectorAll("[data-thread-row]")].map((e) => e.getAttribute("data-thread-id"))`)
    let clicks = 0
    for (let round = 0; round < 10; round++)
      for (const id of ids) {
        await evalR(`(() => { const e = document.querySelector('[data-thread-row][data-thread-id="${id}"]'); e?.click(); return Boolean(e) })()`)
        clicks++
        await delay(400)
      }
    return { rows: ids.length, clicks }
  })

  await phase("files", async () => {
    const samples = []
    const files = ["media/big.mp4", "media/clip.mp4", ...Array.from({ length: 12 }, (_, i) => `media/img${i + 1}.png`)]
    for (let round = 0; round < CHURN; round++) {
      await evalR(`(async () => {
        const root = ${JSON.stringify(workspace)}
        const box = document.createElement("div"); box.style.cssText = "position:fixed;left:0;top:0;width:320px;height:200px;opacity:0.01;z-index:-1"; document.body.append(box)
        const waits = []
        for (const f of ${JSON.stringify(files)}) {
          const url = window.mako.resolveFileUrl("mako-file://workspace//" + (root + "/" + f).split("/").filter(Boolean).map(encodeURIComponent).join("/"))
          if (f.endsWith(".mp4")) { const v = document.createElement("video"); v.muted = true; v.preload = "auto"; v.src = url; box.append(v); waits.push(new Promise((r) => { v.onloadeddata = r; v.onerror = r; setTimeout(r, 1500) }).then(() => { v.currentTime = 10 + Math.random() * 15 })) }
          else { const img = new Image(); img.src = url + "&r=" + Math.random(); box.append(img); waits.push(img.decode().catch(() => undefined)) }
        }
        await Promise.all(waits)
        await new Promise((r) => setTimeout(r, 150))
        box.remove()
        return true
      })()`)
      if (round % Math.max(50, Math.round(CHURN / 10)) === Math.max(50, Math.round(CHURN / 10)) - 1 || round === 0) {
        const m = (await main.eval("globalThis.__perf?.read()")) ?? { webContents: [] }
        const rPid = m.webContents.find((w) => w.type === "window")?.pid ?? rendererOf(pkg.child.pid)
        samples.push({ round: round + 1, mainFds: fds(pkg.child.pid)?.total, mainUnix: fds(pkg.child.pid)?.unix ?? 0, rendererFds: fds(rPid), hostFds: fds(pkg.hostPid)?.total, mainRss: rssMB(pkg.child.pid), rendererRss: rssMB(rPid), hostRss: rssMB(pkg.hostPid), mainHeap: m.mainHeapMB, http: m.http })
        console.log("files", JSON.stringify(samples.at(-1)))
      }
    }
    await delay(5000)
    const m = (await main.eval("globalThis.__perf?.read()")) ?? {}
    samples.push({ round: "settled+5s", mainFds: fds(pkg.child.pid)?.total, mainUnix: fds(pkg.child.pid)?.unix ?? 0, hostFds: fds(pkg.hostPid)?.total, mainRss: rssMB(pkg.child.pid), hostRss: rssMB(pkg.hostPid), mainHeap: m.mainHeapMB })
    console.log("files", JSON.stringify(samples.at(-1)))
    return { samples }
  })

  await phase("terminal", async () => {
    const session = await pkg.bridge("terminalCreate", [{ cwd: workspace, cols: 120, rows: 40 }])
    await pkg.bridge("terminalAttach", [session.id])
    await pkg.bridge("terminalWrite", [session.id, "for i in $(seq 1 40000); do echo line $i of the terminal measurement; done\r"])
    await delay(15_000)
    await pkg.bridge("terminalKill", [session.id]).catch(() => undefined)
    return { session: session.id }
  })
  await phase("hop", async () => {
    const N = 300
    const viaWindow = await evalR(`(async () => { const t = []; for (let i = 0; i < ${N}; i++) { const s = performance.now(); await window.mako.pauseAllState(); t.push(performance.now() - s) } t.sort((a, b) => a - b); return { p50: t[${N} >> 1], p95: t[Math.floor(${N} * 0.95)], mean: t.reduce((a, b) => a + b) / ${N} } })()`)
    const { runtimeLocation } = await import(join(tree, "packages/host/src/transport/service.ts"))
    const { invokeRuntimeEncoded } = await import(join(tree, "packages/host/src/transport/connection.ts"))
    const socket = runtimeLocation(pkg.profile).socket
    const t = []
    for (let i = 0; i < N; i++) { const s = performance.now(); await invokeRuntimeEncoded(socket, "hop-probe", "mako:pause-all-state", []); t.push(performance.now() - s) }
    t.sort((a, b) => a - b)
    const direct = { p50: t[N >> 1], p95: t[Math.floor(N * 0.95)], mean: t.reduce((a, b) => a + b) / N }
    console.log("hop", JSON.stringify({ viaWindow, direct }))
    return { viaWindow, direct }
  })
  report.final = await snapshot("final")
  await writeFile(join(out, "report.json"), JSON.stringify(report, null, 2))
  console.log("final", JSON.stringify({ fds: report.final.fds, rss: report.final.rss, windows: report.final.windows, webContents: report.final.webContents }))
} finally {
  try { main?.ws.close() } catch {}
  await pkg.stop()
}
process.exit(0)
