// CI starts this with Node directly, past the .npmrc that loads the guard into what npm starts: it seals itself first.
import "./lib/harness-launch-guard.mjs?seal-only"
import { spawn } from "node:child_process"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

/**
 * A UI shard's first Electron start and first page load, made once before its checks and timed: on a fresh Mac runner
 * whichever check came first paid for Electron's first start, the shared dev server's first compile and Vite's
 * optimizing of the dependencies it finds (about 90 s, run 43362332623), and a page loaded during that optimizing is
 * reloaded under it. It opens, both at once, the desk each of the shard's servers serves (`MAKO_UI_VITE_URL`, and the one that reloads
 * by hand at `MAKO_UI_VITE_MANUAL_URL`, `?mock`), waits until it draws the desk's composer, and prints how long Electron
 * took to start and each page to draw, to the job's summary too. Each server optimizes on its own: a check that was the
 * first to load the manual server's desk found it re-optimizing ("optimized dependencies changed") and was left on
 * "Failed to fetch dynamically imported module". A page left that way here is loaded again, which is what this is for.
 *
 *   MAKO_UI_VITE_URL=http://127.0.0.1:5310/ MAKO_UI_VITE_MANUAL_URL=http://127.0.0.1:5311/ node scripts/ci-ui-warm.mjs
 */
const bases = [process.env.MAKO_UI_VITE_URL, process.env.MAKO_UI_VITE_MANUAL_URL].filter(Boolean)
if (!process.env.MAKO_UI_VITE_URL) throw new Error("MAKO_UI_VITE_URL names the served renderer")
const LIMIT_MS = 5 * 60_000

const app = await mkdtemp(join(tmpdir(), "mako-ui-warm-"))
await writeFile(join(app, "package.json"), JSON.stringify({ name: "mako-ui-warm", main: "main.cjs" }))
await writeFile(join(app, "main.cjs"), `
const { app, BrowserWindow } = require("electron")
const began = Date.now()
app.whenReady().then(async () => {
  const ready = Date.now() - began
  // Each server in a window of its own, at once: one after the other, the second waited out the first's 15 s compile.
  const drawn = await Promise.all(JSON.parse(process.env.MAKO_UI_WARM_BASES).map(async (base) => {
    const win = new BrowserWindow({ show: false, width: 1352, height: 847 })
    const loading = Date.now()
    let state = "loading"
    while (state !== "drawn" && Date.now() - loading < 120000) {
      if (state !== "waiting") await win.loadURL(base + "?mock&app=apex").catch(() => undefined)
      await new Promise((next) => setTimeout(next, 100))
      state = await win.webContents.executeJavaScript("document.querySelector('.composer-input, .composer-box') ? 'drawn' : /Failed to fetch dynamically imported module/.test(document.body?.innerText ?? '') ? 'failed' : 'waiting'").catch(() => "failed")
    }
    return { base, drawnMs: Date.now() - loading, drew: state === "drawn" }
  }))
  console.log(JSON.stringify({ readyMs: ready, drawn }))
  app.exit(drawn.every((each) => each.drew) ? 0 : 1)
})
`)

const started = Date.now()
const child = spawn(resolve("node_modules/.bin/electron"), [app], { stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, ELECTRON_RUN_AS_NODE: "", MAKO_UI_WARM_BASES: JSON.stringify(bases) } })
let out = ""
child.stdout.on("data", (chunk) => (out += chunk))
const limit = setTimeout(() => child.kill("SIGKILL"), LIMIT_MS)
const code = await new Promise((done) => child.once("exit", done))
clearTimeout(limit)
await rm(app, { recursive: true, force: true })
const line = `UI warm-up: Electron launched and drew the desk of each server in ${Math.round((Date.now() - started) / 1000)} s (${out.trim().split("\n").at(-1) ?? "no reading"})`
console.log(line)
if (process.env.GITHUB_STEP_SUMMARY) {
  const { appendFile } = await import("node:fs/promises")
  await appendFile(process.env.GITHUB_STEP_SUMMARY, `${line}\n`)
}
process.exit(code === 0 ? 0 : 1)
