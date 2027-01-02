import { checkPageMaterial } from "./lib/list-page-material.mjs"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdirSync } from "node:fs"
import { writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { manualDevUpdates } from "../electron/dev-updates.mjs"
import { electronExit, guardElectronCheck } from "./lib/electron-check.mjs"
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, capturedPage, navigate, withMotion } from "./lib/test-window.mjs"

/** A value as a JavaScript literal safe to put in page code: JSON, with the characters JSON leaves bare that a script can't hold escaped too. */
const UNSAFE = { "<": "\\u003C", ">": "\\u003E", "/": "\\u002F", "\\": "\\\\", "\b": "\\b", "\f": "\\f", "\n": "\\n", "\r": "\\r", "\t": "\\t", "\0": "\\0", "\u2028": "\\u2028", "\u2029": "\\u2029" }
const jsString = (value) => JSON.stringify(value).replace(/[<>\b\f\n\r\t\0\u2028\u2029]/g, (char) => UNSAFE[char])

/**
 * Automations, against the production components on the mock desk's automations scene (`?mock&app=automations`):
 * the rail's row opening the view over the conversation, the list by project with its filters, search and keys, each
 * standing's row (running, paused, waiting for the cloud, failing, off), one automation's page and its runs (statuses,
 * causes, gate keys and context, folded skips, pull requests, Threads that open), the Thread an automation ran saying
 * so and leading back, the editor creating one from blank and a template, editing one and reading it back,
 * validation, "Make this an automation" from a Thread's menu, a proposal approved and declined from the view and from
 * the Inbox, decided proposals, and the Inbox's cards of agents' proposals of a skill, a server, a rule and a hook. `MAKO_SHOTS=<dir>` keeps every screenshot there; otherwise in the printed
 * scratch directory.
 */

if (process.versions.electron) {
  void checkWindow().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const { uiVite } = await import("./lib/ui-vite.mjs")
  const root = testScratch("mako-automations-ui-")
  const server = await uiVite({
    cacheDir: join(root, "cache"),
    define: { "import.meta.env.MAKO_MANUAL_RELOAD": "true" },
    plugins: [manualDevUpdates()],
    server: { host: "127.0.0.1", port: 0 },
  })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-automations-check", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_UI_TEST_ROOT: root, MAKO_UI_TEST_URL: server.resolvedUrls.local[0] }
  delete env.ELECTRON_RUN_AS_NODE
  console.log(`Screenshots: ${process.env.MAKO_SHOTS ?? root}`)
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((resolveExit, reject) => {
      child.once("error", reject)
      child.once("exit", (code, signal) => resolveExit(electronExit("The Automations UI check", code, signal)))
    })
  } finally {
    await server.close()
  }
}

async function checkWindow() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_UI_TEST_ROOT
  const base = process.env.MAKO_UI_TEST_URL
  const shots = process.env.MAKO_SHOTS ?? root
  mkdirSync(shots, { recursive: true })
  app.setPath("userData", join(root, "profile"))
  withMotion(app)
  await app.whenReady()
  const window = new BrowserWindow({ width: 1440, height: 900, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  atSize(window, 1440, 900)
  const page = window.webContents
  page.debugger.attach("1.3")
  const guard = guardElectronCheck({ app, page, name: "The Automations UI check", ms: 180_000 })
  const errors = []
  page.on("console-message", (details) => {
    if (details.level === "error") errors.push(details.message)
    if (details.level === "error" || details.level === "warning") console.error(`[ui] ${details.message}`)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const frames = () => evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))")
  const settle = () => new Promise((resolveWait) => setTimeout(resolveWait, 250))
  const capture = async (name) => {
    await evaluate("document.fonts.ready.then(() => true)")
    await frames()
    await settle()
    await writeFile(join(shots, name), (await capturedPage(page)).toPNG())
  }
  const until = async (code, label = code) => {
    guard.at(label)
    const deadline = Date.now() + 15_000
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) {
        await capture("failure.png")
        throw new Error(`UI condition timed out: ${label}`)
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 30))
    }
  }
  const point = (selector) => evaluate(`(() => { const node = document.querySelector(${jsString(selector)}); if (!node) throw new Error('Missing target ' + ${jsString(selector)}); node.scrollIntoView({ block: 'nearest' }); const r = node.getBoundingClientRect(); return {x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2)} })()`)
  const click = async (selector, button = "left") => {
    const at = await point(selector)
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", ...at })
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mousePressed", button, clickCount: 1, ...at })
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseReleased", button, clickCount: 1, ...at })
  }
  const KEYS = { Enter: 13, Escape: 27, ArrowDown: 40, ArrowUp: 38, Backspace: 8 }
  const press = async (key, modifiers = 0) => {
    const code = KEYS[key] ?? key.toUpperCase().charCodeAt(0)
    const text = key.length === 1 && !modifiers ? key : undefined
    await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, windowsVirtualKeyCode: code, modifiers, ...(text && { text }) })
    await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, windowsVirtualKeyCode: code, modifiers })
  }
  const type = (text) => page.debugger.sendCommand("Input.insertText", { text })
  const MOD = process.platform === "darwin" ? 4 : 2
  /** Sets a form control's value as the person would, so React hears it. */
  const fill = (selector, value) =>
    evaluate(`(() => { const node = document.querySelector(${jsString(selector)}); if (!node) throw new Error('Missing field ' + ${jsString(selector)}); const proto = node instanceof HTMLSelectElement ? HTMLSelectElement.prototype : node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(node, ${jsString(value)}); node.dispatchEvent(new Event(node instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true })); node.dispatchEvent(new Event('change', { bubbles: true })); return true })()`)
  const text = (selector) => evaluate(`document.querySelector(${jsString(selector)})?.innerText ?? null`)
  const store = (expression) => evaluate(`import('/src/state/automations.ts').then(({ automationsStore }) => { const state = automationsStore.get(); return ${expression} })`)
  const open = async (url) => {
    await navigate(window, url)
    await until(`document.querySelector('[data-rail-top-row="automations"]') !== null`, "the rail")
    await evaluate(`import('/src/state/prefs.ts').then(({prefsStore}) => prefsStore.set({railWidth: 264}))`)
    await until(`import('/src/state/automations.ts').then(({ automationsStore }) => automationsStore.get().loaded)`, "automations read")
  }
  const ROW = (id) => `[data-automation-row$="#${id}"]`

  await open(`${base}?mock&app=automations`)

  // 1. The rail's row: a decision waits, so its reading is the attention count; pressing it opens the view, not Settings.
  assert.equal(await evaluate(`document.querySelector('[data-rail-top-row="automations"]')?.dataset.automationsProposed ?? null`), "2", "two proposals wait")
  await capture("rail-row.png")
  const workbench = `[...document.querySelectorAll('[data-workbench], .companion-panel')].map((node) => node.offsetWidth)`
  const widths = await evaluate(workbench)
  assert.equal(widths.length, 2, "a Thread with its right sidebar open")
  await click('[data-rail-top-row="automations"]')
  await until(`document.querySelector('[data-automations="list"] [data-automation-row]') !== null`, "the list")
  assert.equal(await evaluate(`Boolean(document.querySelector('[aria-label="Search settings"]'))`), false, "not Settings")
  assert.deepEqual(await evaluate(workbench), [0, 0], "the entire Thread workbench is hidden")
  assert.equal(await evaluate(`Boolean(document.querySelector('[aria-label="Hide the right sidebar"], [aria-label="Show the right sidebar"]'))`), false)
  await press("b", MOD | 1)
  await press("Escape")
  await until(`document.querySelector('[data-workbench]').offsetWidth > 0`, "back to the Thread")
  assert.deepEqual(await evaluate(workbench), widths, "the sidebar shortcut leaves the parked layout alone")
  await click('[data-rail-top-row="automations"]')
  await until(`document.querySelector('[data-automation-row]') !== null`, "the list again")
  assert.equal(await evaluate(`document.querySelector("[data-list-header]").getBoundingClientRect().left - document.querySelector("[data-rail]").getBoundingClientRect().right < 40`), true, "the list starts beside the rail")
  const gutter = selector => evaluate(`(() => {
    const node = document.querySelector(${jsString(selector)})
    return node.getBoundingClientRect().left + parseFloat(getComputedStyle(node).paddingLeft) - document.querySelector('[data-automations]').getBoundingClientRect().left
  })()`)
  const listLeft = await gutter('[data-automations] h1')
  const aligned = async (...selectors) => {
    for (const selector of selectors) {
      const left = await gutter(selector)
      assert.ok(Math.abs(left - listLeft) <= 1, `${selector} begins at ${left}, list at ${listLeft}`)
    }
  }
  const clearToasts = () => until(`(document.querySelectorAll('[data-sonner-toast] [data-close-button]').forEach(button => button.click()), !document.querySelector('[data-sonner-toast]'))`, "the toasts closed")
  const narrow = async (selector, name) => {
    atSize(window, 760, 840)
    await until("innerWidth <= 760", "narrow desk")
    await frames()
    await evaluate(`document.querySelector(${jsString(selector)}).scrollIntoView({ block: "center" })`)
    await capture(name)
    const overflow = await evaluate(`[...document.querySelectorAll('[data-automations] :is(input, select, button, textarea)')].filter(node => {
      const rect = node.getBoundingClientRect()
      return rect.width && (rect.left < document.querySelector('[data-automations]').getBoundingClientRect().left - 1 || rect.right > innerWidth + 1)
    }).map(node => node.getAttribute('aria-label') || node.textContent)`)
    assert.deepEqual(overflow, [], "narrow desk controls stay within the panel")
    atSize(window, 1440, 900)
    await until("innerWidth === 1440", "wide desk")
    await frames()
  }
  const attention = await evaluate(`document.querySelectorAll('[data-automations-group="needs"] [data-list-row]').length`)
  assert.equal(await text('[data-list-view="needs"] span'), String(attention), "the chip counts every decision")
  // Grouped by what each needs: Needs you (a proposal, a pause, a failure, a refused registration), Up next by its next
  // run, then what's off or paused; each with a trigger, preferred device and result.
  const groups = await evaluate(`[...document.querySelectorAll('[data-automations-group]')].map((node) => ({ group: node.dataset.automationsGroup, rows: [...node.querySelectorAll('[data-automation-row]')].map((row) => row.dataset.automationRow.split('#')[1]) }))`)
  assert.deepEqual(groups.map((group) => group.group), ["yours", "needs", "next", "paused", "elsewhere", "templates"], `the groups: ${jsString(groups)}`)
  assert.equal(groups.reduce((sum, group) => sum + group.rows.length, 0), 14, `every automation once: ${jsString(groups)}`)
  assert.deepEqual(groups[0].rows, ["loose-ends", "agent-friction"], "the person's own first, above every project's")
  assert.ok(["nightly-ci-triage", "weekly-deps", "slack-questions"].every((id) => groups[1].rows.includes(id)), `what needs you: ${jsString(groups[1])}`)
  const heights = await evaluate(`[...document.querySelectorAll('[data-automations-group="next"] [data-automation-row]')].map((row) => Math.round(row.getBoundingClientRect().height))`)
  assert.ok(heights.length > 0 && heights.every((height) => height >= 56 && height <= 64), `Up next rows fit two lines: ${heights}`)
  assert.ok(await evaluate(`[...document.querySelectorAll('[data-automation-row]')].every(row =>
    ["when", "device", "next", "last"].every(key => {
      const cell = row.querySelector("[data-automation-" + key + "]")
      return cell?.offsetWidth && cell.innerText.trim() && cell.innerText !== "—"
    }))`), "every automation names its trigger, device, next state and result")
  const soonest = await evaluate(`[...document.querySelectorAll('[data-automations-group="next"] [data-automation-row]')].map((row) => row.querySelector('[data-automation-next]').title)`)
  console.log("UP NEXT", jsString(soonest))
  const standings = await evaluate(`[...new Set([...document.querySelectorAll('[data-automation-standing]')].map((node) => node.dataset.automationStanding))].sort()`)
  assert.deepEqual(standings, ["off", "on", "paused", "running", "unsupported"], "every standing drawn")
  // When it runs in a few words, the sentence its tip.
  const when = (id) => evaluate(`(() => { const node = document.querySelector('[data-automation-key$="#${id}"] [data-automation-when]'); return { text: node.innerText, title: node.title } })()`)
  assert.equal((await when("nightly-ci-triage")).text, "Weekdays 7:00")
  assert.match((await when("nightly-ci-triage")).title, /Every weekday at 7:00 in Europe\/London/)
  assert.equal((await when("release-notes")).text, "On release")
  assert.match((await when("release-notes")).title, /When a release is published in Verbiflow\/mako/)
  assert.equal(await evaluate(`document.querySelector('[data-automation-key$="#nightly-ci-triage"] [data-automation-last="fired"]')?.innerText`), "Running")
  assert.match(await text(`[data-automation-key$="#weekly-deps"] [data-automation-fix]`), /3 failed runs in a row[\s\S]*Turn on/, "a pause says why, with Turn on")
  assert.match(await text('[data-automation-key$="#broken-links"] [data-automation-fix]'), /Definition changed since approval[\s\S]*Review/)
  // What waits on the cloud resolves by itself: its tip, never a line.
  assert.match((await when("check-failed-fix")).title, /waits for the cloud account to register it/)
  assert.equal(await evaluate(`document.querySelector('[data-automation-key$="#check-failed-fix"] [data-automation-fix]')`), null)
  // A pending change: why on its row, and Review proposal opens it there.
  assert.match(await text(`[data-automation-key$="#nightly-ci-triage"] [data-automation-fix]`), /Proposes a change[\s\S]*Review proposal/)
  assert.equal(await evaluate(`document.querySelectorAll('[data-automation-key$="#nightly-ci-triage"] [data-proposal-status="pending"]').length`), 0, "closed until reviewed")
  assert.equal(await evaluate(`document.querySelectorAll('[data-automation-proposed="pr-review-digest"]').length`), 1, "a proposed new one is a row of its own")
  // A file in the first shape still reads: that's the log's, not a note on the list.
  assert.equal(await evaluate(`document.querySelector('[data-automations-file]')`), null, "no note for a file that reads")
  await checkPageMaterial(evaluate, until, "[data-automations]")
  await capture("list-all.png")
  console.log("PASS: the rail opens the list: grouped by what each needs, one line each, short schedules, one fix per row")

  // 1b. Cloud registration refused says why on its row; a Thread whose run this window never heard of asks the host.
  assert.match(await text(`[data-automation-key$="#slack-questions"] [data-automation-fix]`), /didn’t register it: Slack isn't connected to Mako's cloud yet/)
  assert.equal(await store(`'a7000000-0003-4000-8000-0000000000a3' in state.byConversation`), false, "the Tuesday run isn't one this window heard of")
  await evaluate(`Promise.all([import('/src/state/acp.ts'), import('/src/state/screen-origin.ts')]).then(([{ acp }, { personNow }]) => { acp.open(personNow(), 'a7000000-0003-4000-8000-0000000000a3'); return true })`)
  await until(`document.querySelector('[data-automation-run-line="nightly-ci-triage"]') !== null`, "the host's run-of answers for an older run")
  assert.match(await text('[data-automation-run-line]'), /Run of Nightly CI triage/)
  await capture("thread-badge-run-of.png")
  await click('[data-automation-run-link]')
  await until(`document.querySelector('[data-automation-page="nightly-ci-triage"]') !== null`, "it leads to the automation")
  await press("Escape")
  await until(`document.querySelector('[data-automations="list"]') !== null`, "back to the list")
  console.log("PASS: a refused cloud registration on its row; run-of names an older run's automation")

  // 1c. Yours: the defaults Mako ships, each with its switch on the row; their runs quiet, missed or with what they found.
  const switchOf = (id) => `[data-automation-key$="#${id}"] [data-automation-row-switch] [role="switch"]`
  assert.equal(await evaluate(`document.querySelector('${switchOf("loose-ends")}')?.getAttribute('aria-checked')`), "true", "on for a fresh profile")
  assert.equal(await evaluate(`document.querySelector('[data-automation-key$="#nightly-ci-triage"] [data-automation-row-switch]')`), null, "a project's automation keeps its switch on its page")
  await click(switchOf("agent-friction"))
  await until(`document.querySelector('${switchOf("agent-friction")}')?.getAttribute('aria-checked') === 'false'`, "the row's switch turns it off")
  assert.equal(await evaluate(`document.querySelector('[data-automations="list"]') !== null`), true, "the switch doesn't open the page")
  await capture("yours-list.png")
  await click(switchOf("agent-friction"))
  await until(`document.querySelector('${switchOf("agent-friction")}')?.getAttribute('aria-checked') === 'true'`, "and on again")
  await click(ROW("loose-ends"))
  await until(`document.querySelector('[data-automation-page="loose-ends"]') !== null`, "its page")
  assert.match(await text("[data-automation-week-line]"), /~40k tokens a run · 2 runs this week/)
  const strip = (await evaluate(`document.querySelector('[data-automation-week]').dataset.automationWeek`)).split(",")
  assert.equal(strip.length, 7, "a mark a day")
  assert.ok(["done", "quiet", "missed"].every((kind) => strip.includes(kind)), `done, quiet and missed days: ${strip}`)
  assert.equal(await evaluate(`document.querySelector('[data-automation-page-delete]')`), null, "a shipped default is turned off, not deleted")
  const settings = "[data-run-settings]"
  const openSettings = async () => {
    await click(settings)
    await until(`document.querySelector('[role=dialog] [data-automation-form]') !== null`, "settings open")
  }
  const closeSettings = async () => {
    await press("Escape")
    await until(`document.querySelector('[role=dialog] [data-automation-form]') === null`, "settings closed")
  }
  assert.ok(await evaluate(`document.querySelector('[aria-label="Runs"]').getBoundingClientRect().top < innerHeight`), "run history starts in view")
  atSize(window, 760, 840)
  await until("innerWidth <= 760", "narrow detail")
  await frames()
  await capture("loose-narrow.png")
  assert.ok(await evaluate(`document.querySelector('[data-latest-run]').getBoundingClientRect().top < innerHeight / 2`), "latest result precedes history")
  atSize(window, 1440, 900)
  await until("innerWidth >= 1400", "wide detail")
  await openSettings()
  assert.ok(await text("[data-automation-page-yours]"), "says it's Mako's and what it reads")
  await closeSettings()
  const labels = await evaluate(`[...document.querySelectorAll('[data-run]')].map((row) => row.querySelector('.font-medium')?.innerText)`)
  assert.deepEqual(labels.slice(0, 4), ["Done", "Quiet", "Nothing to do", "Missed"], `run labels: ${jsString(labels)}`)
  assert.match(await evaluate(`document.querySelector('[data-run-status="missed"] [data-run-line]').className`), /text-caution/, "missed is amber with why")
  assert.equal(await evaluate(`document.querySelectorAll('[data-run-item]').length`), 3, "what it found, one line each")
  assert.equal(await evaluate(`document.querySelectorAll('[data-run-item="merged-worktree"] [data-run-item-action="remove-worktree"]').length`), 1, "a merged worktree offers Remove worktree")
  assert.equal(await evaluate(`document.querySelectorAll('[data-run-item] [data-run-item-action="continue"]').length`), 3, "each opens its Thread")
  assert.match(await text("[data-run-usage]"), /~38k tokens/)
  await capture("yours-runs.png")
  await press("Escape")
  await until(`document.querySelector('[data-automations="list"]') !== null`, "back to the list")
  // One switch for every device: what only another of the person's devices has is listed here with its own switch.
  const ELSEWHERE = '[data-automations-group="elsewhere"] [data-automation-elsewhere="photo-backup"]'
  assert.match(await text('[data-automations-group="elsewhere"]'), /On your other devices[\s\S]*Check the photo backup/)
  await click(`${ELSEWHERE} [role="switch"]`)
  await until(`document.querySelector('${ELSEWHERE} [role="switch"]')?.getAttribute('aria-checked') === 'false'`, "turned off from here, and still listed")
  await capture("list-elsewhere-off.png")
  await click(`${ELSEWHERE} [role="switch"]`)
  await until(`document.querySelector('${ELSEWHERE} [role="switch"]')?.getAttribute('aria-checked') === 'true'`, "and on again")
  console.log("PASS: Yours above the projects with switches; quiet, missed and found runs, usage and the week strip")

  // 2. Filters and search, by mouse and by key.
  for (const [filter, key] of [["needs", "3"], ["paused", "4"], ["scheduled", "2"]]) {
    await click("[data-automation-row]")
    await until(`document.querySelector('[data-automations="detail"]') !== null`, "a row opens its page")
    await press("Escape")
    await until(`document.querySelector('[data-automations="list"]') !== null`, "Escape back to the list")
    await until(`document.activeElement?.matches('[data-automation-row]')`, "focus back on a row")
    await press(key)
    await until(`document.querySelector('[data-list-view="${filter}"][aria-pressed="true"]') !== null`, `${filter} by its key`)
    if (filter === "needs") assert.equal(await evaluate(`document.querySelectorAll('[data-automations-group="needs"] [data-list-row]').length`), attention)
    await capture(`list-${filter}.png`)
  }
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-automation-row]')].map((node) => node.dataset.automationRow.split('#')[1]).sort()`), ["agent-friction", "broken-links", "flaky-tests", "loose-ends", "nightly-ci-triage", "token-rotation", "weekly-deps"], "Scheduled: those with a schedule")
  await click('[data-list-view="paused"]')
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-automation-row]')].map((node) => node.dataset.automationRow.split('#')[1]).sort()`), ["broken-links", "weekly-deps"], "Paused: by failures and by a changed file")
  await click('[data-list-view="all"]')
  await press("/")
  await until(`document.activeElement?.matches('[data-automations-search]')`, "/ to search")
  await type("sentry")
  await until(`document.querySelectorAll('[data-automation-row]').length === 1`, "search narrows")
  await capture("list-search.png")
  await press("Escape")
  await until(`document.querySelectorAll('[data-automation-row]').length === 14`, "Escape clears the search")
  console.log("PASS: filters by click and key, search, Escape clears then goes back")

  // 2b. The list's keys: j and k walk the rows across the groups, x checks rows to turn off together.
  await press("Escape")
  await until(`document.activeElement?.matches('[data-automation-row]')`, "a row holds the keyboard")
  const order = await evaluate(`[...document.querySelectorAll('[data-list-row]')].filter((row) => !row.closest('[inert]')).map((row) => row.dataset.listRow)`)
  const at = order.indexOf(await evaluate(`document.activeElement.dataset.listRow`))
  await press("j")
  assert.equal(await evaluate(`document.querySelector('[data-list-row][data-selected]').dataset.listRow`), order[at + 1], "j moves down")
  await press("k")
  assert.equal(await evaluate(`document.querySelector('[data-list-row][data-selected]').dataset.listRow`), order[at], "k moves up")
  await evaluate(`document.querySelector('${ROW("release-notes")}').focus()`)
  assert.equal(await evaluate(`document.querySelector('${ROW("flaky-tests")} [data-list-check]') === null`), true, "an off automation can't join Turn off")
  const checkPoints = await evaluate(`(() => {
    const scroller = document.querySelector('[data-automations] [data-list-scroller]')
    scroller.scrollTop = 0
    return [...scroller.querySelectorAll('[data-list-check]')].slice(0, 2).map(button => {
      const box = button.getBoundingClientRect()
      return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) }
    })
  })()`)
  const pointer = (type, at) => page.debugger.sendCommand("Input.dispatchMouseEvent", { type, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, ...at })
  await pointer("mousePressed", checkPoints[0])
  await pointer("mouseMoved", checkPoints[1])
  await pointer("mouseReleased", checkPoints[1])
  await until(`document.querySelector('[data-list-bulk="2"]') !== null`, "dragging checks a range without opening it")
  await press("Escape")
  await pointer("mousePressed", checkPoints[0])
  await pointer("mouseMoved", checkPoints[1])
  await press("Escape")
  await pointer("mouseReleased", checkPoints[1])
  await frames()
  assert.equal(await evaluate(`!document.querySelector('[data-list-bulk]') && Boolean(document.querySelector('[data-automations=list]'))`), true, "Escape restores the selection and suppresses the click")
  await evaluate(`document.querySelector('${ROW("release-notes")}').focus()`)
  await press(" ")
  await press("ArrowDown", 8)
  await until(`document.querySelector('[data-list-bulk="2"]') !== null`, "Shift extends to the next enabled automation")
  await press("b")
  await until(`document.activeElement?.matches('[data-list-bulk] button')`, "B reaches the action without running it")
  await press("Escape")
  await until(`!document.querySelector('[data-list-bulk]') && document.querySelector('[data-automations=list]')`, "Escape clears before leaving the page")
  await press("a", MOD)
  await until(`Number(document.querySelector('[data-list-bulk]')?.dataset.listBulk) === document.querySelectorAll('[data-list-check]').length`, "select every enabled row")
  await click('[data-list-view="scheduled"]')
  await until(`!document.querySelector('[data-list-bulk]')`, "a different view drops checks")
  await click('[data-list-view="all"]')
  await evaluate(`document.querySelector('${ROW("release-notes")}').focus()`)
  await press("x")
  await evaluate(`document.querySelector('${ROW("sentry-triage")}').focus()`)
  await press("x")
  await until(`document.querySelector('[data-list-bulk="2"]') !== null`, "two rows checked")
  await capture("list-checked.png")
  await evaluate(`window.originalSwitch = window.mako.setAutomationEnabled
    window.mako.setAutomationEnabled = (project, id, ...rest) => id === "sentry-triage" ? Promise.reject(new Error("Unavailable")) : window.originalSwitch(project, id, ...rest)
    document.querySelector('[data-list-bulk] button').click(); true`)
  await until(`document.querySelector('[data-list-bulk="1"] button:enabled') && document.querySelector('${ROW("sentry-triage")} [aria-checked=true]') && document.body.innerText.includes("1 of 2 confirmed")`, "only the failed switch remains checked")
  await evaluate(`window.mako.setAutomationEnabled = window.originalSwitch; delete window.originalSwitch; document.querySelector('[data-list-bulk] button').click(); true`)
  await until(`import('/src/state/automations.ts').then(({ automationsStore, automationView }) => [['mako', 'release-notes'], ['verbiflow-site', 'sentry-triage']].every(([project,id]) => automationView(automationsStore.get(), '/Users/you/' + project, id)?.local.enabled === false) && document.querySelector('[data-list-bulk]') === null)`, "Turn off turns both off and clears the check")
  console.log("PASS: j/k walk the groups, x checks rows, Turn off acts on the checked")

  // 3. Keys on a row: arrows move, T switches it, R runs it now.
  await evaluate(`document.querySelector('${ROW("flaky-tests")}').focus()`)
  await press("ArrowDown")
  assert.match(await evaluate(`document.activeElement.dataset.automationRow`), /check-failed-fix$/, "ArrowDown moves to the next row")
  await press("ArrowUp")
  await press("t")
  // Never approved: T shows all it says first, and turns it on only once that's approved.
  await until(`document.querySelector('[data-automation-review="on"]') !== null`, "T on one never approved shows what it would approve")
  assert.ok(await evaluate(`document.querySelectorAll('[data-automation-review] [data-form-section]').length > 2`), "all of it, not a summary")
  await capture("review-turn-on-never-approved.png")
  await click('[data-review-approve]')
  await until(`import('/src/state/automations.ts').then(({ automationsStore, automationView }) => automationView(automationsStore.get(), '/Users/you/mako', 'flaky-tests')?.local.enabled === true)`, "approved, T turns it on")
  await until(`document.querySelector('[data-automation-review]') === null`, "the review closes")
  await evaluate(`document.querySelector('${ROW("flaky-tests")}').focus()`)
  await press("r")
  await until(`document.querySelector('[data-automation-key$="#flaky-tests"]')?.dataset.automationStanding === 'running'`, "R runs it now")
  await until(`[...document.querySelectorAll('[data-sonner-toast]')].some((toast) => toast.innerText.includes('Hunt flaky tests started'))`, "Run now's toast")
  await capture("list-run-now.png")
  await until(`document.querySelector('[data-automation-key$="#flaky-tests"] [data-automation-last="completed"]') !== null`, "the run completes live")
  console.log("PASS: arrows, T and R on a row; the run moves live")

  // The Run now toast occupies the top right, where the next page opens Run settings.
  await clearToasts()
  // 4. One automation's page and its runs.
  await evaluate(`document.querySelector('${ROW("nightly-ci-triage")}').focus()`)
  await press("Enter")
  await until(`document.querySelector('[data-automation-runs]') !== null`, "the runs")
  const runs = await evaluate(`[...document.querySelectorAll('[data-run-status]')].map((node) => node.dataset.runStatus)`)
  for (const status of ["fired", "completed", "skipped", "failed-to-start"]) assert.ok(runs.includes(status), `a ${status} run: ${runs}`)
  assert.equal(await evaluate(`document.querySelector('[data-run-skips]')?.dataset.runSkips`), "3", "three gate skips in a row fold into one line")
  assert.equal(await text('[data-run-pull]'), "Verbiflow/mako#1042")
  await openSettings()
  assert.equal(await evaluate(`document.querySelectorAll('[data-next-runs] span.tabular').length`), 3, "the next three runs")
  await closeSettings()
  await aligned("[data-automation-page] h1", "[data-automation-page] [aria-label=Notebook] h2", "[data-automation-page] [aria-label=Runs] h2")
  assert.ok(await evaluate(`document.querySelector('[data-automation-page] [aria-label=Runs]').offsetWidth > 900`), "runs use the wide desk")
  await capture("page-triage.png")
  const linkCount = () => evaluate(`import('/src/lib/bridge.ts').then(async ({ getMako }) => (await getMako().shares()).length)`)
  const beforeReview = await linkCount()
  const notebook = action => '[data-notebook-action="' + action + '"]'
  assert.match(await text("[data-notebook]"), /64 KiB/)
  await click(notebook("review"))
  await until(`document.querySelector('${notebook("import")}') !== null`, "local notes await consent")
  assert.equal(await evaluate(`document.querySelector('[data-output-file="1"]')`), null, "reviewing notes never opens remote file history")
  await click(notebook("empty"))
  await until(`document.querySelector('${notebook("local")}') !== null`, "an empty account notebook")
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-notebook] pre')].map(node => node.innerText)`), ["## Follow-up\nCheck the next weekly report.", "Empty"])
  assert.match(await text("[data-notebook-bytes]"), /42 bytes/)
  await evaluate(`document.querySelector('[data-notebook]').scrollIntoView({ block: "center" })`)
  await capture("notebook-empty.png")
  await narrow("[data-notebook]", "notebook-narrow.png")
  await click("[data-read-outputs]")
  await until(`document.querySelector('[data-output-file="1"]') !== null`, "account history without a local run")
  await click("[data-results-only]")
  assert.equal(await evaluate(`document.querySelectorAll("[data-run]").length`), 4)
  await click("[data-review-result]")
  await click("[data-compare-result]")
  assert.match(await text("[data-result-changes]"), /Two of three failures[\s\S]*One failure/)
  await click('[data-output-file="3"] [data-open-output]')
  await until(`document.querySelector('[data-output-preview]')?.innerText.includes("Failed suites: 1")`, "one private file")
  await click('[data-output-file="3"] [data-compare-output]')
  await until(`document.querySelector('[data-output-preview]')?.innerText.includes("Failed suites: 3")`, "the previous revision")
  assert.match(await text("[data-output-preview]"), /Compared with v2/)
  await evaluate(`document.querySelector('[data-output-preview]').scrollIntoView({ block: "center" })`)
  await capture("output-comparison.png")
  await narrow("[data-output-preview]", "output-narrow.png")
  await click(notebook("confirm"))
  await click(notebook("forget"))
  await until(`document.querySelector('${notebook("import")}') !== null`, "forget returns to local notes")
  assert.match(await text("[data-output-preview]"), /Compared with v2/, "forgetting notes leaves file revisions alone")
  await click("[data-results-only]")
  assert.equal(await linkCount(), beforeReview, "review never creates a live link")
  console.log("PASS: account files and results open and compare in place")
  await click('[data-run-details]')
  await until(`document.querySelector('[data-run-gate-context]') !== null`, "the gate's context")
  assert.match(await text("[data-run-more]"), /11873,11871/, "Details reveals the full gate key")
  assert.match(await text('[data-run-gate-context]'), /"failures": 2/)
  await click('[data-run-skips] button')
  await capture("page-triage-details.png")
  console.log("PASS: the page: statuses, folded skips, gate key and context, the pull request, next runs")

  // 5. A run's Thread opens, says what ran it, and leads back.
  await click('[data-run-thread="a7000000-0002-4000-8000-0000000000a2"]')
  await until(`!document.querySelector('[data-automations]') && document.querySelector('[data-automation-run-line="nightly-ci-triage"]') !== null`, "the Thread, with its line")
  assert.match(await text('[data-automation-run-line]'), /Run of Nightly CI triage/)
  assert.match(await text('[data-automation-run-line]'), /next/)
  await capture("thread-badge.png")
  await click('[data-automation-run-link]')
  await until(`document.querySelector('[data-automation-page="nightly-ci-triage"]') !== null`, "the badge opens the automation")
  console.log("PASS: a run's Thread says 'Run of … · next …' and leads back")

  // 5b. Where it runs: the Runs on line under its triggers, its popover anchored to it, and each run's place and why.
  assert.equal(await text("[data-runs-on-line]"), "on Studio")
  assert.ok(await evaluate(`(() => {
    const time = document.querySelector("[data-runs-on-next]")
    const format = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" })
    return time.textContent === "Next " + format.format(new Date(time.dateTime))
  })()`), "next occurrence uses the viewer's local calendar day and zone")
  assert.match(await text('[data-run="waiting"]'), /Waiting[\s\S]*Waiting for Studio until \d{1,2}:\d{2}/)
  assert.ok(await evaluate(`Boolean(document.querySelector('[data-run="waiting"] [data-run-waiting-here]') && document.querySelector('[data-run="waiting"] [data-run-waiting-cloud]'))`), "a waiting run offers Run here now and Run in the cloud now")
  assert.match(await text("[data-automation-runs]"), /Ran on Ada's MacBook Pro \(Studio was offline\)/)
  assert.match(await text("[data-automation-runs]"), /Ran in the cloud \(no device was online\)/)
  assert.match(await text("[data-automation-runs]"), /Missed[\s\S]*Missed: Studio was away past 12 h/)
  assert.equal(await evaluate(`[...document.querySelectorAll('[data-run-status="missed"]')].some((row) => row.querySelector('.text-caution'))`), true, "missed is amber, not a failure")
  await evaluate(`document.querySelector('[data-runs-on]').scrollIntoView({ block: 'center' }); true`)
  await capture("page-placement.png")
  await click("[data-runs-on-line]")
  await until(`document.querySelector('[data-runs-on-popover] [data-placement-fields]') !== null`, "the popover, anchored to the line")
  assert.equal(await evaluate(`document.querySelector('[data-place-choice="device:Studio"]')?.getAttribute('aria-checked')`), "true", "its place, picked")
  await capture("placement-popover.png")
  await click('[data-away-step="cloud"] [role="switch"]')
  await until(`document.querySelector('[data-placement-summary]')?.innerText === 'Runs on Studio · else another device · else waits up to 12 h'`, "the cloud step off, saved")
  await click('[data-place-choice="here"]')
  await until(`/^Runs on (this Mac|Ada's MacBook Pro) · else another device · else waits up to 12 h$/.test(document.querySelector('[data-placement-summary]')?.innerText ?? '')`, "this device picked")
  await click('[data-place-choice="device:Studio"]')
  await click('[data-away-step="cloud"] [role="switch"]')
  await until(`document.querySelector('[data-placement-summary]')?.innerText === 'Runs on Studio · else another device · else the cloud · else waits up to 12 h'`, "back as it was")
  await click("[data-runs-on-line]")
  await until(`document.querySelector('[data-runs-on-popover]') === null`, "closed from its line")
  await click('[data-run="waiting"] [data-run-waiting-here]')
  await until(`document.querySelector('[data-run="waiting"]')?.dataset.runStatus === 'fired'`, "Run here now runs it")
  console.log("PASS: the Runs on line, its popover's picker and steps, each run's place and why, and Run here now")

  // 6. Event causes, runWhen checks, cloud waiting, and decided proposals on their pages.
  await press("Escape")
  await click(ROW("release-notes"))
  await until(`document.querySelector('[data-automation-page="release-notes"] [data-run]') !== null`, "release notes' runs")
  assert.match(await text('[data-automation-runs]'), /Release v0\.171\.0 published in Verbiflow\/mako/)
  assert.match(await text('[data-automation-runs]'), /Not worth a run: 0\.170\.2 is a patch release/)
  assert.match(await text('[data-automation-page="release-notes"]'), /Earlier proposals[\s\S]*Approved/)
  await capture("page-event-runs.png")
  await press("Escape")
  await click(ROW("schema-doc"))
  await until(`document.querySelector('[data-automation-page="schema-doc"] [data-proposal-status="stale"]') !== null`, "a stale proposal")
  assert.match(await text('[data-automation-page="schema-doc"] [data-proposal-status="stale"]'), /Out of date/)
  await capture("page-stale-proposal.png")
  await press("Escape")
  await click(ROW("weekly-deps"))
  await until(`document.querySelector('[data-automation-page="weekly-deps"] [data-proposal-status="expired"]') !== null`, "an expired proposal")
  assert.match(await text('[data-automation-page-note]'), /Paused after 3 failed runs/)
  assert.equal(await text("[data-runs-on-next]"), null, "paused schedules have no next occurrence")
  await capture("page-paused-failed.png")
  await press("Escape")
  await click(ROW("check-failed-fix"))
  await until(`document.querySelector('[data-automation-page="check-failed-fix"]') !== null`, "the cloud trigger's page")
  assert.match(await text('[data-automation-page-note]'), /waits for the cloud account/)
  await capture("page-cloud-waiting.png")
  await press("Escape")
  // A file changed since its approval: the page shows the change, Run now shows it again first, and approving it turns it on.
  await click(ROW("broken-links"))
  await until(`document.querySelector('[data-automation-page="broken-links"] [data-automation-page-changed]') !== null`, "the change since it was approved")
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-automation-page-changed] [data-form-section][data-form-changed]')].map((node) => node.dataset.formSection)`), ["prompt"], "what changed, against what was approved")
  await capture("page-changed-since-approved.png")
  await press("r")
  await until(`document.querySelector('[data-automation-review="run"]') !== null`, "Run now shows what it would run first")
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-automation-review] [data-form-section][data-form-changed]')].map((node) => node.dataset.formSection)`), ["prompt"])
  await capture("review-run-now.png")
  await click('[data-review-cancel]')
  await until(`document.querySelector('[data-automation-review]') === null`, "cancelled")
  assert.equal(await evaluate(`import('/src/state/automations.ts').then(({ automationsStore }) => (automationsStore.get().runs['/Users/you/verbiflow-site\\u0000broken-links'] ?? []).some((run) => run.status === 'fired'))`), false, "cancelled, nothing ran")
  await click('[data-automation-page-approve]')
  await until(`document.querySelector('[data-automation-page-changed]') === null && import('/src/state/automations.ts').then(({ automationsStore, automationView }) => { const view = automationView(automationsStore.get(), '/Users/you/verbiflow-site', 'broken-links'); return view?.local.approved === view?.fingerprint })`, "approved as it reads now, and on")
  await press("Escape")
  console.log("PASS: a change since approval: shown on its page, shown again before Run now, approved explicitly")
  await click(ROW("flaky-tests"))
  await until(`document.querySelector('[data-automation-page="flaky-tests"] [data-proposal-status="declined"]') !== null`, "a declined proposal")
  await press("Escape")
  console.log("PASS: event causes with links, runWhen passes and skips, stale, expired, declined and approved proposals")

  // 7. Approve the pending change from the view: Review proposal opens it on its row, its diff, then the definition it writes.
  await click('[data-automation-key$="#nightly-ci-triage"] [data-automation-fix-action="review"]')
  await until(`document.querySelectorAll('[data-automation-key$="#nightly-ci-triage"] [data-proposal-status="pending"]').length === 1`, "the pending change opens on its row")
  // The change reads as the form with what changed marked in place: open sections where something changed, the rest
  // folded to a line; a paragraph changed with what it was, an item added, one removed; no line diff, no gate on show.
  const changed = await evaluate(`[...document.querySelectorAll('[data-automation-key$="#nightly-ci-triage"] [data-form-section]')].map((node) => [node.dataset.formSection, node.hasAttribute('data-form-folded') ? 'folded' : node.hasAttribute('data-form-changed') ? 'changed' : 'open'])`)
  assert.deepEqual(changed, [["prompt", "changed"], ["triggers", "changed"], ["start", "changed"], ["thread", "folded"], ["limits", "changed"], ["result", "folded"], ["details", "open"]], `the form marks what changes, in order: ${jsString(changed)}`)
  assert.ok(await evaluate(`(() => { const card = document.querySelector('[data-automation-key$="#nightly-ci-triage"] [data-proposal]'); return card.querySelectorAll('[data-form-item="changed"] [data-form-was]').length > 0 && card.querySelectorAll('[data-form-item="added"]').length > 0 && card.querySelectorAll('[data-form-item="removed"]').length > 0 })()`), "a paragraph changed with what it was, an item added and one removed")
  assert.equal(await evaluate(`document.querySelectorAll('[data-automation-key$="#nightly-ci-triage"] [data-diff-line], [data-automation-key$="#nightly-ci-triage"] [data-proposal] .font-mono:not([data-form-gate])').length`), 0, "no line diff, and no monospace outside the gate")
  assert.equal(await evaluate(`document.querySelector('[data-automation-key$="#nightly-ci-triage"] [data-form-details]').getAttribute('aria-expanded')`), "false", "the gate waits under Details")
  assert.match(await text('[data-automation-key$="#nightly-ci-triage"] [data-form-section="triggers"]'), /When a check fails in Verbiflow\/mako, only if the check is on main/)
  assert.match(await text('[data-automation-key$="#nightly-ci-triage"] [data-form-field="Model"][data-form-mark="changed"]'), /claude-sonnet-5[\s\S]*Was claude-opus-5-5/)
  assert.equal(await evaluate(`document.querySelectorAll('[data-automation-key$="#nightly-ci-triage"] [data-form-section="start"] [data-form-mark="changed"]').length`), 2, "only the model and reasoning are marked")
  await evaluate(`document.querySelector('[data-automation-key$="#nightly-ci-triage"] [data-proposal]').scrollIntoView({ block: 'center' })`)
  await capture("list-proposal.png")
  await click('[data-automation-key$="#nightly-ci-triage"] [data-proposal-answer="approve"]')
  await until(`import('/src/state/automations.ts').then(({ automationsStore, automationView }) => automationView(automationsStore.get(), '/Users/you/mako', 'nightly-ci-triage')?.definition.start.model === 'claude-sonnet-5')`, "the approved change written")
  assert.equal(await evaluate(`document.querySelectorAll('[data-automation-key$="#nightly-ci-triage"] [data-proposal-status="pending"]').length`), 0, "no longer pending on its row")
  await click('[data-automation-proposed="pr-review-digest"] [data-automation-fix-action="review"]')
  await until(`Boolean(document.querySelector('[data-automation-proposed="pr-review-digest"] [data-proposal-answer="decline"]'))`, "the proposed create opens")
  // Before the person decides, its card says approving turns it on, and when it then runs, as the form says its trigger.
  assert.equal(await evaluate(`document.querySelector('[data-automation-proposed="pr-review-digest"] [data-form-lead]')?.dataset.formStarts ?? null`), "on")
  assert.match(await text('[data-automation-proposed="pr-review-digest"] [data-form-lead]'), /^Turns on when you approve: runs every weekday at .+\.$/)
  assert.doesNotMatch(await text('[data-automation-proposed="pr-review-digest"] [data-proposal]'), /off until you turn it on/)
  await evaluate(`document.querySelector('[data-automation-proposed="pr-review-digest"] [data-proposal]').scrollIntoView({ block: 'start' })`)
  await capture("create-proposal-dark.png")
  await checkPageMaterial(evaluate, until, "[data-automations]", "light")
  await capture("create-proposal-light.png")
  await checkPageMaterial(evaluate, until, "[data-automations]")
  await click('[data-automation-proposed="pr-review-digest"] [data-proposal-answer="decline"]')
  await until(`document.querySelector('[data-automation-proposed]') === null`, "the declined create leaves")
  assert.equal(await store(`state.projects[0].proposals.find((each) => each.id === 'p-pr-digest').status`), "declined")
  assert.equal(await evaluate(`document.querySelector('[data-rail-top-row="automations"]')?.dataset.automationsProposed ?? null`), null, "the rail's count clears")
  console.log("PASS: approve and decline from the view; the rail's count follows")

  // 8. The Inbox's card: a fresh scene, the proposal's diff, declined and approved from the card (its ask settles with it).
  for (const answer of ["decline", "approve"]) {
    await open(`${base}?mock&app=automations`)
    await evaluate(`import('/src/components/inbox/open-inbox.ts').then(({ openInbox }) => openInbox())`)
    // Only the selected ask opens its card.
    await until(`document.querySelector('[data-inbox-item$=":a7000000-ask0-4000-8000-0000000000aa"]') !== null`, "the proposing Thread's ask")
    await evaluate(`document.querySelector('[data-inbox-item$=":a7000000-ask0-4000-8000-0000000000aa"]').click(); true`)
    await until(`document.querySelector('[data-inbox] [data-inbox-proposal="p-triage-faster"] [data-form-section="prompt"]') !== null`, "the Inbox's proposal card")
    assert.match(await text('[data-inbox-proposal]'), /Proposes a change/)
    assert.match(await text('[data-inbox-item]:has([data-inbox-proposal])'), /Speed up the nightly triage/, "the card names the proposing Thread")
    assert.ok(await evaluate(`Boolean(document.querySelector('[data-inbox-proposal] [data-proposal-show]'))`), "a way to the automation")
    if (answer === "decline") await capture("inbox-proposal.png")
    await click(`[data-inbox-proposal] [data-proposal-answer="${answer}"]`)
    await until(`document.querySelector('[data-inbox-proposal]') === null`, `the ${answer}d ask leaves the Inbox`)
    const decided = await store(`state.projects[0].proposals.find((each) => each.id === 'p-triage-faster').status`)
    assert.equal(decided, answer === "approve" ? "approved" : "declined")
    const model = await store(`state.projects[0].automations.find((each) => each.definition.id === 'nightly-ci-triage').definition.start.model`)
    assert.equal(model, answer === "approve" ? "claude-sonnet-5" : "claude-opus-5-5")
  }
  console.log("PASS: the Inbox's card shows the diff and decides by what it shows, both ways")

  // An agent's proposals of a skill, a server on Mako's list, a rule and a hook: each card reads its proposal, shows where
  // it applies by the project's name and its change as a form (a rule as prose, settings as fields), never a file's lines
  // or a raw folder, and is decided there; a server's card names the values it needs, never one.
  await open(`${base}?mock&app=automations`)
  await evaluate(`import('/src/components/inbox/open-inbox.ts').then(({ openInbox }) => openInbox())`)
  const cards = [
    { ask: "a7000000-ask0-4000-8000-0000000000ab", id: "p-skill-release-notes", line: /add the skill release-notes/, says: /This project's skills[\s\S]*a skill keeps it the same[\s\S]*Adds this skill:[\s\S]*Name\s*release-notes[\s\S]*What it says[\s\S]*grouped by area/, shot: "inbox-skill-proposal.png", decide: "approve", status: "approved" },
    { ask: "a7000000-ask0-4000-8000-0000000000ac", id: "p-mcp-linear", line: /add the MCP server linear/, says: /MCP server linear, for every Thread[\s\S]*Adds this server to Mako's list:[\s\S]*Connects to\s*https:\/\/mcp\.linear\.app\/mcp[\s\S]*It needs Authorization: you give it on its own card/, shot: "inbox-mcp-proposal.png", decide: "approve", status: "approved" },
    { ask: "a7000000-ask0-4000-8000-0000000000ad", id: "p-rule-lint", line: /change the rules for this folder/, says: /The rules for this folder[\s\S]*always pnpm in this repo[\s\S]*Adds a rule: Always use pnpm in this repo, never npm or yarn: pnpm test, pnpm dev\.[\s\S]*1 other rule stays as it is/, shot: "inbox-rule-proposal.png", decide: "decline", status: "declined" },
    { ask: "a7000000-ask0-4000-8000-0000000000ae", id: "p-hook-lint", line: /add the hook PreToolUse in Claude Code/, says: /Hook PreToolUse in Claude Code, in this project's files[\s\S]*Adds this hook:[\s\S]*Event\s*PreToolUse[\s\S]*Matches\s*Bash[\s\S]*Runs\s*npm run lint/, shot: "inbox-hook-proposal.png", decide: "approve", status: "approved" },
  ]
  for (const card of cards) {
    const item = `[data-inbox-item$=":${card.ask}"]`
    await until(`document.querySelector('${item}') !== null`, `the ${card.id} ask`)
    assert.match(await text(item), card.line)
    await evaluate(`document.querySelector('${item}').click(); true`)
    const proposal = `[data-inbox] [data-config-proposal="${card.id}"]`
    await until(`document.querySelector('${proposal}') !== null`, `${card.id}'s card`)
    assert.match(await text(proposal), card.says)
    assert.doesNotMatch(await text(proposal), /\/(?:Users|home|var|tmp)\//, "no raw folder on the card")
    assert.equal(await evaluate(`document.querySelectorAll('${proposal} .font-mono:not(code)').length`), 0, "no line diff: monospace only for inline code")
    await capture(card.shot)
    if (card.id === "p-rule-lint") {
      assert.match(await evaluate(`document.querySelector('${proposal} [data-proposal-project]').title`), /^~\//, "the folder, shortened, is the project's tooltip")
      await click(`${proposal} button[data-proposal-kept]`)
      await until(`document.querySelector('${proposal} ul[data-proposal-kept]')?.innerText.includes('Keep pull requests under 400 lines.')`, "the rules it leaves, a press away")
    }
    await click(`${proposal} [data-proposal-decide="${card.decide}"]`)
    await until(`document.querySelector('${proposal}')?.dataset.proposalStatus === '${card.status}' || document.querySelector('${proposal}') === null`, `${card.id} ${card.status} from its card`)
  }
  assert.ok(!(await text('[data-inbox]')).includes("Bearer"), "no value is on any card")
  console.log("PASS: proposals of a skill, a server, a rule and a hook each show their change as a form on their Inbox card and are decided there")

  // A proposal's ask card, in its Thread or before the Inbox read its proposal, never approves unseen: it leads to the
  // change, or only declines.
  const ask = `{ id: 'ask-1', want: { kind: 'proposal', proposal: 'p-x', of: 'automation', change: 'enable', target: 'x', cwd: '/Users/you/mako' }, at: 0 }`
  const choices = await evaluate(`import('/src/state/agent-ask-cards.ts').then(({ agentAskCard }) => [agentAskCard('c', ${ask}, 'Claude').choices.map((each) => each.label), agentAskCard('c', ${ask}, 'Claude', undefined, () => {}).choices.map((each) => each.label)])`)
  assert.deepEqual(choices, [["Decline"], ["Review the change", "Decline"]], "no Allow without the change shown")
  console.log("PASS: a proposal's ask card leads to its change, never approves unseen")

  // 9. The editor: new from blank, validation, schedule picker, save, and the row it adds.
  await click('[data-rail-top-row="automations"]')
  await until(`document.querySelector('[data-automations="list"] [data-automation-row]') !== null`, "the list again")
  await press("n")
  await until(`document.querySelector('[data-automations-new] [data-template="ci-triage"]') !== null`, "starting points")
  await clearToasts()
  await aligned("[data-automations-new] h1", "[data-template=describe]")
  await capture("new-templates.png")
  await click('[data-template="blank"]')
  await until(`document.querySelector('[data-automation-editor="new"]') !== null`, "the editor")
  await until(`document.activeElement?.matches('[data-automation-name]')`, "the name takes the keyboard")
  await aligned("[data-automation-editor] h1", "[data-automation-editor] section h2")
  await narrow("[data-automation-name]", "editor-narrow.png")
  await press("s", MOD)
  await until(`document.querySelector('[data-field-problem="name"]') !== null && document.querySelector('[data-field-problem="objective"]') !== null`, "save shows what's missing")
  await capture("editor-validation.png")
  await type("Morning standup notes")
  assert.equal(await evaluate(`document.querySelector('[data-automation-id]').value`), "morning-standup-notes", "the id follows the name")
  await fill("[data-automation-objective]", "Summarise yesterday's merged pull requests and today's open reviews for the standup.")
  await fill('[data-trigger-index="0"] [data-schedule-preset]', "weekly")
  await until(`document.querySelector('[data-trigger-index="0"] [aria-label="Day of the week"]') !== null`, "weekly asks for a day")
  await fill('[data-trigger-index="0"] [aria-label="Day of the week"]', "2")
  await fill('[data-trigger-index="0"] [aria-label="Time"]', "08:30")
  await fill('[data-trigger-index="0"] [data-schedule-zone]', "Europe/London")
  assert.match(await text('[data-automation-summary]'), /every Tuesday at 8:30 in Europe\/London/)
  assert.equal(await evaluate(`document.querySelectorAll('[data-trigger-index="0"] [data-next-runs] span.tabular').length`), 3, "next three runs")
  await click("[data-add-trigger]")
  await until(`document.querySelector('[data-add-trigger-kind="github"]') !== null`, "the trigger menu")
  assert.equal(await evaluate(`document.querySelector('[data-add-trigger-kind="slack"]').hasAttribute('data-disabled')`), true, "Slack can't be added")
  assert.equal(await text('[data-add-trigger-kind="slack"] [data-add-trigger-unconnected]'), "Slack isn't connected to Mako's cloud yet")
  await capture("editor-add-trigger.png")
  await click('[data-add-trigger-kind="commit"]')
  await until(`document.querySelector('[data-trigger-index="1"][data-trigger-kind="commit"]') !== null`, "a commit trigger")
  await fill('[data-trigger-index="1"] [aria-label="Branch"]', "main")
  await fill('[data-trigger-index="1"] [data-run-when]', "The commit changes a migration")
  await fill("[data-start-harness]", "claude")
  await fill("[data-start-access]", "auto")
  await until(`document.querySelector('[data-access-lowered]') !== null`, "a harness without the access says where its runs start")
  assert.match(await text("[data-access-lowered]"), /has no Auto review, so its runs start on Accept edits\./)
  await evaluate(`document.querySelector('[data-access-lowered]').scrollIntoView({ block: 'center' }); true`)
  await capture("editor-access-lowered.png")
  await fill("[data-start-access]", "edits")
  await until(`document.querySelector('[data-access-lowered]') === null`, "nothing to say where it has it")
  await evaluate(`document.querySelector('[data-choice="result:pull-request"] input').click()`)
  await capture("editor-new.png")
  await evaluate(`document.querySelector('[data-automation-editor] .overflow-y-auto').scrollTo(0, 99999)`)
  await capture("editor-new-bottom.png")
  assert.match(await text("[data-shared-note]"), /Shared with the repo[\s\S]*On or off on all your devices/)
  await click("[data-automation-save]")
  await until(`document.querySelector('[data-automation-page="morning-standup-notes"]') !== null`, "saved, its page")
  const saved = await store(`state.projects[0].automations.find((each) => each.definition.id === 'morning-standup-notes')`)
  assert.equal(saved.definition.triggers[0].cron, "30 8 * * 2")
  assert.equal(saved.definition.triggers[1].runWhen, "The commit changes a migration")
  assert.equal(saved.definition.start.harness, "claude")
  assert.equal(saved.definition.result, "pull-request")
  assert.equal(saved.local.enabled, false, "a new one starts off")
  await capture("page-new.png")
  console.log("PASS: blank to saved: validation, id from name, schedule picker, next runs, a second trigger, off on save")

  // 10. Edit round-trip: change the name and the schedule to a custom cron; a bad cron says why; the page reads it back.
  await press("e")
  await until(`document.querySelector('[data-automation-editor="morning-standup-notes"]') !== null`, "the editor on it")
  assert.equal(await evaluate(`document.querySelector('[data-automation-name]').value`), "Morning standup notes")
  assert.match(await text("[data-automation-editor] [data-notebook]"), /64 KiB/)
  await click(notebook("review"))
  await until(`document.querySelector('[data-notebook-bytes]')?.innerText === '42 bytes'`, "the editor checks notebook size")
  assert.equal(await evaluate(`document.querySelectorAll('[data-notebook] pre, [data-notebook-action="import"]').length`), 0, "the editor only shows sizes")
  await evaluate(`document.querySelector('[data-notebook]').scrollIntoView({ block: "center" })`)
  await clearToasts()
  await aligned("[data-automation-editor] h1", "[data-automation-editor] [aria-label=Notebook] h2")
  await capture("editor-notebook-size.png")
  await fill("[data-automation-name]", "Standup notes")
  assert.equal(await evaluate(`document.querySelector('[data-automation-id]').value`), "morning-standup-notes", "an existing id stays")
  await fill('[data-trigger-index="0"] [data-schedule-preset]', "custom")
  await fill('[data-trigger-index="0"] [data-cron-input]', "0 8 * *")
  await until(`document.querySelector('[data-cron-problem]') !== null`, "a four-field cron says why")
  await capture("editor-bad-cron.png")
  await fill('[data-trigger-index="0"] [data-cron-input]', "0 8 * * 2,4")
  await until(`document.querySelector('[data-cron-problem]') === null`, "fixed")
  await click('[data-remove-trigger="1"]')
  await press("s", MOD)
  await until(`document.querySelector('[data-automation-page="morning-standup-notes"]') !== null`, "saved")
  assert.match(await text('[data-automation-page="morning-standup-notes"] h1'), /Standup notes/)
  await openSettings()
  assert.match(await text('[role=dialog] [data-form-trigger="schedule"]'), /On a custom schedule, 0 8 \* \* 2,4 in Europe\/London/)
  assert.equal(await evaluate(`document.querySelectorAll('[role=dialog] [data-form-trigger]').length`), 1, "the removed trigger is gone")
  await closeSettings()
  await press("e")
  await until(`document.querySelector('[data-cron-input]')?.value === '0 8 * * 2,4'`, "the editor reads it back")
  await press("Escape")
  await until(`document.querySelector('[data-automation-page="morning-standup-notes"]') !== null`, "Escape leaves an unchanged editor")
  console.log("PASS: edit, a bad cron, save, and the page and editor read it back")

  // 11. A cloud trigger in the editor: its webhook window and what happens while this Mac is off.
  await press("Escape")
  await click(ROW("stripe-webhook"))
  await press("e")
  await until(`document.querySelector('[data-webhook-window]')?.value === '300'`, "a webhook's gathering window")
  assert.equal(await evaluate(`document.querySelectorAll('[data-placement-fields] [data-away-step]').length`), 3, "where it goes while its place is away: another device, the cloud, waiting")
  await evaluate(`document.querySelector('[data-trigger-index="0"]').scrollIntoView({ block: 'start' }); true`)
  await capture("editor-cloud-trigger.png")
  await click("[data-webhook-address]")
  await until(`document.querySelector('[data-webhook-secret]') !== null`, "its address and its secret, once")
  assert.match(await text("[data-webhook-url]"), /^https:\/\/hooks\.mako\.dev\/.+stripe-forward$/)
  const firstSecret = await text("[data-webhook-secret]")
  assert.match(await text("[data-webhook-signing]"), /Mako-Timestamp.+Mako-Delivery.+Mako-Signature: v1=.+timestamp\.delivery\.body/, "how the sender signs, its delivery ID included")
  assert.match(firstSecret, /^whsec_/)
  await capture("editor-webhook-secret.png")
  await click("[data-webhook-rotate]")
  await until(`document.querySelector('[data-confirm-action]') !== null`, "rotating asks first")
  await click("[data-confirm-action]")
  await until(`document.querySelector('[data-webhook-secret]')?.innerText !== ${jsString(firstSecret)}`, "a new secret")
  await until(`document.querySelector('[data-confirm-dialog]') === null`, "the confirmation gone")
  await capture("editor-webhook-rotated.png")
  console.log("PASS: a webhook's address, its secret shown once, and Rotate")
  await press("Escape")
  await until(`document.querySelector('[data-automation-page="stripe-webhook"]') !== null`, "back to its page")
  await press("Escape")
  await until(`document.querySelector('[data-automations="list"]') !== null`, "back to the list")

  // 12. Duplicate and delete with Undo, from the row's menu.
  await click(`[data-automation-key$="#openapi-sync"] [data-automation-menu]`)
  await until(`document.querySelector('[data-automation-action="duplicate"]') !== null`, "the row's menu")
  await capture("row-menu.png")
  await click('[data-automation-action="duplicate"]')
  await until(`document.querySelector('[data-automation-editor="new"]') !== null && document.querySelector('[data-automation-id]').value === 'openapi-sync-copy'`, "a copy in the editor")
  await click("[data-automation-save]")
  await until(`document.querySelector('[data-automation-page="openapi-sync-copy"]') !== null`, "the copy saved")
  await press("Escape")
  await click(`[data-automation-key$="#openapi-sync-copy"] [data-automation-menu]`)
  await click('[data-automation-action="delete"]')
  await until(`document.querySelector('[data-automation-key$="#openapi-sync-copy"]') === null`, "deleted")
  await until(`[...document.querySelectorAll('[data-sonner-toast] button')].some((button) => button.innerText === 'Undo')`, "Undo offered")
  await evaluate(`[...document.querySelectorAll('[data-sonner-toast] button')].find((button) => button.innerText === 'Undo').click()`)
  await until(`document.querySelector('[data-automation-key$="#openapi-sync-copy"]') !== null`, "Undo puts it back")
  console.log("PASS: duplicate, delete, undo")

  // 13. "Make this an automation" from a Thread's menu.
  await press("Escape")
  await until(`!document.querySelector('[data-automations]')`, "back to the conversation")
  const proposer = "[data-automation-test-row]"
  await until(`(() => { const row = [...document.querySelectorAll('.thread-jump-scope [data-thread-row]')].find((node) => node.innerText.includes('Speed up the nightly triage')); row?.setAttribute('data-automation-test-row', ''); return Boolean(row) })()`, "the proposing Thread's row")
  await click(proposer, "right")
  await until(`document.querySelector('[data-thread-action="make-automation"]') !== null`, "the Thread's menu")
  await capture("thread-menu.png")
  await click('[data-thread-action="make-automation"]')
  await until(`document.querySelector('[data-automation-editor="new"]') !== null`, "the editor from the Thread")
  assert.match(await text('[data-automation-editor] h1'), /Make this an automation/)
  assert.match(await evaluate(`document.querySelector('[data-automation-objective]').value`), /Do again what this Thread/)
  await capture("editor-from-thread.png")
  await press("Escape")
  console.log("PASS: Make this an automation from a Thread's menu")

  // 14. Nothing yet: what should run on its own, in the person's words, which starts a Thread asking for it; templates under it.
  await evaluate(`Promise.all([import('/src/state/automations.ts'), import('/src/state/automations-view.ts'), import('/src/state/screen-origin.ts')]).then(([{ automationsStore }, { openAutomations }, { personNow }]) => { openAutomations(personNow()); setTimeout(() => automationsStore.set({ projects: [], elsewhere: [] }), 300) })`)
  await until(`document.querySelector('[data-automations-empty] [data-template="ci-triage"]') !== null && document.querySelector('[data-automations-empty] [data-template="describe"]') !== null`, "the empty state")
  assert.equal(await evaluate(`document.querySelector('[data-list-toolbar]')`), null, "no toolbar with nothing to filter")
  await until(`document.activeElement?.matches('[data-automations-describe]')`, "the field takes the keyboard")
  await capture("empty.png")
  await type("every morning, summarise yesterday's merged pull requests")
  await press("Enter")
  await until(`!document.querySelector('[data-automations]') && document.querySelector('.composer-input')?.value === "Make an automation that every morning, summarise yesterday's merged pull requests"`, "a new Thread asking for it")
  console.log("PASS: the empty state asks what should run on its own and starts a Thread with it; templates under it")

  await open(`${base}?mock&app=automations&tidy`)
  await click('[data-rail-top-row="automations"]')
  await until(`document.querySelector('${ROW("tidy-finished-work")}') !== null`, "Tidy listed")
  await click(ROW("tidy-finished-work"))
  await until(`document.querySelector('[data-automation-page="tidy-finished-work"]') !== null`, "Tidy details")
  assert.equal(await text("[data-runs-on-next]"), null, "off schedules have no next occurrence")
  await openSettings()
  assert.equal(await evaluate("document.querySelectorAll('[data-next-runs]').length"), 0, "off schedules have no upcoming runs")
  await closeSettings()
  assert.match(await text("[data-automation-page]"), /Undo reopens the Thread but can’t restore deleted files/)

  await open(`${base}?mock&app=automations&tidy=offline&findings`)
  await evaluate(`import('/src/components/inbox/open-inbox.ts').then(({ openInbox }) => openInbox())`)
  const findings = '[data-automation-review="findings"]'
  await until(`document.querySelector('${findings}') && document.querySelector('[data-tidy-review]')`, "both grouped reviews")
  await clearToasts()
  await frames()
  await click(findings)
  await until(`document.activeElement?.matches('[role=dialog] h2')`, "read the findings without opening a tooltip")
  assert.equal(await evaluate(`document.querySelectorAll('[role=dialog] li').length`), 3)
  await press("Escape")
  await until(`document.activeElement?.matches('${findings}') && !document.querySelector('[role=dialog]')`, "one Escape returns to the same review")
  assert.match(await text("[data-tidy-review]"), /Review 3/)
  console.log("PASS: an Inbox result opens and closes independently of Tidy")

  // A whole reading comes over the bridge. Reverse it so slicing before sorting would lose the first results.
  await open(`${base}?mock&app=automations`)
  await evaluate(`(async () => {
    const reading = await window.mako.automations()
    const project = reading.projects.find(each => each.automations.length)
    const seed = project.automations[0]
    project.proposals = []
    project.automations = Array.from({length: 2000}, (_, index) => {
      const id = 'daily-' + String(1999 - index).padStart(4, '0')
      return {...seed, standing: 'on', issues: [], activeRun: undefined, lastRun: undefined,
        local: {...seed.local, enabled: true, cloudIssue: undefined},
        definition: {...seed.definition, id, name: id}}
    })
    window.mako.automations = async () => structuredClone({projects: [project], elsewhere: []})
  })()`)
  await click('[data-rail-top-row="automations"]')
  await until(`document.querySelector('${ROW("daily-0000")}') && document.querySelector('[data-automations-summary]').innerText.includes("2000")`, "sorted full reading")
  const mounted = () => evaluate(`document.querySelectorAll('[data-automation-row]').length`)
  assert.ok(await mounted() < 100)
  await evaluate(`document.querySelector('${ROW("daily-0023")}').focus()`)
  await press("ArrowDown", 8)
  await until(`document.activeElement.closest('${ROW("daily-0024")}') && document.querySelector('[data-list-bulk="2"]')`, "extend checks across a page")
  await press("Escape")
  await press("ArrowUp")
  await press("ArrowDown")
  await until(`document.activeElement.matches('${ROW("daily-0024")}')`, "walk across a page")
  await press("a", MOD)
  await until(`document.querySelector('[data-list-bulk="2000"]') !== null`, "check even unmounted rows")
  const bottom = () => evaluate(`(() => {
    const box = document.querySelector('[data-automations] [data-list-scroller]')
    box.scrollTop = box.scrollHeight
  })()`)
  await bottom()
  await until(`document.querySelector('${ROW("daily-1999")} [aria-checked=true]') !== null`, "last row mounts checked")
  assert.ok(await mounted() < 150)
  await capture("window-end.png")
  await evaluate(`import('/src/state/automations.ts').then(async ({ applyAutomationsChanged }) => {
    const [project] = (await window.mako.automations()).projects
    project.automations[0].definition.name = 'aaa-first'
    project.automations[500].fingerprint = 'changed-off-screen'
    applyAutomationsChanged(project)
  })`)
  await until(`document.querySelector('[data-automation-row]')?.matches('${ROW("daily-1999")}')`, "a refreshed last row sorts first")
  await until(`document.querySelector('[data-list-bulk="1999"]') !== null`, "a new off-screen revision drops its check")
  await press("Escape")
  await fill("[data-automations-search]", "daily-1998")
  await until(`document.querySelector('${ROW("daily-1998")}') && document.querySelectorAll('[data-automation-row]').length === 1`, "search includes every row")
  await fill("[data-automations-search]", "")
  await bottom()
  await until(`document.querySelector('${ROW("daily-1998")}') !== null`, "new last row")
  await evaluate(`document.querySelector('${ROW("daily-1998")}').focus()`)
  await press("e")
  await until(`document.querySelector('[data-automations=edit]') !== null`, "edit the last automation")
  await press("Escape")
  await until(`document.querySelector('[data-automation-page="daily-1998"]') !== null`, "return to its details")
  await press("Escape")
  await until(`document.activeElement.matches('${ROW("daily-1998")}') && document.activeElement.getBoundingClientRect().bottom <= innerHeight`, "return to the last row in view")
  assert.ok(await mounted() < 150)
  console.log("PASS: a large reading keeps its order, checks, live changes, search and focus across pages")

  // 15. A routed window (the web desk) draws no Automations: no row, no view.
  await navigate(window, `${base}scripts/web-desk.html?app=busy`)
  await until(`document.querySelector('[data-rail-top]') !== null`, "the web desk")
  assert.equal(await evaluate(`document.querySelector('[data-rail-top-row="automations"]')`), null, "no Automations row on the web desk")
  console.log("PASS: the web desk leaves Automations out")

  assert.deepEqual(errors.filter((message) => !/Download the React DevTools/.test(message)), [])
  guard.done()
  console.log("Automations UI: passed")
  app.exit(0)
}
