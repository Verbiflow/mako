import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { testScratch } from "./lib/test-scratch.mjs"

/**
 * A covered desk window says so (`electron/window-cover-electron.ts`, through `mako-sleep-watch --covered`), in the case
 * macOS's own occlusion misses: a window wholly under another of exactly its size, as a maximized desk is under a
 * maximized editor. A window shown without focus, then covered by another app's window of its own bounds, hears
 * covered within a few seconds while Chromium still calls its page visible; uncovered, it hears so; and with the helper
 * gone it hears `null`, which hands its page back to the unattended stand-in. The windows are on screen at the
 * floating level, above the person's own, for about fifteen seconds. macOS only.
 */

if (process.versions.electron && process.env.MAKO_COVER_TEST_COVER) {
  // Another app's window over the check's, of exactly its bounds.
  const { app, BrowserWindow } = await import("electron")
  app.dock?.hide()
  // Not awaited at the top: an Electron main module that awaits its own ready never gets it.
  void app.whenReady().then(() => {
    const [x, y, width, height] = process.env.MAKO_COVER_TEST_COVER.split(",").map(Number)
    const cover = new BrowserWindow({ x, y, width, height, show: false, backgroundColor: "#808080" })
    cover.setAlwaysOnTop(true, "floating")
    cover.showInactive()
    cover.moveTop()
  })
} else if (process.versions.electron) {
  void check().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else if (process.platform !== "darwin") {
  console.log("The window cover check runs on macOS only.")
} else {
  const root = testScratch("mako-window-cover-")
  const helper = join(root, "mako-sleep-watch")
  execFileSync(process.execPath, [resolve("scripts/build-sleep-watch.mjs"), "--require", "--output", helper], { stdio: "inherit" })
  const { build } = await import("esbuild")
  const module = join(root, "window-cover.mjs")
  await build({ entryPoints: [resolve("electron/window-cover-electron.ts")], bundle: true, platform: "node", format: "esm", external: ["electron"], outfile: module, logLevel: "warning" })
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-window-cover-check", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_COVER_TEST: JSON.stringify({ root, helper, module }) }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
  process.exitCode = await new Promise((done, fail) => {
    child.once("error", fail)
    child.once("exit", (code) => done(code ?? 1))
  })
}

async function check() {
  const { app, BrowserWindow } = await import("electron")
  const { root, helper, module } = JSON.parse(process.env.MAKO_COVER_TEST)
  app.setPath("userData", join(root, "profile"))
  app.dock?.hide()
  app.on("window-all-closed", () => undefined)
  setTimeout(() => {
    console.error("The window cover check ran past 60 s")
    app.exit(1)
  }, 60_000)
  await app.whenReady()
  const { WindowCovers } = await import(pathToFileURL(module).href)
  const heard = []
  const covers = new WindowCovers({ helper, send: (_window, covered) => heard.push(covered) })
  // Above the person's own windows, so only the cover can cover it.
  const window = new BrowserWindow({ x: 120, y: 120, width: 640, height: 420, show: false, backgroundColor: "#202020" })
  window.setAlwaysOnTop(true, "floating")
  await window.loadURL("data:text/html,<body>covered?</body>")
  covers.track(window)
  window.showInactive()
  const until = async (what, test, ms = 6_000) => {
    const deadline = Date.now() + ms
    while (!test()) {
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}; heard ${JSON.stringify(heard)}`)
      await new Promise((done) => setTimeout(done, 50))
    }
  }
  await until("the window to hear it isn't covered", () => heard.includes(false))
  await new Promise((done) => setTimeout(done, 2_500))
  assert.ok(!heard.includes(true), `shown in front, it isn't covered: ${JSON.stringify(heard)}`)
  console.log("PASS: a window shown without focus, in front, isn't covered")

  const bounds = window.getBounds()
  const env = { ...process.env, MAKO_COVER_TEST_COVER: [bounds.x, bounds.y, bounds.width, bounds.height].join(",") }
  const other = spawn(process.execPath, [root], { env, stdio: "ignore" })
  await until("covered", () => heard.at(-1) === true)
  const page = await window.webContents.executeJavaScript("document.visibilityState")
  console.log(`PASS: under another app's window of its own size it hears covered (Chromium calls the page ${page})`)

  other.kill()
  await until("uncovered", () => heard.at(-1) === false)
  console.log("PASS: uncovered, it hears so")

  covers.dispose()
  // A helper that goes on its own hands every window back to its stand-in.
  const broken = join(root, "gone-helper")
  await writeFile(broken, "#!/bin/sh\nexit 1\n", { mode: 0o755 })
  const lost = []
  const gone = new WindowCovers({ helper: broken, send: (_window, covered) => lost.push(covered) })
  gone.track(window)
  await until("the stand-in handed back", () => lost.at(-1) === null)
  console.log("PASS: with its helper gone, a window hears null and keeps the stand-in")
  window.destroy()
  console.log("Every desk window hears when it's wholly covered, and when it isn't.")
  app.exit(0)
}
