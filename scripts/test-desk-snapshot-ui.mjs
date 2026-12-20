import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { testScratch } from "./lib/test-scratch.mjs"
import { navigate } from "./lib/test-window.mjs"

// The last desk's copy (src/desk/desk-snapshot.ts, docs/renderer-loading.md "The last desk, drawn first"), in a real
// Chromium page: what the copy keeps and leaves out, that another build's stylesheet draws nothing, and that a scrolled
// box drawn at the window's opening size lands where it was once the window is fitted to the screen.
if (process.versions.electron) {
  const { app } = await import("electron")
  void check().then(() => app.exit(0)).catch((error) => {
    console.error(error)
    app.exit(1)
  })
} else {
  const { build } = await import("esbuild")
  const root = testScratch("mako-desk-snapshot-ui-")
  await build({
    entryPoints: [resolve("src/desk/desk-snapshot.ts")],
    bundle: true,
    format: "iife",
    globalName: "deskSnapshot",
    outfile: join(root, "desk-snapshot.js"),
    logLevel: "warning",
  })
  // The scroller is half the window tall, so the end it was left at depends on the window's height.
  const page = (sheet) => `<!doctype html><html><head><link rel="stylesheet" href="${sheet}"><style>
    body { margin: 0 } #desk-snapshot { position: fixed; inset: 0; background: white }
    .scroller { height: 50vh; overflow: auto } .tall { height: 3000px }</style></head>
    <body><div id="root"></div><script src="desk-snapshot.js"></script></body></html>`
  await writeFile(join(root, "a.html"), page("a.css"))
  await writeFile(join(root, "b.html"), page("b.css"))
  await writeFile(join(root, "a.css"), "")
  await writeFile(join(root, "b.css"), "")
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-desk-snapshot-check", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_SNAPSHOT_ROOT: root }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
  process.exitCode = await new Promise((done, fail) => {
    child.once("error", fail)
    child.once("exit", (code) => done(code ?? 1))
  })
}

async function check() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_SNAPSHOT_ROOT
  app.setPath("userData", join(root, "profile"))
  await app.whenReady()
  const watchdog = setTimeout(() => app.exit(1), 60_000)
  const window = new BrowserWindow({ width: 900, height: 600, show: false, useContentSize: true, webPreferences: { backgroundThrottling: false } })
  const page = window.webContents
  const evaluate = (code) => page.executeJavaScript(code)
  const settled = () => evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
  const resized = async (height) => {
    window.setContentSize(900, height)
    const deadline = Date.now() + 5_000
    while ((await evaluate("innerHeight")) !== height) {
      if (Date.now() > deadline) throw new Error(`The page never took the height ${height}`)
      await new Promise((done) => setTimeout(done, 20))
    }
    await settled()
  }
  const open = async (name) => {
    await navigate(window, pathToFileURL(join(root, name)).href)
    await settled()
  }

  await open("a.html")
  const left = await evaluate(`(() => {
    document.getElementById("root").innerHTML = \`<main>
      <div class="scroller"><div class="tall">Turn</div></div>
      <button onclick="alert(1)">Press</button>
      <input type="password" value="pasted-key">
      <img src="blob:file:///gone">
      <script>window.ran = true</script>
    </main>\`
    const scroller = document.querySelector(".scroller")
    scroller.scrollTop = scroller.scrollHeight
    deskSnapshot.keepDeskSnapshot()
    return scroller.scrollTop
  })()`)
  assert.ok(left > 2_000, `the scroller should be at its end, not ${left}`)
  const kept = await evaluate(`localStorage.getItem("mako:desk-snapshot")`)
  assert.ok(kept, "the copy should be kept")
  assert.ok(!kept.includes("pasted-key"), "a field's value stays out of the copy kept on disk")
  assert.ok(!kept.includes("onclick") && !kept.includes("<script") && !kept.includes("blob:"), "nothing in the copy runs or points at a dead page")
  assert.ok(kept.includes("Press"), "the copy keeps what the page shows")

  // The next start opens at the window's default size, taller, and is fitted to the screen after.
  await resized(900)
  await open("a.html")
  assert.equal(await evaluate("deskSnapshot.showDeskSnapshot()"), true, "the copy should be drawn")
  const layer = await evaluate(`(() => { const l = document.getElementById("desk-snapshot"); return { inert: l.inert, hidden: l.getAttribute("aria-hidden"), first: document.body.firstElementChild === l } })()`)
  assert.deepEqual(layer, { inert: true, hidden: "true", first: true }, "the copy is an inert picture over the page")
  const opened = await evaluate(`document.querySelector("#desk-snapshot .scroller").scrollTop`)
  assert.ok(opened < left, `at the taller size the end comes sooner (${opened} of ${left})`)
  await resized(600)
  assert.equal(await evaluate(`document.querySelector("#desk-snapshot .scroller").scrollTop`), left, "fitted to the screen, the copy is where it was left")

  await evaluate("deskSnapshot.releaseDeskSnapshot()")
  assert.equal(await evaluate(`document.getElementById("desk-snapshot")`), null, "released, the copy is gone")

  await open("b.html")
  assert.equal(await evaluate("deskSnapshot.showDeskSnapshot()"), false, "another build's stylesheet draws no copy")
  clearTimeout(watchdog)
  console.log("desk snapshot: kept, drawn, fitted and refused as it should be")
}
