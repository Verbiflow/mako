import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { manualDevUpdates } from "../electron/dev-updates.mjs"
import { electronExit, guardElectronCheck } from "./lib/electron-check.mjs"
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, capturedPage, navigate, withMotion } from "./lib/test-window.mjs"

/**
 * The rail against the production components and the fixture catalogue:
 * position never carries status, a folder moves only when you work there,
 * the pointer holds the order, rows that move glide and scrolling moves
 * none of them, rows never regroup by state (what needs you is the Inbox,
 * opened from the rail's top rows), Archived lives behind the filter, and a Thread Mako started to set a
 * project up says so.
 * Screenshots of every view, dark and light, stay in the printed directory;
 * `--port` serves the page on that port (default: any free one).
 */

if (process.versions.electron) {
  void checkWindow().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const { uiVite } = await import("./lib/ui-vite.mjs")
  const portAt = process.argv.indexOf("--port")
  const port = portAt === -1 ? 0 : Number(process.argv[portAt + 1])
  const root = testScratch("mako-rail-ui-")
  const server = await uiVite({
    cacheDir: join(root, "cache"),
    define: { "import.meta.env.MAKO_MANUAL_RELOAD": "true" },
    plugins: [manualDevUpdates()],
    server: { host: "127.0.0.1", port, strictPort: port !== 0 },
  })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-rail-check", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_UI_TEST_ROOT: root, MAKO_UI_TEST_URL: server.resolvedUrls.local[0] }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((resolveExit, reject) => {
      child.once("error", reject)
      child.once("exit", (code, signal) => resolveExit(electronExit("The rail UI check", code, signal)))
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
  const window = atSize(new BrowserWindow({ width: 1280, height: 900, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } }), 1280, 900)
  const page = window.webContents
  page.debugger.attach("1.3")
  const guard = guardElectronCheck({ app, page, name: "The rail UI check", ms: 90_000 })
  page.on("console-message", (details) => {
    if (details.level === "error" || details.level === "warning") console.error(`[ui] ${details.message}`)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const frames = () => evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))")
  const capture = async (name) => {
    await evaluate("document.fonts.ready.then(() => true)")
    // Evidence shows rows where they land, not mid-glide.
    await evaluate(`Promise.all([...document.querySelectorAll('.thread-jump-scope [data-flip-key]')].flatMap(node => node.getAnimations()).map(animation => animation.finished.catch(() => {}))).then(() => true)`)
    await frames()
    await writeFile(join(root, name), (await capturedPage(page)).toPNG())
    const rail = await evaluate(`(() => { const r = document.querySelector('.thread-jump-scope').getBoundingClientRect(); return {x: Math.floor(r.x), y: Math.floor(r.y), width: Math.ceil(r.width), height: Math.ceil(r.height)} })()`)
    await writeFile(join(root, name.replace(".png", "-rail.png")), (await capturedPage(page, rail)).toPNG())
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
  const move = (x, y) => page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x, y })
  const click = async (selector) => {
    const point = await evaluate(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); if (!node) throw new Error('Missing click target ' + ${JSON.stringify(selector)}); const r = node.getBoundingClientRect(); return {x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2)} })()`)
    await move(point.x, point.y)
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, ...point })
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...point })
  }
  const folderOrder = () => evaluate(`[...document.querySelectorAll('.thread-jump-scope [data-flip-key^="folder:"]')].map(node => node.dataset.flipKey)`)
  const rowsIn = (folderKey) => evaluate(`[...document.querySelector('.thread-jump-scope [data-flip-key=${JSON.stringify(folderKey)}]').closest('section').querySelectorAll('[data-thread-row]')].map(node => node.dataset.flipKey)`)
  const flipping = (key) => evaluate(`document.querySelector('.thread-jump-scope [data-flip-key=${JSON.stringify(key)}]')?.getAnimations().some(animation => animation.id === 'rail-flip') ?? false`)
  const anyFlipping = () => evaluate(`[...document.querySelectorAll('.thread-jump-scope [data-flip-key]')].flatMap(node => node.getAnimations()).filter(animation => animation.id === 'rail-flip').length`)
  const wheel = (deltaY) => evaluate(`(() => { const s = document.querySelector('.scroll-fade-scroller'); s.scrollTop += ${deltaY}; return s.scrollTop })()`)

  await navigate(window, `${base}?mock`)
  await until(`document.querySelector('[data-rail-threads-heading]') !== null`)
  await evaluate(`import('/src/state/prefs.ts').then(({prefsStore}) => prefsStore.set({railGrouping: 'project', railWidth: 264, theme: 'dark'}))`)
  await until(`document.querySelectorAll('.thread-jump-scope [data-flip-key^="folder:"]').length >= 2`, "folders rendered")
  await move(900, 500)
  await frames()

  // No view switch: the Threads heading, then the glyphs, on one line that fits at the default width.
  const header = await evaluate(`(() => { const heading = document.querySelector('[data-rail-threads-heading]'); const glyph = document.querySelector('[aria-label="Filter and sort"]').getBoundingClientRect(); return {headingRight: heading.getBoundingClientRect().right, glyphLeft: glyph.left, heading: heading.textContent, switcher: document.querySelector('[aria-label="Thread view"]') !== null} })()`)
  assert.equal(header.heading, "By project")
  assert.equal(header.switcher, false, "the Projects / Recent / Status switch is gone")
  assert.ok(header.headingRight <= header.glyphLeft, `The heading must fit beside the glyphs, received ${JSON.stringify(header)}`)
  await capture("rail-projects.png")

  const before = await folderOrder()
  assert.ok(before.length >= 2)
  const lastFolder = before[before.length - 1]
  const [victim] = await rowsIn(lastFolder)
  const victimRef = await evaluate(`import('/src/state/threads.ts').then(({threadsStore}) => threadsStore.get().threads.find(ref => ref.path === ${JSON.stringify(victim)}))`)
  assert.ok(victimRef, "the last folder has a native row")

  // 1. Status changes the row's mark, never the place; the project says nothing of it while open (the calm rail).
  await evaluate(`import('/src/state/threads.ts').then(({setThreadRunning}) => setThreadRunning(${JSON.stringify(victim)}, true))`)
  await until(`document.querySelector('.thread-jump-scope [data-thread-row][data-flip-key=${JSON.stringify(victim)}] [data-live-mark="working"]') !== null`, "the row's mark works")
  assert.equal(await evaluate(`document.querySelectorAll('.thread-jump-scope [data-folder-activity]').length`), 0, "no project chip counts it")
  assert.deepEqual(await folderOrder(), before, "a thread starting work must not lift its folder")
  await evaluate(`import('/src/state/threads.ts').then(({applyThreadRun}) => applyThreadRun({path: ${JSON.stringify(victim)}, harness: ${JSON.stringify(victimRef.harness)}, status: 'done'}))`)
  await until(`document.querySelector('.thread-jump-scope [data-thread-row][data-flip-key=${JSON.stringify(victim)}] [data-live-mark="unread"]') !== null`, "the row's mark wears the unread answer")
  assert.deepEqual(await folderOrder(), before, "a finished turn must not lift its folder")
  console.log("PASS: working and finished-unread change the row's mark, not the folder's place")

  // 1b. The unread answer is one fresh mark on its row; a failure is an
  // outcome you acknowledge by opening the thread.
  const victimRow = `.thread-jump-scope [data-thread-row][data-flip-key=${JSON.stringify(victim)}]`
  // Since the calm rows (#1415) the fin is gone from the row: the unread answer is the row's one status mark, a 6 px dot
  // in the sea at its end before the time (`StatusDot`), where a settled row has none.
  const unreadDot = `${victimRow} [data-row-end] [data-status-dot][data-live-mark="unread"] .status-dot-fill`
  await until(`document.querySelector(${JSON.stringify(unreadDot)}) !== null`, "the finished row wears the unread mark")
  const dotStyle = await evaluate(`(() => { const dot = document.querySelector(${JSON.stringify(unreadDot)}); const s = getComputedStyle(dot); const sea = document.createElement('span'); sea.style.color = 'var(--sea)'; document.body.append(sea); const seaColor = getComputedStyle(sea).color; sea.remove(); const time = dot.closest('[data-row-end]').querySelector('.tabular'); return {width: s.width, height: s.height, background: s.backgroundColor, sea: seaColor, beforeTime: dot.getBoundingClientRect().right <= time.getBoundingClientRect().left} })()`)
  assert.equal(dotStyle.width, "6px", `the mark is a 6px dot, received ${JSON.stringify(dotStyle)}`)
  assert.equal(dotStyle.height, "6px", `the mark is a 6px dot, received ${JSON.stringify(dotStyle)}`)
  assert.equal(dotStyle.background, dotStyle.sea, `the unread dot is the sea, received ${JSON.stringify(dotStyle)}`)
  assert.equal(dotStyle.beforeTime, true, `the dot stands before the row's time, received ${JSON.stringify(dotStyle)}`)
  await capture("rail-unread.png")
  const failFolder = before[0]
  const failing = (await rowsIn(failFolder))[1]
  assert.ok(failing, "the first folder has a second row to fail")
  await evaluate(`import('/src/state/threads.ts').then(({applyThreadRun}) => { applyThreadRun({path: ${JSON.stringify(failing)}, harness: ${JSON.stringify(victimRef.harness)}, status: 'running'}); applyThreadRun({path: ${JSON.stringify(failing)}, harness: ${JSON.stringify(victimRef.harness)}, status: 'failed', error: 'The provider exited'}) })`)
  const failingRow = `.thread-jump-scope [data-thread-row][data-flip-key=${JSON.stringify(failing)}]`
  await until(`document.querySelector(${JSON.stringify(`${failingRow} [data-live-mark="failed"]`)}) !== null`, "the failed row wears the failure")
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(`${failingRow} [data-status-end="failed"]`)})?.textContent`), "Failed", "and says so where its time stood")
  assert.deepEqual(await folderOrder(), before, "a failure must not lift its folder")
  await capture("rail-failed.png")
  await click(failingRow)
  await until(`document.querySelector(${JSON.stringify(`${failingRow} [data-live-mark="failed"]`)}) === null`, "opening the failed thread stands its mark down")
  await evaluate(`import('/src/state/threads.ts').then(({threads}) => threads.closeViewer())`)
  await move(900, 500)
  await frames()
  console.log("PASS: the unread answer is a sea dot at the row's end; a failure is acknowledged by opening it")

  // 2. An agent's reply landing in a file does not lift its folder either; the row glides within it.
  const firstFolder = before[0]
  const firstRows = await rowsIn(firstFolder)
  assert.ok(firstRows.length >= 2, "the first folder shows several rows")
  const climber = firstRows[firstRows.length - 1]
  await evaluate(`import('/src/state/threads.ts').then(({threadsStore, applyThreadRef}) => { const ref = threadsStore.get().threads.find(ref => ref.path === ${JSON.stringify(climber)}); applyThreadRef({...ref, updatedAt: new Date(Date.now() + 60_000).toISOString(), bytes: (ref.bytes ?? 0) + 1}) })`)
  await frames()
  assert.equal((await rowsIn(firstFolder))[0], climber, "an idle thread follows its file within the folder")
  assert.equal(await flipping(climber), true, "the row that moved glides to its new place")
  assert.deepEqual(await folderOrder(), before, "a reply in a file must not reorder folders")
  await evaluate(`import('/src/state/threads.ts').then(({threadsStore, applyThreadRef}) => { const ref = threadsStore.get().threads.find(ref => ref.path === ${JSON.stringify(victim)}); applyThreadRef({...ref, updatedAt: new Date(Date.now() + 120_000).toISOString(), bytes: (ref.bytes ?? 0) + 1}) })`)
  await frames()
  assert.deepEqual(await folderOrder(), before, "the newest file in the last folder does not lift it")
  console.log("PASS: files changing never move folders; rows glide")

  // 2b. Scrolling is not a move. Every row's position on screen changes when
  // the rail scrolls while its position in the list does not, and the flip
  // read the first as the second: scroll the rail, then move the pointer into
  // it — the one commit that always follows — and the whole visible column
  // slid back through the scroll distance. That is the rail "jumping around".
  await move(900, 500)
  // Short enough that the fixture catalogue overflows it; a rail that fits
  // cannot demonstrate a scroll.
  const fullSize = window.getContentSize()
  window.setContentSize(fullSize[0], 360)
  await until(`document.querySelector('.scroll-fade-scroller').scrollHeight > document.querySelector('.scroll-fade-scroller').clientHeight`, "the rail overflows a short window")
  const settle = () => evaluate(`Promise.all([...document.querySelectorAll('.thread-jump-scope [data-flip-key]')].flatMap(node => node.getAnimations()).map(a => a.finished.catch(() => {}))).then(() => true)`)
  await settle()
  await frames()
  const scrolled = await wheel(160)
  assert.ok(scrolled > 0, "the shortened rail scrolls")
  await frames()
  const scrolledOrder = await folderOrder()
  const railPoint = await evaluate(`(() => { const r = document.querySelector('.scroll-fade-scroller').getBoundingClientRect(); return {x: Math.round(r.x + 30), y: Math.round(r.y + r.height / 2)} })()`)
  await move(railPoint.x, railPoint.y)
  await frames()
  assert.equal(await anyFlipping(), 0, "scrolling the rail must not make its rows glide")
  assert.deepEqual(await folderOrder(), scrolledOrder, "scrolling changes nothing about the order")
  await move(900, 500)
  await frames()
  await wheel(-scrolled)
  await frames()
  assert.equal(await anyFlipping(), 0, "scrolling back is not a move either")
  window.setContentSize(fullSize[0], fullSize[1])
  await frames()
  await settle()
  console.log("PASS: scrolling the rail moves no row")

  // 3. The pointer holds the order; leaving releases it.
  const rowPoint = await evaluate(`(() => { const r = document.querySelector('.thread-jump-scope [data-thread-row]').getBoundingClientRect(); return {x: Math.round(r.x + 30), y: Math.round(r.y + r.height / 2)} })()`)
  await move(rowPoint.x, rowPoint.y)
  await frames()
  const heldRows = await rowsIn(firstFolder)
  const riser = heldRows[heldRows.length - 1]
  await evaluate(`import('/src/state/threads.ts').then(({threadsStore, applyThreadRef}) => { const ref = threadsStore.get().threads.find(ref => ref.path === ${JSON.stringify(riser)}); applyThreadRef({...ref, updatedAt: new Date(Date.now() + 180_000).toISOString(), bytes: (ref.bytes ?? 0) + 1}) })`)
  await frames()
  assert.deepEqual(await rowsIn(firstFolder), heldRows, "nothing changes place while the pointer is in the rail")
  await move(900, 500)
  await until(`[...document.querySelector('.thread-jump-scope [data-flip-key=${JSON.stringify(firstFolder)}]').closest('section').querySelectorAll('[data-thread-row]')][0]?.dataset.flipKey === ${JSON.stringify(riser)}`, "the held order releases when the pointer leaves")
  console.log("PASS: the pointer holds the order and leaving releases it")

  // 3b. A row's full text is the rail's own tip, never a native title:
  // it arrives after a short wait, hands over to the next row at once,
  // stands down over the row's controls, and leaves with the pointer.
  const tipRows = ".thread-jump-scope [data-thread-row][data-tip]"
  const tip = () => evaluate(`document.querySelector('[data-rail-tip]')?.textContent ?? null`)
  const tipText = (index) => evaluate(`document.querySelectorAll(${JSON.stringify(tipRows)})[${index}]?.dataset.tip.replaceAll('\\n', '') ?? null`)
  const tipRowPoint = (index) => evaluate(`(() => { const r = document.querySelectorAll(${JSON.stringify(tipRows)})[${index}].getBoundingClientRect(); return {x: Math.round(r.x + 30), y: Math.round(r.y + r.height / 2)} })()`)
  assert.equal(await evaluate(`document.querySelectorAll('.thread-jump-scope [data-thread-row][title]').length`), 0, "no row carries a native title")
  assert.ok((await evaluate(`document.querySelectorAll(${JSON.stringify(tipRows)}).length`)) >= 2, "rows carry their full text as data-tip")
  await new Promise((resolveWait) => setTimeout(resolveWait, 400))
  const firstTipRow = await tipRowPoint(0)
  await move(firstTipRow.x, firstTipRow.y)
  await frames()
  assert.equal(await tip(), null, "no tip before the wait")
  await until(`document.querySelector('[data-rail-tip]') !== null`, "the tip appears after the wait")
  assert.equal(await tip(), await tipText(0), "the tip carries the row's full text")
  const tipBox = await evaluate(`(() => { const r = document.querySelector('[data-rail-tip]').getBoundingClientRect(); const row = document.querySelector(${JSON.stringify(tipRows)}).getBoundingClientRect(); return {below: r.top >= row.bottom, left: Math.abs(r.left - row.left) < 1, inside: r.right <= window.innerWidth && r.bottom <= window.innerHeight} })()`)
  assert.deepEqual(tipBox, { below: true, left: true, inside: true }, `the tip sits under the row's left edge, received ${JSON.stringify(tipBox)}`)
  await capture("rail-tip.png")
  assert.equal(await tip(), await tipText(0), "the tip stays while the pointer rests on the row")
  const secondTipRow = await tipRowPoint(1)
  await move(secondTipRow.x, secondTipRow.y)
  await frames()
  assert.equal(await tip(), await tipText(1), "the next row's tip shows without a second wait")
  const pinPoint = await evaluate(`(() => { const r = document.querySelectorAll(${JSON.stringify(tipRows)})[1].querySelector('[data-tip-quiet] button').getBoundingClientRect(); return {x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2)} })()`)
  await move(pinPoint.x, pinPoint.y)
  await frames()
  assert.equal(await tip(), null, "the tip stands down over the row's controls")
  await move(secondTipRow.x, secondTipRow.y)
  await frames()
  assert.equal(await tip(), await tipText(1), "and returns when the pointer does")
  await move(900, 500)
  await frames()
  assert.equal(await tip(), null, "the tip leaves with the pointer")
  console.log("PASS: the rail's tip replaces the native title")

  // 3c. A row's controls float over its trailing edge: the pointer shows
  // them without taking any width from the title.
  const firstRow = `document.querySelectorAll(${JSON.stringify(tipRows)})[0]`
  const titleWidth = () => evaluate(`${firstRow}.querySelector('[data-row-title]').getBoundingClientRect().width`)
  const controlsShown = `((controls) => controls.offsetParent !== null && getComputedStyle(controls).opacity === '1')(${firstRow}.querySelector('.rail-row-actions'))`
  const restingWidth = await titleWidth()
  assert.equal(await evaluate(controlsShown), false, "a row's controls are hidden at rest")
  const hoverPoint = await tipRowPoint(0)
  await move(hoverPoint.x, hoverPoint.y)
  await until(controlsShown, "a row's controls appear under the pointer")
  assert.equal(await titleWidth(), restingWidth, "the title keeps its width while the controls show")
  await move(900, 500)
  await frames()
  console.log("PASS: a row's controls float over it; hovering never re-truncates its title")

  // 4. Only working there lifts a folder: a message to a Session there, from any device, as its owner lists it.
  const prompted = {
    session: { id: "prompted-elsewhere", harness: victimRef.harness, cwd: victimRef.workspace ?? victimRef.cwd, status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [] },
    revision: 1,
    createdAt: Date.now() - 30 * 86_400_000,
    promptedAt: Date.now(),
  }
  await evaluate(`import('/src/state/live-recovery.ts').then(({listLive}) => listLive([${JSON.stringify(prompted)}]))`)
  await until(`document.querySelector('.thread-jump-scope [data-flip-key^="folder:"]')?.dataset.flipKey === ${JSON.stringify(lastFolder)}`, "your own prompt lifts the folder")
  assert.equal(await flipping(lastFolder), true, "the lifted folder glides up")
  await capture("rail-projects-lifted.png")
  console.log("PASS: a prompt sent in a folder, from any device, lifts it, with a glide")

  // 5. Recent, a choice in the heading's view menu, is the same rows in one list, held the same way.
  await click('[data-rail-threads-heading]')
  await until(`document.querySelector('[data-rail-show="recent"]') !== null`)
  await click('[data-rail-show="recent"]')
  await until(`document.querySelector('[data-rail-threads-heading]')?.textContent === 'Recent'`)
  await until(`document.querySelectorAll('.thread-jump-scope [data-thread-row]').length > 0 && document.querySelectorAll('.thread-jump-scope [data-flip-key^="folder:"]').length === 0`)
  await capture("rail-recent.png")

  // 6. Rows hold their place whatever their state; what needs you is the Inbox, opened from the rail's top rows.
  assert.equal(await evaluate(`document.querySelector('[data-board-section]')`), null, "the rail has no status board")
  await click('[data-rail-top-row="inbox"]')
  await until(`document.querySelector('[data-inbox]') !== null`, "the Inbox opens")
  await until(`[...document.querySelectorAll('[data-inbox-section="read"] [data-inbox-item]')].some(node => node.dataset.inboxItem === ${JSON.stringify(`read:${victim}`)})`, "the unread answer is To read")
  await capture("rail-inbox.png")
  const recentRows = await evaluate(`[...document.querySelectorAll('.thread-jump-scope [data-thread-row]')].map(node => node.dataset.flipKey).join()`)
  await evaluate(`import('/src/state/threads.ts').then(({setThreadAttention}) => setThreadAttention(${JSON.stringify(victim)}, {kind: 'needs-permission', since: Date.now(), detail: 'Run npm test?'}))`)
  await until(`[...document.querySelectorAll('[data-inbox-section="needs"] [data-inbox-item]')].some(node => node.dataset.inboxItem === ${JSON.stringify(`waiting:${victim}`)})`, "the ask leads the Inbox")
  assert.equal(await evaluate(`document.querySelector('[data-inbox-count]')?.textContent`), "1", "the Inbox row counts the ask")
  assert.equal(await evaluate(`[...document.querySelectorAll('.thread-jump-scope [data-thread-row]')].map(node => node.dataset.flipKey).join()`), recentRows, "an ask moves no row")
  await capture("rail-inbox-needs.png")
  await evaluate(`import('/src/state/threads.ts').then(({setThreadAttention}) => setThreadAttention(${JSON.stringify(victim)}, null))`)
  await until(`document.querySelector('[data-inbox-section="needs"]') === null && document.querySelector('[data-inbox-count]') === null`)
  await click('[data-rail-top-row="inbox"]')
  await until(`document.querySelector('[data-inbox]') === null`, "the Inbox row closes it again")
  console.log("PASS: rows hold their place; the Inbox holds what needs you")

  // 6. Archived stands apart at the foot of the heading's view menu and names itself while showing; the filter lists
  // agents, order and scope, and no view.
  await click('[aria-label="Filter and sort"]')
  await until(`document.querySelector('[data-slot="popover-content"]') !== null`)
  assert.equal(await evaluate(`document.querySelector('[data-slot="popover-content"] [data-rail-show]')`), null, "the filter repeats no view")
  await capture("rail-filter.png")
  await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
  await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
  await until(`document.querySelector('[data-slot="popover-content"]') === null`)
  await click('[data-rail-threads-heading]')
  await until(`document.querySelector('[role="menu"] [data-rail-show="archived"]') !== null`)
  await click('[role="menu"] [data-rail-show="archived"]')
  await until(`document.querySelector('[data-rail-threads-heading]')?.textContent === 'Archived'`, "the heading names Archived")
  // The menu has left before the heading opens it again: a click as it fades closes nothing and opens nothing.
  await until(`document.querySelector('[role="menu"]') === null`, "the view menu closed")
  await click('[data-rail-threads-heading]')
  await until(`document.querySelector('[role="menu"] [data-rail-show="project"]') !== null`)
  await click('[role="menu"] [data-rail-show="project"]')
  await until(`document.querySelector('[data-rail-threads-heading]')?.textContent === 'By project'`, "the heading names By project")
  console.log("PASS: Archived is reached from the view menu and the menu returns to the projects")

  // 7. Reduced motion: rows still move, nothing glides. The pointer leaves the rail first: the view menu's last click was
  // on it, and a pointer there holds the order (3).
  await page.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] })
  await until(`window.matchMedia('(prefers-reduced-motion: reduce)').matches`)
  await move(900, 500)
  await frames()
  const quietRows = await rowsIn(firstFolder)
  const quietRiser = quietRows[quietRows.length - 1]
  await evaluate(`import('/src/state/threads.ts').then(({threadsStore, applyThreadRef}) => { const ref = threadsStore.get().threads.find(ref => ref.path === ${JSON.stringify(quietRiser)}); applyThreadRef({...ref, updatedAt: new Date(Date.now() + 240_000).toISOString(), bytes: (ref.bytes ?? 0) + 1}) })`)
  await until(`[...document.querySelector('.thread-jump-scope [data-flip-key=${JSON.stringify(firstFolder)}]').closest('section').querySelectorAll('[data-thread-row]')][0]?.dataset.flipKey === ${JSON.stringify(quietRiser)}`, "the row rises under reduced motion")
  assert.equal(await flipping(quietRiser), false, "reduced motion moves rows without a glide")
  console.log("PASS: reduced motion is honoured")
  await page.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [] })

  // 8. A Thread Mako starts to set a project up says so in its row's tip, and keeps saying so once the host has
  // recorded it; no other row does. The row draws no chip for it (the calm rail).
  const purposeRows = () => evaluate(`[...document.querySelectorAll('.thread-jump-scope [data-thread-row][data-thread-purpose]')].map(row => ({ text: row.textContent, label: row.getAttribute('aria-label'), kind: row.dataset.threadPurpose, tip: row.dataset.tip ?? '', chip: row.querySelector('[data-thread-purpose]') !== null }))`)
  await navigate(window, `${base}?mock&app=setup`)
  await until(`document.querySelector('[data-app-control]') !== null && document.querySelectorAll('.thread-jump-scope [data-thread-row]').length > 0`, "the setup desk rendered")
  assert.deepEqual(await purposeRows(), [], "no row is a setup Thread before one starts")
  await evaluate(`(() => { const trigger = document.querySelector('[data-app-control]'); trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })); trigger.click(); return true })()`)
  await until(`document.querySelector('[data-app-action="set-up"]') !== null`, "the setup choices opened")
  await evaluate(`(document.querySelector('[data-app-action="set-up"]').click(), true)`)
  await until(`[...document.querySelectorAll('.thread-jump-scope [data-thread-row][data-thread-purpose="setup"]')].some(row => row.textContent.includes('Set up mako'))`, "the new setup Thread's row is marked setup")
  await until(`import('/src/state/acp-state.ts').then(({acpStore}) => Object.values(acpStore.get().conversations).some(conversation => conversation.kind === 'live' && conversation.title === 'Set up mako' && conversation.threadId))`, "the setup Thread is live under its Thread")
  await until(`document.querySelector('.thread-jump-scope [data-thread-row][data-thread-purpose]')?.dataset.tip?.includes('Mako started this Thread to set up mako')`, "the host's record names the project in the tip")
  const started = await purposeRows()
  assert.equal(started.length, 1, `one setup row, received ${JSON.stringify(started)}`)
  assert.equal(started[0].chip, false, "no chip on the row")
  assert.match(started[0].label ?? started[0].text, /Set up mako/)
  if (started[0].label) assert.match(started[0].label, /setup Thread/, "a row that names itself for assistive tech says it's a setup Thread")
  await capture("rail-setup.png")

  await navigate(window, `${base}?mock&app=rail`)
  await until(`document.querySelector('.thread-jump-scope [data-thread-row][data-thread-purpose]') !== null`, "the rail desk's setup Thread is marked")
  const recorded = await purposeRows()
  assert.equal(recorded.length, 1, `only the Thread recorded as a setup Thread is marked, received ${JSON.stringify(recorded)}`)
  assert.match(recorded[0].text, /Set up api/)
  assert.match(recorded[0].tip, /Mako started this Thread to set up api/)
  await capture("rail-setup-recorded.png")
  console.log("PASS: a setup Thread says so in its tip, and only it")

  guard.done()
  console.log("Rail UI checks clean: stable folders, pointer hold, glides, scrolling, the Inbox, archived filter, reduced motion, setup Threads")
  app.exit(0)
}
