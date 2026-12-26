import { withoutAccounts } from "./lib/account-variables.mjs"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { testScratch } from "./lib/test-scratch.mjs"
import { capturedPage, navigate } from "./lib/test-window.mjs"

/**
 * A suggested next prompt in the empty composer, against the production components on the mock bridge:
 * - the desk (`?mock&app=cloud-thread&prompt-suggestion`): once the Thread's turn has settled, its window asks the host
 *   (`liveSuggest`), and the answer, said in a batch, becomes the placeholder with a Tab key beside it; Tab by trusted
 *   input takes it into the draft, and once taken or typed over it doesn't come back for that turn;
 * - the phone (`scripts/phone-composer.html?prompt-suggestion`): the same suggestion, taken by a tap on its "Use".
 * Each is captured dark and light into `MAKO_UI_SHOTS` (or the printed directory) as `prompt-suggestion-*.png`. The
 * child runs under a scratch HOME, so nothing of the person's is read or shown. Run by hand:
 * `node scripts/test-prompt-suggestions-ui.mjs`.
 */

const SUGGESTION = "Run the full suite and open a pull request"

if (process.versions.electron) {
  void checkWindow().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const { createServer } = await import("vite")
  const root = testScratch("mako-prompt-suggestions-ui-")
  const server = await createServer({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false } })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-prompt-suggestions-check", main: fileURLToPath(import.meta.url) }))
  const shots = process.env.MAKO_UI_SHOTS ?? join(root, "shots")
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
  const window = new BrowserWindow({ width: 1280, height: 820, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  const page = window.webContents
  page.debugger.attach("1.3")
  const watchdog = setTimeout(() => {
    console.error("Prompt suggestions UI verification exceeded its 180-second limit")
    app.exit(1)
  }, 180_000)
  page.on("console-message", (details) => {
    if (details.level === "error") console.error(`[ui] ${details.message}`)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const frames = () => evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))")
  const until = async (code, label = code) => {
    const deadline = Date.now() + 30_000
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) {
        await writeFile(join(shots, "prompt-suggestion-failure.png"), (await capturedPage(page)).toPNG())
        throw new Error(`UI condition timed out: ${label}`)
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 30))
    }
  }
  const settle = async () => {
    await evaluate("document.fonts.ready.then(() => true)")
    await evaluate(`Promise.race([Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))), new Promise(done => setTimeout(done, 800))]).then(() => true)`)
    await frames()
  }
  /** A crop around the nodes `around` matches, padded; the whole page when `around` is empty. */
  const capture = async (name, around = []) => {
    await settle()
    const rect = around.length ? await evaluate(`(() => {
      const nodes = ${JSON.stringify(around)}.flatMap(selector => [...document.querySelectorAll(selector)])
      if (!nodes.length) return null
      const rects = nodes.map(node => node.getBoundingClientRect())
      const pad = 32
      const x = Math.max(0, Math.floor(Math.min(...rects.map(r => r.left)) - pad))
      const y = Math.max(0, Math.floor(Math.min(...rects.map(r => r.top)) - pad * 4))
      return { x, y, width: Math.min(innerWidth - x, Math.ceil(Math.max(...rects.map(r => r.right)) + pad - x)), height: Math.min(innerHeight - y, Math.ceil(Math.max(...rects.map(r => r.bottom)) + pad - y)) }
    })()`) : undefined
    if (around.length) assert.ok(rect, `nothing to capture for ${name}`)
    await writeFile(join(shots, `prompt-suggestion-${name}.png`), (await capturedPage(page, rect)).toPNG())
  }
  const key = async (key, code, keyCode) => {
    await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code, windowsVirtualKeyCode: keyCode })
    await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: keyCode })
    await frames()
  }
  const conversation = "c10d0c10-0001-4000-8000-00000000c10d"

  // --- The desk ---------------------------------------------------------------------------------------------------
  const desk = async (theme) => {
    await navigate(window, `${base}?mock&cloud=signed-in&invited&app=cloud-thread&prompt-suggestion`)
    await evaluate(`import('/src/state/prefs.ts').then(({prefsStore}) => prefsStore.set({railGrouping: 'project', railWidth: 264, theme: ${JSON.stringify(theme)}}))`)
    await until(`Boolean(document.querySelector('.composer-input'))`, "the composer")
    await evaluate(`Promise.all([import('/src/state/acp.ts'), import('/src/state/screen-origin.ts')]).then(([{ acp }, { personNow }]) => { acp.open(personNow(), ${JSON.stringify(conversation)}); return true })`)
    await until(`document.querySelector('.composer-input')?.placeholder === ${JSON.stringify(SUGGESTION)} && Boolean(document.querySelector('[data-suggestion-key]'))`, "the suggestion in the desk's composer")
  }
  const placeholder = () => evaluate("document.querySelector('.composer-input').placeholder")
  const deskComposer = [".composer-input", "[data-suggestion-key]"]

  try {
    for (const theme of ["dark", "light"]) {
      await desk(theme)
      await capture(`desk-${theme}`, deskComposer)
    }
    // Tab, pressed for real, takes it; the hint goes and doesn't come back once the draft empties.
    await evaluate("document.querySelector('.composer-input').focus(), true")
    await key("Tab", "Tab", 9)
    await until(`document.querySelector('.composer-input').value === ${JSON.stringify(SUGGESTION)}`, "Tab took the suggestion")
    assert.equal(await evaluate("document.querySelector('[data-suggestion-key]')"), null, "the key goes once the draft has words")
    await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 4, commands: ["selectAll"] })
    await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8, commands: ["deleteBackward"] })
    await until("document.querySelector('.composer-input').value === ''", "the draft emptied")
    assert.notEqual(await placeholder(), SUGGESTION, "a suggestion taken isn't offered again for that turn")

    // Typing over it puts it aside the same way.
    await desk("dark")
    await evaluate("document.querySelector('.composer-input').focus(), true")
    await page.debugger.sendCommand("Input.insertText", { text: "w" })
    await until("document.querySelector('.composer-input').value === 'w'", "a typed letter")
    await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8, commands: ["deleteBackward"] })
    await until("document.querySelector('.composer-input').value === ''", "the letter deleted")
    assert.notEqual(await placeholder(), SUGGESTION, "typing anything dismissed it")

    // A click on the key takes it too.
    await desk("dark")
    await evaluate("document.querySelector('[data-suggestion-key]').click(), true")
    await until(`document.querySelector('.composer-input').value === ${JSON.stringify(SUGGESTION)}`, "a click took the suggestion")

    // --- The phone ------------------------------------------------------------------------------------------------
    window.setSize(393, 852)
    for (const theme of ["dark", "light"]) {
      await evaluate("localStorage.clear(), true").catch(() => undefined)
      await navigate(window, `${new URL("scripts/phone-composer.html", base).href}?theme=${theme}&prompt-suggestion`)
      await until(`document.querySelector('.web-composer-input')?.placeholder === ${JSON.stringify(SUGGESTION)} && Boolean(document.querySelector('[data-suggestion-key]'))`, "the suggestion in the phone's composer")
      assert.match(await evaluate("document.querySelector('[data-suggestion-key]').innerText"), /^Use$/, "under a finger, the key says what it does")
      await capture(`phone-${theme}`, [".web-composer"])
    }
    await evaluate("document.querySelector('[data-suggestion-key]').click(), true")
    await until(`document.querySelector('.web-composer-input').value === ${JSON.stringify(SUGGESTION)}`, "a tap took the suggestion")
    assert.equal(await evaluate("document.querySelector('[data-suggestion-key]')"), null)
    console.log("Prompt suggestions UI: ok")
  } finally {
    clearTimeout(watchdog)
    app.exit(process.exitCode ?? 0)
  }
}
