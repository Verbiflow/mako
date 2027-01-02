import { checkPageMaterial } from "./lib/list-page-material.mjs"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { electronExit, guardElectronCheck } from "./lib/electron-check.mjs"
import { testScratch } from "./lib/test-scratch.mjs"
import { capturedPage, navigate } from "./lib/test-window.mjs"

/**
 * The Pull requests panel on the mock bridge (`?mock`), whose project holds three repositories: `acme/api` and
 * `acme/web` list, `acme/infra` can't be read. The tab reads "3 needs you" in the attention hue; rows sit in their
 * sections by next step, coded `name#n`, each saying what's in its way; the failed repository is one line with its one
 * fix; merged shows its latest few and closed folds; the keys walk, step between sections (opening a folded one), and switch to Issues; an issue counts and lists its linked Threads, and T starts a Thread holding its chip. `--url <base>` uses a running Vite server. Run by hand: `npm run test:pulls-ui`.
 */

if (process.versions.electron) {
  void check().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const given = process.argv.indexOf("--url")
  const root = testScratch("mako-pulls-ui-")
  let server
  let base = given > 0 ? process.argv[given + 1] : undefined
  if (!base) {
    const { uiVite } = await import("./lib/ui-vite.mjs")
    server = await uiVite({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**"] } } })
    await server.listen()
    base = server.resolvedUrls.local[0]
  }
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-pulls-ui", main: fileURLToPath(import.meta.url) }))
  const shots = process.argv.indexOf("--shots")
  const env = { ...process.env, MAKO_UI_TEST_ROOT: root, MAKO_UI_TEST_URL: base, ...(shots > 0 && { MAKO_PULLS_SHOTS: resolve(process.argv[shots + 1]) }) }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((done, fail) => {
      child.once("error", fail)
      child.once("exit", (code, signal) => done(electronExit("The pull requests UI check", code, signal)))
    })
  } finally {
    await server?.close()
  }
}

async function check() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_UI_TEST_ROOT
  const base = process.env.MAKO_UI_TEST_URL.replace(/\/$/, "")
  app.setPath("userData", join(root, "profile"))
  await app.whenReady()
  const window = new BrowserWindow({ width: 1440, height: 900, show: false, webPreferences: { backgroundThrottling: false } })
  const page = window.webContents
  const guard = guardElectronCheck({ app, page, name: "The pull requests UI check", ms: 180_000 })
  page.debugger.attach("1.3")
  const evaluate = (code) => page.executeJavaScript(code)
  const until = async (code, label = code) => {
    guard.at(label)
    const deadline = Date.now() + 30_000
    while (!(await evaluate(code).catch(() => false))) {
      if (Date.now() > deadline) {
        await writeFile(join(root, "failure.png"), (await capturedPage(page)).toPNG())
        throw new Error(`Timed out waiting for ${label}`)
      }
      await new Promise((done) => setTimeout(done, 50))
    }
  }
  const click = async (selector) => {
    await until(`Boolean(document.querySelector(${JSON.stringify(selector)}))`, selector)
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).click(); true`)
  }
  const key = async (key) => {
    for (const type of ["keyDown", "keyUp"]) await page.debugger.sendCommand("Input.dispatchKeyEvent", { type, key, text: type === "keyDown" && key.length === 1 ? key : undefined, windowsVirtualKeyCode: key === "Enter" ? 13 : key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0 })
  }
  await window.loadURL("about:blank")
  await page.debugger.sendCommand("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
  await navigate(window, `${base}/?mock`).catch((error) => { if (!/ERR_ABORTED|ERR_FAILED/.test(String(error))) throw error })
  await until("Boolean(document.querySelector('[data-side-rail] [data-surface-id=pulls]'))", "the Pull requests tab")

  // The tab: beside Changes, reading who needs the person in the attention hue.
  const tabs = await evaluate("[...document.querySelectorAll('[data-side-rail] [data-surface-id]')].map((row) => row.dataset.surfaceId)")
  assert.equal(tabs[tabs.indexOf("changes") + 1], "pulls", "Pull requests sits beside Changes")
  await until("/3 needs you|^3$/.test(document.querySelector('[data-surface-id=pulls] [data-tab-reading]')?.innerText ?? '')", "the tab's reading")
  const hue = await evaluate(`(() => {
    const probe = document.createElement('span'); probe.className = 'text-attention'; document.body.append(probe)
    const attention = getComputedStyle(probe).color; probe.remove()
    return getComputedStyle(document.querySelector('[data-surface-id=pulls] [data-tab-reading]')).color === attention
  })()`)
  assert.ok(hue, "needs you reads in the attention hue")

  // The panel: sections in order, name#n codes, the failed repository as one line with its fix.
  await click("[data-side-rail] [data-surface-id=pulls]")
  await until("document.querySelectorAll('[data-pulls-panel] [data-pull]').length > 0", "the panel's rows")
  const sections = await evaluate("[...document.querySelectorAll('[data-pulls-panel] [data-list-section]')].map((section) => section.dataset.listSection + (section.dataset.folded ? ' (folded)' : ''))")
  assert.deepEqual(sections, ["Ready to merge", "Needs attention", "Waiting on checks", "Waiting on review", "Draft", "Merged", "Closed (folded)"], "the sections by next step; Merged open on its latest few, Closed folded")
  assert.equal(await evaluate("document.querySelectorAll('[data-pulls-panel] [data-list-section=\"Merged\"] [data-pull]').length"), 2, "both merged pull requests, under the few the panel shows")
  const counts = await evaluate("[...document.querySelectorAll('[data-pulls-panel] [data-list-section]')].map((section) => `${section.dataset.listSection} ${section.querySelector('h2 .tabular')?.textContent}`)")
  assert.deepEqual(counts.slice(0, 5), ["Ready to merge 2", "Needs attention 4", "Waiting on checks 1", "Waiting on review 1", "Draft 1"], "each section counts its rows")
  const codes = await evaluate("[...document.querySelectorAll('[data-pulls-panel] [data-list-section=\"Needs attention\"] [data-pull]')].map((row) => row.innerText.split('\\n').filter(Boolean)[0])")
  assert.deepEqual(codes, ["web#90", "api#412", "web#93", "api#77"], "a project of several repositories names each row's repository, most recently updated first")
  const notes = await evaluate("Object.fromEntries([...document.querySelectorAll('[data-pulls-panel] [data-pull]')].map((row) => [row.dataset.pull, row.querySelector('[data-pull-note]')?.textContent ?? null]))")
  assert.equal(notes["acme/web#90"], "Review requested")
  assert.equal(notes["acme/api#412"], "Checks failing")
  assert.equal(notes["acme/web#93"], "Conflicts", "a conflict with its base says so")
  assert.equal(notes["acme/api#77"], "Changes requested")
  assert.equal(notes["acme/api#416"], "Review required", "held by branch rules, waiting on a review")
  assert.equal(notes["acme/web#88"], "Approved")
  const problem = await evaluate("document.querySelector('[data-pulls-panel] [data-board-problem]')?.innerText")
  assert.match(problem, /acme\/infra couldn't be read: this login can't see it\s*Open on GitHub/, "the failed repository is one line with its one fix")
  assert.equal(await evaluate("document.querySelectorAll('[data-pulls-panel] [data-board-problem]').length"), 1, "only the failed repository says so")
  assert.equal(await evaluate("Boolean(document.querySelector('[data-board-footer]'))"), false, "no footer under the list")
  // No header row in the panel: Issues and Read again stand at the tab bar's end, how fresh it is in Read again's tooltip.
  assert.equal(await evaluate("Boolean(document.querySelector('[data-pulls-panel] [role=tablist], [data-pulls-header]'))"), false, "no second row of tabs in the panel")
  assert.match(await evaluate("document.querySelector('[data-side-rail] [data-tab-actions] [data-board-freshness]').dataset.boardFreshness"), /^read /, "how fresh it is, in Read again's tooltip")
  await click("[data-side-rail] [data-pulls-issues]")
  await until("document.querySelectorAll('[data-pulls-panel] [data-issue]').length > 0 && document.querySelector('[data-pulls-issues]').getAttribute('aria-pressed') === 'true'", "Issues by its toggle, lit")
  await click("[data-side-rail] [data-pulls-issues]")
  await until("document.querySelectorAll('[data-pulls-panel] [data-pull]').length > 0", "and back to pull requests")
  const marks = await evaluate("Object.fromEntries([...document.querySelectorAll('[data-pulls-panel] [data-pull]')].map((row) => [row.dataset.pull, [...row.querySelectorAll('svg')].filter((svg) => !svg.closest('[data-row-actions]')).length]))")
  assert.equal(marks["acme/api#418"], 1, "a ready row's one mark is its glyph: passing checks and a second pull request icon aren't drawn again")

  // Keys while the panel holds focus: j walks, ] and [ step between sections, ] into a folded one opens it, a folded
  // section opens on its header, 2 switches to Issues.
  const panelSelected = "document.querySelector('[data-pulls-panel] [data-selected]')?.dataset.pull"
  await evaluate("document.querySelector('[data-pulls-panel] [data-pull]').focus(); document.querySelector('[data-pulls-panel] [data-pull]').click(); true")
  await until(`${panelSelected} === 'acme/api#418'`, "the first row selected")
  await key("j")
  await until(`${panelSelected} === 'acme/web#88'`, "j selects the next row")
  await key("]")
  await until(`${panelSelected} === 'acme/web#90'`, "] steps to the next section's first row")
  await key("[")
  await until(`${panelSelected} === 'acme/api#418'`, "[ steps back to the previous section's first row")
  for (const next of ["acme/web#90", "acme/api#415", "acme/api#416", "acme/web#91"]) {
    await key("]")
    await until(`${panelSelected} === '${next}'`, `] reaches ${next}`)
  }
  await key("]")
  await until(`${panelSelected} === 'acme/api#409' && !document.querySelector('[data-pulls-panel] [data-list-section="Merged"]').dataset.folded`, "] into Merged lands on its first row")
  await click("[data-pulls-panel] [data-list-section='Closed'] h2 button")
  await until("!document.querySelector('[data-pulls-panel] [data-list-section=\"Closed\"]').dataset.folded", "the closed section opens on its header")
  await key("2")
  await until("document.querySelectorAll('[data-pulls-panel] [data-issue]').length === 3", "the Issues view, its closed folded")
  const issueSections = await evaluate("[...document.querySelectorAll('[data-pulls-panel] [data-list-section]')].map((section) => section.dataset.listSection)")
  assert.deepEqual(issueSections, ["Assigned to you", "Open", "Recently closed"], "issues in their sections")
  await key("1")
  await until("document.querySelectorAll('[data-pulls-panel] [data-pull]').length > 0", "back to pull requests")

  await writeFile(join(root, "panel.png"), (await capturedPage(page)).toPNG())

  // The page: the rail's row opens it over the conversation, across projects, the same sections; a row previews, Enter
  // opens the pull request as a tab, Escape goes back.
  await click('[data-rail-top-row="pulls"]')
  await until("document.querySelectorAll('[data-pulls-page] [data-pull]').length > 0", "the page's rows")
  assert.equal(await evaluate("document.querySelector('[data-workbench]').offsetWidth"), 0, "Pull requests replaces the workbench")
  assert.match(await evaluate("document.querySelector('[data-pulls-page] [data-list-summary]').innerText"), /3 need you · 9 open · 3 repositories in \d+ projects/, "the page's summary")
  assert.deepEqual(
    await evaluate("[...document.querySelectorAll('[data-pulls-page] [data-list-section]')].map((section) => section.dataset.listSection).slice(0, 5)"),
    ["Ready to merge", "Needs attention", "Waiting on checks", "Waiting on review", "Draft"],
    "the page's sections are the panel's"
  )
  assert.match(await evaluate("document.querySelector('[data-pulls-page] [data-board-problem]').innerText"), /acme\/infra couldn't be read/, "the page says the failed repository too")
  const chosen = await evaluate(`(() => {
    const rows = [...document.querySelectorAll('[data-pulls-page] [data-pull]')].filter(row => !row.closest('[inert]'))
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async text => { window.copied = text } } })
    rows[0].dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }))
    rows[2].dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }))
    return rows.slice(0, 3).map(row => row.querySelector('[data-list-check]').dataset.listCheck)
  })()`)
  await until(`Boolean(document.querySelector('[data-list-bulk="3"]'))`, "Ctrl-click and Shift-click select a range")
  await click("[data-list-bulk] button")
  await until("Boolean(window.copied) && !document.querySelector('[data-list-bulk]')", "copy succeeds and clears")
  assert.equal(await evaluate("delete navigator.clipboard; window.copied"), chosen.join("\n"), "links in page order")
  await evaluate("document.querySelector('[data-pulls-page] [data-pull=\"acme/api#412\"]').click(); true")
  await until("document.querySelector('[data-board-preview]')?.dataset.boardPreview === 'acme/api#412'", "the preview")
  assert.ok(await evaluate(`document.querySelector('[data-pulls-page] [data-pull-author]')?.innerText && document.querySelector('[data-board-preview]').innerText.includes("Open diff")`), "the page identifies authors and offers the diff")
  await until("/lint/.test(document.querySelector('[data-board-preview]').innerText) && /Retries now back off/.test(document.querySelector('[data-board-preview]').innerText)", "the preview's checks and description")
  assert.ok(await evaluate("Boolean(document.querySelector('[data-board-preview] details[open]'))"), "failed checks are expanded")
  await key("Enter")
  await until("[...document.querySelectorAll('[role=tab]')].some((tab) => /api#412/.test(tab.textContent))", "the pull request's tab")
  await click('[data-rail-top-row="pulls"]')
  await until("Boolean(document.querySelector('[data-pulls-page]'))", "the page again")
  await key("Escape")
  await until("!document.querySelector('[data-pulls-page]')", "Escape puts the page away")
  console.log("Pull requests page: summary, sections, the failed line, preview, Enter as a tab, Escape passed")

  // Issues: a row counts the Threads linked to it; its preview lists them, each with its status and how it was linked,
  // and T starts a Thread in its project, the issue's chip with its description in the new Thread's composer.
  await click('[data-rail-top-row="pulls"]')
  await until("document.querySelectorAll('[data-pulls-page] [data-pull]').length > 0", "the page again, for issues")
  await click('[data-pulls-page] [data-list-view="issues"]')
  await until("document.querySelectorAll('[data-pulls-page] [data-issue]').length > 0", "the page's issues")
  assert.equal(await evaluate("document.querySelector('[data-pulls-page] [data-issue=\"acme/api#501\"] [data-issue-threads]')?.dataset.issueThreads"), "2", "an issue counts its linked Threads")
  assert.equal(await evaluate("document.querySelector('[data-pulls-page] [data-issue=\"acme/web#140\"] [data-issue-threads]')"), null, "one with none says nothing")
  await evaluate("document.querySelector('[data-pulls-page] [data-issue=\"acme/api#501\"]').click(); true")
  await until("document.querySelectorAll('[data-board-preview] [data-issue-thread]').length === 2", "the issue's Threads in its preview")
  const issuePreview = await evaluate("document.querySelector('[data-board-preview]').innerText")
  assert.match(issuePreview, /Back off webhook retries\s*In review · started here/, "each Thread with its status and how it was linked")
  assert.match(issuePreview, /payments outage/, "the issue's description")
  assert.match(issuePreview, /Start a Thread/, "and the way to start one")
  await key("t")
  await until("!document.querySelector('[data-pulls-page]')", "T puts the page away")
  await until("[...document.querySelectorAll('[data-composer] [data-context-chip=\"issue\"]')].some((chip) => /501 Webhook retries/.test(chip.textContent))", "the issue's chip in the new Thread's composer")
  console.log("Issues: linked Threads counted and listed, T starts a Thread holding the issue's chip passed")

  // The page and the panel in each theme, for a reader's eye: a row of Needs attention previewed.
  const shots = process.env.MAKO_PULLS_SHOTS
  if (shots) {
    const { mkdir } = await import("node:fs/promises")
    const { nativeTheme } = await import("electron")
    await mkdir(shots, { recursive: true })
    for (const theme of ["light", "dark"]) {
      nativeTheme.themeSource = theme
      await navigate(window, `${base}/?mock`).catch((error) => { if (!/ERR_ABORTED|ERR_FAILED/.test(String(error))) throw error })
      const clearToasts = () => evaluate('document.querySelectorAll("[data-sonner-toast]").forEach(toast => toast.remove())')
      await click('[data-rail-top-row="pulls"]')
      await until("document.querySelectorAll('[data-pulls-page] [data-pull]').length > 0", `the page (${theme})`)
      await evaluate("document.querySelector('[data-pulls-page] [data-pull=\"acme/api#412\"]').click(); true")
      await until("/Retries now back off/.test(document.querySelector('[data-board-preview]')?.innerText ?? '')", `the preview (${theme})`)
      await evaluate("document.fonts.ready.then(() => true)")
      await clearToasts()
      await checkPageMaterial(evaluate, until, "[data-pulls-page]", theme)
      await writeFile(join(shots, `pulls-page-${theme}.png`), (await capturedPage(page)).toPNG())
      await click('[data-pulls-page] [data-list-view="issues"]')
      await until("document.querySelectorAll('[data-pulls-page] [data-issue]').length > 0", `the issues (${theme})`)
      await evaluate("document.querySelector('[data-pulls-page] [data-issue=\"acme/api#501\"]').click(); true")
      await until("document.querySelectorAll('[data-board-preview] [data-issue-thread]').length === 2", `the issue's preview (${theme})`)
      await clearToasts()
      await checkPageMaterial(evaluate, until, "[data-pulls-page]", theme)
      await writeFile(join(shots, `issues-page-${theme}.png`), (await capturedPage(page)).toPNG())
      await key("Escape")
      await until("!document.querySelector('[data-pulls-page]')", `the page away (${theme})`)
      await click("[data-side-rail] [data-surface-id=pulls]")
      await until("document.querySelectorAll('[data-pulls-panel] [data-pull]').length > 0", `the panel (${theme})`)
      await clearToasts()
      await new Promise((done) => setTimeout(done, 500))
      const box = await evaluate("(() => { const r = document.querySelector('[data-pulls-panel]').getBoundingClientRect(); return { x: Math.floor(r.x), y: Math.floor(r.y), width: Math.ceil(r.width), height: Math.ceil(r.height) } })()")
      await writeFile(join(shots, `pulls-panel-${theme}.png`), (await capturedPage(page, box)).toPNG())
    }
    console.log(`Pull requests screenshots: ${shots}`)
  }
  console.log(`Pull requests UI: the tab's reading, sections, name#n codes, a failed repository's one line, keys and Issues passed (${root})`)
  app.exit(0)
}
