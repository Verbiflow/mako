import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

// A Thread that leads Fins but isn't a deliberate Apex, on the mock bridge: it keeps a plan and rules from its first
// Fin, so its Overview shows its Plan as a deliberate Apex's does, and offers nothing to promote it for. Light and
// dark, into <out>.
//
//   node scripts/test-led-apex-notes-ui.mjs <out> [--port 20041]
if (process.versions.electron) {
  void shoot().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const args = process.argv.slice(2)
  const out = resolve(args.find((arg) => !arg.startsWith("--") && args[args.indexOf(arg) - 1] !== "--port") ?? "led-apex-notes-ui")
  const port = Number(args[args.indexOf("--port") + 1]) || 20041
  const { createServer } = await import("vite")
  const { default: electronPath } = await import("electron")
  await mkdir(join(out, "electron"), { recursive: true })
  const server = await createServer({ server: { host: "127.0.0.1", port, strictPort: true, watch: null } })
  await server.listen()
  await writeFile(join(out, "electron", "package.json"), JSON.stringify({ name: "mako-led-apex-notes-ui", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_LED_SHOTS: out, MAKO_LED_URL: `http://127.0.0.1:${port}/` }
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
  console.log(`Led Apex screenshots: ${out}`)
}

const APEX = "1ead1ead-2000-4000-8000-000000001ead"

async function shoot() {
  const { app, BrowserWindow, nativeTheme } = await import("electron")
  const out = process.env.MAKO_LED_SHOTS
  const base = process.env.MAKO_LED_URL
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
    await page.loadURL(`${base}?mock&app=apex&apexes=none&fins=overview&theme=${theme}`)
    await until("document.querySelectorAll('[data-thread-row]').length > 0", "the desk")
    await evaluate(`import('/src/state/acp.ts').then(({ acp }) => { acp.open(${JSON.stringify(APEX)}); return true })`)
    await evaluate(`import('/src/state/prefs.ts').then(({ prefsStore }) => prefsStore.set({ theme: ${JSON.stringify(theme)} }))`)
    await until("Boolean(document.querySelector('.companion-panel [data-apex-fins]'))", "the Overview")
    await until("Boolean(document.querySelector('.companion-panel [data-plan-empty]'))", "a led Thread's plan in its Overview")
    assert.equal(await evaluate("document.querySelector('.companion-panel [data-apex-fins]').hasAttribute('data-deliberate-apex')"), false, "a Thread that leads Fins, not a deliberate Apex")
    assert.match(await text(".companion-panel [data-plan-empty]"), /writes its plan as it works: what's on now, what waits on you, what's decided\.$/)
    assert.equal(await evaluate("Boolean(document.querySelector('[data-apex-keep-notes]'))"), false, "nothing to promote it for: it keeps them already")
    await evaluate("document.querySelector('.companion-panel [data-plan-empty]').parentElement.setAttribute('data-shot', ''); true")
    await capture(`led-apex-plan-${theme}.png`, ".companion-panel [data-shot]")

  }
  console.log("PASS: a Thread that leads Fins shows its plan in its Overview, as an Apex does, with nothing to promote it for")
  const { app: done } = await import("electron")
  done.exit(0)
}
