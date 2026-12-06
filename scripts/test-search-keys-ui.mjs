import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { electronExit, guardElectronCheck } from "./lib/electron-check.mjs"
import { atSize, capturedPage, navigate, withMotion } from "./lib/test-window.mjs"
import { testScratch } from "./lib/test-scratch.mjs"

/**
 * Search driven from the keyboard alone, on the production view and the mock bridge's results (six files and two
 * conversations, enough to scroll): ⌘⇧F opens it with the caret in its field and the first match selected; ↑/↓ walk the
 * matches from the field, passing over each file's and conversation's header, the list scrolling to keep the selected
 * one in view; Enter opens a file at its line; ⌘Enter keeps what the pane showed and opens the file in a tab of its own,
 * and a conversation in a new tab; Escape closes Search. The view has no ruled lines: its field is a tone up.
 * Trusted input through CDP; screenshots go to `MAKO_UI_SHOTS` (else the printed scratch folder).
 */

if (process.versions.electron) {
  void checkWindow().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const { createServer } = await import("vite")
  const root = testScratch("mako-search-keys-ui-")
  const server = await createServer({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**"] } } })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-search-keys-check", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_UI_TEST_ROOT: root, MAKO_UI_TEST_URL: server.resolvedUrls.local[0] }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((resolveExit, reject) => {
      child.once("error", reject)
      child.once("exit", (code, signal) => resolveExit(electronExit("The search keys UI check", code, signal)))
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
  const guard = guardElectronCheck({ app, page, name: "The search keys UI check", ms: 180_000 })
  page.on("console-message", (details) => {
    if (details.level === "error") console.error(`[ui] ${details.message}`)
  })
  const send = (method, params) => page.debugger.sendCommand(method, params)
  const evaluate = (code) => page.executeJavaScript(code)
  const frames = () => evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))")
  const capture = async (name) => {
    await evaluate("document.fonts.ready.then(() => true)")
    await frames()
    await writeFile(join(shots, name), (await capturedPage(page)).toPNG())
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
  const KEYS = { Enter: 13, Escape: 27, ArrowDown: 40, ArrowUp: 38 }
  const press = async (key, { meta = false, shift = false } = {}) => {
    const modifiers = (meta ? 4 : 0) | (shift ? 8 : 0)
    const named = KEYS[key]
    const params = named
      ? { key, code: key, windowsVirtualKeyCode: named, modifiers }
      : { key, code: `Key${key.toUpperCase()}`, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0), modifiers }
    await send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...params })
    if (!named && !meta) await send("Input.dispatchKeyEvent", { type: "char", text: key, ...params })
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...params })
  }
  const type = (text) => send("Input.insertText", { text })

  const FIELD = `input[placeholder="Search this project and its conversations"]`
  const SELECTED = `document.querySelector('[data-search-row][data-selected]')?.dataset.searchRow`
  const inField = `document.activeElement?.matches(${JSON.stringify(FIELD)}) === true`
  /** The selected row lies inside the results' scroller. */
  const inView = `(() => { const row = document.querySelector('[data-search-row][data-selected]'); const box = document.getElementById('search-results'); if (!row || !box) return false; const r = row.getBoundingClientRect(), b = box.getBoundingClientRect(); return r.top >= b.top - 1 && r.bottom <= b.bottom + 1 })()`
  const viewerState = `import('/src/state/viewer.ts').then(({ viewerStore }) => { const s = viewerStore.get(); const pane = s.panes.find(p => p.id === s.focusedPaneId); return { active: s.documents[pane.activeId] && { path: s.documents[pane.activeId].path, line: s.documents[pane.activeId].line, pinned: s.documents[pane.activeId].pinned }, files: pane.tabIds.map(id => s.documents[id]).filter(d => d?.kind === 'file').map(d => ({ path: d.path, pinned: d.pinned })) } })`

  await navigate(window, `${base}?mock&plugins=none`)
  await until(`document.querySelector('[data-rail-threads-heading]') !== null`, "the rail draws")
  await evaluate(`import('/src/state/prefs.ts').then(({ prefsStore }) => { prefsStore.set({ theme: 'dark', railOpen: true }); return true })`)

  // ⌘⇧F: the caret in the field, the first match selected once results come.
  await press("f", { meta: true, shift: true })
  await until(inField, "Search opens with the caret in its field")
  await type("retryCharge")
  await until(`document.querySelectorAll('[data-search-row]').length > 10`, "matches are listed")
  assert.equal(await evaluate(SELECTED), "f:src/state/session.ts:12", "the first match is selected, not its file's header")
  assert.equal(await evaluate(`document.querySelector('[data-search-view] .border-b, [data-search-view] .border-hairline')`), null, "Search draws no ruled lines")
  console.log("PASS: ⌘⇧F opens Search with the caret in the field; the first match is selected; no ruled lines")
  await capture("01-search-first-match-dark.png")

  // ↓ walks the matches from the field, the caret staying there.
  for (let step = 0; step < 3; step += 1) await press("ArrowDown")
  await frames()
  assert.equal(await evaluate(SELECTED), "f:src/state/session.ts:63", "three ↓ walk three matches down")
  assert.ok(await evaluate(inField), "the caret stays in the field")
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(FIELD)}).value`), "retryCharge", "the arrows don't touch the query")
  // Past the file's last match, the next file's header is passed over.
  for (let step = 0; step < 4; step += 1) await press("ArrowDown")
  await frames()
  assert.equal(await evaluate(SELECTED), "f:src/state/acp.ts:15", "↓ passes over the next file's header to its first match")
  console.log("PASS: ↓ walks matches from the field, passing over headers, the caret and query untouched")

  // Far down: the list scrolls to keep the selected match in view, into the conversations.
  for (let step = 0; step < 40; step += 1) await press("ArrowDown")
  await until(inView, "the selected match is scrolled into view")
  assert.match(await evaluate(SELECTED), /^t:\/mock\/threads\//, "↓ reaches the conversations' matches")
  await capture("02-search-scrolled-to-conversations-dark.png")
  // At the end, ↓ stays on the last match.
  for (let step = 0; step < 10; step += 1) await press("ArrowDown")
  await frames()
  assert.equal(await evaluate(SELECTED), "t:/mock/threads/queue-drain.jsonl:1", "↓ at the last match stays there")
  // ↑ all the way back: the first match, scrolled into view again.
  for (let step = 0; step < 60; step += 1) await press("ArrowUp")
  await until(inView, "the first match is back in view")
  assert.equal(await evaluate(SELECTED), "f:src/state/session.ts:12", "↑ at the first match stays there")
  console.log("PASS: the list scrolls with the selection both ways and stops at either end")

  // Enter opens the selected file at its line, and closes Search.
  await press("ArrowDown")
  await press("Enter")
  await until(`document.querySelector(${JSON.stringify(FIELD)}) === null`, "Enter closes Search")
  await until(`${viewerState}.then(v => v.active?.path === 'src/state/session.ts' && v.active?.line === 29)`, "Enter opened the file at its line")
  assert.equal((await evaluate(viewerState)).active.pinned, false, "Enter opens a preview, as a click does")
  console.log("PASS: Enter opens the selected match's file at its line and closes Search")

  // ⌘Enter keeps what the pane shows and opens the next file in a tab of its own.
  // With the file's tab in front, ⌘⇧F brings Search back over the agent's tab, the caret in its field.
  await press("f", { meta: true, shift: true })
  await until(inField, "Search opens again over the file's tab")
  await until(`${SELECTED} === 'f:src/state/session.ts:29'`, "the selection came back where it was")
  for (let step = 0; step < 6; step += 1) await press("ArrowDown")
  await press("Enter", { meta: true })
  await until(`document.querySelector(${JSON.stringify(FIELD)}) === null`, "⌘Enter closes Search")
  await until(`${viewerState}.then(v => v.active?.path === 'src/state/acp.ts')`, "⌘Enter opened the file")
  const tabs = await evaluate(viewerState)
  assert.deepEqual(tabs.files, [{ path: "src/state/session.ts", pinned: true }, { path: "src/state/acp.ts", pinned: true }], "both files keep a tab of their own")
  console.log("PASS: ⌘Enter keeps the file the pane showed and opens the new one in a tab of its own")
  await capture("03-file-opened-in-new-tab-dark.png")

  // ⌘Enter on a conversation's match opens it in a new tab.
  await evaluate(`(() => { const bridge = window.mako; const open = bridge.openTab; bridge.openTab = (options) => { window.__openedTab = options; return open(options) }; return true })()`)
  await press("f", { meta: true, shift: true })
  await until(inField, "Search opens a third time")
  for (let step = 0; step < 60; step += 1) await press("ArrowDown")
  await frames()
  assert.equal(await evaluate(SELECTED), "t:/mock/threads/queue-drain.jsonl:1")
  await press("Enter", { meta: true })
  await until(`window.__openedTab?.sessionPath === '/mock/threads/queue-drain.jsonl'`, "⌘Enter opened the conversation in a new tab")
  console.log("PASS: ⌘Enter on a conversation's match opens it in a new tab")

  // Escape closes Search from the field, and the caret goes back where it was: the composer.
  await press("l", { meta: true })
  await until(`document.activeElement?.tagName === 'TEXTAREA'`, "the composer has the caret")
  await press("f", { meta: true, shift: true })
  await until(inField, "Search opens a fourth time")
  // Focus wandered off while it's open: ⌘⇧F again puts the caret back in its field.
  await evaluate("document.activeElement?.blur(), true")
  await press("f", { meta: true, shift: true })
  await until(inField, "⌘⇧F while Search is open puts the caret back in its field")
  console.log("PASS: ⌘⇧F while Search is open puts the caret back in its field")
  await press("Escape")
  await until(`document.querySelector(${JSON.stringify(FIELD)}) === null`, "Escape closes Search")
  await until(`document.activeElement?.tagName === 'TEXTAREA'`, "focus goes back to the composer")
  console.log("PASS: Escape closes Search and the caret goes back to the composer")

  // The light theme, for the record.
  await evaluate(`import('/src/state/prefs.ts').then(({ prefsStore }) => { prefsStore.set({ theme: 'light' }); return true })`)
  await press("f", { meta: true, shift: true })
  await until(inField, "Search opens in light")
  for (let step = 0; step < 12; step += 1) await press("ArrowUp")
  await until(inView, "the selected match in view, in light")
  const filled = await evaluate("[...document.querySelectorAll('[data-search-row]')].filter((row) => getComputedStyle(row).backgroundColor !== 'rgba(0, 0, 0, 0)').map((row) => row.dataset.searchRow)")
  assert.deepEqual(filled, [await evaluate(SELECTED)], "the selected match alone wears the fill, at once")
  await capture("04-search-selected-light.png")
  await press("Escape")

  guard.done()
  app.exit(0)
}
