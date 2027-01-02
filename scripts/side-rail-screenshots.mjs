import { withoutAccounts } from "./lib/account-variables.mjs"
import { spawn } from "node:child_process"
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { capturedPage } from "./lib/test-window.mjs"

// The right rail and the title bar's right cluster on the mock bridge, in light and dark: each panel of the rail
// (Changes, Pull requests and Issues, Files, Control, Setup, an Apex's Overview), the title bar with a turn running and
// this Mac kept awake, and a tab under the pointer with its tooltip. Fixture data only, from a scratch profile and home,
// so a shot holds no path or project of the person's. Writes the PNGs into <out>.
//
//   node scripts/side-rail-screenshots.mjs <out> [--port 20041] [--tabs: only the tab bar at three widths]
if (process.versions.electron) {
  void shoot().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const args = process.argv.slice(2)
  const out = resolve(args.find((arg) => !arg.startsWith("--") && args[args.indexOf(arg) - 1] !== "--port") ?? "side-rail-screenshots")
  const port = Number(args[args.indexOf("--port") + 1]) || 20041
  const { createServer } = await import("vite")
  const { default: electronPath } = await import("electron")
  const scratch = await mkdtemp(join(tmpdir(), "mako-side-rail-shots-"))
  await mkdir(out, { recursive: true })
  // Production's title bar: Reload UI and the preview's button stand where a packaged build draws them.
  const server = await createServer({ define: { "import.meta.env.MAKO_MANUAL_RELOAD": "true" }, server: { fs: { allow: [resolve("."), await realpath("node_modules/@fontsource-variable/geist/files")] }, host: "127.0.0.1", port, strictPort: true, hmr: false, watch: null } })
  await server.listen()
  await writeFile(join(scratch, "package.json"), JSON.stringify({ name: "mako-side-rail-screenshots", main: fileURLToPath(import.meta.url) }))
  const env = { ...withoutAccounts(process.env), ...(args.includes("--tabs") && { MAKO_SHOTS_ONLY: "tabs" }), HOME: join(scratch, "home"), MAKO_SHOTS: out, MAKO_SHOTS_SCRATCH: scratch, MAKO_SHOTS_URL: `http://127.0.0.1:${port}/` }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(electronPath, [scratch], { env, stdio: "inherit" })
    process.exitCode = await new Promise((done, fail) => {
      child.once("error", fail)
      child.once("exit", (code) => done(code ?? 1))
    })
  } finally {
    await server.close()
  }
  console.log(`Right rail screenshots: ${out}`)
}

async function shoot() {
  const { app, BrowserWindow, nativeTheme } = await import("electron")
  const out = process.env.MAKO_SHOTS
  const base = process.env.MAKO_SHOTS_URL
  app.setPath("userData", join(process.env.MAKO_SHOTS_SCRATCH, "profile"))
  await app.whenReady()
  const window = new BrowserWindow({ width: 1440, height: 900, show: false, webPreferences: { contextIsolation: true, backgroundThrottling: false } })
  const page = window.webContents
  page.debugger.attach("1.3")
  await window.loadURL("about:blank")
  await page.debugger.sendCommand("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false })
  const evaluate = (code) => page.executeJavaScript(code)
  const pause = (ms) => new Promise((done) => setTimeout(done, ms))
  const until = async (code, what) => {
    const end = Date.now() + 20_000
    while (!(await evaluate(code).catch(() => false))) {
      if (Date.now() > end) {
        await writeFile(join(out, "timed-out.png"), (await capturedPage(page)).toPNG())
        throw new Error(`Timed out: ${what}`)
      }
      await pause(50)
    }
  }
  const box = (selector) => evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.floor(r.x), y: Math.floor(r.y), width: Math.ceil(r.width), height: Math.ceil(r.height) } })()`)
  let theme = "dark"
  const paint = () => evaluate(`(() => { document.documentElement.classList.toggle("light", ${theme === "light"}); document.documentElement.classList.toggle("dark", ${theme === "dark"}); document.documentElement.style.colorScheme = "${theme}"; document.querySelectorAll("[data-sonner-toast]").forEach((toast) => toast.remove()); return true })()`)
  const capture = async (name, selector, pad) => {
    await evaluate("document.fonts.ready.then(() => true)")
    await paint()
    await pause(450)
    let area = selector ? await box(selector) : undefined
    if (area && pad) area = { ...area, ...pad(area) }
    await writeFile(join(out, `${name}-${theme}.png`), (await capturedPage(page, area)).toPNG())
  }
  const open = async (query) => {
    await window.loadURL(`${base}?mock${query}`).catch((error) => { if (!/ERR_ABORTED|ERR_FAILED/.test(String(error))) throw error })
    await until("document.querySelectorAll('[data-thread-row]').length > 0", `the desk (${query})`)
  }
  const tab = async (id) => {
    await until(`Boolean(document.querySelector('[data-side-rail] [data-surface-id=${id}]'))`, `the ${id} tab`)
    await evaluate(`document.querySelector('[data-side-rail] [data-surface-id=${id}]').click(); true`)
    await until(`document.querySelector('[data-side-rail] [aria-selected=true]')?.dataset.surfaceId === '${id}'`, `${id} open`)
  }
  const railOpen = async () => {
    if (!(await evaluate("Boolean(document.querySelector('[data-side-rail]'))"))) {
      await evaluate("document.querySelector('[aria-label*=\"right sidebar\"]')?.click(); true")
    }
    await until("Boolean(document.querySelector('[data-side-rail]'))", "the right rail")
  }

  const only = process.env.MAKO_SHOTS_ONLY
  for (const each of only === "tabs" ? [] : ["dark", "light"]) {
    theme = each
    nativeTheme.themeSource = each
    // The project of three repositories, a turn running, this Mac kept awake for it.
    await open("&awake=idle:3")
    await railOpen()
    await capture("window", undefined)
    // The title bar's right cluster, from the middle of the window to its edge.
    await capture("title-bar", "header", (area) => ({ x: Math.floor(area.width * 0.55), width: Math.ceil(area.width * 0.45) }))
    await tab("changes")
    await capture("changes", ".companion-panel")
    await tab("pulls")
    await until("document.querySelectorAll('[data-pulls-panel] [data-pull]').length > 0", "the pull requests")
    await capture("pulls", ".companion-panel")
    await evaluate("document.querySelector('[data-pulls-panel] [data-pull]').dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); true")
    await evaluate("document.querySelector('[data-side-rail] [data-pulls-issues]').click(); true")
    await until("document.querySelectorAll('[data-pulls-panel] [data-issue]').length > 0 || Boolean(document.querySelector('[data-board-empty]'))", "the issues")
    await capture("issues", ".companion-panel")
    await tab("files")
    await capture("files", ".companion-panel")
    await evaluate(`document.querySelector('[aria-label="More panels"]').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })); true`)
    await until(`[...document.querySelectorAll('[role=menuitem]')].some(row => row.textContent.startsWith('Control'))`, "Control in More panels")
    await evaluate(`[...document.querySelectorAll('[role=menuitem]')].find(row => row.textContent.startsWith('Control')).click(); true`)
    await until(`!!document.querySelector('[aria-label="Control preview"]')`, "the Control preview")
    await capture("control", ".companion-panel")
    if (await evaluate("Boolean(document.querySelector('[data-side-rail] [data-surface-id=setup]'))")) {
      await tab("setup")
      await pause(600)
      await capture("setup", ".companion-panel")
    }

    // An Apex: its Overview, with the Fins that need the person counted on its tab, and its turn running (Stop).
    await open("&app=apex&awake=idle:3")
    await evaluate("[...document.querySelectorAll('[data-thread-row]')].find((row) => row.innerText.includes('Mobile polish'))?.click(); true")
    await until("Boolean(document.querySelector('[data-shiver]'))", "the Apex's Thread")
    await railOpen()
    await tab("agents")
    await until("Boolean(document.querySelector('.companion-panel [data-apex-fins]'))", "the Overview")
    await capture("overview", ".companion-panel")
    await until("Boolean(document.querySelector('header button[aria-label=\"Stop\"]'))", "Stop, with the Apex's turn running")
    await capture("title-bar-running", "header", (area) => ({ x: Math.floor(area.width * 0.55), width: Math.ceil(area.width * 0.45) }))
    await tab("setup")
    await pause(600)
    await capture("setup-apex", ".companion-panel")

    // Each tab under the pointer in turn, its name, its count's words and its key in the tooltip: frames for a GIF
    // (`hover-<theme>-<n>.png`), the panel's top with room to its left where a tooltip can stand.
    const ids = await evaluate("[...document.querySelectorAll('[data-side-rail] [data-surface-id]')].map((tab) => tab.dataset.surfaceId)")
    const strip = async (name) => capture(name, ".companion-panel", (area) => ({ x: Math.max(0, area.x - 220), width: area.width + Math.min(220, area.x), height: 110 }))
    let frame = 0
    for (const id of ids) {
      const target = await box(`[data-side-rail] [data-surface-id=${id}]`)
      await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: target.x + target.width / 2, y: target.y + target.height / 2 })
      await until("Boolean(document.querySelector('[data-tab-tooltip]'))", `${id}'s tooltip`)
      await strip(`hover-${String(frame++).padStart(2, "0")}`)
      if (id === "changes") await strip("tab-tooltip")
    }
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: 10, y: 450 })
  }

  for (const each of ["dark", "light"]) {
    theme = each
    nativeTheme.themeSource = each
    // The tab bar at the rail's default width (420), its narrowest (340) and a wide one, on a project's rail (Changes
    // open, Pull requests its icon and count) and an Apex's: the open tab's name alone, every other tab its icon.
    for (const scene of ["project", "apex"]) {
      await open(`&awake=idle:3${scene === "apex" ? "&app=apex&idle=1" : ""}`)
      if (scene === "apex") {
        await evaluate("[...document.querySelectorAll('[data-thread-row]')].find((row) => row.innerText.includes('Mobile polish'))?.click(); true")
        await until("Boolean(document.querySelector('[data-shiver]'))", "the Apex's Thread")
      }
      await railOpen()
      await tab(scene === "apex" ? "agents" : "changes")
      // The rail slides in when it opens: shot once it stands.
      await pause(700)
      if (scene === "project") await capture("tabs-window", undefined)
      // The rail's default width is the stage's own inline width; the others are set over it, then it's put back.
      const given = await evaluate("document.querySelector('.companion-panel').style.width")
      for (const width of ["default", "narrow", "wide"]) {
        await evaluate(`document.querySelector('.companion-panel').style.width = ${JSON.stringify(width === "narrow" ? "340px" : width === "wide" ? "600px" : given)}; true`)
        await capture(`tabs-${scene}-${width}`, ".companion-panel", () => ({ height: 300 }))
      }
      await evaluate(`document.querySelector('.companion-panel').style.width = ${JSON.stringify(given)}; true`)
    }
  }
  console.log("PASS: every panel and the title bar shot, light and dark")
  app.exit(0)
}
