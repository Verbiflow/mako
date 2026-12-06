import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { manualDevUpdates } from "../electron/dev-updates.mjs"
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, capturedPage, navigate, withMotion } from "./lib/test-window.mjs"

/**
 * Settings › Account's Sync against the production components and the mock
 * bridge: what of the last 7 days is in the cloud, by tier (working now,
 * today, this week), as it catches up, once it's all
 * there, while it waits for power, and when a push failed, in the cloud's
 * words with a copy of the correlation IDs. A Mac without the cloud shows no
 * Sync. Screenshots of each, dark and light, stay in the printed directory.
 */

if (process.versions.electron) {
  void checkWindow().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const { uiVite } = await import("./lib/ui-vite.mjs")
  const root = testScratch("mako-sync-status-ui-")
  const server = await uiVite({
    cacheDir: join(root, "cache"),
    define: { "import.meta.env.MAKO_MANUAL_RELOAD": "true" },
    plugins: [manualDevUpdates()],
    server: { host: "127.0.0.1", port: 0 },
  })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-sync-status-check", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_UI_TEST_ROOT: root, MAKO_UI_TEST_URL: server.resolvedUrls.local[0] }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((resolveExit, reject) => {
      child.once("error", reject)
      child.once("exit", (code) => resolveExit(code ?? 1))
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
  const window = new BrowserWindow({ width: 1280, height: 1240, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  atSize(window, 1280, 1240)
  const page = window.webContents
  page.debugger.attach("1.3")
  const watchdog = setTimeout(() => {
    console.error("Sync status UI verification exceeded its 240-second limit")
    app.exit(1)
  }, 240_000)
  page.on("console-message", (details) => {
    if (details.level === "error") console.error(`[ui] ${details.message}`)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const frames = () => evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))")
  let showToasts = false
  const settle = async () => {
    // The fixture desk's own toasts, such as its deliberately broken plugin, aren't what's shown here, but for the one a step looks at.
    if (!showToasts) await evaluate(`(() => { if (!document.getElementById('hide-toasts')) document.head.insertAdjacentHTML('beforeend', '<style id="hide-toasts">[data-sonner-toaster]{display:none!important}</style>'); return true })()`)
    await evaluate("document.fonts.ready.then(() => true)")
    await evaluate(`Promise.all(document.getAnimations().filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {}))).then(() => true)`)
    await frames()
  }
  /** The whole window, and a crop around `around` when given. */
  const capture = async (name, around) => {
    await settle()
    await writeFile(join(root, `${name}.png`), (await capturedPage(page)).toPNG())
    if (!around) return
    const rect = await evaluate(`(() => {
      const nodes = ${JSON.stringify(around)}.flatMap(selector => [...document.querySelectorAll(selector)])
      if (!nodes.length) return null
      const rects = nodes.map(node => node.getBoundingClientRect())
      const pad = 24
      const x = Math.max(0, Math.floor(Math.min(...rects.map(r => r.left)) - pad))
      const y = Math.max(0, Math.floor(Math.min(...rects.map(r => r.top)) - pad))
      return { x, y, width: Math.min(innerWidth - x, Math.ceil(Math.max(...rects.map(r => r.right)) + pad - x)), height: Math.min(innerHeight - y, Math.ceil(Math.max(...rects.map(r => r.bottom)) + pad - y)) }
    })()`)
    if (rect) await writeFile(join(root, `${name}-crop.png`), (await capturedPage(page, rect)).toPNG())
  }
  const theme = async (next) => {
    await evaluate(`import('/src/state/prefs.ts').then(({prefsStore}) => prefsStore.set({theme: ${JSON.stringify(next)}}))`)
    await evaluate(`new Promise(resolve => { const check = () => document.documentElement.classList.contains('light') === ${next === "light"} ? resolve(true) : requestAnimationFrame(check); check() })`)
  }
  const both = async (name, around) => {
    await capture(name, around)
    await theme("light")
    await capture(`${name}-light`, around)
    await theme("dark")
  }
  const until = async (code, label = code) => {
    const deadline = Date.now() + 30_000
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) {
        await capture("failure")
        throw new Error(`UI condition timed out: ${label}`)
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 30))
    }
  }
  const openAccount = async (query) => {
    await navigate(window, `${base}?mock${query}`)
    await evaluate(`import('/src/state/prefs.ts').then(({prefsStore}) => prefsStore.set({theme: 'dark'}))`)
    await until(`Boolean(document.querySelector('.composer-input'))`, "the desk")
    await evaluate(`window.dispatchEvent(new CustomEvent("mako:settings", { detail: "account" })), true`)
  }

  const section = '[data-testid="sync-section"]'
  const text = async () => (await evaluate(`document.querySelector('${section}').innerText`)).replace(/\n+/g, "\n")
  const show = () => evaluate(`document.querySelector('${section}').scrollIntoView({ block: 'center' }), true`)

  // 1. Catching up: the Thread at work and today's are in; this week's and the rest go, the older sessions read first.
  await openAccount("&cloud=signed-in&invited")
  await until(`Boolean(document.querySelector('${section} [data-sync-tier="week"]'))`, "the tiers")
  await show()
  let said = await text()
  assert.match(said, /Your last 7 days, in the cloud/)
  assert.match(said, /Catching up/)
  assert.match(said, /Working now\n2 Threads · 3 Sessions\n\s*All 2 Threads/)
  assert.match(said, /Today\n9 Threads · 14 Sessions\n\s*All 9 Threads/)
  assert.match(said, /This week\n31 Threads · 58 Sessions\n\s*\d+ of 31 Threads/)
  assert.match(said, /readable on your other devices · \d+ ready to continue anywhere/)
  assert.match(said, /still being read on this Mac/)
  assert.match(said, /Reading this Mac's older sessions into its records: [\d,]+ of 5,012\./)
  await both("sync-catching-up", [section])

  // 2. All of it in the cloud.
  await openAccount("&cloud=signed-in&invited&sync=synced")
  await until(`document.querySelector('${section} [data-sync-state="synced"]') !== null`, "in sync")
  await show()
  said = await text()
  assert.match(said, /In sync/)
  assert.match(said, /This week\n31 Threads · 58 Sessions\n\s*All 31 Threads/)
  assert.match(said, /Last sent just now\./)
  assert.doesNotMatch(said, /Reading this Mac's older sessions/, "a finished backfill isn't said")
  await both("sync-in-sync", [section])

  // 3. On a low battery: catching up waits, the Thread at work still goes.
  await openAccount("&cloud=signed-in&invited&sync=paused")
  await until(`document.querySelector('${section} [data-sync-state="paused"]') !== null`, "paused")
  await show()
  said = await text()
  assert.match(said, /Waiting for power/)
  assert.match(said, /Catching up waits while this Mac is on a low battery or in Low Power Mode; the Thread you're working in still goes up\./)
  assert.match(said, /2 Sessions changed since their last copy, going up in turn\./)
  await both("sync-waiting-for-power", [section])

  // 4. Sessions not synced, as the sync daemon says (failures that lasted): the rail says how many and what kept the
  // first out in a person's words, opening Settings › Account, where each is said so, with the account's own words and
  // its correlation ID one disclosure away.
  await navigate(window, `${base}?mock&cloud=signed-in&invited&sync=failing`)
  await evaluate(`import('/src/state/prefs.ts').then(({prefsStore}) => prefsStore.set({theme: 'dark'}))`)
  await until(`Boolean(document.querySelector('.composer-input'))`, "the desk")
  await until(`document.querySelector('[data-sync-rail]') !== null`, "the rail's line")
  // It's one of the footer's "N to resolve" lines (the calm rail), read once that opens.
  await evaluate(`document.querySelector('[data-rail-issues]').click(), true`)
  await until(`Boolean(document.querySelector('[data-sync-rail]')?.closest('[data-state="open"]'))`, "the footer's lines open")
  const rail = await evaluate(`document.querySelector('[data-sync-rail]').innerText`)
  assert.match(rail, /2 Sessions not synced/)
  assert.match(rail, /The account turned down part of it · since /)
  assert.doesNotMatch(rail, /correlation|PUT \/chunks/, "the rail speaks the person's words, not the gateway's")
  assert.match(rail, /Why/)
  await both("sync-rail", ["[data-sync-rail]"])
  await evaluate(`document.querySelector('[data-sync-rail]').click(), true`)
  await until(`document.querySelector('[data-sync-failures]') !== null`, "the failures")
  await show()
  let failure = await evaluate(`document.querySelector('[data-sync-failures]').innerText`)
  assert.match(failure, /2 Sessions aren't synced/)
  assert.match(failure, /“Fix the login race in the session store” in Claude Code\n+The account turned down part of it · since /, "named by the title its host lists, though the rail doesn't show it")
  assert.match(failure, /A Codex session\n+Mako can't reach the account/, "one with no title anywhere, by its harness")
  assert.match(failure, /Mako can't reach the account · since /)
  assert.match(failure, /less often each time/, "and what Mako does next")
  assert.doesNotMatch(failure, /correlation 0a9b8c7d|Copy details/, "the account's words wait in each line's menu")
  assert.equal(await evaluate(`document.querySelector('[data-sync-read-again]')`), null, "nothing to press for a Session Mako sends again on its own")
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('[data-sync-failures]')).boxShadow`), "none", "a quiet line, no outline")
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('[data-sync-state]')).boxShadow`), "none", "the state's pill is fill and text, no outline")
  await both("sync-failing", [section, "[data-sync-failures]"])
  await evaluate(`document.querySelector('[data-sync-failure-menu]').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })), true`)
  await until(`[...document.querySelectorAll('[role="menuitem"]')].some(node => node.innerText.includes('Copy details'))`, "Copy details in the line's menu")
  await both("sync-failing-menu", ["[data-sync-failures]", '[role="menu"]'])
  await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true`)

  // One Session not synced: the rail and Settings name it.
  await navigate(window, `${base}?mock&cloud=signed-in&invited&sync=failing-one`)
  await evaluate(`import('/src/state/prefs.ts').then(({prefsStore}) => prefsStore.set({theme: 'dark'}))`)
  await until(`document.querySelector('[data-sync-rail]') !== null`, "the rail's line for one")
  // It's one of the footer's "N to resolve" lines (the calm rail), read once that opens.
  await evaluate(`document.querySelector('[data-rail-issues]').click(), true`)
  await until(`Boolean(document.querySelector('[data-sync-rail]')?.closest('[data-state="open"]'))`, "the footer's lines open")
  const one = await evaluate(`document.querySelector('[data-sync-rail]').innerText`)
  assert.match(one, /“Fix the login race in the session store”\s*isn't synced/)
  assert.match(one, /Claude Code · The account turned down part of it · since /)
  await both("sync-rail-one", ["[data-sync-rail]"])
  await evaluate(`document.querySelector('[data-sync-rail]').click(), true`)
  await until(`document.querySelector('[data-sync-failures]') !== null`, "the failure")
  await show()
  assert.match(await evaluate(`document.querySelector('[data-sync-failures]').innerText`), /“Fix the login race in the session store” in Claude Code isn't synced/)
  await both("sync-failing-one", ["[data-sync-failures]"])

  // A Session this Mac couldn't read into its records: one quiet line with the one action that fixes it, which, once it
  // reads, leaves nothing said.
  await openAccount("&cloud=signed-in&invited&sync=unread")
  await until(`document.querySelector('[data-sync-read-again]') !== null`, "Read again")
  await show()
  failure = await evaluate(`document.querySelector('[data-sync-failures]').innerText`)
  assert.match(failure, /“Trace the nightly import job” in Antigravity isn't synced/)
  assert.match(failure, /Mako couldn't read it on this Mac · since .*Mako tries again on its own/)
  assert.doesNotMatch(failure, /next change/, "no promise that waits on the person")
  await both("sync-unread", [section, "[data-sync-failures]"])
  await evaluate(`document.querySelector('[data-sync-read-again]').click(), true`)
  await until(`document.querySelector('[data-sync-failures]') === null && document.querySelector('[data-sync-state="synced"]') !== null`, "read again, and in sync")
  await both("sync-unread-read", [section])

  // 5. No cloud on the account: no Sync at all.
  await openAccount("&cloud=signed-in")
  await until(`document.body.innerText.includes("Invite-only for now")`, "the account")
  assert.equal(await evaluate(`document.querySelector('${section}')`), null)
  console.log("Sync status UI: catching up by tier with the backfill said, all in sync, waiting for power, Sessions not synced said in the rail and in Settings in a person's words with the account's and their correlation IDs in each line's menu, a Session read again from its line, and nothing without the cloud")
  clearTimeout(watchdog)
  app.exit(0)
}
