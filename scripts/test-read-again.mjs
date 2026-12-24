import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, capturedPage, navigate, wheelUntil, withMotion } from "./lib/test-window.mjs"

/**
 * What a desk was refused while its host read the account's list again after it missed an update (a repair), and
 * couldn't confirm the conversation yet, it asks again by itself once the host says the repair completed (`live-listed`
 * with `ownerBack`, `readAgain`): the person presses nothing and scrolls nowhere.
 *
 * - A chart in one of another device's Threads (`?app=away-device&repairing`): refused saying why, then drawn.
 * - An earlier page of a long Thread (`?app=long-thread&repairing`): reaching the top asks for it and is refused, then
 *   it's read in with the reader still where they were.
 *
 * Screenshots go to the printed directory, or to the directory given as the first argument.
 */
if (process.versions.electron) {
  const { app } = await import("electron")
  void check().then(() => app.exit(0)).catch((error) => {
    console.error(error)
    app.exit(1)
  })
} else {
  const { uiVite } = await import("./lib/ui-vite.mjs")
  const root = testScratch("mako-read-again-")
  const evidence = process.argv[2] ? resolve(process.argv[2]) : root
  await mkdir(evidence, { recursive: true })
  const server = await uiVite({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false } })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-read-again-check", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_READ_AGAIN_ROOT: root, MAKO_READ_AGAIN_EVIDENCE: evidence, MAKO_READ_AGAIN_URL: server.resolvedUrls.local[0] }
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
  console.log(`Read again evidence: ${evidence}`)
}

async function check() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_READ_AGAIN_ROOT
  const evidence = process.env.MAKO_READ_AGAIN_EVIDENCE
  const base = process.env.MAKO_READ_AGAIN_URL
  app.setPath("userData", join(root, "profile"))
  withMotion(app)
  await app.whenReady()
  const watchdog = setTimeout(() => {
    console.error("Read again verification exceeded its 120-second limit")
    app.exit(1)
  }, 120_000)
  const window = new BrowserWindow({ width: 1280, height: 800, useContentSize: true, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  atSize(window, 1280, 800)
  const page = window.webContents
  page.on("console-message", (details) => {
    if (details.level === "error" && !/flushSync was called from inside a lifecycle method/.test(details.message)) console.error(`[ui] ${details.message}`)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))
  const capture = async (name) => {
    await evaluate("document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))")
    await writeFile(join(evidence, `${name}.png`), (await capturedPage(page)).toPNG())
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
  const words = "[...document.querySelectorAll('[data-live-conversation]')].map((node) => node.innerText).join('\\n')"
  const refusal = /couldn.t read the account.s Threads again/

  // A chart in one of the Studio's Threads, in the call that read it among the turn's reads.
  await navigate(window, `${base}?mock&cloud=signed-in&app=away-device&repairing&theme=dark`)
  await until(`Boolean(document.querySelector('[data-thread-row][data-conversation-id="a7a70000-0000-4000-8000-0000000000a3"]'))`, "the Studio's Thread in the rail")
  await evaluate(`document.querySelector('[data-thread-row][data-conversation-id="a7a70000-0000-4000-8000-0000000000a3"]').click(), true`)
  const button = (text) => `[...document.querySelectorAll('[data-live-conversation] button')].find((node) => node.innerText.includes(${JSON.stringify(text)}))`
  await until(`Boolean(${button("Read a file")})`, "the turn's reads")
  await evaluate(`${button("Read a file")}.click(), true`)
  await until(`Boolean(${button("checkout-latency.png")})`, "the call that read the chart")
  await evaluate(`${button("checkout-latency.png")}.click(), true`)
  const drawn = `Boolean(document.querySelector('[data-live-conversation] img[src^="data:image/png"]'))`
  await until(`${refusal}.test(${words})`, "the chart refused while the listing is repaired")
  // The row enters with motion: the screenshot waits for it to settle.
  await wait(1_000)
  await capture("chart-refused-during-repair")
  assert.equal(await evaluate(drawn), false, "not drawn while refused")
  await evaluate("window.awayScene.repaired(), true")
  await until(drawn, "the chart drawn once the repair completed")
  await capture("chart-after-repair")
  assert.doesNotMatch(await evaluate(words), refusal, "no refusal left")
  console.log("A chart refused while the listing was repaired draws by itself once the repair completes")

  // An earlier page of a long Thread, asked for as the reader reaches the top.
  const long = "10a90000-0001-4000-8000-0000000010a9"
  await navigate(window, `${base}?mock&app=long-thread&questions=200&repairing&theme=dark`)
  // Opened as its row opens it: the rail holds many Threads above it.
  await until(`import('/src/state/acp-state.ts').then(({ acpStore }) => Boolean(acpStore.get().conversations[${JSON.stringify(long)}]))`, "the long Thread listed")
  await evaluate(`import('/src/state/acp.ts').then(({ acp }) => (acp.open(${JSON.stringify(long)}), true))`)
  const held = `import('/src/state/acp-state.ts').then(({ acpStore }) => { const held = acpStore.get().conversations[${JSON.stringify(long)}]; return (held?.blocks?.length ?? 0) + (held?.base?.entries.length ?? 0) })`
  await until(`${held}.then((count) => count > 0)`, "the long Thread's newest page")
  // Count what the desk asks of the host for earlier pages.
  await evaluate(`(() => { const read = window.mako.liveRead; window.__earlier = 0; window.mako.liveRead = (id, input) => { if (input?.kind === "earlier") window.__earlier++; return read(id, input) }; return true })()`)
  const before = await evaluate(held)
  await wheelUntil(window, "document.querySelector('[data-transcript-viewport]')", "window.__earlier > 0", { timeout: 20_000 })
  await wait(1_500)
  const asked = await evaluate("window.__earlier")
  assert.equal(await evaluate(held), before, "the earlier page refused while the listing is repaired")
  await capture("earlier-refused-during-repair")
  await evaluate("window.longScene.repaired(), true")
  await until(`${held}.then((count) => count > ${before})`, "the earlier page read in once the repair completed")
  await wait(1_000)
  await capture("earlier-after-repair")
  const again = (await evaluate("window.__earlier")) - asked
  assert.ok(again >= 1 && again <= 2, `asked again once the repair completed, not in a loop (${again})`)
  console.log(`An earlier page refused while the listing was repaired is read in by itself once the repair completes (${again} more ask)`)
  clearTimeout(watchdog)
}
