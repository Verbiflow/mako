import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { electronExit, guardElectronCheck } from "./lib/electron-check.mjs"
import { testScratch } from "./lib/test-scratch.mjs"
import { capturedPage, navigate } from "./lib/test-window.mjs"

/**
 * The right rail and the tab model on the mock bridge's Apex (`?mock&app=apex`), the web desk and the phone. The rail
 * is one bar of tabs on the left rail's tone, a tab a surface in a fixed order: its icon, and only the open tab its name
 * (gone first as the bar narrows, then the counts), counts after them, needs-you in the attention hue, a switch that
 * keeps the bar still, arrows between tabs, Agents offered only with someone to show; Changes counts its lines in its own header, beside the
 * branch chip that opens push and history. Changes is a list and a diff opens as
 * a tab; a Fin has no tab until it's opened, then one, and giving it up leaves none. In a laptop's browser the rail is
 * Changes and Files the same way, past the shell's gutter with no line, and the phone draws no chip per Fin.
 * Screenshots land in the printed directory. `--url <base>` uses a running Vite server instead of starting one.
 */

if (process.versions.electron) {
  void check().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const given = process.argv.indexOf("--url")
  const root = testScratch("mako-side-rail-ui-")
  let server
  let base = given > 0 ? process.argv[given + 1] : undefined
  if (!base) {
    const { uiVite } = await import("./lib/ui-vite.mjs")
    server = await uiVite({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**"] } } })
    await server.listen()
    base = server.resolvedUrls.local[0]
  }
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-side-rail-ui", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_UI_TEST_ROOT: root, MAKO_UI_TEST_URL: base }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((done, fail) => {
      child.once("error", fail)
      child.once("exit", (code, signal) => done(electronExit("The right rail UI check", code, signal)))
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
  const guard = guardElectronCheck({ app, page, name: "The right rail UI check", ms: 240_000 })
  page.debugger.attach("1.3")
  /** The viewport drawn at, whatever the screen: a runner's 1024 px one clamps the window, and there the rail covers the chat. A page first: emulating a window that has drawn nothing crashes. */
  const viewport = async (width, height) => {
    await window.loadURL("about:blank")
    await page.debugger.sendCommand("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: false })
  }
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
  const load = async (path) => {
    await navigate(window, `${base}${path}`).catch((error) => {
      if (!/ERR_ABORTED|ERR_FAILED/.test(String(error))) throw error
    })
  }
  const capture = async (name) => {
    await evaluate("new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))")
    await writeFile(join(root, name), (await capturedPage(page)).toPNG())
  }
  const seen = (selector) => until(`Boolean(document.querySelector(${JSON.stringify(selector)}))`, selector)
  const click = async (selector) => {
    await seen(selector)
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).click(); true`)
  }
  const press = async (selector) => {
    await seen(selector)
    await evaluate(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); node.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, detail: 1 })); node.click(); return true })()`)
  }
  // The tab bar never scrolls or clips: every tab inside it, whatever its readings had to give up to fit.
  const tabsFit = (scope = ".companion-panel") => evaluate(`(() => {
    const bar = document.querySelector(${JSON.stringify(scope)} + ' [data-side-rail]')
    const r = bar.getBoundingClientRect()
    const clipped = [...bar.querySelectorAll('[role=tab]')].filter((tab) => { const t = tab.getBoundingClientRect(); return t.left < r.left - 0.5 || t.right > r.right + 0.5 }).map((tab) => tab.dataset.surfaceId)
    return { scrolls: bar.scrollWidth > bar.clientWidth + 0.5, clipped, fit: bar.dataset.fit, width: Math.round(r.width) }
  })()`)
  const assertFits = async (label, scope) => {
    const fit = await tabsFit(scope)
    assert.equal(fit.scrolls, false, `${label}: the tab bar doesn't scroll (${JSON.stringify(fit)})`)
    assert.deepEqual(fit.clipped, [], `${label}: no tab clipped (${JSON.stringify(fit)})`)
    return fit
  }
  // The tabs that show their name on screen: only ever the open one.
  const namedTabs = () => evaluate("[...document.querySelectorAll('[data-side-rail] [role=tab]')].filter((tab) => tab.querySelector('[data-tab-name]')).map((tab) => tab.dataset.surfaceId)")
  const rowIds = () => evaluate("[...document.querySelectorAll('[data-side-rail] [data-surface-id]')].map((row) => row.dataset.surfaceId)")
  const selectedRow = () => evaluate("document.querySelector('[data-side-rail] [aria-selected=true]')?.dataset.surfaceId")

  // The Apex, its twelve Fins, and the rail as a first boot opens it.
  await viewport(1440, 900)
  await load("/?mock&app=apex")
  await until("Boolean(document.querySelector('.thread-jump-scope [data-apex-row] [data-apex-ask]'))", "the Apex in the rail")
  await evaluate("document.querySelector('.thread-jump-scope [data-apex-row]').click(); true")
  await until("Boolean(document.querySelector('[data-shiver]'))", "the Shiver card")
  await until("Boolean(document.querySelector('[data-side-rail]'))", "the right rail")

  // The composer on screen marks words written into it as taken, so Setup's "Add to setup" counts only a real draft.
  await until("Boolean(document.querySelector('[data-composer] textarea'))", "the composer")
  assert.equal(await evaluate("window.dispatchEvent(new CustomEvent('mako:compose', { detail: { text: '' }, cancelable: true }))"), false, "the composer took the words")

  // A row a surface, in their order, with Agents' Fins there to show.
  assert.deepEqual(await rowIds(), ["changes", "files", "control", "agents", "setup"], "the surfaces, in their fixed order")
  assert.equal(await evaluate("document.querySelector('[data-side-rail]').getAttribute('aria-orientation')"), "horizontal")
  // An Apex's rail opens on its Overview, over what the rail last showed; Changes is a press away, and kept for the Thread.
  assert.equal(await selectedRow(), "agents", "an Apex's rail opens on its Overview")
  assert.match(await evaluate("document.querySelector('[data-side-rail] [data-surface-id=agents]').getAttribute('aria-label')"), /^Overview, 2 need you$/, "named so on an Apex, its reading's words in its name")
  await until("Boolean(document.querySelector('.companion-panel [data-apex-fins]'))", "the Overview's Fins")
  await click("[data-side-rail] [data-surface-id=changes]")
  await until("document.querySelector('[data-side-rail] [aria-selected=true]')?.dataset.surfaceId === 'changes'", "Changes from its row")
  assert.equal(await selectedRow(), "changes", "the rail on Changes once it's picked")

  // Tabs: one 40px bar of 28px tabs, a 16px icon each and only the open tab's name; the open one on the selected fill, the rest muted.
  // Read once the bar's transitions have finished: five runners read Changes' background as `oklab(0 0 0 / 0)`, the
  // first step of a colour easing from transparent, right as it opened. A failure says what was running as it was read.
  const tabs = await evaluate(`(async () => {
    const bar = document.querySelector('[data-side-rail]')
    const easing = bar.getAnimations({ subtree: true })
    const caught = getComputedStyle(bar.querySelector('[data-surface-id=changes]')).backgroundColor
    await Promise.all(easing.map((animation) => animation.finished.catch(() => undefined)))
    const probe = document.createElement('span')
    probe.className = 'bg-fill-selected text-muted-foreground'
    document.body.append(probe)
    const raised = getComputedStyle(probe).backgroundColor
    const muted = getComputedStyle(probe).color
    probe.remove()
    const tab = (id) => { const node = bar.querySelector('[data-surface-id=' + id + ']'); const style = getComputedStyle(node); const icon = node.querySelector('svg')?.getBoundingClientRect(); return { height: node.getBoundingClientRect().height, width: node.getBoundingClientRect().width, icon: icon && Math.round(icon.width), words: [...node.childNodes].filter((child) => child.nodeType === 3).map((child) => child.textContent).join('').trim(), background: style.backgroundColor, color: style.color, icons: node.querySelectorAll('svg').length, top: Math.round(node.getBoundingClientRect().top) } }
    const shell = (node) => { while (node && getComputedStyle(node).backgroundColor === 'rgba(0, 0, 0, 0)') node = node.parentElement; return getComputedStyle(node).backgroundColor }
    return { easing: easing.length, caught, bar: bar.getBoundingClientRect().height, changes: tab('changes'), files: tab('files'), raised, muted, panel: getComputedStyle(document.querySelector('.companion-panel')).backgroundColor, leftTone: shell(document.querySelector('[data-rail-top-row="inbox"]')) }
  })()`)
  assert.equal(tabs.bar, 40, "a 40px bar")
  assert.equal(tabs.changes.height, 28, "28px tabs")
  assert.equal(tabs.changes.icons, 1, "Changes leads with its icon")
  assert.equal(tabs.files.icons, 1, "Files leads with its icon")
  assert.equal(tabs.changes.icon, 16, "a 16px icon")
  assert.equal(await evaluate("document.querySelector('[data-side-rail] [data-surface-id=changes] [data-tab-name]')?.textContent"), "Changes", "the open tab says its name")
  assert.deepEqual(await namedTabs(), ["changes"], "and no other tab says its")
  assert.equal(tabs.files.words, "", "Files is its icon alone")
  assert.equal(tabs.changes.top, tabs.files.top, "on one line")
  assert.equal(tabs.changes.background, tabs.raised, `the open tab on the selected fill (${tabs.easing} transitions running as it was read, its background then ${tabs.caught})`)
  assert.equal(tabs.files.color, tabs.muted, "the others muted")
  assert.equal(tabs.panel, tabs.leftTone, "the panel is the shell, as the left rail is")
  await capture("desk-changes.png")
  // The left rail's rows are the same component, and still do what they say.
  const inbox = `document.querySelector('[data-rail-top-row="inbox"]')`
  await click('[data-rail-top-row="inbox"]')
  await until(`${inbox}.dataset.open === 'true'`, "the Inbox from its row")
  await click('[data-rail-top-row="inbox"]')
  await until(`!${inbox}.dataset.open`, "the Inbox away")

  // Readings: Changes counts its files beside its icon, its header the lines; who needs the person on Agents, in the
  // hue that means it. A tab's name says what its count stands for.
  assert.match(await evaluate("document.querySelector('[data-surface-id=changes]').getAttribute('aria-label')"), /^Changes, \d+ files? changed$/, "Changes named with its files")
  assert.match(await evaluate("document.querySelector('[data-surface-id=changes] [data-tab-reading]')?.textContent ?? ''"), /^\d+$/, "and their count beside its icon")
  await until("/\\+141\\s+−246/.test(document.querySelector('[data-changes-header]')?.innerText ?? '')", "the lines changed in the Changes header")
  const agents = await evaluate(`(() => {
    const row = document.querySelector('[data-surface-id=agents]')
    const needs = row.querySelector('[data-tab-reading]')
    const probe = document.createElement('span')
    probe.className = 'text-attention'
    document.body.append(probe)
    const attention = getComputedStyle(probe).color
    probe.remove()
    return { color: needs && getComputedStyle(needs).color, attention }
  })()`)
  assert.equal(agents.color, agents.attention, "needs you reads in the attention hue")

  // Under the pointer a tab names itself and its key; what its count stands for is only in its accessible name.
  const box = await evaluate("(() => { const r = document.querySelector('[data-side-rail] [data-surface-id=agents]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()")
  await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x, y: box.y })
  await until("/Overview/.test(document.querySelector('[data-tab-tooltip]')?.innerText ?? '')", "the Overview tab's tooltip")
  const tip = await evaluate("document.querySelector('[data-tab-tooltip]').innerText.replace(/\\s+/g, ' ')")
  assert.match(tip, /^Overview.*⇧/, "its name and its key")
  assert.doesNotMatch(tip, /need you/, "and no sentence of what the count stands for")
  await capture("desk-tab-tooltip.png")
  await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: 4, y: 450 })

  // Only the open tab's name shows, at any width; as the bar narrows it goes, then the counts; measured from the bar's
  // width, and the bar never scrolls or clips.
  const companion = "document.querySelector('.companion-panel')"
  const widen = async (width) => {
    await evaluate(`${companion}.style.width = '${width}px'; true`)
    await evaluate("new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))")
  }
  await evaluate("window.loopErrors = []; window.addEventListener('error', (event) => { if (/ResizeObserver/.test(event.message)) window.loopErrors.push(event.message) }); true")
  const fitAt = {}
  for (const width of [720, 420, 340]) {
    await widen(width)
    fitAt[width] = (await assertFits(`the panel at ${width}`)).fit
    if (fitAt[width] !== "tight") assert.equal(await evaluate("document.querySelector('[data-surface-id=agents] [data-tab-reading]')?.textContent"), "2", `needs you is its count after the icon at ${width}`)
    assert.deepEqual(await namedTabs(), fitAt[width] === "named" ? [await selectedRow()] : [], `the open tab's name alone at ${width}, never another's`)
    await capture(`desk-tabs-${width}.png`)
  }
  assert.equal(fitAt[720], "named", "a wide panel shows the open tab's name and every count")
  assert.equal(fitAt[420], "named", "so does the panel at its usual width")

  // Switching keeps the bar still: the name goes with the open tab, every other tab keeps its width and the same room
  // either side, and the tabs the name moves glide to their places rather than jump. Read once the glides have ended.
  await widen(420)
  const bar = () => evaluate(`(async () => {
    const bar = document.querySelector('[data-side-rail]')
    await Promise.all(bar.getAnimations({ subtree: true }).map((animation) => animation.finished.catch(() => undefined)))
    const tabs = [...bar.querySelectorAll('[role=tab]')]
    const rects = tabs.map((tab) => tab.getBoundingClientRect())
    const round = (value) => Math.round(value * 10) / 10
    return {
      open: bar.querySelector('[aria-selected=true]').dataset.surfaceId,
      widths: Object.fromEntries(tabs.map((tab, index) => [tab.dataset.surfaceId, round(rects[index].width)])),
      gaps: rects.slice(1).map((rect, index) => round(rect.left - rects[index].right)),
      named: tabs.filter((tab) => tab.querySelector('[data-tab-name]')).map((tab) => tab.dataset.surfaceId),
    }
  })()`)
  const closedWidth = {}
  const holds = (state, label) => {
    assert.deepEqual(state.named, [state.open], `${label}: the open tab's name alone`)
    assert.ok(state.gaps.every((gap) => gap === state.gaps[0]), `${label}: the same room between every tab (${state.gaps})`)
    for (const [id, width] of Object.entries(state.widths)) {
      if (id === state.open) continue
      closedWidth[id] ??= width
      assert.equal(width, closedWidth[id], `${label}: ${id} keeps its width while closed`)
    }
  }
  holds(await bar(), "Changes open")
  // Motion asked for whatever the runner's own setting, and every glide the bar starts noted as it starts, however
  // late the switch draws.
  await page.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] })
  await evaluate(`(() => {
    window.tabGlides = []
    const animate = Element.prototype.animate
    Element.prototype.animate = function (frames, options) {
      if (options?.id === 'tab-glide' && this.closest('[data-side-rail]')) window.tabGlides.push(this.dataset.surfaceId ?? 'name')
      return animate.call(this, frames, options)
    }
    return true
  })()`)
  for (const id of ["agents", "files", "setup", "control", "changes"]) {
    await evaluate("window.tabGlides.length = 0; true")
    await click(`[data-side-rail] [data-surface-id=${id}]`)
    await until(`document.querySelector('[data-side-rail] [aria-selected=true]')?.dataset.surfaceId === '${id}'`, `${id} from its tab`)
    await until("window.tabGlides.some((glide) => glide !== 'name')", `the tabs gliding as ${id} opens`)
    holds(await bar(), `${id} open`)
  }
  await page.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [] })
  await capture("desk-tabs-switched.png")

  assert.equal(await evaluate("document.querySelector('[data-surface-id=agents]').getAttribute('aria-label')"), "Overview, 2 need you", "the count's words in the tab's name")
  // Every reading at once (a live control too), at the narrowest: still no scroll and no clip.
  await evaluate("import('/src/state/control-preview.ts').then(({ controlPreviewStore }) => import('/src/state/acp.ts').then(({ acpStore, activeLiveAcp }) => { const key = activeLiveAcp(acpStore.get())?.key; controlPreviewStore.set({ activities: { ...controlPreviewStore.get().activities, [key]: { kind: 'browser', at: Date.now() } } }); return true }))")
  await until("/, Live$/.test(document.querySelector('[data-surface-id=control]').getAttribute('aria-label'))", "Control's live reading")
  assert.equal(await evaluate("document.querySelector('[data-surface-id=control] [data-tab-reading]')?.dataset.tabReading"), "dot", "a live control is a dot beside its icon")
  await assertFits("every reading at the narrowest")
  await widen(720)
  await assertFits("every reading, wide")
  await evaluate(`${companion}.style.width = ''; true`)
  assert.deepEqual(await evaluate("window.loopErrors"), [], "fitting the tabs makes no ResizeObserver loop")

  // Changes is a list; a file's diff opens as a tab, which is what a tab is for.
  await until("Boolean(document.querySelector('[data-change-list]'))", "the list of changed files")
  assert.equal(await evaluate("Boolean(document.querySelector('[data-review-stream]'))"), false, "no stream of diffs in the rail")
  await evaluate("[...document.querySelectorAll('[data-change-row] button')].find((node) => /store\\.ts/.test(node.textContent)).click(); true")
  const diffTab = "[...document.querySelectorAll('[data-tab-id]')].some((tab) => /store\\.ts/.test(tab.textContent))"
  await until(diffTab, "the diff's tab")
  await capture("desk-diff-tab.png")
  await click("button[aria-label='Close src/state/store.ts']")
  await until(`!(${diffTab})`, "the diff's tab closed")

  // The branch chip opens what's not pushed, the next step and the history; Escape puts it away.
  await click("[data-branch-chip]")
  await until("Boolean(document.querySelector('[data-branch-popover]'))", "the branch popover")
  await until("document.querySelector('[data-branch-popover]').innerText.includes('2 not pushed')", "what's not pushed")
  await until("Boolean(document.querySelector('[data-branch-popover] [data-git-actions]'))", "the push and pull request control")
  await capture("desk-branch.png")
  await evaluate("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); true")
  await until("!document.querySelector('[data-branch-popover]')", "the popover away on Escape")

  // Arrows walk the tabs and open what they land on.
  await evaluate("document.querySelector('[data-surface-id=changes]').focus(); true")
  const key = (name) => evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(name)}, bubbles: true, cancelable: true })); true`)
  await key("ArrowRight")
  await until("document.querySelector('[data-side-rail] [aria-selected=true]')?.dataset.surfaceId === 'files'", "Files by the arrow")
  assert.equal(await evaluate("document.activeElement.dataset.surfaceId"), "files", "focus went with it")
  await key("End")
  await until("document.querySelector('[data-side-rail] [aria-selected=true]')?.dataset.surfaceId === 'setup'", "Setup by End")
  await until("Boolean(document.querySelector('[data-setup-panel]'))", "the Setup panel")
  await key("ArrowLeft")
  await until("document.querySelector('[data-side-rail] [aria-selected=true]')?.dataset.surfaceId === 'agents'", "Agents by the left arrow")
  await until("Boolean(document.querySelector('[data-apex-fins]'))", "the Agents panel")
  await capture("desk-agents.png")
  await key("ArrowRight")
  await until("document.querySelector('[data-side-rail] [aria-selected=true]')?.dataset.surfaceId === 'setup'", "Setup again")
  await key("ArrowRight")
  await until("document.querySelector('[data-side-rail] [aria-selected=true]')?.dataset.surfaceId === 'changes'", "the arrows wrapping to Changes")

  // No tab for a Fin until it's opened, however many there are or spawn.
  const fins = () => evaluate("document.querySelectorAll('[data-child-tab]').length")
  assert.equal(await fins(), 0, "twelve Fins, no tab")
  assert.equal(await evaluate("Boolean(document.querySelector('[data-apex-count]'))"), false, "and no count in the strip")
  const roster = await evaluate("JSON.parse(JSON.stringify(window.apexScene.children()))")
  const spawned = { ...roster[0], nativeId: "spawned", title: "A new Fin", child: { ...roster[0].child, thread: "spawned-thread" } }
  await evaluate(`window.apexScene.setChildren(${JSON.stringify([...roster, spawned])}); true`)
  await until("document.querySelector('.thread-jump-scope [data-apex-row]').dataset.finCounts.startsWith('13 Fins')", "the new Fin in the roster")
  assert.equal(await fins(), 0, "a Fin spawning opens no tab")
  await evaluate(`window.apexScene.setChildren(${JSON.stringify(roster)}); true`)
  const needing = roster.find((agent) => agent.title === "Sheet motion on iPad").child.thread
  await click(`[data-shiver-row="${needing}"] button`)
  await until(`Boolean(document.querySelector('[data-child-tab="${needing}"][aria-selected="true"]'))`, "the opened Fin's tab")
  assert.equal(await fins(), 1, "the Fin opened has the one tab")
  await until("/need you|needs you/.test(document.querySelector('[data-surface-id=agents]')?.getAttribute('aria-label') ?? '')", "Agents keeping the Apex's Fins while one is open")
  await capture("desk-fin-tab.png")
  await click("button[aria-label='Close Sheet motion on iPad']")
  await until("!document.querySelector('[data-child-tab]') && !document.querySelector('[data-child-breadcrumb]')", "the Apex after closing its Fin's tab")

  // A window of 1100 keeps the rail beside the chat: both drawn, neither covering the other.
  await viewport(1100, 760)
  await load("/?mock&app=apex")
  await until("Boolean(document.querySelector('.thread-jump-scope [data-apex-row] [data-apex-ask]'))", "the Apex at 1100")
  await evaluate("document.querySelector('.thread-jump-scope [data-apex-row]').click(); true")
  await until("Boolean(document.querySelector('[data-shiver]')) && Boolean(document.querySelector('[data-side-rail]'))", "the Shiver card and the rail at 1100")
  const narrow = await evaluate(`(() => {
    const rail = document.querySelector('.companion-panel').getBoundingClientRect()
    const composer = document.querySelector('[data-composer]').getBoundingClientRect()
    return { rail: rail.width, chat: composer.width, beside: composer.right <= rail.left, covered: [...document.querySelectorAll('button')].some((node) => node.textContent.trim() === 'Workbench') }
  })()`)
  assert.ok(narrow.chat >= 400, `the chat stays on screen: ${JSON.stringify(narrow)}`)
  assert.equal(narrow.beside, true, `the chat stands left of the rail: ${JSON.stringify(narrow)}`)
  assert.equal(narrow.covered, false, "nothing to get back from")
  assert.ok(narrow.rail >= 340, `the rail keeps its least: ${narrow.rail}`)
  await assertFits("the rail at 1100")
  const overrun = await evaluate(`[...document.querySelectorAll('button[data-shiver-row]')].filter((row) => [...row.querySelectorAll('[data-fin-moved], .truncate')].some((each) => each.getBoundingClientRect().right > row.children[1].getBoundingClientRect().right + 1)).map((row) => row.innerText)`)
  assert.deepEqual(overrun, [], "a Shiver line stops short of its time in the narrower chat")
  await capture("desk-1100.png")
  await viewport(1440, 900)
  await load("/?mock&app=apex")
  await until("Boolean(document.querySelector('.thread-jump-scope [data-apex-row] [data-apex-ask]'))", "the Apex again")

  // A Thread with no Fins and nothing alongside has no Agents row.
  await evaluate("[...document.querySelectorAll('.thread-jump-scope [data-flip-key]')].find((row) => row.innerText.includes('Refactor the composer')).click(); true")
  await until("!document.querySelector('[data-shiver]')", "the plain Thread")
  await until("Boolean(document.querySelector('button[aria-label=\"Show the right sidebar\"], [data-side-rail]'))", "the title bar")
  if (!(await evaluate("Boolean(document.querySelector('[data-side-rail]'))"))) await click("button[aria-label='Show the right sidebar']")
  await until("Boolean(document.querySelector('[data-side-rail]'))", "the rail on the plain Thread")
  // Nor Setup: with no live conversation here, there's no place to read it from.
  assert.deepEqual(await rowIds(), ["changes", "files", "control"], "nobody to show, no Agents row")

  // A laptop's browser's Settings draws, Devices and each project's Setup in it, and Setup opens in the pane.
  await load("/scripts/web-desk.html?settings&theme=dark")
  // Settings there are the desktop's panes: a nav of sections, one drawn at a time.
  await until("Boolean(document.querySelector('[data-settings-section=projects]'))", "Settings in the laptop browser, with Projects (each project's Setup) in its nav")
  assert.ok(await evaluate("Boolean(document.querySelector('[data-settings-section=account]'))"), "and Account, which holds the devices")
  await press("[data-settings-section=projects]")
  await until("document.querySelectorAll('[data-setup-project]').length > 0", "Setup's projects")
  await press("[data-setup-project]")
  await until("Boolean(document.querySelector('[data-setup-page], [data-setup-failed]'))", "a project's Setup in the pane")

  // A laptop's browser: Changes and Files, the same rows, the two taking turns, no line beside them.
  await load("/scripts/web-desk.html?thread=apex&theme=dark")
  await until("document.querySelectorAll('[data-thread-row]').length > 0", "the web desk")
  await click("button[aria-label='Show the right sidebar']:not(:disabled)")
  await until("Boolean(document.querySelector('[data-side-rail]'))", "the web's right rail")
  assert.deepEqual(await rowIds(), ["changes", "files", "agents", "setup"], "the desk's rows")
  assert.equal(await evaluate("document.querySelector('[data-surface-id=changes]').dataset.open"), "true", "the rail opens on Changes")
  assert.equal(await evaluate("Math.round(document.querySelector('.rv-layer').getBoundingClientRect().width)"), 420, "the desk's width")
  assert.match(await evaluate("document.querySelector('[data-surface-id=agents]').getAttribute('aria-label')"), /2 need you/, "and its reading")
  await assertFits("the browser's rail", ".rv-layer")
  await press("[data-side-rail] [data-surface-id=agents]")
  await until("document.querySelector('[data-surface-id=agents]')?.dataset.open === 'true' && Boolean(document.querySelector('.rv-layer [data-apex-fins]'))", "the Apex's Fins in the rail")
  await capture("web-agents.png")
  await press("[data-side-rail] [data-surface-id=changes]")
  await until("document.querySelector('[data-surface-id=changes]')?.dataset.open === 'true'", "Changes from its row")
  assert.equal(await evaluate("document.querySelectorAll('.rv-layer').length"), 1, "the three take turns")
  await press("[data-side-rail] [data-surface-id=agents]")
  await until("Boolean(document.querySelector('.rv-layer [data-apex-fins]'))", "Agents again")
  await click("button[aria-label='Hide the right sidebar']")
  await until("!document.querySelector('[data-side-rail]')", "the rail away")
  // The composer's chip, which the browser's stage never drew an answer to, opens Agents here.
  await click("[data-agents-toggle]")
  await until("Boolean(document.querySelector('.rv-layer [data-apex-fins]'))", "Agents from the composer's chip")
  await press("[data-side-rail] [data-surface-id=changes]")
  await until("document.querySelector('[data-surface-id=changes]')?.dataset.open === 'true'", "Changes again")
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.rv-layer')).borderLeftWidth"), "0px", "no line in the chrome")
  await press("[data-side-rail] [data-surface-id=files]")
  await until("document.querySelector('[data-surface-id=files]')?.dataset.open === 'true'", "Files from its row")
  assert.equal(await evaluate("document.querySelectorAll('.rv-layer').length"), 1, "the two take turns")
  await press("[data-side-rail] [data-surface-id=setup]")
  await until("document.querySelector('[data-surface-id=setup]')?.dataset.open === 'true' && Boolean(document.querySelector('.rv-layer[data-setup-layer]'))", "Setup from its row")
  assert.equal(await evaluate("document.querySelectorAll('.rv-layer').length"), 1, "Setup takes its turn too")
  await press("[data-side-rail] [data-surface-id=files]")
  await until("document.querySelector('[data-surface-id=files]')?.dataset.open === 'true' && !document.querySelector('[data-setup-layer]')", "Files again, Setup gone")
  await capture("web-files.png")
  await click("button[aria-label='Hide the right sidebar']")
  await until("!document.querySelector('[data-side-rail]')", "the rail away")
  // A Shiver row opens its Fin there too, with its one tab; closing it is the Apex again.
  await click(`[data-shiver-row="${needing}"] button`)
  await until(`Boolean(document.querySelector('[data-child-of] [data-child-tab="${needing}"][aria-selected="true"]'))`, "the Fin's tab in the browser")
  await click("button[aria-label='Close Sheet motion on iPad']")
  await until("!document.querySelector('[data-child-tab]') && Boolean(document.querySelector('[data-shiver]'))", "the Apex in the browser again")
  // So does selecting the Apex's own Session, the one it was already on, as the desktop's tab does.
  const apexSelected = "!document.querySelector('[data-child-of]') && !document.querySelector('[data-child-tab]') && [...document.querySelectorAll('[data-session-tab]')].some((tab) => tab.getAttribute('aria-selected') === 'true')"
  await click(`[data-shiver-row="${needing}"] button`)
  await until("Boolean(document.querySelector('[data-child-of] [data-child-tab]'))", "the Fin's tab again")
  await press("[data-session-tab]")
  await until(apexSelected, "the Apex's Session tab leaving the Fin")
  // And its row in the left rail, which opens the same Thread.
  await click(`[data-shiver-row="${needing}"] button`)
  await until("Boolean(document.querySelector('[data-child-of] [data-child-tab]'))", "the Fin's tab once more")
  await evaluate("[...document.querySelectorAll('[data-thread-row]')].find((row) => row.textContent.includes('Mobile polish')).click(); true")
  await until(apexSelected, "the Apex's rail row leaving the Fin")

  // A Fin opened from Agents on a fresh page: back in Agents, the roster is still the Apex's, not the Fin's own.
  await load("/scripts/web-desk.html?thread=apex&theme=dark")
  await until("document.querySelectorAll('[data-thread-row]').length > 0", "the web desk again")
  await click("button[aria-label='Show the right sidebar']:not(:disabled)")
  await press("[data-side-rail] [data-surface-id=agents]")
  await seen(`.rv-layer [data-child-row="${needing}"]`)
  await click(`.rv-layer [data-child-row="${needing}"]`)
  await until(`Boolean(document.querySelector('[data-child-of] [data-child-tab="${needing}"]'))`, "the Fin from Agents")
  await click("button[aria-label='Hide the right sidebar']")
  await until("!document.querySelector('[data-side-rail]')", "the rail away with the Fin open")
  await click("button[aria-label='Show the right sidebar']:not(:disabled)")
  await press("[data-side-rail] [data-surface-id=agents]")
  await until("document.querySelector('.rv-layer [data-apex-fins]')?.dataset.apexFins === '12'", "the Apex's twelve Fins with one of them open")
  await click("button[aria-label='Close Sheet motion on iPad']")
  await until("!document.querySelector('[data-child-tab]')", "the Apex again")

  // Changes and Files opened with their code out of reach (offline before the service worker kept it): each says so,
  // with Retry, never an empty layer. Back online it reads again by itself, and where the browser won't fetch a module
  // it failed once (this Chromium keeps the failure; Safari can leave it pending) it offers Reload, which brings it.
  await page.debugger.sendCommand("Network.enable")
  const unreachable = async (pattern, what, open) => {
    await page.debugger.sendCommand("Network.setBlockedURLs", { urls: [pattern] })
    await load("/scripts/web-desk.html?thread=apex&theme=dark")
    await until("document.querySelectorAll('[data-thread-row]').length > 0", `the web desk, ${what}'s code out of reach`)
    await open()
    await until(`document.querySelector('.rv-layer [data-code-unavailable]')?.innerText.includes(${JSON.stringify(`${what} couldn't load`)})`, `${what} saying it couldn't load`)
    assert.ok(await evaluate("Boolean([...document.querySelectorAll('.rv-layer [data-code-unavailable] button')].find((button) => button.textContent === 'Retry'))"), `${what}'s Retry`)
    await capture(`web-${what.toLowerCase()}-unavailable.png`)
    await page.debugger.sendCommand("Network.setBlockedURLs", { urls: [] })
    await evaluate("window.dispatchEvent(new Event('online')); true")
    const drawn = "Boolean(document.querySelector('.rv-layer [data-side-rail]')) && !document.querySelector('[data-code-unavailable]')"
    await until(`(${drawn}) || Boolean(document.querySelector('[data-code-unavailable=stuck]'))`, `${what} back online, or offering Reload`)
    if (await evaluate("Boolean(document.querySelector('[data-code-unavailable=stuck]'))")) {
      assert.ok(await evaluate("Boolean([...document.querySelectorAll('[data-code-unavailable] button')].find((button) => button.textContent === 'Reload'))"), `${what}'s Reload`)
      await capture(`web-${what.toLowerCase()}-reload.png`)
      await evaluate("[...document.querySelectorAll('[data-code-unavailable] button')].find((button) => button.textContent === 'Reload').click(); true")
      await until("!document.querySelector('[data-code-unavailable]') && document.querySelectorAll('[data-thread-row]').length > 0", `the web desk reloaded for ${what}`)
      await open()
    }
    await until(drawn, `${what} drawn`)
  }
  await unreachable("*desk-review*", "Changes", () => click("button[aria-label='Show the right sidebar']:not(:disabled)"))
  await unreachable("*files-screen*", "Files", async () => {
    await click("button[aria-label='Show the right sidebar']:not(:disabled)")
    await press("[data-side-rail] [data-surface-id=files]")
  })
  await click("button[aria-label='Hide the right sidebar']")

  // The phone: the Shiver card holds the Fins, the bar counts them, and no chip repeats one.
  await viewport(390, 844)
  await load("/scripts/phone-apex.html?app=apex")
  await until("Boolean(document.querySelector('[data-thread][data-apex-row]'))", "the phone's list")
  await click("[data-thread][data-apex-row]")
  await until("Boolean(document.querySelector('[data-shiver]'))", "the Shiver card on the phone")
  assert.equal(await evaluate("document.querySelector('[data-apex-count]')?.dataset.apexCount"), "12")
  assert.equal(await evaluate("document.querySelectorAll('[data-child-chip], [data-child-chips]').length"), 0, "no chip a Fin")
  await capture("phone.png")
  // With the chips gone the card is the way in: a tap on a row opens that Fin, its back naming the Apex.
  await click(`[data-shiver-row="${needing}"] button`)
  await until("Boolean(document.querySelector('[data-child-of]'))", "the Fin from the Shiver card")

  console.log("Right rail UI: the tab bar on the shell, readings, the Changes header and branch chip, list-first Changes, arrows, a Fin's one tab, the web's rail, Changes and Files out of reach, and the phone passed")
  guard.done()
  app.exit(0)
}
