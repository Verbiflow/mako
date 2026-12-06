import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, capturedPage, navigate, withMotion } from "./lib/test-window.mjs"

/**
 * The web app in a laptop's browser (`src/dev/web-desk-check.tsx`: `Desk` through its production pieces, on the mock
 * bridge), at a laptop's size with a mouse:
 *
 * - The rail is the desktop's own (`AgentThreads`): its top rows (New thread, Search, the Inbox), then the account's
 *   Threads under their projects, indented, a Thread's four Sessions one row wearing their count; each project with what
 *   its checkout has checked out, a row with the agent it ran in before, a Thread waiting on background work with
 *   the hourglass before it's opened, and a session another app holds with the hollow ring, all as the Mac's list
 *   says them.
 * - The page never grows past the window, however many tabs a Thread has or how wide its transcript's lines are: the
 *   transcript's column, the composer and the strip's end stay on screen.
 * - The strip's tabs are the desktop's; a tab opens its Session, a rail row its Thread, each at its address.
 * - A Session another device starts shows in the rail as it's listed.
 * - New Apex and Make this an Apex… open the desk's own Apex dialog, which makes the Apex on the Mac.
 * - ⌘B hides the rail and brings it back.
 * - An Apex whose Mac is off opens Agents on its Overview from the account's list, as last known; back, it's live.
 * - Move to… on a Thread a Mac runs lists every place, in a laptop's browser and on a phone, dark and light: the cloud
 *   and each other device, each weighed by the Mac as the sheet opens (`mako:thread-move-check`) and said on its row
 *   with its one fix; Install on Study installs Codex there, Sign in on build-box signs Codex in there by its own
 *   sign-in, and each row becomes choosable; a ready machine chosen is
 *   asked of the Mac as `mako:thread-move` with `to`, and the strip says the move to it until it's there. A machine
 *   where the Thread's harness can't go on offers Use <the harness ready there>, which makes it the composer's: on a
 *   phone the chip names it, its sheet lists the Mac's harnesses, and the next message goes on on it there
 *   (`mako:live-transfer`), as the desk's own switch sends one.
 *
 * Screenshots go to the printed directory, or to the directory given as the first argument; `--port` serves the page
 * on that port (default: any free one).
 */
if (process.versions.electron) {
  const { app } = await import("electron")
  void checkDesk().then(() => app.exit(0)).catch((error) => {
    console.error(error)
    app.exit(1)
  })
} else {
  const { createServer } = await import("vite")
  const args = process.argv.slice(2)
  const portAt = args.indexOf("--port")
  const port = portAt === -1 ? 0 : Number(args.splice(portAt, 2)[1])
  const root = testScratch("mako-web-desk-ui-")
  const evidence = args[0] ? resolve(args[0]) : root
  await mkdir(evidence, { recursive: true })
  const server = await createServer({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port, strictPort: port !== 0, hmr: false } })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-web-desk-check", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_DESK_ROOT: root, MAKO_DESK_EVIDENCE: evidence, MAKO_DESK_URL: server.resolvedUrls.local[0] }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((resolve, reject) => {
      child.once("error", reject)
      child.once("exit", (code) => resolve(code ?? 1))
    })
  } finally {
    await server.close()
  }
}

async function checkDesk() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_DESK_ROOT
  const evidence = process.env.MAKO_DESK_EVIDENCE
  app.setPath("userData", join(root, "profile"))
  withMotion(app)
  await app.whenReady()
  const watchdog = setTimeout(() => app.exit(1), 300_000)
  const window = new BrowserWindow({ width: 1280, height: 800, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  atSize(window, 1280, 800)
  const page = window.webContents
  page.debugger.attach("1.3")
  page.on("console-message", (details) => {
    if (details.level === "error") console.error(`[ui] ${details.message}`)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const frames = (count = 2) => evaluate(`new Promise(resolve => { let left = ${count}; const step = () => --left > 0 ? requestAnimationFrame(step) : resolve(true); requestAnimationFrame(step) })`)
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const until = async (code, label = code) => {
    const deadline = Date.now() + 15_000
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) {
        await capture("failure.png")
        throw new Error(`Timed out: ${label}`)
      }
      await wait(30)
    }
  }
  const capture = async (name) => {
    await frames(3)
    await writeFile(join(evidence, name), (await capturedPage(page)).toPNG())
  }
  const centre = (selector) => evaluate(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); if (!node) throw new Error('Missing ' + ${JSON.stringify(selector)}); const r = node.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } })()`)
  const click = async (selector) => {
    const { x, y } = await centre(selector)
    for (const type of ["mousePressed", "mouseReleased"]) await page.debugger.sendCommand("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 })
    await frames(2)
  }
  const chord = async (key, code, modifiers) => {
    for (const type of ["rawKeyDown", "keyUp"]) await page.debugger.sendCommand("Input.dispatchKeyEvent", { type, key, code, modifiers, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0) })
    await frames(2)
  }
  /** Whether every element `selector` names lies inside the window, side to side. */
  const onScreen = (selector) => evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].every(node => { const r = node.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 0.5 })`)
  const desk = async (theme, query = "thread=busy") => {
    await navigate(window, `${new URL("scripts/web-desk.html", process.env.MAKO_DESK_URL).href}?${query}&theme=${theme}`)
    await until("document.querySelectorAll('[data-thread-row]').length > 0", "the rail's rows")
    // By project, the rail's view these checks read (Apexes & Threads is its default since 2026-11-30).
    await evaluate("import('/src/state/prefs.ts').then(({ setPref }) => { setPref('railGrouping', 'project'); return true })")
    await until("document.querySelectorAll('[data-folder-toggle]').length > 0", "the rail by project")
    await evaluate("document.fonts.ready.then(() => true)")
  }

  try {
    // 0. Before anything is opened, the rail says what the Mac's rail shows: each project's checkout, the agent a row
    //    ran in before, and the Thread waiting on background work.
    await desk("dark", "list")
    // The calm rail: a project row is its avatar and name; its checkout is its tip.
    const heads = await evaluate("[...document.querySelectorAll('[data-folder-toggle]')].map(node => ({ name: node.textContent.replace(/\\s+/g, ' ').trim(), tip: node.dataset.tip ?? '' }))")
    assert.ok(heads.some((head) => head.name.endsWith("api") && head.tip.includes("billing-webhook-retries")), `the api project's branch: ${JSON.stringify(heads)}`)
    assert.ok(heads.some((head) => head.name.endsWith("site") && /Rebasing pricing-table/i.test(head.tip)), `the site project mid-rebase: ${JSON.stringify(heads)}`)
    const busy = "[...document.querySelectorAll('[data-thread-row]')].find(node => node.textContent.includes('Thread Environments'))"
    assert.equal(await evaluate(`${busy}.getAttribute('aria-label').includes('background task')`), true, "the busy Thread waits on its background work, before it's opened")
    assert.equal(await evaluate("[...document.querySelectorAll('[data-thread-row]')].find(node => node.textContent.includes('Ship the billing webhooks')).querySelectorAll('.live-mark').length") <= 1, true, "a row wears one mark at most, its current agent's, whatever it ran in before (the calm rail draws none at rest)")
    const held = "[...document.querySelectorAll('[data-thread-row]')].find(node => node.textContent.includes('Wire the payments retry queue'))"
    assert.equal(await evaluate(`Boolean(${held}.querySelector('[data-live-mark="open"][aria-label^="Open in Devin"]'))`), true, "a session Devin's own app holds wears the Mac's hollow ring")
    await capture("list-1280-dark.png")
    console.log("Rail: checkouts, earlier agents, background work and another app's ring from the Mac's list")
    // The rail's top is the desk's own rows (`RailRow`), the ones a phone's and an iPad's list head with too
    // (`test-phone-rail-ui`): here at the desk's 28 px, with Search, which a touch list has no palette for, and Pull
    // requests, which the browser asks of the computers that run its projects.
    const top = await evaluate("[...document.querySelectorAll('[data-rail-top] [data-rail-top-row]')].map((node) => [node.dataset.railTopRow, node.classList.contains('group/top'), Math.round(node.getBoundingClientRect().height)])")
    assert.deepEqual(top.map(([row]) => row), ["session.new", "apex.new", "view.command-palette", "inbox", "pulls"], `the browser's rail top: ${JSON.stringify(top)}`)
    assert.ok(top.every(([, desk, height]) => desk && height === 28), `the desk's RailRow at its own size: ${JSON.stringify(top)}`)

    await desk("dark")
    assert.equal(await evaluate("matchMedia('(pointer: fine) and (hover: hover)').matches"), true, "the page reads as under a mouse")
    await until("Boolean(document.querySelector('[data-background-work]'))", "the busy Session's background work")

    // 1. The desktop's rail: projects, each Thread one row hanging from its project's hairline; four Sessions, one row.
    // A project row is its avatar (a letter or a picture) and its name.
    const folders = await evaluate("[...document.querySelectorAll('[data-folder-toggle]')].map(node => node.querySelector('.rail-fade')?.textContent.trim() ?? '')")
    assert.ok(folders.some((name) => name.startsWith("mako")) && folders.some((name) => name.startsWith("api")), `the rail's projects: ${JSON.stringify(folders)}`)
    const indents = await evaluate("(() => { const project = document.querySelector('[data-folder-toggle]').firstElementChild.getBoundingClientRect().left; return [...document.querySelectorAll('[data-thread-row][data-thread-indent]')].map((row) => Math.round(row.firstElementChild.getBoundingClientRect().left - project)) })()")
    assert.ok(indents.length >= 4 && indents.every((by) => by >= 10), `Threads are indented under their project: ${JSON.stringify(indents)}`)
    // Its Sessions are its tip's (the calm rail draws no count on the row).
    assert.equal(await evaluate("[...document.querySelectorAll('[data-thread-row]')].filter((row) => /(^|\\n)4 sessions/.test(row.dataset.tip ?? '') || /4 sessions/.test(row.getAttribute('aria-label') ?? '')).length"), 1, "the busy Thread is one row for its four Sessions")
    assert.equal(await evaluate("Boolean(document.querySelector('[data-thread-row][data-active]'))"), true, "the open Thread's row is lit")
    assert.equal(await evaluate("document.querySelector('[data-rail-threads-heading]')?.textContent"), "By project", "the rail by project, its view the desktop's")
    assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-rail-top-row]')].map(node => node.dataset.railTopRow)"), ["session.new", "apex.new", "view.command-palette", "inbox", "pulls"], "a browser's rail tops with New thread, New Apex, Search, the Inbox and Pull requests")
    console.log(`Rail: ${folders.length} projects, the desktop's rows`)

    // 2. Nothing runs off the window: the page, the transcript's column, the background work, the composer's send.
    assert.ok(await onScreen(".web-desk"), "the desk fits the window")
    assert.ok(await onScreen("[data-background-work]"), "the background work's line fits")
    assert.ok(await onScreen("main textarea"), "the composer fits")
    assert.ok(await onScreen("[role=tablist] ~ *"), "the strip's end fits")
    assert.equal(await evaluate("document.querySelectorAll('.session-tab').length"), 4, "the strip's tabs are the desktop's, one per Session")
    await capture("busy-1280-dark.png")
    console.log("Fit: page, transcript, composer and strip inside 1280 px")

    // 3. A tab opens its Session; a rail row its Thread.
    await click("[data-session-tab]:nth-of-type(1)")
    const third = await evaluate("document.querySelectorAll('[data-session-tab]')[2].getAttribute('data-session-tab')")
    await click(`[data-session-tab="${third}"]`)
    await until(`document.querySelector('[data-session-tab="${third}"]').getAttribute('aria-selected') === 'true'`, "the third tab selected")
    await until("document.querySelector('[data-composer]')?.innerText.includes('To Codex')", "the Codex Session's composer")
    const thread = await evaluate("document.querySelector('[data-thread-screen]').getAttribute('data-thread-screen')")
    const other = await evaluate("[...document.querySelectorAll('[data-thread-row]')].find(node => node.textContent.includes('Ship the billing webhooks')).getAttribute('data-conversation-id')")
    await click(`[data-conversation-id="${other}"]`)
    await until(`document.querySelector('[data-thread-screen]')?.getAttribute('data-thread-screen') !== ${JSON.stringify(thread)}`, "the other Thread open")
    await until(`document.querySelector('[data-conversation-id="${other}"]')?.hasAttribute('data-active')`, "its row lit")
    console.log("Open: a tab, then a rail row")

    // 4. A Session another device starts is in the rail as soon as it's listed, at work.
    await evaluate("window.webDeskCheck.list('Rotate the signing keys', '/Users/you/api')")
    await until("[...document.querySelectorAll('[data-thread-row]')].some(node => node.textContent.includes('Rotate the signing keys'))", "the listed Session's row")
    console.log("Listing: a new Session's row")

    // 4b. The desk's own Apex dialog, mounted in the browser as on the desktop, so nothing that opens it is a dead end:
    //     New Apex from the rail's top, offering the account's projects, and Make this an Apex… from a Thread's menu,
    //     its name the Thread's, each made on the Mac and the form closed.
    await click('[data-rail-top-row="apex.new"]')
    await until("document.querySelector('[data-apex-dialog]')?.dataset.apexDialog === 'new'", "New Apex's form")
    await until("Boolean(document.activeElement?.matches('[data-apex-dialog=new] [data-apex-field=name]'))", "its name, ready to type")
    const apexFolder = await evaluate("document.querySelector('[data-apex-dialog=new] [data-apex-field=folder]').innerText.trim()")
    assert.ok(apexFolder && apexFolder !== "Choose a folder", `New Apex offers the account's projects: ${apexFolder}`)
    await page.debugger.sendCommand("Input.insertText", { text: "Billing" })
    await capture("new-apex-1280-dark.png")
    await click("[data-apex-dialog=new] [data-apex-submit]")
    await until("!document.querySelector('[data-apex-dialog]')", "New Apex made, its form closed")
    assert.ok((await evaluate("window.mako.apexes()")).some((apex) => apex.name === "Billing"), "the new Apex is made on the Mac")
    const plainRow = await evaluate("[...document.querySelectorAll('[data-thread-row]')].find(node => node.textContent.includes('Trace the flaky webhook')).getAttribute('data-conversation-id')")
    // Its menu, as a right-click opens it: the pointer over its title, then the right button.
    const plainAt = await centre(`[data-conversation-id="${plainRow}"] [data-row-title]`)
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: plainAt.x, y: plainAt.y })
    // The row draws its hover controls first; the menu opens on the row as it stands then.
    await wait(300)
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mousePressed", x: plainAt.x, y: plainAt.y, button: "right", buttons: 2, clickCount: 1 })
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseReleased", x: plainAt.x, y: plainAt.y, button: "right", clickCount: 1 })
    await until("Boolean(document.querySelector('[data-thread-action=promote-apex]'))", "Make this an Apex… in the Thread's menu")
    await click("[data-thread-action=promote-apex]")
    await until("document.querySelector('[data-apex-dialog]')?.dataset.apexDialog === 'promote'", "Make this an Apex's form")
    const promotedName = await evaluate("document.querySelector('[data-apex-dialog=promote] [data-apex-field=name]').value")
    assert.match(promotedName, /Trace the flaky webhook/, `the form is named for the Thread: ${promotedName}`)
    await capture("make-apex-1280-dark.png")
    await click("[data-apex-dialog=promote] [data-apex-submit]")
    await until("!document.querySelector('[data-apex-dialog]')", "the Thread made an Apex, its form closed")
    assert.ok((await evaluate("window.mako.apexes()")).some((apex) => apex.name === promotedName), "made an Apex on the Mac")
    console.log("Apex dialog: New Apex and Make this an Apex open the desk's form in the browser and make the Apex on the Mac")

    // 5. ⌘B: the rail goes, the title strip's segment with it, and comes back.
    await chord("b", "KeyB", 4)
    await until("!document.querySelector('nav[aria-label=\"Threads\"]')", "the rail hidden")
    await chord("b", "KeyB", 4)
    await until("Boolean(document.querySelector('nav[aria-label=\"Threads\"]'))", "the rail back")
    console.log("Keys: ⌘B")

    // 6. Settings are the desktop's own panes (`SettingsPanes`): the grouped nav with its search and one section beside
    //    it, holding what a browser reaches, under the desktop's ids; its switches are the desktop's `Toggle`.
    await navigate(window, `${new URL("scripts/web-desk.html", process.env.MAKO_DESK_URL).href}?settings&theme=dark`)
    await until("document.querySelectorAll('[data-settings-section]').length > 0", "the browser's Settings")
    const nav = await evaluate("[...document.querySelectorAll('[data-settings-section]')].map((node) => node.dataset.settingsSection)")
    assert.deepEqual(nav, ["agents", "models", "usage", "fins", "notifications", "transcript", "appearance", "projects", "pull-requests", "cloud-access", "account", "diagnostics"], `the browser's Settings sections: ${JSON.stringify(nav)}`)
    assert.equal(await evaluate("Boolean(document.querySelector('input[aria-label=\\'Search settings\\']'))"), true, "with the desktop's search")
    await until("document.querySelectorAll('[data-agent-row]').length > 0", "Agents, read from the Mac")
    await evaluate("document.querySelector('[data-settings-section=\\'transcript\\']').click(), true")
    await until("Boolean(document.querySelector('main [role=switch]'))", "Conversation's switch")
    assert.equal(await evaluate("getComputedStyle(document.querySelector('main [role=switch]')).borderRadius !== '0px' && Math.round(document.querySelector('main [role=switch]').getBoundingClientRect().width)"), 28, "the desktop's own Toggle")
    await capture("settings-1280-dark.png")
    console.log("Settings: the desktop's panes and Toggle, with what a browser reaches")

    // 7. An Apex whose Mac is off, this page having read nothing from it: Agents opens on its Overview from the account's
    //    list, its name, purpose, plan and Fins as its Mac last said them, read-only, the strip's moon alone saying it's
    //    off; the Mac back, its row's word replaces it and the plan's lines check again, its rules and plan text still
    //    its Mac's.
    await navigate(window, `${new URL("scripts/web-desk.html", process.env.MAKO_DESK_URL).href}?app=apex&thread=apex&listed=off&theme=dark`)
    await until("Boolean(document.querySelector('[data-thread-screen]'))", "the Apex's Thread")
    await evaluate("window.webDeskCheck.agents(), true")
    await until("Boolean(document.querySelector('[data-apex-header][data-apex-elsewhere]'))", "its Overview, from the account's list")
    assert.equal(await evaluate("Boolean(document.querySelector('[data-place=\"quiet\"]'))"), true, "the strip's moon says its Mac is off")
    assert.ok(await evaluate("Number(document.querySelector('[data-apex-fins]').dataset.apexFins) >= 10"), "its Fins, counted as its Mac listed them")
    assert.ok(await evaluate("document.querySelector('[data-overview-section=\"plan\"]').innerText.includes('Now')"), "its plan, as its Mac listed it")
    const offChecks = await evaluate("document.querySelectorAll('[data-plan-item=\"open\"], [data-plan-item=\"done\"], [data-plan-answer]').length")
    assert.equal(offChecks, 0, "nothing in it to check or answer while its Mac is off")
    assert.equal(await evaluate("document.querySelectorAll('[data-plan-edit], [data-apex-header] input, [data-overview-section=\"rules\"]').length"), 0, "its name, plan text and rules are its Mac's to change")
    // Nothing on screen acts on the Mac while it's off: no answer, approval, Stop all or Stop, and the composer says its
    // message waits for it, as it does for any conversation read from a quiet Mac's copy.
    await until("[...document.querySelectorAll('textarea')].some((node) => node.getClientRects().length > 0 && node.getAttribute('placeholder'))", "the Apex's composer")
    const offControls = await evaluate(`(() => {
      const visible = (node) => node.getClientRects().length > 0
      const answers = [...document.querySelectorAll("[data-fin-answer], [data-plan-answer], [data-phone-answer], [data-phone-plan-done], [data-plan-item=open], [data-plan-item=done]")].filter(visible).length
      const named = [...document.querySelectorAll("button")].filter(visible).map((button) => (button.getAttribute("aria-label") || button.innerText || "").trim()).filter((words) => /^(Allow once|Allow always|Refuse|Stop all|Stop)$/.test(words))
      const composer = [...document.querySelectorAll("textarea")].filter(visible).map((node) => node.getAttribute("placeholder") || "").find(Boolean) ?? null
      const notices = [...document.querySelectorAll("[data-apex-last-known], [data-quiet-strip], [data-diagnosis], [data-continue]")].filter(visible).length
      const said = ["Last known", "waits in your account", "continue in the cloud"].filter((words) => document.body.innerText.includes(words))
      // What the Mac is and what brings it back, said once, by the composer.
      const stage = document.body.innerText.split("Studio is asleep or offline").length - 1
      return { answers, named, composer, notices, said, stage }
    })()`)
    assert.equal(offControls.answers, 0, `Mac off: no answer or check: ${JSON.stringify(offControls)}`)
    assert.deepEqual(offControls.named, [], `Mac off: no approval, Stop all or Stop: ${JSON.stringify(offControls)}`)
    assert.equal(offControls.composer, "Message — waits until it's back", `Mac off: the composer says its message waits: ${JSON.stringify(offControls)}`)
    // The bar's moon and the composer say the Mac is off, the composer what it is and what brings it back; nothing else
    // does: no "Last known", no asleep card or strip,
    // no message-waits line, no "can't continue in the cloud" card.
    assert.equal(offControls.notices, 0, `Mac off: no notice says it again: ${JSON.stringify(offControls)}`)
    assert.deepEqual(offControls.said, [], `Mac off: no notice's words on screen: ${JSON.stringify(offControls)}`)
    assert.equal(offControls.stage, 1, `Mac off: the composer says what it is and what brings it back, once: ${JSON.stringify(offControls)}`)
    await capture("apex-agents-mac-off-1280-dark.png")
    await evaluate("window.webDeskCheck.back(), true")
    await until("!document.querySelector('[data-place=\"quiet\"]')", "the Mac back, the moon gone")
    await until("document.querySelectorAll('[data-plan-item=\"open\"]').length > 0", "its plan's lines check again")
    assert.equal(await evaluate("document.querySelectorAll('[data-plan-edit], [data-apex-header] input').length"), 0, "and its plan text and name stay its Mac's")
    const backControls = await evaluate(`(() => {
      const visible = (node) => node.getClientRects().length > 0
      const answers = [...document.querySelectorAll("[data-fin-answer], [data-plan-answer], [data-phone-answer], [data-phone-plan-done], [data-plan-item=open], [data-plan-item=done]")].filter(visible).length
      const named = [...document.querySelectorAll("button")].filter(visible).map((button) => (button.getAttribute("aria-label") || button.innerText || "").trim()).filter((words) => /^(Allow once|Allow always|Refuse|Stop all|Stop)$/.test(words))
      const composer = [...document.querySelectorAll("textarea")].filter(visible).map((node) => node.getAttribute("placeholder") || "").find(Boolean) ?? null
      return { answers, named, composer }
    })()`)
    assert.ok(backControls.answers > 0 && backControls.named.length > 0, `Mac back: its asks are answerable again: ${JSON.stringify(backControls)}`)
    assert.notEqual(backControls.composer, "Message — waits until it's back", "Mac back: the composer sends to it again")
    await capture("apex-agents-mac-back-1280-dark.png")
    console.log("Apex: its Overview from the account's list while its Mac is off, read-only, the moon alone saying so; live again once it's back")
    // 8. Move to… lists every place, each weighed by the Thread's Mac as the sheet opens, with its one fix.
    const moveSheet = async (theme, form) => {
      if (form === "phone") {
        // The phone's app: its list, the busy Thread opened by its row.
        await navigate(window, `${new URL("scripts/web-desk.html", process.env.MAKO_DESK_URL).href}?webapp&moves&theme=${theme}`)
        await until("[...document.querySelectorAll('[data-thread]')].some((node) => node.innerText.includes('Thread Environments'))", "the phone's list")
        await evaluate("[...document.querySelectorAll('[data-thread]')].find((node) => node.innerText.includes('Thread Environments')).setAttribute('data-busy-row', ''), true")
        await click("[data-busy-row]")
        await until("Boolean(document.querySelector('[data-thread-screen] button[aria-label=\\'More for this Thread\\']'))", "the phone's Thread screen")
      } else await desk(theme, "thread=busy&moves")
      // The phone's Thread screen slides in: a press before it stands still can miss its menu, so it's pressed again.
      for (let tries = 0; tries < 10 && !(await evaluate("Boolean(document.querySelector('[data-thread-move-item]'))")); tries++) {
        await click("button[aria-label='More for this Thread']")
        await wait(300)
      }
      await until("Boolean(document.querySelector('[data-thread-move-item]'))", "Move to… in the Thread's menu")
      assert.equal(await evaluate("document.querySelector('[data-thread-move-item]').innerText.trim()"), "Move to…")
      await click("[data-thread-move-item]")
      await until("document.querySelectorAll('[data-move-places] [data-move-place]').length >= 6", `the places, ${form}`)
      await until("!document.querySelector('[data-move-check=checking]')", `every awake device weighed, ${form}`)
      // The sheet's entrance done.
      await wait(400)
    }
    const rows = () => evaluate("Object.fromEntries([...document.querySelectorAll('[data-move-places] [data-move-place]')].map((node) => [node.innerText.split('\\n')[0].trim(), { line: node.innerText.split('\\n').slice(1).join(' ').trim(), disabled: node.disabled, check: node.dataset.moveCheck ?? null }]))")
    for (const theme of ["dark", "light"]) {
      await moveSheet(theme, "laptop")
      const listed = await rows()
      assert.equal(listed.Cloud?.disabled, false, `the cloud: ${JSON.stringify(listed)}`)
      assert.deepEqual(listed["build-box"], { line: "Codex isn't signed in on build-box.", disabled: true, check: "harness" }, `a machine whose harness isn't signed in: ${JSON.stringify(listed)}`)
      assert.ok(await evaluate("document.querySelector('[data-move-sign-in=\"5f0d0000-0000-4000-8000-00000000b0b0\"]')?.innerText.trim() === 'Sign in'"), "Sign in on build-box's row")
      assert.deepEqual(listed.Study, { line: "Codex isn't installed on Study.", disabled: true, check: "harness" }, `a Mac without the Thread's harness: ${JSON.stringify(listed)}`)
      assert.equal(listed["gpu-rig"]?.disabled, true, "a quiet machine can't be chosen")
      assert.match(listed["gpu-rig"]?.line ?? "", / since /)
      assert.equal(listed.nas?.check, null, `a machine behind on Mako isn't asked: ${JSON.stringify(listed)}`)
      assert.match(listed.nas?.line ?? "", /^Needs Mako's update/)
      // A device that can't take a Thread offers the picker's own fix (`placeRowFix`): a Mac behind is updated from here.
      assert.ok(await evaluate("[...document.querySelectorAll('[data-move-places] [data-place-action]')].some((node) => node.innerText.trim() === 'Update Attic')"), "Update Attic on its row")
      const reach = Object.entries(listed).find(([, row]) => row.check === "checkout")
      assert.ok(reach && /can't reach github\.com\/acme\/billing[\s\S]*Give .* access/.test(reach[1].line), `a machine that can't reach the remote: ${JSON.stringify(listed)}`)
      assert.equal(await evaluate("document.querySelector('[data-move-fix]')?.innerText.trim()"), "Install Codex", "the one fix on Study's row")
      // A machine where the Thread's harness can't go on in another folder: the harness ready there, with Use <it>.
      assert.match(listed.lab?.line ?? "", /^(Claude Code|Codex) can't go on in another folder on lab\. (Codex|Claude Code) is ready there\.$/, `a machine ready on another harness: ${JSON.stringify(listed)}`)
      assert.match(await evaluate("document.querySelector('[data-move-switch]')?.innerText.trim() ?? ''"), /^Use (Codex|Claude Code)$/, "Use <harness> on lab's row")
      await capture(`move-places-1280-${theme}.png`)
    }
    // The fix: Codex installed on Study itself, its row choosable once the Mac weighs it again.
    await click("[data-move-fix]")
    await until("document.querySelector('[data-move-place]:not([data-move-place=cloud])') && [...document.querySelectorAll('[data-move-place]')].some((node) => node.innerText.startsWith('Study') && node.dataset.moveCheck === 'ready')", "Study ready once Codex is installed there")
    const installs = await evaluate("window.__webDeviceCalls.filter((call) => call.channel === 'harnesses-act')")
    assert.equal(installs.length, 1, "one install asked")
    assert.equal(installs[0].runtime, "d-5f0d0000-0000-4000-8000-00000000a0a1", "of Study itself")
    assert.equal(installs[0].args[1].action, "install")
    assert.equal(installs[0].args[1].harness, "codex")
    // Signed in on build-box from here, by the harness's own sign-in there (`DeviceSignIn`): its row is choosable then.
    await click("[data-move-sign-in]")
    await until("document.querySelector('[data-device-sign-in]')?.dataset.deviceSignIn === 'waiting'", "the sign-in under way on build-box")
    await evaluate("document.querySelector('[data-device-sign-in-paste]').focus(); true")
    await page.insertText("ABCD-1234")
    await evaluate("document.querySelector('[data-device-sign-in-paste]').form.requestSubmit(); true")
    await until("document.querySelector('[data-move-place=\"5f0d0000-0000-4000-8000-00000000b0b0\"]')?.dataset.moveCheck === 'ready'", "build-box ready once Codex is signed in there")
    assert.equal(await evaluate("Boolean(document.querySelector('[data-device-sign-in]'))"), false, "the sign-in put away")
    // A ready machine chosen: the Mac is asked to move it there, and the strip says where it goes.
    await click("[data-move-place='5f0d0000-0000-4000-8000-00000000b0b0']")
    assert.equal(await evaluate("[...document.querySelectorAll('.web-move-ask button.web-button')].map((node) => node.innerText.trim()).join()"), "Move to build-box")
    await click(".web-move-ask button.web-button")
    await until("document.querySelector('[data-move-to=device]')?.innerText.includes('to build-box')", "the strip says the move to build-box")
    await wait(400)
    await capture("move-to-device-1280-light.png")
    const asked = await evaluate("window.__webDeviceCalls.filter((call) => call.channel === 'thread-move')")
    assert.equal(asked.length, 1, "one move asked")
    assert.equal(asked[0].runtime, "d-5f0d0000-0000-4000-8000-00000000d0d0", "of the Thread's Mac")
    assert.deepEqual(asked[0].args[3], { device: "5f0d0000-0000-4000-8000-00000000b0b0", name: "build-box" }, "with build-box as its destination")
    await until("document.querySelector('[data-move-to=device]')?.innerText.includes('Moved to build-box')", "moved to build-box")
    // Use <harness> on lab's row: the Thread's next message goes on on it, as the desk's fix sets it (the composer's
    // harness), and the sheet gives way to the composer, whose chip names it.
    const switched = async (form) => {
      const wanted = (await evaluate("document.querySelector('[data-move-switch]').innerText.trim()")).replace(/^Use /, "")
      await click("[data-move-switch]")
      await until("!document.querySelector('[data-move-places]')", `the sheet put away, ${form}`)
      const harness = await evaluate("window.__composerHarness()")
      assert.equal({ claude: "Claude Code", codex: "Codex" }[harness], wanted, `the composer's harness is the one lab has ready, ${form}`)
      return harness
    }
    await moveSheet("light", "laptop")
    await switched("laptop")
    await wait(300)
    await capture("move-switch-1280-light.png")    // On a phone: the same sheet, its rows a finger's height.
    await page.debugger.sendCommand("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
    await page.debugger.sendCommand("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 })
    for (const theme of ["dark", "light"]) {
      await moveSheet(theme, "phone")
      const heights = await evaluate("[...document.querySelectorAll('[data-move-places] [data-move-place]')].map((node) => Math.round(node.getBoundingClientRect().height))")
      assert.ok(heights.every((height) => height >= 44), `a finger's rows: ${JSON.stringify(heights)}`)
      await capture(`move-places-phone-${theme}.png`)
    }
    // On a phone: Use <harness> on lab's row, the composer's chip on it, its sheet listing the Mac's harnesses, and the
    // next message carried onto it on the Thread's Mac (`mako:live-transfer`), the conversation going with it.
    for (const theme of ["dark", "light"]) {
      await moveSheet(theme, "phone")
      const harness = await switched("phone")
      await until(`document.querySelector('[data-thread-chip=settings]')?.dataset.threadChipHarness === ${JSON.stringify(harness)} && document.querySelector('[data-thread-chip=settings]')?.dataset.threadChipSwitch === 'true'`, `the chip on ${harness}, ${theme}`)
      await capture(`move-switch-phone-${theme}.png`)
      await click("[data-thread-chip=settings]")
      await until("document.querySelectorAll('[data-harness-row] [data-harness]').length > 1", `the Mac's harnesses in the sheet, ${theme}`)
      assert.equal(await evaluate(`document.querySelector('[data-harness-row] [aria-checked=true]')?.dataset.harness`), harness, "the chosen harness checked")
      await wait(400)
      await capture(`harness-sheet-phone-${theme}.png`)
    }
    await chord("Escape", "Escape", 0)
    await until("!document.querySelector('[data-harness-row]')", "the sheet put away")
    await evaluate("document.querySelector('.web-composer-input').focus(); true")
    await page.insertText("Go on from here")
    await click("[data-send-action]")
    await until("window.__webTransfers.length === 1", "the message carried onto the chosen harness")
    const carried = await evaluate("window.__webTransfers[0]")
    assert.equal(carried.provider, await evaluate("window.__composerHarness()"), `onto the chosen harness: ${JSON.stringify(carried)}`)
    assert.match(carried.text, /Go on from here/)
    await page.debugger.sendCommand("Emulation.clearDeviceMetricsOverride")
    await page.debugger.sendCommand("Emulation.setTouchEmulationEnabled", { enabled: false })
    console.log("Move to…: every place, each weighed by the Thread's Mac with its one fix; Install there, then a move straight to a machine; Use <harness>, and the phone's next message carried onto it")

    await desk("light")
    await until("Boolean(document.querySelector('[data-background-work]'))", "the busy Session, light")
    await capture("busy-1280-light.png")
  } finally {
    clearTimeout(watchdog)
  }
}
