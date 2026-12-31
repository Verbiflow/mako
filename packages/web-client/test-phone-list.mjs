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
    if (operation.op !== "host.live-read" && operation.op !== "host.live-fin") return
    const [conversation, thread] = operation.input.decode().args.map(arg => arg.value)
    let answer = null
    if (operation.op === "host.live-fin" && conversation === root.conversation && thread === fin.thread)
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
        base: null, permissions: [], requests: [{ id: id(999), text: "Review", attachments: [], status: "completed" }],
        blocks: [{ type: "user", text: "Review", requestId: id(999) }, { type: "text", text: row === ordinary ? "Thread result" : moved ? "Transferred result" : "Fin result" }],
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
  assert.deepEqual(errors, [])
  console.log(`Phone loaded ${beforeList} bytes of gzipped JS, opened with ${first} rows, searched beyond them and reached all ${sessions.length} in order in each view.`)
} finally {
  await browser.close()
}
