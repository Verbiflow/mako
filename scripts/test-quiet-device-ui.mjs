import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { literal } from "./lib/page-code.mjs"
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, capturedPage, navigate, withMotion } from "./lib/test-window.mjs"

/**
 * A Thread whose device is quiet, in the web app (`phone-apex.html`, `web-desk.html`): what the device is and the one
 * thing that brings it back, said once, by the composer, from what the device said as it went (`QuietDevice.why`):
 *
 * - On a phone, over the composer's words (`QuietDeviceLine`), whether the Thread is read from the copy its Mac keeps
 *   in the account or there's no copy and only its waiting messages show: "Studio is asleep" and "Wake Studio: press a
 *   key or open its lid. Mako reconnects by itself.", "Mako is closed on Studio" and "Open Mako on Studio.", and so on.
 *   No card or strip says it again. The Mac back, the line goes by itself.
 * - In a laptop's browser, the desk's own notice over its composer (`useCopyNotice`), in the same words.
 *
 * Screenshots, dark and light, go to the printed directory, or to the directory given as the first argument.
 */
if (process.versions.electron) {
  const { app } = await import("electron")
  void check().then(() => app.exit(0)).catch((error) => {
    console.error(error)
    app.exit(1)
  })
} else {
  const { uiVite } = await import("./lib/ui-vite.mjs")
  const root = testScratch("mako-quiet-device-ui-")
  const evidence = process.argv[2] ? resolve(process.argv[2]) : root
  await mkdir(evidence, { recursive: true })
  const server = await uiVite({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false } })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-quiet-device-check", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_QUIET_ROOT: root, MAKO_QUIET_EVIDENCE: evidence, MAKO_QUIET_URL: server.resolvedUrls.local[0] }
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
  console.log(`Quiet device UI evidence: ${evidence}`)
}

/** The mock Apex's Thread (`mock-apex-thread.ts`), and a plain Thread on the same Mac (`phone-apex-check.tsx`). */
const APEX_THREAD = "1ead1ead-0000-4000-8000-000000001ead"
const PLAIN_THREAD = "00000000-0000-4000-8000-0000000000b1"

/** What each stage says, by what the Mac said as it went; none: it dropped without a word. */
const STAGES = [
  ["sleep", "Studio is asleep", "Wake Studio: press a key or open its lid. Mako reconnects by itself."],
  ["quit", "Mako is closed on Studio", "Open Mako on Studio."],
  ["sign-out", "Studio is signed out of Mako", "Sign in to Mako on Studio with this account."],
  ["", "Studio is asleep or offline", "Wake Studio or check its network; Mako reconnects by itself."],
]

async function check() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_QUIET_ROOT
  const evidence = process.env.MAKO_QUIET_EVIDENCE
  const base = process.env.MAKO_QUIET_URL
  app.setPath("userData", join(root, "profile"))
  withMotion(app)
  await app.whenReady()
  const watchdog = setTimeout(() => {
    console.error("Quiet device UI verification exceeded its 240-second limit")
    app.exit(1)
  }, 240_000)
  const window = new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  atSize(window, 390, 844)
  const page = window.webContents
  await window.loadURL("about:blank")
  page.debugger.attach("1.3")
  const pointer = (touch) => page.debugger.sendCommand("Emulation.setTouchEmulationEnabled", { enabled: touch, maxTouchPoints: touch ? 5 : 1 })
  page.on("console-message", (details) => {
    if (details.level === "error" && !/flushSync was called from inside a lifecycle method/.test(details.message)) console.error(`[ui] ${details.message}`)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))
  const settle = async () => {
    await evaluate("document.fonts.ready.then(() => true)")
    await evaluate(`Promise.all(document.getAnimations().filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {}))).then(() => true)`)
    await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))")
  }
  const capture = async (name) => {
    await settle()
    await writeFile(join(evidence, `${name}.png`), (await capturedPage(page)).toPNG())
  }
  const theme = (next) => evaluate(`import('/src/web-client/theme.ts').then(({ applyTheme }) => (applyTheme(${literal(next)}), true))`)
  const both = async (name) => {
    await theme("dark")
    await capture(`${name}-dark`)
    await theme("light")
    await capture(`${name}-light`)
    await theme("dark")
  }
  const until = async (code, label = code) => {
    const deadline = Date.now() + 20_000
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) {
        await capture("failure")
        throw new Error(`UI condition timed out: ${label}`)
      }
      await wait(30)
    }
  }
  const visible = `(selector) => [...document.querySelectorAll(selector)].filter((node) => node.getClientRects().length > 0)`
  /** The quiet line over the composer: its title, its fix, how many there are, and whether anything else says it. */
  const quietSaid = () =>
    evaluate(`(() => {
      const shown = (${visible})('[data-quiet-device]')
      const line = shown[0]
      const words = document.body.innerText
      return {
        lines: shown.length,
        title: line?.querySelector('[data-quiet-title]')?.textContent ?? null,
        fix: line?.querySelector('[data-quiet-fix]')?.textContent ?? null,
        inComposer: Boolean(line?.closest('form')),
        others: (${visible})('[data-diagnosis], [data-quiet-strip], [data-apex-last-known]').length,
        fixes: words.split(line?.querySelector('[data-quiet-fix]')?.textContent ?? '\\u0000').length - 1,
      }
    })()`)

  const phone = (query) => navigate(window, `${new URL("scripts/phone-apex.html", base).href}?app=apex&listed=off&theme=dark&${query}`)
  await pointer(true)

  // Read from the copy its Mac keeps: each stage over the composer, said once.
  for (const [why, title, fix] of STAGES) {
    const where = `the Apex read from its copy, ${why || "dropped"}`
    await phone(`open=${APEX_THREAD}${why ? `&why=${why}` : ""}`)
    await until(`Boolean(document.querySelector('[data-quiet-device]'))`, `${where}: the quiet line`)
    const said = await quietSaid()
    assert.deepEqual(said, { lines: 1, title, fix, inComposer: true, others: 0, fixes: 1 }, `${where}: ${JSON.stringify(said)}`)
    assert.ok(await evaluate(`document.querySelector('[data-quiet-device]').innerText.includes('seen 25m ago')`), `${where}: since when`)
    if (why === "sleep") await both("phone-copy-asleep")
    if (why === "quit") await both("phone-copy-closed")
  }
  // The Mac back: the line goes by itself, with the moon.
  await phone(`open=${APEX_THREAD}&why=sleep`)
  await until(`Boolean(document.querySelector('[data-quiet-device]'))`, "the quiet line before the Mac is back")
  await evaluate("window.phoneApex.back(), true")
  await until(`!document.querySelector('[data-quiet-device]') && !document.querySelector('[data-place="quiet"]')`, "the Mac back: the line and the moon gone")
  console.log("Phone, read from the copy: each stage and its fix over the composer, once; gone once the Mac is back")

  // No copy in the account: only its waiting messages, and the same line over the composer.
  for (const [why, title, fix] of STAGES) {
    const where = `a Thread with no copy, ${why || "dropped"}`
    await phone(`copy=none&open=${PLAIN_THREAD}${why ? `&why=${why}` : ""}`)
    await until(`Boolean(document.querySelector('[data-quiet-session] [data-quiet-device]'))`, `${where}: the quiet line`)
    const said = await quietSaid()
    assert.deepEqual(said, { lines: 1, title, fix, inComposer: true, others: 0, fixes: 1 }, `${where}: ${JSON.stringify(said)}`)
    assert.equal(await evaluate(`document.querySelector('[data-quiet-session] textarea').getAttribute('placeholder')`), "Message for when Studio is back")
    if (why === "sleep") await both("phone-no-copy-asleep")
    if (why === "sign-out") await both("phone-no-copy-signed-out")
  }
  console.log("Phone, no copy: each stage and its fix over the composer of its waiting messages, once")

  // A laptop's browser: the desk's own notice over its composer, in the same words.
  await pointer(false)
  window.setContentSize(1280, 800)
  for (const [why, title, fix] of STAGES) {
    const where = `a laptop, ${why || "dropped"}`
    await navigate(window, `${new URL("scripts/web-desk.html", base).href}?app=apex&thread=apex&listed=off&theme=dark${why ? `&why=${why}` : ""}`)
    await until(`Boolean(document.querySelector('[data-copy-notice]'))`, `${where}: the notice`)
    const notice = await evaluate(`(${visible})('[data-copy-notice]').map((node) => node.innerText)`)
    assert.equal(notice.length, 1, `${where}: one notice`)
    assert.ok(notice[0].startsWith(title), `${where}: ${notice[0]}`)
    assert.ok(notice[0].includes(fix), `${where}: its fix on the line itself: ${notice[0]}`)
    if (why === "sleep") await both("laptop-copy-asleep")
  }
  console.log("Laptop: the desk's notice over its composer, each stage and its fix")
  clearTimeout(watchdog)
}
