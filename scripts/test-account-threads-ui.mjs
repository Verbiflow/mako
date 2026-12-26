import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { manualDevUpdates } from "../electron/dev-updates.mjs"
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, capturedPage, navigate, withMotion } from "./lib/test-window.mjs"

/**
 * Another device's cloud Thread, as this Mac's window shows it, against the production components and the fixture
 * desk signed in with the cloud: the host's `live-listed` arrives (the account's list said it), and the conversation
 * is in the rail at once, unopened, under its project; it changes as the list does, working then done; and when it
 * leaves the list it leaves the rail, and the one on screen says so. Another Mac's conversation opened while that Mac is
 * off reads from the copy it keeps in the account: the composer says what it's reading, how old, and when a message can
 * go. Screenshots of each, dark and light, stay in the printed directory.
 */

if (process.versions.electron) {
  void checkWindow().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const { uiVite } = await import("./lib/ui-vite.mjs")
  const root = testScratch("mako-account-threads-ui-")
  const server = await uiVite({
    cacheDir: join(root, "cache"),
    define: { "import.meta.env.MAKO_MANUAL_RELOAD": "true" },
    plugins: [manualDevUpdates()],
    server: { host: "127.0.0.1", port: Number(process.env.PORT) || 0, strictPort: true },
  })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-account-threads-check", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_UI_TEST_ROOT: root, MAKO_UI_TEST_URL: server.resolvedUrls.local[0] }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((resolveExit, reject) => {
      child.once("error", reject)
      child.once("exit", (code) => resolveExit(code ?? 1))
    })
  } finally {
    await server.close()
  }
}

async function checkWindow() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_UI_TEST_ROOT
  const base = process.env.MAKO_UI_TEST_URL
  app.setPath("userData", join(root, "profile"))
  withMotion(app)
  await app.whenReady()
  const window = new BrowserWindow({ width: 1280, height: 900, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  atSize(window, 1280, 900)
  const page = window.webContents
  page.debugger.attach("1.3")
  const watchdog = setTimeout(() => {
    console.error("Account Threads UI verification exceeded its 120-second limit")
    app.exit(1)
  }, 120_000)
  page.on("console-message", (details) => {
    if (details.level === "error") console.error(`[ui] ${details.message}`)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const frames = () => evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))")
  const settle = async () => {
    await evaluate("document.fonts.ready.then(() => true)")
    await evaluate(`Promise.all(document.getAnimations().filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {}))).then(() => true)`)
    await frames()
  }
  const capture = async (name, around) => {
    await settle()
    await writeFile(join(root, `${name}.png`), (await capturedPage(page)).toPNG())
    if (!around) return
    const rect = await evaluate(`(() => {
      const nodes = ${JSON.stringify(around)}.flatMap(selector => [...document.querySelectorAll(selector)])
      if (!nodes.length) return null
      const rects = nodes.map(node => node.getBoundingClientRect())
      const pad = 16
      const x = Math.max(0, Math.floor(Math.min(...rects.map(r => r.left)) - pad))
      const y = Math.max(0, Math.floor(Math.min(...rects.map(r => r.top)) - pad))
      return { x, y, width: Math.min(innerWidth - x, Math.ceil(Math.max(...rects.map(r => r.right)) + pad - x)), height: Math.min(innerHeight - y, Math.ceil(Math.max(...rects.map(r => r.bottom)) + pad - y)) }
    })()`)
    if (rect) await writeFile(join(root, `${name}-crop.png`), (await capturedPage(page, rect)).toPNG())
  }
  const theme = async (next) => {
    await evaluate(`import('/src/state/prefs.ts').then(({prefsStore}) => prefsStore.set({theme: ${JSON.stringify(next)}}))`)
    await evaluate(`new Promise(resolve => { const check = () => document.documentElement.classList.contains('light') === ${next === "light"} ? resolve(true) : requestAnimationFrame(check); check() })`)
  }
  const both = async (name, around) => {
    await capture(name, around)
    await theme("light")
    await capture(`${name}-light`, around)
    await theme("dark")
  }
  const until = async (code, label = code) => {
    const deadline = Date.now() + 30_000
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) {
        await capture("failure")
        throw new Error(`UI condition timed out: ${label}`)
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 30))
    }
  }
  const click = async (selector, button = "left") => {
    const at = await evaluate(`(() => { const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 } })()`)
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", ...at })
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mousePressed", button, clickCount: 1, ...at })
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseReleased", button, clickCount: 1, ...at })
  }
  /** An event as this Mac's host sends it, through the window's own event path. */
  const hostEvent = (event) => evaluate(`(globalThis.makoMockHost.emit(${JSON.stringify(event)}), true)`)
  const projectRail = async (width) => {
    await until(`Boolean(document.querySelector('[data-thread-row]')) && Boolean(globalThis.makoMockHost)`, "the rail and the fixture's host")
    // A late account snapshot replaces window-only choices. Set the view on the fixture host too.
    await evaluate(`import('/src/lib/bridge.ts').then(({getMako}) => getMako().setPreference('rail.grouping', 'project'))`)
    await evaluate(`import('/src/state/prefs.ts').then(({prefsStore}) => prefsStore.set({railWidth: ${width}, theme: 'dark'}))`)
    await until(`Boolean(document.querySelector('[data-project-section]'))`, "By project applied")
  }
  const checkProjectNew = async (count) => {
    const buttons = await evaluate(`[...document.querySelectorAll('[data-project-name="api"] button[aria-label="New thread in api"]')].map(button => {
      const box = button.getBoundingClientRect()
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
      return box.width >= 24 && box.height >= 24 && button.contains(hit) &&
        button.querySelector("svg")?.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    })`)
    assert.deepEqual(buttons, Array(count).fill(true), "each project's plus is visible and takes a click without hovering first")
  }
  // Older Sessions belong on later project pages. Reveal them before checking where they are filed.
  const showApiRows = async () => {
    const more = '[data-project-section="/Users/you/api"] [data-folder-more]'
    const left = `document.querySelector('${more}')?.dataset.folderMore`
    await until(left, "the project's first page")
    for (let count = await evaluate(left); count; count = await evaluate(left)) {
      await evaluate(`document.querySelector('${more}').click()`)
      await until(`${left} !== '${count}'`, "the next page of the project")
    }
  }
  const ID = "4d2f8e61-3c7a-4b9e-8f10-6a5b2c9d7e31"
  const title = "Reproduce the flaky upload on Linux"
  const listed = (status) => ({
    session: { id: ID, harness: "codex", cwd: "/Users/you/api", title, status, connection: "hibernated", modes: [], currentMode: null, configOptions: [] },
    revision: 0,
    createdAt: Date.now() - 90_000,
    elsewhere: "a cloud machine",
  })
  const row = `[...document.querySelectorAll('[data-thread-row]')].find(row => row.innerText.includes(${JSON.stringify(title)}))`

  {
    await navigate(window, `${base}?mock&cloud=signed-in&invited&events&paired`)
    await projectRail(348)
    const chats = "C:\\Users\\someone\\Mako\\Chats"
    const local = chats + "\\Automations"
    const extended = "\\\\?\\" + local.toLowerCase()
    const folder = "/Users/you/Mako/Chats/Automations"
    const locals = ["Check local builds", "Triage incoming reports"].map((title, i) => ({
      path: "/fixture/" + i, nativeId: crypto.randomUUID(), harness: "codex", cwd: i ? local : extended, title,
      threadId: crypto.randomUUID(), sessionId: crypto.randomUUID(), updatedAt: new Date().toISOString()
    }))
    const device = crypto.randomUUID()
    const peers = ["Review open changes", "Prepare weekly notes"].map(title => {
      const source = { account: "u1", device, generation: 1, conversation: crypto.randomUUID(), thread: crypto.randomUUID(), session: crypto.randomUUID() }
      return {
        session: { ...listed("ready").session, id: source.conversation, title, cwd: folder }, accountListed: true,
        threadId: source.thread, sessionId: source.session, createdAt: Date.now(), revision: 1,
        elsewhere: "Studio", rail: { project: { folder }, source },
      }
    })
    await evaluate(`(async () => {
      const { applyThreads, threads } = await import('/src/state/threads.ts')
      const { acp } = await import('/src/state/acp.ts')
      const { store } = await import('/src/state/session.ts')
      const { chatFoldersStore } = await import('/src/state/chat-folders.ts')
      const cwd = ${JSON.stringify(local)}
      chatFoldersStore.set({ root: ${JSON.stringify(chats)} })
      store.set({ platform: "win32" })
      window.linksRead = 0
      window.openedRuns = []
      threads.view = ref => window.openedRuns.push([ref.threadId, ref.path, ref.cwd])
      acp.open = key => window.openedRuns.push(key)
      window.mako.projectLink = async (request, path) => {
        if (request.folder !== "${folder}" || path.toLowerCase() !== cwd.toLowerCase()) return null
        window.linksRead++
        return window.confirmRuns ? cwd : null
      }
      applyThreads(${JSON.stringify(locals)})
      return true
    })()`)
    await hostEvent({ type: "live-listed", summaries: peers })
    const group = '[data-project-name="Automations"]'
    const count = `document.querySelectorAll('${group}').length`
    await until(`${count} === 2 && window.linksRead === 1`, "unverified roots stay separate")
    await capture("runs-apart", [group])
    await evaluate("window.confirmRuns = true")
    await hostEvent({ type: "project-sync-changed", conversation: peers[0].rail.source.conversation })
    await until(`${count} === 1 && document.querySelectorAll('${group} [data-thread-row]').length === 4`, "four runs under the verified heading")
    assert.equal(await evaluate(`document.querySelectorAll('${group} [data-elsewhere=device]').length`), 2)
    await capture("runs-together", [group])
    for (const item of [...locals, ...peers]) await click(group + ` [data-thread-id="${item.threadId}"]`)
    assert.deepEqual(await evaluate("window.openedRuns"), [
      ...locals.map(ref => [ref.threadId, ref.path, ref.cwd]), ...peers.map(row => row.session.id),
    ])
    // A relist can change the path spelling and the order without changing the project.
    const relisted = [{ ...locals[0], cwd: extended.replaceAll("\\", "/") }, locals[1]].reverse()
    await evaluate(`import('/src/state/threads.ts').then(({applyThreads}) => { applyThreads(${JSON.stringify(relisted)}) })`)
    await hostEvent({ type: "live-listed", summaries: peers.map(row => ({ ...row, revision: 2 })) })
    await evaluate("new Promise(resolve => requestIdleCallback(() => requestIdleCallback(() => resolve(true))))")
    assert.equal(await evaluate(count), 1)
    assert.equal(await evaluate("window.linksRead"), 2, "ordinary updates do not ask the owner again")

    await click(group + ' [aria-label="New thread in Automations"]')
    await until(`import('/src/state/run-place.ts').then(({runPlaceStore}) => runPlaceStore.get().project?.local === ${JSON.stringify(local)})`, "the Windows destination")
    const route = await evaluate(`import('/src/state/run-place.ts').then(({runPlaceStore}) => runPlaceStore.get().project.devices[0])`)
    assert.equal(route.folder, folder)
    assert.equal(route.source.device, device)
    console.log("Automations retains four Threads and both destinations")
  }

  {
    await navigate(window, `${base}?mock&cloud=signed-in&invited&events&paired`)
    await projectRail(350)
    const folder = "D:\\Users\\someone\\.mako\\projects\\api"
    const session = { ...listed("running").session, id: crypto.randomUUID(), title: "Verify the Windows build", cwd: "D:\\Worktrees\\release" }
    const source = { account: "u1", device: crypto.randomUUID(), generation: 1, conversation: session.id, thread: crypto.randomUUID(), session: crypto.randomUUID() }
    const summary = { session, threadId: source.thread, sessionId: source.session, revision: 1, createdAt: Date.now(), accountListed: true,
      elsewhere: "Build box", rail: { project: { folder }, source } }
    await evaluate(`(() => {
      window.syncChanges = []
      window.mako.projectSync = async (scope, enabled) => {
        if (enabled !== undefined) window.syncChanges.push([scope.roots, enabled])
        return window.syncChanges.at(-1)?.[1] ?? true
      }
      window.linkReads = []
      window.mako.projectLink = (request, local) => {
        window.linkReads.push([request.folder, local])
        return new Promise(resolve => window.confirmLink = resolve)
      }
      return true
    })()`)
    const sibling = { ...source, thread: crypto.randomUUID(), session: crypto.randomUUID(), conversation: crypto.randomUUID() }
    const saved = { ...summary, threadId: sibling.thread, sessionId: sibling.session,
      session: { ...session, id: sibling.conversation, title: "Review the release notes", status: "ready" },
      rail: { ...summary.rail, source: sibling }, quietSince: Date.now() }
    await hostEvent({ type: "live-listed", summaries: [saved, summary] })
    const group = '[data-project-section="/Users/you/api"]'
    const headings = 'document.querySelectorAll(\'[data-project-name="api"]\').length'
    await until(`${headings} === 2 && Boolean(window.confirmLink)`, "separate roots until confirmed")
    await evaluate("window.confirmLink(null)")
    await settle()
    assert.equal(await evaluate(headings), 2, "no pairing evidence yet")
    const remoteRow = `[...document.querySelectorAll('[data-thread-row]')].filter(node => node.innerText.includes("Verify the Windows build"))`
    assert.equal(await evaluate(`${remoteRow}.length`), 1, "a pending link keeps the remote Thread")
    await capture("separate", ["[data-project-name=api]"])
    await checkProjectNew(2)
    assert.deepEqual(await evaluate("window.linkReads"), [[folder, "/Users/you/api"]])
    await hostEvent({ type: "project-sync-changed", conversation: source.conversation })
    await until("window.linkReads.length === 2", "the prepared checkout is checked again")
    await evaluate('window.confirmLink("/Users/you/api")')
    await until(`${headings} === 1 && Boolean(document.querySelector('${group} [data-elsewhere=device]'))`, "one heading with owner badge")
    await settle()
    assert.match(await evaluate(`document.querySelector('${group}').innerText`), /Verify the Windows build/)
    assert.match(await evaluate(`document.querySelector('${group}').innerText`), /Review the release notes/)
    assert.doesNotMatch(await evaluate(`document.querySelector('${group} [data-folder-toggle]').innerText`), /#1|Build box/)
    // Windows can report no hover capability even as the pointer moves over the header.
    await page.debugger.sendCommand("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 })
    // The divider resizes the element directly. The saved width alone takes effect on a later render.
    await evaluate(`document.querySelector('[data-rail]').style.width = "200px"`)
    await settle()
    assert.equal(await evaluate("matchMedia('(hover: hover)').matches"), false)
    assert.equal(await evaluate("document.querySelector('[data-rail]').clientWidth"), 200)
    await checkProjectNew(1)
    await both("joined", [group])
    await evaluate(`document.querySelector('[data-rail]').style.width = "350px"`)
    await settle()
    // A real mouse can still hover a row when the primary pointer reports no hover.
    const row = `${remoteRow}[0]`
    const moveTo = async (element) => {
      const point = await evaluate(`(() => { const r = ${element}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`)
      await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", ...point })
    }
    const rest = await evaluate(`getComputedStyle(${row}).backgroundColor`)
    await moveTo(row)
    await until(`document.querySelector('[data-rail-tip]')?.innerText.includes("Verify the Windows build")`, "the hovered Thread's tip")
    await capture("thread-hover", [group, "[data-rail-tip]"])
    assert.equal(await evaluate(`${row}.matches(':hover')`), true)
    assert.notEqual(await evaluate(`getComputedStyle(${row}).backgroundColor`), rest)
    const action = `${row}.querySelector('.rail-row-actions button[aria-label^="Actions for "]')`
    const idleButton = await evaluate(`getComputedStyle(${action}).backgroundColor`)
    await moveTo(action)
    await settle()
    assert.equal(await evaluate(`${action}.matches(':hover') && ${action}.checkVisibility({ opacityProperty: true, visibilityProperty: true })`), true)
    assert.notEqual(await evaluate(`getComputedStyle(${action}).backgroundColor`), idleButton)
    assert.equal(await evaluate(`document.querySelector('[data-rail-tip]') === null`), true)
    await page.debugger.sendCommand("Emulation.setTouchEmulationEnabled", { enabled: false })
    const toggle = '[data-folder-action="sync"]'
    for (const [index, label] of ["off", "on"].entries()) {
      await click(group + " [data-folder-toggle]", "right")
      await until(`document.querySelector('${toggle}')?.innerText.includes("Turn ${label} project sync")`, "the project sync setting")
      await settle()
      if (!index) await capture("sync-menu", ["[role=menu]"])
      await click(toggle)
      // The context menu restores focus after unmounting. Reopening sooner lets that focus dismiss the next menu.
      await until(`window.syncChanges.length === ${index + 1} && !document.querySelector('${toggle}') &&
        document.activeElement === document.querySelector('${group} [data-folder-toggle]')`, "sync choice persisted and project regained focus")
    }
    const changes = await evaluate("window.syncChanges")
    assert.deepEqual(changes.map(change => change[1]), [false, true])
    assert.deepEqual(changes[0][0].map(item => item.folder), [folder, "/Users/you/api"])
    await click(group + ' [aria-label="New thread in api"]')
    await until(`import('/src/state/run-place.ts').then(({runPlaceStore}) => runPlaceStore.get().project?.local === "/Users/you/api")`)
    const route = await evaluate(`import('/src/state/run-place.ts').then(({runPlaceStore}) => runPlaceStore.get().project?.devices[0])`)
    assert.equal(await evaluate(`import('/src/state/run-place.ts').then(({runPlaceStore}) => runPlaceStore.get().device)`), undefined)
    assert.equal(route.folder, folder)
    assert.deepEqual(route.source, source)
    assert.equal(await evaluate("window.linkReads.length"), 2)
    console.log("Project heading verified, correct device badge and both original destinations")
  }

  {
    await navigate(window, `${base}?mock&cloud=signed-in&invited&events`)
    await projectRail(264)
    assert.equal(await evaluate(`Boolean(${row})`), false, "not listed before the account says so")
    // The fixture desk's own toast (its deliberately broken plugin) isn't what's shown here.
    await until(`(document.querySelectorAll('[data-sonner-toast] [data-close-button]').forEach(button => button.click()), !document.querySelector('[data-sonner-toast]'))`, "the fixture's toasts closed")
    const reading = () => evaluate(`[...document.querySelectorAll('[role="tab"][aria-selected="true"]')].map(tab => tab.innerText).join(" | ")`)
    const before = await reading()
    await both("before", ["[data-thread-row]"])

    // 1. The account's list says another device's cloud conversation, at work: it's in the rail at once, unopened.
    await hostEvent({ type: "live-listed", summaries: [listed("running")] })
    await until(`Boolean(${row})`, "the listed conversation in the rail")
    await settle()
    assert.equal(await reading(), before, "what the person was reading stays on screen: a listing selects nothing")
    assert.equal(await evaluate(`import('/src/state/acp-state.ts').then(({ acpStore }) => acpStore.get().activeKey)`), null, "nor opens anything")
    await both("listed-working", ["[data-thread-row]"])

    // 1b. Another Mac's Session, waiting on an approval there: the row needs the person here too, says for what, and where.
    const STUDIO = "7e3a9d14-2b6c-4f8e-9a1d-5c0b3e2f4a61"
    const identity = {
      threadId: "1c046ed5-745e-46ae-a1a7-e0f40c44a0c8",
      sessionId: "72dada28-9382-4f18-b027-914b7e562af9",
      accountListed: true,
    }
    const studioTitle = "Bump the harness versions"
    const checkout = "/Users/you/.mako/worktrees/api-abcd/update-agents"
    const studioRow = `[...document.querySelectorAll('[data-thread-row]')].find(row => row.innerText.includes(${JSON.stringify(studioTitle)}))`
    await hostEvent({ type: "live-listed", summaries: [{ ...listed("running"), ...identity, session: { ...listed("running").session, id: STUDIO, harness: "claude", cwd: checkout, title: studioTitle }, rail: { project: { folder: "/Users/you/api" } }, elsewhere: "Studio", waitingOn: "Approve: npm test" }] })
    await until(`Boolean(${studioRow})`, "the Studio's Session in the rail")
    const studioLabel = await evaluate(`${studioRow}.getAttribute('aria-label')`)
    assert.match(studioLabel, /on Studio/, "it says where it runs")
    assert.match(studioLabel, /Approve: npm test/, "and what it waits on, as a local approval is said")
    // The row's tip: its title, then where it runs and what it waits on (the calm rail's tips are a line a fact).
    const tip = await evaluate(`${studioRow}.getAttribute('data-tip')`)
    assert.equal(tip.split("\n")[0], studioTitle)
    assert.match(tip, /\nStarted · [^\n]+\non Studio · Approve: npm test(\n|$)/)
    assert.ok(!tip.includes(checkout))
    await settle()
    await both("listed-waiting", ["[data-thread-row]"])
    // The project's full path occurs in neither the checkout nor the title.
    await evaluate(`import('/src/state/rail-search.ts').then(({ railSearchStore }) => railSearchStore.set({ query: "/USERS/YOU/API" }))`)
    await until(`!document.querySelector('[data-project-section]') && Boolean(${studioRow})`, "the remote checkout found by its project")
    await evaluate(`import('/src/state/rail-search.ts').then(({ setRailSearching }) => setRailSearching(false))`)
    await until(`Boolean(${studioRow}?.closest('[data-project-section]'))`, "the project group restored after search")


    await showApiRows()
    // 1c. The Studio is off: opened here, its conversation reads from the copy the Studio keeps in the account, and the
    // window says what it's reading, how old it is, and that a message waits for the Studio.
    await evaluate(`(() => { ${studioRow}.setAttribute('data-studio-row', ''); return true })()`)
    await click("[data-studio-row]")
    const copyAt = Date.now() - 4 * 60_000
    const entries = [
      { id: "u-1", type: "user", text: "Bump the harness versions and run the tests" },
      { id: "a-1", type: "text", text: "I bumped Codex to 0.163.2 and Grok to 1.0.52, then ran the suite. Two decoder fixtures changed; I re-recorded them and the tests pass. Should I open the pull request?" },
      { id: "u-2", type: "user", text: "Yes, and say which fixtures changed" },
      { id: "a-2", type: "text", text: "Opened it with both fixtures named in the description. Waiting on CI." },
    ]
    const copySnapshot = {
      ...identity,
      session: { id: STUDIO, harness: "claude", cwd: checkout, title: studioTitle, status: "ready", connection: "hibernated", modes: [], currentMode: null, configOptions: [] },
      revision: copyAt, epoch: `copy-${copyAt}`, createdAt: copyAt - 3_600_000, copy: { at: copyAt }, elsewhere: "Studio",
      base: { ref: { harness: "claude", nativeId: "0b7e", path: `copy:${STUDIO}`, title: studioTitle, revision: "n:7" }, entries, start: 0, total: entries.length, hasEarlier: false, translator: "t-1" },
      blocks: [], permissions: [], requests: [],
    }
    await evaluate(`import('/src/state/live-recovery.ts').then(({ applyLiveSnapshot }) => (applyLiveSnapshot(${JSON.stringify(copySnapshot)}), true))`)
    await until(`Boolean(document.querySelector('[data-copy-notice]'))`, "the copy's notice above the composer")
    const projectOfStudio = () => evaluate(`[${studioRow}?.closest('[data-project-section]')?.dataset.projectSection, Boolean(document.querySelector('[data-project-section="${checkout}"]'))]`)
    assert.deepEqual(await projectOfStudio(), ["/Users/you/api", false], "opening the copy adds no project for the checkout")
    const notice = await evaluate(`document.querySelector('[data-copy-notice]').innerText`)
    assert.match(notice, /Studio is asleep or offline/, "where it runs, and that it's off, in the words a browser says it")
    assert.match(notice, /copy from 4m ago/, "never heard going quiet: what's on screen, and how old")
    // The notice is one line; the rest is a click away.
    await click("[data-copy-notice] [aria-label='More about this']")
    const more = `[...document.querySelectorAll('[data-radix-popper-content-wrapper]')].map(node => node.innerText).join(' ')`
    await until(`${more}.includes('reading a copy')`, "the notice's detail")
    const detail = await evaluate(more)
    assert.match(detail, /You're reading a copy from 4 minutes ago\./)
    assert.match(detail, /Text messages wait in your account until the Session can take them\./)
    assert.doesNotMatch(detail, /History is unavailable|Keep a draft/)
    await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
    await until(`!${more}.includes('reading a copy')`, "the detail closed")
    await until(`document.body.innerText.includes('Waiting on CI.')`, "the copy's history on screen")
    assert.equal(await evaluate(`document.querySelector('textarea')?.getAttribute('placeholder')`), "Queue a message for when it reconnects", "the composer says a message waits")
    // What waits is its words alone, as a phone's composer has it: nothing to attach, no harness, model, access or meter.
    assert.deepEqual(await evaluate(`[Boolean(document.querySelector("[aria-label='Add to message']")), document.querySelector('.composer-routing')?.childElementCount]`), [false, 0], "the composer offers only what applies to a copy")
    // Its panels ask nothing of the Studio. Its folder was read as its row opened, so each keeps what it showed then,
    // read-only, under one line saying it's off and as of when (a folder never read says it shows once it's back).
    await until(`Boolean(document.querySelector('[data-device-off="kept"]'))`, "the kept panel's line")
    assert.match(await evaluate(`document.querySelector('[data-device-off="kept"]').innerText`), /^Studio is asleep or offline · as of \dm ago/, "that it's off, and as of when")
    assert.ok(await evaluate(`Boolean(document.querySelector('[data-changes-header]'))`), "what Changes last showed stays")
    assert.ok(await evaluate(`document.querySelector('[data-device-off="kept"] + fieldset')?.disabled`), "read, not acted on")
    // The pointer off the rail, so no row's tip covers the pictures.
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: 900, y: 40 })
    await settle()
    await both("read-from-copy", ["[data-copy-notice]", "[data-thread-row]"])
    await both("read-from-copy-panel", ["[data-device-off]"])
    await capture("read-from-copy-window")

    // A message sent meanwhile waits in the account for the Studio: queued, saying for whom and when it runs.
    await evaluate(`import('/src/state/live-recovery.ts').then(({ applyLiveSnapshot }) => (applyLiveSnapshot(${JSON.stringify({ ...copySnapshot, revision: copyAt + 1, requests: [{ id: "6b1f0e2a-3c4d-4e5f-8a9b-0c1d2e3f4a5b", text: "Merge it once CI is green, then tag the release", attachments: [], status: "queued" }] })}), true))`)
    await until(`document.querySelector('[aria-label="Queued messages"]')?.innerText.includes('Waiting for Studio')`, "the message waiting for the Studio")
    const queue = await evaluate(`document.querySelector('[aria-label="Queued messages"]').innerText`)
    assert.match(queue, /Merge it once CI is green, then tag the release/)
    assert.equal(await evaluate(`document.querySelector('[data-queue-when]').innerText`), "Queued in your account")
    assert.ok(await evaluate(`document.body.innerText.includes('Waiting on CI.')`), "the queued text leaves the copy's history visible")
    await settle()
    await both("waiting-for-studio", ["[aria-label=\"Queued messages\"]", "[data-copy-notice]"])
    await capture("waiting-for-studio-window")

    // The account sees the Studio again before its Session can answer. A missing answer leaves
    // the draft and the queued message intact, with a refresh action instead of a sleep claim.
    await evaluate("document.querySelector('textarea').focus()")
    await page.insertText("Keep this draft")
    const returning = { ...identity, session: copySnapshot.session, elsewhere: "Studio", createdAt: copySnapshot.createdAt,
      revision: 0, rail: { project: { folder: "/Users/you/api" } } }
    await hostEvent({ type: "live-stream-gap", id: STUDIO })
    await hostEvent({ type: "live-listed", summaries: [returning], ownerBack: true })
    await until(`document.querySelector('[data-copy-notice]')?.innerText.includes('Refresh')`, "the Session has not answered yet")
    assert.doesNotMatch(await evaluate(`document.querySelector('[data-copy-notice]').innerText`), /asleep|offline|Wake/)
    assert.doesNotMatch(await evaluate(`document.querySelector('[data-device-off]').innerText`), /asleep|offline|Wake/)
    assert.equal(await evaluate(`document.querySelector('textarea').value`), "Keep this draft")
    assert.match(await evaluate(`document.querySelector('textarea').placeholder`), /Draft a message while this Thread refreshes/)
    assert.match(await evaluate(`document.querySelector('[aria-label="Queued messages"]').innerText`), /Merge it once/)
    // The panel says the same wait as the composer, named, rather than a bare instruction.
    assert.match(await evaluate(`document.querySelector('[data-device-off]').innerText`), /Waiting for this Thread on Studio/)
    assert.ok(await evaluate(`[...document.querySelectorAll('[data-device-off] button')].some(el => el.innerText === 'Refresh' && !el.disabled)`), "the panel can refresh even when the composer is out of view")
    assert.ok(await evaluate(`Boolean(document.querySelector('[data-copy-notice] svg.lucide-refresh-cw'))`), "a wait shows the refresh mark")
    await capture("studio-refresh-window")

    // A definitive refusal replaces the interrupted view. The draft remains local.
    await evaluate(`(() => {
      const previous = window.mako.liveSnapshot
      window.mako.liveSnapshot = async id => {
        if (id !== ${JSON.stringify(STUDIO)}) return previous(id)
        window.mako.liveSnapshot = previous
        throw new Error("This conversation is no longer shared by this device.")
      }
      return true
    })()`)
    await click("[data-copy-notice] button:not([aria-label])")
    await until(`document.querySelector('[data-read-refusal]')?.innerText.includes('isn’t sharing')`, "the owner refused access")
    await settle()
    assert.equal(await evaluate(`document.querySelector('textarea').value`), "Keep this draft")
    assert.match(await evaluate(`document.querySelector('textarea').placeholder`), /Draft a message until access returns/)
    assert.doesNotMatch(await evaluate("document.body.innerText"), /Conversation could not refresh|Two decoder fixtures changed/)
    assert.match(await evaluate("document.querySelector('[data-access-closed]').innerText"), /Studio isn’t sharing this Thread/)
    // A refusal is an answer, so it never wears the mark of a wait.
    assert.ok(await evaluate(`Boolean(document.querySelector('[data-read-refusal] svg.lucide-lock') && !document.querySelector('[data-read-refusal] svg.lucide-refresh-cw'))`))
    const changeCount = "document.querySelector('[data-surface-id=changes] [data-tab-reading]')?.textContent"
    assert.equal(await evaluate(changeCount), undefined, "a refusal hides the previous workspace's count")
    await capture("studio-access-window")
    // Narrow and without hover, as a Windows laptop reports itself: the refusal's words and Refresh stay whole.
    await page.debugger.sendCommand("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 })
    atSize(window, 900, 760)
    await until("innerWidth <= 900")
    // One column: the panel stands alone, so it carries the one action, and a touch lands on it.
    assert.ok(await evaluate(`(() => {
      const button = [...document.querySelectorAll('[data-access-closed] button')].find(el => el.innerText === 'Refresh')
      const box = button?.getBoundingClientRect()
      return Boolean(box && box.width > 0 && box.right <= innerWidth && button.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)))
    })()`), "Refresh stays on screen in a narrow window")
    await both("studio-access-narrow", ["[data-access-closed]"])
    atSize(window, 1280, 900)
    await page.debugger.sendCommand("Emulation.setTouchEmulationEnabled", { enabled: false })
    await until("innerWidth > 1200")

    // Refresh reads only the selected Session. Its owner now answers and the copy controls go away.
    const live = { ...copySnapshot, copy: undefined, epoch: "studio-live", revision: 1 }
    await evaluate(`(() => {
      const previous = window.mako.liveSnapshot
      window.mako.liveSnapshot = async id => {
        if (id !== ${JSON.stringify(STUDIO)}) return previous(id)
        window.mako.liveSnapshot = previous
        return ${JSON.stringify(live)}
      }
      return true
    })()`)
    await click("[data-read-refusal] button:not([aria-label])")
    await until(`!document.querySelector('[data-read-refusal]') && !document.querySelector('[data-copy-notice]') && !document.querySelector('[data-device-off]')`, "the copy's notice and panel gone")
    assert.notEqual(await evaluate(`document.querySelector('textarea')?.getAttribute('placeholder')`), "Queue a message for when it reconnects")
    await until(`Boolean(document.querySelector("[aria-label='Add to message']")) && document.querySelector('.composer-routing')?.childElementCount > 0`, "the composer's choices back")
    await settle()
    assert.deepEqual(await projectOfStudio(), ["/Users/you/api", false], "the live owner snapshot keeps the account project")
    assert.equal(await evaluate(`document.querySelector('textarea').value`), "Keep this draft")
    await capture("studio-back-window")

    // Another window's refusal closes a visible live page immediately. No read is needed to clear it.
    await evaluate(`(() => {
      const previous = window.mako.liveSnapshot
      window.studioReads = 0
      window.mako.liveSnapshot = async id => {
        if (id !== ${JSON.stringify(STUDIO)}) return previous(id)
        window.studioReads++
        return ${JSON.stringify(live)}
      }
      return true
    })()`)
    const access = (readRefusal) => hostEvent({ type: "live-listed", summaries: [{ ...returning, readRefusal }] })
    await access("sharing")
    await until(`Boolean(document.querySelector('[data-read-refusal]') && document.querySelector('[data-access-closed]'))`, "another window closed the transcript and workspace")
    await settle()
    assert.doesNotMatch(await evaluate("document.body.innerText"), /Waiting on CI\.|Two decoder fixtures changed/)
    assert.equal(await evaluate("window.studioReads"), 0)
    assert.equal(await evaluate("document.querySelector('textarea').value"), "Keep this draft")
    await capture("studio-other-window")
    await access(null)
    await until(`!document.querySelector('[data-access-closed]') && document.body.innerText.includes('Waiting on CI.')`, "access returned at the same revision")
    await settle()
    assert.equal(await evaluate("window.studioReads"), 1)
    assert.equal(await evaluate("document.querySelector('textarea').value"), "Keep this draft")
    await capture("studio-restored-window")

    // On restart the host can remember a refusal that this window never displayed.
    // A matching owner confirmation must reopen both panels without refreshing history.
    const source = { account: "example", device: crypto.randomUUID(), conversation: STUDIO, thread: identity.threadId, session: identity.sessionId, generation: 1 }
    const bound = { ...returning, rail: { ...returning.rail, source } }
    await evaluate(`(() => {
      const {gitStatus, filesFolders} = window.mako
      window.allowed = false
      window.statusReads = 0
      window.mako.gitStatus = async () => {
        window.statusReads++
        if (!window.allowed) throw new Error("This conversation is no longer shared by this device.")
        return gitStatus()
      }
      window.mako.filesFolders = async (...args) => {
        if (!window.allowed) throw new Error("This conversation is no longer shared by this device.")
        return filesFolders(...args)
      }
      return true
    })()`)
    await hostEvent({ type: "live-listed", summaries: [bound] })
    await until(`document.body.innerText.includes('Refresh Thread')`, "a separate workspace access check")
    assert.doesNotMatch(await evaluate("document.body.innerText"), /no longer shared by this device/)
    assert.match(await evaluate("document.body.innerText"), /Waiting on CI\./)
    await capture("workspace-check")
    const historyReads = await evaluate("window.studioReads")
    const panel = name => evaluate(`import('/src/state/stage.ts').then(({stage}) => stage.open("${name}"))`)
    await panel("files")
    await until(`document.body.innerText.includes('Refresh Thread')`, "Files closed with Changes")
    await evaluate("window.allowed = true")
    await hostEvent({ type: "live-listed", summaries: [{ ...bound, readRefusal: null }] })
    await until(`document.querySelector('#files-rows')?.innerText.includes("README.md")`, "the same checkout reopened automatically")
    await capture("workspace-files")
    await panel("changes")
    await until(`Boolean(document.querySelector('[data-changes-header]'))`, "Changes reopened automatically")
    assert.equal(await evaluate(changeCount), "4")
    await capture("workspace-changes")
    assert.equal(await evaluate("window.statusReads"), 2, "one new status request")
    assert.equal(await evaluate("window.studioReads"), historyReads, "no additional history request")
    assert.equal(await evaluate("document.querySelector('textarea').value"), "Keep this draft")

    // Reading a closed journal must leave the account row in its own project.
    await hostEvent({ type: "live-batch", batch: { id: STUDIO, epoch: live.epoch, revision: live.revision + 1, sessionChanges: { status: "closed" }, updates: [] } })
    await settle()
    assert.deepEqual(await projectOfStudio(), ["/Users/you/api", false])
    assert.match(await evaluate(`${studioRow}.getAttribute('aria-label')`), /Closed/)
    assert.match(await evaluate("document.body.innerText"), /Waiting on CI\./)

    // 2. It finished there: the row says so as the list changes.
    await hostEvent({ type: "live-listed", summaries: [listed("ready")] })
    await settle()
    await both("listed-done", ["[data-thread-row]"])

    // 3. Opened, then it left the list (it went back to the computer it came from): gone from the rail, and said.
    await evaluate(`(() => { ${row}.setAttribute('data-listed-row', ''); return true })()`)
    await click("[data-listed-row]")
    await settle()
    await capture("opened")
    await hostEvent({ type: "live-unlisted", ids: [ID] })
    await until(`!${row}`, "gone from the rail")
    await until(`document.body.innerText.includes('This conversation is no longer listed here')`, "the one on screen says it left")
    await both("unlisted", ["[data-sonner-toast]", "[data-thread-row]"])
    // A status frame can reach a new reader before its first owner reply. Even with a local
    // harness update pending, the visible action has to explain why there is no transcript.
    const cold = { ...listed("ready"), elsewhere: "Studio", accountListed: true, threadId: crypto.randomUUID(), sessionId: crypto.randomUUID() }
    await hostEvent({ type: "live-listed", summaries: [cold] })
    await evaluate(`(async () => {
      const previous = window.mako.liveSnapshot
      window.mako.liveSnapshot = async id => {
        if (id !== ${JSON.stringify(ID)}) return previous(id)
        window.mako.liveSnapshot = previous
        await Promise.resolve()
        window.makoMockHost.emit({ type: "live-batch", batch: { id, revision: 1, epoch: "studio", updates: [] } })
        throw new Error("This conversation is no longer shared by this device.")
      }
      return (await import('/src/state/acp.ts')).acp.open((await import('/src/state/screen-origin.ts')).personNow(), ${JSON.stringify(ID)})
    })()`)
    await until(`document.querySelector('[data-read-refusal]')?.innerText.includes('Refresh')`, "Refresh after an early status frame")
    await settle()
    assert.ok(await evaluate(`!document.querySelector('[data-read-refusal]').closest('[data-notice-list]')`))
    await capture("studio-cold-refusal")
    console.log("Account Threads UI: another device's cloud conversation is listed in the rail at once, unopened, changes as the list does, and leaves it, saying so on screen")
  }

  {
    // The sidebar lists Threads, wherever they run: this Mac's Thread with two Sessions, another Mac's with three and a
    // cloud machine's with two are one row each, its Sessions folded under it, saying where it runs.
    await navigate(window, `${base}?mock&cloud=signed-in&invited&events&app=rail`)
    await projectRail(300)
    await until(`(document.querySelectorAll('[data-sonner-toast] [data-close-button]').forEach(button => button.click()), !document.querySelector('[data-sonner-toast]'))`, "the fixture's toasts closed")
    const now = Date.now()
    const session = (id, harness, title, status, minutes, extra) => ({
      session: { id, harness, cwd: "/Users/you/api", title, status, connection: "hibernated", modes: [], currentMode: null, configOptions: [] },
      revision: 0,
      createdAt: now - minutes * 60_000,
      ...extra,
    })
    const studioThread = "5c3e8a10-7b2d-4f6e-9a1c-0d2e4f6a8b13"
    const cloudThread = "9a7b5c3d-1e2f-4a6b-8c0d-2e4f6a8b0c15"
    const onStudio = (id, sessionId, harness, title, status, minutes, extra = {}) => session(id, harness, title, status, minutes, { elsewhere: "Studio", threadId: studioThread, sessionId, threadTitle: "Flaky upload on Linux", ...extra })
    const inCloud = (id, sessionId, harness, title, status, minutes) => session(id, harness, title, status, minutes, { elsewhere: "a cloud machine", threadId: cloudThread, sessionId })
    await hostEvent({ type: "live-listed", summaries: [
      onStudio("8f0e2a14-1c3b-4d5e-8f7a-9b0c1d2e3f41", "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c51", "codex", "Bisect the upload timeout", "ready", 95),
      onStudio("8f0e2a14-1c3b-4d5e-8f7a-9b0c1d2e3f42", "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c52", "cursor", "Write the regression test", "running", 40, { waitingOn: "Approve: npm test -- upload" }),
      onStudio("8f0e2a14-1c3b-4d5e-8f7a-9b0c1d2e3f40", "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c50", "claude", "Reproduce the flaky upload on Linux", "ready", 180),
      inCloud("8f0e2a14-1c3b-4d5e-8f7a-9b0c1d2e3f44", "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c54", "claude", "Review the migration before it ships", "ready", 20),
      inCloud("8f0e2a14-1c3b-4d5e-8f7a-9b0c1d2e3f43", "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c53", "codex", "Migrate the billing tables to the ledger", "running", 70),
    ] })
    await showApiRows()
    const rowsSaying = (text) => `[...document.querySelectorAll('.thread-jump-scope [data-thread-row]')].filter(row => row.innerText.includes(${JSON.stringify(text)}))`
    await until(`${rowsSaying("Flaky upload on Linux")}.length > 0 && ${rowsSaying("Migrate the billing tables")}.length > 0`, "the listed Threads in the rail")
    await settle()
    const rail = () => evaluate(`[...document.querySelectorAll('.thread-jump-scope [data-thread-row]')].map(row => ({ text: row.innerText.replace(/\\s+/g, ' ').trim(), label: row.getAttribute('aria-label'), where: row.querySelector('[data-elsewhere]')?.dataset.elsewhere }))`)
    const listedTitles = ["Bisect the upload timeout", "Write the regression test", "Reproduce the flaky upload on Linux", "Review the migration", "Migrate the billing tables"]
    const shown = await rail()
    const studio = shown.filter((row) => row.text.includes("Flaky upload on Linux"))
    assert.equal(studio.length, 1, `another Mac's Thread is one row: ${JSON.stringify(shown)}`)
    assert.match(studio[0].label, /on Studio/, "saying where it runs")
    assert.equal(studio[0].where, "device", "and showing it: another of your computers")
    assert.match(studio[0].label, /3 sessions: Claude[^,]* idle, Codex[^,]* idle, Cursor[^,]* needs your approval/, "its Sessions in the order they started, the one waiting on you said")
    const cloud = shown.filter((row) => listedTitles.slice(3).some((title) => row.text.includes(title)))
    assert.equal(cloud.length, 1, `a cloud Thread is one row: ${JSON.stringify(shown)}`)
    assert.match(cloud[0].text, /Migrate the billing tables/, "named by its first Session, as this Mac's are without a name")
    assert.match(cloud[0].label, /on a cloud machine/)
    assert.equal(cloud[0].where, "cloud")
    assert.match(cloud[0].label, /2 sessions: Codex[^,]* working, Claude[^,]* idle/)
    assert.equal(shown.filter((row) => listedTitles.slice(0, 3).some((title) => row.text.includes(title))).length, 0, "no Session of another Mac's Thread has a row of its own")
    // Its first Session is idle; the Thread waits on you all the same, and its row's fin says so (the calm rail draws
    // no project chip; a folded project's one dot reads the same fact).
    assert.equal(await evaluate(`[...document.querySelectorAll('.thread-jump-scope [data-thread-row]')].find(row => row.innerText.includes('Flaky upload on Linux'))?.querySelector('[data-live-mark]')?.dataset.liveMark`), "needs", "the row counts the Thread, not its first Session")
    // This Mac's own folded row says nothing of where it runs; its tip says its two Sessions.
    const local = await evaluate(`[...document.querySelectorAll('.thread-jump-scope [data-thread-row]')].filter(row => !row.dataset.tip?.includes('on Studio') && !row.dataset.tip?.includes('on a cloud')).map(row => /(?:^|\\n)(\\d+ sessions)/.exec(row.dataset.tip ?? '')?.[1]).filter(Boolean)`)
    assert.deepEqual(local, ["2 sessions"], `this Mac's Thread with two Sessions is one row: ${JSON.stringify(shown)}`)
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: 900, y: 40 })
    await settle()
    await both("sidebar-threads", [".thread-jump-scope"])
    console.log("Account Threads UI: the sidebar lists Threads, one row each, this Mac's, another Mac's and a cloud machine's, saying where each runs")
  }

  {
    // The Studio went quiet three hours ago. Its tip keeps the device time separate.
    await navigate(window, `${base}?mock&cloud=signed-in&invited&events&app=rail`)
    await projectRail(300)
    await until(`(document.querySelectorAll('[data-sonner-toast] [data-close-button]').forEach(button => button.click()), !document.querySelector('[data-sonner-toast]'))`, "the fixture's toasts closed")
    const now = Date.now()
    const quietSince = now - 3 * 60 * 60_000 - 5 * 60_000
    const studioThread = "6d4f9b21-8c3e-4a7f-8b2d-1e3f5a7b9c26"
    const studio = (id, sessionId, harness, title, status, minutes, extra = {}) => ({
      session: { id, harness, cwd: "/Users/you/api", title, status, connection: "hibernated", modes: [], currentMode: null, configOptions: [] },
      revision: 0, createdAt: now - minutes * 60_000, elsewhere: "Studio", threadId: studioThread, sessionId, threadTitle: "Retry the webhooks", ...extra,
    })
    const quiet = [
      studio("2b4d6f81-3a5c-4e7f-9a1b-3c5d7e9f1a21", "3c5e7a92-4b6d-4f8a-8b2c-4d6e8f0a2b31", "claude", "Retry the webhooks with backoff", "ready", 25 * 60, { quietSince, promptedAt: now - 24 * 60 * 60_000 }),
      studio("2b4d6f81-3a5c-4e7f-9a1b-3c5d7e9f1a22", "3c5e7a92-4b6d-4f8a-8b2c-4d6e8f0a2b32", "codex", "Add the dead-letter queue", "ready", 820, { quietSince, promptedAt: now - 785 * 60_000 }),
    ]
    await hostEvent({ type: "live-listed", summaries: quiet })
    await showApiRows()
    const studioRow = `[...document.querySelectorAll('.thread-jump-scope [data-thread-row]')].find(row => row.innerText.includes("Retry the webhooks"))`
    await until(`Boolean(${studioRow}?.querySelector('[data-offline]'))`, "the offline device mark")
    await evaluate(`${studioRow}.scrollIntoView({ block: "center" })`)
    assert.equal(await evaluate(`${studioRow}.querySelector('[data-row-end]').innerText.trim()`), "13h")
    assert.match(await evaluate(`${studioRow}.getAttribute('data-tip')`), /Last message ·/)
    assert.match(await evaluate(`${studioRow}.getAttribute('aria-label')`), /Studio is asleep or offline, last seen 3 hours ago/, "what it is, by what it said going (nothing, here), and when it was last seen")
    assert.match(await evaluate(`${studioRow}.getAttribute('data-tip')`), /(^|\n)Studio is asleep or offline, last seen 3 hours ago/)
    assert.doesNotMatch(await evaluate(`${studioRow}.getAttribute('aria-label')`), /working|needs your approval/, "nothing there shown at work or asking")
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: 900, y: 40 })
    await settle()
    await both("quiet-device", [".thread-jump-scope"])

    // Heard from again: the Studio says one Session is at work, and the row says so, with nothing about when it was seen.
    await hostEvent({ type: "live-listed", summaries: [{ ...quiet[0], session: { ...quiet[0].session, status: "running" }, quietSince: undefined }, { ...quiet[1], quietSince: undefined }] })
    await until(`!${studioRow}?.querySelector('[data-offline]')`, "the row without its offline mark")
    assert.doesNotMatch(await evaluate(`${studioRow}.getAttribute('aria-label')`), /last seen/)
    await settle()
    await both("quiet-device-back", [".thread-jump-scope"])
    console.log("Account Threads UI: a quiet device's Thread says when it was last seen, and nothing there at work; back, it's as it says")
  }
  {
    // A local installation, login and model catalog are irrelevant to a peer's Session.
    await navigate(window, `${base}?mock&cloud=signed-in&invited&events`)
    await projectRail(300)
    await settle()
    const harnesses = await evaluate(`import('/src/dev/harness-ids.ts').then(m => m.makoHarnessOrder)`)
    await evaluate(`(async () => {
      const { providerStore } = await import('/src/state/providers.ts')
      const { providerConnectionsStore } = await import('/src/state/provider-connections.ts')
      const ids = ${JSON.stringify(harnesses)}
      const by = make => Object.fromEntries(ids.map(id => [id, make(id)]))
      providerStore.set({
        profiles: by(provider => ({ provider, available: false, models: [] })), contexts: {}, availability: by(() => false),
        runtimeUpdates: by(provider => ({ provider, checkedAt: Date.now(), phase: 'idle' }))
      })
      providerConnectionsStore.set({ connections: ids.map(provider => ({ provider, label: provider, state: { status: 'signed-out' } })) })
      globalThis.peer = { binds: 0 }
      const original = window.mako.liveSnapshot
      window.mako.liveBind = async () => { peer.binds++ }
      window.mako.liveSnapshot = async id => {
        if (id !== peer.snapshot?.session.id) return original(id)
        await Promise.resolve()
        if (++peer.reads === 1 && peer.mode !== 'copy')
          window.makoMockHost.emit({ type: 'live-batch', batch: { id, epoch: 'studio', revision: 1, updates: [] } })
        if (peer.mode === 'missing') {
          await new Promise(resolve => { peer.release = resolve })
          return null
        }
        if (peer.mode === 'denied') throw Error('This conversation is no longer shared by this device.')
        return peer.snapshot
      }
    })()`)
    await until(`Boolean(document.querySelector('[data-harness-install]'))`, "missing local harness on the local composer")
    const transcript = `document.querySelector('[data-live-conversation]')?.innerText`
    const reply = "All nine receipts match."
    const cases = harnesses.flatMap(harness => [{ harness, mode: "live" }, { harness, mode: "copy" }])
    cases.push({ harness: harnesses[0], mode: "denied" }, { harness: harnesses[0], mode: "missing" })
    for (const { harness, mode } of cases) {
      const id = crypto.randomUUID()
      const title = "Review receipts " + harness
      const summary = {
        ...listed("ready"), accountListed: true, threadId: crypto.randomUUID(), sessionId: crypto.randomUUID(), elsewhere: "Studio",
        session: { ...listed("ready").session, id, nativeId: id, harness, cwd: "/Users/you/ledger", title },
      }
      const blocks = [{ type: "user", id: "first", text: "Do the receipts match?" }, { type: "text", id: "reply", text: reply }]
      const snapshot = { ...summary, permissions: [], requests: [], revision: 2, epoch: "studio", blocks, base: null }
      if (mode === "copy") Object.assign(snapshot, {
        epoch: "copy-1", copy: { at: Date.now() - 60_000 }, blocks: [],
        base: { ref: { harness, path: "copy:" + id, nativeId: id }, start: 0, total: 2, hasEarlier: false, translator: "t-1", entries: blocks },
      })
      await evaluate(`Object.assign(peer, ${JSON.stringify({ snapshot, mode, reads: 0 })})`)
      if (mode === "missing")
        await evaluate(`import('/src/state/providers.ts').then(({ providerStore }) => {
          const provider = peer.snapshot.session.harness
          providerStore.set({ runtimeUpdates: { [provider]: {
            provider, binary: '/example', installed: '1', versions: { standing: 'below-oldest', oldest: '2' }
          } } })
        })`)
      await hostEvent({ type: "live-listed", summaries: [summary] })
      const match = `[...document.querySelectorAll('[data-thread-row]')].find(r => r.innerText.includes(${JSON.stringify(title)}))`
      await until(`Boolean(${match})`, title)
      await settle()
      await evaluate(`${match}.click()`)
      await settle()
      if (mode === "missing") {
        await until(`${transcript}?.includes("Loading history from Studio") && !!peer.release`, "first read despite an early status")
        await evaluate("peer.release()")
      }
      assert.equal(await evaluate(`document.querySelector('[data-harness-install], [data-provider-connection], [data-runtime-version-notice]') === null`), true, harness)
      if (mode === "denied") {
        await until(`Boolean(document.querySelector('[data-read-refusal]'))`, "sharing refused")
        assert.doesNotMatch(await evaluate(transcript), /receipts match/)
        assert.match(await evaluate("document.querySelector('textarea').placeholder"), /until access returns/)
      } else {
        if (mode === "missing") {
          await until(`${transcript}?.includes("Couldn’t load history from Studio.")`, "missing history with a recovery action")
          assert.match(await evaluate("document.querySelector('textarea').placeholder"), /while this Thread loads/)
          await evaluate("document.querySelector('textarea').focus()")
          await page.insertText("Keep this draft")
          await capture("peer-missing")
          await evaluate(`(peer.mode = "live", [...document.querySelectorAll('[data-live-conversation] button')].find(b => b.innerText.includes('Try again')).click())`)
        }
        await until(`${transcript}?.includes("${reply}")`, harness + " " + mode)
        await evaluate(`import('/src/state/acp.ts').then(({ acp }) => acp.bindThreads([
          { harness: peer.snapshot.session.harness, nativeId: peer.snapshot.session.id, path: '/Users/you/other', title: 'Other' }
        ]))`)
        assert.equal(await evaluate("peer.binds"), 0, "a matching local record cannot take over a peer")
        assert.equal(await evaluate("Boolean(document.querySelector('[data-copy-notice]'))"), mode === "copy")
        if (mode === "missing") assert.equal(await evaluate("document.querySelector('textarea').value"), "Keep this draft")
      }
      assert.equal(await evaluate("peer.reads"), mode === "missing" ? 2 : 1, harness + " " + mode)
      await hostEvent({ type: "live-unlisted", ids: [id] })
      await until(`!${match}`, "removed")
      await frames()
    }
    console.log("Account Threads UI: live and saved history without local harnesses, denial and recovery with a draft")
  }

  {
    // Two owners can publish the same journal ID. The owner still answers with that ID.
    await navigate(window, `${base}?mock&cloud=signed-in&invited&events`)
    await projectRail(300)
    const id = crypto.randomUUID()
    const session = crypto.randomUUID()
    const view = "peer-view:" + session + ":" + "a".repeat(64) + ":" + id
    const local = {
      ...listed("ready"), elsewhere: undefined, threadId: crypto.randomUUID(), sessionId: crypto.randomUUID(),
      session: { ...listed("ready").session, id, cwd: "/Users/you/ledger", title: "Audit local totals" },
    }
    const remote = {
      ...local, accountListed: true, elsewhere: "Studio", threadId: crypto.randomUUID(), sessionId: session, epoch: "desk",
      session: { ...local.session, id: view, title: "Check remote receipts", harness: "antigravity" },
    }
    const snapshot = (row, text) => ({
      ...row, session: { ...row.session, id }, permissions: [], requests: [], revision: 2, epoch: "desk", base: null,
      blocks: [{ type: "user", id: "question", text: row.session.title }, { type: "text", id: "answer", text }],
    })
    const receipts = "I checked all nine receipts on Studio."
    const totals = "The local totals are balanced."
    const answers = { [id]: snapshot(local, totals), [view]: snapshot(remote, receipts) }
    await evaluate(`(async () => {
      const { providerStore } = await import('/src/state/providers.ts')
      const store = providerStore.get()
      providerStore.set({ availability: { ...store.availability, antigravity: false },
        profiles: { ...store.profiles, antigravity: { provider: 'antigravity', available: false, models: [] } } })
      const original = window.mako.liveSnapshot
      const answers = ${JSON.stringify(answers)}
      window.mako.liveSnapshot = async key => answers[key] ?? original(key)
      window.owner = Promise.withResolvers()
      const key = ${JSON.stringify(view)}
      const saved = { ...answers[key], copy: { at: Date.now(), recovering: true, preview: true },
        blocks: [answers[key].blocks[0], { type: "text", id: "answer", text: "I found nine receipts." }] }
      window.mako.liveRead = async (id, input) => {
        const preview = id === key && input.opening && !input.epoch && !input.from && !owner.started
        if (id === key && !preview) await owner.promise
        if (preview) owner.started = true
        const data = JSON.stringify(preview ? saved : await window.mako.liveSnapshot(id))
        return { record: crypto.randomUUID(), offset: 0, data, total: data.length, next: null }
      }
    })()`)
    await hostEvent({ type: "live-listed", summaries: [local, remote] })
    const open = async (row, text, draft) => {
      const match = `[...document.querySelectorAll('[data-thread-row]')].find(r => r.innerText.includes(${JSON.stringify(row.session.title)}))`
      await until(`Boolean(${match})`, row.session.title)
      await settle()
      await evaluate(`${match}.click()`)
      const transcript = "document.querySelector('[data-live-conversation]')?.innerText"
      await until(`${transcript}?.includes(${JSON.stringify(text)})`, text)
      await settle()
      assert.equal((await evaluate(transcript)).includes(text === totals ? receipts : totals), false)
      assert.equal(await evaluate("document.querySelector('textarea').value"), draft)
    }
    await open(local, totals, "")
    await evaluate("document.querySelector('textarea').focus()")
    await page.insertText("Local note")
    await open(remote, "I found nine receipts.", "")
    await until("document.querySelector('[data-copy-notice]')?.innerText.includes('Updating saved copy from Studio')", "checking the owner")
    await evaluate("document.querySelector('textarea').focus()")
    await page.insertText("Studio note")
    await capture("warm-preview")
    await evaluate("owner.resolve()")
    await until(`document.querySelector('[data-live-conversation]')?.innerText.includes(${JSON.stringify(receipts)}) && !document.querySelector('[data-copy-notice]')`, "live answer replaced the preview")
    assert.equal(await evaluate("document.querySelector('textarea').value"), "Studio note")
    await capture("warm-current")
    await open(local, totals, "Local note")
    await capture("collision-local")
    await open(remote, receipts, "Studio note")
    await capture("collision-remote")
    console.log("Account Threads UI: independent history and unsent drafts for two journals with one ID")
  }
  {
    // Cloud history opens in Search, even with the owner asleep and no live Thread selected.
    await navigate(window, `${base}?mock&cloud=signed-in&invited&events`)
    await projectRail(300)
    await evaluate(`(async () => {
      const { cloudAccountStore } = await import('/src/state/cloud-account.ts')
      const account = cloudAccountStore.get().account
      cloudAccountStore.set({ account: { ...account, state: { ...account.state, account: { ...account.state.account, entitlements: ["cloud"] } } } })
      const row = (id, age) => ({ id, session: id, project: "github.com/example/studio", owner: "Studio laptop", harness: "codex", activity: Date.now() - age * 86400000 })
      window.historyCalls = []
      window.mako.cloudHistory = async request => {
        historyCalls.push(request.kind)
        switch (request.kind) {
          case "find": {
            const older = Array.from({ length: 26 }, (_, i) => ({
              ...row("saved-" + i, i + 21), title: i === 25 ? "Restore keyboard navigation" : "Review keyboard shortcuts " + (i + 1)
            })).filter(item => item.title.toLowerCase().includes(request.term.toLowerCase()))
            const start = older.findIndex(item => item.session === request.after) + 1
            const rows = older.slice(start, start + 5)
            return { kind: "list", rows, next: start + rows.length < older.length ? rows.at(-1).session : undefined }
          }
          case "pick": return { kind: "page", lines: [{ type: "text", text: "Saved keyboard navigation review for " + request.id }], version: "one", earlier: false }
          case "start": return { kind: "list", rows: [row("ca245bf1", 9), row("bbc12675", 14)], next: "next" }
          case "more": {
            window.historyTerm = request.term
            return { kind: "list", rows: [row("bbc12675", 14), row("d3c4c596", 45)] }
          }
          case "fins": return { kind: "list", rows: [row("ab992703", 10)] }
          case "open": return request.cached ? { kind: "current" } : { kind: "page", lines: [{ type: "text", text:
            request.id === "ab992703" ? "The contrast check passed for both themes." : "The new layout keeps keyboard focus on the selected result. Both themes passed the contrast check." }], version: "recent", earlier: true }
          case "earlier": return { kind: "page", lines: [{ type: "user", text: "Check the new layout in light and dark mode." }], version: "complete", earlier: false }
        }
      }
    })()`)
    await click('[data-rail-top-row="view.command-palette"]')
    await until("!!document.querySelector('[data-palette-footer] button')")
    await settle()
    const action = (text) => evaluate(`[...document.querySelectorAll('[data-search-view] button')].find(el => el.innerText === ${JSON.stringify(text)}).click()`)
    assert.deepEqual(await evaluate("historyCalls"), [])
    await click("[data-palette-footer] button")
    await until("document.querySelectorAll('[data-history-row]').length === 2")
    await action("Show older")
    await until("document.querySelectorAll('[data-history-row]').length === 3")
    // A row titled by its project says the project once, and names the harness as the desk does.
    const firstRow = await evaluate("document.querySelector('[data-history-row]').innerText")
    assert.equal(firstRow.split("github.com/example/studio").length, 2, firstRow)
    assert.match(firstRow, /Codex/)
    await capture("history-threads")
    await click("[data-history-row] button")
    await until("document.querySelector('[data-history-page]')?.innerText.includes('keyboard focus')")
    await action("Load earlier messages")
    const ordered = `document.querySelector('[data-history-page] p')?.innerText.startsWith('Check the new layout')`
    await until(ordered)
    await capture("history-earlier")
    const back = '[aria-label="Back to results"]'
    await click(back)
    await until("document.querySelector('[data-history-row]')")
    await click("[data-history-row] button")
    await until(ordered)
    await click(back)
    await until("document.querySelector('[data-history-row]')")
    await action("Fins")
    await until("document.querySelectorAll('[data-history-row]').length === 1")
    await click("[data-history-row] button")
    await until("document.querySelector('[data-history-page]')?.innerText.includes('both themes')")
    await capture("history-fin")
    assert.deepEqual(await evaluate("historyCalls"), ["start", "more", "open", "earlier", "open", "fins", "open"])
    await action("Refresh")
    await until("document.querySelectorAll('[data-history-row]').length === 2")
    await click('[aria-label="Filter saved conversations"]')
    await page.insertText("d3c4c596")
    await until("!document.querySelector('[data-history-row]')")
    await action("Search older")
    await until("document.querySelector('[data-history-row]')?.innerText.includes('d3c4c596')")
    assert.equal(await evaluate("window.historyTerm"), "d3c4c596")
    await hostEvent({ type: "cloud-history-invalidated" })
    await until("!document.querySelector('[data-cloud-history]')")
    // The 26th saved name can be found directly, with no remote page walk.
    await evaluate(`import('/src/state/search.ts').then(({search}) => search.open("keyboard navigation"))`)
    const match = '[data-saved-sessions="search"] [data-saved-session]'
    await until(`document.querySelector('${match}')?.innerText.includes("Restore keyboard navigation")`)
    await capture("history-search")
    await click(match)
    await until(`document.querySelector('[data-history-page]')?.innerText.includes("saved-25")`)
    await capture("history-selected")
    await click('[aria-label="Close history"]')
    await until("document.querySelector('[data-older-project]')")
    await evaluate("document.querySelector('[data-older-project]').click()")
    const rail = '[data-saved-sessions="rail"]'
    await until(`document.querySelectorAll('${rail} [data-saved-session]').length === 5`)
    await evaluate(`[...document.querySelectorAll('${rail} button')].find(button => button.innerText === 'Older').click()`)
    await until(`document.querySelector('${rail} [data-saved-session]')?.innerText.includes('shortcuts 6')`)
    await evaluate(`document.querySelector('${rail}').scrollIntoView({block:'center'})`)
    await capture("history-rail")
    await click(rail + ' [data-saved-session]')
    await until(`document.querySelector('[data-history-page]')?.innerText.includes("saved-5")`)
    await click('[aria-label="Close history"]')
    assert.equal(await evaluate('historyCalls.filter(call => call === "more").length'), 2, "only the two explicit account page requests")
    await evaluate(`(async () => { delete window.mako.cloudHistory; (await import('/src/state/search.ts')).search.history() })()`)
    await until(`document.querySelector('[data-cloud-history] [role=alert]')?.innerText.includes('version of Mako')`)
    assert.ok(await evaluate(`[...document.querySelectorAll('[data-cloud-history] button')].filter(button => button.innerText === 'Refresh').length === 2`), "the retry sits beside the reason")
    await capture("history-unavailable")
    await evaluate(`window.mako.cloudHistory = async () => { throw new Error("Unknown failure") }; true`)
    await evaluate(`[...document.querySelectorAll('[data-cloud-history] button')].find(button => button.innerText === 'Refresh').click()`)
    await until(`document.querySelector('[data-cloud-history] [role=alert]')?.innerText.includes('Refresh to try again')`)
    assert.doesNotMatch(await evaluate(`document.querySelector('[data-cloud-history] [role=alert]').innerText`), /update|version|connection/i)
    console.log("Cloud history: on demand, exact Sessions, cached return, earlier messages, Fins, invalidation and older host")
  }
  clearTimeout(watchdog)
  app.exit(0)
}
