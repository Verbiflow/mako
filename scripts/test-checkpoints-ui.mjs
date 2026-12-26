import { withoutAccounts } from "./lib/account-variables.mjs"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { manualDevUpdates } from "../electron/dev-updates.mjs"
import { testScratch } from "./lib/test-scratch.mjs"
import { capturedPage, navigate, press as pressAt } from "./lib/test-window.mjs"

/**
 * What the person is told of this Mac's cloud checkpoints, against the production components (`?mock&checkpoints=`):
 * - the first one kept (`first`): one line above the composer, never while a draft has text, with Keep on and Turn off;
 *   Keep on answers it for good;
 * - a Thread an unpushed commit's secret keeps out (the host's settings say so of the Thread on screen, one of
 *   `&app=busy`'s): the file and the fix, with the project's switch, which lets it go;
 * - Settings › Devices & sync › Handing off › In the cloud (`list`): each Thread's checkpoint, its age, size and what stayed,
 *   read when opened; Delete removes one.
 * Each is captured dark and light into `MAKO_UI_SHOTS` (or the printed directory) as `checkpoints-*.png`, under a
 * scratch HOME, so nothing of the person's is read or shown.
 */

if (process.versions.electron) {
  void checkWindow().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const { createServer } = await import("vite")
  const root = testScratch("mako-checkpoints-ui-")
  const server = await createServer({
    cacheDir: join(root, "cache"),
    define: { "import.meta.env.MAKO_MANUAL_RELOAD": "true" },
    plugins: [manualDevUpdates()],
    server: { host: "127.0.0.1", port: Number(process.env.PORT) || 0, strictPort: true },
  })
  await server.listen()
  // The dependencies the whole desk imports, found and bundled before the first page loads, so none is met late and
  // bundled with a reload under a scene.
  await server.environments.client.depsOptimizer?.scanProcessing
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-checkpoints-check", main: fileURLToPath(import.meta.url) }))
  const shots = process.env.MAKO_UI_SHOTS ?? root
  await mkdir(shots, { recursive: true })
  await mkdir(join(root, "home"), { recursive: true })
  const env = { ...withoutAccounts(process.env), HOME: join(root, "home"), MAKO_UI_TEST_ROOT: root, MAKO_UI_SHOTS: shots, MAKO_UI_TEST_URL: server.resolvedUrls.local[0] }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((resolveExit, reject) => {
      child.once("error", reject)
      child.once("exit", (code) => resolveExit(code ?? 1))
    })
    console.log(`Screenshots: ${shots}`)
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
  const window = new BrowserWindow({ width: 1440, height: 900, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  const page = window.webContents
  const watchdog = setTimeout(() => {
    console.error("Cloud checkpoints UI verification exceeded its 300-second limit")
    app.exit(1)
  }, 300_000)
  page.on("console-message", (details) => {
    if (details.level === "error") console.error(`[ui] ${details.message}`)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const frames = () => evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))")
  const until = async (code, label = code) => {
    const deadline = Date.now() + 30_000
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) throw new Error(`UI condition timed out: ${label}`)
      await new Promise((resolveWait) => setTimeout(resolveWait, 30))
    }
  }
  const settle = async () => {
    await evaluate("document.fonts.ready.then(() => true)")
    // A Thread at work's marks pause offscreen without ending: a finite animation is waited for two seconds at most.
    await evaluate(`Promise.race([Promise.all(document.getAnimations().filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {}))), new Promise(resolve => setTimeout(resolve, 2000))]).then(() => true)`)
    await frames()
  }
  const capture = async (name, around) => {
    await settle()
    const rect = await evaluate(`(() => {
      const nodes = ${JSON.stringify(around)}.flatMap(selector => [...document.querySelectorAll(selector)])
      if (!nodes.length) return null
      const rects = nodes.map(node => node.getBoundingClientRect())
      const pad = 24
      const x = Math.max(0, Math.floor(Math.min(...rects.map(r => r.left)) - pad))
      const y = Math.max(0, Math.floor(Math.min(...rects.map(r => r.top)) - pad))
      return { x, y, width: Math.min(innerWidth - x, Math.ceil(Math.max(...rects.map(r => r.right)) + pad - x)), height: Math.min(innerHeight - y, Math.ceil(Math.max(...rects.map(r => r.bottom)) + pad - y)) }
    })()`)
    assert.ok(rect, `nothing to capture for ${name}`)
    await writeFile(join(shots, `checkpoints-${name}.png`), (await capturedPage(page, rect)).toPNG())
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
  // Vite's dev server bundles a dependency it meets late and reloads the page, which drops a call under way: a scene
  // starts once the page has gone a while without loading again.
  let loadedAt = Date.now()
  page.on("did-start-loading", () => (loadedAt = Date.now()))
  const open = async (scene) => {
    await navigate(window, `${base}?mock&cloud=signed-in&invited&checkpoints=${scene}`)
    for (const deadline = Date.now() + 60_000; Date.now() - loadedAt < 3_000 || !(await evaluate(`Boolean(document.querySelector('.composer-input'))`)); ) {
      if (Date.now() > deadline) throw new Error("UI condition timed out: the composer, the page settled")
      await new Promise((resolveWait) => setTimeout(resolveWait, 100))
    }
    await evaluate(`import('/src/state/prefs.ts').then(({prefsStore}) => prefsStore.set({theme: 'dark'}))`)
  }
  const notice = (kind) => `document.querySelector('[data-checkpoints-notice="${kind}"]') !== null`
  /** A person's press on the button that says `label`, whether one is offered (`press` in `lib/test-window.mjs`). */
  const press = async (label) => {
    if (!(await evaluate(`[...document.querySelectorAll('button')].some(node => node.innerText.trim() === ${JSON.stringify(label)})`))) return false
    await pressAt(page, "button", { text: new RegExp(`^${RegExp.escape(label)}$`) })
    return true
  }
  const type = (text) => evaluate(`(() => {
    const input = document.querySelector('.composer-input')
    input.focus()
    const set = Object.getOwnPropertyDescriptor(input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLElement.prototype, input instanceof HTMLTextAreaElement ? 'value' : 'textContent').set
    set.call(input, ${JSON.stringify(text)})
    input.dispatchEvent(new InputEvent('input', { bubbles: true, data: ${JSON.stringify(text)} }))
    return true
  })()`)

  try {
    // 1. The first checkpoint kept: said once, above the composer, never while a draft has text.
    await open("first")
    await until(notice("first"), "the first checkpoint's notice")
    await both("first", ["[data-checkpoints-notice]", ".composer-input"])
    await type("Rename the webhook retries")
    await until(`!(${notice("first")})`, "the notice gone while the person writes")
    await type("")
    await until(notice("first"), "the notice back once the draft is empty")
    assert.ok(await press("Keep on"), "Keep on is offered")
    await until(`!(${notice("first")})`, "Keep on answers it")
    await evaluate(`import('/src/state/handoff.ts').then(({ handOff }) => handOff.loadSettings()).then(() => true)`)
    await frames()
    assert.equal(await evaluate(notice("first")), false, "answered for good: the host's settings no longer ask")

    // 2. A Thread whose unpushed commit holds a secret, as the host's settings say of the Thread on screen: the file,
    // the fix, and the project's switch.
    await open("none&app=busy")
    await evaluate(`Promise.all([import('/src/state/acp.ts'), import('/src/state/screen-origin.ts')]).then(([{ acp }, { personNow }]) => { acp.open(personNow(), "b0b0b0b0-0001-4000-8000-00000000b0b0"); return true })`)
    await until(`import('/src/state/acp-state.ts').then(({ acpStore, activeAcp }) => Boolean(activeAcp(acpStore.get())?.threadId))`, "the Thread on screen")
    await evaluate(`Promise.all([import('/src/state/acp-state.ts'), import('/src/state/handoff.ts')]).then(([{ acpStore, activeAcp }, { handOff }]) => handOff.loadSettings().then(() => {
      const thread = activeAcp(acpStore.get()).threadId
      handOff.settled({ onSleep: true, checkpoints: true, checkpointsHeld: [{ thread, project: "/Users/you/src/shop", path: ".env.production" }] })
      return true
    }))`)
    await until(`[...document.querySelectorAll('[data-checkpoints-notice="held"] button')].some(node => node.innerText.trim() === 'Turn off for this project')`, "the held Thread's notice, with the project's switch")
    assert.match(await evaluate(`document.querySelector('[data-checkpoints-notice="held"]').innerText`), /\.env\.production/)
    await both("held", ["[data-checkpoints-notice]", ".composer-input"])
    assert.ok(await press("Turn off for this project"), "the project's switch is offered")
    await until(`!(${notice("held")})`, "the project turned off lets the Thread go")

    // 3. Settings › Devices & sync › Handing off › In the cloud: read when opened, Delete removes one.
    await open("list")
    await evaluate(`window.dispatchEvent(new CustomEvent("mako:settings", { detail: "account" })); true`)
    await until(`document.querySelector('[data-handoff-in-the-cloud]') !== null`, "the In the cloud row")
    // The optional service copy must never read like a switch for direct desktop sync.
    await until(`document.querySelector('[data-setting-row=trusted-devices]') !== null`, "trusted devices after loading the account")
    const reading = "[data-setting-row=read-while-this-computer-sleeps]"
    await until(`document.querySelector('${reading} [role=status]') !== null`, "the saved message status")
    await evaluate(`document.querySelector('${reading}').scrollIntoView({ block: 'center' }); true`)
    const words = () => evaluate(`document.querySelector('${reading}').innerText`)
    assert.match(await words(), /already received/)
    assert.match(await words(), /Mako can read/)
    assert.match(await words(), /seven days/)
    assert.match(await words(), /Server copies are off/)
    await both("reading-off", [reading])
    await pressAt(page, reading + " button", { text: /^Turn on$/ })
    await until(`document.querySelector('${reading} [role=status]').innerText.includes("No messages saved yet")`, "enabled without claiming coverage")
    await both("reading-on", [reading])
    await pressAt(page, reading + " button", { text: /^Turn off and delete server copies$/ })
    await until(`document.querySelector('${reading} [role=status]').innerText.includes("Server copies are off")`, "only server copies switched off")
    await evaluate(`document.querySelector('[data-handoff-in-the-cloud]').scrollIntoView({ block: 'center' }); true`)
    assert.ok(await press("Show"), "Show is offered")
    await until(`document.querySelectorAll('[data-cloud-checkpoint]').length === 3`, "three Threads listed")
    assert.match(await evaluate(`document.querySelector('[data-cloud-checkpoint]').innerText`), /stayed here: a secret, a dependency or build folder/)
    await both("list", ["[data-handoff-in-the-cloud]"])
    assert.ok(await press("Delete"), "Delete is offered")
    await until(`document.querySelectorAll('[data-cloud-checkpoint]').length === 2`, "one deleted")
    console.log("Cloud checkpoints UI: ok")
  } finally {
    clearTimeout(watchdog)
    app.exit(process.exitCode ?? 0)
  }
}
