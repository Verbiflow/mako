import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { electronExit, guardElectronCheck } from "./lib/electron-check.mjs"
import { atSize, withMotion } from "./lib/test-window.mjs"
import { testScratch } from "./lib/test-scratch.mjs"

/**
 * Compact tool calls (`denseTools`) in Settings › Conversation, on the production Settings and the mock bridge: the row
 * is there, off by default; a trusted click on its switch turns the preference on and back off; and searching Settings
 * for "compact" or "tool calls" finds the section. Screenshots go to `MAKO_UI_SHOTS` (else the printed scratch folder).
 */

if (process.versions.electron) {
  void checkWindow().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const { createServer } = await import("vite")
  const root = testScratch("mako-compact-tools-ui-")
  const server = await createServer({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**"] } } })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-compact-tools-check", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_UI_TEST_ROOT: root, MAKO_UI_TEST_URL: server.resolvedUrls.local[0] }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((resolveExit, reject) => {
      child.once("error", reject)
      child.once("exit", (code, signal) => resolveExit(electronExit("The compact tool calls UI check", code, signal)))
    })
  } finally {
    await server.close()
  }
}

async function checkWindow() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_UI_TEST_ROOT
  const base = process.env.MAKO_UI_TEST_URL
  const shots = process.env.MAKO_UI_SHOTS ?? join(root, "shots")
  await mkdir(shots, { recursive: true })
  console.log(`Screenshots: ${shots}`)
  app.setPath("userData", join(root, "profile"))
  app.dock?.hide()
  withMotion(app)
  await app.whenReady()
  const window = atSize(new BrowserWindow({ width: 1352, height: 847, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } }), 1352, 847)
  const page = window.webContents
  page.debugger.attach("1.3")
  const guard = guardElectronCheck({ app, page, name: "The compact tool calls UI check", ms: 120_000 })
  page.on("console-message", (details) => {
    if (details.level === "error") console.error(`[ui] ${details.message}`)
  })
  const send = (method, params) => page.debugger.sendCommand(method, params)
  const evaluate = (code) => page.executeJavaScript(code)
  const frames = () => evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))")
  const capture = async (name) => {
    await evaluate("document.fonts.ready.then(() => true)")
    await frames()
    await writeFile(join(shots, name), (await page.capturePage()).toPNG())
  }
  const until = async (code, label = code, ms = 15_000) => {
    guard.at(label)
    const deadline = Date.now() + ms
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) {
        await capture(`failure-${label.replace(/[^a-z0-9]+/gi, "-").slice(0, 40)}.png`)
        throw new Error(`UI condition timed out: ${label}`)
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 30))
    }
  }
  const click = async (selector) => {
    const point = await evaluate(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); node.scrollIntoView({ block: 'center' }); const r = node.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } })()`)
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point })
    await send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, ...point })
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...point })
  }
  const dense = () => evaluate("import('/src/state/prefs.ts').then(({ prefsStore }) => prefsStore.get().denseTools)")
  const SWITCH = `[role=switch][aria-label="Compact tool calls"]`

  await window.loadURL(`${base}?mock&plugins=none`)
  await until(`document.querySelector('[data-rail-threads-heading]') !== null`, "the rail draws")
  await evaluate(`import('/src/state/prefs.ts').then(({ prefsStore }) => { prefsStore.set({ theme: 'dark' }); return true })`)

  await evaluate(`window.dispatchEvent(new CustomEvent('mako:settings', { detail: 'transcript' })); true`)
  await until(`document.querySelector(${JSON.stringify(SWITCH)}) !== null`, "Settings › Conversation shows Compact tool calls")
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(SWITCH)}).getAttribute('aria-checked')`), "false", "off by default")
  assert.equal(await dense(), false, "the preference starts off")
  await click(SWITCH)
  await until(`document.querySelector(${JSON.stringify(SWITCH)}).getAttribute('aria-checked') === 'true'`, "the switch turns on")
  assert.equal(await dense(), true, "the switch turns denseTools on")
  console.log("PASS: Settings › Conversation's Compact tool calls turns denseTools on")
  await capture("01-compact-tool-calls-on-dark.png")
  await evaluate(`import('/src/state/prefs.ts').then(({ prefsStore }) => { prefsStore.set({ theme: 'light' }); return true })`)
  await capture("02-compact-tool-calls-on-light.png")
  await click(SWITCH)
  await until(`document.querySelector(${JSON.stringify(SWITCH)}).getAttribute('aria-checked') === 'false'`, "the switch turns off")
  assert.equal(await dense(), false, "and off again")
  console.log("PASS: and back off")

  // Settings' own search finds the section by the row's words.
  for (const words of ["compact", "tool calls"]) {
    await evaluate(`(() => { const field = document.querySelector('input[aria-label="Search settings"]'); field.focus(); field.select(); return true })()`)
    await send("Input.insertText", { text: words })
    await until(`(() => { const listed = [...document.querySelectorAll('[data-settings-section]')].map((node) => node.dataset.settingsSection); return listed.includes('transcript') && !listed.includes('git') })()`, `searching "${words}" lists Conversation, not every section`)
    console.log(`PASS: searching Settings for "${words}" finds Conversation`)
  }

  guard.done()
  app.exit(0)
}
