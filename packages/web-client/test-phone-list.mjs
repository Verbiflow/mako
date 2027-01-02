import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { decodeClientFrame, encodeGatewayClientFrame, Payload } from "@mako/protocol"
import { gzipSync } from "node:zlib"

// Exercise the built web client with a full account, in the same WebKit stand-in as mobile-behavior.
const require = createRequire(import.meta.url)
const { webkit } = require(process.env.PLAYWRIGHT_CORE ? resolve(process.env.PLAYWRIGHT_CORE) : "playwright-core")
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`
const device = { id: id(1), kind: "mac", name: "Mac", platform: "darwin" }
const now = Date.now()
const sessions = Array.from({ length: 151 }, (_, i) => {
  const at = new Date(now - i * 60_000).toISOString()
  return {
    session: id(1000 + i), thread: id(2000 + i), conversation: id(3000 + i), title: `Release review ${i}`,
    harness: "codex", state: "idle", folder: "/srv/project", generation: 1, runsOn: { kind: "device", deviceId: device.id },
    createdAt: at, activityAt: at, listedAt: at,
  }
})
const browser = await webkit.launch()
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  const errors = []
  let scripts = 0
  let beforeList
  context.on("page", page => page.on("pageerror", error => errors.push(error.message)))
  const [root, ordinary] = sessions
  const fin = { thread: id(5001), session: id(5002), conversation: id(5003) }
  const watched = new Set()
  const reads = []
  const files = ["signin.jpg", "dashboard.jpg"].map(name => ({ path: root.folder + "/" + name }))
  const show = {
    type: "tool", id: "screens", name: "mcp__mako__show", status: "completed", at: now, endedAt: now,
    input: JSON.stringify({ files }), output: "Shown to the person in your reply: signin.jpg, dashboard.jpg.",
    details: [{ type: "media", via: "show", files }],
  }
  const original = Promise.withResolvers()
  let downloads = 0
  const nextDevice = { ...device, id: id(3), name: "Laptop" }
  let account
  let moved = false
  let interrupt = false
  await context.routeWebSocket("**/*", socket => socket.onMessage(message => {
    const frame = decodeClientFrame(message)
    if (frame.type === "subscribe") {
      watched.add(frame.stream)
      if (frame.stream === "account:demo") account = socket
    }
    if (frame.type !== "call") return
    const operation = frame.operation
    if (operation.op !== "host.live-read" && operation.op !== "host.live-fin" && operation.op !== "host.read-live-file" && operation.op !== "host.live-turn-media") return
    const [conversation, argument] = operation.input.decode().args.map(arg => arg.value)
    let answer = null
    if (operation.op === "host.live-turn-media") {
      answer = argument.map((check, i) => ({ kind: "kept", media: {
        path: check.path, file: check.path, digest: String(i).repeat(64), kind: "image", mimeType: "image/jpeg",
        bytes: 80000, width: 1280, height: 768,
      } }))
    }
    if (operation.op === "host.read-live-file") {
      const url = "https://app.example.com" + argument
      answer = { path: argument, contents: "", size: 80000, binary: true, truncated: false, mimeType: "image/jpeg",
        media: "image", width: 1280, height: 768, previewUrl: url + "?original", thumbnailUrl: url + "?rendition=thumbnail" }
    }
    if (operation.op === "host.live-fin" && conversation === root.conversation && argument === fin.thread)
      answer = { parent: { thread: root.thread, session: root.session }, agent: {
        bindingId: "mako:children", provider: root.harness, title: "Inspect", child: fin,
      } }
    if (operation.op === "host.live-read") {
      reads.push(conversation)
      const row = [fin, ordinary].find(entry => entry.conversation === conversation)
      assert.ok(row, "only the selected journal is read")
      const data = JSON.stringify({
        threadId: row.thread, sessionId: row.session, revision: 1, epoch: "example", createdAt: now,
        session: { id: conversation, harness: root.harness, cwd: root.folder, connection: "connected", status: "ready",
          modes: [], currentMode: null, configOptions: [], settings: { options: {} } },
        base: null, permissions: [],
        requests: [
          ...(row === ordinary ? [{ id: id(998), text: "Background", status: "completed", attachments: [] }] : []),
          { id: id(999), text: "Review", attachments: [], status: "completed" },
        ],
        blocks: [
          ...(row === ordinary ? [{ type: "user", text: "Background", requestId: id(998) }, { type: "text", text: "Review notes before the screenshots.\n\n".repeat(32) }] : []),
          { type: "user", text: "Review", requestId: id(999) },
          ...(row === ordinary ? [show] : []),
          { type: "text", text: row === ordinary ? "Thread result" : moved ? "Transferred result" : "Fin result" },
        ],
        control: { activeBindingId: conversation, bindings: [], merges: [], transfers: [], actions: [] },
      })
      answer = { data, total: data.length, offset: 0, next: null, record: "page" }
    }
    socket.send(encodeGatewayClientFrame({ type: "reply", reply: {
      v: 1, id: operation.id, ok: true, value: Payload.encoded(JSON.stringify(answer)),
    } }))
  }))
  await context.route("**/*", (route) => {
    const path = new URL(route.request().url()).pathname
    if (files.some(file => file.path === path)) {
      const serve = () => route.fulfill({ path: fileURLToPath(new URL("../../src/dev/assets/media-shelf/" + path.split("/").at(-1), import.meta.url)) })
      if (!route.request().url().endsWith("?original")) return serve()
      downloads++
      return original.promise.then(serve)
    }
    if (interrupt && path.startsWith("/conversations-")) return route.abort()
    if (path === "/") return route.fulfill({ contentType: "text/html", body: `
      <meta name="viewport" content="width=device-width,initial-scale=1">
      <link rel="stylesheet" href="/index.css"><div id="root"></div>
      <script type="module">
        import { startWebApp } from "/index.js"
        startWebApp(document.querySelector("#root"), {
          origin: location.origin, base: "/",
          connect: async () => ({ token: crypto.randomUUID(), expiresAt: Date.now() + 300000,
            deviceId: "${id(2)}", account: { id: "demo", name: "Demo", email: "demo@example.com", entitlements: [] } }),
        })
      </script>` })
    if (path === "/v1/sessions") {
      beforeList ??= scripts
      return route.fulfill({ json: { sessions, seq: 1 } })
    }
    if (path === "/v1/attention") return route.fulfill({ json: {} })
    if (path === "/v1/devices") return route.fulfill({ json: { devices: [device, nextDevice] } })
    if (path === "/v1/preferences") return route.fulfill({ json: { preferences: {}, revision: 0 } })
    if (!/^\/[\w.-]+\.(js|css)$|^\/fonts\/[\w.-]+\.woff2$/.test(path)) return route.abort()
    const file = fileURLToPath(new URL(`./dist${path}`, import.meta.url))
    if (beforeList === undefined && path.endsWith(".js")) scripts += gzipSync(readFileSync(file)).length
    return route.fulfill({ path: file })
  })
  const page = await context.newPage()
  await page.goto("https://app.example.com/")
  const rows = page.locator(".web-row")
  await rows.first().waitFor()
  // A static import of live recovery brought the list from 403 KB to 631 KB before it could even ask for rows.
  assert.ok(beforeList > 0 && beforeList < 500_000, `fetched ${beforeList} bytes of gzipped JS before the list`)
  const first = await rows.count()
  assert.ok(first >= 16 && first < sessions.length / 2, `mounted ${first} rows on launch`)
  // Chromium may defer :active until lift. The row should light immediately
  // on touch, and a cancelled press should leave the list alone.
  const lit = await rows.first().evaluate(node => {
    const color = getComputedStyle(node).backgroundColor
    const start = new Event("touchstart", { bubbles: true })
    Object.defineProperty(start, "touches", { value: [{ clientX: 100, clientY: 200 }] })
    node.dispatchEvent(start)
    const pressed = getComputedStyle(node).backgroundColor
    const cancel = new Event("touchcancel", { bubbles: true })
    Object.defineProperty(cancel, "touches", { value: [] })
    node.dispatchEvent(cancel)
    return pressed !== color && !node.closest("[data-held]")
  })
  assert.ok(lit)
  await page.locator("[data-bar-search]").tap()
  await page.getByRole("combobox").fill("Release review 150")
  await page.waitForFunction(() => document.querySelector("#palette-results")?.textContent.includes("Release review 150"))
  await page.keyboard.press("Escape")
  for (const view of ["apexes", "project", "recent"]) {
    await page.locator(`[data-list-view-choice="${view}"]`).tap()
    await page.locator(`[data-list-view="${view}"]`).waitFor()
    let count = await rows.count()
    assert.equal(count, first)
    while (count < sessions.length) {
      await page.locator(".web-list .web-scroll").first().evaluate((node) => { node.scrollTop = node.scrollHeight })
      await page.waitForFunction((before) => document.querySelectorAll(".web-row").length > before, count)
      count = await rows.count()
    }
    assert.deepEqual(await rows.evaluateAll((nodes) => nodes.map((node) => node.dataset.thread)), sessions.map((session) => session.thread))
  }
  root.fins = [{ thread: fin.thread, name: "Inspect", title: "Inspect", state: { kind: "working" }, startedAt: root.createdAt, harness: root.harness }]
  interrupt = true
  await page.close()
  const phone = await context.newPage()
  await phone.goto("https://app.example.com/")
  // An interrupted bridge import must offer a way back before any history can be requested.
  await phone.locator('[data-list-view-choice="apexes"]').tap()
  await phone.locator(`[data-thread="${ordinary.thread}"]`).first().tap()
  await phone.locator("[data-code-unavailable]").waitFor()
  assert.deepEqual(reads, [])
  interrupt = false
  await phone.getByRole("button", { name: "Retry", exact: true }).tap()
  const transcript = phone.locator("[data-transcript-viewport]")
  await transcript.getByText("Thread result").first().waitFor()
  // A system interruption past the commit point must not navigate, even
  // when it takes over while the Thread is still sliding into place.
  const topScreen = phone.locator(".web-screen-top")
  const address = phone.url()
  const dragged = await topScreen.evaluate(async node => {
    const dispatch = (type, x) => {
      const touch = { clientX: x, clientY: 300, identifier: 1 }
      const event = new Event(type, { bubbles: true, cancelable: true })
      Object.defineProperties(event, {
        touches: { value: type === "touchcancel" ? [] : [touch] },
        changedTouches: { value: [touch] },
      })
      node.dispatchEvent(event)
    }
    dispatch("touchstart", 8)
    dispatch("touchmove", 225)
    const distance = node.getBoundingClientRect().x
    dispatch("touchcancel", 225)
    await Promise.all(node.getAnimations().map(animation => animation.finished))
    return distance
  })
  assert.ok(dragged > 130)
  assert.equal(await topScreen.evaluate(node => node.getBoundingClientRect().x), 0)
  assert.equal(phone.url(), address)
  // The component fixture alone cannot catch replacing ScreenStack with a tablet rail.
  const draft = phone.locator(".web-composer-input")
  await draft.fill("Check the second screenshot")
  await draft.blur()
  const field = await draft.elementHandle()
  const visit = () => phone.evaluate(() => [location.href, history.length, history.state])
  const entry = await visit()
  const tile = transcript.locator('[data-media-tile] button[aria-label="Open dashboard.jpg"]')
  await phone.waitForFunction(() => document.querySelector('[data-media-tile] img[alt="dashboard.jpg"]')?.naturalWidth)
  const position = () => transcript.evaluate(node => [node.scrollTop, node.scrollHeight - node.scrollTop - node.clientHeight])
  await tile.scrollIntoViewIfNeeded()
  // Mobile WebKit has no mouse wheel. Deliver the scroll intent and movement together.
  await transcript.evaluate(node => {
    node.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -90 }))
    node.scrollTop -= 90
  })
  await phone.waitForFunction(() => {
    const node = document.querySelector("[data-transcript-viewport]")
    return node.scrollHeight - node.clientHeight - node.scrollTop > 60
  })
  const [offset, fromEnd] = await position()
  assert.ok(offset > 0 && fromEnd > 0)
  await tile.tap()
  const dialog = phone.locator('[data-expanded-file-preview="dashboard.jpg"]')
  const picture = dialog.locator("[data-zoom-surface] img")
  await dialog.locator("canvas").waitFor()
  const pending = await picture.elementHandle()
  const settled = () => phone.waitForFunction(() => {
    const image = document.querySelector("[data-expanded-file-preview] [data-zoom-surface] img")
    return image?.dataset.imageFit === "zoomed" && !image.style.willChange
  })
  // Keep the picture wider than both viewports so the pan need not clamp.
  for (let i = 0; i < 3; i++) {
    await phone.keyboard.press("=")
    await settled()
  }
  await phone.keyboard.press("ArrowRight")
  await phone.waitForFunction(() => {
    const image = document.querySelector("[data-expanded-file-preview] canvas")
    const rect = image.getBoundingClientRect()
    return rect.x + rect.width / 2 < innerWidth / 2 - 2
  })
  await settled()
  const transform = await pending.evaluate(img => img.style.transform)
  for (const [width, height] of [[844, 390], [390, 844]]) {
    await phone.setViewportSize({ width, height })
    await phone.waitForFunction(w => innerWidth === w, width)
    await phone.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    assert.equal(await phone.locator(".web-app").getAttribute("data-form"), "phone")
    assert.ok(await pending.evaluate(img => img.isConnected && !img.complete))
    assert.ok(await dialog.locator("canvas").isVisible())
    assert.equal(await pending.evaluate(img => img.style.transform), transform)
    assert.ok(await dialog.evaluate(node => node.contains(document.activeElement)))
    assert.deepEqual(await visit(), entry)
  }
  original.resolve()
  await phone.waitForFunction(() => document.querySelector("[data-expanded-file-preview] [data-zoom-surface] img")?.naturalWidth)
  assert.equal(await pending.evaluate(img => img.style.transform), transform)
  assert.equal(downloads, 1)
  await phone.keyboard.press("Escape")
  await dialog.waitFor({ state: "detached" })
  await phone.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Open dashboard.jpg")
  assert.ok(Math.abs((await position())[1] - fromEnd) < 2)
  assert.ok(await field.evaluate(input => input.isConnected))
  assert.equal(await draft.inputValue(), "Check the second screenshot")
  await phone.goBack()
  await phone.locator("[data-thread-screen]").waitFor({ state: "detached" })
  const parent = phone.locator(`[data-apex-row="${root.thread}"]`).first()
  const fold = parent.locator(".web-fold-chevron")
  const target = await fold.boundingBox()
  assert.ok(target && target.height >= 44 && target.width >= 44)
  assert.equal((await parent.locator("[data-fin-count]").innerText()).replace(/\s+/g, " "), "1 Fin working")
  assert.match(await fold.getAttribute("aria-label"), /1 Fin: 1 working/)
  assert.equal(await parent.locator(".rail-spin").count(), 0, "an idle parent has no running ring")
  assert.equal(await parent.locator("[data-row-project]").innerText(), "project")
  await parent.locator("[data-fin-count]").tap()
  await phone.locator(`[data-fin-row="${fin.thread}"]`).waitFor()
  assert.equal(await phone.locator("[data-thread-screen]").count(), 0, "the count expands without opening the parent")
  await fold.tap()
  await parent.locator('[data-apex-mark][aria-expanded="false"]').waitFor()
  await parent.locator("[data-apex-mark]").tap()
  await phone.locator(`[data-fin-row="${fin.thread}"]`).tap()
  await transcript.getByText("Fin result").first().waitFor()
  assert.ok(watched.has(`session:d-${device.id}:${fin.conversation}`))
  assert.equal(reads.at(-1), fin.conversation)
  await phone.goBack()
  await phone.locator("[data-thread-screen]").waitFor({ state: "detached" })
  assert.equal(await parent.locator("[data-apex-mark]").getAttribute("aria-expanded"), "true", "Back keeps the roster open")
  await phone.goForward()
  await transcript.getByText("Fin result").first().waitFor()
  // Return to the same journal through a newly listed owner. No old frame, even before its read arrives.
  const message = phone.locator('textarea[aria-label="Message"]')
  await message.fill("Draft for the Fin")
  await phone.goBack()
  await phone.locator("[data-thread-screen]").waitFor({ state: "detached" })
  moved = true
  assert.ok(account)
  account.send(encodeGatewayClientFrame({ type: "event", event: {
    v: 1, stream: "account:demo", seq: 2, at: new Date().toISOString(),
    event: Payload.of({ type: "sessions-listed", sessions: [{
      ...root, title: "Transferred review", generation: 2, runsOn: { kind: "device", deviceId: nextDevice.id },
    }] }),
  } }))
  await phone.getByText("Transferred review").first().waitFor()
  await phone.evaluate(() => {
    window.stale = false
    new MutationObserver(() => {
      if (document.querySelector("[data-transcript-viewport]")?.textContent.includes("Fin result")) window.stale = true
    }).observe(document.body, { childList: true, subtree: true, characterData: true })
  })
  await phone.goForward()
  await transcript.getByText("Transferred result").first().waitFor()
  assert.ok(watched.has(`session:d-${nextDevice.id}:${fin.conversation}`))
  assert.equal(await phone.evaluate(() => window.stale), false)
  assert.equal(await message.inputValue(), "Draft for the Fin")
  // Dispatch paste at the actual field. Synthetic events do not perform the browser's default text insertion.
  const paste = (count, text, onlyItems = false) => message.evaluate((field, { count, text, onlyItems }) => {
    const data = new DataTransfer()
    if (text) data.setData("text/plain", text)
    for (let i = 0; i < count; i++) {
      const canvas = document.createElement("canvas")
      canvas.width = canvas.height = 8
      const bytes = Uint8Array.from(atob(canvas.toDataURL().split(",")[1]), c => c.charCodeAt(0))
      data.items.add(new File([bytes], "image.png", { type: "image/png" }))
    }
    const event = new Event("paste", { bubbles: true, cancelable: true })
    Object.defineProperty(event, "clipboardData", { value: onlyItems ? { items: data.items, files: [], types: data.types, getData: type => data.getData(type) } : data })
    return field.dispatchEvent(event)
  }, { count, text, onlyItems })
  await message.focus()
  await message.evaluate(field => field.setSelectionRange(2, 5))
  assert.equal(await paste(0, "ordinary text"), true)
  assert.equal(await paste(2, ""), false)
  const tiles = phone.locator(".web-composer [data-file]")
  await tiles.nth(1).waitFor()
  assert.equal(await tiles.count(), 2, "two equal images, once each across files and items")
  assert.deepEqual(await message.evaluate(field => [field.selectionStart, field.selectionEnd]), [2, 5])
  assert.equal(await paste(1, "caption", true), true, "native text insertion remains enabled")
  await tiles.nth(2).waitFor()
  await phone.keyboard.insertText("awn")
  assert.equal(await message.inputValue(), "Drawn for the Fin")
  const remove = phone.getByRole("button", { name: "Remove image.png" })
  for (let i = 0; i < 3; i++) await remove.first().tap()
  await tiles.first().waitFor({ state: "detached" })
  assert.equal(await message.inputValue(), "Drawn for the Fin")
  const tablet = await context.newPage()
  await tablet.setViewportSize({ width: 1024, height: 768 })
  await tablet.goto("https://app.example.com/")
  await tablet.locator('[data-form="tablet"] .web-rail').waitFor()
  await tablet.setViewportSize({ width: 768, height: 1024 })
  await tablet.locator('[data-form="tablet"] .web-rail').waitFor()
  // A soft keyboard shrinks only the viewport. Playwright normally resizes the screen too.
  await tablet.evaluate(() => {
    Object.defineProperties(screen, { width: { value: 1024 }, height: { value: 768 } })
  })
  await tablet.setViewportSize({ width: 1024, height: 390 })
  await tablet.waitForFunction(() => innerHeight === 390)
  assert.equal(await tablet.locator(".web-app").getAttribute("data-form"), "tablet")
  assert.deepEqual(errors, [])
  console.log(`Phone loaded ${beforeList} bytes of gzipped JS, opened with ${first} rows, searched beyond them and reached all ${sessions.length} in order in each view.`)
} finally {
  await browser.close()
}
