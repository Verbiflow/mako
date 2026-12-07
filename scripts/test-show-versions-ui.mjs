import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { testScratch } from "./lib/test-scratch.mjs"
import { navigate, wheelIntoView } from "./lib/test-window.mjs"

// What `show` showed under one name, three times, as the transcript draws it (src/dev/media-shelf-check.tsx, scene
// `versions`): each card says its name and version, the earlier ones say the newest is newer, and that jumps to it.
if (process.versions.electron) {
  const { app } = await import("electron")
  void checkVersions().then(() => app.exit(0)).catch((error) => {
    console.error(error)
    app.exit(1)
  })
} else {
  const { createServer } = await import("vite")
  const root = testScratch("mako-show-versions-ui-")
  const server = await createServer({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false } })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-show-versions-check", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_VERSIONS_ROOT: root, MAKO_VERSIONS_URL: server.resolvedUrls.local[0] }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((done, fail) => {
      child.once("error", fail)
      child.once("exit", (code) => done(code ?? 1))
    })
  } finally {
    await server.close()
  }
}

async function checkVersions() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_VERSIONS_ROOT
  app.setPath("userData", join(root, "profile"))
  await app.whenReady()
  const watchdog = setTimeout(() => app.exit(1), 120_000)
  const window = new BrowserWindow({ width: 900, height: 700, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  const page = window.webContents
  page.debugger.attach("1.3")
  const until = async (code) => {
    const deadline = Date.now() + 15_000
    while (!(await page.executeJavaScript(code))) {
      if (Date.now() > deadline) throw new Error(`Timed out: ${code}`)
      await new Promise((done) => setTimeout(done, 50))
    }
  }
  try {
    await navigate(window, new URL("scripts/media-shelf-browser.html?scene=versions", process.env.MAKO_VERSIONS_URL).href)
    await until("document.querySelectorAll('[data-shown-version]').length === 3")
    const lines = await page.executeJavaScript(`[...document.querySelectorAll('[data-shown-version]')].map((line) => ({ version: line.dataset.shownVersion, newer: line.querySelector('[data-shown-newer]')?.textContent ?? null, text: line.textContent }))`)
    assert.deepEqual(lines.map((line) => line.version), ["Signups report@1", "Signups report@2", "Signups report@3"])
    assert.deepEqual(lines.map((line) => line.newer), ["v3 is newer", "v3 is newer", null], "the earlier versions link the newest; the newest links nothing")
    assert.match(lines[0].text, /^Signups report· v1/)
    // Under its card, inside the shown group: it reads as part of what was shown.
    assert.ok(await page.executeJavaScript(`[...document.querySelectorAll('[data-shown-version]')].every((line) => line.closest('[data-turn-media="shown"]'))`))
    // The first card's link brings the newest into view.
    const viewport = "document.querySelector('[data-transcript-viewport]')"
    // Brought into view with the wheel, as a reader brings it: moved by script, the transcript would still follow its
    // end, and go back there from under the press at its next change.
    await wheelIntoView(page, `document.querySelector('[data-shown-version="Signups report@1"] [data-shown-newer]')`)
    const point = await page.executeJavaScript(`(() => { const button = document.querySelector('[data-shown-version="Signups report@1"] [data-shown-newer]'); const box = button.getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 } })()`)
    for (const type of ["mousePressed", "mouseReleased"]) await page.debugger.sendCommand("Input.dispatchMouseEvent", { type, button: "left", clickCount: 1, ...point })
    await until(`(() => { const card = document.querySelector('[data-shown-version="Signups report@3"]'); const pane = ${viewport}.getBoundingClientRect(); const box = card?.closest('[data-exchange]')?.getBoundingClientRect(); return Boolean(box) && box.top >= pane.top - 1 && box.top < pane.bottom })()`)
    console.log("Show versions: each card says its name and version, the earlier link the newest, and the link brings it into view")
  } finally {
    clearTimeout(watchdog)
  }
}
