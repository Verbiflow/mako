import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { manualDevUpdates } from "../electron/dev-updates.mjs"
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, capturedPage, navigate, withMotion } from "./lib/test-window.mjs"

/**
 * Run on a transcript's shell blocks, on the desk (`?mock&terminal=busy`, whose workspace's one shell runs npm), against
 * the production components:
 * - an answer's `bash` and `console` blocks offer Run beside Copy, its `ts` block doesn't;
 * - Run on the `bash` block opens the Terminal dock with a new shell in the Thread's folder, the busy one passed over,
 *   and types the block's lines there, entered;
 * - Run on the `console` block types its command alone, without its prompt or its output, into that shell, now idle.
 * The blocks and the dock are captured dark and light into `MAKO_UI_SHOTS` (or the printed directory) as
 * `shell-run-*.png`. The child runs under a scratch HOME, so nothing of the person's is read or shown.
 */

if (process.versions.electron) {
  void checkWindow().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const { createServer } = await import("vite")
  const root = testScratch("mako-shell-run-ui-")
  const server = await createServer({
    cacheDir: join(root, "cache"),
    define: { "import.meta.env.MAKO_MANUAL_RELOAD": "true" },
    plugins: [manualDevUpdates()],
    server: { host: "127.0.0.1", port: 0 },
  })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-shell-run-check", main: fileURLToPath(import.meta.url) }))
  const shots = process.env.MAKO_UI_SHOTS ?? root
  await mkdir(shots, { recursive: true })
  await mkdir(join(root, "home"), { recursive: true })
  const env = { ...process.env, HOME: join(root, "home"), MAKO_UI_TEST_ROOT: root, MAKO_UI_SHOTS: shots, MAKO_UI_TEST_URL: server.resolvedUrls.local[0] }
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
  withMotion(app)
  await app.whenReady()
  const window = atSize(new BrowserWindow({ width: 1440, height: 900, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } }), 1440, 900)
  const page = window.webContents
  page.debugger.attach("1.3")
  const watchdog = setTimeout(() => {
    console.error("Shell run UI verification exceeded its 180-second limit")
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
      if (Date.now() > deadline) throw new Error(`UI condition timed out: ${label}`)
      await new Promise((resolveWait) => setTimeout(resolveWait, 30))
    }
  }
  const settle = async () => {
    await evaluate("document.fonts.ready.then(() => true)")
    await evaluate(`Promise.all(document.getAnimations().filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {}))).then(() => true)`)
    await frames()
  }
  /** A crop around the nodes `around` matches, padded. */
  const capture = async (name, around) => {
    await settle()
    const rect = await evaluate(`(() => {
      const nodes = ${JSON.stringify(around)}.flatMap(selector => [...document.querySelectorAll(selector)])
      if (!nodes.length) return null
      const rects = nodes.map(node => node.getBoundingClientRect())
      const pad = 16
      const x = Math.max(0, Math.floor(Math.min(...rects.map(r => r.left)) - pad))
      const y = Math.max(0, Math.floor(Math.min(...rects.map(r => r.top)) - pad))
      return { x, y, width: Math.min(innerWidth - x, Math.ceil(Math.max(...rects.map(r => r.right)) + pad - x)), height: Math.min(innerHeight - y, Math.ceil(Math.max(...rects.map(r => r.bottom)) + pad - y)) }
    })()`)
    assert.ok(rect, `nothing to capture for ${name}`)
    await writeFile(join(shots, `shell-run-${name}.png`), (await capturedPage(page, rect)).toPNG())
  }
  const theme = async (next) => {
    await evaluate(`import('/src/state/prefs.ts').then(({prefsStore}) => prefsStore.set({theme: ${JSON.stringify(next)}}))`)
    await evaluate(`new Promise(resolve => { const check = () => document.documentElement.classList.contains('light') === ${next === "light"} ? resolve(true) : requestAnimationFrame(check); check() })`)
  }
  /** The pointer over a block, so its header's controls show as they do under a person's pointer. */
  const hover = async (selector) => {
    const point = await evaluate(`(() => { const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 } })()`)
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y })
  }
  const both = async (name, around, before = async () => {}) => {
    await before()
    await capture(`${name}-dark`, around)
    await theme("light")
    await before()
    await capture(`${name}-light`, around)
    await theme("dark")
  }
  const folder = "/Users/you/mako"
  const blocks = `[...document.querySelectorAll('.mako-prose .mako-code')]`

  try {
    await navigate(page, `${base}?mock&terminal=busy`)
    await evaluate(`import('/src/state/prefs.ts').then(({prefsStore}) => prefsStore.set({railGrouping: 'project', railWidth: 264, theme: 'dark'}))`)
    await until(`Boolean(document.querySelector('.composer-input'))`, "the composer")
    // Every write a shell is sent, as the host would be asked it.
    await evaluate(`(() => { const write = window.mako.terminalWrite; window.__writes = []; window.mako.terminalWrite = (id, data) => { window.__writes.push({ id, data }); return write(id, data) }; return true })()`)
    const busy = await evaluate(`window.mako.terminalList()`)
    assert.deepEqual(busy.map((each) => [each.cwd, each.foreground]), [[folder, "npm"]], "the workspace's one shell is running npm")

    // 1. An answer with shell blocks: Run on the bash and console blocks, none on the ts one.
    await evaluate(`document.querySelector('.composer-input').focus(), true`)
    await page.debugger.sendCommand("Input.insertText", { text: "How do I run the checks?" })
    for (const type of ["keyDown", "keyUp"]) await page.debugger.sendCommand("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 })
    await until(`${blocks}.some(block => block.innerText.includes('test:rail'))`, "the answer's code blocks")
    await until(`${blocks}.filter(block => block.dataset.inlineCode === 'bash' || block.dataset.inlineCode === 'console').every(block => block.querySelector('[data-shell-run]'))`, "Run on the shell blocks")
    const offered = await evaluate(`${blocks}.map(block => [block.dataset.inlineCode, Boolean(block.querySelector('[data-shell-run]'))])`)
    assert.deepEqual(offered.slice(-3), [["bash", true], ["console", true], ["ts", false]], "Run on the shell blocks alone")
    const bash = `${blocks}.find(block => block.dataset.inlineCode === 'bash')`
    const consoleBlock = `${blocks}.find(block => block.dataset.inlineCode === 'console')`
    await evaluate(`${bash}.setAttribute('data-shot', 'bash'), ${consoleBlock}.setAttribute('data-shot', 'console'), true`)
    await both("blocks", ["[data-shot=bash]", "[data-shot=console]"], () => hover("[data-shot=bash]"))
    assert.equal(await evaluate(`window.__writes.length`), 0, "nothing runs by itself")

    // 2. Run on the bash block: a new shell in the Thread's folder, the busy one passed over, the block typed there.
    await evaluate(`${bash}.querySelector('[data-shell-run]').click(), true`)
    await until(`document.querySelector('[data-terminal-panel] .xterm') !== null`, "the Terminal dock with a shell")
    await until(`window.__writes.length === 1`, "the block typed")
    const [first] = await evaluate(`window.__writes`)
    assert.equal(first.data, "npm ci\rnpm run lint\r", "the block's lines, each entered")
    const shells = await evaluate(`window.mako.terminalList()`)
    const typedIn = shells.find((each) => each.id === first.id)
    assert.ok(typedIn && typedIn.id !== busy[0].id, "not the shell running npm")
    assert.equal(typedIn.cwd, folder, "a shell in the Thread's folder")
    assert.equal(typedIn.conversation, undefined, "on this Mac")
    await until(`import('/src/state/terminal.ts').then(({ terminalStore }) => terminalStore.get().activeId === ${JSON.stringify(first.id)})`, "that shell shown")

    // 3. Run on the console block: its command alone, into the same shell, now idle.
    await evaluate(`${consoleBlock}.querySelector('[data-shell-run]').click(), true`)
    await until(`window.__writes.length === 2`, "the console block typed")
    const [, second] = await evaluate(`window.__writes`)
    assert.deepEqual(second, { id: first.id, data: "npm run test:rail\r" }, "the command without its prompt or output, in the idle shell")
    assert.equal((await evaluate(`window.mako.terminalList()`)).length, 2, "no third shell")
    await hover("[data-terminal-panel]")
    await both("dock", ["[data-shot=console]", "[data-terminal-panel]"])
    console.log("Shell run UI: ok")
  } catch (error) {
    console.error(error)
    process.exitCode = 1
  } finally {
    clearTimeout(watchdog)
    app.exit(process.exitCode ?? 0)
  }
}
