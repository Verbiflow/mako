import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { electronExit, guardElectronCheck } from "./lib/electron-check.mjs"
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, capturedPage, navigate, withMotion } from "./lib/test-window.mjs"

/**
 * What a phone's second scan fixed, on the production list and its pieces (`scripts/phone-apex.html`, the mock bridge's
 * Apex scene) at an iPhone SE's size, under a finger (touch emulation, so `(pointer: coarse)` holds):
 *
 * - A waiting Thread's ask stands under its title on the phone's screen, not beside it.
 * - A sheet sits on the rectangle iOS shows: with the page panned for the keyboard (`--app-top`), a sheet's layer
 *   starts there, not at the layout viewport's top, where New's field went off the screen.
 * - Search takes the keyboard with the tap: a stand-in field holds focus until the palette's field takes it, and the
 *   stand-in is gone after. The palette's field is 16px (iOS zooms into anything smaller), its tabs one line each and
 *   its tabs and rows a finger's height.
 * - A diff's long line wraps under 640px instead of running past the screen's edge.
 * - Copy answer, Fork, Review and Undo each take a touch 44 px tall.
 *
 * Screenshots go to the printed directory, or to the directory given as the first argument.
 */
if (process.versions.electron) {
  void checkPhone().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const { uiVite } = await import("./lib/ui-vite.mjs")
  const root = testScratch("mako-phone-reach-ui-")
  const evidence = process.argv[2] ? resolve(process.argv[2]) : root
  await mkdir(evidence, { recursive: true })
  const server = await uiVite({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0 } })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-phone-reach-check", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_PHONE_ROOT: root, MAKO_PHONE_EVIDENCE: evidence, MAKO_PHONE_URL: server.resolvedUrls.local[0] }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((resolveExit, reject) => {
      child.once("error", reject)
      child.once("exit", (code, signal) => resolveExit(electronExit("The phone reach check", code, signal)))
    })
  } finally {
    await server.close()
  }
}

async function checkPhone() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_PHONE_ROOT
  const evidence = process.env.MAKO_PHONE_EVIDENCE
  app.setPath("userData", join(root, "profile"))
  withMotion(app)
  await app.whenReady()
  const window = new BrowserWindow({ width: 375, height: 667, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  atSize(window, 375, 667)
  const page = window.webContents
  page.debugger.attach("1.3")
  const guard = guardElectronCheck({ app, page, name: "The phone reach check", ms: 240_000 })
  page.on("console-message", (details) => {
    if (details.level === "error") console.error(`[ui] ${details.message}`)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const frames = () => evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))")
  const capture = async (name) => {
    await evaluate("document.fonts.ready.then(() => true)")
    await frames()
    await writeFile(join(evidence, name), (await capturedPage(page)).toPNG())
  }
  const until = async (code, label = code) => {
    guard.at(label)
    const deadline = Date.now() + 15_000
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) {
        await capture("failure.png")
        throw new Error(`UI condition timed out: ${label}`)
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 30))
    }
  }
  /** A finger's tap at the centre of what `selector` names: a trusted touch, so a focus made in it counts as the tap's. */
  const tap = async (selector) => {
    const at = await evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } })()`)
    for (const type of ["touchStart", "touchEnd"]) await page.debugger.sendCommand("Input.dispatchTouchEvent", { type, touchPoints: type === "touchStart" ? [{ ...at, id: 1 }] : [] })
  }
  /** How tall a band, through a target's centre column, a touch lands on it: its drawn box and what reaches past it. */
  const REACH = `(node) => { const r = node.getBoundingClientRect(); const x = r.left + r.width / 2; let top = r.top + 1, bottom = r.bottom - 1; while (top > 0 && node.contains(document.elementFromPoint(x, top - 1))) top--; while (bottom < innerHeight && node.contains(document.elementFromPoint(x, bottom + 1))) bottom++; return Math.round(bottom - top + 1) }`

  await navigate(window, `${process.env.MAKO_PHONE_URL}scripts/phone-apex.html?app=apex`)
  await page.debugger.sendCommand("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 })
  await until(`document.querySelector('[data-bar-search]') !== null && document.querySelector('[data-list="screen"] [data-thread]') !== null`, "the phone's list")
  // One of the scene's Threads waits on an approval, as a Mac lists one, so its row says the ask.
  await evaluate(`import('/src/web-client/account-list.ts').then(({ accountListStore }) => { const list = accountListStore.get(); accountListStore.set({ ...list, rows: list.rows.map((row) => row.threadTitle === 'Fix the flaky login test' ? { ...row, state: 'waiting', waitingOn: 'Approve: node test/login.mjs --repeat 20' } : row) }); return true })`)
  await until(`document.querySelector('[data-list="screen"] [data-row-ask]') !== null`, "the waiting Thread's row saying its ask")
  assert.equal(await evaluate("matchMedia('(pointer: coarse)').matches"), true, "the page reads as under a finger")

  // 1. The ask under its title.
  const rows = await evaluate(`[...document.querySelectorAll('[data-list="screen"] [data-thread]:has([data-row-ask])')].map((row) => { const title = row.querySelector('[data-row-title]').getBoundingClientRect(); const ask = row.querySelector('[data-row-ask]').getBoundingClientRect(); return { under: ask.top >= title.bottom - 1, leftAligned: Math.abs(ask.left - title.left) < 1, height: Math.round(row.getBoundingClientRect().height) } })`)
  assert.ok(rows.length > 0, "a waiting Thread in the list")
  assert.ok(rows.every((row) => row.under && row.leftAligned), `each ask stands under its title: ${JSON.stringify(rows)}`)
  assert.ok(rows.every((row) => row.height >= 52), `and the row keeps its 52 px: ${JSON.stringify(rows)}`)
  await capture("rows.png")
  console.log(`PASS: ${rows.length} waiting Threads with their ask under the title`)

  // 2. A sheet's layer on the rectangle iOS shows while the page is panned for the keyboard (`--app-top`, as
  // `useKeyboardInset` sets it). The scene's New does nothing, so the layer is drawn with its production class.
  const layerTop = await evaluate(`(() => { const layer = document.createElement('div'); layer.className = 'web-sheet-layer'; document.body.append(layer); document.documentElement.style.setProperty('--app-top', '120px'); const top = Math.round(layer.getBoundingClientRect().top); document.documentElement.style.removeProperty('--app-top'); layer.remove(); return top })()`)
  assert.equal(layerTop, 120, "the sheet layer starts where the visible rectangle does, not at the layout viewport's top")
  console.log("PASS: a sheet's layer follows --app-top")

  // 3. Search: the keyboard with the tap, a 16px field, tabs on one line, finger-sized tabs and rows.
  await tap("[data-bar-search]")
  assert.equal(await evaluate(`document.activeElement?.hasAttribute('data-keyboard-holder') || document.activeElement?.closest('[data-command-palette]') !== null`), true, "focus is in a field within the tap, before the palette's code has loaded")
  await until(`document.activeElement?.closest('[data-command-palette]') !== null && document.activeElement.tagName === 'INPUT'`, "the palette's field holding the focus")
  assert.equal(await evaluate(`document.querySelector('[data-keyboard-holder]')`), null, "the stand-in is gone once the field has the focus")
  // Measured once the panel has finished growing in.
  await evaluate("Promise.race([Promise.all(document.getAnimations().filter((each) => each.effect?.getTiming().iterations !== Infinity).map((each) => each.finished.catch(() => undefined))), new Promise((done) => setTimeout(done, 800))]).then(() => true)")
  const search = await evaluate(`(() => { const field = document.activeElement; const tabs = [...document.querySelectorAll('[data-palette-tab]')].map((tab) => Math.round(tab.getBoundingClientRect().height)); const rows = [...document.querySelectorAll('#palette-results [role="option"]')].map((row) => Math.round(row.getBoundingClientRect().height)); return { font: getComputedStyle(field).fontSize, tabs, rows } })()`)
  assert.equal(search.font, "16px", "the field is 16px: iOS zooms the page into a smaller one")
  assert.ok(search.tabs.length > 0 && search.tabs.every((height) => height === search.tabs[0] && height >= 36), `each tab on one line, a finger's height: ${JSON.stringify(search.tabs)}`)
  assert.ok(search.rows.length > 0 && search.rows.every((height) => height >= 44), `each result 44 px: ${JSON.stringify(search.rows)}`)
  await capture("search.png")
  await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
  await until(`document.querySelector('[data-command-palette]') === null`, "Search closed")
  console.log(`PASS: Search takes the keyboard with the tap, its field 16px, tabs ${search.tabs[0]} px on one line, rows ${search.rows[0]} px`)

  // 4. and 5. A diff's long line and an answer's actions, drawn with their production classes in the phone's app.
  const drawn = await evaluate(`(() => {
    const host = document.createElement('div')
    host.className = 'web-app'
    host.style.cssText = 'position:fixed;inset:0;z-index:9999;background:var(--surface);padding:120px 16px 0'
    host.innerHTML = '<div class="rv-code" style="width:343px"><div class="rv-rows"><div class="rv-row" data-kind="add"><span class="rv-gutter"><span class="rv-number"></span><span class="rv-number">12</span><span class="rv-sign">+</span></span><span class="rv-text" data-long>export function backoff(baseDelayMs: number, attempt: number, random: number, capMs = 5_000): number {</span></div></div></div>'
      + '<div style="margin-top:40px"><span class="web-reply-actions"><button class="web-reply-action" data-reply-action="copy">Copy answer</button><button class="web-reply-action" data-reply-action="fork">Fork</button></span></div>'
      + '<div style="margin-top:40px" class="flex items-center gap-x-2 text-ui"><button data-review-turn class="-mx-1 px-1">Review</button><span>·</span><button data-undo-turn class="-mx-1 px-1">Undo</button></div>'
    document.body.append(host)
    const code = host.querySelector('.rv-code')
    const line = host.querySelector('[data-long]').getBoundingClientRect()
    const reach = ${REACH}
    const out = { sideways: code.scrollWidth - code.clientWidth, lineHeight: Math.round(line.height), copy: reach(host.querySelector('[data-reply-action=copy]')), fork: reach(host.querySelector('[data-reply-action=fork]')), review: reach(host.querySelector('[data-review-turn]')), undo: reach(host.querySelector('[data-undo-turn]')) }
    return out
  })()`)
  assert.equal(drawn.sideways, 0, `a long line wraps instead of scrolling sideways: ${JSON.stringify(drawn)}`)
  assert.ok(drawn.lineHeight > 30, `it takes more than one row: ${JSON.stringify(drawn)}`)
  for (const target of ["copy", "fork", "review", "undo"]) assert.ok(drawn[target] >= 44, `${target} takes a touch 44 px tall: ${JSON.stringify(drawn)}`)
  await capture("diff-and-actions.png")
  console.log(`PASS: a diff line wraps (${drawn.lineHeight} px tall); Copy answer ${drawn.copy}, Fork ${drawn.fork}, Review ${drawn.review}, Undo ${drawn.undo} px targets`)

  console.log(`Screenshots: ${evidence}`)
  guard.done()
  app.exit(0)
}
