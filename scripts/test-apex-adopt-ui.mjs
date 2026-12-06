import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { electronExit, guardElectronCheck } from "./lib/electron-check.mjs"
import { testScratch } from "./lib/test-scratch.mjs"
import { capturedPage, navigate } from "./lib/test-window.mjs"

/**
 * Move into Apex by a drag, and Remove from Apex from a Fin's menu, on the mock desk's Apex (`?mock&app=apex`), every
 * step by trusted input (the devtools protocol's mouse and keys, as a person's): a Thread's row pressed and dragged
 * over the Apex's row lights that row softly (`--fill-selected`, no border), Esc puts it back with nothing moved, and
 * dropped it asks the host to move it in; one that only lowers its access goes in without a question, and the toast
 * says it. Dragging the Apex's own row lights nothing. Right-click on a Fin under the Apex offers Remove from it, which
 * asks the host to take it out and offers Undo. Back to a Thread moves the Apex's row from the Apexes into the Threads,
 * its avatar gone and its Fins still under it, and its menu then offers Make this an Apex.
 * Screenshots land in the scratch folder, and in `--shots <folder>` too when given. `--url <base>` uses a running Vite
 * server instead of starting one.
 */

if (process.versions.electron) {
  void check().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const given = process.argv.indexOf("--url")
  const shots = process.argv.indexOf("--shots")
  const root = testScratch("mako-apex-adopt-ui-")
  let server
  let base = given > 0 ? process.argv[given + 1] : undefined
  if (!base) {
    const { uiVite } = await import("./lib/ui-vite.mjs")
    server = await uiVite({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**"] } } })
    await server.listen()
    base = server.resolvedUrls.local[0]
  }
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-apex-adopt-ui", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_UI_TEST_ROOT: root, MAKO_UI_TEST_URL: base, ...(shots > 0 && { MAKO_UI_TEST_SHOTS: resolve(process.argv[shots + 1]) }) }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((done, fail) => {
      child.once("error", fail)
      child.once("exit", (code, signal) => done(electronExit("The Apex adopt UI check", code, signal)))
    })
  } finally {
    await server?.close()
  }
}

async function check() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_UI_TEST_ROOT
  const shots = process.env.MAKO_UI_TEST_SHOTS
  const base = process.env.MAKO_UI_TEST_URL.replace(/\/$/, "")
  app.setPath("userData", join(root, "profile"))
  await app.whenReady()
  const window = new BrowserWindow({ width: 1280, height: 860, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  const page = window.webContents
  const guard = guardElectronCheck({ app, page, name: "The Apex adopt UI check", ms: 150_000 })
  page.on("console-message", (details) => {
    if (details.level === "error") console.error(`[ui] ${details.message}`)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const frames = () => evaluate("new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))")
  const pause = (ms) => new Promise((done) => setTimeout(done, ms))
  const capture = async (name) => {
    await evaluate("document.fonts.ready.then(() => true)")
    await frames()
    const png = (await capturedPage(page)).toPNG()
    await writeFile(join(root, name), png)
    if (shots) {
      await mkdir(shots, { recursive: true })
      await writeFile(join(shots, name), png)
    }
  }
  const until = async (code, label = code) => {
    guard.at(label)
    const deadline = Date.now() + 20_000
    while (!(await evaluate(code).catch(() => false))) {
      if (Date.now() > deadline) {
        await capture("failure.png")
        throw new Error(`Timed out waiting for ${label}`)
      }
      await pause(40)
    }
  }
  await navigate(window, `${base}/?mock&app=apex`).catch((error) => {
    if (!/ERR_ABORTED|ERR_FAILED/.test(String(error))) throw error
  })
  // The page has loaded before the debugger drives it: input before then has crashed Electron here.
  page.debugger.attach("1.3")
  const mouse = (type, at, extra = {}) => page.debugger.sendCommand("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, ...extra })
  const point = (selector) => evaluate(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); if (!node) throw new Error('Missing ' + ${JSON.stringify(selector)}); const r = node.getBoundingClientRect(); return { x: Math.round(r.x + Math.min(r.width / 2, 120)), y: Math.round(r.y + r.height / 2) } })()`)
  const key = async (name, code, keyCode) => {
    await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "rawKeyDown", key: name, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode })
    await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key: name, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode })
  }
  /** Presses `from`, moves to `to` in steps with the button held, and returns there, still pressed. */
  const lift = async (from, to) => {
    const start = await point(from)
    const end = await point(to)
    await mouse("mouseMoved", start)
    await mouse("mousePressed", start, { button: "left", buttons: 1, clickCount: 1 })
    for (let step = 1; step <= 12; step += 1) {
      await mouse("mouseMoved", { x: Math.round(start.x + ((end.x - start.x) * step) / 12), y: Math.round(start.y + ((end.y - start.y) * step) / 12) }, { button: "left", buttons: 1 })
      await pause(16)
    }
    await frames()
    return end
  }
  const scene = (what) => evaluate(`JSON.parse(JSON.stringify(window.apexScene.${what}()))`)

  await until(`Boolean(document.querySelector('.thread-jump-scope [data-apex-drop]'))`, "the Apex's row, a drop target")
  const apex = await evaluate(`document.querySelector('.thread-jump-scope [data-apex-drop]').dataset.apexDrop`)
  const APEX = `.thread-jump-scope [data-apex-drop="${apex}"]`
  // A Thread of its own: a row the rail draws from a session (it drags), not an Apex.
  await until(`Boolean(document.querySelector('.thread-jump-scope [data-thread-row][data-thread-handle]:not([data-apex-row])'))`, "a Thread's row to drag")
  const thread = await evaluate(`document.querySelector('.thread-jump-scope [data-thread-row][data-thread-handle]:not([data-apex-row])').dataset.threadId`)
  const THREAD = `.thread-jump-scope [data-thread-row][data-thread-id="${thread}"]`
  const fill = (selector) => evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(selector)})).backgroundColor`)
  const token = await evaluate(`(() => { const probe = document.createElement('div'); probe.style.background = 'var(--fill-selected)'; document.body.append(probe); const color = getComputedStyle(probe).backgroundColor; probe.remove(); return color })()`)
  const resting = await fill(APEX)
  // The rows' colours ease over 100 ms (`transition-colors`), and a busy runner draws that late: a fill is read once the
  // row's transitions have ended (and, when asked, once the pointer has left it), never after a fixed wait.
  const settled = (selector, label, { left = false } = {}) =>
    until(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); return Boolean(node) && ${left ? "!node.matches(':hover') && " : ""}!node.getAnimations().some((animation) => animation.transitionProperty === 'background-color') })()`, label)

  // Over the Apex, it lights softly: the selected fill, no border, no accent.
  let at = await lift(THREAD, APEX)
  await until(`document.querySelector(${JSON.stringify(APEX)})?.hasAttribute('data-apex-dropping')`, "the Apex lit under the dragged Thread")
  await settled(APEX, "the Apex's fill eased in")
  assert.equal(await fill(APEX), token, "the drop target wears --fill-selected")
  assert.equal(await evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(APEX)})).borderTopWidth`), "0px", "and no border")
  await capture("adopt-drag-over.png")
  // Esc puts it back: nothing moves.
  await key("Escape", "Escape", 27)
  await mouse("mouseReleased", at, { button: "left", clickCount: 1 })
  await until(`!document.querySelector('[data-apex-dropping]') && !document.querySelector('.tab-drag-ghost')`, "the drag put back")
  // The pointer leaves the rail, so the row isn't under it either.
  await mouse("mouseMoved", { x: 900, y: 420 })
  await settled(APEX, "the Apex's fill eased out, the pointer off it", { left: true })
  assert.equal(await fill(APEX), resting, "the Apex's row is as it was")
  assert.deepEqual(await scene("gathers"), [], "Esc moved nothing")

  // Dropped, it moves in. Its access is only lowered to the Apex's, which asks nothing: the toast says it.
  at = await lift(THREAD, APEX)
  await until(`document.querySelector(${JSON.stringify(APEX)})?.hasAttribute('data-apex-dropping')`, "lit again")
  await mouse("mouseReleased", at, { button: "left", clickCount: 1 })
  await until(`[...document.querySelectorAll('[data-sonner-toast]')].some((toast) => /Moved into/.test(toast.innerText))`, "the moved toast")
  const gathers = await scene("gathers")
  assert.deepEqual(gathers.map((each) => [each.apex, each.threads, each.confirm]), [[apex, [thread], false], [apex, [thread], true]], "asked once, then moved in at the Apex's access")
  assert.equal(await evaluate(`Boolean(document.querySelector('[role="alertdialog"], [data-confirm-dialog]'))`), false, "no question for less access alone")
  assert.match(await evaluate(`[...document.querySelectorAll('[data-sonner-toast]')].map((toast) => toast.innerText).join('\\n')`), /lowers it to Auto/, "the toast says its access is the Apex's now")
  await capture("adopt-dropped.png")
  await until(`!document.querySelector('[data-apex-dropping]')`, "unlit once dropped")

  // An Apex's own row isn't a Thread that moves: dragged over another row, nothing lights.
  const other = await evaluate(`(() => { const rows = [...document.querySelectorAll('.thread-jump-scope [data-apex-drop]')]; return rows.length > 1 ? rows[1].dataset.apexDrop : null })()`)
  if (other) {
    at = await lift(APEX, `.thread-jump-scope [data-apex-drop="${other}"]`)
    await pause(100)
    assert.equal(await evaluate(`Boolean(document.querySelector('[data-apex-dropping]'))`), false, "an Apex dragged onto another lights nothing")
    await key("Escape", "Escape", 27)
    await mouse("mouseReleased", at, { button: "left", clickCount: 1 })
  }

  // Remove from Apex, on a Fin's right-click menu under its Apex: its Fins shown first (folded, none hang).
  if (!(await evaluate(`Boolean(document.querySelector('.thread-jump-scope [data-fin-row]'))`))) {
    const fold = await point(`${APEX} [data-apex-fold]`)
    await mouse("mouseMoved", fold)
    await mouse("mousePressed", fold, { button: "left", buttons: 1, clickCount: 1 })
    await mouse("mouseReleased", fold, { button: "left", clickCount: 1 })
  }
  await until(`Boolean(document.querySelector('.thread-jump-scope [data-fin-row]:not([data-fin-place])'))`, "a Fin of this device under its Apex")
  const fin = await evaluate(`document.querySelector('.thread-jump-scope [data-fin-row]:not([data-fin-place])').dataset.finRow`)
  const FIN = `.thread-jump-scope [data-fin-row="${fin}"]`
  const spot = await point(FIN)
  await mouse("mouseMoved", spot)
  await mouse("mousePressed", spot, { button: "right", buttons: 2, clickCount: 1 })
  await mouse("mouseReleased", spot, { button: "right", clickCount: 1 })
  await until(`Boolean(document.querySelector('[data-fin-action="remove-from-apex"]'))`, "the Fin's menu with Remove from")
  assert.match(await evaluate(`document.querySelector('[data-fin-action="remove-from-apex"]').innerText`), /^Remove from /)
  await capture("fin-menu.png")
  const item = await point('[data-fin-action="remove-from-apex"]')
  await mouse("mouseMoved", item)
  await mouse("mousePressed", item, { button: "left", buttons: 1, clickCount: 1 })
  await mouse("mouseReleased", item, { button: "left", clickCount: 1 })
  await until(`[...document.querySelectorAll('[data-sonner-toast]')].some((toast) => /Removed from/.test(toast.innerText))`, "the removed toast")
  assert.deepEqual(await scene("releases"), [fin], "the host was asked to take that Fin out")
  assert.ok(await evaluate(`[...document.querySelectorAll('[data-sonner-toast]')].some((toast) => /Removed from/.test(toast.innerText) && [...toast.querySelectorAll('button')].some((button) => button.innerText === 'Undo'))`), "with Undo")
  await capture("fin-removed.png")

  // Back to a Thread: the row leaves the Apexes for the Threads, its avatar gone and its Fins still under it. Only a
  // made Apex is one; a Thread that leads Fins is a Thread, offered Make this an Apex.
  const placed = () => evaluate(`(() => {
    const row = document.querySelector('.thread-jump-scope [data-thread-row][data-thread-id="${apex}"]')
    const threads = document.querySelector('.thread-jump-scope [data-rail-section="threads"]')
    return { inThreads: Boolean(row && threads && threads.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING), avatar: Boolean(row?.querySelector('[data-apex-avatar]')), made: row?.hasAttribute('data-made-apex') ?? false, drop: row?.hasAttribute('data-apex-drop') ?? false, fins: row?.dataset.finCounts ?? '', fold: Boolean(row?.querySelector('[data-apex-fold]')), twoLines: row?.hasAttribute('data-row-detailed') ?? false, empty: Boolean(document.querySelector('.thread-jump-scope [data-new-apex-row]')) }
  })()`)
  assert.deepEqual({ ...(await placed()), fins: "" }, { inThreads: false, avatar: true, made: true, drop: true, fins: "", fold: true, twoLines: true, empty: false }, "a made Apex stands in the Apexes with its avatar")
  const menuAt = async (selector) => {
    const spot = await point(selector)
    await mouse("mouseMoved", spot)
    await mouse("mousePressed", spot, { button: "right", buttons: 2, clickCount: 1 })
    await mouse("mouseReleased", spot, { button: "right", clickCount: 1 })
  }
  const choose = async (selector) => {
    const spot = await point(selector)
    await mouse("mouseMoved", spot)
    await mouse("mousePressed", spot, { button: "left", buttons: 1, clickCount: 1 })
    await mouse("mouseReleased", spot, { button: "left", clickCount: 1 })
  }
  await key("Escape", "Escape", 27)
  await menuAt(`.thread-jump-scope [data-thread-row][data-thread-id="${apex}"] [data-row-title]`)
  await until(`Boolean(document.querySelector('[data-thread-action="demote-apex"]'))`, "Back to a Thread in the Apex's menu")
  await choose('[data-thread-action="demote-apex"]')
  await until(`Boolean(document.querySelector('[data-confirm-action]'))`, "Back to a Thread asks first")
  await choose("[data-confirm-action]")
  await until(`(() => { const row = document.querySelector('.thread-jump-scope [data-thread-row][data-thread-id="${apex}"]'); return Boolean(row) && !row.hasAttribute('data-made-apex') })()`, "the row a Thread again")
  const back = await placed()
  assert.deepEqual({ ...back, fins: "" }, { inThreads: true, avatar: false, made: false, drop: false, fins: "", fold: true, twoLines: true, empty: true }, `back among the Threads, its Fins' fold and two lines, no avatar, no drop target: ${JSON.stringify(back)}`)
  assert.match(back.fins, /Fin/, "its Fins still counted on its row")
  await capture("demoted-to-thread.png")
  await menuAt(`.thread-jump-scope [data-thread-row][data-thread-id="${apex}"] [data-row-title]`)
  await until(`Boolean(document.querySelector('[data-thread-action="promote-apex"]'))`, "a Thread with Fins offered Make this an Apex")
  await key("Escape", "Escape", 27)

  guard.done()
  console.log("Apex adopt: drag lights softly, Esc moves nothing, a drop moves in, Remove from Apex from a Fin's menu, Back to a Thread moves the row: ok")
  app.exit(0)
}
