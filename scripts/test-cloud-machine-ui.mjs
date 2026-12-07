import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { manualDevUpdates } from "../electron/dev-updates.mjs"
import { testScratch } from "./lib/test-scratch.mjs"
import { capturedPage, navigate, pressPoint } from "./lib/test-window.mjs"

/**
 * A cloud Thread's machine as its person meets it, against the production components and the mock desk signed in with
 * the cloud: the Cloud chip's popover says the machine is asleep and wakes when sent to, keeps it awake for an hour on
 * a press, says what it is and how long it ran this week, and the recipe's setup on it, which didn't finish, with its
 * log and a run again that does. Settings › Usage › Across your account lists the week's machine time by Thread and how
 * many run now. Each is checked, and captured dark and light into `MAKO_UI_SHOTS` (or the printed directory) as
 * `cloud-machine-*.png`.
 */

if (process.versions.electron) {
  void checkWindow().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const { uiVite } = await import("./lib/ui-vite.mjs")
  const root = testScratch("mako-machine-controls-ui-")
  const server = await uiVite({
    cacheDir: join(root, "cache"),
    define: { "import.meta.env.MAKO_MANUAL_RELOAD": "true" },
    plugins: [manualDevUpdates()],
    server: { host: "127.0.0.1", port: 0 },
  })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-machine-controls-check", main: fileURLToPath(import.meta.url) }))
  const shots = process.env.MAKO_UI_SHOTS ?? root
  await mkdir(shots, { recursive: true })
  const env = { ...process.env, MAKO_UI_TEST_ROOT: root, MAKO_UI_SHOTS: shots, MAKO_UI_TEST_URL: server.resolvedUrls.local[0] }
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
  const shots = process.env.MAKO_UI_SHOTS
  const base = process.env.MAKO_UI_TEST_URL
  app.setPath("userData", join(root, "profile"))
  await app.whenReady()
  const window = new BrowserWindow({ width: 1600, height: 900, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  const page = window.webContents
  page.debugger.attach("1.3")
  const watchdog = setTimeout(() => {
    console.error("Cloud machine UI verification exceeded its 180-second limit")
    app.exit(1)
  }, 180_000)
  page.on("console-message", (details) => {
    if (details.level === "error") console.error(`[ui] ${details.message}`)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const frames = () => evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))")
  const settle = async () => {
    await evaluate(`(() => { if (!document.getElementById('hide-toasts')) document.head.insertAdjacentHTML('beforeend', '<style id="hide-toasts">[data-sonner-toaster]{display:none!important}</style>'); return true })()`)
    await evaluate("document.fonts.ready.then(() => true)")
    await evaluate(`Promise.all(document.getAnimations().filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {}))).then(() => true)`)
    await frames()
  }
  /** A crop around the nodes `around` matches, padded, as the person's eye takes it in. */
  const capture = async (name, around) => {
    await settle()
    const rect = await evaluate(`(() => {
      const nodes = ${JSON.stringify(around)}.flatMap(selector => [...document.querySelectorAll(selector)])
      if (!nodes.length) return null
      const rects = nodes.map(node => node.getBoundingClientRect())
      const pad = 28
      const x = Math.max(0, Math.floor(Math.min(...rects.map(r => r.left)) - pad))
      const y = Math.max(0, Math.floor(Math.min(...rects.map(r => r.top)) - pad))
      return { x, y, width: Math.min(innerWidth - x, Math.ceil(Math.max(...rects.map(r => r.right)) + pad - x)), height: Math.min(innerHeight - y, Math.ceil(Math.max(...rects.map(r => r.bottom)) + pad - y)) }
    })()`)
    assert.ok(rect, `nothing to capture for ${name}`)
    await writeFile(join(shots, `cloud-machine-${name}.png`), (await capturedPage(page, rect)).toPNG())
  }
  const theme = async (next) => {
    await evaluate(`import('/src/state/prefs.ts').then(({prefsStore}) => prefsStore.set({theme: ${JSON.stringify(next)}}))`)
    await evaluate(`new Promise(resolve => { const check = () => document.documentElement.classList.contains('light') === ${next === "light"} ? resolve(true) : requestAnimationFrame(check); check() })`)
  }
  const both = async (name, around) => {
    await capture(`${name}-dark`, around)
    await theme("light")
    await capture(`${name}-light`, around)
    await theme("dark")
  }
  /** What a failed wait leaves to read: where the Thread runs, what stands above its composer, and the open popover. */
  const WHERE_IT_STANDS = `JSON.stringify({ place: [...document.querySelectorAll('[data-run-place]')].map(node => node.dataset.runPlace), above: [...document.querySelectorAll('[data-thread-move], [data-thread-return]')].map(node => node.innerText.slice(0, 200)), popover: document.querySelector('[data-slot="popover-content"]')?.innerText.slice(0, 300) ?? null })`
  const until = async (code, label = code) => {
    const deadline = Date.now() + 30_000
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) throw new Error(`UI condition timed out: ${label}; the page then: ${await evaluate(WHERE_IT_STANDS)}`)
      await new Promise((resolveWait) => setTimeout(resolveWait, 30))
    }
  }
  const point = (selector) => pressPoint(page, selector)
  const click = async (selector) => {
    const at = await point(selector)
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", ...at })
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, ...at })
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...at })
  }
  const type = (text) => page.debugger.sendCommand("Input.insertText", { text })
  const enter = async () => {
    await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" })
    await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 })
  }
  const text = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)})?.innerText ?? null`)
  const POPOVER = '[data-slot="popover-content"]'
  const SECTION = "[data-cloud-machine-section]"
  const openChip = async () => {
    await click('[data-run-place="cloud"]')
    await until(`document.querySelector('${SECTION} [data-cloud-machine-state]')?.dataset.cloudMachineState !== "unknown"`, "the machine read")
    await until(`document.querySelector('${SECTION} [data-cloud-machine-setup]') !== null`, "its setup read")
  }

  // A Thread moved to the cloud, its machine asleep and its setup not finished.
  await navigate(window, `${base}?mock&cloud=signed-in&invited&making=fast&machine=asleep&setup=failed`)
  await evaluate(`import('/src/state/prefs.ts').then(({prefsStore}) => prefsStore.set({railGrouping: 'project', railWidth: 264, theme: 'dark', newThreadsInWorktree: true}))`)
  await until(`Boolean(document.querySelector('.composer-input')) && !document.querySelector('.composer-input').readOnly`, "the composer")
  await click(".composer-input")
  await type("Make the webhook retries back off exponentially")
  await enter()
  await until(`document.body.innerText.includes('Finished:')`, "the first turn ended")
  await click('[data-run-place="local"]')
  await until(`document.querySelector('[data-thread-move-offer]') !== null`, "the move offer")
  await click('[data-thread-move-offer]')
  await until(`document.querySelector('[data-run-place="cloud"]') !== null && !document.querySelector('[data-thread-move]')`, "moved to the cloud")
  await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: 900, y: 200 })

  // 1. The popover: asleep, what it is and its week, and the setup that didn't finish.
  await openChip()
  const section = await text(SECTION)
  assert.match(section, /Asleep · wakes when you send/)
  assert.match(section, /2 CPUs · 4 GB · 1 h 12 min this week/)
  assert.match(section, /Setup didn't finish: Install dependencies exited with 1/)
  assert.match(section, /Keep awake 1 h/)
  await both("popover-asleep", [POPOVER])

  // 2. Its log, opened in place.
  await click("[data-cloud-machine-setup-log]")
  await until(`document.querySelector('[data-cloud-machine-setup-log-text]') !== null`, "the log")
  assert.match(await text("[data-cloud-machine-setup-log-text]"), /ERESOLVE/)
  await both("setup-log", [POPOVER])

  // 3. Keep awake 1 h: awake until an hour from now, and a way to let it sleep.
  await click('[data-cloud-keep-awake="on"]')
  await until(`document.querySelector('[data-cloud-keep-awake="off"]') !== null`, "kept awake")
  assert.match(await text("[data-cloud-machine-words]"), /Awake until \d{1,2}:\d{2}/)

  // 4. Run setup again: it sets up, and says when.
  await click("[data-cloud-machine-setup-run]")
  await until(`document.querySelector('[data-cloud-machine-setup="done"]') !== null`, "set up")
  assert.match(await text('[data-cloud-machine-setup="done"]'), /Set up/)
  await both("popover-awake", [POPOVER])

  // 5. Let it sleep: no longer kept awake.
  await click('[data-cloud-keep-awake="off"]')
  await until(`document.querySelector('[data-cloud-keep-awake="on"]') !== null`, "let go")
  assert.equal(await text("[data-cloud-machine-words]"), "Awake")

  // 6. Settings › Usage › Across your account: the week's machine time by Thread, and how many run now.
  await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
  await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
  await evaluate(`window.dispatchEvent(new CustomEvent("mako:settings", { detail: "usage" })), true`)
  await until(`document.querySelector('[data-usage-machine-time]') !== null`, "machine time in Settings")
  const usage = await text("[data-usage-machine-time]")
  assert.match(usage, /Cloud machines this week\s+4 h 26 min/)
  assert.match(usage, /1 running now · 2 CPUs and 4 GB each/)
  assert.match(usage, /Make the webhook retries back off exponentially\s+2 h 5 min/)
  await evaluate(`document.querySelector('[data-usage-machine-time]').scrollIntoView({ block: "center" }), true`)
  await both("usage", ["[data-usage-machine-time]"])

  clearTimeout(watchdog)
  app.exit(0)
}
