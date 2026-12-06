import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { manualDevUpdates } from "../electron/dev-updates.mjs"
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, capturedPage, navigate, withMotion } from "./lib/test-window.mjs"

/**
 * A project's environment variables, against the production components and the fixture desk: Settings › Projects ›
 * Environment lists each by name, scope and when it was written, never a value; Add takes a name, a hidden value and
 * who gets it; Replace writes a new value without showing the old and says quietly when the running Threads have it;
 * Delete asks once; and the project can be turned on for this Mac. Screenshots of each, dark and light, stay in the
 * printed directory.
 */

if (process.versions.electron) {
  void checkWindow().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const { uiVite } = await import("./lib/ui-vite.mjs")
  const root = testScratch("mako-project-variables-ui-")
  const server = await uiVite({
    cacheDir: join(root, "cache"),
    define: { "import.meta.env.MAKO_MANUAL_RELOAD": "true" },
    plugins: [manualDevUpdates()],
    server: { host: "127.0.0.1", port: 0 },
  })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-project-variables-check", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_UI_TEST_ROOT: root, MAKO_UI_TEST_URL: server.resolvedUrls.local[0] }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((resolveExit, reject) => {
      child.once("error", reject)
      child.once("exit", (code) => resolveExit(code ?? 1))
    })
  } finally {
    await server.close()
  }
}

async function checkWindow() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_UI_TEST_ROOT
  const base = process.env.MAKO_UI_TEST_URL
  app.setPath("userData", join(root, "profile"))
  withMotion(app)
  await app.whenReady()
  const window = new BrowserWindow({ width: 1280, height: 1240, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  atSize(window, 1280, 1240)
  const page = window.webContents
  page.debugger.attach("1.3")
  const watchdog = setTimeout(() => {
    console.error("Project variables UI verification exceeded its 240-second limit")
    app.exit(1)
  }, 240_000)
  page.on("console-message", (details) => {
    if (details.level === "error") console.error(`[ui] ${details.message}`)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const frames = () => evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))")
  const settle = async () => {
    // The fixture desk's own toasts, such as its deliberately broken plugin, aren't what's shown here.
    await evaluate(`(() => { if (!document.getElementById('hide-toasts')) document.head.insertAdjacentHTML('beforeend', '<style id="hide-toasts">[data-sonner-toaster]{display:none!important}</style>'); return true })()`)
    await evaluate("document.fonts.ready.then(() => true)")
    await evaluate(`Promise.all(document.getAnimations().filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {}))).then(() => true)`)
    await frames()
  }
  /** The whole window, and a crop around `around` when given. */
  const capture = async (name, around) => {
    await settle()
    await writeFile(join(root, `${name}.png`), (await capturedPage(page)).toPNG())
    if (!around) return
    const rect = await evaluate(`(() => {
      const nodes = ${JSON.stringify(around)}.flatMap(selector => [...document.querySelectorAll(selector)])
      if (!nodes.length) return null
      const rects = nodes.map(node => node.getBoundingClientRect())
      const pad = 24
      const x = Math.max(0, Math.floor(Math.min(...rects.map(r => r.left)) - pad))
      const y = Math.max(0, Math.floor(Math.min(...rects.map(r => r.top)) - pad))
      return { x, y, width: Math.min(innerWidth - x, Math.ceil(Math.max(...rects.map(r => r.right)) + pad - x)), height: Math.min(innerHeight - y, Math.ceil(Math.max(...rects.map(r => r.bottom)) + pad - y)) }
    })()`)
    if (rect) await writeFile(join(root, `${name}-crop.png`), (await capturedPage(page, rect)).toPNG())
  }
  const theme = async (next) => {
    await evaluate(`import('/src/state/prefs.ts').then(({prefsStore}) => prefsStore.set({theme: ${JSON.stringify(next)}}))`)
    await evaluate(`new Promise(resolve => { const check = () => document.documentElement.classList.contains('light') === ${next === "light"} ? resolve(true) : requestAnimationFrame(check); check() })`)
  }
  const both = async (name, around) => {
    await capture(name, around)
    await theme("light")
    await capture(`${name}-light`, around)
    await theme("dark")
  }
  const until = async (code, label = code) => {
    const deadline = Date.now() + 30_000
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) {
        await capture("failure")
        throw new Error(`UI condition timed out: ${label}`)
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 30))
    }
  }
  const point = (selector) =>
    evaluate(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); if (!node) throw new Error('Missing target ' + ${JSON.stringify(selector)}); const r = node.getBoundingClientRect(); return {x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2)} })()`)
  const press = async (selector, button) => {
    const at = await point(selector)
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", ...at })
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mousePressed", button, clickCount: 1, ...at })
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseReleased", button, clickCount: 1, ...at })
  }
  const click = (selector) => press(selector, "left")
  const type = (text) => page.debugger.sendCommand("Input.insertText", { text })
  const enter = async () => {
    await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" })
    await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 })
  }
  const part = `document.querySelector('[data-project-part="Variables"]')`
  const partText = () => evaluate(`(${part})?.innerText.replace(/\\s+/g, ' ') ?? ''`)
  /** Settings › Projects on the mock's own project, at its environment. */
  const environmentPage = async (query = "") => {
    await navigate(window, `${base}?mock&cloud=signed-in&invited${query}`)
    await evaluate(`import('/src/state/prefs.ts').then(({prefsStore}) => prefsStore.set({railGrouping: 'project', railWidth: 264, theme: 'dark'}))`)
    await until(`Boolean(document.querySelector('.composer-input'))`, "the desk")
    await evaluate(`import('/src/state/project-settings.ts').then(({openProjectSettings}) => { openProjectSettings('/Users/you/mako', 'environment'); return true })`)
    await until(`Boolean(${part}) && document.querySelectorAll('[data-variable]').length > 0`, "the project's variables")
    await evaluate(`(() => { const section = document.querySelector('[data-project-part="Environment"]'); section.dataset.check = 'environment'; section.scrollIntoView({ block: 'start' }); return true })()`)
  }

  // 1. The table: names, scopes and when, the person's own that the project's overrides faded, no value anywhere.
  await environmentPage()
  let text = await partText()
  for (const expected of ["DATABASE_URL", "STRIPE_SECRET_KEY", "OPENAI_API_KEY", "FEATURE_FLAGS", "Project", "Personal", "Thread", "The project’s wins here", "on the web", "Use on this Mac", "Replace", "Delete", "Add"])
    assert.ok(text.includes(expected), `the part says ${expected}: ${text}`)
  await both("variables-table", ['[data-check="environment"]'])

  // 2. Add: a name, a hidden value, who gets it; saved, it's a row, and its value is nowhere on the page.
  await click('[data-variables-action="add"]')
  await until(`Boolean(document.querySelector('[data-variables-form]'))`, "the form")
  await type("sentry dsn")
  await click('[data-variables-form] input[type="password"]')
  await type("https-sentry-secret-91f0")
  await both("variables-add", ['[data-check="environment"]'])
  assert.equal(await evaluate(`document.querySelector('[data-variables-form] input[aria-label="Name"]').value`), "SENTRY_DSN", "a name is written as a shell names it")
  await click('[data-variables-action="save"]')
  await until(`Boolean(document.querySelector('[data-variable="SENTRY_DSN"]'))`, "the new row")
  assert.ok(!(await evaluate("document.body.innerHTML")).includes("https-sentry-secret-91f0"), "no value is anywhere on the page")

  // 3. Replace: a new value, never the old; the quiet word says when the running Threads have it.
  await click('[data-variable="DATABASE_URL"] [data-variable-action="replace"]')
  await until(`Boolean(document.querySelector('[data-variable="DATABASE_URL"] input[type="password"]'))`, "the value field")
  assert.equal(await evaluate(`document.querySelector('[data-variable="DATABASE_URL"] input[type="password"]').value`), "", "the old value isn't shown")
  await type("postgres-replaced-secret-1c2d")
  await enter()
  await until(`document.querySelector('[data-variables-said]')?.innerText.includes('running Threads within')`, "the quiet word")
  assert.ok(!(await evaluate("document.body.innerHTML")).includes("postgres-replaced-secret-1c2d"))
  await both("variables-replaced", ['[data-check="environment"]'])

  // 4. Delete asks once, then the row goes.
  await click('[data-variable="OPENAI_API_KEY"] [data-variable-action="delete"]')
  await until(`document.querySelector('[data-variable="OPENAI_API_KEY"]')?.innerText.includes('Delete OPENAI_API_KEY?')`, "the question")
  await both("variables-delete", ['[data-check="environment"]'])
  await click('[data-variable="OPENAI_API_KEY"] [data-variable-action="delete-confirm"]')
  await until(`!document.querySelector('[data-variable="OPENAI_API_KEY"]')`, "the row gone")

  // 5. This Mac turned on.
  await click('[data-project-part="Variables"] [role="switch"]')
  await until(`document.querySelector('[data-project-part="Variables"] [role="switch"]')?.getAttribute('aria-checked') === 'true'`, "on for this Mac")

  // 6. None yet, and signed out: what to do, never a dead end.
  await navigate(window, `${base}?mock&cloud=signed-in&invited&variables=none`)
  await until(`Boolean(document.querySelector('.composer-input'))`, "the desk")
  await evaluate(`import('/src/state/project-settings.ts').then(({openProjectSettings}) => { openProjectSettings('/Users/you/mako', 'environment'); return true })`)
  await until(`(${part})?.innerText.includes('None yet')`, "none yet")
  await evaluate(`(() => { const section = document.querySelector('[data-project-part="Environment"]'); section.dataset.check = 'environment'; section.scrollIntoView({ block: 'start' }); return true })()`)
  await both("variables-none", ['[data-check="environment"]'])
  text = await partText()
  assert.ok(text.includes("Add"), text)

  console.log(`Screenshots: ${root}`)
  clearTimeout(watchdog)
  app.exit(0)
}
