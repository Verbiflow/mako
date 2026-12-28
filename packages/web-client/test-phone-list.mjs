import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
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
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  const errors = []
  let scripts = 0
  let beforeList
  page.on("pageerror", (error) => errors.push(error.message))
  await page.routeWebSocket("**/*", () => {})
  await page.route("**/*", (route) => {
    const path = new URL(route.request().url()).pathname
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
    if (path === "/v1/devices") return route.fulfill({ json: { devices: [device] } })
    if (path === "/v1/preferences") return route.fulfill({ json: { preferences: {}, revision: 0 } })
    if (!/^\/[\w.-]+\.(js|css)$|^\/fonts\/[\w.-]+\.woff2$/.test(path)) return route.abort()
    const file = fileURLToPath(new URL(`./dist${path}`, import.meta.url))
    if (beforeList === undefined && path.endsWith(".js")) scripts += gzipSync(readFileSync(file)).length
    return route.fulfill({ path: file })
  })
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
  assert.deepEqual(errors, [])
  console.log(`Phone loaded ${beforeList} bytes of gzipped JS, opened with ${first} rows, searched beyond them and reached all ${sessions.length} in order in each view.`)
} finally {
  await browser.close()
}
