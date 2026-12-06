import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { manualDevUpdates } from "../electron/dev-updates.mjs"
import { electronExit, guardElectronCheck } from "./lib/electron-check.mjs"
import { atSize, capturedPage, navigate, withMotion } from "./lib/test-window.mjs"
import { testScratch } from "./lib/test-scratch.mjs"

/**
 * Settings finds one setting, not only its section, on the production Settings and palette over the mock desk: every
 * row a section lists (`SettingsSection.rows`) is drawn under its anchor and lights when a link names it
 * (`section#anchor`); the palette finds a setting by its name and lands on it, lit and in view; Settings' own search
 * lists the settings it finds under their section and lights the first as it's typed, Enter again; a link a line
 * elsewhere sends (`transcript#keep-awake`) lands the same way. Screenshots go to `MAKO_UI_SHOTS` (else the printed
 * scratch folder).
 */

if (process.versions.electron) {
  void checkWindow().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const { createServer } = await import("vite")
  const root = testScratch("mako-settings-rows-ui-")
  const server = await createServer({
    cacheDir: join(root, "cache"),
    define: { "import.meta.env.MAKO_MANUAL_RELOAD": "true" },
    plugins: [manualDevUpdates()],
    server: { host: "127.0.0.1", port: 0 },
  })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-settings-rows-check", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_UI_TEST_ROOT: root, MAKO_UI_TEST_URL: server.resolvedUrls.local[0] }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((resolveExit, reject) => {
      child.once("error", reject)
      child.once("exit", (code, signal) => resolveExit(electronExit("The settings rows UI check", code, signal)))
    })
  } finally {
    await server.close()
  }
}

/**
 * Rows the mock desk doesn't draw: each shows only with what the mock has no reading of (an account invited to the
 * cloud, a release to read, a running host's log and services, a cloud's issuer). Their anchors are still checked to be what a link
 * would name, and a real window draws them.
 */
const NOT_IN_MOCK = new Set([
  "account#sync",
  "account#agents-in-the-cloud",
  "account#handing-off",
  "account#when-you-quit-while-agents-work",
  "account#browsers",
  "account#devices",
  "updates#whats-new",
  "diagnostics#host-log",
  "diagnostics#sessions-daemon",
  "diagnostics#makos-footprint",
  "diagnostics#sync",
  "diagnostics#continue-in-the-cloud",
  "diagnostics#provider-residency",
  "cloud-access#clouds",
  "cloud-access#what-your-cloud-sees",
])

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
  const window = atSize(new BrowserWindow({ width: 1440, height: 900, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } }), 1440, 900)
  const page = window.webContents
  page.debugger.attach("1.3")
  const guard = guardElectronCheck({ app, page, name: "The settings rows UI check", ms: 300_000 })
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
  const KEYS = { Enter: 13, Escape: 27, ArrowDown: 40 }
  const press = async (key, { meta = false } = {}) => {
    const modifiers = meta ? 4 : 0
    const named = KEYS[key]
    const params = named
      ? { key, code: key, windowsVirtualKeyCode: named, modifiers }
      : { key, code: `Key${key.toUpperCase()}`, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0), modifiers }
    await send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...params })
    if (!named && !meta) await send("Input.dispatchKeyEvent", { type: "char", text: key, ...params })
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...params })
  }
  const type = (text) => send("Input.insertText", { text })

  /** The lit setting, wherever it is: its anchor or heading, and whether the pane shows it whole. */
  const LIT = `(() => {
    const node = document.querySelector('[role=dialog] main [data-setting-reveal]')
    if (!node) return null
    const pane = node.closest('main').getBoundingClientRect()
    const box = node.getBoundingClientRect()
    return { row: node.dataset.settingRow ?? node.id ?? node.tagName, text: node.textContent.slice(0, 60), inView: box.top >= pane.top - 1 && box.top < pane.bottom - 8, top: Math.round(box.top), pane: [Math.round(pane.top), Math.round(pane.bottom)], scroll: node.closest('main').scrollTop }
  })()`
  const lit = () => evaluate(LIT)
  const litRow = (anchor) => `(() => { const node = document.querySelector('[role=dialog] main [data-setting-reveal]'); return node?.dataset.settingRow === ${JSON.stringify(anchor)} })()`
  const settled = () => evaluate(`new Promise(resolve => setTimeout(() => resolve(true), 2600))`)

  await navigate(window, `${base}?mock&plugins=none`)
  await until(`document.querySelector('[data-rail-threads-heading]') !== null`, "the rail draws")
  await evaluate(`import('/src/state/prefs.ts').then(({ prefsStore }) => { prefsStore.set({ theme: 'dark', railOpen: true }); return true })`)

  // Every row each section lists: a link to it lands on it, lit and in view.
  const rows = await evaluate(`import('/src/components/settings/settings-dialog.tsx').then(({ SETTINGS_SECTIONS }) => import('/src/components/settings/sections/manifest.ts').then(({ rowLink }) =>
    SETTINGS_SECTIONS.flatMap((section) => (section.rows ?? []).map((row) => ({ link: rowLink(section, row), title: row.title })))))`)
  assert.ok(rows.length >= 70, `the sections list their settings one by one, received ${rows.length}`)
  const missing = []
  for (const { link, title } of rows) {
    if (NOT_IN_MOCK.has(link)) continue
    await evaluate(`window.dispatchEvent(new CustomEvent('mako:settings', { detail: ${JSON.stringify(link)} })); true`)
    await until(`document.querySelector('[role=dialog]:has([data-settings-section])') !== null`, "Settings opens")
    const deadline = Date.now() + 4_000
    let found = null
    while (Date.now() < deadline) {
      found = await lit()
      if (found) break
      await new Promise((resolveWait) => setTimeout(resolveWait, 40))
    }
    if (!found) missing.push(`${link} (${title})`)
    else assert.ok(found.inView, `${link}: lands in view (${JSON.stringify(found)})`)
    // The next link lights its own, not this one still fading.
    await evaluate(`document.querySelectorAll('[data-setting-reveal]').forEach((node) => node.removeAttribute('data-setting-reveal')); true`)
  }
  assert.deepEqual(missing, [], "every listed setting is drawn under its anchor or its name")
  console.log(`PASS: ${rows.length - NOT_IN_MOCK.size} settings each land lit and in view from section#anchor (${NOT_IN_MOCK.size} only drawn with a live account or host)`)

  // The palette: a setting by its name, Enter, and Settings opens at it, lit.
  await press("Escape")
  await until(`document.querySelector('[role=dialog]:has([data-settings-section])') === null`, "Settings closes")
  await press("k", { meta: true })
  await until(`document.querySelector('[data-command-palette][data-state=open]') !== null`, "the palette opens")
  await type("show reasoning")
  await until(`[...document.querySelectorAll('[data-command-palette] [data-palette-row], [data-command-palette] [role=option]')].some((row) => row.textContent.includes('Settings › Conversation'))`, "the palette lists the setting")
  await capture("01-palette-finds-a-setting.png")
  await press("Enter")
  await until(litRow("show-reasoning"), "Show reasoning lights")
  assert.ok((await lit()).inView, "Show reasoning is in view")
  await new Promise((resolveWait) => setTimeout(resolveWait, 250))
  await capture("02-palette-lands-on-show-reasoning.png")
  await settled()
  assert.equal(await lit(), null, "the light fades and goes")
  console.log("PASS: ⌘K, 'show reasoning', Enter: Settings › Conversation with Show reasoning in view and lit, then calm")

  // A row low in a long section, by a word people use for it.
  await press("k", { meta: true })
  await until(`document.querySelector('[data-command-palette][data-state=open]') !== null`, "the palette opens again")
  await type("rewind checkpoint")
  await until(`[...document.querySelectorAll('[data-command-palette] [data-palette-row], [data-command-palette] [role=option]')].some((row) => row.textContent.includes('Settings › Storage'))`, "the palette lists Rewind checkpoints")
  await press("Enter")
  await until(litRow("rewind-checkpoints"), "Rewind checkpoints lights")
  assert.ok((await lit()).inView, "Rewind checkpoints is scrolled into view")
  await new Promise((resolveWait) => setTimeout(resolveWait, 250))
  await capture("03-palette-lands-on-rewind-checkpoints.png")
  console.log("PASS: a setting low in Storage scrolls into view, lit")

  // Settings' own search: the settings it finds under their section, the first lit as it's typed, Enter lights it again.
  await evaluate(`document.querySelector('[role=dialog] input[placeholder="Search settings"]').focus(); true`)
  await type("lid")
  await until(`document.querySelector('[data-settings-row="transcript#try-to-stay-awake-with-the-lid-closed"]') !== null`, "the search lists the lid setting under Conversation")
  await until(litRow("try-to-stay-awake-with-the-lid-closed"), "the lid setting lights as it's typed")
  assert.equal(await evaluate(`document.querySelector('[data-settings-section="transcript"]').getAttribute('aria-current')`), "page", "its section opens")
  await new Promise((resolveWait) => setTimeout(resolveWait, 250))
  await capture("04-settings-search-lid.png")
  await settled()
  await press("Enter")
  await until(litRow("try-to-stay-awake-with-the-lid-closed"), "Enter lights it again")
  assert.equal(await evaluate(`document.activeElement?.getAttribute('placeholder')`), "Search settings", "the caret stays in the search")
  console.log("PASS: Settings' search lists 'Try to stay awake with the lid closed' under Conversation, lights it, Enter again")

  // A word that names a setting in another section: its row under that section, a click lands there.
  await evaluate(`(() => { const field = document.querySelector('[role=dialog] input[placeholder="Search settings"]'); field.select(); return true })()`)
  await type("badge")
  await until(`document.querySelector('[data-settings-row="notifications#count-on-the-app-icon"]') !== null`, "badge lists Count on the app icon")
  await until(litRow("count-on-the-app-icon"), "Count on the app icon lights")
  await capture("05-settings-search-badge.png")
  console.log("PASS: 'badge' lands on Notifications › Count on the app icon")

  // A line elsewhere names its setting: the title bar's keep-awake mark asks for `transcript#keep-awake`.
  await evaluate(`(() => { const field = document.querySelector('[role=dialog] input[placeholder="Search settings"]'); field.select(); document.execCommand('delete'); field.blur(); return true })()`)
  await evaluate(`window.dispatchEvent(new CustomEvent('mako:settings', { detail: 'transcript#keep-awake' })); true`)
  await until(litRow("keep-awake"), "the keep-awake setting lights from its link")
  await settled()
  await evaluate(`window.dispatchEvent(new CustomEvent('mako:settings', { detail: 'transcript#keep-awake' })); true`)
  await until(litRow("keep-awake"), "asked again, it lights again")
  await new Promise((resolveWait) => setTimeout(resolveWait, 250))
  await capture("06-link-keep-awake.png")
  // An older link to a group still lands on its group.
  await evaluate(`window.dispatchEvent(new CustomEvent('mako:settings', { detail: 'git#commit-messages' })); true`)
  await until(`document.querySelector('#commit-messages[data-setting-reveal]') !== null`, "git#commit-messages lands on its group")
  console.log("PASS: links name a setting (transcript#keep-awake, again when asked again) or a group (git#commit-messages)")

  // Light theme, the same light.
  await evaluate(`import('/src/state/prefs.ts').then(({ prefsStore }) => { prefsStore.set({ theme: 'light' }); return true })`)
  await evaluate(`window.dispatchEvent(new CustomEvent('mako:settings', { detail: 'notifications#interface-sounds' })); true`)
  await until(litRow("interface-sounds"), "Interface sounds lights")
  await new Promise((resolveWait) => setTimeout(resolveWait, 250))
  await capture("07-link-interface-sounds-light.png")

  // A row's switch sets its preference, by a trusted click: Compact tool calls (`denseTools`), off by default, on and
  // off again. Its search is the rows' above (once test:compact-tools-ui's, whose two halves these are).
  const SWITCH = `[role=dialog] [role=switch][aria-label="Compact tool calls"]`
  const dense = () => evaluate("import('/src/state/prefs.ts').then(({ prefsStore }) => prefsStore.get().denseTools)")
  const clickSwitch = async () => {
    const point = await evaluate(`(() => { const node = document.querySelector(${JSON.stringify(SWITCH)}); node.scrollIntoView({ block: 'center' }); const r = node.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } })()`)
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point })
    await send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, ...point })
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...point })
  }
  await evaluate(`window.dispatchEvent(new CustomEvent('mako:settings', { detail: 'transcript' })); true`)
  await until(`document.querySelector(${JSON.stringify(SWITCH)}) !== null`, "Settings › Conversation shows Compact tool calls")
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(SWITCH)}).getAttribute('aria-checked')`), "false", "Compact tool calls is off by default")
  assert.equal(await dense(), false, "denseTools starts off")
  await clickSwitch()
  await until(`document.querySelector(${JSON.stringify(SWITCH)}).getAttribute('aria-checked') === 'true'`, "the Compact tool calls switch turns on")
  assert.equal(await dense(), true, "the switch turns denseTools on")
  await clickSwitch()
  await until(`document.querySelector(${JSON.stringify(SWITCH)}).getAttribute('aria-checked') === 'false'`, "the Compact tool calls switch turns off")
  assert.equal(await dense(), false, "and off again")
  console.log("PASS: Compact tool calls' switch turns denseTools on and off again")

  guard.done()
  console.log("Settings rows UI check passed")
  app.exit(0)
}
