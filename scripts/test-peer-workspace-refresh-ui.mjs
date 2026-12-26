import { withoutAccounts } from "./lib/account-variables.mjs"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { manualDevUpdates } from "../electron/dev-updates.mjs"
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, capturedPage, navigate, withMotion } from "./lib/test-window.mjs"

/**
 * A Thread on another of the person's desktops (`?mock&app=cloud-thread&peer=1`), its Changes on screen in a focused
 * window, reads its owner's status again every `PEER_REFRESH_MS` with no agent working there; left or hidden, it asks
 * nothing; a cloud Thread's Changes, whose machine tells the desk of its work, never take the timer. Captures
 * `peer-refresh-changes.png` into `MAKO_UI_SHOTS` (or the printed directory) and prints the reads a minute.
 */

if (process.versions.electron) {
  void checkWindow().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const { uiVite } = await import("./lib/ui-vite.mjs")
  const root = testScratch("mako-peer-refresh-ui-")
  const server = await uiVite({
    cacheDir: join(root, "cache"),
    define: { "import.meta.env.MAKO_MANUAL_RELOAD": "true" },
    plugins: [manualDevUpdates()],
    server: { host: "127.0.0.1", port: 0 },
  })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-peer-refresh-check", main: fileURLToPath(import.meta.url) }))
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
  withMotion(app)
  await app.whenReady()
  const window = new BrowserWindow({ width: 1440, height: 900, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  atSize(window, 1440, 900)
  const page = window.webContents
  const watchdog = setTimeout(() => {
    console.error("Peer refresh UI verification exceeded its 150-second limit")
    app.exit(1)
  }, 150_000)
  page.on("console-message", (details) => {
    if (details.level === "error") console.error(`[ui] ${details.message}`)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const until = async (code, label = code) => {
    const deadline = Date.now() + 30_000
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) {
        await writeFile(join(shots, "peer-refresh-failure.png"), (await capturedPage(page)).toPNG())
        throw new Error(`UI condition timed out: ${label}`)
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 30))
    }
  }
  const conversation = "c10d0c10-0001-4000-8000-00000000c10d"
  /** The Thread open with its Changes on screen, the time of every status read from here kept in `statusAt`. */
  const open = async (query) => {
    await navigate(window, `${base}?mock&cloud=signed-in&invited&app=cloud-thread${query}`)
    // Whether the person is looking is the page's to say, from before the desk mounts: a test window can't hold the
    // system's focus.
    await evaluate(`(() => {
      window.looking = true
      document.hasFocus = () => window.looking
      Object.defineProperty(document, "visibilityState", { get: () => window.looking ? "visible" : "hidden" })
      return true
    })()`)
    await evaluate(`import('/src/state/prefs.ts').then(({prefsStore}) => prefsStore.set({railGrouping: 'project', railWidth: 264, theme: 'dark'}))`)
    await until(`Boolean(document.querySelector('.composer-input'))`, "the composer")
    await evaluate(`Promise.all([import('/src/state/acp.ts'), import('/src/state/screen-origin.ts')]).then(([{ acp }, { personNow }]) => { acp.open(personNow(), ${JSON.stringify(conversation)}); return true })`)
    await until(`Boolean(document.querySelector('[data-side-rail] [data-surface-id=changes]'))`, "the right rail's Changes")
    await evaluate(`document.querySelector('[data-side-rail] [data-surface-id=changes]').click(); true`)
    await until(`Boolean(document.querySelector('[data-side-rail] [data-surface-id=changes][aria-selected=true], [data-side-rail] [data-surface-id=changes][data-state=active]')) || document.body.innerText.includes('desk-refactor')`, "Changes on screen")
    await evaluate(`(() => {
      const read = window.mako.gitStatus
      window.statusAt = []
      window.openedAt = performance.now()
      // The window comes forward, as the person's would: a panel mounted while it wasn't starts its wait now.
      window.dispatchEvent(new Event("focus"))
      window.mako.gitStatus = (...args) => { window.statusAt.push(performance.now()); return read(...args) }
      return true
    })()`)
  }
  const reads = () => evaluate("window.statusAt.slice()")
  /** Two pacing periods and a half second, timed in the page: what a refresh that shouldn't come would have needed. */
  const quietPeriod = () => evaluate("new Promise(resolve => setTimeout(() => resolve(true), 2 * 8_000 + 500))")

  try {
    await open("&peer=1")
    // Nothing changes there: the panel asks again on its own, eight seconds after each answer.
    await until("window.statusAt.filter(time => time > window.openedAt).length >= 2", "two reads the panel made itself")
    const at = await reads()
    const gap = at.at(-1) - at.at(-2)
    assert.ok(gap >= 7_500 && gap <= 9_500, `reads ${Math.round(gap)} ms apart`)
    console.log("peer Changes, focused, idle owner:", (60_000 / gap).toFixed(1), "status reads a minute")
    await writeFile(join(shots, "peer-refresh-changes.png"), (await capturedPage(page)).toPNG())
    // Left for another window: nothing more until it's back.
    await evaluate("window.looking = false; window.dispatchEvent(new Event('blur')); true")
    const before = (await reads()).length
    await quietPeriod()
    assert.equal((await reads()).length, before, "an unfocused window asks nothing")

    // A cloud Thread's machine tells the desk of its work: its panel takes no timer.
    await open("")
    const opened = await evaluate("window.openedAt")
    await quietPeriod()
    const late = (await reads()).filter(time => time - opened > 4_000)
    assert.deepEqual(late, [], "a cloud Thread's Changes are read on opening, never on a timer")
    console.log("PASS: a peer Thread's Changes read its idle owner every 8 s while focused; a cloud Thread's never")
  } finally {
    clearTimeout(watchdog)
    window.destroy()
    app.quit()
  }
}
