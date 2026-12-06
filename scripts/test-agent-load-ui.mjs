import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { testScratch } from "./lib/test-scratch.mjs"
import { capturedPage, navigate } from "./lib/test-window.mjs"

// The composer's "What this agent loads" on the mock desk (scripts/live-workflow.html): from the + menu, Mako's own
// words, the person's rules for this folder, the skills and the MCP servers the composer's harness reaches, each with
// its size where Mako knows it, and Back to the menu. Screenshots, light and dark, go to MAKO_LOAD_SHOTS when it names a folder.
if (process.versions.electron) {
  const { app } = await import("electron")
  void check().then(() => app.exit(0)).catch((error) => {
    console.error(error)
    app.exit(1)
  })
} else {
  const { createServer } = await import("vite")
  const root = testScratch("mako-agent-load-ui-", { given: process.env.MAKO_LOAD_SHOTS })
  const server = await createServer({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false } })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-agent-load-check", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_LOAD_ROOT: root, MAKO_LOAD_URL: server.resolvedUrls.local[0] }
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
  console.log(`Agent load screenshots: ${root}`)
}

async function check() {
  const { app, BrowserWindow, nativeTheme } = await import("electron")
  const root = process.env.MAKO_LOAD_ROOT
  app.setPath("userData", join(root, "profile"))
  await app.whenReady()
  const watchdog = setTimeout(() => app.exit(1), 120_000)
  const window = new BrowserWindow({ width: 1280, height: 860, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  const page = window.webContents
  page.debugger.attach("1.3")
  const evaluate = (code) => page.executeJavaScript(code)
  const until = async (code) => {
    const deadline = Date.now() + 20_000
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) throw new Error(`Timed out: ${code}`)
      await new Promise((done) => setTimeout(done, 40))
    }
  }
  const click = async (selector) => {
    await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
    const point = await evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2} })()`)
    for (const type of ["mousePressed", "mouseReleased"]) await page.debugger.sendCommand("Input.dispatchMouseEvent", { type, button: "left", clickCount: 1, ...point })
  }
  const capture = async (name) => {
    await new Promise((done) => setTimeout(done, 350))
    await writeFile(join(root, name), (await capturedPage(page)).toPNG())
  }
  try {
    for (const theme of ["dark", "light"]) {
      nativeTheme.themeSource = theme
      await navigate(window, new URL(`scripts/live-workflow.html?theme=${theme}`, process.env.MAKO_LOAD_URL).href)
      await until("Boolean(document.querySelector('.composer-input')) && !document.querySelector('.composer-input').readOnly")
      await click('button[aria-label="Add to message"]')
      await until(`Boolean(document.querySelector('[data-add="load"]'))`)
      await click('[data-add="load"]')
      await until("document.querySelectorAll('[data-agent-load] [data-load-group]').length >= 3")
      const groups = await evaluate(`[...document.querySelectorAll('[data-agent-load] [data-load-group]')].map((group) => ({ title: group.dataset.loadGroup, rows: [...group.querySelectorAll('li')].map((row) => row.textContent) }))`)
      const titles = groups.map((group) => group.title)
      assert.equal(titles[0], "Mako", "Mako's own words lead")
      assert.ok(groups[0].rows.some((row) => /^Primer.*~[\d.]+K?$/i.test(row)) && groups[0].rows.some((row) => row.startsWith("Mako's tools")), JSON.stringify(groups[0]))
      for (const title of ["Skills", "MCP servers"]) assert.ok(titles.includes(title), `${title} are listed: ${titles.join(", ")}`)
      assert.match(await evaluate("document.querySelector('[data-agent-load]').textContent"), /What .+ loads~[\d.]+K? tokens/i)
      await capture(`agent-load-${theme}.png`)
      await click('[data-agent-load] button[aria-label="Back"]')
      await until(`Boolean(document.querySelector('[data-add="load"]')) && !document.querySelector('[data-agent-load]')`)
      await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
    }
    console.log("Agent load: the + menu says what this agent loads, Mako's words first, rules, skills and servers with sizes, and Back returns")
  } finally {
    clearTimeout(watchdog)
  }
}
