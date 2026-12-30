import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { manualDevUpdates } from "../electron/dev-updates.mjs"
import { electronExit, guardElectronCheck } from "./lib/electron-check.mjs"
import { atSize, capturedPage, navigate, withMotion } from "./lib/test-window.mjs"
import { testScratch } from "./lib/test-scratch.mjs"

/**
 * The harness and model picker (`TargetPicker` over `ModelList`) in New Apex's "Runs on", on the mock desk, in a
 * window too short for its list, with trusted input. Opened, it stays inside the window on whichever side has room
 * and its list scrolls inside it to a visible end. The harness it marks is the button's, and pointing at another
 * changes neither; choosing one changes both. The selected model is in view and checked. Typing goes to the search,
 * ArrowDown leaves it for the list, Escape closes the picker alone and gives focus back to the button, a click
 * outside closes it, and a window made shorter while it's open keeps it inside. Then the composer's picker: each model
 * says its quota left and its price, and ←/→ on a model's row steps its reasoning (another model's row makes it the
 * composer's first), in Your models and in a harness's list, where ArrowLeft with no level to go to still closes the
 * list. Every check runs however the last went, so one run names all that fail. Screenshots go to `MAKO_UI_SHOTS` (else
 * the printed scratch folder).
 */

if (process.versions.electron) {
  void checkWindow().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const { createServer } = await import("vite")
  const root = testScratch("mako-model-picker-ui-")
  const server = await createServer({
    cacheDir: join(root, "cache"),
    define: { "import.meta.env.MAKO_MANUAL_RELOAD": "true" },
    plugins: [manualDevUpdates()],
    server: { host: "127.0.0.1", port: 0 },
  })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-model-picker-check", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_UI_TEST_ROOT: root, MAKO_UI_TEST_URL: server.resolvedUrls.local[0] }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((resolveExit, reject) => {
      child.once("error", reject)
      child.once("exit", (code, signal) => resolveExit(electronExit("The model picker UI check", code, signal)))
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
  withMotion(app)
  await app.whenReady()
  const window = atSize(new BrowserWindow({ width: 1280, height: 900, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } }), 1280, 900)
  const page = window.webContents
  page.debugger.attach("1.3")
  const guard = guardElectronCheck({ app, page, name: "The model picker UI check", ms: 240_000 })
  page.on("console-message", (details) => {
    if (details.level === "error") console.error(`[ui] ${details.message}`)
  })
  const send = (method, params) => page.debugger.sendCommand(method, params)
  const evaluate = (code) => page.executeJavaScript(code)
  const frames = () => evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))")
  const settle = () => evaluate("Promise.all(document.getAnimations().map(a => a.finished.catch(() => {}))).then(() => true)")
  const capture = async (name) => {
    await evaluate("document.fonts.ready.then(() => true)")
    await settle()
    await frames()
    await writeFile(join(shots, name), (await capturedPage(page)).toPNG())
  }
  const until = async (code, label = code, ms = 10_000) => {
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
  const failures = []
  /** One expectation, kept with the rest: the run goes on to name every one that fails. */
  const expect = async (label, code) => {
    const value = await evaluate(code)
    if (value === true) console.log(`ok: ${label}`)
    else {
      failures.push(label)
      console.error(`FAIL: ${label}${value === false ? "" : ` (${JSON.stringify(value)})`}`)
    }
  }
  const KEYS = { Enter: 13, Escape: 27, Tab: 9, ArrowDown: 40, ArrowUp: 38, ArrowLeft: 37, ArrowRight: 39 }
  const press = async (key) => {
    const named = KEYS[key]
    const params = named ? { key, code: key, windowsVirtualKeyCode: named } : { key, code: `Key${key.toUpperCase()}`, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0) }
    await send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...params })
    if (!named) await send("Input.dispatchKeyEvent", { type: "char", text: key, ...params })
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...params })
    await frames()
  }
  const point = (selector) => evaluate(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); if (!node) throw new Error('Missing ' + ${JSON.stringify(selector)}); const r = node.getBoundingClientRect(); return {x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2)} })()`)
  const hover = async (selector) => {
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...(await point(selector)) })
    await frames()
  }
  const click = async (selector) => {
    const at = await point(selector)
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at })
    await send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, ...at })
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...at })
    await frames()
  }
  const resize = async (height) => {
    window.setSize(1280, height)
    await until(`window.innerHeight < ${height} && window.innerHeight > ${height - 120}`, `the window is ${height} tall`)
    await frames()
  }

  const TRIGGER = `[data-apex-field=harness] button`
  const MENU = `[role=menu][data-model-picker]`
  const OPEN = `document.querySelector('${MENU}') !== null`
  const GONE = `document.querySelector('[role=menu]') === null`
  /** The picker's panel lies inside the window, 8px clear of its edges, and its list scrolls inside it to a visible end. */
  const FITS = `(() => {
    const menu = document.querySelector('${MENU}')
    const r = menu.getBoundingClientRect()
    const list = menu.querySelector('[data-model-list]')
    const l = list?.getBoundingClientRect()
    const inside = r.top >= 7 && r.bottom <= innerHeight - 7 && r.left >= 0 && r.right <= innerWidth
    const listInside = !l || (l.top >= r.top - 1 && l.bottom <= r.bottom + 1 && l.height >= 64)
    // The panel itself scrolls only once its list is down to its minimum.
    const whole = menu.scrollHeight <= menu.clientHeight + 1 || (l && l.height <= 65)
    return inside && listInside && whole || { menu: [r.top, r.bottom], list: l && [l.top, l.bottom], window: innerHeight, scroll: [menu.scrollHeight, menu.clientHeight] }
  })()`
  const buttonHarness = `document.querySelector('${TRIGGER}').getAttribute('aria-label')`
  /** The harness the picker marks as chosen, its heading row, and the button agree. */
  const AGREES = `(() => {
    const menu = document.querySelector('${MENU}')
    const marked = [...menu.querySelectorAll('[data-picker-harness][aria-checked=true]')].map((node) => node.getAttribute('aria-label'))
    const heading = menu.querySelector('[data-as-used]')?.textContent ?? ''
    const button = ${buttonHarness}
    return marked.length === 1 && button.includes(marked[0]) && heading.startsWith(marked[0]) || { marked, heading, button }
  })()`

  try {
    await navigate(window, `${base}?mock&plugins=none`)
    await until(`document.querySelector('.composer-box') !== null`, "the mock desk draws its composer", 30_000)
    await evaluate(`import('/src/state/apexes.ts').then(({ openNewApex }) => { openNewApex(); return true })`)
    await until(`document.querySelector('[data-apex-dialog]') !== null && document.querySelector('${TRIGGER}') !== null`, "the New Apex form opens")
    // The mock's catalogs are short; a signed-in account's can list dozens, which is when the search shows and the
    // list outgrows a short window. Every harness gets such a catalog.
    await evaluate(`import('/src/state/providers.ts').then(({ providerStore }) => {
      const profiles = providerStore.get().profiles
      const long = (profile) => ({ ...profile, models: [...profile.models, ...Array.from({ length: 24 }, (_, index) => ({ ...profile.models.at(-1), id: 'listed-' + index, label: 'Listed model ' + (index + 1), options: [] }))] })
      providerStore.set({ profiles: Object.fromEntries(Object.entries(profiles).map(([id, profile]) => [id, profile.models?.length ? long(profile) : profile])) })
      return true
    })`)
    await resize(620)

    guard.at("opening the picker in a short window")
    await click(TRIGGER)
    await until(`document.querySelector('[role=menu]') !== null`, "the picker opens")
    await capture("01-open-620.png")
    await expect("the open picker lies inside the 620 px window and its list scrolls inside it", FITS)
    await expect("the list is scrollable, not cut", `(() => { const l = document.querySelector('${MENU} [data-model-list]'); return Boolean(l) && l.scrollHeight > l.clientHeight && getComputedStyle(l).overflowY === 'auto' })()`)
    await expect("the marked harness, the heading and the button agree", AGREES)

    guard.at("pointing at another harness")
    const other = await evaluate(`[...document.querySelectorAll('${MENU} [data-picker-harness]')].find((node) => node.getAttribute('aria-checked') !== 'true')?.getAttribute('aria-label') ?? null`)
    if (!other) failures.push("the picker offers a second harness")
    else {
      await hover(`${MENU} [data-picker-harness][aria-label="${other}"]`)
      await capture("02-hover-other-harness.png")
      await expect("pointing at another harness leaves the mark, the heading and the button as they were", `(() => { const a = ${AGREES}; return a === true && !${buttonHarness}.includes(${JSON.stringify(other)}) || a })()`)
      await click(`${MENU} [data-picker-harness][aria-label="${other}"]`)
      await until(`${buttonHarness}.includes(${JSON.stringify(other)})`, `choosing ${other} changes the button`, 3_000).catch(() => undefined)
      await expect(`choosing ${other} makes it the button's harness and the picker's`, `${buttonHarness}.includes(${JSON.stringify(other)}) && (${AGREES}) === true`)
      await expect("the picker stays open on a harness change", OPEN)
    }

    guard.at("typing in the picker")
    await evaluate(`document.querySelector('${MENU} [data-picker-harness][aria-checked=true]')?.focus(); true`)
    await press("l")
    await expect("a letter typed in the picker goes into its search", `(() => { const input = document.querySelector('${MENU} input'); return Boolean(input) && document.activeElement === input && input.value === 'l' || { active: document.activeElement?.outerHTML.slice(0, 80), value: input?.value } })()`)
    await press("ArrowDown")
    await expect("ArrowDown in the search moves to the first model", `document.activeElement?.closest('[data-model-list]') !== null && document.activeElement?.getAttribute('role') === 'menuitemradio'`)
    await capture("03-searched.png")

    guard.at("Escape")
    await press("Escape")
    await until(GONE, "Escape closes the picker", 3_000).catch(() => undefined)
    await expect("Escape closes the picker", GONE)
    await expect("Escape leaves the form open", `document.querySelector('[data-apex-dialog]') !== null`)
    await expect("focus goes back to the button", `document.activeElement === document.querySelector('${TRIGGER}')`)

    guard.at("choosing a model far down the list")
    await click(TRIGGER)
    await until(OPEN, "the picker opens again")
    const last = await evaluate(`(() => { const row = [...document.querySelectorAll('${MENU} [data-model-list] [role=menuitemradio]:not([data-disabled])')].at(-1); row.scrollIntoView({ block: 'nearest' }); row.dataset.lastModel = ''; return row.querySelector('span span')?.textContent ?? '' })()`)
    await frames()
    await click(`${MENU} [data-last-model]`)
    await until(GONE, "choosing a model closes the picker", 3_000).catch(() => undefined)
    await click(TRIGGER)
    await until(OPEN, "the picker opens with a model chosen")
    await frames()
    await capture("04-chosen-model-in-view.png")
    await expect(`the chosen model (${last}) is checked and in view`, `(() => {
      const list = document.querySelector('${MENU} [data-model-list]')
      const row = list?.querySelector('[role=menuitemradio][aria-checked=true]')
      if (!row) return 'no row is marked'
      const l = list.getBoundingClientRect(), r = row.getBoundingClientRect()
      return r.top >= l.top - 1 && r.bottom <= l.bottom + 1 || { row: [r.top, r.bottom], list: [l.top, l.bottom] }
    })()`)
    await expect("the panel still fits with the model's options below the list", FITS)

    guard.at("making the window shorter while open")
    await resize(480)
    await frames()
    await capture("05-resized-480.png")
    await expect("made 480 px tall while open, the picker still lies inside the window", FITS)

    guard.at("clicking outside")
    // The form's own top-left corner, which the panel never covers: it opens at its button, on the form's right, and at
    // this height it can cover the fields and the title.
    const corner = await evaluate(`(() => { const r = document.querySelector('[data-apex-dialog]').getBoundingClientRect(); return { x: Math.round(r.left + 6), y: Math.round(r.top + 6) } })()`)
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...corner })
    await send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, ...corner })
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...corner })
    await frames()
    await until(GONE, "a click outside closes the picker", 3_000).catch(() => undefined)
    await expect("a click outside closes the picker", GONE)
    await expect("a click outside the picker, on the form, leaves the form open", `document.querySelector('[data-apex-dialog]') !== null`)

    guard.at("opening by keyboard")
    await resize(900)
    await evaluate(`document.querySelector('${TRIGGER}').focus(); true`)
    await press("Enter")
    await until(OPEN, "Enter on the button opens the picker", 3_000).catch(() => undefined)
    await expect("the keyboard lands on the chosen harness", `document.activeElement?.matches('[data-picker-harness][aria-checked=true]') || document.activeElement?.outerHTML.slice(0, 80)`)
    await expect("a tall window gives the list its full height, or all the room its side has", `(() => { const l = document.querySelector('${MENU} [data-model-list]'); const menu = document.querySelector('${MENU}'); const full = Math.abs(l.clientHeight - Math.min(l.scrollHeight, parseFloat(getComputedStyle(l).maxHeight))) <= 1; const bounded = menu.offsetHeight >= parseFloat(getComputedStyle(menu).maxHeight) - 1; return full || bounded || [l.clientHeight, l.scrollHeight, menu.offsetHeight] })()`)
    await capture("06-open-900.png")
    await press("Escape")

    guard.at("the composer's picker")
    await navigate(window, `${base}?mock&plugins=none`)
    await until(`document.querySelector('.composer-box [data-model-picker]') !== null`, "the composer draws its model picker", 30_000)
    const PICKER = `.composer-box [data-model-picker]`
    const ROWS = `[role=menu] [data-your-model]`
    // Open from the keyboard before idle preloading. The menu must take focus even
    // when its code arrives after the key, and keep the trigger through its exit.
    await evaluate(`document.querySelector('${PICKER}').focus(); true`)
    await press("ArrowDown")
    await until("Boolean(document.activeElement.closest('[role=menu]'))", "the first model menu takes focus")
    await press("Escape")
    await until(`!document.querySelector('[role=menu]') && document.activeElement === document.querySelector('${PICKER}')`, "the first menu returns focus")
    const effort = "[data-effort] input"
    await until(`Boolean(document.querySelector('${effort}'))`, "the inline effort slider appears")
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] })
    await evaluate(`(() => {
      window.pickerChanges = []
      const animate = Element.prototype.animate
      Element.prototype.animate = function(...args) {
        if (this.matches("[data-pick-sweep]")) window.pickerChanges.push(this.parentElement.getAttribute("aria-label"))
        return animate.apply(this, args)
      }
    })()`)
    const initial = await evaluate(`(() => { const range = document.querySelector('${effort}'); range.focus(); return range.valueAsNumber })()`)
    await press("ArrowRight")
    await expect("keyboard effort moves one stop", `document.querySelector('${effort}').valueAsNumber === ${initial + 1}`)
    await expect("reduced motion skips the effort tick", `document.querySelector('[data-thumb]').getAnimations().length === 0`)
    await press("ArrowLeft")
    const rail = await evaluate(`(() => { const r = document.querySelector('[data-effort] > span').getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width } })()`)
    const touch = (type, position) => send("Input.dispatchTouchEvent", { type, touchPoints: position === undefined ? [] : [{ x: rail.x + rail.width * position, y: rail.y }] })
    await touch("touchStart", 0.5)
    await touch("touchMove", 0.13)
    await frames()
    await expect("drag follows fractional position between stops", `Math.abs(document.querySelector('[data-thumb]').getBoundingClientRect().left + document.querySelector('[data-thumb]').offsetWidth / 2 - ${rail.x + rail.width * 0.13}) < 1`)
    await touch("touchCancel")
    await frames()
    await expect("touch cancellation restores the previous stop", `document.querySelector('${effort}').valueAsNumber === ${initial}`)
    const openAccounts = async () => {
      await until("!document.querySelector('[data-accounts-table]')", "the last account menu has closed")
      await click("[data-account-picker]")
      await until("Boolean(document.querySelector('[data-account-row=default]'))", "the account choices appear")
    }
    await openAccounts()
    await click("[data-account-row=account-team]")
    await until("Boolean(document.querySelector('[data-picker-account=account-team]'))", "the draft uses the chosen account")
    await expect("reduced motion skips account feedback", "window.pickerChanges.length === 0")
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] })
    await openAccounts()
    await press("Escape")
    await expect("canceling the account menu stays quiet", "window.pickerChanges.length === 0")
    await openAccounts()
    await click("[data-account-row=default]")
    await until("Boolean(document.querySelector('[data-picker-account=default]'))", "the draft returns to the original account")
    await expect("only the committed account receives feedback", "window.pickerChanges.length === 1 && window.pickerChanges[0] === document.querySelector('[data-account-picker]').getAttribute('aria-label')")
    await click(PICKER)
    await until("Boolean(document.querySelector('[data-all-models]'))", "compact favorites")
    await expect("no mandatory defaults appear in favorites", "document.querySelectorAll('[data-model-choice]').length === 1")
    await click("[data-all-models]")
    await until("Boolean(document.querySelector('[data-model-list] [role=menuitemcheckbox]'))", "star buttons appear")
    const star = "[data-model-list] > div:nth-child(2) [role=menuitemcheckbox]"
    await click(star)
    await expect("a star stays in the catalog", `document.querySelector('${star}').ariaChecked === 'true'`)
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 })
    await evaluate(`document.querySelector('[aria-label="Back to favorites"]').focus()`)
    await press("Enter")
    await expect("Back returns focus to All models", "document.activeElement.hasAttribute('data-all-models')")
    await expect("the current and starred models both appear", "document.querySelectorAll('[data-model-choice]').length === 2")
    await press("Escape")
    await until("!document.querySelector('[data-all-models]')", "favorites close")
    const openSettings = async () => {
      await click(PICKER)
      await until("document.querySelector('[data-all-models]') !== null", "the picker opens on favorites")
      await click("[data-all-models]")
      await until("document.querySelector('[data-model-settings]') !== null", "the catalog opens")
      await click("[data-model-settings]")
      await expect("keyboard focus stays in model settings", "Boolean(document.activeElement.closest('[role=menu]'))")
    }
    await openSettings()
    await until(`document.querySelector('${ROWS}') !== null`, "the composer's picker opens on Your models")
    await until(`document.querySelector('[role=menu] [data-model-quota]') !== null`, "the accounts' readings arrive", 5_000).catch(() => undefined)
    await capture("07-composer-picker.png")
    await expect("Your models rows say their quota left", `[...document.querySelectorAll('${ROWS} [data-model-quota]')].some((node) => /^(\\d+% left|out( until .+)?)$/.test(node.textContent)) || [...document.querySelectorAll('${ROWS}')].map((row) => row.textContent)`)
    await expect("Your models rows say their price tier", `[...document.querySelectorAll('${ROWS} [data-model-price]')].some((node) => /^\\$+$/.test(node.textContent) && /At API prices: .* per million tokens/.test(node.title)) || [...document.querySelectorAll('${ROWS}')].map((row) => row.textContent)`)
    await expect("the heading says ←/→ change effort", `document.querySelector('[role=menu] [data-effort-keys]')?.textContent.includes('effort') === true`)

    const effortOf = (selector) => `(document.querySelector(${JSON.stringify(selector)})?.querySelector('[data-row-effort]')?.getAttribute('data-row-effort') ?? null)`
    const ACTIVE = `${ROWS}[data-active]`
    const stepRow = await evaluate(`(() => { const row = document.querySelector('${ACTIVE}'); if (!row) return null; row.focus(); return row.getAttribute('data-your-model') })()`)
    if (!stepRow) failures.push("Your models marks the composer's model")
    else {
      const before = await evaluate(effortOf(ACTIVE))
      await press("ArrowRight")
      await frames()
      const up = await evaluate(effortOf(ACTIVE))
      await expect(`→ on ${stepRow} raises its effort (${before} → ${up})`, `${JSON.stringify(up)} !== null && ${JSON.stringify(up)} !== ${JSON.stringify(before)}`)
      await expect("the picker stays open", `document.querySelector('${ROWS}') !== null`)
      await press("ArrowLeft")
      await frames()
      await expect("← puts it back a level", `${effortOf(ACTIVE)} === ${JSON.stringify(before)}`)
      await press("ArrowLeft")
      await frames()
      const down = await evaluate(effortOf(ACTIVE))
      await expect(`← again lowers it (${before} → ${down})`, `${JSON.stringify(down)} !== ${JSON.stringify(before)}`)
      await capture("08-effort-stepped.png")
      await expect("the composer's chip says the new effort", `document.querySelector('.composer-routing').textContent.includes(${JSON.stringify(down)})`)
    }

    await expect("favorites, cancellation and effort edits skip picker feedback", "window.pickerChanges.length === 1")
    guard.at("another model's row")
    const otherModel = await evaluate(`(() => {
      const rows = [...document.querySelectorAll('${ROWS}:not([data-active])')]
      const row = rows.find((each) => each.getAttribute('data-your-model'))
      if (!row) return null
      row.dataset.otherModel = ''
      row.focus()
      return row.getAttribute('data-your-model')
    })()`)
    if (!otherModel) console.log("skip: Your models lists one model")
    else {
      await press("ArrowRight")
      await frames()
      await expect(`→ on ${otherModel}'s row makes it the composer's model, the picker still open`, `document.querySelector('${ROWS}[data-other-model]')?.hasAttribute('data-active') === true || document.querySelector('${ROWS}[data-other-model]')?.outerHTML.slice(0, 200)`)
      await expect("its row says its effort", `${effortOf(`${ROWS}[data-other-model]`)} !== null`)
      await expect("changing model acknowledges the chosen model once", "window.pickerChanges.length === 2 && window.pickerChanges[1] === document.querySelector('.composer-box [data-model-picker]').getAttribute('aria-label')")
      await capture("09-other-row-stepped.png")
    }
    await press("Escape")
    await until(GONE, "Escape closes the composer's picker", 3_000).catch(() => undefined)

    guard.at("a harness's list")
    await openSettings()
    await until(`document.querySelector('${ROWS}') !== null`, "the picker opens again")
    // The settings button was replaced by menu rows under the pointer.
    // Move clear so hovering a sibling cannot dismiss the keyboard submenu.
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 })
    await frames()
    const harnessRow = `[role=menu] [role=menuitem][aria-haspopup=menu][data-state]`
    await evaluate(`(() => { const rows = [...document.querySelectorAll('${harnessRow}')]; const row = rows.find((each) => each.querySelector('.font-medium')) ?? rows[0]; row.dataset.harnessRow = ''; row.focus(); return true })()`)
    await press("ArrowRight")
    await until(`document.querySelectorAll('[role=menu]').length === 2 && document.querySelector('[role=menu] [data-model-row][aria-checked=true]') !== null`, "the harness's list opens beside it", 3_000).catch(() => undefined)
    const checked = `[role=menu] [data-model-row][aria-checked=true]`
    const listed = await evaluate(`(() => { const row = document.querySelector('${checked}'); if (!row) return null; row.focus(); return row.getAttribute('data-model-row') })()`)
    if (!listed) failures.push("the harness's list checks the composer's model")
    else {
      const before = await evaluate(`document.querySelector('${checked} [data-row-effort]')?.textContent ?? null`)
      await press("ArrowRight")
      await frames()
      const after = await evaluate(`document.querySelector('${checked} [data-row-effort]')?.textContent ?? null`)
      await expect(`→ on ${listed} in its harness's list raises its effort (${before} → ${after})`, `${JSON.stringify(after)} !== null && ${JSON.stringify(after)} !== ${JSON.stringify(before)}`)
      await expect("the harness's list stays open", `document.querySelectorAll('[role=menu]').length === 2`)
      await expect("its rows say their price", `document.querySelector('${checked} [data-model-price]') !== null`)
      await expect("the list says its account's room once, at its head, not on every row", `document.querySelectorAll('[role=menu] [data-harness-quota]').length === 1 && document.querySelectorAll('[role=menu]:last-of-type [data-model-row] [data-model-quota]').length < 2`)
      await capture("10-harness-list-stepped.png")
      await expect("the selected row keeps keyboard focus", `document.activeElement.matches('${checked}')`)
      // Past its lowest level ← is the menu's again, which closes the list as it always did.
      for (let step = 0; step < 8 && (await evaluate(`document.querySelectorAll('[role=menu]').length`)) === 2; step += 1) await press("ArrowLeft")
      await until(`document.querySelectorAll('[role=menu]').length === 1`, "← past the lowest level closes the list", 3_000).catch(() => undefined)
      await expect("← past the lowest level closes the harness's list", `document.querySelectorAll('[role=menu]').length === 1`)
      await expect("the composer's chip ends on the lowest level", `document.querySelector('.composer-routing').textContent.includes('Low')`)
    }
    await press("Escape")
  } finally {
    guard.done()
  }
  if (failures.length) {
    console.error(`The model picker UI check: ${failures.length} failed:\n- ${failures.join("\n- ")}`)
    app.exit(1)
  } else {
    console.log("The model picker UI check passed.")
    app.exit(0)
  }
}
