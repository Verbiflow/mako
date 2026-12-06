import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { electronExit, guardElectronCheck } from "./lib/electron-check.mjs"
import { testScratch } from "./lib/test-scratch.mjs"
import { capturedPage, navigate } from "./lib/test-window.mjs"

/**
 * What stands over the composer lines up with it: every notice, its open list and what's left of it behind, the same
 * width and the same edges as the box you type in, on the desk, in a laptop's browser and on a phone, whatever the
 * window. Measured, so a pixel of drift fails. Screenshots land in the printed directory. `--url <base>` uses a running
 * Vite server instead of starting one.
 */

if (process.versions.electron) {
  void check().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const given = process.argv.indexOf("--url")
  const root = testScratch("mako-composer-edges-ui-")
  let server
  let base = given > 0 ? process.argv[given + 1] : undefined
  if (!base) {
    const { uiVite } = await import("./lib/ui-vite.mjs")
    server = await uiVite({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**"] } } })
    await server.listen()
    base = server.resolvedUrls.local[0]
  }
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-composer-edges-ui", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_UI_TEST_ROOT: root, MAKO_UI_TEST_URL: base }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((done, fail) => {
      child.once("error", fail)
      child.once("exit", (code, signal) => done(electronExit("The composer edges UI check", code, signal)))
    })
  } finally {
    await server?.close()
  }
  console.log(`UI evidence: ${root}`)
}

async function check() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_UI_TEST_ROOT
  const base = process.env.MAKO_UI_TEST_URL.replace(/\/$/, "")
  app.setPath("userData", join(root, "profile"))
  await app.whenReady()
  const window = new BrowserWindow({ width: 1440, height: 900, show: false, webPreferences: { backgroundThrottling: false } })
  const page = window.webContents
  // A page error, said where the run is read: a check that times out on CI otherwise says nothing of why.
  page.on("console-message", (event) => { if (event.level === "error") console.error(`[page] ${event.message}`) })
  const guard = guardElectronCheck({ app, page, name: "The composer edges UI check", ms: 200_000 })
  page.debugger.attach("1.3")
  const evaluate = (code) => page.executeJavaScript(code)
  /** `code`'s answer, or `quiet` once the page has said nothing for 10 s: a busy page never answers, and said so nowhere. */
  const quiet = Symbol("quiet")
  const answer = (code) => Promise.race([evaluate(code).catch(() => false), new Promise((done) => setTimeout(done, 10_000, quiet))])
  const until = async (code, label = code) => {
    guard.at(label)
    const deadline = Date.now() + 30_000
    for (let said = await answer(code); !said || said === quiet; said = await answer(code)) {
      if (said === quiet) console.error(`The page hasn't answered for 10 s, waiting for ${label}`)
      if (Date.now() > deadline) {
        // What the page showed, said before its picture is taken, so a timeout on a machine nobody can look at says
        // what it was waiting on even when the picture doesn't come.
        const shown = await answer("JSON.stringify({ at: location.href, text: document.body?.innerText.replace(/\\s+/g, ' ').slice(0, 600), dialogs: [...document.querySelectorAll('[role=dialog]')].map((dialog) => dialog.innerText.replace(/\\s+/g, ' ').slice(0, 300)) })")
        console.error(`Timed out waiting for ${label}: ${shown === quiet ? "the page didn't answer" : shown}`)
        await writeFile(join(root, "failure.png"), (await capturedPage(page)).toPNG())
        throw new Error(`Timed out waiting for ${label}`)
      }
      await new Promise((done) => setTimeout(done, 50))
    }
  }
  const load = async (path, width, height, mobile = false) => {
    await window.loadURL("about:blank")
    await page.debugger.sendCommand("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile })
    // A phone's and an iPad's input: a finger, no hover, as their browsers report it.
    await page.debugger.sendCommand("Emulation.setTouchEmulationEnabled", mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false })
    await navigate(window, `${base}${path}`).catch((error) => {
      if (!/ERR_ABORTED|ERR_FAILED/.test(String(error))) throw error
    })
  }
  const capture = async (name) => {
    await evaluate("new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))")
    await writeFile(join(root, name), (await capturedPage(page)).toPNG())
  }
  /** Two notices, as the producers a window has: the stack, its lip behind, and its list when opened. */
  const notices = () =>
    evaluate(`import('/src/extend/notices.ts').then(({ registerNotice }) => {
      registerNotice('edges-a', () => ({ id: 'edges-a', tone: 'danger', title: 'A notice over the composer', description: 'Its edges are the box the words go in.' }), -20)
      registerNotice('edges-b', () => ({ id: 'edges-b', tone: 'info', title: 'And one behind it' }), -19)
      return true
    })`)
  const edges = (selector) =>
    evaluate(`(() => { const box = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect(); return box && box.width > 0 ? { left: Math.round(box.left * 2) / 2, right: Math.round(box.right * 2) / 2 } : null })()`)
  const lined = async (where, box, selectors) => {
    const composer = await edges(box)
    assert.ok(composer, `the composer, ${where}`)
    for (const selector of selectors) {
      const row = await edges(selector)
      assert.ok(row, `${selector}, ${where}`)
      assert.deepEqual(row, composer, `${selector} lines up with the composer, ${where}`)
    }
  }
  /**
   * New opened by `button` (an expression for it), then its place chip. A press before the list's code has settled can
   * be dropped, so New is pressed again while its address isn't `/new`, and only then. Once it's at `/new`, what it shows
   * is waited on and never pressed for again: a later press acted on a New already open, and a chip that didn't come
   * was hidden behind the presses rather than said.
   */
  const openNew = async (button, form) => {
    const opened = "location.pathname.endsWith('/new')"
    for (let tries = 0; tries < 8 && !(await evaluate(opened)); tries += 1) {
      await evaluate(`${button}?.click(); true`)
      for (let waited = 0; waited < 3_000 && !(await evaluate(opened)); waited += 100) await new Promise((done) => setTimeout(done, 100))
    }
    await until(opened, `New's address, ${form}`)
    await until("Boolean(document.querySelector('[aria-label=\"Where it runs\"]'))", `New's place chip, ${form}`)
  }
  const stack = ["[data-composer-notices] > div:last-of-type"]
  const list = "[data-notice-list]"

  for (const [name, path, width, height] of [
    ["the desk", "/?mock&app=apex", 1440, 900],
    ["a narrow desk", "/?mock&app=apex", 1100, 760],
    ["a laptop's browser", "/scripts/web-desk.html?thread=apex&theme=dark", 1280, 800],
  ]) {
    await load(path, width, height)
    await until("Boolean(document.querySelector('.composer-box'))", `the composer on ${name}`)
    await notices()
    await until("document.querySelector('[data-composer-notices]')?.dataset.composerNotices === '2'", `the notices on ${name}`)
    await lined(name, ".composer-box", stack)
    // The lip of the one behind stands inside the bar it peeks over, on both sides alike.
    const bar = await edges(stack[0])
    const lip = await edges("[data-notice-peek]")
    assert.equal(lip.left - bar.left, bar.right - lip.right, `the lip is centred on ${name}`)
    await evaluate("document.querySelector('[data-composer-notices]').dispatchEvent(new PointerEvent('pointerover', { bubbles: true })); document.querySelector('[data-composer-notices]').focus?.(); true")
    await evaluate("document.querySelector('[data-composer-notices] button')?.focus(); true")
    await until(`document.querySelector('[data-composer-notices]')?.dataset.expanded === 'true'`, `the list open on ${name}`)
    await lined(`${name}, open`, ".composer-box", [list])
    await capture(`${name.replace(/[^a-z]+/g, "-")}.png`)
    // Each band that can stand there (the goal, a side question, a review, the queue, a plan) keeps to the same edges.
    const rows = await evaluate("document.querySelectorAll('[data-composer] [data-composer-row]').length")
    assert.ok(rows >= 3, `the composer's rows, ${name}: ${rows}`)
    for (let index = 0; index < rows; index += 1) assert.deepEqual(await evaluate(`(() => { const box = document.querySelectorAll('[data-composer] [data-composer-row]')[${index}].getBoundingClientRect(); return { left: box.left, right: box.right } })()`), await edges(".composer-box"), `row ${index} lines up, ${name}`)
  }

  // One composer: a new Thread, an existing one, a pane's resting composer and a laptop's browser draw the same box,
  // the same control row and the same status line under it, measured. They once differed in frame, tone, width and
  // placeholder, and looked like two products.
  const measureComposer = (at = "[data-composer]") =>
    evaluate(`(() => {
      document.activeElement?.blur?.()
      const composer = document.querySelector(${JSON.stringify(at)})
      if (!composer) return null
      const box = composer.querySelector('.composer-box')
      const input = composer.querySelector('.composer-input')
      const controls = composer.querySelector('.composer-routing')?.parentElement
      const status = composer.querySelector('[data-composer-status]')
      const send = composer.querySelector('.composer-send')
      if (!box || !input || !controls || !status || !send) return { missing: [box, input, controls, status, send].map(Boolean) }
      const pane = composer.parentElement.getBoundingClientRect()
      const rect = (node) => node.getBoundingClientRect()
      const style = (node) => getComputedStyle(node)
      const at2 = (value) => Math.round(value * 2) / 2
      return {
        column: Math.abs(rect(box).width - (Math.min(pane.width, parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--container-content'))) - 24)) <= 1,
        centred: Math.abs((rect(box).left - pane.left) - (pane.right - rect(box).right)) <= 1,
        background: style(box).backgroundColor,
        frame: style(box).boxShadow,
        input: [style(input).paddingTop, style(input).paddingLeft, style(input).fontSize, style(input).lineHeight, at2(rect(input).height)],
        controls: [at2(rect(controls).height), style(controls).paddingLeft, style(controls).paddingRight, style(controls).paddingBottom],
        send: [at2(rect(send).width), at2(rect(send).height)],
        status: [at2(rect(status).height), at2(rect(status).top - rect(box).bottom), at2(pane.bottom - rect(status).bottom), style(status.firstElementChild).fontSize],
        placeholder: input.placeholder,
        // At rest the composer is exactly the room held for it (--composer-rest): the lazy desk's placeholder and the
        // ocean's fade are that number, so the transcript never moves when the composer arrives.
        atRest: at2(composer.getBoundingClientRect().height) === parseFloat(getComputedStyle(composer).getPropertyValue('--composer-rest')),
        // Where the work runs is the status line's, never the control row's.
        placeInControls: Boolean(controls.querySelector('[data-run-place], [data-workspace], [aria-label^="Access:"]')),
      }
    })()`)
  /**
   * The web app's composer (`web-client/composer.tsx`) read the same way: the desktop's frame from `composer-frame.tsx`
   * on every form, its controls at a finger's size under one.
   */
  const measureWebComposer = () =>
    evaluate(`(() => {
      document.activeElement?.blur?.()
      const composer = document.querySelector('form.web-composer')
      if (!composer) return null
      const box = composer.querySelector('.composer-box')
      const input = box?.querySelector('.web-composer-input')
      const controls = box?.querySelector('[data-composer-controls]')
      const status = composer.querySelector(':scope > [data-composer-status]')
      const send = controls?.querySelector('.composer-send')
      if (!box || !input || !controls || !status || !send) return { missing: [box, input, controls, status, send].map(Boolean) }
      const pane = composer.parentElement.getBoundingClientRect()
      const rect = (node) => node.getBoundingClientRect()
      const style = (node) => getComputedStyle(node)
      const at2 = (value) => Math.round(value * 2) / 2
      return {
        column: Math.abs(rect(box).width - (Math.min(pane.width, parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--container-content'))) - 24)) <= 1,
        centred: Math.abs((rect(box).left - pane.left) - (pane.right - rect(box).right)) <= 1,
        background: style(box).backgroundColor,
        frame: style(box).boxShadow,
        corners: style(box).borderRadius,
        inputFont: [style(input).fontSize, style(input).paddingTop, style(input).paddingLeft],
        controls: at2(rect(controls).height),
        send: [at2(rect(send).width), at2(rect(send).height)],
        status: [at2(rect(status).height), at2(rect(status).top - rect(box).bottom) >= 0],
        placeInControls: Boolean(controls.querySelector('[data-access], [aria-label="Where it runs"], [aria-label="Project"]')),
      }
    })()`)
  /**
   * Where a running Session's context ring stands: inside the box, the control row's end beside the send it prices,
   * never under the box on the status line. Short of room, the model chip scrolls behind its fade; the ring and the
   * send stay whole.
   */
  const measureMeter = (at = "[data-composer]:not([data-pane-reply])") =>
    evaluate(`(() => {
      const composer = document.querySelector(${JSON.stringify(at)})
      const meter = composer?.querySelector('[data-context-meter]')
      if (!meter) return null
      const box = composer.querySelector('.composer-box').getBoundingClientRect()
      const routing = composer.querySelector('.composer-routing')
      const chip = composer.querySelector('[data-model-picker]').getBoundingClientRect()
      const send = composer.querySelector('.composer-send').getBoundingClientRect()
      const ring = meter.getBoundingClientRect()
      const row = routing.getBoundingClientRect()
      return {
        box: Math.round(box.width),
        inBox: Boolean(meter.closest('.composer-box')),
        inStatus: Boolean(meter.closest('[data-composer-status]')),
        // The ring's own 32 px square, whole and inside the box.
        whole: ring.width === 32 && ring.height === 32 && ring.left >= box.left && ring.right <= box.right,
        // Beside the send, the two at the row's end, on one centre line.
        beforeSend: ring.right <= send.left && send.left - ring.right <= 8,
        centred: Math.abs((ring.top + ring.bottom) / 2 - (send.top + send.bottom) / 2) <= 0.5,
        // The model chip is never under the ring: its row ends before the ring begins.
        chipClear: row.right <= ring.left && chip.left >= row.left,
        chipWhole: chip.right <= row.right + 0.5,
        overflow: routing.dataset.overflow ?? null,
      }
    })()`)
  // The Apex scene opens on a running Session.
  await load("/?mock&app=apex", 1440, 900)
  await until("Boolean(document.querySelector('[data-composer] .composer-box [data-context-meter]'))", "the running Session's context ring in the box")
  const meter = await measureMeter()
  assert.deepEqual(
    [meter.inBox, meter.inStatus, meter.whole, meter.beforeSend, meter.centred, meter.chipClear, meter.chipWhole],
    [true, false, true, true, true, true, true],
    `the context ring is the control row's end, beside the send: ${JSON.stringify(meter)}`,
  )
  await capture("context-ring.png")
  // The narrowest composer: a centre pane at its 450 px least (`CHAT_MIN`) leaves a 426 px box, under the 440 a
  // narrow window gives. The ring and the send stay whole beside each other and the model chip keeps clear of them;
  // what doesn't fit scrolls behind the row's fade, never under the ring.
  for (const width of [440, 426]) {
    // The window narrows until the box is that wide; a box capped at the transcript's column needs more than one step.
    for (let step = 0; step < 6; step += 1) {
      const box = await evaluate("document.querySelector('[data-composer]:not([data-pane-reply]) .composer-box').getBoundingClientRect().width")
      if (Math.abs(box - width) <= 0.5) break
      const inner = await evaluate("window.innerWidth")
      await page.debugger.sendCommand("Emulation.setDeviceMetricsOverride", { width: Math.round(inner - (box - width)), height: 900, deviceScaleFactor: 2, mobile: false })
      await evaluate("new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))")
    }
    await until("Boolean(document.querySelector('[data-composer] .composer-box [data-context-meter]'))", `the context ring at a ${width} px composer`)
    const narrow = await measureMeter()
    assert.ok(Math.abs(narrow.box - width) <= 1, `a ${width} px composer: ${narrow.box}`)
    assert.deepEqual(
      [narrow.inBox, narrow.inStatus, narrow.whole, narrow.beforeSend, narrow.centred, narrow.chipClear],
      [true, false, true, true, true, true],
      `at a ${width} px composer the ring stays whole beside the send, clear of the model chip: ${JSON.stringify(narrow)}`,
    )
    await capture(`context-ring-${width}.png`)
  }
  await load("/?mock", 1440, 900)
  await until("Boolean(document.querySelector('.composer-box [data-composer-status], [data-composer] [data-composer-status]'))", "the existing Thread's composer")
  const existing = await measureComposer()
  await evaluate("import('/src/extend/commands.ts').then(({ runCommand }) => { runCommand('session.new'); return true })")
  await until("document.querySelector('[data-composer] .composer-input')?.placeholder === 'Ask anything' && Boolean(document.querySelector('.ocean-scene'))", "a new Thread")
  const fresh = await measureComposer()
  assert.ok(existing && !existing.missing, `the existing Thread's composer: ${JSON.stringify(existing)}`)
  assert.equal(existing.placeInControls, false, "the control row holds no place, branch or access")
  assert.equal(existing.column, true, "the composer keeps to the transcript's column")
  assert.equal(existing.atRest, true, "an empty composer is the room held for it")
  assert.deepEqual(fresh, existing, "a new Thread's composer is the existing Thread's")
  await capture("new-thread.png")
  // Widths differ only with the pane (a new Thread has no right rail open); each is its pane's column.
  // A pane without focus draws its Session's composer in the same boxes, so focusing it shifts nothing.
  // The busy scene opens its Thread of several Sessions on a first load; what the new Thread above kept would win.
  await evaluate("localStorage.clear(); sessionStorage.clear(); true")
  await load("/?mock&app=busy", 1680, 900)
  await until("Boolean(document.querySelector('[data-composer] .composer-input'))", "the busy Thread")
  await evaluate("import('/src/extend/commands.ts').then(({ runCommand }) => { runCommand('chat.split'); return true })")
  await until("Boolean(document.querySelector('[data-pane-reply]'))", "a resting pane's composer")
  const resting = await measureComposer("[data-pane-reply]")
  const focused = await measureComposer("[data-composer]:not([data-pane-reply])")
  assert.ok(resting && !resting.missing && focused && !focused.missing, "both panes' composers")
  for (const key of ["background", "frame", "input", "controls", "send", "status", "placeInControls"]) assert.deepEqual(resting[key], focused[key], `a resting pane's composer has the focused one's ${key}`)
  await capture("panes.png")
  await load("/scripts/web-desk.html?thread=apex&theme=dark", 1440, 900)
  await until("Boolean(document.querySelector('[data-composer] [data-composer-status]'))", "a laptop's browser's composer")
  const browser = await measureComposer()
  for (const key of ["column", "centred", "background", "frame", "input", "controls", "send", "placeInControls"]) assert.deepEqual(browser[key], existing[key], `a laptop's browser's composer has the desk's ${key}`)
  // New in a laptop's browser (`StartForm`, the web's composer): the desk's box over the desk's ocean, where it runs on
  // the status line, the desk's 32 px send.
  await load("/scripts/web-desk.html?webapp&theme=dark", 1440, 900)
  await until("Boolean([...document.querySelectorAll('button, a, [role=button]')].find(node => node.offsetParent && /^New thread/.test(node.innerText.trim())))", "the browser's rail")
  await evaluate("[...document.querySelectorAll('button, a, [role=button]')].find(node => node.offsetParent && /^New thread/.test(node.innerText.trim())).click(); true")
  await until("Boolean(document.querySelector('form.web-composer .composer-box'))", "New in a laptop's browser")
  const browserNew = await measureWebComposer()
  assert.ok(browserNew && !browserNew.missing, `New's composer in a laptop's browser: ${JSON.stringify(browserNew)}`)
  for (const key of ["column", "centred", "background", "frame", "placeInControls"]) assert.deepEqual(browserNew[key], fresh[key], `New in a laptop's browser has the desk's new Thread's ${key}`)
  assert.deepEqual([browserNew.send, browserNew.status[0]], [existing.send, existing.status[0]], "the desk's send and status line in a laptop's browser")
  assert.equal(await evaluate("document.querySelector('form.web-composer .web-composer-input').placeholder"), "Ask anything", "New says what the desk's new Thread says")
  await capture("browser-new.png")

  // New's place sheet, in a laptop's browser and on a phone, dark and light: the account's devices as the desk's picker
  // lists them (`placeList`), a Linux machine as a Mac is, each with its state; one asleep or behind on Mako listed and
  // not choosable. On the laptop, a repository typed for a machine is cloned there, then the Thread starts in it.
  const BOX = "5f0d0000-0000-4000-8000-00000000b0b0"
  for (const [form, width, height, mobile] of [["laptop", 1440, 900, false], ["phone", 390, 844, true]]) {
    for (const theme of ["dark", "light"]) {
      await load(`/scripts/web-desk.html?webapp&places&theme=${theme}`, width, height, mobile)
      // The phone's floating New, else the rail's.
      const newThread = "(document.querySelector('.web-fab[aria-label=\"New thread\"]') ?? [...document.querySelectorAll('button, a, [role=button]')].find((node) => node.getClientRects().length && /^New thread/.test(node.innerText.trim())))"
      await until(`Boolean(${newThread})`, `New, ${form}`)
      await openNew(newThread, form)
      await evaluate("document.querySelector('[aria-label=\"Where it runs\"]').click(); true")
      await until("document.querySelectorAll('[data-place-option]').length >= 5", `the places, ${form}`)
      const rows = await evaluate("[...document.querySelectorAll('[data-place-option]')].map((row) => [row.innerText.replace(/\\s+/g, ' ').trim(), !row.disabled])")
      const said = (name) => rows.find(([text]) => text.startsWith(`${name} `))
      assert.deepEqual(said("build-box"), ["build-box Online", true], `a Linux machine that's on is a place, ${form}`)
      // Each that can't says why and what brings it back: off without a word, asleep as it said going, behind on Mako.
      assert.match(said("gpu-rig")[0], /^gpu-rig Off since .+ Wake gpu-rig or check its network; Mako reconnects by itself\.$/)
      assert.equal(said("gpu-rig")[1], false, "a quiet machine isn't chosen")
      assert.match(said("Den")[0], /^Den Asleep since .+ Wake Den: press a key or open its lid\. Mako reconnects by itself\.$/)
      assert.deepEqual(said("nas"), ["nas Needs Mako's update Update it from a Mac: Settings › Devices › Add a machine, over SSH to nas, sets it up again from that Mac's Mako. In a container, start it from the newer image.", false], "no browser sets a machine up: how a Mac does")
      assert.deepEqual(said("Attic"), ["Attic Needs Mako's update", false], `a Mac behind on Mako, ${form} ${theme}`)
      assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-place-action]')].map((node) => node.innerText.trim())"), ["Update Attic"], "a Mac on its link is asked to update itself")
      assert.ok(rows.findIndex(([text]) => text.startsWith("nas ")) > rows.findIndex(([text]) => text.startsWith("build-box ")), "those that can start first")
      // Photographed once the sheets have come in.
      await until("document.getAnimations().every((animation) => animation.playState !== 'running' || animation.effect?.getComputedTiming().iterations === Infinity)", `the sheets settled, ${form}`)
      await new Promise((done) => setTimeout(done, 400))
      await capture(`web-places-${form}-${theme}.png`)
    }
  }
  // Update Attic, on the phone: asked over the account, the row says it installs once Attic's turns end, then Attic is on
  // this build's Mako and can take the Thread.
  const ATTIC = "5f0d0000-0000-4000-8000-00000000f0f0"
  await evaluate(`document.querySelector('[data-place-action="${ATTIC}"]').click(); true`)
  await until(`/^Attic Updating… it installs once Attic's turns end/.test(document.querySelector('[data-place-option="${ATTIC}"]')?.innerText.replace(/\\s+/g, ' ') ?? '')`, "Attic updating")
  assert.deepEqual(await evaluate("window.__webDeviceCalls.filter((call) => call.channel === 'place-update').map((call) => call.runtime)"), [`d-${ATTIC}`])
  assert.equal(await evaluate(`Boolean(document.querySelector('[data-place-action="${ATTIC}"]'))`), false, "no second press while it goes")
  await capture("web-places-updating-phone-light.png")
  await until(`document.querySelector('[data-place-option="${ATTIC}"]')?.innerText.replace(/\\s+/g, ' ').trim() === 'Attic Online' && !document.querySelector('[data-place-option="${ATTIC}"]').disabled`, "Attic updated, online", 40_000)
  await evaluate(`document.querySelector('[data-place-option="${BOX}"]').click(); true`)
  await until("document.querySelector('[aria-label=\"Where it runs\"]')?.innerText.trim() === 'build-box'", "build-box chosen on the phone")
  await load("/scripts/web-desk.html?webapp&places&theme=dark", 1440, 900)
  const laptopNew = "[...document.querySelectorAll('button, a, [role=button]')].find((node) => node.getClientRects().length && /^New thread/.test(node.innerText.trim()))"
  await until(`Boolean(${laptopNew})`, "New in a laptop's browser, again")
  await openNew(laptopNew, "laptop, again")
  await evaluate("document.querySelector('[aria-label=\"Where it runs\"]').click(); true")
  await until(`Boolean(document.querySelector('[data-place-option="${BOX}"]'))`, "build-box listed")
  await evaluate(`document.querySelector('[data-place-option="${BOX}"]').click(); true`)
  await until("document.querySelector('[aria-label=\"Where it runs\"]')?.innerText.trim() === 'build-box'", "build-box chosen")
  await evaluate("document.querySelector('[aria-label=\"Project\"]').click(); true")
  await until("Boolean(document.querySelector('[aria-label=\"Another GitHub repository\"]'))", "a repository to name for the machine")
  await evaluate("document.querySelector('[aria-label=\"Another GitHub repository\"]').focus(); true")
  await page.insertText("acme/api")
  await evaluate("document.querySelector('[aria-label=\"Another GitHub repository\"]').form.requestSubmit(); true")
  await until("document.querySelector('[aria-label=\"Project\"]')?.innerText.trim() === 'acme/api'", "the repository chosen")
  // Codex, installed on build-box and not signed in there: signed in on build-box from this browser, its page a link here
  // and the code it shows sent to build-box, then Codex is read again there and offered.
  await evaluate("document.querySelector('[aria-label=\"Harness and model\"]').click(); true")
  const codexTab = "[...document.querySelectorAll('[role=tab]')].find((tab) => tab.innerText.trim() === 'Codex')"
  await until(`Boolean(${codexTab}) && !${codexTab}.disabled`, "Codex's tab, which build-box signs in")
  await evaluate(`${codexTab}.click(); true`)
  await until("Boolean(document.querySelector('[data-device-sign-in-offer=\"codex\"]'))", "Sign in on build-box offered")
  assert.match(await evaluate("document.querySelector('[data-device-sign-in-offer]').innerText.trim()"), /^Sign in on build-box$/)
  await evaluate("document.querySelector('[data-device-sign-in-offer]').click(); true")
  await until("document.querySelector('[data-device-sign-in]')?.dataset.deviceSignIn === 'waiting'", "the sign-in under way on build-box")
  assert.equal(await evaluate("document.querySelector('[data-device-sign-in-page]').href"), "https://auth.example.com/device")
  // The earlier sheets' exits settled before the picture, never an endless one (a spinner, a skeleton). Only what's
  // running is waited on: a paused animation never finishes, and under reduced motion the page pauses its sweeps
  // (`visible-animation.ts`), which held this wait until the check's time ran out on the Mac runner.
  await until("document.getAnimations().every((animation) => animation.playState !== 'running' || animation.effect?.getComputedTiming().iterations === Infinity)", "the sheets settled before the sign-in's picture")
  await capture("web-places-sign-in.png")
  await evaluate("import('/src/web-client/theme.ts').then(({ applyTheme }) => (applyTheme('light'), true))")
  await capture("web-places-sign-in-light.png")
  await evaluate("import('/src/web-client/theme.ts').then(({ applyTheme }) => (applyTheme('dark'), true))")
  await evaluate("document.querySelector('[data-device-sign-in-paste]').focus(); true")
  await page.insertText("ABCD-1234")
  await evaluate("document.querySelector('[data-device-sign-in-paste]').form.requestSubmit(); true")
  await until("!document.querySelector('[data-device-sign-in]') && !document.querySelector('[data-device-sign-in-offer]')", "Codex signed in on build-box")
  const signInCalls = await evaluate("window.__webDeviceCalls.filter((call) => call.channel === 'place-sign-in').map((call) => call.args[0])")
  assert.deepEqual(signInCalls, [{ action: "start", harness: "codex" }, { action: "code", id: "box-codex", code: "ABCD-1234" }], "begun on build-box, the code sent there")
  await evaluate("window.__webDeviceCalls.length = 0; true")
  await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
  await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
  await until("!document.querySelector('[role=tablist][aria-label=\"Harness\"]')", "the sheet closed")
  await evaluate("document.querySelector('form.web-composer .web-composer-input').focus(); true")
  await page.insertText("Fix the flaky upload")
  await until("!document.querySelector('form.web-composer .composer-send')?.disabled", "ready to start on build-box")
  await capture("web-places-start.png")
  await evaluate("document.querySelector('form.web-composer .composer-send').click(); true")
  await until("(window.__webDeviceCalls ?? []).length === 2", "the checkout, then the start, sent to build-box")
  const sent = await evaluate("window.__webDeviceCalls")
  assert.deepEqual(sent.map((call) => [call.channel, call.runtime]), [["place-checkout", `d-${BOX}`], ["live-start", `d-${BOX}`]], "build-box's checkout first, then the start, both on build-box")
  assert.deepEqual(sent[0].args, [{ remote: "https://github.com/acme/api" }])
  assert.equal(sent[1].args[1], "/home/ada/projects/api", "the Thread starts in the folder build-box answered")

  // The phone's dock: what it draws over the box lines up with it too.
  await load("/scripts/phone-apex.html?app=apex&fins=limit", 390, 844, true)
  await until("Boolean(document.querySelector('[data-thread][data-apex-row]'))", "the phone's list")
  await evaluate("document.querySelector('[data-thread][data-apex-row]').click(); true")
  await until("Boolean(document.querySelector('.composer-box, .web-dock textarea'))", "the phone's composer")
  await until("Boolean(document.querySelector('.web-composer-field'))", "the phone's field")
  // The phone's composer is the desk's box: the same frame, tones, corners, field and status line under it. What a
  // finger changes is deliberate: a 36 px send reaching 44, a 44 px control row and a 44 px status line.
  const phone = await measureWebComposer()
  assert.ok(phone && !phone.missing, `the phone's composer: ${JSON.stringify(phone)}`)
  for (const key of ["column", "centred", "background", "frame", "placeInControls"]) assert.deepEqual(phone[key], existing[key], `the phone's composer has the desk's ${key}`)
  assert.equal(phone.corners, "0px", "the phone's composer is square")
  assert.deepEqual(phone.inputFont, ["16px", existing.input[0], existing.input[1]], "the phone's field is the desk's prose size and inset")
  assert.deepEqual([phone.send, phone.controls >= 44, phone.status], [[36, 36], true, [44, true]], `a finger's sizes: ${JSON.stringify(phone)}`)
  const conversation = await evaluate("document.querySelector('[data-conversation]').dataset.conversation")
  await evaluate(`import('/src/web-client/outbox.ts').then(({ keepUnsent }) => { keepUnsent({ id: crypto.randomUUID(), conversation: ${JSON.stringify(conversation)}, text: 'Not sent yet', attachments: [] }); return true })`)
  await until("Boolean(document.querySelector('.web-unsent'))", "the phone's unsent message")
  await lined("on the phone", ".web-composer-field", [".web-unsent"])
  // What's seldom on screen, drawn into the dock as it would be: an ask's card, and the queue's and the tray's rows.
  await evaluate(`(() => {
    const dock = document.querySelector('.web-dock')
    const queue = dock.querySelector('[data-dock-queue]')
    queue.insertAdjacentHTML('beforeend', '<div data-probe=queue style="height:4px"></div>')
    dock.insertAdjacentHTML('afterbegin', '<div class="web-ask" data-probe=ask style="height:4px"></div><div class="rv-tray"><div data-probe=tray style="height:4px;width:100%"></div></div>')
    return true
  })()`)
  await lined("on the phone", ".web-composer-field", ["[data-probe=queue]", "[data-probe=ask]", "[data-probe=tray]"])
  await capture("phone.png")
  await load("/scripts/phone-apex.html?app=apex&fins=limit", 820, 1180, true)
  await until("Boolean(document.querySelector('[data-thread][data-apex-row]'))", "the iPad's list")
  await evaluate("document.querySelector('[data-thread][data-apex-row]').click(); true")
  await until("Boolean(document.querySelector('.web-composer-field'))", "the iPad's field")
  const ipad = await measureWebComposer()
  assert.ok(ipad && !ipad.missing, `the iPad's composer: ${JSON.stringify(ipad)}`)
  for (const key of ["column", "centred", "background", "frame", "placeInControls"]) assert.deepEqual(ipad[key], existing[key], `the iPad's composer has the desk's ${key}`)
  assert.deepEqual([ipad.send, ipad.status], [[36, 36], [44, true]], "the iPad's composer at a finger's sizes")
  await evaluate(`(() => {
    const dock = document.querySelector('.web-dock')
    dock.querySelector('[data-dock-queue]').insertAdjacentHTML('beforeend', '<div data-probe=queue style="height:4px"></div>')
    dock.insertAdjacentHTML('afterbegin', '<div class="web-ask" data-probe=ask style="height:4px"></div>')
    return true
  })()`)
  await lined("on an iPad", ".web-composer-field", ["[data-probe=queue]", "[data-probe=ask]"])

  guard.done()
  console.log("Composer edges: every notice lines up with the box, on the desk, in the browser, on the phone and on an iPad; one composer in a new Thread, an existing one, a resting pane, the browser, its New, a phone and an iPad")
  app.exit(0)
}
