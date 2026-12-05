import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { electronExit, guardElectronCheck } from "./lib/electron-check.mjs"
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, capturedPage, navigate, withMotion } from "./lib/test-window.mjs"

/**
 * The rail's Apexes as the person arranges them, on the mock desk's Apexes (`?mock&app=apex&apexes=4`), with trusted
 * input throughout. Two Apexes pinned from their rows' menus stand as tiles at the top, three to a row at the rail's
 * width, each with its name and its dot, and leave the list; a tile opens its conversation and leaves the rail as it
 * was; Unpin from its menu returns its row. The header's `⋯` makes a folder, named as it's made; an Apex dragged onto
 * its header goes in, onto the Apexes title comes out, and under Manual a drag between rows places it, which switching
 * sorts away and back keeps. A folder folds by its header and by ← and →, and its rows leave ⌘1–9's count. The
 * arrangement follows the account, and a reload keeps it; deleting a folder puts its Apexes back at the top level.
 * Screenshots land in the printed directory. `--url <base>` uses a running Vite server instead of starting one.
 */

if (process.versions.electron) {
  void check().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const given = process.argv.indexOf("--url")
  const root = testScratch("mako-apex-folders-ui-")
  let server
  let base = given > 0 ? process.argv[given + 1] : undefined
  if (!base) {
    const { uiVite } = await import("./lib/ui-vite.mjs")
    server = await uiVite({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**"] } } })
    await server.listen()
    base = server.resolvedUrls.local[0]
  }
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-apex-folders-ui", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_UI_TEST_ROOT: root, MAKO_UI_TEST_URL: base }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    console.log(`Screenshots: ${root}`)
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((done, fail) => {
      child.once("error", fail)
      child.once("exit", (code, signal) => done(electronExit("The Apex folders UI check", code, signal)))
    })
  } finally {
    await server?.close()
  }
}

async function check() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_UI_TEST_ROOT
  const base = process.env.MAKO_UI_TEST_URL.replace(/\/$/, "")
  app.setPath("userData", join(root, "profile"))
  withMotion(app)
  await app.whenReady()
  const window = atSize(new BrowserWindow({ width: 1280, height: 900, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } }), 1280, 900)
  const page = window.webContents
  page.debugger.attach("1.3")
  const guard = guardElectronCheck({ app, page, name: "The Apex folders UI check", ms: 180_000 })
  page.on("console-message", (details) => {
    if (details.level === "error") console.error(`[ui] ${details.message}`)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const frames = () => evaluate("new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))")
  const pause = (ms) => new Promise((done) => setTimeout(done, ms))
  /** The rail, or the whole window (`whole`). */
  const capture = async (name, whole = false) => {
    await evaluate("document.fonts.ready.then(() => true)")
    await frames()
    await writeFile(join(root, name), (await capturedPage(page, whole ? undefined : { x: 0, y: 0, width: 300, height: 900 })).toPNG())
  }
  const until = async (code, label = code) => {
    guard.at(label)
    const deadline = Date.now() + 30_000
    // A page Vite reloads (its first bundling of dependencies) can leave a call unanswered: each try is bounded.
    const tried = () => Promise.race([evaluate(code).catch(() => false), pause(3_000).then(() => false)])
    while (!(await tried())) {
      if (Date.now() > deadline) {
        const seen = await Promise.race([evaluate(`(document.querySelector('.thread-jump-scope')?.innerText ?? document.body.innerText).slice(0, 600)`).catch((error) => String(error)), pause(3_000).then(() => "the page doesn't answer")])
        await Promise.race([capture("failure.png"), pause(5_000)])
        throw new Error(`Timed out waiting for ${label}. The rail: ${seen}`)
      }
      await pause(30)
    }
  }
  const move = (x, y, buttons = 0) => page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, ...(buttons && { button: "left", buttons }) })
  /**
   * Where `selector` stands once the rail has come to rest: no folder still folding (`data-folding`) and the same
   * centre three frames running. A fold clamps a scrolled rail as it collapses, so a header above it slides for a few
   * hundred ms; measured two frames after the key that folded it, the header's click landed beside it and Design
   * stayed folded (5 of about 216 CI runs, 2026-12-02 to 04).
   */
  const point = async (selector) => evaluate(`new Promise((done, fail) => { let last, same = 0, frames = 0; const look = () => { const node = ${selector.startsWith("(") ? selector : `document.querySelector(${JSON.stringify(selector)})`}; if (!node) return fail(new Error('Missing target ' + ${JSON.stringify(selector)})); const r = node.getBoundingClientRect(); const at = {x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), top: r.top, bottom: r.bottom}; same = !document.querySelector('[data-folding]') && last && last.x === at.x && last.y === at.y ? same + 1 : 0; last = at; if (same >= 2 || ++frames > 120) return done(at); requestAnimationFrame(look) }; look() })`)
  const click = async (selector, button = "left") => {
    const at = await point(selector)
    await move(at.x, at.y)
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mousePressed", button, clickCount: 1, x: at.x, y: at.y })
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseReleased", button, clickCount: 1, x: at.x, y: at.y })
    await frames()
  }
  const key = (type, keyName, code, keyCode, modifiers = 0) => page.debugger.sendCommand("Input.dispatchKeyEvent", { type, key: keyName, code, modifiers, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode })
  const press = async (keyName, code, keyCode, modifiers = 0) => {
    await key("rawKeyDown", keyName, code, keyCode, modifiers)
    await key("keyUp", keyName, code, keyCode, modifiers)
    await frames()
  }
  const menuItem = (text) => `([...document.querySelectorAll('[role=menuitem], [role=menuitemradio]')].find((item) => item.textContent.trim() === ${JSON.stringify(text)}))`
  const chooseInMenu = async (text) => {
    await until(`Boolean(${menuItem(text)})`, `the menu's ${text}`)
    await click(menuItem(text))
    await until(`!${menuItem(text)}`, `the menu closed after ${text}`)
  }
  const apexRow = (title) => `([...document.querySelectorAll('.thread-jump-scope [data-apex-slot] [data-apex-row]')].find((row) => row.querySelector('[data-row-title]')?.textContent === ${JSON.stringify(title)}))`
  const folderHeader = (name) => `(document.querySelector('.thread-jump-scope [data-apex-folder-section][data-apex-folder-name=${JSON.stringify(name)}] [data-apex-folder]'))`
  /** The Apexes listed, top to bottom: each its title and its folder's name, "" at the top level. */
  const listed = () => evaluate(`[...document.querySelectorAll('.thread-jump-scope [data-apex-slot]')].filter((slot) => !slot.closest('[inert]')).map((slot) => [slot.querySelector('[data-row-title]')?.textContent, slot.closest('[data-apex-folder-section]')?.dataset.apexFolderName ?? ''])`)
  const places = () => evaluate(`import('/src/state/prefs.ts').then(({prefsStore}) => JSON.parse(JSON.stringify(prefsStore.get().railApexes)))`)
  const settled = async () => {
    await pause(260)
    // Rows land where they go before they're read: the glides and folds, not the rings that turn for ever.
    await evaluate("Promise.all(document.getAnimations().filter((animation) => animation.effect?.getComputedTiming().endTime !== Infinity).map((animation) => animation.finished.catch(() => {}))).then(() => true)")
  }
  /** Lifts `from` and lets go at `y` beside it, in ten steps, the way a hand moves. */
  const drag = async (from, toY, shot) => {
    const start = await point(from)
    await move(start.x, start.y)
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, x: start.x, y: start.y })
    for (let step = 1; step <= 10; step += 1) await move(start.x, Math.round(start.y + ((toY - start.y) * step) / 10), 1)
    await until(`document.querySelector('[data-apex-drag-ghost]') !== null`, "the Apex lifted")
    if (shot) await capture(shot)
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, x: start.x, y: toY })
    await until(`document.querySelector('[data-apex-drag-ghost]') === null`, "dropped")
    await move(900, 500)
    await settled()
  }

  await navigate(window, `${base}/?mock&app=apex&apexes=4`)
  await until(`document.querySelectorAll('.thread-jump-scope [data-apex-slot] [data-apex-row]').length === 5`, "the five Apexes")
  await evaluate(`import('/src/state/prefs.ts').then(({prefsStore}) => { prefsStore.set({ railWidth: 264, theme: 'dark', setupChecklist: { open: false, putAway: true } }); return true })`)
  await settled()
  const first = await listed()
  assert.deepEqual(first.map(([title]) => title).sort(), ["Apex 1", "Apex 2", "Apex 3", "Apex 4", "Mobile polish"])
  assert.ok(first.every(([, folder]) => folder === ""), "no folders at first")

  // 1. Pinned from their rows' own menus, two Apexes stand as tiles at the top, three to a row, and leave the list.
  for (const title of ["Apex 2", "Apex 1"]) {
    // The rows glide into the room a pinned one left: each is pressed where it has come to rest, its own menu open.
    await settled()
    await click(apexRow(title), "right")
    await until(`${apexRow(title)}?.getAttribute('data-state') === 'open'`, `${title}'s menu`)
    await chooseInMenu("Pin")
    await until(`!${apexRow(title)}`, `${title} pinned`)
  }
  await until(`document.querySelectorAll('.thread-jump-scope [data-apex-tile]').length === 2`, "two tiles")
  await settled()
  const tiles = await evaluate(`(() => {
    const grid = document.querySelector('.thread-jump-scope [data-apex-tiles]')
    return {
      columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
      tiles: [...grid.querySelectorAll('[data-apex-tile]')].map((tile) => ({ name: tile.querySelector('[data-row-title]').textContent, dot: tile.querySelector('[data-status-dot]')?.dataset.liveMark, avatar: Math.round(tile.querySelector('[data-apex-avatar]').getBoundingClientRect().width), top: Math.round(tile.getBoundingClientRect().top), radius: getComputedStyle(tile).borderRadius, border: getComputedStyle(tile).borderTopWidth })),
      firstAfter: grid.getBoundingClientRect().bottom <= document.querySelector('.thread-jump-scope [data-apex-slot]').getBoundingClientRect().top,
    }
  })()`)
  assert.equal(tiles.columns, 3, "three tiles to a row at the rail's width")
  assert.deepEqual(tiles.tiles.map((tile) => tile.name), ["Apex 1", "Apex 2"], "the last pinned first, each with its name")
  assert.equal(tiles.tiles[0].top, tiles.tiles[1].top, "side by side")
  for (const tile of tiles.tiles) {
    assert.ok(tile.dot, `${tile.name} wears its dot`)
    assert.ok(tile.avatar >= 32 && tile.avatar <= 36, `${tile.name}'s avatar is larger: ${tile.avatar}`)
    assert.equal(tile.radius, "0px", "square corners")
    assert.equal(tile.border, "0px", "no border")
  }
  assert.ok(tiles.firstAfter, "the tiles stand above the list")
  assert.deepEqual((await listed()).map(([title]) => title).filter((title) => title === "Apex 1" || title === "Apex 2"), [], "a pinned Apex leaves the list")
  // A Fin of Apex 2 asks and it isn't at work: its dot takes the attention hue.
  assert.equal(tiles.tiles[1].dot, "needs", "a pinned Apex whose Fin asks wears the attention dot")
  await capture("tiles-dark.png")

  // 2. A tile opens its conversation and leaves the rail as it was.
  const railKeys = `[...document.querySelectorAll('.thread-jump-scope [data-flip-key]')].map((row) => row.dataset.flipKey).join('\\n')`
  const before = await evaluate(railKeys)
  await click(`(document.querySelector('.thread-jump-scope [data-apex-tile]'))`)
  await until(`document.querySelector('.thread-jump-scope [data-apex-tile]')?.hasAttribute('data-active')`, "the tile lit")
  // Its Session is a conversation of this desk's: that's what shows.
  await until(`import('/src/state/acp-state.ts').then(({railAcpStore}) => railAcpStore.get().activeKey === '1ead1ead-b000-4000-8000-000000000001')`, "Apex 1's conversation open")
  await move(900, 500)
  await settled()
  assert.equal(await evaluate(railKeys), before, "the rail is as it was")
  assert.equal(await evaluate(`document.querySelector('[data-rail-view]').dataset.railView`), "apexes", "in the same view")

  // 3. Unpin from the tile's own menu: its row is back.
  await click(`(document.querySelector('.thread-jump-scope [data-apex-tile="1ead1ead-9000-4000-8000-000000000002"]'))`, "right")
  await chooseInMenu("Unpin")
  await until(`document.querySelectorAll('.thread-jump-scope [data-apex-tile]').length === 1`, "one tile left")
  await until(`Boolean(${apexRow("Apex 2")})`, "Apex 2's row back")
  console.log("PASS: pinned Apexes as tiles, opening in place, unpinned back to the list")

  // 4. A folder from the header's ⋯, named as it's made.
  await click(`(document.querySelector('[data-rail-section="apexes"]'))`)
  await click("[data-apexes-options]")
  await chooseInMenu("New folder")
  await until(`document.activeElement?.getAttribute('aria-label') === 'Folder name'`, "the new folder's name, ready to type")
  await page.debugger.sendCommand("Input.insertText", { text: "Design" })
  await press("Enter", "Enter", 13)
  await until(`Boolean(${folderHeader("Design")})`, "the Design folder")
  const folderId = (await places()).folders[0].id

  // 5. Dragged onto the folder's header, an Apex goes in; onto the Apexes title, out.
  const intoFolder = async (title, shot) => drag(apexRow(title), (await point(folderHeader("Design"))).y, shot)
  await intoFolder("Apex 3", "drag-into-dark.png")
  assert.deepEqual((await listed()).find(([title]) => title === "Apex 3"), ["Apex 3", "Design"], "Apex 3 is in Design")
  assert.deepEqual((await places()).folders[0].apexes, ["1ead1ead-9000-4000-8000-000000000003"])
  await intoFolder("Apex 4")
  assert.deepEqual((await listed()).filter(([, folder]) => folder === "Design").map(([title]) => title).sort(), ["Apex 3", "Apex 4"])
  await drag(apexRow("Apex 4"), (await point(`[data-rail-section="apexes"]`)).y)
  assert.deepEqual((await listed()).find(([title]) => title === "Apex 4"), ["Apex 4", ""], "dragged onto the title, Apex 4 is out")
  console.log("PASS: New folder, an Apex dragged in and out")

  // 6. Manual: a drag between rows places it; Updated and back keeps the place.
  await click("[data-apexes-options]")
  await chooseInMenu("Manual")
  const manual = (await listed()).filter(([, folder]) => folder === "").map(([title]) => title)
  assert.equal((await places()).sort, "manual")
  const last = manual.at(-1)
  const top = await point(apexRow(manual[0]))
  await drag(apexRow(last), Math.round(top.top + 4), "drag-place-dark.png")
  const placed = (await listed()).filter(([, folder]) => folder === "").map(([title]) => title)
  assert.deepEqual(placed, [last, ...manual.slice(0, -1)], `${last} dragged to the top`)
  await click("[data-apexes-options]")
  await chooseInMenu("Updated")
  await until(`document.querySelector('[data-apexes-options]') !== null`, "the rail")
  await click("[data-apexes-options]")
  await chooseInMenu("Created")
  assert.equal((await places()).sort, "created")
  await click("[data-apexes-options]")
  await chooseInMenu("Manual")
  assert.deepEqual((await listed()).filter(([, folder]) => folder === "").map(([title]) => title), placed, "back to Manual, the place the person chose")
  console.log("PASS: Manual order by drag, kept across sorts")

  // 7. Folded by its header and by ← and →; folded, its rows leave ⌘1–9's count.
  await click(`(${folderHeader("Design")}.querySelector('[data-folder-toggle]'))`)
  await until(`${folderHeader("Design")}.querySelector('[data-folder-toggle]').getAttribute('aria-expanded') === 'false'`, "Design folded")
  await settled()
  assert.equal((await places()).folders[0].folded, true, "and it's remembered")
  assert.ok(!(await listed()).some(([, folder]) => folder === "Design"), "its rows are out of the list")
  await key("rawKeyDown", "Meta", "MetaLeft", 91, 4)
  await until(`document.querySelectorAll('.thread-jump-scope [data-jump-index]').length > 0`, "⌘ held: the keys")
  const jumps = await evaluate(`import('/src/components/rail/rail-keys.ts').then(({railThreadRows}) => ({ shown: railThreadRows().slice(0, 9).map((row) => row.dataset.flipKey), keyed: [...document.querySelectorAll('.thread-jump-scope [data-jump-index]')].sort((a, b) => a.dataset.jumpIndex - b.dataset.jumpIndex).map((row) => row.dataset.flipKey), apex3: railThreadRows().some((row) => row.dataset.threadId === '1ead1ead-9000-4000-8000-000000000003') }))`)
  await key("keyUp", "Meta", "MetaLeft", 91, 0)
  assert.deepEqual(jumps.keyed, jumps.shown, "⌘1–9 number the rows as drawn")
  assert.equal(jumps.apex3, false, "a folded folder's Apexes take no number")
  assert.equal(jumps.keyed[0], "tile:/mock/bench-apex-0.jsonl", "the pinned tile is ⌘1")
  await evaluate(`${folderHeader("Design")}.querySelector('[data-folder-toggle]').focus(); true`)
  await press("ArrowRight", "ArrowRight", 39)
  await until(`${folderHeader("Design")}.querySelector('[data-folder-toggle]').getAttribute('aria-expanded') === 'true'`, "→ opens it")
  await press("ArrowLeft", "ArrowLeft", 37)
  await until(`${folderHeader("Design")}.querySelector('[data-folder-toggle]').getAttribute('aria-expanded') === 'false'`, "← folds it")
  await click(`(${folderHeader("Design")}.querySelector('[data-folder-toggle]'))`)
  // What the reload below relies on: open again, by the header. On CI the reload found Design folded (5 of about 216
  // runs of the suites' second shard, 2026-12-02 and 3); this says whether the click took.
  await until(`${folderHeader("Design")}.querySelector('[data-folder-toggle]').getAttribute('aria-expanded') === 'true'`, "the header's click opens it again")
  assert.equal((await places()).folders[0].folded, undefined, "and that's remembered")
  await settled()
  console.log("PASS: folding by header and keys, ⌘1–9 as drawn")

  // 8. It follows the account, and a reload keeps it.
  const kept = await places()
  assert.deepEqual(await evaluate(`window.mako.preferences().then((values) => values['rail.apexes'])`), kept, "the account holds the arrangement")
  const shownBefore = await listed()
  await move(900, 500)
  await navigate(window, `${base}/?mock&app=apex&apexes=4`)
  // A rail other than the one kept says what this page read: what the account and this window's prefs hold.
  const heldAfterReload = () => evaluate(`Promise.all([window.mako.preferences().then((values) => values['rail.apexes']), import('/src/state/prefs.ts').then(({prefsStore}) => prefsStore.get().railApexes), localStorage.getItem('mako.prefs.v1')]).then(([account, prefs, stored]) => JSON.stringify({ account, prefs, stored: JSON.parse(stored ?? 'null')?.railApexes }))`).catch((error) => String(error))
  await until(`document.querySelectorAll('.thread-jump-scope [data-apex-slot] [data-apex-row]').length === 4 && document.querySelectorAll('.thread-jump-scope [data-apex-tile]').length === 1`, "the rail again").catch(async (error) => { throw new Error(`${error.message}\nKept before the reload: ${JSON.stringify(kept)}\nHeld after it: ${await heldAfterReload()}`) })
  await settled()
  assert.deepEqual(await listed(), shownBefore, "the same folders and order after a reload")
  assert.deepEqual(await places(), kept)
  await capture("arranged-dark.png")
  await evaluate(`import('/src/state/prefs.ts').then(({prefsStore}) => { prefsStore.set({ theme: 'light' }); return true })`)
  await settled()
  await capture("arranged-light.png")
  console.log("PASS: follows the account and survives a reload")

  // 9. Renamed and deleted from its menu: its Apexes go back to the top level.
  await click(folderHeader("Design"), "right")
  await chooseInMenu("Rename")
  await until(`document.activeElement?.getAttribute('aria-label') === 'Folder name'`, "the name, ready to type")
  await page.debugger.sendCommand("Input.insertText", { text: "Polish" })
  await press("Enter", "Enter", 13)
  await until(`Boolean(${folderHeader("Polish")})`, "renamed Polish")
  // A folder of Apexes alone offers no promotion; one holding a Thread that isn't one offers Promote folder to Apex…,
  // the New Apex form named for the folder.
  await click(folderHeader("Polish"), "right")
  assert.equal(await evaluate(`Boolean(${menuItem("Promote folder to Apex…")})`), false, "Apexes only: nothing to promote")
  await press("Escape", "Escape", 27)
  const plain = await evaluate(`import('/src/state/apexes.ts').then(({ apexesStore }) => [...document.querySelectorAll('.thread-jump-scope [data-thread-row][data-thread-id]:not([data-thread-indent])')].map((row) => row.dataset.threadId).find((id) => id && !apexesStore.get().byThread[id]))`)
  assert.ok(plain, "a Thread that isn't an Apex is in the rail")
  // The rail holds its order while the pointer is over it: away, so the filed Thread takes its place in the folder.
  await move(1200, 400)
  await evaluate(`import('/src/state/prefs.ts').then(({ prefsStore }) => { const held = prefsStore.get().railApexes; prefsStore.set({ railApexes: { ...held, folders: held.folders.map((folder) => folder.name === 'Polish' ? { ...folder, apexes: [...folder.apexes, ${JSON.stringify(plain)}] } : folder) } }); return true })`)
  await until(`Boolean(document.querySelector('[id^="apex-folder-"] [data-thread-id="${plain}"]'))`, "the Thread in the folder")
  await click(folderHeader("Polish"), "right")
  await chooseInMenu("Promote folder to Apex…")
  await until(`document.querySelector('[data-apex-dialog=promote-folder] [data-apex-field=name]')?.value === 'Polish'`, "the form, named for the folder")
  assert.match(await evaluate(`document.querySelector('[data-apex-dialog=promote-folder]').innerText`), /Promote folder to Apex[\s\S]*Its Thread becomes this Apex.s Fin, with its history\./, "it says the folder's Threads become its Fins")
  // The form itself, the whole window, in both themes.
  for (const light of [false, true]) {
    await evaluate(`import('/src/state/prefs.ts').then(({prefsStore}) => { prefsStore.set({ theme: '${light ? "light" : "dark"}' }); return true })`)
    await settled()
    await capture(`promote-folder-${light ? "light" : "dark"}.png`, true)
  }
  await press("Escape", "Escape", 27)
  await until(`!document.querySelector('[data-apex-dialog]')`, "the form closed, nothing made")
  console.log("PASS: Promote folder to Apex, offered for a folder of Threads")
  await settled()
  await click(folderHeader("Polish"), "right")
  await chooseInMenu("Delete folder")
  await until(`!document.querySelector('.thread-jump-scope [data-apex-folder]')`, "the folder gone")
  const after = await listed()
  assert.ok(after.some(([title, folder]) => title === "Apex 3" && folder === ""), "its Apex is back at the top level")
  assert.deepEqual((await places()).folders, [])
  assert.ok(!(await places()).loose.includes(folderId))
  console.log("PASS: rename and delete")

  guard.done()
  console.log("Apex folders: ok")
  app.exit(0)
}
