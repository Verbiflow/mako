import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { manualDevUpdates } from "../electron/dev-updates.mjs"
import { electronExit, guardElectronCheck } from "./lib/electron-check.mjs"
import { atSize, capturedPage, navigate, press, withMotion } from "./lib/test-window.mjs"
import { testScratch } from "./lib/test-scratch.mjs"

/**
 * A palette chosen in one window is worn by every window at once: two desk windows on the mock desk (whose mock
 * windows announce a preference to each other, as the host announces it to every window), Settings › Appearance in
 * the first, a press on a palette's tile, and the root's tokens change in both. Pointing at a tile shows it in its own
 * window only, and leaving puts the choice back. Glass shows the still backdrop through a clear title bar, Reduce
 * transparency decides only the default, and Customize's Solid and Reset do what they say. Screenshots of the picker,
 * dark and light, and of glass and Customize, go to `MAKO_UI_SHOTS` (else the printed scratch folder).
 */

if (process.versions.electron) {
  void checkWindows().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const { createServer } = await import("vite")
  const root = testScratch("mako-appearance-ui-")
  const server = await createServer({
    cacheDir: join(root, "cache"),
    define: { "import.meta.env.MAKO_MANUAL_RELOAD": "true" },
    plugins: [manualDevUpdates()],
    server: { host: "127.0.0.1", port: 0 },
  })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-appearance-check", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_UI_TEST_ROOT: root, MAKO_UI_TEST_URL: server.resolvedUrls.local[0] }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((resolveExit, reject) => {
      child.once("error", reject)
      child.once("exit", (code, signal) => resolveExit(electronExit("The appearance UI check", code, signal)))
    })
  } finally {
    await server.close()
  }
}

async function checkWindows() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_UI_TEST_ROOT
  const base = process.env.MAKO_UI_TEST_URL
  const shots = process.env.MAKO_UI_SHOTS ?? join(root, "shots")
  await mkdir(shots, { recursive: true })
  console.log(`Screenshots: ${shots}`)
  app.setPath("userData", join(root, "profile"))
  withMotion(app)
  await app.whenReady()
  const make = () => atSize(new BrowserWindow({ width: 1280, height: 860, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } }), 1280, 860)
  const [first, second] = [make(), make()]
  const guard = guardElectronCheck({ app, page: first.webContents, name: "The appearance UI check", ms: 180_000 })
  const evaluate = (window, code) => window.webContents.executeJavaScript(code)
  const until = async (window, code, label) => {
    guard.at(label)
    const deadline = Date.now() + 10_000
    while (!(await evaluate(window, code))) {
      if (Date.now() > deadline) throw new Error(`UI condition timed out: ${label}`)
      await new Promise((done) => setTimeout(done, 30))
    }
  }
  const shell = (window) => evaluate(window, "getComputedStyle(document.documentElement).getPropertyValue('--shell').trim()")
  const capture = async (window, name) => {
    await evaluate(window, "document.fonts.ready.then(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))))")
    await writeFile(join(shots, name), (await capturedPage(window.webContents)).toPNG())
  }

  for (const window of [first, second]) {
    await navigate(window, `${base}?mock&plugins=none`)
    await until(window, "document.querySelector('[data-rail-threads-heading]') !== null", "the rail draws")
  }
  first.webContents.debugger.attach("1.3")
  await evaluate(first, "import('/src/state/prefs.ts').then(({ prefsStore }) => (prefsStore.set({ theme: 'dark' }), true))")
  const mako = await shell(first)
  assert.equal(await shell(second), mako, "both start on Mako's own palette")
  assert.doesNotMatch(await evaluate(first, "document.getElementById('mako-theme')?.textContent ?? ''"), /--/, "which puts none of its tokens on the page")

  await evaluate(first, "window.dispatchEvent(new CustomEvent('mako:settings', { detail: 'appearance#palette' })), true")
  await until(first, "document.querySelector('[data-theme-option=\"Abyss\"]') !== null", "the palette picker draws")

  // Pointed at: shown in its own window only, and put back once the pointer leaves.
  await first.webContents.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", ...(await evaluate(first, "(() => { const box = document.querySelector('[data-theme-option=\"Kelp\"]').getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + 10 } })()")) })
  await until(first, `getComputedStyle(document.documentElement).getPropertyValue('--shell').trim() !== ${JSON.stringify(mako)}`, "a preview on the pointer")
  assert.equal(await shell(second), mako, "a preview is the window's own")
  await first.webContents.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 5 })
  await until(first, `getComputedStyle(document.documentElement).getPropertyValue('--shell').trim() === ${JSON.stringify(mako)}`, "the preview ends")
  console.log("PASS: pointing at a palette shows it in its own window, and leaving puts the choice back")

  await press(first.webContents, '[data-theme-option="Abyss"]')
  await until(first, "document.querySelector('[data-theme-option=\"Abyss\"]')?.getAttribute('aria-selected') === 'true'", "Abyss is chosen")
  const abyss = await shell(first)
  assert.notEqual(abyss, mako, "the first window wears Abyss")
  await until(second, `getComputedStyle(document.documentElement).getPropertyValue('--shell').trim() === ${JSON.stringify(abyss)}`, "the second window wears it too")
  console.log(`PASS: Abyss chosen in one window is worn in both (--shell ${mako} → ${abyss})`)
  // What a page the agent shows wears (`PAGE_THEME_TOKENS`): the palette's own values, every one of them.
  const tokens = await evaluate(second, "import('/src/state/appearance.ts').then(({ pageThemeTokens }) => pageThemeTokens())")
  assert.equal(tokens["--mako-bg"], abyss, "a shown page's background is the palette's")
  assert.deepEqual(Object.entries(tokens).filter(([, value]) => !value).map(([name]) => name), [], "every token a page reads has a value")
  await capture(first, "appearance-dark.png")
  await evaluate(first, "import('/src/state/prefs.ts').then(({ prefsStore }) => (prefsStore.set({ theme: 'light' }), true))")
  await until(first, "document.documentElement.classList.contains('light') && [...document.querySelectorAll('[role=dialog] button[aria-pressed=true]')].some((button) => button.textContent === 'Light')", "the light mode")
  await capture(first, "appearance-light.png")

  // The next account has neither a palette nor a mode. Reset the window without publishing either default.
  await evaluate(first, "import('/src/state/account-preferences.ts').then(({ applyPreferences }) => applyPreferences({}))")
  await until(first, "!document.documentElement.classList.contains('light') && document.querySelector('[data-theme-option=Mako]')?.getAttribute('aria-selected') === 'true'", "an empty account uses the default look")
  assert.equal(await shell(first), mako)
  await capture(first, "appearance-empty-account.png")
  await evaluate(first, "import('/src/state/account-preferences.ts').then(async ({ applyPreferences }) => applyPreferences(await window.mako.preferences()))")
  await until(first, "document.documentElement.classList.contains('light') && document.querySelector('[data-theme-option=Abyss]')?.getAttribute('aria-selected') === 'true'", "returning to the original account restores its look")

  // Back to Mako's own: the palette's tokens go from both, its glass chrome stays.
  await press(first.webContents, '[data-theme-option="Mako"]')
  await until(second, "!(document.getElementById('mako-theme')?.textContent ?? '').includes('--shell')", "Mako's own again in the second window")
  assert.equal(await evaluate(second, "document.getElementById('mako-theme')?.textContent"), "[data-chrome]{background-color:transparent}", "glass, the one rule left")
  console.log("PASS: Mako's own palette takes the palette's tokens away in both windows")

  // Glass: the background behind the whole window, the title bar and the sidebars clear over it.
  const transparency = (value) => first.webContents.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-transparency", value }] })
  const titleBar = "getComputedStyle(document.querySelector('[data-window-shell] header[data-chrome]')).backgroundColor"
  await transparency("no-preference")
  await evaluate(first, "window.dispatchEvent(new CustomEvent('mako:close-settings')), true")
  await evaluate(first, "import('/src/state/prefs.ts').then(({ prefsStore }) => (prefsStore.set({ appearance: { theme: 'Dusk', background: 'aurora', sidebar: 'glass' } }), true))")
  await until(first, "document.querySelector('[data-window-shell] > .window-backdrop[data-background=\"aurora\"]') !== null", "the background behind the whole window")
  assert.equal(await evaluate(first, titleBar), "rgba(0, 0, 0, 0)", "the title bar is clear over it")
  assert.equal(await evaluate(first, "document.getAnimations().filter((animation) => animation.effect?.target?.closest?.('.window-backdrop')).length"), 0, "and nothing in it moves")
  await capture(first, "appearance-glass-dark.png")
  // Reduce transparency sets only the default: a choice of glass stands, and none chosen is solid.
  await transparency("reduce")
  assert.ok(await evaluate(first, "document.querySelector('.window-backdrop') !== null"), "glass the person chose stays under Reduce transparency")
  await evaluate(first, "import('/src/state/prefs.ts').then(({ prefsStore }) => (prefsStore.set({ appearance: { theme: 'Dusk', background: 'aurora' } }), true))")
  await until(first, "document.querySelector('.window-backdrop') === null", "none chosen: solid under Reduce transparency")
  assert.notEqual(await evaluate(first, titleBar), "rgba(0, 0, 0, 0)", "the title bar its own colour again")
  await transparency("no-preference")
  await until(first, "document.querySelector('.window-backdrop') !== null", "none chosen: glass otherwise")
  // Customize: solid chrome is one press, and the theme's own comes back with Reset.
  await evaluate(first, "window.dispatchEvent(new CustomEvent('mako:settings', { detail: 'appearance' })), true")
  await until(first, "document.querySelector('[data-theme-customize]') !== null", "Customize draws")
  await press(first.webContents, "[data-theme-customize]")
  await until(first, "[...document.querySelectorAll('[role=group][aria-label=\"Sidebars and title bar\"] button')].length === 2", "the chrome's two looks")
  await evaluate(first, "[...document.querySelectorAll('[role=group][aria-label=\"Sidebars and title bar\"] button')].find((button) => button.textContent === 'Solid').click(), true")
  await until(first, "document.querySelector('.window-backdrop') === null", "solid chrome")
  await until(first, "[...document.querySelectorAll('button')].some((button) => button.textContent === 'Reset to Dusk’s own')", "Reset is offered")
  await capture(first, "appearance-customize.png")
  await evaluate(first, "[...document.querySelectorAll('button')].find((button) => button.textContent === 'Reset to Dusk’s own').click(), true")
  await until(first, "document.querySelector('.window-backdrop') !== null", "Dusk's own glass back")
  console.log("PASS: glass shows the background through the chrome, stays when chosen under Reduce transparency, and Customize's Solid and Reset work")

  // A populated Thread has several nested surfaces. An opaque one would hide the engraving again.
  await navigate(second, `${base}?mock&plugins=none&app=apex&turns=12`)
  await until(second, "!!document.querySelector('[data-apex-row]')", "a populated rail")
  await press(second.webContents, "[data-apex-row]")
  await until(second, "document.querySelectorAll('[data-transcript-viewport] [data-exchange]').length > 1", "a populated conversation")
  const driftwood = (sidebar) => evaluate(second, `import('/src/state/prefs.ts').then(({ prefsStore }) => (prefsStore.set({ theme: 'dark', appearance: { theme: 'Driftwood', background: 'engraving', sidebar: '${sidebar}' } }), true))`)
  await driftwood("glass")
  await until(second, "!!document.querySelector('.window-backdrop[data-background=engraving]')", "Driftwood's engraving")
  const colour = (selector) => evaluate(second, `getComputedStyle(document.querySelector('${selector}')).backgroundColor`)
  const clear = "rgba(0, 0, 0, 0)"
  await capture(second, "appearance-engraving.png")
  for (const selector of ["[data-rail]", "[data-rail-footer]", "[data-workbench]", ".workbench-pane[data-chat]", "[data-slide-chrome]", "[data-live-conversation]", ".companion-panel"]) {
    assert.equal(await colour(selector), clear, `${selector} lets the artwork through`)
    assert.equal(await evaluate(second, `getComputedStyle(document.querySelector('${selector}')).backgroundImage`), "none", `${selector} adds no gradient over the scene`)
  }
  assert.match(await colour(".agent-surface"), /\/ 0\.66\)/, "the reading surface dims the artwork")
  for (const selector of ["[data-rail-scroller]", "[data-transcript-viewport]"]) {
    const ink = (token) => evaluate(second, `getComputedStyle(document.querySelector('${selector}')).getPropertyValue('--${token}').trim()`)
    assert.equal(await ink("faint"), await ink("muted-foreground"), `${selector} uses text contrast over the artwork`)
  }
  assert.match(await evaluate(second, "getComputedStyle(document.querySelector('.window-backdrop'), '::after').maskImage"), /mako-ocean-engraving\.webp/, "the full engraving")
  const edges = `(({ dataset }) => [dataset.moreAbove !== undefined, dataset.moreBelow !== undefined].join())(document.querySelector('[data-rail-scroller]'))`
  const scroll = (top) => evaluate(second, `document.querySelector('[data-rail-scroller]').scrollTop = ${top}`)
  await scroll(0)
  await until(second, `${edges} === 'false,true'`, "the rail starts fading only at its lower edge")
  // The rows at an edge fade through a gradient of their own: no mask on the list (a masked list re-renders each frame a
  // mark in it moves) and no shadow painted over the artwork. Which edges have faded rows, as "top,bottom".
  const faded = `(() => {
    const list = document.querySelector('[data-rail-scroller]')
    const box = list.getBoundingClientRect()
    const rows = [...list.querySelectorAll('*')].filter((row) => row.style.maskImage.startsWith('linear-gradient')).map((row) => row.getBoundingClientRect())
    return [rows.some((row) => row.top < box.top + 16), rows.some((row) => row.bottom > box.bottom - 24)].join()
  })()`
  assert.equal(await evaluate(second, "getComputedStyle(document.querySelector('[data-rail-scroller]')).maskImage"), "none", "the list itself has no mask")
  await until(second, `${faded} === 'false,true'`, "the rows at the lower edge fade, and none at the top")
  await scroll(40)
  await until(second, `${edges} === 'true,true'`, "both rail edges have rows beyond them")
  await until(second, `${faded} === 'true,true'`, "the rows at both edges fade")
  // Reorder while a row glides from the edge. Ending a transform causes no resize or child mutation.
  const maskAfterGlide = await evaluate(second, `(async () => {
    const list = document.querySelector('[data-rail-scroller]')
    const top = list.getBoundingClientRect().top
    const row = [...list.querySelectorAll('[data-flip-key]')].find(element => {
      const box = element.getBoundingClientRect()
      return box.top > top + 40 && box.height === 28 && box.bottom < top + list.clientHeight - 24
    })
    const distance = top - row.getBoundingClientRect().top - 14
    const glide = row.animate({ transform: ['translateY(' + distance + 'px)', 'none'] }, { duration: 220, id: 'rail-flip' })
    glide.pause()
    glide.currentTime = 0
    const change = document.createComment('order changed')
    list.append(change)
    change.remove()
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    glide.cancel()
    return row.style.maskImage
  })()`)
  assert.equal(maskAfterGlide, "", "the top fade never follows a row into the middle of the rail")
  await scroll(10000)
  await until(second, `${edges} === 'true,false'`, "the rail ends without a lower fade")
  await until(second, `${faded} === 'true,false'`, "the rows at the top fade, and none at the bottom")
  await driftwood("solid")
  await until(second, "!document.querySelector('.window-backdrop')", "Solid clears the scene")
  assert.notEqual(await colour("[data-live-conversation]"), clear, "Solid restores the conversation surface")
  console.log("PASS: Driftwood shows its engraving through the desk and the rail fades only where rows are hidden")
  guard.done()
  app.exit(0)
}
