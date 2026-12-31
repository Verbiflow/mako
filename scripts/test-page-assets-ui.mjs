import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createServer } from "node:http"
import { mkdir, symlink, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { crc32, deflateSync } from "node:zlib"
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, capturedPage, navigate, press } from "./lib/test-window.mjs"

/**
 * A page an agent made, linked in its answer with a query, draws inline with everything it loads from beside it: as a
 * packaged window loads it (`mako-app://desk/__mako_file/…`, the window's reader behind the desktop's own scheme
 * handler and privileges), and as the web client does through the gateway (`/file/asset/…`, the signed reader alone).
 * The page (`viewer.html`, written here) is a three.js-style viewer: dark, `overflow: hidden`, sized to its viewport. It
 * reads its query, fetches a JSON beside it and a glTF model, imports a module beside it and one from its vendored
 * library through a link to the project's shared folder (`lib -> ../shared/lib`), draws a picture, instantiates a
 * WebAssembly module and asks for WebGPU, and lists what it got. The person saw "Failed to fetch" in such a page, and a
 * white strip down its right edge (2026-12-07).
 *
 * - Every load succeeds, with its type: the page's query is the link's, JSON and the model come, both modules run
 *   (`text/javascript`), the picture draws and the WebAssembly (`application/wasm`) runs. `navigator.gpu` is there.
 * - Nothing outside the project is served: a link beside the page to a folder outside it is refused.
 * - The frame's right edge is the page's own dark, not white, with the window's scrollbars drawn as a Mac set to always
 *   show them draws them.
 * - Full screen and a tab under the same grant keep the running document. A fresh grant can change
 *   just the chart. Check its painted pixels through the local reader and the relay's owner cache.
 *
 * Screenshots, light and dark, go to `MAKO_PAGE_ASSETS_SHOTS` (default: the scratch folder, which a pass removes).
 */
if (process.versions.electron) {
  const { app, protocol } = await import("electron")
  const failed = (error) => {
    console.error(error)
    app.exit(1)
  }
  // Exactly as the desktop registers them, before the app is ready: what the page can load is what these privileges allow.
  const desk = await import("../dist-electron/desk-scheme.js").catch(failed)
  if (desk) {
    protocol.registerSchemesAsPrivileged(desk.privilegedSchemes())
    void check().then(() => app.exit(0), failed)
  }
} else {
  const root = testScratch("mako-page-assets-")
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-page-assets", main: fileURLToPath(import.meta.url) }))
  const { uiVite } = await import("./lib/ui-vite.mjs")
  const server = await uiVite({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**"] } } })
  await server.listen()
  const env = { ...process.env, MAKO_PAGE_ASSETS_ROOT: root, MAKO_PAGE_ASSETS_URL: server.resolvedUrls.local[0] }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    // A Mac set to always show scrollbars, as the person's is: a frame's reserved gutter is drawn then.
    const child = spawn(resolve("node_modules/.bin/electron"), [root, ...(process.platform === "darwin" ? ["-AppleShowScrollBars", "Always"] : [])], { stdio: "inherit", env })
    process.exitCode = await new Promise((done, fail) => {
      child.once("error", fail)
      child.once("exit", (code) => done(code ?? 1))
    })
  } finally {
    await server.close()
  }
}

/** A `width` × `height` PNG of one colour. */
function png(width, height, [r, g, b]) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const length = Buffer.alloc(4)
    length.writeUInt32BE(data.length)
    const sum = Buffer.alloc(4)
    sum.writeUInt32BE(crc32(body))
    return Buffer.concat([length, body, sum])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8)
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3).map((_, at) => [r, g, b][at % 3])])
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.concat(Array(height).fill(row)))), chunk("IEND", Buffer.alloc(0))])
}

/** `(module (func (export "add") (param i32 i32) (result i32) local.get 0 local.get 1 i32.add))` */
const ADD_WASM = Buffer.from("0061736d0100000001070160027f7f017f030201000707010361646400000a09010700200020016a0b", "hex")

/** The page: what a three.js viewer loads, each load listed in its panel and kept in `window.__pageAssets`. */
const VIEWER = `<!doctype html>
<html><head><meta charset="utf-8"><title>Chair viewer</title>
<style>
  html,body{margin:0;height:100%;overflow:hidden;background:#0d0c0a;color:#f3f0ea;font:13px/1.5 ui-sans-serif,system-ui,sans-serif}
  canvas{display:block;position:fixed;inset:0}
  #panel{position:fixed;right:14px;top:14px;width:300px;background:rgb(19 18 16/.92);border:1px solid rgb(255 246 232/.09);border-radius:14px;padding:12px 14px}
  #panel h1{font-size:17px;margin:0 0 6px;font-weight:600} li{list-style:none;margin:2px 0} ul{margin:0;padding:0}
  .ok{color:#8fd19e} .bad{color:#f28b82} #wood{width:48px;height:30px;border-radius:4px;display:block;margin-top:8px}
</style>
<script type="importmap">{"imports":{"three":"./lib/three/three.webgpu.js"}}</script>
</head><body>
<canvas id="view"></canvas>
<img style="position:absolute;left:16px;top:64px" width="90" height="32" src="./chart.svg" alt="Revision">
<button style="position:absolute;left:14px;bottom:14px" id="count">REV-A 0</button>
<div id="panel"><h1 id="title">Loading…</h1><ul id="list"></ul><img id="wood" src="textures/wood.png" alt=""></div>
<script type="module">
import { label } from "./panel.js"
import * as THREE from "three"
const count = document.getElementById("count")
count.addEventListener("click", () => count.textContent = "REV-A 1")
const results = { query: location.search.includes("model=chair.json") && location.search.includes("backend=webgpu") }
const list = document.getElementById("list")
const said = (name, ok, detail) => { results[name] = ok; const item = document.createElement("li"); item.className = ok ? "ok" : "bad"; item.textContent = (ok ? "✓ " : "✗ ") + label(name) + (detail ? " · " + detail : ""); list.append(item) }
said("query", results.query, location.search)
said("module", THREE.REVISION === "170", "three r" + THREE.REVISION)
const asked = new URLSearchParams(location.search)
try { const chair = await (await fetch("data/" + asked.get("model"))).json(); document.getElementById("title").textContent = chair.name; said("fetch", chair.parts === 3, chair.parts + " parts") } catch (error) { said("fetch", false, error.message) }
try { const model = await fetch("models/chair.glb"); const bytes = new Uint8Array(await model.arrayBuffer()); said("model", model.ok && String.fromCharCode(...bytes.slice(0, 4)) === "glTF", bytes.length + " bytes") } catch (error) { said("model", false, error.message) }
try { const { instance } = await WebAssembly.instantiateStreaming(fetch("add.wasm")); said("wasm", instance.exports.add(2, 3) === 5, "2 + 3 = " + instance.exports.add(2, 3)) } catch (error) { said("wasm", false, error.message) }
const wood = document.getElementById("wood")
await new Promise((done) => (wood.complete ? done() : (wood.onload = wood.onerror = done)))
said("image", wood.naturalWidth === 48, wood.naturalWidth + " px")
results.gpu = "gpu" in navigator
let adapter = null
try { adapter = await navigator.gpu?.requestAdapter() } catch {}
results.adapter = Boolean(adapter)
said("gpu", results.gpu, adapter ? "an adapter" : "no adapter here")
const view = document.getElementById("view")
view.width = innerWidth
view.height = innerHeight
const context = view.getContext("2d")
context.fillStyle = "#1c1a17"
context.fillRect(0, innerHeight * 0.62, innerWidth, innerHeight)
results.done = true
window.__pageAssets = results
</script>
</body></html>
`

async function check() {
  const { app, BrowserWindow, protocol } = await import("electron")
  const { Git } = await import("@mako/git")
  const { ArtifactPreviews } = await import("@mako/host/workspaces/artifact-previews")
  const { ConversationFiles } = await import("@mako/host/workspaces/files")
  const { readSignedFile, readWindowFile } = await import("@mako/host/workspaces/file-readers")
  const { ownedFilePreviewUrl } = await import("@mako/host/workspaces/file-previews")
  const { OwnedFiles } = await import("@mako/host/workspaces/owned-files")
  const { MediaRenditions } = await import("@mako/host/workspaces/media-renditions")
  const { filePolicyHeaders } = await import("@mako/host/base/file-policy")
  const { deskFileHandler, pageFileHandler } = await import("../dist-electron/desk-protocol.js")
  const root = process.env.MAKO_PAGE_ASSETS_ROOT
  const shots = process.env.MAKO_PAGE_ASSETS_SHOTS ?? root
  await mkdir(shots, { recursive: true })
  app.setPath("userData", join(root, "profile"))

  // The project: the viewer in `walk/`, its three.js vendored in a folder the project shares, reached through a link.
  const project = join(root, "home", "chairs")
  const walk = join(project, "walk")
  for (const folder of ["data", "models", "textures"]) await mkdir(join(walk, folder), { recursive: true })
  await mkdir(join(project, "shared", "lib", "three"), { recursive: true })
  await mkdir(join(root, "home", "elsewhere"), { recursive: true })
  await writeFile(join(walk, "panel.js"), `const names = { query: "Its query", module: "three.js", fetch: "The chair", model: "Its model", wasm: "WebAssembly", image: "Its texture", gpu: "WebGPU" }\nexport const label = (name) => names[name] ?? name\n`)
  await writeFile(join(project, "shared", "lib", "three", "three.webgpu.js"), `export const REVISION = "170"\n`)
  await symlink("../shared/lib", join(walk, "lib"))
  await writeFile(join(root, "home", "elsewhere", "secret.json"), JSON.stringify({ secret: true }))
  await symlink("../../elsewhere", join(walk, "outside"))
  await writeFile(join(walk, "data", "chair.json"), JSON.stringify({ name: "Chair", parts: 3 }))
  await writeFile(join(walk, "models", "chair.glb"), Buffer.concat([Buffer.from("glTF"), Buffer.from([2, 0, 0, 0, 20, 0, 0, 0]), Buffer.alloc(8)]))
  await writeFile(join(walk, "textures", "wood.png"), png(48, 30, [176, 122, 78]))
  await writeFile(join(walk, "add.wasm"), ADD_WASM)
  const picture = join(walk, "picture.png")
  const page = join(walk, "viewer.html")
  const query = "?model=chair.json&backend=webgpu"

  const chart = async (revision) => {
    const color = revision === "A" ? "#ff00ff" : "#00ff00"
    await writeFile(join(walk, "chart.svg"), `<svg xmlns="http://www.w3.org/2000/svg" width="90" height="32"><rect width="90" height="32" fill="${color}"/><text x="20" y="22">REV-${revision}</text></svg>`)
  }
  const read = new ConversationFiles(new Git(), new ArtifactPreviews(() => []))
  const renditions = new MediaRenditions({ folder: join(root, "renditions"), helper: async () => undefined })
  /** Every file request, by route, with its answer: `<route> <status> <name> <type>`. */
  const served = []
  const noted = (route, url, answer) => served.push({ route, status: answer.status, name: decodeURIComponent(new URL(url).pathname.split("/").at(-1)), type: answer.headers.get("content-type") })
  // As the host's `/file/` route answers a window (`transport/server.ts`): the window's reader, then what the type may do.
  const windowFile = async (request) => {
    const answer = await readWindowFile(request, (run) => run({ resolvePath: async (path) => path }), renditions)
    const headers = new Headers({ "cache-control": "no-store", ...Object.fromEntries(answer.headers), ...filePolicyHeaders(answer.headers.get("content-type") ?? undefined) })
    noted("desk", request.url, answer)
    return new Response(answer.body, { status: answer.status, headers })
  }

  // Simulate an owner serving a still-current grant across reads, then minting
  // a new one. The relay wraps the owner's grant and caches actual responses.
  const owned = new OwnedFiles({
    folder: join(root, "owned"),
    fetch: (_owner, url, init) => readSignedFile(new Request(url, { signal: init.signal }), renditions),
  })
  let pageReads = 0
  let grant
  let relay
  // The check's own server: the transcript's reads, and the gateway's file route, which reads signed URLs alone.
  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1")
    const answer = async () => {
      if (url.pathname === "/read") {
        if (url.searchParams.get("path") === page) pageReads++
        const file = await read.read(project, url.searchParams.get("path"), undefined, url.searchParams.get("purpose") || undefined)
        if (relay) {
          for (const key of ["previewUrl", "thumbnailUrl", "posterUrl"]) {
            if (file[key]) file[key] = ownedFilePreviewUrl({ kind: "thread", threadId: "fixture" }, file[key])
          }
        }
        if (url.searchParams.get("path") === page && file.previewUrl) {
          grant ??= file.previewUrl
          file.previewUrl = grant
        }
        return new Response(JSON.stringify(file), { headers: { "content-type": "application/json", "access-control-allow-origin": "*" } })
      }
      if (!url.pathname.startsWith("/file/asset/")) return new Response("Not found", { status: 404 })
      const signed = await readSignedFile(new Request(`mako-file://${url.pathname.slice("/file/".length)}${url.search}`), renditions, owned)
      noted("relay", `http://relay${url.pathname}`, signed)
      return signed
    }
    void answer().catch((error) => new Response(String(error), { status: 500 })).then(async (result) => {
      response.writeHead(result.status, Object.fromEntries(result.headers))
      response.end(Buffer.from(await result.arrayBuffer()))
    })
  })
  await new Promise((done) => server.listen(0, "127.0.0.1", done))
  const origin = `http://127.0.0.1:${server.address().port}`

  await app.whenReady()
  protocol.handle("mako-file", windowFile)
  // The desktop's own handler for its scheme: the bundle (an empty one here), and previews by the window's reader.
  protocol.handle("mako-app", deskFileHandler(join(root, "dist"), windowFile))
  // And its handler for pages, which serves signed URLs alone.
  protocol.handle("mako-page", pageFileHandler(windowFile))

  const window = atSize(new BrowserWindow({ width: 1000, height: 860, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } }), 1000, 860)
  const contents = window.webContents
  const evaluate = (code) => contents.executeJavaScript(code)
  const until = async (code, what, run = evaluate) => {
    const deadline = Date.now() + 30_000
    while (!(await run(code).catch(() => false))) {
      if (Date.now() > deadline) throw new Error(`Timed out: ${what}`)
      await new Promise((done) => setTimeout(done, 50))
    }
  }
  /** The page's own frame, to read what it got. */
  const inside = async (code) => {
    const frames = contents.mainFrame.framesInSubtree.filter((frame) => frame !== contents.mainFrame)
    if (frames.length !== 1) throw new Error(`${frames.length} page frames`)
    return frames[0].executeJavaScript(code)
  }

  for (const [route, theme] of [["desk", "light"], ["desk", "dark"], ["relay", "dark"]]) {
    const what = `${route}, ${theme}`
    relay = route === "relay"
    grant = undefined
    await chart("A")
    await writeFile(page, VIEWER)
    served.length = 0
    await navigate(window, new URL(`scripts/page-assets-browser.html?${new URLSearchParams({ style: theme === "light" ? "console" : "reader", theme, route, server: origin, page, query })}`, process.env.MAKO_PAGE_ASSETS_URL).href)
    await until(`document.querySelector('[data-inline-page] iframe') !== null`, `${what}: the page is drawn inline`)
    const src = await evaluate(`document.querySelector('[data-inline-page] iframe').src`)
    assert.ok(src.startsWith(route === "desk" ? "mako-page://asset/" : `${origin}/file/asset/`), `${what}: the page loads from ${src}`)
    assert.ok(new URL(src).search.startsWith(query), `${what}: the page is asked what its link asked: ${src}`)
    await until("window.__pageAssets?.done === true", `${what}: the page loads everything`, inside).catch(async (error) => {
      throw new Error(`${error.message}; it says ${await inside("document.getElementById('list')?.innerText").catch(() => "nothing")}; served ${JSON.stringify(served)}`)
    })
    const results = await inside("window.__pageAssets")
    for (const name of ["query", "module", "fetch", "model", "wasm", "image", "gpu"])
      assert.equal(results[name], true, `${what}: ${name} (${JSON.stringify(results)}; served ${JSON.stringify(served)})`)
    const type = (name) => served.find((entry) => entry.name === name)?.type ?? ""
    assert.match(type("panel.js"), /^text\/javascript/, `${what}: a module is JavaScript`)
    assert.match(type("three.webgpu.js"), /^text\/javascript/, `${what}: the vendored module, through its link, is JavaScript`)
    assert.match(type("add.wasm"), /^application\/wasm/, `${what}: WebAssembly is WebAssembly`)
    assert.match(type("chair.json"), /^application\/json/)
    // What the window's own reader opens, any path on the Mac, a page can't read: not by its scheme, nor the desk's, nor its own.
    for (const url of [`mako-file://workspace/${page}`, `mako-app://desk/__mako_file/workspace/${page}`, `mako-page://workspace/${page}`]) {
      const read = await inside(`fetch(${JSON.stringify(url)}).then(async (answer) => answer.ok ? "read " + (await answer.text()).length : "status " + answer.status, (error) => error.message)`)
      assert.ok(!read.startsWith("read"), `${what}: a page can't read ${url} (${read})`)
    }
    // A link beside the page to a folder outside the project serves nothing.
    const refused = await inside(`fetch("outside/secret.json").then((answer) => answer.status, (error) => error.message)`)
    assert.notEqual(refused, 200, `${what}: a link out of the project is refused`)
    assert.equal(served.at(-1)?.name === "secret.json" ? served.at(-1).status : 403, 403, `${what}: the host refused it`)

    // The frame's right edge: the page's own dark all the way down, never the white of a frame behind a gutter.
    await evaluate("document.fonts.ready.then(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))))")
    const box = await evaluate(`(() => { const r = document.querySelector('[data-inline-page] iframe').getBoundingClientRect(); return { x: Math.round(r.right), y: Math.round(r.top), height: Math.round(r.height) } })()`)
    const edge = await capturedPage(contents, { x: box.x - 6, y: box.y + 40, width: 4, height: Math.max(1, box.height - 80) })
    const bitmap = edge.toBitmap()
    let brightest = 0
    for (let at = 0; at < bitmap.length; at += 4) brightest = Math.max(brightest, bitmap[at], bitmap[at + 1], bitmap[at + 2])
    assert.ok(brightest < 96, `${what}: the frame's right edge is the page's dark, not a light strip (brightest ${brightest})`)
    if (route === "desk") await writeFile(join(shots, `${theme}-page-assets.png`), (await capturedPage(contents)).toPNG())

    const click = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`)
    const visible = (selector) => until(`document.querySelector(${JSON.stringify(selector)})?.clientWidth > 0`, `${what}: ${selector} is visible`)
    const inline = "[data-inline-page] iframe"
    const tab = "[data-html-frame]:not([data-inline-page] [data-html-frame]) iframe"
    const open = '[data-inline-page] button[aria-label="Open viewer.html in a tab"]'
    const back = '[data-tab-id="agent"]'
    // Read the visible SVG's background, away from its label. The hidden
    // transcript still contains the first revision while a fresh tab is open.
    const painted = async (selector, revision, center = false) => {
      await until(selector, `${what}: visible ${selector} REV-${revision}`, async () => {
        const rect = await evaluate(`(() => {
          const box = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect()
          if (${center} && box?.width) return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2), width: 3, height: 3 }
          return box?.width ? { x: Math.round(box.x) + 22, y: Math.round(box.y) + 76, width: 3, height: 3 } : null
        })()`)
        if (!rect) return false
        const [blue, green, red] = (await capturedPage(contents, rect)).toBitmap()
        return revision === "A" ? green < 60 && red > 190 && blue > 190 : green > 190 && red < 60 && blue < 60
      })
    }
    await painted(inline, "A")
    const requests = served.length
    await inside("document.getElementById('count').click()")
    const running = async (selector) => {
      await visible(selector)
      // inside() also insists there is exactly one child frame. A loaded but
      // hidden inline page used to satisfy the tab check even if the tab failed.
      assert.equal(await inside("document.getElementById('count')?.textContent"), "REV-A 1", what)
      assert.equal(await evaluate(`document.querySelector(${JSON.stringify(selector)}).src`), src, what)
      assert.equal(served.length, requests, `${what}: no repeated page or asset requests`)
    }
    for (let pass = 0; pass < 2; pass++) {
      await click('[data-inline-page] button[title="Full screen"]')
      await running('[role="dialog"] iframe')
      await click('[aria-label="Close preview"]')
      await running(inline)
      await click(open)
      await running(tab)
      if (route === "desk" && theme === "dark" && !pass)
        await writeFile(join(shots, "dark-page-assets-tab.png"), (await capturedPage(contents)).toPNG())
      await click(back)
      await running(inline)
    }
    await click('[data-tab-id]:not([data-tab-id="agent"])')
    await running(tab)
    await click(back)
    await running(inline)
    // The HTML is byte-for-byte unchanged. The owner changes only a
    // same-length sibling before reopen and before an explicit re-read.
    const tabSource = `document.querySelector(${JSON.stringify(tab)})?.src`
    for (let pass = 0; pass < 2; pass++) {
      await chart("B")
      grant = undefined
      await click(open)
      await visible(tab)
      const reopened = await evaluate(tabSource)
      assert.notEqual(reopened, src, what)
      await painted(tab, "B")
      if (!pass) await writeFile(join(shots, `${route}-chart-B.png`), (await capturedPage(contents)).toPNG())
      await chart("A")
      grant = undefined
      await click('[aria-label="Re-read from disk"]')
      await until(`${tabSource} && ${tabSource} !== ${JSON.stringify(reopened)}`, `${what}: refreshed tab`)
      await painted(tab, "A")
      await click(back)
      await visible(inline)
      await until("", `${what}: only the original frame remains`, async () => contents.mainFrame.framesInSubtree.length === 2)
      assert.equal(await inside("document.getElementById('count')?.textContent"), "REV-A 1", what)
    }
    grant = undefined
    // Same path and byte count, different document. Only the new tab may
    // satisfy this assertion, even with the original page still mounted.
    await writeFile(page, VIEWER.replaceAll("REV-A", "REV-B"))
    await click(open)
    await visible(tab)
    const revised = await evaluate(`document.querySelector(${JSON.stringify(tab)}).src`)
    assert.notEqual(revised, src, what)
    await until("document.getElementById('count')?.textContent === 'REV-B 0' && window.__pageAssets?.done", `${what}: the tab loaded the new revision`, async code =>
      contents.mainFrame.framesInSubtree.find(frame => frame.url === revised)?.executeJavaScript(code) ?? false)

    // A selected file tab under the gallery still shows the old image.
    // Verify the actual pixels on both sides of the transition.
    await writeFile(picture, png(560, 320, [255, 0, 255]))
    const params = new URLSearchParams({ style: theme === "light" ? "console" : "reader", theme, route, server: origin, page: picture })
    await navigate(window, new URL(`scripts/page-assets-browser.html?${params}`, process.env.MAKO_PAGE_ASSETS_URL).href)
    const thumbnail = '[data-inline-media="image"] button[aria-label="Open picture.png"]'
    const dialog = "[data-expanded-file-preview]"
    for (let pass = 0; pass < 2; pass++) {
      await painted(`${thumbnail} img`, "A", true)
      await press(contents, thumbnail)
      await painted(`${dialog} [data-zoom-surface] img`, "A", true)
      if (!pass) {
        await writeFile(join(shots, `${route}-${theme}-gallery.png`), (await capturedPage(contents)).toPNG())
        await writeFile(picture, png(560, 320, [0, 255, 0]))
      }
      await press(contents, `${dialog} [aria-label="Actions for picture.png"]`)
      await press(contents, '[role="menuitem"]', { text: "Open" })
      await until(`!document.querySelector("${dialog}")`, `${what}: Open dismisses the gallery`)
      await painted("[data-zoom-surface] img", "B", true)
      if (!pass) await writeFile(join(shots, `${route}-${theme}-picture-tab.png`), (await capturedPage(contents)).toPNG())
      await press(contents, back)
    }
  }
  // Reading past a page on a phone should cost no owner read or frame.
  await contents.debugger.sendCommand("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
  await contents.debugger.sendCommand("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 })
  grant = undefined
  const before = pageReads
  const params = new URLSearchParams({ theme: "dark", route: "relay", server: origin, page, query })
  await navigate(window, new URL(`scripts/page-assets-browser.html?${params}`, process.env.MAKO_PAGE_ASSETS_URL).href)
  await until('document.querySelector("[data-page-toggle]")?.offsetHeight >= 44', "a phone preview button")
  await evaluate("new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))")
  assert.equal(pageReads, before)
  assert.equal(contents.mainFrame.framesInSubtree.length, 1)
  const tap = (selector) => press(contents, selector, { touch: true })
  for (const native of [false, true]) {
    // Exercise the same fallback as WebKit in this throwaway renderer.
    if (native) await evaluate("Reflect.deleteProperty(Element.prototype, 'moveBefore')")
    await tap("[data-page-toggle]")
    await until("window.__pageAssets?.done", "the requested phone page loads", inside)
    if (!native) assert.equal(pageReads, before + 1)
    await inside("document.getElementById('count').click()")
    await tap('[data-inline-page] button[title="Full screen"]')
    const full = native ? "dialog:modal" : "[data-phone-viewer]"
    await until(`!!document.querySelector("${full} iframe")`, "full screen on a phone")
    assert.equal(await inside("document.getElementById('count').textContent"), "REV-B 1")
    await tap(`${full} [aria-label="Close preview"]`)
    await until(`!document.querySelector("${full}")`, "the phone viewer closes")
    await until('!!document.querySelector("[data-inline-page] iframe")', "the page returns inline")
    assert.equal(await inside("document.getElementById('count').textContent"), "REV-B 1")
    await tap("[data-page-toggle]")
    await until('!document.querySelector("iframe")', "Hide retires the page")
  }
  server.close()
  console.log(`Page assets: a page linked with a query loads its JSON, model, modules (one through a link into its project), picture and WebAssembly inline, through a window and through the gateway, with WebGPU there, nothing outside its project, no light strip at its edge, and the same page in a tab (shots in ${shots})`)
}
