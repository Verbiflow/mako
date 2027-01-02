import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, realpath, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { manualDevUpdates } from "../electron/dev-updates.mjs"
import { electronExit, guardElectronCheck } from "./lib/electron-check.mjs"
import { atSize, capturedPage, navigate, press, pressPoint, withMotion } from "./lib/test-window.mjs"
import { testScratch } from "./lib/test-scratch.mjs"

/**
 * A palette chosen in one window is worn by every window at once: two desk windows on the mock desk (whose mock
 * windows announce a preference to each other, as the host announces it to every window), Settings › Appearance in
 * the first, a press on a palette's tile, and the root's tokens change in both. Pointing at a tile shows it in its own
 * window only, and leaving puts the choice back. Glass shows the still backdrop through a clear title bar, Reduce
 * transparency temporarily switches to Solid and the saved material survives changes of style. Screenshots of the picker,
 * dark and light, and of glass and artwork, go to `MAKO_UI_SHOTS` (else the printed scratch folder).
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
    server: {
      host: "127.0.0.1",
      port: process.env.MAKO_THREAD_PORT ? Number(process.env.MAKO_THREAD_PORT) + 3 : 0,
      // A shared install symlinks Geist outside this checkout.
      fs: { allow: [resolve("."), await realpath("node_modules/@fontsource-variable/geist/files")] },
    },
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
    // Cold Vite imports belong to startup, under the Electron guard. Start timing the render once they finish.
    guard.at("loading the desk")
    await evaluate(window, `new Promise((done) => {
      const observer = new PerformanceObserver((list) => {
        if (list.getEntriesByName("mako:desk-loaded").length) {
          observer.disconnect()
          done(true)
        }
      })
      observer.observe({ type: "mark", buffered: true })
    })`)
    await until(window, "document.querySelector('[data-rail-threads-heading]') !== null", "the rail draws")
  }
  const inset = await evaluate(first, `Array.from(document.querySelectorAll('[data-rail] .rail-calm [data-row-end] > .tabular:not([data-jump-cap])'), age =>
    age.closest('.rail-calm').getBoundingClientRect().right - age.getBoundingClientRect().right)`)
  assert.ok(inset.length > 0 && inset.every((px) => px === 10), "each age ends ten pixels inside the row, leaving the full row clickable")
  first.webContents.debugger.attach("1.3")
  second.webContents.debugger.attach("1.3")
  for (const win of [first, second]) {
    await win.webContents.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-transparency", value: "no-preference" }] })
  }
  // Vite fills the resource timing buffer during startup. Measure only the picker and what it opens.
  await evaluate(first, "performance.clearResourceTimings(); performance.setResourceTimingBufferSize(2000)")
  await evaluate(first, "import('/src/state/prefs.ts').then(({ prefsStore }) => (prefsStore.set({ theme: 'dark' }), true))")
  const classic = async () => {
    await until(first, "!!document.querySelector('[data-window-shell] > [data-scene=Mako][data-material=glass] .ocean-scene[data-still] img')", "Classic cinematic glass")
    return evaluate(first, `(() => {
      const root = document.querySelector('[data-window-shell]')
      const scene = root.querySelector(':scope > .window-backdrop')
      return [scene.dataset.scene, scene.dataset.material, scene.innerHTML, root.querySelectorAll(':scope > .window-backdrop .ocean-scene').length, document.getElementById('mako-theme')?.textContent]
    })()`)
  }
  const unset = await classic()
  assert.equal(unset[3], 1)
  const mako = await shell(first)
  assert.equal(await shell(second), mako, "both start on Mako's own palette")
  assert.doesNotMatch(await evaluate(first, "document.getElementById('mako-theme')?.textContent ?? ''"), /--/, "which puts none of its tokens on the page")

  await evaluate(first, "window.dispatchEvent(new CustomEvent('mako:settings', { detail: 'appearance#palette' })), true")
  const collection = (text) => press(first.webContents, '[aria-label="Collection"] button', { text })
  await until(first, "!!document.querySelector('[data-theme-picker]')", "the picker draws")
  await collection("Earth")
  await until(first, "!!document.querySelector('[data-theme-option=Abyss]')", "Earth shows its five palettes")
  const kelp = "getComputedStyle(document.querySelector('[data-theme-option=Kelp] [style]')).getPropertyValue('--sea').trim()"
  const kelpDark = await evaluate(first, kelp)
  assert.ok(kelpDark)
  assert.equal(await evaluate(first, "document.querySelectorAll('[data-theme-option]').length"), 5)

  // Pointed at: shown in its own window only, and put back once the pointer leaves.
  const pointAt = async (name) => {
    const point = await evaluate(first, `(() => {
      const box = document.querySelector('[data-theme-option="${name}"]').getBoundingClientRect()
      return { x: box.x + box.width / 2, y: box.y + 10 }
    })()`)
    await first.webContents.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", ...point })
  }
  await pointAt("Kelp")
  await until(first, `getComputedStyle(document.documentElement).getPropertyValue('--shell').trim() !== ${JSON.stringify(mako)}`, "a preview on the pointer")
  assert.equal(await shell(second), mako, "a preview is the window's own")
  await first.webContents.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 5 })
  await until(first, `getComputedStyle(document.documentElement).getPropertyValue('--shell').trim() === ${JSON.stringify(mako)}`, "the preview ends")
  console.log("PASS: pointing at a palette shows it in its own window, and leaving puts the choice back")

  await pointAt("Abyss")
  await until(first, `getComputedStyle(document.documentElement).getPropertyValue('--shell').trim() !== ${JSON.stringify(mako)}`, "Abyss preview")
  await evaluate(first, `(() => {
    const changes = []
    const observer = new MutationObserver(records => changes.push(...records))
    observer.observe(document.getElementById("mako-theme"), { childList: true })
    window.finishPaletteCheck = () => {
      observer.disconnect()
      delete window.finishPaletteCheck
      return changes.length
    }
    return true
  })()`)
  await press(first.webContents, '[data-theme-option="Abyss"]')
  await until(first, "document.querySelector('[data-theme-option=\"Abyss\"]')?.getAttribute('aria-selected') === 'true'", "Abyss is chosen")
  assert.equal(await evaluate(first, "window.finishPaletteCheck()"), 0, "accepting a preview keeps its palette in place")
  assert.equal(await evaluate(first, kelp), kelpDark, "a choice leaves other miniatures alone")
  assert.equal(await evaluate(first, `document.querySelectorAll('[data-theme-option][tabindex="0"]').length`), 1)
  const abyss = await shell(first)
  assert.notEqual(abyss, mako, "the first window wears Abyss")
  await until(second, `getComputedStyle(document.documentElement).getPropertyValue('--shell').trim() === ${JSON.stringify(abyss)}`, "the second window wears it too")
  console.log(`PASS: Abyss chosen in one window is worn in both (--shell ${mako} → ${abyss})`)
  // What a page the agent shows wears (`PAGE_THEME_TOKENS`): the palette's own values, every one of them.
  const tokens = await evaluate(second, "import('/src/state/appearance.ts').then(({ pageThemeTokens }) => pageThemeTokens())")
  assert.equal(tokens["--mako-bg"], abyss, "a shown page's background is the palette's")
  assert.deepEqual(Object.entries(tokens).filter(([, value]) => !value).map(([name]) => name), [], "every token a page reads has a value")
  await capture(first, "appearance-dark.png")
  await press(first.webContents, '[role=dialog] button[aria-pressed]', { text: "Light" })
  await until(first, "document.documentElement.classList.contains('light') && [...document.querySelectorAll('[role=dialog] button[aria-pressed=true]')].some((button) => button.textContent === 'Light')", "the light mode")
  assert.notEqual(await evaluate(first, kelp), kelpDark, "miniatures follow mode")
  await capture(first, "appearance-light.png")

  // Change accounts through the mock host so both windows hear each snapshot together.
  const original = await evaluate(first, "window.mako.preferences()")
  assert.equal(original.theme, "light")
  assert.equal(original.appearance?.theme, "Abyss")
  const switchAccount = (values) => evaluate(first, `(() => {
    const host = new BroadcastChannel("mako.mock.preferences")
    host.postMessage(${JSON.stringify(values)})
    host.close()
    return true
  })()`)
  await switchAccount({})
  await until(first, "!document.documentElement.classList.contains('light') && document.querySelector('[data-theme-option=Mako]')?.getAttribute('aria-selected') === 'true'", "an empty account uses the default look")
  assert.equal(await shell(first), mako)
  await capture(first, "appearance-empty-account.png")
  await switchAccount(original)
  await until(first, "document.documentElement.classList.contains('light') && document.querySelector('[data-theme-option=Abyss]')?.getAttribute('aria-selected') === 'true'", "returning to the original account restores its look")
  await until(second, "document.documentElement.classList.contains('light') && document.getElementById('mako-theme')?.textContent.includes('--shell:')", "both windows return to the original account")

  // Back to Mako's own: the palette's tokens go from both, its glass chrome stays.
  await collection("Core")
  await press(first.webContents, '[data-theme-option="Mako"]')
  await until(second, "!(document.getElementById('mako-theme')?.textContent ?? '').includes('--shell')", "Mako's own again in the second window")
  assert.equal(await evaluate(second, "document.getElementById('mako-theme')?.textContent"), "[data-chrome]{background-color:transparent}", "glass, the one rule left")
  assert.deepEqual(await classic(), unset, "an unset account and the visible Classic card render identically")
  console.log("PASS: Mako's own palette takes the palette's tokens away in both windows")

  await collection("Places")
  // A small movement inside the print used to start an image drag and swallow the click.
  await press(first.webContents, '[data-theme-option="Fort Wayne"]')
  const styles = '[aria-label="Art style"] button'
  await press(first.webContents, styles, { text: "Hand-painted" })
  const point = await pressPoint(first.webContents, styles, { text: "Cinematic" })
  const mouse = (type, buttons, offset) => first.webContents.debugger.sendCommand("Input.dispatchMouseEvent", {
    type, button: "left", buttons, clickCount: 1, x: point.x + offset, y: point.y,
  })
  await first.webContents.debugger.sendCommand("Input.setInterceptDrags", { enabled: true })
  await mouse("mouseMoved", 0, 0)
  await mouse("mousePressed", 1, 0)
  await mouse("mouseMoved", 1, 8)
  await mouse("mouseReleased", 0, 8)
  await first.webContents.debugger.sendCommand("Input.setInterceptDrags", { enabled: false })
  assert.equal(await evaluate(first, "window.mako.preferences().then(p => p.appearance.style)"), "cinematic")
  for (const win of [first, second]) {
    await until(win, `document.querySelector('[data-scene="Fort Wayne"] img[src*="/fort-wayne/cinematic-"]')?.naturalWidth > 0`, "both desks load the chosen print")
  }

  // Leave the two-window fixture before the independent glass and populated Thread checks.
  await navigate(second, "about:blank")
  await evaluate(first, "window.mako.setPreference('theme', 'dark')")
  await until(first, "!document.documentElement.classList.contains('light')", "dark glass")
  // Glass: the background behind the whole window, the title bar and the sidebars clear over it.
  const transparency = (value) => first.webContents.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-transparency", value }] })
  const titleBar = "getComputedStyle(document.querySelector('[data-window-shell] header[data-chrome]')).backgroundColor"
  await transparency("no-preference")
  await evaluate(first, "window.dispatchEvent(new CustomEvent('mako:close-settings')), true")
  await evaluate(first, "import('/src/state/prefs.ts').then(({ prefsStore }) => (prefsStore.set({ appearance: { theme: 'Dusk', style: 'cinematic', sidebar: 'glass' } }), true))")
  await until(first, "document.querySelector('[data-window-shell] > .window-backdrop[data-scene=Dusk]') !== null", "the background behind the whole window")
  assert.equal(await evaluate(first, titleBar), "rgba(0, 0, 0, 0)", "the title bar is clear over it")
  assert.equal(await evaluate(first, "document.getAnimations().filter((animation) => animation.effect?.target?.closest?.('.window-backdrop')).length"), 0, "and nothing in it moves")
  const frost = "getComputedStyle(document.querySelector('[data-window-shell] header[data-chrome]')).backdropFilter"
  assert.match(await evaluate(first, frost), /blur/)
  await capture(first, "appearance-glass-dark.png")
  // A display override preserves the preference.
  await transparency("reduce")
  assert.equal(await evaluate(first, frost), "none", "Reduce transparency removes the title bar filter")
  await until(first, "!!document.querySelector('.window-backdrop[data-material=solid]')", "Reduce transparency takes precedence over glass")
  await evaluate(first, "import('/src/state/prefs.ts').then(({ prefsStore }) => (prefsStore.set({ appearance: { theme: 'Dusk', style: 'cinematic' } }), true))")
  await until(first, "!!document.querySelector('.window-backdrop[data-material=solid]')", "none chosen: solid under Reduce transparency")
  assert.notEqual(await evaluate(first, titleBar), "rgba(0, 0, 0, 0)", "the title bar its own colour again")
  await transparency("no-preference")
  await until(first, "!!document.querySelector('.window-backdrop[data-material=glass]')", "none chosen: glass otherwise")
  await evaluate(first, "window.dispatchEvent(new CustomEvent('mako:settings', { detail: 'appearance' })), true")
  await until(first, "!!document.querySelector('[data-theme-picker]')", "the picker draws")
  const material = (text) => press(first.webContents, '[aria-label="Material"] button', { text })
  await material("Solid")
  await until(first, "!!document.querySelector('.window-backdrop[data-material=solid]')", "solid chrome")
  await collection("Places")
  await press(first.webContents, '[data-theme-option=Chicago]')
  await press(first.webContents, '[aria-label="Art style"] button', { text: "Woodblock" })
  const motion = '[aria-label="Background motion"]'
  await press(first.webContents, motion)
  await until(first, "document.querySelector('[aria-label=\"Background motion\"]').getAttribute('aria-checked') === 'true'", "motion starts on request")
  await press(first.webContents, motion)
  await until(first, "!!document.querySelector('[data-scene=Chicago][data-material=solid] img[src*=woodblock-dark]')", "Chicago keeps Solid")
  await material("Glass")
  await until(first, "!!document.querySelector('[data-scene=Chicago][data-material=glass] img[src*=woodblock-dark]')", "Glass keeps the same painting")
  const choice = await evaluate(first, "window.mako.preferences().then(p => p.appearance)")
  assert.equal(choice.motion, false)
  assert.equal(choice.style, "woodblock")
  await capture(first, "appearance-chicago.png")
  console.log("PASS: material, art style, theme and background motion are independent")

  assert.equal(await evaluate(first, "document.querySelectorAll('[data-theme-picker] [role=option]').length"), 10, "only the ten Places are offered")
  assert.equal(await evaluate(first, "document.querySelectorAll('[data-theme-option] img:not([src$=\"-small.webp\"])').length"), 0, "the Places gallery uses small prints")
  await evaluate(first, "window.dispatchEvent(new CustomEvent('mako:close-settings')), true")
  await press(first.webContents, '[data-rail-top-row="session.new"]')
  await until(first, "!!document.querySelector('[data-scene=Chicago] img[src*=woodblock-dark]')", "an empty Thread keeps Chicago")

  // A populated Thread has several nested surfaces. An opaque one would hide the engraving again.
  await navigate(first, "about:blank")
  await navigate(second, `${base}?mock&plugins=none&app=apex&turns=12`)
  await until(second, "!!document.querySelector('[data-apex-row]')", "a populated rail")
  await press(second.webContents, "[data-apex-row]")
  await until(second, "document.querySelectorAll('[data-transcript-viewport] [data-exchange]').length > 1", "a populated conversation")
  // Both rails follow the desk preference. A style change must keep the selected row and its focus.
  const thread = "[data-rail] [data-apex-row][data-active]"
  const fin = ".companion-panel [data-child-row]"
  await until(second, `!!document.querySelector('${fin}') && !!document.querySelector('${thread}')`, "the selected Apex and its Overview")
  const chatStyle = (look) => evaluate(second, `import('/src/state/prefs.ts').then(({ prefsStore }) => prefsStore.set({ chatStyle: '${look}' }))`)
  const font = (selector) => evaluate(second, `getComputedStyle(document.querySelector('${selector}')).fontFamily`)
  const reader = await font(thread)
  const height = await evaluate(second, `document.querySelector('${thread}').offsetHeight`)
  await evaluate(second, `document.querySelector('${thread}').focus()`)
  await chatStyle("console")
  await until(second, "!!document.querySelector('[data-console-rails] [data-transcript-column][data-chat-style=console]')", "Console on the desk")
  const mono = await font("[data-transcript-column][data-chat-style=console]")
  assert.notEqual(reader, mono)
  assert.equal(await font("[data-rail-top-row]"), mono)
  assert.equal(await font(".companion-panel [data-child-group]"), mono)
  assert.equal(await font(thread), reader)
  assert.equal(await font(fin), reader)
  assert.equal(await evaluate(second, `(() => {
    const title = [...document.querySelectorAll('[data-row-title]')].find(node => node.textContent === 'Wire the payments retry queue')
    const end = title?.lastElementChild
    return end?.textContent.trim() === 'queue' && end.clientWidth >= end.scrollWidth
  })()`), true, "a long Thread title keeps its distinguishing last word")
  assert.equal(await evaluate(second, `(() => {
    const overview = document.querySelector('.companion-panel [data-apex-fins]')
    return overview.dataset.finCounts.includes('2 need you') && overview.getAttribute('aria-label').includes(overview.dataset.finCounts)
      && !overview.querySelector('[data-apex-counts], [data-scope-toggle], [data-apex-purpose]')
  })()`), true, "Overview keeps the breakdown accessible without a duplicate strip or inline scope")
  assert.equal(await evaluate(second, `document.activeElement.matches('${thread}') && document.activeElement.offsetHeight === ${height}`), true)
  await press(second.webContents, "[data-edit-apex]")
  await until(second, "document.activeElement.matches('[data-apex-name]') && !!document.querySelector('[role=dialog] [data-apex-purpose] textarea')", "Edit Apex opens on Name with Description in the same form")
  await press(second.webContents, '[role=dialog] [aria-label="Close"]')
  await until(second, "document.activeElement.matches('[data-edit-apex]')", "closing restores focus")
  await chatStyle("reader")
  await until(second, "!document.querySelector('[data-console-rails]')", "Reader on the desk")
  assert.equal(await font(thread), reader)
  assert.equal(await font(fin), reader)
  console.log("PASS: Console follows the conversation on both rails without moving the focused Thread")
  // Each mock preference write announces a full snapshot. Change one at a time, as the controls do.
  await evaluate(second, "window.mako.setPreference('theme', 'dark')")
  const driftwood = (sidebar) => evaluate(second, `window.mako.setPreference('appearance', { theme: 'Driftwood', style: 'cinematic', sidebar: '${sidebar}' })`)
  await driftwood("glass")
  await until(second, "document.getElementById('mako-theme')?.textContent.includes('--shell:') && !!document.querySelector('.window-backdrop[data-scene=Driftwood] canvas')", "Driftwood's scene")
  const colour = (selector) => evaluate(second, `getComputedStyle(document.querySelector('${selector}')).backgroundColor`)
  const clear = "rgba(0, 0, 0, 0)"
  await capture(second, "appearance-driftwood.png")
  for (const selector of ["[data-rail]", "[data-rail-footer]", "[data-workbench]", ".workbench-pane[data-chat]", "[data-slide-chrome]", "[data-live-conversation]", ".companion-panel"]) {
    assert.equal(await colour(selector), clear, `${selector} lets the artwork through`)
    assert.equal(await evaluate(second, `getComputedStyle(document.querySelector('${selector}')).backgroundImage`), "none", `${selector} adds no gradient over the scene`)
  }
  assert.equal(await colour(".agent-surface"), clear, "the reading tint is on the painting")
  assert.match(await evaluate(second, "getComputedStyle(document.querySelector('.window-backdrop'), '::after').backgroundImage"), /linear-gradient/, "the scene has a reading tint")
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
  await until(second, "!!document.querySelector('[data-scene=Driftwood][data-material=solid] canvas')", "Solid keeps the scene")
  assert.notEqual(await colour("[data-rail]"), clear, "Solid restores the rail surface")
  console.log("PASS: Driftwood shows through the desk and the rail fades only where rows are hidden")
  // A painted Solid desk still has a backdrop, so its presence alone must never turn on frost.
  await navigate(second, `${base}?mock&app=apex&apexes=8`)
  await until(second, "document.querySelectorAll('[data-thread-row]').length > 5", "busy rail")
  await evaluate(second, "document.querySelectorAll('[data-thread-row]')[5].click()")
  await until(second, "!!document.querySelector('[data-shiver] [data-child-group=needs]')", "Shiver with open requests")
  for (const sidebar of ["solid", "glass"]) {
    await evaluate(second, `window.mako.setPreference('appearance', { theme: 'San Francisco', style: 'cinematic', sidebar: '${sidebar}', motion: false })`)
    await until(second, `!!document.querySelector('[data-window-shell] > [data-scene][data-material=${sidebar}] img')`, sidebar)
    assert.equal(await evaluate(second, "getComputedStyle(document.querySelector('[data-transcript-column]'), '::before').content"), "none", "no rectangular sheet behind the Shiver")
    assert.equal(await colour("[data-shiver] [data-child-group=needs]"), clear, "requests share the painting")
    for (const selector of ["header[data-chrome]", "[data-rail]", ".companion-panel", ".composer-box"]) {
      const layer = selector === "[data-rail]" || selector === ".companion-panel" ? ", '::before'" : ""
      const filter = await evaluate(second, `getComputedStyle(document.querySelector('${selector}')${layer}).backdropFilter`)
      assert.equal(filter !== "none", sidebar === "glass", `${selector} filters only in Glass`)
      if (sidebar === "solid") assert.doesNotMatch(await colour(selector), /rgba|\//, `${selector} is opaque`)
    }
  }
  // The image covers its box, so even a change of width alone can move the shoreline.
  const bounds = () => evaluate(second, `document.querySelector("[data-window-shell] > [data-scene] img").getBoundingClientRect().toJSON()`)
  const painted = await bounds()
  for (const [name, selector] of [["sessions", "[data-rail]"], ["the right sidebar", ".companion-panel"]]) {
    await press(second.webContents, `button[aria-label="Hide ${name}"]`)
    await until(second, `!document.querySelector("${selector}")`, `hide ${name}`)
    assert.deepEqual(await bounds(), painted, `hiding ${name} keeps the painting in place`)
    await press(second.webContents, `button[aria-label="Show ${name}"]`)
    await until(second, `!!document.querySelector("${selector}")`, `show ${name}`)
    assert.deepEqual(await bounds(), painted, `showing ${name} keeps the painting in place`)
  }
  atSize(second, 1440, 920)
  await until(second, "innerWidth === 1440", "resize the window")
  assert.equal((await bounds()).width, 1440, "the painting follows the window")
  // Focus has its own subtle lift. The themed surface beneath it keeps its tint and material.
  for (const sidebar of ["solid", "glass"]) {
    await evaluate(second, `window.mako.setPreference("appearance", { theme: "True Black", style: "cinematic", sidebar: "${sidebar}", motion: false })`)
    await until(second, `!!document.querySelector('[data-scene="True Black"][data-material="${sidebar}"]')`, sidebar)
    const surface = (action) => evaluate(second, `(() => {
      const input = document.querySelector(".composer-input")
      input.${action}()
      const box = input.closest(".composer-box")
      const css = getComputedStyle(box)
      return { shadow: css.boxShadow, lift: getComputedStyle(box, "::after").boxShadow, size: css.backgroundSize, focused: box.matches(":focus-within"), fill: css.backgroundColor, filter: css.backdropFilter, image: css.backgroundImage }
    })()`)
    const idle = await surface("blur")
    assert.equal(idle.focused, false)
    assert.doesNotMatch(idle.shadow + idle.lift, /inset/, "no inset line across the draft")
    assert.doesNotMatch(idle.size, /\b1px\b/, "the reflection spans the fill")
    assert.deepEqual(await surface("focus"), { ...idle, focused: true }, `${sidebar} keeps its fill while typing`)
  }
  await second.webContents.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-contrast", value: "more" }] })
  await until(second, "!!document.querySelector('[data-scene][data-material=solid]')", "increased contrast makes the chrome opaque")
  assert.equal(await evaluate(second, frost), "none")
  assert.equal(await evaluate(second, "window.mako.preferences().then(p => p.appearance.sidebar)"), "glass")
  console.log("PASS: the busy Shiver shares its scene and Solid skips all four filters")
  guard.done()
  app.exit(0)
}
