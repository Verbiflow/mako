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
  // Drive the real release loop against a boot and an open Thread we can advance one frame at a time.
  const state = join(root, "stores.js")
  await writeFile(state, `
    const listeners = new Set()
    export const store = { get: () => window.boot, subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) } }
    export const acpStore = { ...store, get: () => window.threads }
    window.changed = () => listeners.forEach(fn => fn())
  `)
  await build({
    entryPoints: [resolve("src/desk/desk-snapshot-release.ts")],
    alias: { "@/state/session": state, "@/state/acp-state": state, "@/lib/idle": resolve("src/lib/idle.ts") },
    bundle: true,
    format: "iife",
    globalName: "release",
    outfile: join(root, "release.js"),
  })
  // The scroller is half the window tall, so the end it was left at depends on the window's height.
  const page = (sheet) => `<!doctype html><html><head><link rel="stylesheet" href="${sheet}"><style>
    body { margin: 0 } #desk-snapshot { position: fixed; inset: 0; background: white }
    .scroller { height: 50vh; overflow: auto } .tall { height: 3000px }</style></head>
    <body><div id="root"></div><script src="desk-snapshot.js"></script><script src="release.js"></script></body></html>`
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
      <div class="scroller" data-transcript-viewport><div class="tall">Turn</div></div>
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

  await resized(500)
  const fromEnd = await evaluate(`(() => {
    const viewport = document.querySelector("#desk-snapshot .scroller")
    return viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop
  })()`)
  assert.equal(fromEnd, 0, "the newest turn stays in view even when the saved offset falls short")
  await evaluate("deskSnapshot.releaseDeskSnapshot()")
  assert.equal(await evaluate(`document.getElementById("desk-snapshot")`), null, "released, the copy is gone")

  const handoff = await evaluate(`(async () => {
    window.mako = {}
    window.boot = { phase: "ready" }
    const live = { kind: "live", blocks: [] }
    window.threads = { activeKey: "a", conversations: { a: live } }
    deskSnapshot.showDeskSnapshot()
    const copy = document.getElementById("desk-snapshot")
    copy.firstElementChild.setAttribute("data-changes-header", "")
    const root = document.getElementById("root")
    root.innerHTML = '<div data-rail style="width:200px"></div><div data-git-loading="changes"></div>' +
      '<div data-transcript-viewport class="scroller"><div class="tall"></div></div><textarea class="composer-input"></textarea>'
    const viewport = root.querySelector(".scroller")
    const input = root.querySelector("textarea")
    input.value = "draft"
    input.focus()
    const stop = release.bindDeskSnapshot()
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
    await frame()
    await frame()
    const reading = copy.isConnected
    live.hydrated = true
    window.changed()
    await frame()
    await frame()
    const loading = copy.isConnected
    root.querySelector("[data-git-loading]").remove()
    await frame()
    root.firstElementChild.style.width = "240px"
    await frame()
    const resized = copy.isConnected
    viewport.scrollTop = 400
    await frame()
    const scrolled = copy.isConnected
    viewport.setAttribute("data-preserve-scroll", "")
    await frame()
    await frame()
    const restoring = copy.isConnected
    viewport.removeAttribute("data-preserve-scroll")
    input.setAttribute("data-composer", "")
    input.inert = true
    await frame()
    await frame()
    const opening = copy.isConnected
    input.inert = false
    input.focus()
    await frame()
    live.hydrated = false
    window.changed()
    await frame()
    const changed = copy.isConnected
    live.readRefusal = "offline"
    window.changed()
    for (let i = 0; i < 4; i++) {
      root.dataset.progress = String(i)
      await frame()
    }
    stop()
    return { reading, loading, resized, scrolled, restoring, opening, changed, released: !copy.isConnected,
      focused: document.activeElement === input, draft: input.value, top: viewport.scrollTop }
  })()`)
  assert.deepEqual(handoff, {
    reading: true, loading: true, resized: true, scrolled: true, restoring: true,
    opening: true, changed: true, released: true,
    focused: true, draft: "draft", top: 400,
  })

  await open("b.html")
  assert.equal(await evaluate("deskSnapshot.showDeskSnapshot()"), false, "another build's stylesheet draws no copy")
  clearTimeout(watchdog)
  console.log("desk snapshot: kept, drawn, fitted and refused as it should be")
}
