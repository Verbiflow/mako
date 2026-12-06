import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { testScratch } from "./lib/test-scratch.mjs"
import { capturedPage, navigate } from "./lib/test-window.mjs"

// A message to a Thread whose folder is gone, on the mock desk (`?mock`), whose start finds it gone
// as the host's does: the message waits in the queue, unsent, under one line above the composer that says what's gone
// and offers the one thing that brings it back. A disk that isn't connected offers nothing to press; a worktree Mako
// couldn't make offers Remake worktree; a folder that moved offers Choose folder, and a worktree whose project moved
// too. Pressing it sends what waited. Screenshots, light and dark, go to MAKO_FOLDER_SHOTS when it names a folder.
if (process.versions.electron) {
  const { app } = await import("electron")
  void check().then(() => app.exit(0)).catch((error) => {
    console.error(error)
    app.exit(1)
  })
} else {
  const { createServer } = await import("vite")
  const root = testScratch("mako-folder-hold-ui-", { given: process.env.MAKO_FOLDER_SHOTS })
  const server = await createServer({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false } })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-folder-hold-check", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_FOLDER_ROOT: root, MAKO_FOLDER_URL: server.resolvedUrls.local[0] }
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
  console.log(`Folder hold screenshots: ${root}`)
}

async function check() {
  const { app, BrowserWindow, nativeTheme } = await import("electron")
  const root = process.env.MAKO_FOLDER_ROOT
  app.setPath("userData", join(root, "profile"))
  await app.whenReady()
  const watchdog = setTimeout(() => app.exit(1), 150_000)
  const window = new BrowserWindow({ width: 1280, height: 860, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  const page = window.webContents
  page.debugger.attach("1.3")
  const evaluate = (code) => page.executeJavaScript(code)
  const until = async (code, what = code, ms = 20_000) => {
    const deadline = Date.now() + ms
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) throw new Error(`Timed out: ${what}`)
      await new Promise((done) => setTimeout(done, 40))
    }
  }
  /** The line's button that says `label`, pressed by trusted input. */
  const press = async (label) => {
    await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
    const point = await evaluate(`(() => { const r = [...document.querySelectorAll('[data-folder-hold] button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)}).getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2} })()`)
    for (const type of ["mousePressed", "mouseReleased"]) await page.debugger.sendCommand("Input.dispatchMouseEvent", { type, button: "left", clickCount: 1, ...point })
  }
  const send = async (text) => {
    await evaluate(`document.querySelector(${JSON.stringify(field)}).focus(); true`)
    await page.debugger.sendCommand("Input.insertText", { text })
    for (const type of ["keyDown", "keyUp"]) await page.debugger.sendCommand("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
  }
  const notice = "document.querySelector('[data-folder-hold]')"
  const capture = async (name) => {
    await new Promise((done) => setTimeout(done, 400))
    await writeFile(join(root, name), (await capturedPage(page)).toPNG())
  }
  /** The open conversation's requests, as the store holds them. */
  const requests = `import("/src/state/acp-state.ts").then(({ acpStore }) => { const s = acpStore.get(); return (s.conversations[s.activeKey]?.requests ?? []).map((r) => ({ text: r.text, status: r.status, folder: r.folder?.gone.kind })) })`
  const field = "[data-composer] textarea"
  const fresh = async (theme) => {
    nativeTheme.themeSource = theme
    const at = `${new URL("?mock", process.env.MAKO_FOLDER_URL)}`
    await navigate(window, at)
    await until(`Boolean(document.querySelector(${JSON.stringify(field)}))`, "the composer")
    // The theme is a preference the app paints again whenever preferences change.
    await evaluate(`localStorage.setItem("mako.prefs.v1", JSON.stringify({ ...JSON.parse(localStorage.getItem("mako.prefs.v1") ?? "{}"), theme: ${JSON.stringify(theme)} })); true`)
    await navigate(window, at)
    await until(`Boolean(document.querySelector(${JSON.stringify(field)}))`, "the composer again")
    await until("Boolean(document.querySelector('[data-sonner-toast]'))", "the fixture's plugin toast", 8000).catch(() => {})
    await evaluate("document.querySelectorAll('[data-sonner-toast] [data-close-button]').forEach(b => b.click()); true")
    // A first turn, so the Thread has its session and the next message goes to it, where its start finds the folder gone.
    await send("Look over the webhook handler")
    await until(`${requests}.then((all) => all.length === 1 && all[0].status === "completed")`, "the first turn")
  }
  try {
    for (const theme of ["dark", "light"]) {
      // A worktree Mako couldn't make by itself: Remake worktree, and the message goes.
      await fresh(theme)
      await send("Carry on with the webhook retries; the worktree is gone")
      await until(`${notice}?.dataset.folderHold === "worktree"`, "the worktree's line")
      const words = await evaluate(`${notice}.innerText`)
      assert.match(words, /Mako couldn't remake this Thread's worktree/, words)
      assert.match(words, /1 message waits for it/, words)
      const held = (await evaluate(requests)).at(-1)
      assert.deepEqual([held.status, held.folder], ["held", "worktree"], "the message waits, unsent")
      assert.match(await evaluate("document.body.innerText"), /Sends once its folder is back/, "the queue says what it waits for")
      await capture(`worktree-${theme}.png`)
      await press("Remake worktree")
      await until(`!${notice}`, "the line gone once the worktree is made")
      assert.equal((await evaluate(requests)).at(-1).status, "completed", "what waited went")

      // A folder that moved: Choose folder, the chooser answering where it is now.
      await fresh(theme)
      await send("Why does the import fail? the folder is gone")
      await until(`${notice}?.dataset.folderHold === "moved"`, "the moved folder's line")
      assert.match(await evaluate(`${notice}.innerText`), /billing-api is gone/)
      await capture(`moved-${theme}.png`)
      await press("Choose folder…")
      await until(`!${notice}`, "the line gone once the folder is chosen")
      assert.equal((await evaluate(requests)).at(-1).status, "completed")

      // A disk that isn't connected: nothing to press; the line says it sends by itself.
      await fresh(theme)
      await send("Rebuild the index; the disk is unplugged")
      await until(`${notice}?.dataset.folderHold === "volume"`, "the disk's line")
      const disk = await evaluate(`${notice}.innerText`)
      assert.match(disk, /Work isn't connected/, disk)
      assert.match(disk, /Connect it and Mako sends what waits/, disk)
      assert.equal(await evaluate("[...document.querySelectorAll('[data-folder-hold] button')].some((b) => /Remake|Choose/.test(b.textContent))"), false, "nothing to press but ⋯")
      await capture(`volume-${theme}.png`)
    }
  } catch (error) {
    // What the window showed and held when it failed, kept with the run's evidence.
    await writeFile(join(root, "failed.png"), (await capturedPage(page)).toPNG()).catch(() => {})
    console.error(JSON.stringify({ requests: await evaluate(requests).catch(String), notices: await evaluate("[...document.querySelectorAll('[data-notice-row]')].map((n) => n.innerText)").catch(String) }))
    throw error
  } finally {
    clearTimeout(watchdog)
  }
}
