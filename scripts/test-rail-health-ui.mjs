import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

// Rail health, Pause all and Do this first on the mock bridge (design §21, §33.4): an Apex's rail row counts what it
// holds, owes and queues (only what isn't 0, faint, its tip in words); the rail footer's menu pauses all work and then
// offers Resume all with since when; a Fin's row offers Do this first, which reaches the host; and the phone's Apexes
// header carries the same Pause all. Light and dark, into <out>.
//
//   node scripts/test-rail-health-ui.mjs <out> [--port 20038]
if (process.versions.electron) {
  void shoot().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const args = process.argv.slice(2)
  const out = resolve(args.find((arg) => !arg.startsWith("--") && args[args.indexOf(arg) - 1] !== "--port") ?? "rail-health-ui")
  const port = Number(args[args.indexOf("--port") + 1]) || 20038
  const { createServer } = await import("vite")
  const { default: electronPath } = await import("electron")
  await mkdir(join(out, "electron"), { recursive: true })
  const server = await createServer({ server: { host: "127.0.0.1", port, strictPort: true, watch: null } })
  await server.listen()
  await writeFile(join(out, "electron", "package.json"), JSON.stringify({ name: "mako-rail-health-ui", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_HEALTH_SHOTS: out, MAKO_HEALTH_URL: `http://127.0.0.1:${port}/` }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(electronPath, [join(out, "electron")], { env, stdio: "inherit" })
    process.exitCode = await new Promise((done, fail) => {
      child.once("error", fail)
      child.once("exit", (code) => done(code ?? 1))
    })
  } finally {
    await server.close()
  }
  console.log(`Rail health screenshots: ${out}`)
}

const APEX = "1ead1ead-2000-4000-8000-000000001ead"

async function shoot() {
  const { app, BrowserWindow, nativeTheme } = await import("electron")
  const out = process.env.MAKO_HEALTH_SHOTS
  const base = process.env.MAKO_HEALTH_URL
  app.setPath("userData", join(out, "electron", "profile"))
  await app.whenReady()
  const window = new BrowserWindow({ width: 1440, height: 900, show: false, webPreferences: { contextIsolation: true, backgroundThrottling: false } })
  const page = window.webContents
  const evaluate = (code) => page.executeJavaScript(code)
  const pause = (ms) => new Promise((done) => setTimeout(done, ms))
  const until = async (code, what) => {
    const end = Date.now() + 20_000
    while (!(await evaluate(code))) {
      if (Date.now() > end) {
        await writeFile(join(out, "timed-out.png"), (await page.capturePage()).toPNG())
        throw new Error(`Timed out: ${what}`)
      }
      await pause(50)
    }
  }
  const box = (selector) => evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect(); if (!r) return undefined; const x = Math.max(0, Math.floor(r.x) - 12), y = Math.max(0, Math.floor(r.y) - 12); return { x, y, width: Math.min(Math.ceil(r.width) + 24, innerWidth - x), height: Math.min(Math.ceil(r.height) + 24, innerHeight - y) } })()`)
  const capture = async (name, selector) => {
    await evaluate("document.fonts.ready.then(() => true)")
    await pause(400)
    if (selector) await evaluate(`document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({ block: "center" }); true`)
    await pause(150)
    const rect = selector ? await box(selector) : undefined
    if (rect && (rect.width <= 0 || rect.height <= 0)) throw new Error(`${selector} isn't on screen: ${JSON.stringify(rect)}`)
    await writeFile(join(out, name), (await page.capturePage(rect)).toPNG())
  }
  // Scrolled to first: a transcript's turn off screen skips its layout, and reads as no text.
  const text = async (selector) => {
    await evaluate(`document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({ block: "center" }); true`)
    await pause(100)
    return evaluate(`document.querySelector(${JSON.stringify(selector)})?.innerText.replace(/\\s+/g, ' ').trim() ?? ''`)
  }
  const bordered = (selector) => evaluate(`[...document.querySelectorAll(${JSON.stringify(`${selector}, ${selector} *`)})].filter((n) => !n.matches('[data-event-line] *, [data-event-line]') && ['Top','Bottom','Left','Right'].some((side) => parseFloat(getComputedStyle(n)['border' + side + 'Width']) > 0)).length`)
  const routed = (record) => evaluate(`window.apexScene.routed(${JSON.stringify(record)})`)
  const prompt = (conversation, words, request) => evaluate(`window.apexScene.prompt(${JSON.stringify(conversation)}, ${JSON.stringify(words)}, ${JSON.stringify(request)})`)

  for (const theme of ["dark", "light"]) {
    nativeTheme.themeSource = theme
    window.setSize(1440, 900)
    await page.loadURL(`${base}?mock&app=apex&fins=overview&health&theme=${theme}`)
    await until("document.querySelectorAll('[data-thread-row]').length > 0", "the desk")
    await evaluate(`import('/src/state/prefs.ts').then(({ prefsStore }) => prefsStore.set({ theme: ${JSON.stringify(theme)} }))`)
    await evaluate(`import('/src/state/apexes.ts').then(({ loadApexes }) => loadApexes())`)

    // 1. The Apex's rail row: what it holds, owes and queues.
    await until("Boolean(document.querySelector('[data-apex-row] [data-apex-health]'))", "the row's counts")
    assert.equal(await text("[data-apex-row] [data-apex-health]"), "↘1 ↗1 2")
    assert.equal(await evaluate("document.querySelector('[data-apex-queued]').dataset.apexQueued"), "2")
    const tip = await evaluate("document.querySelector('[data-apex-health]').closest('[data-thread-row]').dataset.tip")
    assert.match(tip, /1 message from other Apexes wait for its next turn\nIt owes 1 answer\n2 Fins wait for room/, tip)
    await evaluate("document.querySelector('[data-apex-health]').closest('[data-thread-row]').setAttribute('data-shot', 'row'); true")
    await capture(`rail-health-${theme}.png`, "[data-shot=row]")

    // 2. Do this first on a working Fin's row, which reaches the host.
    await evaluate(`import('/src/state/acp.ts').then(({ acp }) => { acp.open(${JSON.stringify(APEX)}); return true })`)
    await until("Boolean(document.querySelector('.companion-panel [data-fin-action=first]'))", "Do this first on a Fin's row")
    await evaluate("const b = document.querySelector('.companion-panel [data-fin-action=first]'); b.closest('[data-fin-actions]').parentElement.setAttribute('data-shot', 'fin'); b.click(); true")
    await until("window.apexScene.firsts().length === 1", "the host heard it")
    await evaluate("document.querySelector('[data-shot=fin] [data-fin-actions]').style.opacity = '1'; true")
    await capture(`do-this-first-${theme}.png`, "[data-shot=fin]")

    // 3. The rail footer's menu: Pause all work, then Resume all with since when.
    await evaluate("document.querySelector('[data-rail-footer] button').click(); true")
    await until("Boolean(document.querySelector('[data-pause-all=running]'))", "Pause all in the menu")
    await evaluate("document.querySelector('[data-pause-all=running]').click(); true")
    await until("Boolean(document.querySelector('[data-pause-all=paused]'))", "Resume all after")
    assert.match(await text("[data-pause-all=paused]"), /^Resume all work paused/)
    await capture(`pause-all-menu-${theme}.png`, "[data-pause-all]")
    await evaluate("document.querySelector('[data-pause-all=paused]').click(); true")
    await until("Boolean(document.querySelector('[data-pause-all=running]'))", "running again")
    await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true")

    // 4. The phone's Apexes header: the same control.
    window.setSize(400, 860)
    await page.loadURL(`${base}scripts/phone-apex.html?app=apex&theme=${theme}`)
    await until("Boolean(document.querySelector('[data-apex-glance] [data-pause-all]'))", "Pause all in the phone's header")
    assert.equal(await evaluate("document.querySelector('[data-apex-glance] [data-pause-all]').getAttribute('aria-label')"), "Pause all work")
    await evaluate("document.querySelector('[data-apex-glance] [data-pause-all]').closest('div').setAttribute('data-shot', 'phone'); true")
    await capture(`phone-pause-all-${theme}.png`, "[data-shot=phone]")
  }
  console.log("PASS: the rail row's counts and tip, Do this first, Pause all and Resume all in the menu, and on the phone")
  const { app: done } = await import("electron")
  done.exit(0)
}
