import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { capturedPage } from "./lib/test-window.mjs"

// How long an Apex's Thread takes to open with its Overview drawn, on the mock bridge's Apex scene, for 12, 65 and
// 200 Fins (`&fincount=`): from the click on its rail row to its Overview counting every Fin, and the longest task
// the renderer ran meanwhile. Five opens each, the median printed. Not a check: numbers for a person to read.
//
//   node scripts/bench-apex-open-ui.mjs <out> [--port 20043]
if (process.versions.electron) {
  void shoot().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const args = process.argv.slice(2)
  const out = resolve(args.find((arg) => !arg.startsWith("--") && args[args.indexOf(arg) - 1] !== "--port") ?? "apex-open-bench")
  const port = Number(args[args.indexOf("--port") + 1]) || 20043
  const { createServer } = await import("vite")
  const { default: electronPath } = await import("electron")
  await mkdir(join(out, "electron"), { recursive: true })
  const server = await createServer({ server: { host: "127.0.0.1", port, strictPort: true, watch: null } })
  await server.listen()
  await writeFile(join(out, "electron", "package.json"), JSON.stringify({ name: "mako-apex-open-bench", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_BENCH_OUT: out, MAKO_BENCH_URL: `http://127.0.0.1:${port}/` }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(electronPath, [join(out, "electron")], { env, stdio: "inherit" })
    process.exitCode = await new Promise((done, fail) => {
      child.once("error", fail)
      child.once("exit", (code) => done(code ?? 1))
    })
  } finally {
    await server.close()
  }
  console.log(`Apex open bench: ${out}`)
}

async function shoot() {
  const { app, BrowserWindow } = await import("electron")
  const out = process.env.MAKO_BENCH_OUT
  const base = process.env.MAKO_BENCH_URL
  app.setPath("userData", join(out, "electron", "profile"))
  await app.whenReady()
  const window = new BrowserWindow({ width: 1440, height: 900, show: false, webPreferences: { contextIsolation: true, backgroundThrottling: false } })
  const page = window.webContents
  const evaluate = (code) => page.executeJavaScript(code)
  const pause = (ms) => new Promise((done) => setTimeout(done, ms))
  const until = async (code, what) => {
    const end = Date.now() + 30_000
    while (!(await evaluate(code))) {
      if (Date.now() > end) throw new Error(`Timed out: ${what}`)
      await pause(20)
    }
  }
  const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
  const results = {}
  for (const count of [12, 65, 200]) {
    const opens = []
    const longest = []
    for (let run = 0; run < 5; run += 1) {
      await window.loadURL(`${base}?mock&app=apex&idle=1${count === 12 ? "" : `&fincount=${count}`}`)
      await until("document.querySelectorAll('[data-thread-row]').length > 1", "the desk")
      // Start elsewhere, so the click opens the Apex's Thread from cold in this window.
      await evaluate("[...document.querySelectorAll('[data-thread-row]')].find((row) => !row.innerText.includes('Mobile polish')).click(); true")
      await pause(800)
      const took = await evaluate(`new Promise((done) => {
        const tasks = []
        const observer = new PerformanceObserver((list) => { for (const entry of list.getEntries()) tasks.push(entry.duration) })
        observer.observe({ entryTypes: ["longtask"] })
        const started = performance.now()
        ;[...document.querySelectorAll('[data-thread-row]')].find((row) => row.innerText.includes('Mobile polish')).click()
        const check = () => {
          const fins = document.querySelector('.companion-panel [data-apex-fins]')?.dataset.apexFins
          if (fins === String(${count}) && document.querySelector('[data-shiver]')) {
            requestAnimationFrame(() => requestAnimationFrame(() => { observer.disconnect(); done({ ms: Math.round(performance.now() - started), longest: Math.round(Math.max(0, ...tasks)) }) }))
          } else setTimeout(check, 5)
        }
        check()
      })`)
      opens.push(took.ms)
      longest.push(took.longest)
    }
    results[count] = { medianMs: median(opens), opens, medianLongestTaskMs: median(longest) }
    console.log("OPEN", count, JSON.stringify(results[count]))
  }
  // The phone: the Apex's screen through the phone's own pieces, at a phone's size, tapped from its list.
  window.setSize(390, 844)
  for (const count of [12, 65]) {
    const opens = []
    for (let run = 0; run < 5; run += 1) {
      await window.loadURL(`${new URL("scripts/phone-apex.html", base).href}?app=apex&theme=dark${count === 12 ? "" : `&fincount=${count}`}`)
      await until("[...document.querySelectorAll('[data-thread]')].some((row) => row.innerText.includes('Mobile polish'))", "the phone's list")
      if (run === 0) await writeFile(join(out, `phone-list-${count}.png`), (await capturedPage(page)).toPNG())
      const took = await evaluate(`new Promise((done) => {
        const started = performance.now()
        ;[...document.querySelectorAll('[data-thread]')].find((row) => row.innerText.includes('Mobile polish')).click()
        const check = () => document.querySelector('[data-thread-screen]') && document.querySelector('[data-phone-digest]')
          ? requestAnimationFrame(() => requestAnimationFrame(() => done(Math.round(performance.now() - started))))
          : setTimeout(check, 5)
        check()
      })`)
      opens.push(took)
      if (run === 0) {
        await pause(400)
        await writeFile(join(out, `phone-apex-${count}.png`), (await capturedPage(page)).toPNG())
      }
    }
    results[`phone-${count}`] = { medianMs: median(opens), opens }
    console.log("PHONE", count, JSON.stringify(results[`phone-${count}`]))
  }
  await writeFile(join(out, "results.json"), JSON.stringify(results, null, 2))
  const { app: done } = await import("electron")
  done.exit(0)
}
