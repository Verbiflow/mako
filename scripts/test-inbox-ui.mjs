import { checkPageMaterial } from "./lib/list-page-material.mjs"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { manualDevUpdates } from "../electron/dev-updates.mjs"
import { electronExit, guardElectronCheck } from "./lib/electron-check.mjs"
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, capturedPage, navigate, press, withMotion } from "./lib/test-window.mjs"
import { checkInboxNavigation } from "./lib/inbox-navigation-ui.mjs"

/**
 * The rail's top rows and the Inbox, against the production components on the Apex scene (`?mock&app=apex`, "Mobile
 * polish" and its twelve Fins): the rows in order with no view switch under them, the Inbox's count equal to the
 * needs-you facts the marks read (each Fin blocked on the person, each Thread whose status needs the person), an
 * answer in the Inbox reaching the Apex's host and moving that Fin to working in the Inbox and the rail at once,
 * Cmd+Shift+U opening it, and the phone's list with Search and the Inbox in its bar, Needs you at its head, the asking
 * Fins as rows of their own and its Inbox screen answering in place. Screenshots stay in the printed directory.
 */

if (process.versions.electron) {
  void checkWindow().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const { uiVite } = await import("./lib/ui-vite.mjs")
  const portAt = process.argv.indexOf("--port")
  const port = portAt === -1 ? 0 : Number(process.argv[portAt + 1])
  const root = testScratch("mako-inbox-ui-")
  const server = await uiVite({
    cacheDir: join(root, "cache"),
    define: { "import.meta.env.MAKO_MANUAL_RELOAD": "true" },
    plugins: [manualDevUpdates()],
    server: { host: "127.0.0.1", port, strictPort: port !== 0 },
  })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-inbox-check", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_UI_TEST_ROOT: root, MAKO_UI_TEST_URL: server.resolvedUrls.local[0] }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((resolveExit, reject) => {
      child.once("error", reject)
      child.once("exit", (code, signal) => resolveExit(electronExit("The Inbox UI check", code, signal)))
    })
  } finally {
    await server.close()
  }
}

/** The needs-you facts, read in the page from the contract and the Thread status the marks read, not from the Inbox. */
const NEEDS_FACTS = `Promise.all([import('/src/state/acp-state.ts'), import('/src/state/apex-fins.ts'), import('/packages/host/src/contracts/children.ts'), import('/src/state/thread-store.ts'), import('/src/state/thread-status.ts'), import('/src/state/setup.ts'), import('/src/state/apexes.ts')]).then(([{ acpStore }, { threadChildren }, { childStateOf, childGroup }, { threadsStore }, { threadStatus }, { allAsks, setupStore }, { apexesStore, planAsksOf, planKey }]) => {
  const acp = acpStore.get()
  const apexes = [...new Set(Object.values(acp.conversations).flatMap((conversation) => conversation.kind === 'live' && conversation.threadId ? [conversation.threadId] : []))]
  const fins = apexes.flatMap((thread) => threadChildren(acp, thread).filter((agent) => { const state = childStateOf(agent); return childGroup(state) === 'needs' && state.on !== 'lead' }).map((agent) => ({ apex: thread, fin: agent.child.thread })))
  const asking = new Set(fins.flatMap((fin) => [fin.apex, fin.fin]))
  const state = threadsStore.get()
  const threads = state.threads.filter((ref) => !ref.parent && !asking.has(ref.threadId) && threadStatus(ref, state).kind === 'needs-permission').map((ref) => ref.path)
  // A Setup ask waits on the person too, once its folder's Setup has been read: each listed once.
  const setup = allAsks(setupStore.get()).map((entry) => entry.ask.id)
  // And an Apex's plan lines under Waiting on you, which the Inbox lists under Needs you beside its asks.
  const apexState = apexesStore.get()
  const plans = planAsksOf(Object.values(apexState.byThread), apexState.plans).map(planKey)
  return { fins: fins.map((fin) => fin.fin), threads, setup, plans }
})`

/** What the window shows, for a timed-out condition: the conversation and record open, the panes, the tabs and the Inbox. */
const ON_SCREEN = `Promise.all([import('/src/state/acp-state.ts'), import('/src/state/thread-store.ts'), import('/src/state/thread-groups.ts'), import('/src/state/viewer.ts'), import('/src/state/session.ts')]).then(([{ acpStore }, { threadsStore }, { threadGroupsStore }, { viewerStore }, { store }]) => {
  const threads = threadsStore.get()
  return {
    phase: store.get().phase,
    active: acpStore.get().activeKey,
    viewing: threads.viewing?.ref.path ?? null,
    opening: threads.opening ? { kind: threads.opening.kind, path: threads.opening.ref.path, error: threads.opening.error } : null,
    openThread: threadGroupsStore.get().open,
    panes: viewerStore.get().panes.map((pane) => ({ id: pane.id, tabs: pane.tabIds, session: pane.session })),
    focused: viewerStore.get().focusedPaneId,
    tabs: [...document.querySelectorAll('[data-session-tab]')].map((tab) => tab.dataset.sessionTab + (tab.getAttribute('aria-selected') === 'true' ? ' (selected)' : '')),
    inbox: Boolean(document.querySelector('[data-inbox]')),
    main: document.querySelector('main')?.innerText.slice(0, 200) ?? null,
  }
})`

async function checkWindow() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_UI_TEST_ROOT
  const base = process.env.MAKO_UI_TEST_URL
  app.setPath("userData", join(root, "profile"))
  withMotion(app)
  await app.whenReady()
  const window = new BrowserWindow({ width: 1440, height: 900, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  atSize(window, 1440, 900)
  const page = window.webContents
  page.debugger.attach("1.3")
  // The whole check's bound, past every step's own 15 s: the open boundaries alone load the desk nine times, and a Mac
  // runner at load passed 120 s waiting on one of them, nothing stuck (#1784's run, 2026-12-05).
  const guard = guardElectronCheck({ app, page, name: "The Inbox UI check", ms: 300_000 })
  const errors = []
  page.on("console-message", (details) => {
    if (details.level === "error") errors.push(details.message)
    if (details.level === "error" || details.level === "warning") console.error(`[ui] ${details.message}`)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const frames = () => evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))")
  const capture = async (name) => {
    await evaluate("document.fonts.ready.then(() => true)")
    await frames()
    await writeFile(join(root, name), (await capturedPage(page)).toPNG())
  }
  const until = async (code, label = code) => {
    guard.at(label)
    const deadline = Date.now() + 15_000
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) {
        await capture("failure.png")
        // What was on screen, and the picture kept where CI uploads it: "open boundary Session" timed out on #1677 and
        // #1681 with neither, the picture left on the runner.
        console.error(`On screen at the timeout: ${JSON.stringify(await evaluate(ON_SCREEN).catch((error) => String(error)))}`)
        if (process.env.MAKO_TEST_EVIDENCE) {
          const kept = join(process.env.MAKO_TEST_EVIDENCE, "inbox-ui")
          await mkdir(kept, { recursive: true })
          await writeFile(join(kept, "failure.png"), (await capturedPage(page)).toPNG())
        }
        throw new Error(`UI condition timed out: ${label}`)
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 30))
    }
  }
  // A press lands on its target, as a person's does on what they see. The pointer goes there first, as a person's
  // does, and the rail holds its order while it's inside; the press goes once the target holds still and nothing else
  // is on top of it there, and fails if it moved before the press landed (`press` in `lib/test-window.mjs`). Aimed once
  // before the pointer moved, "open boundary Session" pressed the Apex's Fin row 172 px under the Apex's (main,
  // 2026-12-04 and 12-05: Push token refresh opened in its Apex, no Session tab).
  const click = (selector) => press(page, selector, { approach: true })
  const chord = async (key, code, modifiers) => {
    for (const type of ["rawKeyDown", "keyUp"]) await page.debugger.sendCommand("Input.dispatchKeyEvent", { type, key, code: `Key${key.toUpperCase()}`, windowsVirtualKeyCode: code, modifiers })
  }
  // Meta on a Mac, Control elsewhere, with Shift: the desk's "mod+shift".
  const MOD_SHIFT = (process.platform === "darwin" ? 4 : 2) | 8
  const inboxCount = () => evaluate(`Number(document.querySelector('[data-rail-top-row="inbox"] [data-inbox-count]')?.textContent ?? 0)`)
  const rollup = () => evaluate(`document.querySelector('.thread-jump-scope [data-apex-row]')?.dataset.finCounts ?? ''`)

  await navigate(window, `${base}?mock&app=apex`)
  await until(`document.querySelector('[data-rail-top]') !== null && document.querySelector('.thread-jump-scope [data-apex-row] [data-apex-mark]') !== null`, "the rail with the Apex")
  // The rail's view and the theme follow the account (#2466): set in this window alone, the account's first answer,
  // which can land after the rail is drawn, puts them back. Set where they're kept, they hold.
  await evaluate(`Promise.all([window.mako.setPreference('rail.grouping', 'project'), window.mako.setPreference('theme', 'dark'), window.mako.setPreference('appearance', {theme: "San Francisco", style: "cinematic", sidebar: "glass", motion: false}), import('/src/state/prefs.ts').then(({prefsStore}) => prefsStore.set({railWidth: 264}))]).then(() => true)`)
  await until(`document.querySelector('[data-rail-threads-heading]')?.dataset.railView === 'project'`, "the rail by project")
  await frames()

  // 1. The top rows, in order, each 28px, and no Projects / Recent / Status switch under them.
  const rows = await evaluate(`[...document.querySelectorAll('[data-rail-top-row]')].map((node) => ({ id: node.dataset.railTopRow, text: node.innerText.split('\\n')[0], height: Math.round(node.getBoundingClientRect().height) }))`)
  // Setup shows once asked for (Customize sidebar).
  assert.deepEqual(rows.map((row) => row.text), ["New thread", "New Apex", "Search", "Inbox", "Pull requests", "Automations"])
  assert.ok(rows.every((row) => row.height === 28), `the top rows are 28px: ${JSON.stringify(rows)}`)
  assert.equal(await evaluate(`document.querySelector('[aria-label="Thread view"]')`), null, "no view switch")
  assert.equal(await evaluate(`document.querySelector('[data-rail-threads-heading]')?.textContent`), "By project", "the heading names the view it opens the others from")
  assert.equal(await evaluate(`[...document.querySelectorAll('.thread-jump-scope button')].some((node) => ['Projects', 'Recent', 'Status'].includes(node.innerText.trim()))`), false, "no Projects, Recent or Status button in the rail")
  console.log("PASS: six top rows, then Threads, no view switch")

  // `MAKO_UI_SMOKE`: the core of it alone, for CI's smoke set (`ci-suites.mjs --smoke`): the Inbox counts what needs
  // the person, lists it, and an answer there counts one fewer everywhere. The Setup page's ways in are the whole check's.
  const SMOKE = process.env.MAKO_UI_SMOKE === "1"
  if (!SMOKE) {
    // Setup is reachable without opening Settings or the right rail first, once the person shows its row.
    // The rail's rows follow the account too, so Setup is shown there.
    await evaluate(`import('/src/state/prefs.ts').then(({ prefsStore }) => window.mako.setPreference('rail.nav', { ...prefsStore.get().railNav, setup: true })).then(() => true)`)
    await until(`Boolean(document.querySelector('[data-rail-top-row="setup"]'))`, "Setup shown")
    await click('[data-rail-top-row="setup"]')
    // Setup is a part of the project's page in Settings › Projects & Git: opened on the project in view, or the list to pick one.
    const SETUP_PART = `document.querySelector('[data-project-part="Setup"]')`
    await until(`Boolean(${SETUP_PART} || document.querySelector('[data-project-row]'))`, "Setup from the left rail")
    if (await evaluate(`!${SETUP_PART}`))
      await click('[data-project-row]')
    await until(`Boolean(${SETUP_PART}) && Boolean(document.querySelector('[data-project-part="App"]'))`, "the chosen project's page, its Setup beside its app")
    await evaluate(`Promise.all(${SETUP_PART}.closest('[role="dialog"]').getAnimations().map((animation) => animation.finished)).then(() => true)`)
    await capture("setup-from-rail.png")
    await evaluate(`window.dispatchEvent(new CustomEvent('mako:close-settings'))`)
    await until(`${SETUP_PART} === null`, "Setup closed")
    await evaluate(`import('/src/extend/commands.ts').then(({runCommand}) => runCommand('view.project-setup'))`)
    await until(`Boolean(${SETUP_PART} || document.querySelector('[data-project-row]'))`, "Project setup command")
    await evaluate(`window.dispatchEvent(new CustomEvent('mako:close-settings'))`)
    await until(`!document.querySelector('[aria-label="Search settings"]')`, "Setup command closed")
    console.log("PASS: Setup rail entry and command reuse the project's Setup page")

    // Search through the rendered inputs, not the command registry or Settings store.
    const searchFailures = []
    const replaceInput = async (selector, text) => {
      await click(selector)
      await evaluate(`document.querySelector(${JSON.stringify(selector)}).select()`)
      await page.debugger.sendCommand("Input.insertText", { text })
      await until(`document.querySelector(${JSON.stringify(selector)})?.value === ${JSON.stringify(text)}`, `typed ${text}`)
      await frames()
    }
    for (const term of ["drive", "credentials", "packages", "grants", "secrets", "environment", "Project setup"]) {
      await chord("k", 75, process.platform === "darwin" ? 4 : 2)
      await until(`Boolean(document.querySelector('[aria-label="Command palette"] input'))`, "Cmd+K palette")
      await replaceInput('[aria-label="Command palette"] input', term)
      // The results trail the field (`useDeferredValue`): on a busy runner two frames after typing they were still the
      // last query's, and "drive" read as not finding Project setup. They're given up to 5 s to come.
      const found = `[...document.querySelectorAll('[aria-label="Command palette"] [data-palette-row]')].find((row) => row.querySelector('[data-palette-title]')?.textContent === 'Project setup')?.dataset.index ?? null`
      let index = null
      for (const deadline = Date.now() + 5_000; index === null && Date.now() < deadline; await new Promise((resolveWait) => setTimeout(resolveWait, 30)))
        index = await evaluate(found)
      if (index === null) searchFailures.push(`Cmd+K ${term} omits Project setup`)
      if (term === "drive" && index !== null) {
        await click(`[aria-label="Command palette"] [data-palette-row][data-index="${index}"]`)
        await until(`Boolean(${SETUP_PART} || document.querySelector('[data-project-row]'))`, "Drive palette result opens Setup")
        await evaluate(`window.dispatchEvent(new CustomEvent('mako:close-settings'))`)
        await until(`!document.querySelector('[aria-label="Search settings"]')`, "palette's Setup closed")
      } else {
        await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
        await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
      }
      await until(`!document.querySelector('[aria-label="Command palette"]')`, "palette closed")
    }
    // Settings search: what a project's app and setup are known by finds Projects, and a project's page holds both.
    for (const term of ["Drive", "credentials", "packages", "grants", "app", "run", "checks"]) {
      await evaluate(`import('/src/state/project-settings.ts').then(({projectSettingsStore}) => {projectSettingsStore.set({chosen: undefined}); window.dispatchEvent(new CustomEvent('mako:settings', {detail: 'models'}))})`)
      await until(`Boolean(document.querySelector('[aria-label="Search settings"]'))`, "fresh Settings")
      await replaceInput('[aria-label="Search settings"]', term)
      if (!(await evaluate(`Boolean(document.querySelector('[data-settings-section="projects"]'))`))) searchFailures.push(`Settings ${term} doesn't find Projects`)
      await click('[data-settings-section="projects"]')
      await until(`Boolean(document.querySelector('[data-project-row="mako"]'))`, `${term} project list`)
      await click('[data-project-row="mako"]')
      await until(`Boolean(${SETUP_PART}) && Boolean(document.querySelector('[data-project-part="App"]'))`, `${term} chosen project`)
      if (term === "Drive") await capture("setup-settings-search.png")
      await click('[role="dialog"] header button')
      await until(`!document.querySelector('[aria-label="Search settings"]')`, "Settings closed")
    }
    assert.deepEqual(searchFailures, [], "command aliases and Settings search keep the intended destination")
    console.log("PASS: actual Cmd+K aliases and Settings searches for a project's app and setup land on its page")
  }

  // 2. The Inbox's count is the needs-you facts.
  // The facts as the Inbox's count reads them: a Setup ask arrives once its folder's Setup is read, a plan line once
  // its Apex's plan is.
  await until(`${NEEDS_FACTS}.then((facts) => facts.plans.length > 0 && Number(document.querySelector('[data-rail-top-row="inbox"] [data-inbox-count]')?.textContent ?? 0) === facts.fins.length + facts.threads.length + facts.setup.length + facts.plans.length)`, "the Inbox row counts the needs-you facts and the plan lines waiting on the person")
  const facts = await evaluate(NEEDS_FACTS)
  console.log("NEEDS FACTS", JSON.stringify(facts))
  const expected = facts.fins.length + facts.threads.length + facts.setup.length
  // What the row counts and the page says needs the person: the asks and the plan lines.
  const counted = expected + facts.plans.length
  assert.ok(facts.fins.length >= 2, "the scene has Fins asking the person")
  assert.match(await rollup(), new RegExp(`${facts.fins.length} needs? you`), "the Apex row's rollup says the same")
  await capture("desktop-rail.png")
  console.log(`PASS: the Inbox counts ${counted}, the needs-you facts and ${facts.plans.length} plan lines`)

  // 3. Cmd+Shift+U opens it, the first item focused; Escape puts it away.
  await click(".thread-jump-scope [data-thread-row]")
  await chord("u", 85, MOD_SHIFT)
  await until(`document.querySelector('[data-inbox]') !== null`, "Cmd+Shift+U opens the Inbox")
  await until(`document.activeElement?.matches('[data-inbox-item]')`, "the first item focused")
  assert.equal(await evaluate(`document.querySelector('[data-rail-top-row="inbox"]').getAttribute('aria-current')`), "page", "the Inbox row is the open one")
  assert.equal(await evaluate("document.querySelector('[data-workbench]').offsetWidth"), 0, "Inbox replaces the workbench")
  const items = await evaluate(`[...document.querySelectorAll('[data-inbox-section="needs"] [data-inbox-item]')].map((node) => ({ key: node.dataset.inboxItem, kind: node.dataset.inboxKind, fin: node.dataset.fin, text: node.innerText.replace(/\\s+/g, ' ') }))`)
  console.log("INBOX", JSON.stringify(items))
  assert.equal(items.length, expected, "the Inbox lists every fact")
  const shownPage = await evaluate(`({ summary: document.querySelector('[data-inbox-summary]')?.textContent ?? '', plans: [...document.querySelectorAll('[data-inbox-section="needs"] [data-inbox-plan]')].length, row: Number(document.querySelector('[data-rail-top-row="inbox"] [data-inbox-count]')?.textContent ?? 0) })`)
  assert.equal(shownPage.plans, facts.plans.length, "the page lists each plan line under Needs you")
  assert.match(shownPage.summary, new RegExp(`^${counted} needs? you\\b`), `the page says what the row counts: ${JSON.stringify(shownPage)}`)
  assert.equal(shownPage.row, counted, "the row says what the page does")
  assert.deepEqual(items.filter((item) => item.kind === "fin").map((item) => item.fin).sort(), [...facts.fins].sort(), "one item per asking Fin")
  assert.ok(items.filter((item) => item.kind === "fin").every((item) => item.text.includes("Mobile polish")), "each Fin's item says where it is")
  await checkPageMaterial(evaluate, until, "[data-inbox]")
  await capture("desktop-inbox.png")
  // Each ask is two lines, its answers only while it's the selected row: the first is selected as the Inbox opens.
  const shown = await evaluate(`[...document.querySelectorAll('[data-inbox-section="needs"] [data-inbox-item]')].map((node) => ({ selected: node.hasAttribute('data-selected'), answers: Boolean(node.querySelector('[data-ask-answers]')) }))`)
  assert.ok(shown[0].selected && shown.every((row, index) => row.selected === (index === 0)), `the first ask selected: ${JSON.stringify(shown)}`)
  assert.ok(shown.every((row) => row.answers === row.selected), `only the selected ask shows its answers: ${JSON.stringify(shown)}`)
  // Each ask's anatomy, selected, which the phone's and the iPad's cards share (`web-client/fin-ask.tsx`): where it is,
  // the question, the answers in a row.
  assert.ok(await evaluate(`(() => { const node = document.querySelector('[data-inbox-item][data-selected] [data-ask-question]'); return node && node.scrollHeight <= node.clientHeight + 1 })()`), "the selected decision can be read in full")
  const deskAnatomy = await evaluate(`(async () => { const out = []; for (const card of document.querySelectorAll(${JSON.stringify('[data-inbox-section="needs"] [data-inbox-item][data-inbox-kind="fin"]')})) { card.click(); await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))); out.push({ head: Boolean(card.querySelector('[data-ask-head]')), question: card.querySelector('[data-ask-question]')?.innerText.trim() ?? null, answers: Boolean(card.querySelector('[data-ask-answers] [data-fin-typed], [data-ask-answers] button')), order: [...card.querySelectorAll('[data-ask-head], [data-ask-question], [data-ask-answers]')].map((node) => Object.keys(node.dataset).find((key) => key.startsWith('ask'))) }) } return out })()`)
  assert.ok(deskAnatomy.length > 0 && deskAnatomy.every((card) => card.head && card.question && card.answers), `the desk's Inbox asks: ${JSON.stringify(deskAnatomy)}`)
  // Every Fin's question (a Thread's approval answers with its harness's own options) offers words of the person's own beside its options, or as its only answer: no ask is a dead end.
  const deskTyped = await evaluate(`(async () => { const out = []; for (const node of document.querySelectorAll('[data-inbox-section="needs"] [data-inbox-item][data-inbox-kind="fin"]')) { node.click(); await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))); if (!node.querySelector('[data-inbox-answer="allow"]')) out.push(Boolean(node.querySelector('[data-fin-typed]'))) } return out })()`)
  assert.ok(deskTyped.length > 0 && deskTyped.every(Boolean), `every question in the Inbox takes typed words: ${JSON.stringify(deskTyped)}`)
  const shiverTyped = await evaluate(`[...document.querySelectorAll('[data-shiver-row][data-child-group="needs"]')].filter((node) => node.dataset.finAsk && node.dataset.finAsk !== 'approval').map((node) => Boolean(node.querySelector('[data-fin-typed]')))`)
  assert.ok(shiverTyped.every(Boolean), `every question in the Shiver card takes typed words: ${JSON.stringify(shiverTyped)}`)
  console.log(`PASS: typed answers in the Inbox (${deskTyped.length}) and the Shiver card (${shiverTyped.length})`)
  await chord("Escape", 27, 0)
  await until(`document.querySelector('[data-inbox]') === null`, "Escape puts it away")
  console.log("PASS: Cmd+Shift+U opens the Inbox")

  // 4. An answer in the Inbox reaches the Apex's host, and that Fin is working in the Inbox and the rail at once.
  await click('[data-rail-top-row="inbox"]')
  await until(`document.querySelector('[data-inbox]') !== null`)
  const target = items.find((item) => item.kind === "fin")
  await click(`[data-inbox-item=${JSON.stringify(target.key)}]`)
  await until(`Boolean(document.querySelector('[data-inbox-item=${JSON.stringify(target.key)}] [data-ask-answers]'))`, "the target selected")
  const answer = await evaluate(`(() => { const card = document.querySelector('[data-inbox-item=${JSON.stringify(target.key)}]'); const button = card.querySelector('[data-inbox-answer="allow"], [data-inbox-answer="0"]'); button.setAttribute('data-inbox-test', 'answer'); return button.dataset.inboxAnswer })()`)
  const before = await rollup()
  await click('[data-inbox-test="answer"]')
  await until("window.apexScene.responds().length === 1", "the answer reaching the Apex's host")
  assert.equal((await evaluate("window.apexScene.responds()[0]")).fin, target.fin)
  await until(`document.querySelector('[data-inbox-item=${JSON.stringify(target.key)}]') === null`, "the answered Fin leaves the Inbox")
  await until(`Number(document.querySelector('[data-rail-top-row="inbox"] [data-inbox-count]')?.textContent ?? 0) === ${counted - 1}`, "the Inbox row counts one fewer")
  const working = await evaluate(`import('/src/state/acp-state.ts').then(({acpStore}) => import('/src/state/apex-fins.ts').then(({threadChildren}) => import('/packages/host/src/contracts/children.ts').then(({childStateOf}) => { const acp = acpStore.get(); const thread = Object.values(acp.conversations).find((c) => c.kind === 'live' && threadChildren(acp, c.threadId).some((agent) => agent.child?.thread === ${JSON.stringify(target.fin)})).threadId; return childStateOf(threadChildren(acp, thread).find((agent) => agent.child?.thread === ${JSON.stringify(target.fin)})).kind })))`)
  assert.equal(working, "working", "the answered Fin is working")
  await until(`(document.querySelector('.thread-jump-scope [data-apex-row]')?.dataset.finCounts ?? '') !== ${JSON.stringify(before)}`, "the rail's rollup moves with it")
  assert.match(await rollup(), new RegExp(`${facts.fins.length - 1} needs? you`))
  assert.equal(await inboxCount(), counted - 1)
  console.log(`PASS: answering ${answer === "allow" ? "Allow once" : "the first option"} in the Inbox moves the Fin to working everywhere (${await rollup()})`)
  await capture("desktop-inbox-answered.png")
  if (SMOKE) {
    assert.deepEqual(errors.filter((message) => !/Download the React DevTools/.test(message)), [])
    guard.done()
    app.exit(0)
    return
  }

  await checkInboxKeys({ evaluate, until, chord, capture, click, expected: expected - 1 })

  await checkInboxNavigation({ window, page, base, evaluate, until, frames, click, capture })

  await checkOverviewQuestions({ window, page, base, evaluate, until, click })

  // 5. The phone: Search and the Inbox with its count in the bar, Needs you at the list's head; projects with their
  // Threads, an Apex's asking Fins hung under it.
  window.setContentSize(390, 844)
  await navigate(window, `${base}scripts/phone-apex.html?app=apex&palette=Abyss`)
  await until(`document.querySelector('[data-bar-inbox]') !== null && document.querySelectorAll('[data-asking-fin]').length > 0`, "the phone's bar and asking Fins")
  const phone = await evaluate(`({ chips: [...document.querySelectorAll('[data-rail-top] [data-rail-top-row]')].map((node) => node.dataset.railTopRow), bar: [...document.querySelectorAll('.web-bar [data-bar-search], .web-bar [data-bar-inbox]')].map((node) => node.getAttribute('aria-label').split(',')[0]), needsFirst: document.querySelector('[data-list="screen"] .web-scroll [data-needs-you], [data-list="screen"] .web-scroll [data-setup-card], [data-list="screen"] .web-scroll [data-list-view]')?.hasAttribute('data-needs-you') ?? false, needs: document.querySelectorAll('[data-needs-you] [data-need]').length, needsOpen: document.querySelectorAll('[data-needs-you] [data-need] [data-fin-open]').length, count: Number(document.querySelector('[data-bar-inbox] [data-inbox-count]')?.textContent ?? 0), groups: document.querySelectorAll('[data-project-group]').length, fins: [...document.querySelectorAll('[data-asking-fin]')].map((node) => ({ fin: node.dataset.finRow, text: node.innerText.replace(/\\s+/g, ' '), under: node.closest('[data-hung-fins]')?.dataset.hungFins })) })`)
  console.log("PHONE", JSON.stringify(phone))
  assert.deepEqual(phone.chips, [], "a phone's list has no top rows: the list under its bar starts with what needs the person")
  assert.deepEqual(phone.bar, ["Search", "Inbox"], "Search and the Inbox stand in the phone's bar (pull requests and automations live on a Mac, and New floats)")
  assert.ok(phone.needsFirst, "Needs you heads the phone's list, before Finish setting up and the view switch")
  assert.equal(phone.needs, phone.fins.length, "each asking Fin answers in place at the list's head")
  assert.equal(phone.needsOpen, phone.fins.length, "and each opens its Apex, a Thread that isn't itself waiting")
  assert.ok(phone.groups > 0, "Threads stand under their projects")
  assert.ok(phone.fins.length >= 2, "each asking Fin is a row")
  assert.ok(phone.fins.every((fin) => fin.under), "hung under its Apex")
  const phoneWaiting = await evaluate(`document.querySelectorAll('[data-thread][data-standing="waiting"]').length`)
  await capture("phone-list.png")
  console.log("PASS: the phone's top rows, projects and asking Fins")

  // 5b. What's running is one "Working · n" line under Needs you, unfolding to its rows; a finished Thread not yet read
  // stands under Finished, and its row's Done swipe reads it there and keeps it in the list, unarchived.
  const workingLine = await evaluate(`Number(document.querySelector('[data-needs-you] [data-working-fold]')?.dataset.workingFold ?? 0)`)
  assert.ok(workingLine > 0, "the running Apex counts in Working")
  await click('[data-working-fold]')
  await until(`document.querySelectorAll('[data-needs-you] [data-working] [data-thread][data-standing="working"]').length === ${workingLine}`, "Working unfolded to its rows")
  await click('[data-working-fold]')
  await until(`document.querySelector('[data-needs-you] [data-working]') === null`, "Working folded again")
  const settled = await evaluate(`document.querySelector('[data-project-group] .web-swipe:has(.web-swipe-actions) [data-thread][data-standing="idle"]')?.dataset.thread ?? null`)
  assert.ok(settled, "an idle Thread that swipes")
  await evaluate(`import('/src/web-client/read-state.ts').then(({ markUnread }) => markUnread(${JSON.stringify(settled)}))`)
  await until(`document.querySelector('[data-finished="${settled}"]') !== null && document.querySelector('[data-project-group] [data-thread="${settled}"]')?.closest('.web-swipe')?.querySelector('[data-swipe-action="done"]') != null`, "the unread Thread under Finished, its row offering Done")
  await evaluate(`document.querySelector('[data-project-group] [data-thread="${settled}"]').closest('.web-swipe').querySelector('[data-swipe-action="done"]').click()`)
  await until(`document.querySelector('[data-finished="${settled}"]') === null && !document.querySelector('[data-project-group] [data-thread="${settled}"]') && Boolean(document.querySelector('[data-done-fold][aria-expanded="false"]'))`, "Done leaves Finished and folds the Thread")
  await click('[data-done-fold]')
  await until(`Boolean(document.querySelector('[data-done-rows] [data-thread="${settled}"]'))`, "Done keeps the Thread under its project")
  assert.equal(await evaluate(`Boolean(document.querySelector('[data-done-rows] [data-thread="${settled}"]').closest('.web-swipe')?.querySelector('[data-swipe-action="done"]'))`), false, "the finished Thread no longer offers Done")
  console.log(`PASS: the phone's Working line (${workingLine}) unfolds and folds; Done reads a finished Thread out of Finished`)

  // 6. The phone's Inbox screen: the asks answered in place.
  await click('[data-bar-inbox]')
  await until(`document.querySelector('[data-inbox] [data-ask=fin]') !== null`, "the phone's Inbox")
  const cards = await evaluate(`document.querySelectorAll('[data-inbox] [data-ask=fin]').length`)
  assert.equal(cards, phone.fins.length, "one card per asking Fin")
  // The chip and the page's "N need you" are one count: the asking Fins, the waiting Threads and the Apex plan lines waiting on the person.
  const phonePlans = await evaluate(`document.querySelectorAll('[data-inbox] [data-inbox-plan]').length`)
  assert.equal(phone.count, phone.fins.length + phoneWaiting + phonePlans, "the chip counts what needs you, plan lines included")
  assert.equal(await evaluate(`parseInt(document.querySelector('[data-inbox-summary]')?.textContent ?? '0', 10)`), phone.count, "the page's count is the chip's")
  await capture("phone-inbox.png")
  const phoneCards = await evaluate(`[...document.querySelectorAll('[data-inbox] [data-ask=fin]')].map((card) => ({ approval: card.dataset.finAsk === 'approval', typed: Boolean(card.querySelector('[data-fin-typed]')), source: card.querySelector('[data-ask-head] [data-fin-open]')?.getAttribute('aria-label') }))`)
  assert.ok(phoneCards.filter((card) => !card.approval).every((card) => card.typed), `a phone Inbox question takes typed words: ${JSON.stringify(phoneCards)}`)
  assert.ok(phoneCards.every((card) => card.source?.startsWith("Open ")), `each source header opens its Apex: ${JSON.stringify(phoneCards)}`)
  const targets = await evaluate(`["allow", "refuse"].map(action => document.querySelector('[data-inbox] [data-fin-answer="' + action + '"]').getBoundingClientRect().toJSON())`)
  assert.ok(targets.every(rect => rect.width >= 44 && rect.height >= 44) && targets[1].left - targets[0].right >= 12, "approval and refusal have separate touch targets")
  assert.ok(await evaluate(`Boolean(document.querySelector('[data-inbox] [data-fin-answer][data-recommended]:not([data-primary]):not([data-chosen])'))`), "a recommendation is not a selection")
  const phoneAnatomy = await evaluate(`[...document.querySelectorAll(${JSON.stringify('[data-inbox] [data-ask=fin]')})].map((card) => ({ head: Boolean(card.querySelector('[data-ask-head]')), question: card.querySelector('[data-ask-question]')?.innerText.trim() ?? null, answers: Boolean(card.querySelector('[data-ask-answers] [data-fin-typed], [data-ask-answers] button')), order: [...card.querySelectorAll('[data-ask-head], [data-ask-question], [data-ask-answers]')].map((node) => Object.keys(node.dataset).find((key) => key.startsWith('ask'))) }))`)
  assert.deepEqual(phoneAnatomy.map((card) => card.order), deskAnatomy.slice(0, phoneAnatomy.length).map((card) => card.order), `the phone's asks in the desk's anatomy: ${JSON.stringify(phoneAnatomy)}`)
  assert.deepEqual(phoneAnatomy.map((card) => card.question).sort(), deskAnatomy.map((card) => card.question).filter((question) => phoneAnatomy.some((card) => card.question === question)).sort(), "and the same questions")
  console.log("PASS: the phone's Inbox asks take typed words and open their Apex")
  const phoneTarget = await evaluate(`(() => { const card = document.querySelector('[data-inbox] [data-ask=fin]'); const button = card.querySelector('[data-fin-answer="allow"], [data-fin-answer="0"]'); button.setAttribute('data-inbox-test', 'answer'); return card.dataset.fin })()`)
  await click('[data-inbox-test="answer"]')
  await until("window.apexScene.responds().length === 1", "the phone's answer reaching the Apex's host")
  assert.equal((await evaluate("window.apexScene.responds()[0]")).fin, phoneTarget)
  await until(`document.querySelectorAll('[data-inbox] [data-ask=fin]').length === ${cards - 1}`, "the answered Fin leaves the phone's Inbox")
  await click('[aria-label="Back to threads"]')
  await until(`document.querySelectorAll('[data-asking-fin]').length === ${phone.fins.length - 1} && document.querySelectorAll('[data-needs-you] [data-need]').length === ${phone.needs - 1} && Number(document.querySelector('[data-bar-inbox] [data-inbox-count]')?.textContent ?? 0) === ${phone.count - 1}`, "the list, its Needs you and its chip say it too")
  console.log("PASS: the phone's Inbox answers in place")

  assert.deepEqual(errors.filter((message) => !/Download the React DevTools/.test(message)), [])
  console.log("Inbox UI: passed")
  app.exit(0)
}

/** The two questions have the same words. Only the report ID can keep the draft and the answer with the right one. */
async function checkOverviewQuestions({ window, page, base, evaluate, until, click }) {
  await navigate(window, `${base}?mock&app=apex&fins=decisions&turns=12`)
  await until("Boolean(document.querySelector('[data-thread-row][data-apex-row]'))", "the Apex on the rail")
  await click("[data-thread-row][data-apex-row]")
  const needs = "[data-overview-section=needs]"
  const row = (id) => `${needs} [data-overview-question="report:swipe:${id}"]`
  const fields = `[...document.querySelectorAll('${needs} [data-overview-question^="report:swipe:"]')].map(node => [node.dataset.overviewQuestion, node.querySelector("input").value])`
  const count = `document.querySelectorAll('${needs} [data-child-row]').length`
  const received = "window.apexScene.responds().map(({ask, answer, option}) => [ask, answer ?? option])"
  await until(`Boolean(document.querySelector('${row(372)} input'))`, "both retained questions in Overview")
  assert.equal(await evaluate(count), 3)
  assert.match(await evaluate("document.querySelector('[data-apex-fins]').dataset.finCounts"), /3 need you/)
  assert.equal(await evaluate(`[...document.querySelectorAll('[data-digest-new]')].some(node => node.innerText.includes("Thread list swipe"))`), false)
  assert.deepEqual(await evaluate(fields), [["report:swipe:371", ""], ["report:swipe:372", ""]])
  await click(`${row(371)} input`)
  await page.debugger.sendCommand("Input.insertText", { text: "Only the original case" })
  await evaluate(`window.apexScene.setChildren(window.apexScene.children().map(agent => agent.child?.name === 'swipe'
    ? { ...agent, child: { ...agent.child, questions: [...agent.child.questions].reverse() } } : agent))`)
  await until(`${fields}[0][0] === "report:swipe:372"`, "a new roster reversing two identical questions")
  assert.deepEqual(await evaluate(fields), [["report:swipe:372", ""], ["report:swipe:371", "Only the original case"]])
  await click(`${row(372)} [data-fin-answer="1"]`)
  await until(`!document.querySelector('${row(372)}')`, "the answered question leaves")
  assert.deepEqual(await evaluate(received), [["report:swipe:372", 1]])
  assert.equal(await evaluate(count), 3)
  assert.deepEqual(await evaluate(fields), [["report:swipe:371", "Only the original case"]])
  await click(`${row(371)} input`)
  for (const type of ["rawKeyDown", "char", "keyUp"])
    await page.debugger.sendCommand("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "char" && { text: "\r" }) })
  await until(`${count} === 2`, "the last answer releases the Fin")
  assert.deepEqual(await evaluate(received), [["report:swipe:372", 1], ["report:swipe:371", "Only the original case"]])
  assert.deepEqual(await evaluate(fields), [])
  console.log("PASS: Overview keeps one Fin, two keyed questions and the right draft through reorder, refresh and both answers")

  // The other Fin still needs an option. Reviewing it must leave both the question and the dependent in place.
  const haptics = "window.apexScene.children().find(agent => agent.child?.name === 'haptics').child.state"
  await click('[aria-label="Shiver conversation and decisions"]')
  await until(`Boolean(document.querySelector('nav[aria-label="Shiver"]'))`, "the Shiver conversation")
  await press(page, 'nav[aria-label="Shiver"] button', { text: "Decisions" })
  await press(page, 'fieldset[aria-label*="@push-wording"] button', { text: "Plain" })
  await press(page, "footer button", { text: "Review answers" })
  // Keep Review mounted while the card behind it collapses and expands. Its row measurements
  // must settle without a resize loop, both with a draft and after the receipt clears it.
  const [width, height] = window.getContentSize()
  const resizeReview = async (footer) => {
    for (const [w, h, form] of [[390, 844, "sheet"], [width, height, "popover"]]) {
      window.setContentSize(w, h)
      await until(`(() => {
        const review = document.querySelector('[data-anchored-form="${form}"]:has(nav[aria-label="Shiver"])')
        const box = review?.getBoundingClientRect()
        return innerWidth === ${w} && box && box.left >= 0 && box.right <= innerWidth &&
          review.querySelector('nav [aria-pressed="true"]')?.textContent.startsWith("Review") &&
          review.querySelector('footer')?.innerText.includes(${JSON.stringify(footer)})
      })()`, `Review stays open as a ${form} with ${footer}`)
    }
  }
  await resizeReview("Send 1 answer")
  assert.equal(await evaluate(`${haptics}.kind`), "queued")
  assert.equal(await evaluate(count), 2)
  assert.equal((await evaluate(received)).length, 2)
  await press(page, "footer button", { text: "Send 1 answer" })
  await until(`${haptics}.kind === 'starting' && ${count} === 1`, "the option releases Haptics and leaves the approval")
  await resizeReview("No answers ready")
  assert.deepEqual((await evaluate(received)).slice(2), [["report:push-wording:tone", 0]])
  await click('header:has(+ nav[aria-label="Shiver"]) button[aria-label="Close"]')
  await until(`!document.querySelector('nav[aria-label="Shiver"]') && Boolean(document.querySelector('${needs} [data-fin-answer="allow"]'))`, "closing Review leaves the approval in Overview")
  console.log("PASS: staging leaves the dependent queued until the mock host accepts the exact selection")
}

/**
 * The Inbox from the keyboard: j and k walk the asks (the selected one opening its answers), a number key answers it
 * through its Apex's host, the selection moving on to the row in its place; lines to read follow, e settles one into
 * the folded "Read today" and u there puts it back; Enter opens a Thread and Escape closes the Inbox.
 */
async function checkInboxKeys({ evaluate, until, chord, capture, click, expected }) {
  const key = (name) => chord(name, name.length === 1 ? name.toUpperCase().charCodeAt(0) : { Enter: 13, Escape: 27 }[name], 0)
  const selected = () => evaluate(`document.querySelector('[data-inbox] [data-list-row][data-selected]')?.dataset.listRow ?? null`)
  const rows = () => evaluate(`[...document.querySelectorAll('[data-inbox] [data-list-row]')].filter((row) => !row.closest('[inert]')).map((row) => row.dataset.listRow)`)
  // Answers to read beside the asks, as finished and failed Threads leave them.
  const seeded = await evaluate(`Promise.all([import('/src/state/threads.ts'), import('/src/state/thread-store.ts')]).then(([{ setThreadAttention }, { threadsStore }]) => {
    const state = threadsStore.get()
    const refs = state.threads.filter((ref) => !ref.parent && !state.working[ref.path] && !state.attention[ref.path]).slice(0, 3)
    refs.forEach((ref, index) => setThreadAttention(ref.path, index === 1 ? { kind: 'failed', at: Date.now() - 5 * 3600e3, detail: 'lint failed' } : { kind: 'review', at: Date.now() - (index + 1) * 60e3, unread: true }))
    return refs.map((ref) => ref.path)
  })`)
  assert.equal(seeded.length, 3, "three Threads to read")
  await until(`document.querySelector('[data-inbox]') !== null && document.activeElement?.matches('[data-inbox] [data-list-row]')`, "the Inbox open, its selected row focused")
  const walk = await rows()
  const asks = walk.filter((row) => row.startsWith("fin:") || row.startsWith("approval:") || row.startsWith("agent-ask:") || row.startsWith("waiting:") || row.startsWith("setup:"))
  assert.equal(asks.length, expected, `every ask walked: ${JSON.stringify(walk)}`)
  assert.equal(await selected(), walk[0], "the first row selected")
  await key("j")
  assert.equal(await selected(), walk[1], "j moves down")
  assert.equal(await evaluate(`Boolean(document.querySelector('[data-list-row][data-selected] [data-ask-answers]')) && document.querySelectorAll('[data-inbox] [data-ask-answers]').length === 1`), walk[1].startsWith("fin:") || walk[1].startsWith("approval:") || walk[1].startsWith("agent-ask:") || walk[1].startsWith("setup:"), "the selected ask alone shows its answers")
  await key("k")
  assert.equal(await selected(), walk[0], "k moves up")
  await capture("desktop-inbox-keys.png")
  // A number key answers the selected Fin: through its Apex's host, and the row in its place is selected.
  const fin = walk.find((row) => row.startsWith("fin:"))
  const at = walk.indexOf(fin)
  for (let step = 0; step < at; step += 1) await key("j")
  assert.equal(await selected(), fin, "walked to a Fin's ask")
  const before = await evaluate("window.apexScene.responds().length")
  await key("1")
  await until(`window.apexScene.responds().length === ${before + 1}`, "1 answers the selected ask")
  await until(`document.querySelector('[data-inbox-item=${JSON.stringify(fin)}]') === null`, "the answered ask leaves")
  await until(`document.querySelector('[data-inbox] [data-list-row][data-selected]')?.dataset.listRow === ${JSON.stringify(walk[at + 1])}`, "the selection moves to the row in its place")
  // Down to the lines to read; e settles one into the folded "Read today", u puts it back.
  const read = `read:${seeded[0]}`
  await until(`Boolean(document.querySelector('[data-inbox-item=${JSON.stringify(read)}]'))`, "a line to read")
  for (let step = 0; step < 30 && (await selected()) !== read; step += 1) await key("j")
  assert.equal(await selected(), read, "j reaches the lines to read")
  await key("e")
  await until(`document.querySelector('[data-inbox-item=${JSON.stringify(read)}]') === null && document.querySelector('[data-inbox-section="today"]')?.dataset.folded !== undefined`, "e settles it into a folded Read today")
  assert.match(await evaluate(`document.querySelector('[data-inbox-section="today"] h2').innerText`), /Read today\s*1/)
  assert.equal(await evaluate(`[...document.querySelectorAll('[data-inbox] [data-list-row]')].filter((row) => !row.closest('[inert]')).some((row) => row.dataset.listRow.startsWith('today:'))`), false, "folded, out of the walk")
  await click('[data-inbox-section="today"] h2 button')
  await until(`Boolean(document.querySelector('[data-inbox-section="today"]:not([data-folded]) [data-list-row="today:${seeded[0]}"]'))`, "Read today unfolds")
  await capture("desktop-inbox-read-today.png")
  for (let step = 0; step < 30 && (await selected()) !== `today:${seeded[0]}`; step += 1) await key("j")
  await key("u")
  await until(`Boolean(document.querySelector('[data-inbox-item=${JSON.stringify(read)}]')) && !document.querySelector('[data-inbox-section="today"]')`, "u puts it back to read")
  // Enter opens the selected line's Thread, leaving the Inbox; Escape closes it from anywhere.
  for (let step = 0; step < 30 && (await selected()) !== read; step += 1) await key("k")
  assert.equal(await selected(), read)
  await key("Enter")
  await until(`document.querySelector('[data-inbox]') === null`, "Enter opens its Thread")
  await evaluate(`import('/src/state/inbox-view.ts').then(({ inboxView }) => { inboxView.open(); return true })`)
  await until(`document.querySelector('[data-inbox]') !== null`, "the Inbox again")
  assert.equal(await evaluate(`document.querySelector('[data-inbox-section="needs"] [data-list-check]') === null`), true, "approval rows stay independent")
  const remaining = seeded.slice(1).map(path => `[data-list-row="read:${path}"] [data-list-check]`)
  for (const selector of remaining) await click(selector)
  await until(`document.querySelector('[data-list-bulk="2"]') !== null`, "two notices checked")
  await click("[data-list-bulk] button")
  await until(`${JSON.stringify(remaining)}.every(selector => !document.querySelector(selector)) && !document.querySelector('[data-list-bulk]')`, "Mark read settles the pair")
  await key("Escape")
  await until(`document.querySelector('[data-inbox]') === null`, "Escape closes it")
  console.log("PASS: the Inbox's keys: j/k, a number answers, e settles into Read today, u puts back, Enter opens, Escape closes")
}
