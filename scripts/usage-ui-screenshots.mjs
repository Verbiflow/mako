import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { capturedPage } from "./lib/test-window.mjs"

// The usage surfaces from `scripts/usage-check.html` (src/dev/usage-check.tsx),
// light and dark: the meter's popover for five kinds of harness reading (Cursor's itemized, Devin's credits) and an
// Apex's with its Fins' spend, the
// line offering another account at a plan limit, Settings › Usage (its cache savings, its share bars by type, a
// model's dialog opened by keyboard, its 90 days, a phone's width and three other locales), and the
// changes agents made (a Diagnostics readout). Checks
// what each must say and writes the screenshots into <out>.
//
//   node scripts/usage-ui-screenshots.mjs <out> [--port 20024]
if (process.versions.electron) {
  void shoot().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const args = process.argv.slice(2)
  const out = resolve(args.find((arg) => !arg.startsWith("--") && args[args.indexOf(arg) - 1] !== "--port") ?? "usage-screenshots")
  const port = Number(args[args.indexOf("--port") + 1]) || 20024
  const { createServer } = await import("vite")
  const { default: electronPath } = await import("electron")
  await mkdir(join(out, "electron"), { recursive: true })
  const server = await createServer({ server: { host: "127.0.0.1", port, strictPort: true, watch: null } })
  await server.listen()
  await writeFile(join(out, "electron", "package.json"), JSON.stringify({ name: "mako-usage-screenshots", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_USAGE_SHOTS: out, MAKO_USAGE_URL: `http://127.0.0.1:${port}/scripts/usage-check.html` }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(electronPath, [join(out, "electron")], { env, stdio: "inherit" })
    process.exitCode = await new Promise((done, fail) => {
      child.once("error", fail)
      child.once("exit", (code) => done(code ?? 1))
    })
  } finally {
    await server.close()
  }
  console.log(`Usage screenshots: ${out}`)
}

async function shoot() {
  const { app, BrowserWindow, nativeTheme } = await import("electron")
  const out = process.env.MAKO_USAGE_SHOTS
  app.setPath("userData", join(out, "electron", "profile"))
  await app.whenReady()
  const window = new BrowserWindow({ width: 1440, height: 1800, show: false, webPreferences: { contextIsolation: true, backgroundThrottling: false } })
  const page = window.webContents
  page.debugger.attach("1.3")
  const evaluate = (code) => page.executeJavaScript(code)
  const pause = (ms) => new Promise((done) => setTimeout(done, ms))
  const until = async (code, what) => {
    const end = Date.now() + 20_000
    while (!(await evaluate(code))) {
      if (Date.now() > end) throw new Error(`Timed out: ${what}`)
      await pause(50)
    }
  }
  const text = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ""`)
  const capture = async (name, selector) => {
    await evaluate("document.fonts.ready")
    await pause(300)
    const box = await evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.floor(r.x) - 16, y: Math.floor(r.y) - 16, width: Math.ceil(r.width) + 32, height: Math.ceil(r.height) + 32 } })()`)
    await writeFile(join(out, name), (await capturedPage(page, box)).toPNG())
  }
  for (const theme of ["light", "dark"]) {
    nativeTheme.themeSource = theme
    await window.loadURL(`${process.env.MAKO_USAGE_URL}?theme=${theme}`)
    // Tall enough that Settings › Usage, and the changes below it, are captured whole, at the Retina scale people see.
    await page.debugger.sendCommand("Emulation.setDeviceMetricsOverride", { width: 1440, height: 4000, deviceScaleFactor: 2, mobile: false })
    await until("Boolean(document.querySelector('[data-fixture-settings] [data-usage-total]'))", "Settings › Usage read the summary")
    const meters = await text("[data-fixture-meters]")
    assert.match(meters, /124K of 200K tokens in the window now/)
    assert.match(meters, /Claude Code’s own count for this session/)
    assert.match(meters, /Held 15.9K of 262K tokens before compacting\. Devin doesn't say what a compaction left/)
    assert.match(meters, /Cost at API list prices≈ \$0\.49/)
    assert.match(meters, /The side question isn't in these totals/)
    assert.doesNotMatch(await text("[data-fixture='devin']"), /\d+%/, "no fill is shown for a compaction nothing measured")
    // A seat billed in credits: its credits, in credits, beside Mako's estimate in dollars, never as Devin's dollars.
    const credited = await text("[data-fixture='devin-credits']")
    assert.match(credited, /Billed by Devin4\.50 credits/)
    assert.match(credited, /Last turn.*1\.50 credits/)
    assert.doesNotMatch(credited, /Cost, as Devin priced it/)
    // An Apex's popover: its own spend, then its Fins' in total, by Fin (one with Fins under it) and by model.
    await until("Boolean(document.querySelector(\"[data-fixture='apex'] [data-thread-spend]\"))", "the Apex's Fins' spend, read as code of its own")
    const apex = await text("[data-fixture='apex'] [data-thread-spend]")
    assert.match(apex, /With its FinsAt API prices/)
    assert.match(apex, /This Thread\$4\.86/)
    assert.match(apex, /composer-chips · and 2 Fins under it\$\d/)
    assert.match(apex, /Total≈ \$\d/, "a total with Mako's estimates in it is marked")
    assert.match(apex, /By modelclaude-opus-5-5/)
    assert.match(apex, /1 Fin not counted yet/)
    assert.equal(await evaluate("document.querySelectorAll(\"[data-fixture='claude'] [data-thread-spend]\").length"), 0, "a Thread with no Fins shows its own spend alone")
    await capture(`meter-apex-fins-${theme}.png`, "[data-fixture='apex']")
    await until("Boolean(document.querySelector(\"[data-fixture='cursor'] [data-context-categories]\"))", "Cursor's popover itemized its reading")
    const cursor = await text("[data-fixture='cursor']")
    assert.match(cursor, /85.4K of 300K tokens in the window now/)
    assert.match(cursor, /Summarized conversation/)
    // Each plan window's bar has a gap cut where an even pace would leave it; one clearly off it says which way.
    assert.equal(await evaluate("document.querySelectorAll(\"[data-fixture='codex'] [data-usage-meter] [data-pace-at]\").length"), 2, "both of Codex's windows have the pace's gap")
    assert.match(await text("[data-fixture='codex'] [data-usage-meter='Weekly']"), /ahead of pace/)
    assert.match(await text("[data-fixture='codex'] [data-usage-meter='5-hour']"), /behind pace/)
    // Settings › Usage pools a harness's accounts into one bar per window (#1950), each account's segment with its gap.
    assert.ok(await evaluate("document.querySelectorAll('[data-fixture-settings] [data-harness-pool] [data-pace-at]').length > 0"), "Settings › Usage's pooled bars have the pace's gap too")
    assert.match(await text("[data-fixture-limit]"), /work@example\.com is at 96% of its weekly limit · personal@example\.com is at 12%/)
    const settings = await text("[data-fixture-settings]")
    assert.match(await text("[data-usage-total]"), /^≈ \$[\d,]+$/, "the month's cost in whole dollars, marked as partly estimated")
    assert.match(settings, /at API prices in the last 30 days/)
    assert.match(settings, /Mako: Commit messages/)
    assert.match(settings, /No figure here is a bill/)
    // Devin's credits in Settings › Usage: in credits until the person sets what one costs them, then in dollars at that price too.
    const setPrice = (price) => evaluate(`(() => {
      const input = document.querySelector("[data-unit-price=credits]")
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(price)})
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })()`)
    await setPrice("")
    await until("!/at your price/.test(document.querySelector('[data-usage-billed]')?.textContent ?? '')", "Devin's credits without a price")
    const billed = await text("[data-usage-billed]")
    assert.match(billed, /Billed in credits/)
    assert.match(billed, /Devin[\d,]+\.\d{2} credits/)
    assert.match(billed, /bills in credits, not dollars/)
    await setPrice("0.04")
    await until("/at your price/.test(document.querySelector('[data-usage-billed]')?.textContent ?? '')", "Devin's credits in dollars at the price set")
    assert.match(await text("[data-usage-billed]"), /credits · \$[\d,.]+ at your price/)
    assert.match(await text("[data-fixture='devin-credits']"), /4\.50 credits · \$0\.18 at your price/)
    await capture(`settings-usage-billed-${theme}.png`, "[data-usage-billed]")
    // What the cache saved, a headline beside the total; the window's cost and tokens by type as share bars.
    assert.match(await text("[data-usage-savings-amount]"), /^≈ \$[\d,]+$/, "the cache's savings are Mako's estimate, marked")
    assert.match(await text("[data-usage-savings]"), /saved by the cache\d+% of input read from it/)
    const legend = (bar) => evaluate(`[...document.querySelectorAll("[data-usage-totals] [data-share-bar='${bar}'] [data-share-legend]")].map((item) => item.dataset.shareLegend)`)
    assert.deepEqual(await legend("Cost by type"), ["input", "cacheRead", "cacheWrite", "output", "unsplit"], "a cost no list price splits is its own part")
    assert.deepEqual(await legend("Tokens by type"), ["input", "cacheRead", "cacheWrite", "output"])
    assert.match(await text("[data-usage-totals] [data-share-bar='Cost by type']"), /Input≈ \$[\d,]+[\d.]+%/)
    assert.equal(await evaluate("document.querySelector(\"[data-usage-totals] [data-share-bar='Cost by type'] [aria-hidden]\") !== null"), true, "the bar is a picture of its legend")
    const shares = await evaluate(`[...document.querySelectorAll("[data-usage-totals] [data-share-bar='Tokens by type'] [data-share-segment]")].reduce((sum, segment) => sum + segment.getBoundingClientRect().width, 0)`)
    const barWidth = await evaluate(`document.querySelector("[data-usage-totals] [data-share-bar='Tokens by type'] [aria-hidden]").getBoundingClientRect().width`)
    assert.ok(Math.abs(shares + 3 - barWidth) < 1.5, `the segments fill the bar (${shares} of ${barWidth})`)
    await capture(`settings-usage-totals-${theme}.png`, "[data-usage-totals]")
    // A model's own dialog, by keyboard: Tab to its row, Enter opens it, Escape closes it and gives the row its focus back.
    await evaluate("document.querySelector('[data-usage-model-open]').focus()")
    await page.sendInputEvent({ type: "keyDown", keyCode: "Return" })
    await page.sendInputEvent({ type: "char", keyCode: "\r" })
    await page.sendInputEvent({ type: "keyUp", keyCode: "Return" })
    await until("Boolean(document.querySelector('[data-usage-model-dialog] [data-usage-chart=model]'))", "the model's dialog opened, its chart loaded")
    const dialog = await text("[data-usage-model-dialog]")
    assert.match(dialog, /^gpt-6\.1-sol/, "it names the model")
    assert.match(dialog, /Codex · \d+% of the cost in the last 30 days/)
    assert.match(dialog, /Cost≈ \$[\d,]+Tokens[\d.]+[KMB]Per 1M tokens≈ \$\d+\.\d{2}Cache hit\d+%/)
    assert.match(dialog, /Cost by type/)
    assert.equal(await evaluate("document.querySelectorAll('[data-usage-chart=model] [role=group] > div > div').length"), 30, "a bar for each of its days")
    assert.equal(await evaluate("Boolean(document.activeElement?.closest('[data-usage-model-dialog]'))"), true, "focus moves into the dialog")
    await capture(`usage-model-dialog-${theme}.png`, "[data-slot=anchored-popover]")
    await page.sendInputEvent({ type: "keyDown", keyCode: "Escape" })
    await until("!document.querySelector('[data-usage-model-dialog]')", "the dialog closed")
    assert.equal(await evaluate("document.activeElement?.hasAttribute('data-usage-model-open')"), true, "focus is back on the row")
    // A model no list price names opens with its tokens, its cost said unpriced.
    await evaluate("[...document.querySelectorAll('[data-usage-model-open]')].find((button) => button.textContent.startsWith('swe-1.6')).click()")
    await until("Boolean(document.querySelector('[data-usage-model-dialog] [data-usage-chart=model]'))", "the unpriced model's dialog")
    assert.match(await text("[data-usage-model-dialog]"), /CostUnpriced/)
    await page.sendInputEvent({ type: "keyDown", keyCode: "Escape" })
    await until("!document.querySelector('[data-usage-model-dialog]')", "the unpriced model's dialog closed")
    // The person's own price for it: its tokens then cost that, in every figure, marked as theirs.
    assert.match(await text("[data-usage-price='swe-1.6']"), /swe-1\.6Devin[\d.]+B tokens unpricedSet price/)
    await evaluate("document.querySelector(\"[data-usage-price='swe-1.6'] [data-usage-price-edit]\").click()")
    await until("Boolean(document.querySelector('[data-usage-price-editor]'))", "the price editor")
    const type = (field, value) => evaluate(`(() => {
      const input = document.querySelector("[data-usage-price-field=${field}]")
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(value)})
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })()`)
    assert.equal(await evaluate("document.querySelector('[data-usage-price-save]').disabled"), true, "no price until input and output have one")
    await type("input", "0.6")
    await type("output", "2.4")
    await type("cacheRead", "0.06")
    await capture(`settings-usage-price-editor-${theme}.png`, "[data-usage-prices]")
    await evaluate("document.querySelector('[data-usage-price-save]').click()")
    await until("Boolean(document.querySelector('[data-usage-own]'))", "the figures at the person's price")
    assert.match(await text("[data-usage-own]"), /At your prices≈ \$[\d,]+/)
    assert.match(await text("[data-usage-price='swe-1.6']"), /\$0\.60 in, \$2\.40 out per 1M≈ \$[\d,]+ at your price/)
    assert.equal(await evaluate("[...document.querySelectorAll('[data-usage-own-cost]')].length"), 1, "the model's row says it's at the person's price")
    assert.equal(await evaluate("[...document.querySelectorAll('[data-usage-sources] li')].some((row) => /Devin.*your price/.test(row.textContent))"), true)
    await capture(`settings-usage-own-price-${theme}.png`, "[data-usage-spend]")
    await evaluate("document.querySelector(\"[data-usage-price='swe-1.6'] [data-usage-price-edit]\").click()")
    await until("Boolean(document.querySelector('[data-usage-price-clear]'))", "the editor with its price")
    await evaluate("document.querySelector('[data-usage-price-clear]').click()")
    await until("!document.querySelector('[data-usage-own]')", "the price removed")
    // Ninety days, by the day.
    await evaluate("[...document.querySelectorAll('[aria-label=Window] button')].find((button) => button.textContent === '90 days').click()")
    await until("Boolean(document.querySelector('[data-usage-chart=quarter]'))", "the last 90 days")
    assert.equal(await evaluate("document.querySelectorAll('[data-usage-chart=quarter] [role=group] > div > div').length"), 90, "a bar for each of the 90 days")
    assert.match(await text("[data-fixture-settings]"), /at API prices in the last 90 days/)
    await capture(`settings-usage-quarter-${theme}.png`, "[data-usage-spend]")
    await evaluate("[...document.querySelectorAll('[aria-label=Window] button')].find((button) => button.textContent === '30 days').click()")
    await until("Boolean(document.querySelector('[data-usage-chart=month]'))", "back to 30 days")
    assert.equal(await evaluate("document.querySelectorAll('[data-usage-chart=month] [role=group] > div > div').length"), 30, "a bar for each of the month's days")
    // The readout names a day and adds its sources up to the day's total.
    await evaluate("document.querySelector('[data-usage-chart=month] [role=group]').focus()")
    await page.sendInputEvent({ type: "keyDown", keyCode: "Left" })
    await until("Boolean(document.querySelector('[data-usage-readout]'))", "the chart reads a day out")
    assert.match(await text("[data-usage-readout]"), /Total/)
    await capture(`settings-usage-readout-${theme}.png`, "[data-usage-spend]")
    await page.sendInputEvent({ type: "keyDown", keyCode: "Escape" })
    // Another window and measure read the same summary: nothing is asked of the host again.
    await evaluate("[...document.querySelectorAll('[aria-label=Window] button')].find((button) => button.textContent === '24 hours').click()")
    await until("Boolean(document.querySelector('[data-usage-chart=day]'))", "the last 24 hours, by the hour")
    assert.equal(await evaluate("document.querySelectorAll('[data-usage-chart=day] [role=group] > div > div').length"), 24)
    await evaluate("[...document.querySelectorAll('[aria-label=Measure] button')].find((button) => button.textContent === 'Tokens').click()")
    await until("/tokens$/.test(document.querySelector('[data-usage-total]')?.textContent ?? '')", "the total in tokens")
    await evaluate("[...document.querySelectorAll('[aria-label=\"Break down by\"] button')].find((button) => button.textContent === 'Hour').click()")
    await until("Boolean(document.querySelector('[data-usage-breakdown=period]'))", "the breakdown by hour")
    await capture(`settings-usage-day-tokens-${theme}.png`, "[data-usage-spend]")
    await evaluate("[...document.querySelectorAll('[aria-label=Window] button')].find((button) => button.textContent === '30 days').click()")
    await evaluate("[...document.querySelectorAll('[aria-label=Measure] button')].find((button) => button.textContent === 'Cost').click()")
    await evaluate("[...document.querySelectorAll('[aria-label=\"Break down by\"] button')].find((button) => button.textContent === 'Project').click()")
    await until("/more projects/.test(document.querySelector('[data-usage-breakdown=project]')?.textContent ?? '')", "the projects past the twelfth summed as one row")
    await until("Boolean(document.querySelector('[data-fixture-settings] [data-changes-total]'))", "the changes agents made (Settings › Maintenance) read")
    const changes = await text("[aria-labelledby='usage-changes']")
    assert.match(changes, /1,284 files/)
    assert.match(changes, /by 23 threads in the last 14 days/)
    assert.match(changes, /\+48,210 −17,932 lines/)
    assert.match(changes, /92% certain/)
    assert.match(changes, /Best guesses you put back3 of 41/)
    assert.match(changes, /Left behind, then brought9 of 58/)
    assert.match(changes, /~\/projects\/billing912 files/)
    await capture(`meter-popovers-${theme}.png`, "[data-fixture-meters]")
    // A long session's meter at the foot of a short window: the popover stops at the window's top, scrolls between its fixed reading and Compact.
    await page.debugger.sendCommand("Emulation.setDeviceMetricsOverride", { width: 1440, height: 460, deviceScaleFactor: 2, mobile: false })
    await evaluate("document.querySelector('[data-fixture-bounded] [data-context-meter]').click()")
    await until("Boolean(document.querySelector('[data-slot=popover-content] [data-context-categories]'))", "the long session's popover itemized its context")
    const bounded = await evaluate(`(() => {
      const panel = document.querySelector("[data-slot=popover-content]").getBoundingClientRect()
      const scroller = document.querySelector("[data-slot=popover-content] [data-usage-scroll]")
      const compact = document.querySelector("[data-slot=popover-content] [data-usage-details] > :last-child").getBoundingClientRect()
      return { top: panel.top, bottom: panel.bottom, height: innerHeight, scrolls: scroller.scrollHeight > scroller.clientHeight, compact: compact.height > 0 && compact.bottom <= panel.bottom + 0.5 && compact.top >= panel.top }
    })()`)
    assert.ok(bounded.top >= 0, `the popover starts inside the window (top ${bounded.top})`)
    assert.ok(bounded.bottom <= bounded.height, "and ends inside it")
    assert.ok(bounded.scrolls, "what the session grew scrolls inside the popover")
    assert.ok(bounded.compact, "Compact stays in view at the popover's foot")
    assert.equal(await evaluate("document.querySelectorAll('[data-slot=popover-content] details[open]').length"), 0, "item groups start folded")
    const box = await evaluate("(() => { const r = document.querySelector('[data-slot=popover-content]').getBoundingClientRect(); return { x: Math.floor(r.x) - 16, y: Math.max(0, Math.floor(r.y) - 16), width: Math.ceil(r.width) + 32, height: Math.ceil(r.height) + 32 } })()")
    await evaluate("document.fonts.ready")
    await pause(300)
    await writeFile(join(out, `meter-bounded-${theme}.png`), (await capturedPage(page, box)).toPNG())
    await page.sendInputEvent({ type: "keyDown", keyCode: "Escape" })
    await until("!document.querySelector('[data-slot=popover-content]')", "the popover closed")
    await page.debugger.sendCommand("Emulation.setDeviceMetricsOverride", { width: 1440, height: 4000, deviceScaleFactor: 2, mobile: false })
    await capture(`limit-offer-${theme}.png`, "[data-fixture-limit]")
    await capture(`settings-usage-${theme}.png`, "[data-fixture-settings]")
    // Below a Settings › Usage now taller than the window: brought into view, as a capture past the window's edge fails.
    await evaluate("document.querySelector(\"[aria-labelledby='usage-changes']\").scrollIntoView({ block: 'center' })")
    await capture(`settings-changes-${theme}.png`, "[aria-labelledby='usage-changes']")
    await evaluate("window.scrollTo(0, 0)")
    // At a phone's width: the same section, its share bars and legend wrapping, nothing cut.
    await window.loadURL(`${process.env.MAKO_USAGE_URL}?theme=${theme}&form=phone`)
    await page.debugger.sendCommand("Emulation.setDeviceMetricsOverride", { width: 390, height: 3400, deviceScaleFactor: 2, mobile: true })
    await until("Boolean(document.querySelector('[data-fixture-phone] [data-usage-total]'))", "Settings › Usage at a phone's width")
    assert.equal(await evaluate("[...document.querySelectorAll('[data-fixture-phone] [data-share-legend]')].every((item) => item.getBoundingClientRect().right <= 390)"), true, "every legend fits the phone's width")
    assert.equal(await evaluate("document.documentElement.scrollWidth <= 390"), true, "nothing scrolls sideways")
    await capture(`settings-usage-phone-${theme}.png`, "[data-fixture-phone] [data-usage-spend]")
  }
  // The same figures in three other locales: their separators and compact units, still in tabular columns.
  nativeTheme.themeSource = "light"
  for (const locale of (process.env.MAKO_USAGE_LOCALES ?? "de-DE,fr-FR,ja-JP").split(",").filter(Boolean)) {
    await page.debugger.sendCommand("Emulation.setLocaleOverride", { locale })
    await window.loadURL(`${process.env.MAKO_USAGE_URL}?theme=light`)
    await page.debugger.sendCommand("Emulation.setDeviceMetricsOverride", { width: 1440, height: 4000, deviceScaleFactor: 2, mobile: false })
    await until("Boolean(document.querySelector('[data-fixture-settings] [data-usage-total]'))", `Settings › Usage in ${locale}`)
    const total = await text("[data-usage-total]")
    if (locale === "de-DE") assert.match(total, /^≈ [\d.]+\u00a0\$$/, "German puts the dollar after, groups by dots")
    if (locale === "fr-FR") assert.match(total, /^≈ [\d\u202f]+\u00a0\$$/, "French groups by narrow spaces")
    if (locale === "ja-JP") assert.match(total, /^≈ \$[\d,]+$/, "Japanese puts the dollar first")
    // Right-aligned figures in a column end on one edge.
    const edges = await evaluate("[...document.querySelectorAll('[data-usage-breakdown] tbody tr td:nth-child(4)')].map((cell) => Math.round(cell.getBoundingClientRect().right))")
    assert.equal(new Set(edges).size, 1, `the tokens column ends on one edge in ${locale}`)
    await capture(`settings-usage-${locale}.png`, "[data-usage-spend]")
  }
  await page.debugger.sendCommand("Emulation.setLocaleOverride", {})
  app.exit(0)
}
