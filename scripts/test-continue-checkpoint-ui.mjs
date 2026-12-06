import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, capturedPage, navigate, withMotion } from "./lib/test-window.mjs"

/**
 * Continue in the cloud from a Mac's cloud checkpoint, as the desk confirms it (`continueFromWords`), against the
 * production composer and confirmation on the fixture page (`scripts/continue-mac.html`): the checkpoint's age
 * against when the Mac went quiet and what it holds; a turn that ran, going on uncertain; an older one, what changed
 * after it and the files that stayed; and, with none, the branch as pushed. Screenshots of each, dark and light, stay in
 * the printed directory (or `--out`).
 *
 *   node scripts/test-continue-checkpoint-ui.mjs [--out <dir>]
 */

if (process.versions.electron) {
  void checkWindow().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const args = process.argv.slice(2)
  const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
  const { uiVite } = await import("./lib/ui-vite.mjs")
  const root = testScratch("mako-continue-checkpoint-ui-")
  const out = option("--out") ? resolve(option("--out")) : root
  await mkdir(out, { recursive: true })
  const server = await uiVite({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0 } })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-continue-checkpoint-check", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_UI_TEST_ROOT: root, MAKO_UI_TEST_OUT: out, MAKO_UI_TEST_URL: server.resolvedUrls.local[0] }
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
  if (!process.exitCode) console.log(`Screenshots: ${out}`)
}

async function checkWindow() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_UI_TEST_ROOT
  const out = process.env.MAKO_UI_TEST_OUT
  const base = process.env.MAKO_UI_TEST_URL
  app.setPath("userData", join(root, "profile"))
  withMotion(app)
  await app.whenReady()
  const window = new BrowserWindow({ width: 1100, height: 820, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  atSize(window, 1100, 820)
  const page = window.webContents
  page.debugger.attach("1.3")
  const watchdog = setTimeout(() => {
    console.error("Continue checkpoint UI verification exceeded its 90-second limit")
    app.exit(1)
  }, 90_000)
  page.on("console-message", (details) => {
    if (details.level === "error") console.error(`[ui] ${details.message}`)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const until = async (code, label = code) => {
    const deadline = Date.now() + 15_000
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) {
        await writeFile(join(out, "failure.png"), (await capturedPage(page)).toPNG())
        throw new Error(`UI condition timed out: ${label}`)
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 30))
    }
  }
  const settle = async () => {
    await evaluate("document.fonts.ready.then(() => true)")
    await evaluate(`Promise.all(document.getAnimations().filter(animation => animation.effect?.getComputedTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {}))).then(() => true)`)
    await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))")
  }
  const click = async (code) => {
    const at = await evaluate(`(() => { const node = ${code}; if (!node) throw new Error('Missing target'); const r = node.getBoundingClientRect(); return {x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2)} })()`)
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", ...at })
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, ...at })
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...at })
  }
  const dialog = () => evaluate(`document.querySelector('[data-confirm-dialog]')?.innerText.replace(/\\s+/g, ' ').trim() ?? ''`)
  /** The confirmation for a scene, opened from the composer's offer, in both themes; answers its words. */
  const confirmation = async (checkpoint) => {
    let words = ""
    for (const theme of ["dark", "light"]) {
      await navigate(window, `${base}scripts/continue-mac.html?scene=offer&theme=${theme}${checkpoint ? `&checkpoint=${checkpoint}` : ""}`)
      await until(`[...document.querySelectorAll('button')].some((button) => button.textContent.trim() === 'Continue')`, "the offer")
      await click(`[...document.querySelectorAll('button')].find((button) => button.textContent.trim() === 'Continue')`)
      await until(`document.querySelector('[data-confirm-dialog]') !== null`, "the confirmation")
      await settle()
      words = await dialog()
      const rect = await evaluate(`(() => { const r = document.querySelector('[data-confirm-dialog]').getBoundingClientRect(); const pad = 24; return { x: Math.max(0, Math.floor(r.left - pad)), y: Math.max(0, Math.floor(r.top - pad)), width: Math.ceil(r.width + 2 * pad), height: Math.ceil(r.height + 2 * pad) } })()`)
      await writeFile(join(out, `continue-${checkpoint ?? "pushed"}-${theme}.png`), (await capturedPage(page, rect)).toPNG())
    }
    return words
  }

  const fresh = await confirmation("fresh")
  assert.match(fresh, /From its checkpoint 40 s before Studio went quiet: 3 changed files and 2 commits not pushed\./, fresh)
  assert.match(fresh, /Checkpoint \d+ min old/, "the branch row says how old the checkpoint is")
  assert.doesNotMatch(fresh, /weren't pushed stay there/, "nothing says the unpushed work stays behind")

  const working = await confirmation("working")
  assert.match(working, /It was working when Studio went quiet\. It goes on from its checkpoint 8 s before that, and its agent checks the last step, which may not have finished\./, working)

  const older = await confirmation("older")
  assert.match(older, /From its checkpoint 12 min before Studio went quiet: 1 changed file and 4 commits not pushed\./, older)
  assert.match(older, /What changed on Studio after that stays there, and is kept when it's back\./)
  assert.match(older, /2 files stay on Studio: named like a secret, over 8 MB\./)

  const pushed = await confirmation(undefined)
  assert.match(pushed, /As pushed to GitHub\. Changes on Studio that weren't pushed stay there\./, "with none, the branch as pushed, as before")

  clearTimeout(watchdog)
  console.log("Continue from a checkpoint: its age, what it holds, a running turn, what stayed, and none")
  app.exit(0)
}
