import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, realpath, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { testScratch } from "./lib/test-scratch.mjs"
import { PAGE_SLOWDOWN, atSize, capturedPage, navigate, pageIdle, press, withMotion } from "./lib/test-window.mjs"

/**
 * Opening a Thread on a phone, by trusted touch at an iPhone's size on the phone's live Session
 * (`src/dev/phone-open-check.tsx`), dark and light, in a transcript of 40 turns and in a windowed one of 260, on a Mac
 * and on a machine of the person's own; and opening an Apex from the phone's list through its Thread's screen
 * (`src/dev/phone-apex-check.tsx`), on a Mac and on a machine, and with its Mac off, from the account's list:
 *
 * - From the tap, its newest turn is painted at the end: at once from what the page holds, and as soon as its owner
 *   answers when the page let it go (as a reload does), counted in frames and the page's own work, not the wall clock.
 * - No frame from the tap shows an empty body: until its turns are painted, the transcript's loader stands in their
 *   place, cold (its code not read, its turns not held) and warm.
 * - Once painted, no turn on screen moves for 1.5 s: not the thread's entrance, nor the windowed rows' measurements.
 * - The probe's Thread-open reading says a held open was painted from what was kept, before its owner answered.
 *
 * Screenshots go to the printed directory, or to the directory given as the first argument; `--port` serves the page
 * on that port (default: any free one).
 */
if (process.versions.electron) {
  const { app } = await import("electron")
  void checkOpen().then(() => app.exit(0)).catch((error) => {
    console.error(error)
    app.exit(1)
  })
} else {
  const { createServer } = await import("vite")
  const args = process.argv.slice(2)
  const portAt = args.indexOf("--port")
  const port = portAt === -1 ? 0 : Number(args.splice(portAt, 2)[1])
  const root = testScratch("mako-phone-open-ui-")
  const evidence = args[0] ? resolve(args[0]) : root
  await mkdir(evidence, { recursive: true })
  const server = await createServer({ cacheDir: join(root, "cache"), server: { fs: { allow: [resolve("."), await realpath("node_modules/@fontsource-variable/geist/files")] }, host: "127.0.0.1", port, strictPort: port !== 0, hmr: false } })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-phone-open-check", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_OPEN_ROOT: root, MAKO_OPEN_EVIDENCE: evidence, MAKO_OPEN_URL: server.resolvedUrls.local[0] }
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

/** The phone's Apex scene's Thread (`mock-apex-thread.ts`). */
const APEX_THREAD = "1ead1ead-0000-4000-8000-000000001ead"
/**
 * The owner's answer to a read, in ms (`?answer=`): what the page waits for when it holds nothing. A held open paints
 * from what's kept before it comes, so it's late enough that a busy runner's paint of a held Thread still lands first:
 * at 300 a Mac shard painted one from what was kept at 356 ms (2026-12-09), while an open that waited on its owner
 * would still be later than this. On a slowed page (`MAKO_UI_CPU_THROTTLE`) it comes that many times later, as the work
 * budgets are that many times larger.
 */
const ANSWER_MS = 1_000 * PAGE_SLOWDOWN
/** The newest answer's last words, which only its turn holds. */
const NEWEST = "That is the whole of the retry fix."
/** The Apex's newest words, in the phone's Apex scene (`mock-apex-thread.ts`). */
const APEX_NEWEST = "Reading the digest."

/**
 * From the next tap, every frame: when the newest turn's last words are on screen with the transcript at its end
 * (`newestMs`, and in frames from the tap, `newestFrames`; `atEnd` false: on screen, as an Apex's newest turn sits above
 * its Shiver card), then for 1.5 s how far any turn on screen moved from where it was first painted (`moved`). And each
 * frame once the Thread's screen is up, until then: whether its body showed neither a turn nor the loader (`empty`).
 * A read from its owner is counted in frames too: from the tap to the first ask (`askedFrame`), and to the newest turn
 * painted from the later of its owner's answer and its transcript's mounting (`afterAnswer`): a cold open's
 * transcript waits for its code, which is the dev server's and the network's time, not the page's.
 */
const RECORD = (newest = NEWEST, atEnd = true) => `(() => {
  const log = window.__open = { moved: 0, tapped: false, empty: 0, frames: 0 }
  const bridge = window.mako
  const read = bridge.liveSnapshot
  bridge.liveSnapshot = (id) => {
    log.askedFrame ??= log.frames
    return read.call(bridge, id).finally(() => {
      if (log.newestMs === undefined) log.answeredFrame = log.frames
    })
  }
  const finish = () => {
    bridge.liveSnapshot = read
    log.done = true
  }
  // From the finger's lift: the list's rows open on it (\`tapOnLift\`), and no click follows.
  const tap = () => {
    if (log.tapped) return
    removeEventListener('click', tap, true)
    removeEventListener('touchend', tap, true)
    log.tapped = true
    const began = performance.now()
    let seen
    const rows = new Map()
    const frame = () => {
      const now = performance.now()
      log.frames += 1
      const screen = document.querySelector('[data-thread-screen]') ?? document.querySelector('[data-conversation]')
      if (seen === undefined && screen && !screen.querySelector('[aria-busy], [data-exchange]')) {
        log.empty += 1
        log.emptyAt ??= Math.round(now - began)
      }
      const scroller = document.querySelector('[data-transcript-viewport]')
      if (scroller) log.mountedFrame ??= log.frames
      if (scroller) {
        const top = scroller.getBoundingClientRect().top
        const fromEnd = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight
        const shown = ${atEnd} ? fromEnd <= 2 && scroller.textContent.includes(${JSON.stringify(newest)}) : [...scroller.querySelectorAll('[data-exchange]')].some((row) => {
          const box = row.getBoundingClientRect()
          return box.bottom > top && box.top < top + scroller.clientHeight && row.textContent.includes(${JSON.stringify(newest)})
        })
        if (seen === undefined && shown) {
          seen = now
          log.newestMs = Math.round(now - began)
          log.newestFrames = log.frames
          if (log.answeredFrame !== undefined) log.afterAnswer = log.frames - Math.max(log.answeredFrame, log.mountedFrame)
        }
        if (seen !== undefined) {
          for (const row of scroller.querySelectorAll('[data-exchange]')) {
            const box = row.getBoundingClientRect()
            if (box.bottom <= top || box.top >= top + scroller.clientHeight) continue
            if (!rows.has(row)) rows.set(row, box.top - top)
            const moved = Math.abs(box.top - top - rows.get(row))
            if (moved > log.moved) Object.assign(log, { moved, movedAt: Math.round(now - seen) })
          }
          if (now - seen > 1500) return finish()
        }
      }
      if (now - began < 8000) requestAnimationFrame(frame)
      else finish()
    }
    requestAnimationFrame(frame)
  }
  addEventListener('click', tap, true)
  addEventListener('touchend', tap, true)
  return true
})()`

/**
 * `MAKO_UI_SMOKE`: the core of it alone, for CI's smoke set (`ci-suites.mjs --smoke`): a Thread of 40 turns opened from
 * the phone's list by a tap, four times, held and read, each painting its newest turn with no blank frame.
 */
const SMOKE = process.env.MAKO_UI_SMOKE === "1"

async function checkOpen() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_OPEN_ROOT
  const evidence = process.env.MAKO_OPEN_EVIDENCE
  app.setPath("userData", join(root, "profile"))
  withMotion(app)
  await app.whenReady()
  const watchdog = setTimeout(() => app.exit(1), 180_000)
  const window = new BrowserWindow({ width: 393, height: 852, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  atSize(window, 393, 852)
  const page = window.webContents
  page.debugger.attach("1.3")
  page.on("console-message", (details) => {
    if (details.level === "error" && !/flushSync was called from inside a lifecycle method/.test(details.message)) console.error(`[ui] ${details.message}`)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const send = (method, params) => page.debugger.sendCommand(method, params)
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const capture = async (name) => writeFile(join(evidence, name), (await capturedPage(page)).toPNG())
  const until = async (code, label = code, ms = 10_000) => {
    const deadline = Date.now() + ms
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) {
        await capture("failure.png")
        throw new Error(`Timed out: ${label}`)
      }
      await wait(30)
    }
  }
  /** A finger's tap on `selector`, failing if it moved between aim and tap (`press` in `lib/test-window.mjs`). */
  const tap = (selector) => press(page, selector, { touch: true })
  /** The page's main thread's CPU time, in ms: what it worked, not what the runner let pass. */
  const threadTime = async () => (await send("Performance.getMetrics")).metrics.find((metric) => metric.name === "ThreadTime").value * 1000
  /** Opens the Thread by a tap on `row` and records it; then back to where it can be opened again. */
  const open = async (label, row = "[data-open-thread]", newest = NEWEST, atEnd = true) => {
    await until(`Boolean(document.querySelector(${JSON.stringify(row)}))`, "the Thread's row")
    await evaluate(RECORD(newest, atEnd))
    const began = await threadTime()
    await tap(row)
    await until("window.__open.newestMs !== undefined || window.__open.done === true", `${label}: the newest turn painted`)
    const workMs = Math.round(await threadTime() - began)
    await until("window.__open.done === true", `${label}: the open recorded`)
    const opened = { ...(await evaluate("window.__open")), workMs }
    assert.ok(opened.tapped, `${label}: the tap opened the Thread`)
    assert.equal(opened.empty, 0, `${label}: ${opened.empty} frames showed its screen with an empty body, from ${opened.emptyAt} ms after the tap`)
    return opened
  }
  const close = () => evaluate("window.openCheck.close(), true")
  /**
   * An open is judged by what the page did, counted, not by the wall clock, which a shared runner stops for seconds at
   * a time (a cold open painted at 2,745 ms between twelve at 409–515 ms, its page doing nothing slower): held, its
   * newest turn is painted in the first frames after the tap; read from its owner, the read is asked within the first
   * frames, whether or not the transcript's code is here (`useOpenConversation`), and the newest turn painted in the
   * frame after the answer, or after the transcript mounts if its code comes later: on a loaded runner a cold Apex's
   * code came 42 frames after the tap (#2077's run). Either way the main thread works at most what the
   * wall-clock budgets allowed it besides the owner's answer: 400 ms held, 700 ms read.
   */
  const judge = (label, opened, held) => {
    assert.notEqual(opened.newestMs, undefined, `${label}: the newest turn was never painted at the end`)
    const said = `${label}: the newest turn was painted at frame ${opened.newestFrames} (${opened.newestMs} ms), after ${opened.workMs} ms of the page's work`
    if (held) assert.ok(opened.newestFrames <= 2, `${said}; held, it's painted in the first frames after the tap`)
    else {
      assert.ok(opened.askedFrame <= 10, `${said}; its owner was asked only at frame ${opened.askedFrame}`)
      assert.ok(opened.afterAnswer !== undefined && opened.afterAnswer <= 2, `${said}, ${opened.afterAnswer} frames after its owner answered (frame ${opened.answeredFrame}) and its transcript mounted (frame ${opened.mountedFrame})`)
    }
    // Slowed (the smoke set's `suites-slow`), what's judged is the order of frames above: a first open's work there
    // took 4,055 ms on a runner against 2,800 for four times 700 (CI, 2026-12-08): slowed, a page's work doesn't scale
    // by the factor. Its budget is held unslowed, in every shard that runs the whole suite.
    const budget = held ? 400 : 700
    if (PAGE_SLOWDOWN === 1) assert.ok(opened.workMs <= budget, `${said}, at most ${budget}`)
  }

  await window.loadURL("about:blank")
  await send("Emulation.setDeviceMetricsOverride", { width: 393, height: 852, deviceScaleFactor: 3, mobile: true })
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 })
  await send("Performance.enable")
  try {
    for (const [theme, place] of SMOKE ? [["dark", "mac"]] : [["dark", "mac"], ["light", "mac"], ["dark", "machine"]])
      for (const turns of SMOKE ? [40] : [40, 260]) {
        const where = `${turns} turns, ${theme}${place === "machine" ? ", on a machine" : ""}`
        await navigate(window, `${new URL("scripts/phone-open.html", process.env.MAKO_OPEN_URL).href}?theme=${theme}&turns=${turns}&answer=${ANSWER_MS}${place === "machine" ? "&machine" : ""}`)
        await until("Boolean(document.querySelector('[data-open-thread]'))", "the fixture")
        await evaluate("document.fonts.ready.then(() => true)")
        if (theme === "dark" && place === "mac" && turns === 40) {
          const returns = await evaluate(`(async () => {
            const {watchReturns} = await import("/src/web-client/resume.ts")
            const events = []
            const stop = watchReturns({hidden: () => events.push("hidden"), returned: kind => events.push(kind)})
            for (const persisted of [false, false, true]) {
              dispatchEvent(new PageTransitionEvent("pagehide"))
              dispatchEvent(new PageTransitionEvent("pagehide"))
              dispatchEvent(new PageTransitionEvent("pageshow", {persisted}))
              dispatchEvent(new Event("focus"))
            }
            stop()
            return events
          })()`)
          assert.deepEqual(returns, ["hidden", "probe", "hidden", "probe", "hidden", "long"], "each switch unparked the list once, even within a second")
          const pages = await evaluate(`(async () => {
            const {keepPage, keptPage, forgetPages} = await import("/src/web-client/kept-pages.ts")
            const save = (account, id, revision) => keepPage(account, {session: {id}, revision}, "studio")
            const read = async (account, id, owner = "studio") => (await keptPage(account, id, owner))?.revision ?? null
            await save("other", "0", 9)
            for (let i = 0; i < 9; i++) await save("here", String(i), 1)
            await save("here", "8", 2)
            const result = [await read("here", "0"), await read("here", "8"), await read("here", "8", "laptop"), await read("other", "8")]
            await forgetPages("here")
            return [...result, await read("here", "8"), await read("other", "0")]
          })()`)
          assert.deepEqual(pages, [null, 2, null, null, null, 9], "only the newest eight, isolated by account and device, cleared on sign-out")
        }
        const said = []
        for (const [label, held] of [["first", false], ["again", true], ["after letting it go", false], ["once more", true]]) {
          // Let go once the read the last open asked of its owner is answered: while one is out, nothing is let go
          // (`unloadLive`), and slowed, the answer outlasts that open (`suites-slow`, 2026-12-08).
          if (label === "after letting it go") await until("window.openCheck.forget()", `${where}: the transcript let go`)
          const opened = await open(`${where}, ${label}`)
          judge(`${where}, ${label}`, opened, held)
          assert.ok(opened.moved < 0.5, `${where}, ${label}: once painted, a turn on screen moved ${opened.moved.toFixed(1)} px, ${opened.movedAt} ms after`)
          said.push(`${label} ${opened.newestMs} ms${held ? " (held)" : `, asked at frame ${opened.askedFrame}, mounted at ${opened.mountedFrame}`}, ${opened.workMs} worked`)
          if (label === "again" && turns === 40 && place === "mac") await capture(`opened-iphone-${theme}.png`)
          if (label === "again" && turns === 260 && place === "mac") await capture(`opened-windowed-iphone-${theme}.png`)
          await close()
        }
        const readings = await evaluate("window.openCheck.readings()")
        const kept = readings.filter((reading) => reading.from === "kept")
        assert.ok(kept.length >= 1 && kept.every((reading) => reading.newestMs < ANSWER_MS), `${where}: the probe read a held open as painted from what was kept before its owner answered: ${JSON.stringify(readings)}`)
        console.log(`Opening, ${where}: newest painted ${said.join(", ")}; no frame with an empty body, nothing moved after`)
      }
    if (SMOKE) return
    // Open a burst from the end, then let new text arrive during the transition. The failure stays visible.
    const viewport = "document.querySelector('[data-transcript-viewport]')"
    const distance = `(() => {const v = ${viewport}; return v.scrollHeight - v.clientHeight - v.scrollTop})()`
    const wheel = (deltaY) => send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 188, y: 368, deltaX: 0, deltaY })
    const fold = "[data-fold-line]"
    const heading = "document.querySelector('[data-fold-line]')"
    const top = heading + ".getBoundingClientRect().top"
    const settled = async () => {
      await pageIdle(page)
      await evaluate("Promise.allSettled((document.querySelector('[data-turn-fold] > [data-collapse]')?.getAnimations() ?? []).map(a => a.finished)).then(() => true)")
      await pageIdle(page)
    }
    const checkFold = async (style) => {
      await until(heading + "?.innerText.includes('47 Fins')", "47 reports behind one heading")
      await settled()
      assert.equal(await evaluate("!!document.querySelector('[data-chat-style=console]')"), style === "console")
      assert.ok(await evaluate(viewport + ".innerText.includes('The retry test failed')"), "a failure stays outside the fold")
      if (style === "phone") assert.ok(await evaluate(heading + ".offsetHeight >= 44"))
      const start = await evaluate(top)
      const toggle = async (keyboard) => {
        if (keyboard) {
          await evaluate(heading + ".focus()")
          await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" })
          await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 })
        } else await press(page, fold, { touch: style === "phone" })
      }
      for (const keyboard of [false, true]) {
        await toggle(keyboard)
        await until(heading + ".getAttribute('aria-expanded') === 'true'", "open reports")
        await evaluate("openCheck.update()")
        await until(viewport + ".innerText.includes('Update " + (keyboard ? 3 : 2) + "')", "the update arrived")
        await settled()
        const opened = await evaluate(top)
        if (!keyboard) await capture(style + "-reports.png")
        if (!keyboard && style === "phone") {
          const report = "document.querySelector('[data-fin-report=done]')"
          const words = report + ".querySelector('[data-fin-report-line]')"
          assert.ok(await evaluate(words + ".innerText.endsWith('The retry budget held overnight.')"))
          assert.equal(await evaluate(words + ".scrollHeight"), await evaluate(words + ".offsetHeight"), "one tap reveals every line")
        }
        assert.ok(Math.abs(opened - start) < 1, style + " opening keeps the heading on screen")
        await toggle(keyboard)
        await until(heading + ".getAttribute('aria-expanded') === 'false'", "closed reports")
        await settled()
        assert.ok(Math.abs(await evaluate(top) - start) < 1, style + " closing keeps the heading on screen")
      }
      await toggle(false)
      await settled()
      await wheel(420)
      await until(top + " < -100", "the reader can scroll away")
      await pageIdle(page)
      const moved = await evaluate(top)
      await evaluate("openCheck.update()")
      await settled()
      assert.ok(Math.abs(await evaluate(top) - moved) < 1, "updates respect the reader's scroll")
      const jump = style === "phone" ? ".web-jump[data-shown]" : "[data-transcript-jump]:not([inert]) button"
      await until(`!!document.querySelector('${jump}')`, "jump to newest")
      await press(page, jump, { touch: style === "phone" })
      await until(distance + " <= 1", "back at the end")
      await evaluate("openCheck.update()")
      await until(viewport + ".innerText.includes('Update 5')", "a new update arrived")
      await settled()
      assert.ok(await evaluate(distance) <= 1, "follow the end again")
      if (style === "phone") {
        await toggle(false)
        await until(heading + ".getAttribute('aria-expanded') === 'false'", "close before searching")
        // Other reports repeat the same sentences. Search for the unique ending of the first.
        const tail = "The retry budget held overnight."
        await evaluate(`(() => {
          const root = ${viewport}
          root.focus({ preventScroll: true })
          const mac = navigator.platform.toLowerCase().includes("mac")
          root.dispatchEvent(new KeyboardEvent("keydown", { key: "f", metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true }))
        })()`)
        await until("document.activeElement.matches('[data-transcript-find] input')", "the transcript Find field")
        await send("Input.insertText", { text: tail })
        await until(`(() => {
          const range = [...(CSS.highlights.get("mako-find-current") ?? [])][0]
          const line = range?.startContainer.parentElement.closest("[data-fin-report-line]")
          if (!line) return false
          const hit = range.getBoundingClientRect()
          const box = line.getBoundingClientRect()
          const screen = ${viewport}.getBoundingClientRect()
          return hit.height > 0 && hit.top >= box.top && hit.bottom <= box.bottom && hit.top >= screen.top && hit.bottom <= screen.bottom
        })()`, "Find reveals a match beyond the two-line preview")
        await evaluate("document.querySelector('[data-transcript-find] [aria-label=\"Close find\"]').click()")
        await until(heading + ".getAttribute('aria-expanded') === 'true'", "the revealed match stays open")
      }
    }
    await send("Emulation.setDeviceMetricsOverride", { width: 900, height: 760, deviceScaleFactor: 1, mobile: false })
    await send("Emulation.setTouchEmulationEnabled", { enabled: false })
    for (const style of ["reader", "console"]) {
      await navigate(window, new URL("scripts/phone-open.html?burst=" + style, process.env.MAKO_OPEN_URL).href)
      await checkFold(style)
    }
    await send("Emulation.setDeviceMetricsOverride", { width: 393, height: 852, deviceScaleFactor: 3, mobile: true })
    await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 })
    await navigate(window, new URL("scripts/phone-open.html?navigation&turns=260&answer=1000", process.env.MAKO_OPEN_URL).href)
    // Browser history returns to a visit. Even an identical URL pushed again is a different visit.
    const first = '[data-thread="00000000-0000-4000-8000-0000000000b2"]'
    const newest = viewport + "?.innerText.includes('whole of the retry')"
    await until(`document.querySelector('${first}') !== null`, "list", 30_000)
    await tap(first)
    await until(newest, "newest")
    await pageIdle(page)
    await evaluate("document.querySelector('textarea').focus()")
    await page.insertText("A draft")
    await evaluate("document.querySelector('textarea').blur()")
    await pageIdle(page)
    await wheel(-900)
    await until(viewport + ".hasAttribute('data-reading-anchor') && !" + viewport + ".hasAttribute('data-input-settling')", "reading")
    await pageIdle(page)
    const before = await evaluate(distance)
    assert.ok(before > 800)
    const restored = async () => {
      await until(newest, "return to the long Thread")
      await pageIdle(page)
      assert.ok(Math.abs(await evaluate(distance) - before) < 1, "the same reading position")
      assert.equal(await evaluate("document.querySelector('textarea').value"), "A draft")
    }
    for (let index = 0; index < 4; index++) {
      await evaluate("history.back()")
      await until("!document.querySelector('[data-thread-screen]')", "the list again")
      await evaluate("history.forward()")
      await restored()
    }
    await evaluate("openCheck.visit(true)")
    await until(viewport + "?.innerText.includes('Review complete')", "the burst")
    await checkFold("phone")
    for (const [type, x] of [["touchStart", 5], ["touchMove", 70], ["touchMove", 250], ["touchEnd"]]) {
      await send("Input.dispatchTouchEvent", { type, touchPoints: x ? [{ x, y: 300 }] : [] })
    }
    await restored()
    await evaluate("openCheck.visit(false)")
    await pageIdle(page)
    assert.ok(await evaluate(distance) <= 1, "a new link to the same Thread starts at the end")
    await evaluate("history.back()")
    await restored()
    // Unlike one large digest, real coordination arrives in separate wakes, steers and joined requests.
    for (const look of ["reader", "console"]) {
      const url = new URL("scripts/phone-open.html?navigation&turns=40&answer=1&finMessages=" + look, process.env.MAKO_OPEN_URL).href
      for (const visit of ["initial", "reload"]) {
        await navigate(window, url)
        await until("typeof window.openCheck?.visit === 'function'", "the phone fixture")
        await evaluate("openCheck.visit(true)")
        await until(viewport + "?.innerText.includes('Both attempts returned receipt 42.')", "the actual answer")
        const notes = viewport + ".querySelectorAll('[data-phone-fin-fold]')"
        // Offscreen turns can skip layout. Inspect the unopened DOM without relying on innerText
        // to include skipped turns or reveal the contents of a closed disclosure.
        await until(notes + ".length === 6", "the earlier messages and the newest singleton")
        const visible = await evaluate(`(() => {
          const copy = ${viewport}.cloneNode(true)
          for (const closed of copy.querySelectorAll("details:not([open])")) closed.remove()
          return copy.textContent
        })()`)
        for (const words of ["Can a retry charge", "No. The payment provider", "Show me the evidence.", "Open trace", "The audit export failed.", "Should I keep the rollout paused?"])
          assert.ok(visible.includes(words), look + " " + visit + " keeps " + words)
        for (const words of ["duplicate charge test", "stale state", "Checking.", "retry queue drained", "Compare both traces", "lease renewal overlaps", "No jobs remain"])
          assert.ok(!visible.includes(words), look + " " + visit + " folds " + words)
        assert.equal(await evaluate("!!document.querySelector('[data-chat-style=console]')"), false, "phone uses compact Reader for either preference")
        assert.equal(await evaluate("[..." + notes + "].some(node => node.open)"), false)
        const group = notes + "[0]"
        assert.ok(await evaluate(group + ".querySelector('summary').textContent.includes('3 Fin messages')"))
        await evaluate(group + ".scrollIntoView({ block: 'center' })")
        await pageIdle(page)
        await evaluate(group + ".querySelector('summary').click()")
        await until(group + ".innerText.includes('Logs matched')", "one tap reveals the separate summaries")
        await evaluate("openCheck.update()")
        await until(viewport + ".textContent.includes('Update 2')", "the next live reply")
        assert.ok(await evaluate(group + ".open"), "live append keeps the explicit choice")
      }
    }
    // An Apex from the phone's list, on a Mac and on a machine: cold, its screen's code not yet read and its turns
    // read from its owner, then again from what's held.
    for (const place of ["mac", "machine"]) {
      const where = `the Apex${place === "machine" ? " on a machine" : " on a Mac"}`
      await navigate(window, `${new URL("scripts/phone-apex.html", process.env.MAKO_OPEN_URL).href}?app=apex&answer=${ANSWER_MS}${place === "machine" ? "&machine" : ""}`)
      await until("Boolean(document.querySelector('[data-thread]'))", `${where}: the list`)
      await evaluate("document.fonts.ready.then(() => true)")
      await evaluate("window.phoneApex.forget(), true")
      const row = `[data-thread="${APEX_THREAD}"]`
      const said = []
      for (const [label, held] of [["cold", false], ["again", true]]) {
        const opened = await open(`${where}, ${label}`, row, APEX_NEWEST, false)
        judge(`${where}, ${label}`, opened, held)
        said.push(`${label} ${opened.newestMs} ms${held ? "" : `, asked at frame ${opened.askedFrame}, mounted at ${opened.mountedFrame}`}, ${opened.workMs} worked`)
        if (label === "cold") await capture(`opened-apex-${place}.png`)
        // A deliberate Apex's digest sits under its bar as one line, its conversation below it; a tap opens what needs
        // the person, and closes it again.
        if (label === "cold" && place === "mac") {
          const digest = "[data-phone-digest] > button"
          await until(`document.querySelector(${JSON.stringify(digest)})?.getAttribute('aria-expanded') === 'false'`, `${where}: its digest, folded`)
          assert.match(await evaluate(`document.querySelector(${JSON.stringify(digest)}).innerText`), /\d+ needs? you/, `${where}: its digest's line says what needs the person`)
          assert.doesNotMatch(await evaluate(`document.querySelector(${JSON.stringify(digest)}).innerText`), /in progress/, "the folded phone digest puts decisions first")
          assert.ok(await evaluate("document.querySelector('[data-shiver] [data-fin-counts]').offsetWidth <= 1"), "no clipped duplicate count")
          assert.ok(await evaluate("document.querySelector('[data-shiver] [data-stop-all]').offsetHeight >= 44"), "Stop all has a full touch target")
          await tap(digest)
          await until(`document.querySelector(${JSON.stringify(digest)}).getAttribute('aria-expanded') === 'true' && document.querySelector('[data-phone-digest]').innerText.includes('Needs you')`, `${where}: its digest, opened`)
          await until("getComputedStyle(document.querySelector('[data-shiver]')).visibility === 'hidden'", "the open overview has one set of answer controls")
          await capture(`apex-digest-open-${place}.png`)
          await tap(digest)
          await until(`document.querySelector(${JSON.stringify(digest)}).getAttribute('aria-expanded') === 'false'`, `${where}: its digest, folded again`)
        }
        await tap('[aria-label="Back to threads"]')
        await until(`Boolean(document.querySelector(${JSON.stringify(row)})) && !document.querySelector('[data-thread-screen]')`, `${where}: back to the list`)
      }
      console.log(`Opening ${where}: newest painted ${said.join(", ")}; no frame with an empty body`)
    }
    await navigate(window, `${new URL("scripts/phone-apex.html", process.env.MAKO_OPEN_URL).href}?app=apex&apex=new&open=${APEX_THREAD}&fincount=2`)
    await until("document.querySelector('[data-shiver] [data-stop-all]') && document.querySelector('[data-phone-digest] > button')", "two working Fins without questions")
    assert.equal(await evaluate("document.querySelector('[data-phone-digest] > button').innerText.trim()"), "Overview", "the header already counts every Fin")
    assert.equal(await evaluate("document.querySelectorAll('[data-stop-all]').length"), 1, "one bulk stop control")
    await capture("apex-progress-only.png")

    // The roster cycles through seven states, including one question for the person.
    await navigate(window, `${new URL("scripts/phone-apex.html", process.env.MAKO_OPEN_URL).href}?app=apex&open=${APEX_THREAD}&fincount=84`)
    await until("document.querySelector('[data-phone-digest] > button')?.innerText.includes('12 need you')", "twelve pending questions")
    await tap("[data-phone-digest] > button")
    const questions = `document.querySelectorAll('[data-phone-digest-part="Needs you"] [data-phone-digest-item]')`
    await until(`${questions}.length === 12`, "opening the digest reveals every question without another tap")
    await evaluate(`${questions}[11].scrollIntoView({ block: "center" }), true`)
    await until(`${questions}[11].getBoundingClientRect().bottom <= innerHeight && ${questions}[11].getBoundingClientRect().top > 44`, "the last question scrolls into view")
    await capture("apex-digest-last-question.png")

    // A discussion commitment is one row. Its normal Fin route opens the source in one tap.
    await navigate(window, `${new URL("scripts/phone-apex.html", process.env.MAKO_OPEN_URL).href}?app=apex&open=${APEX_THREAD}&fins=delivery&fincount=380&longstep=1`)
    await until("document.querySelector('[data-shiver-jump]')?.innerText.includes('Open work')", "open work jump")
    await tap("[data-shiver-jump]")
    await until(`(() => {
      const row = document.querySelector("[data-discussion]")
      if (!row || !row.innerText.includes("Map links to settings pages")) return false
      const r = row.getBoundingClientRect()
      const box = row.closest("[data-shiver-scroller]").getBoundingClientRect()
      return r.top >= box.top && r.bottom <= box.bottom && row.clientWidth === row.scrollWidth && r.height >= 44
    })()`, "the long discussion action fits the phone")
    const discussionTop = `(() => {
      const row = document.querySelector("[data-discussion]")
      return row && row.getBoundingClientRect().top - row.closest("[data-shiver-scroller]").getBoundingClientRect().top
    })()`
    await evaluate(`document.querySelector("[data-discussion]").addEventListener("pointerdown", () => { window.__discussionTop = ${discussionTop} }, {once:true}), true`)
    await tap("[data-discussion]")
    await until("document.body.innerText.includes('Each link needs a destination')", "the original discussion opens")

    const from = await evaluate("window.__discussionTop")
    assert.ok(Number.isFinite(from), "pointer landed at a measured row offset")
    await tap("[data-back-to-apex]")
    await until(`${discussionTop} !== null && Math.abs(${discussionTop} - ${from}) < 2`, "Back restores the discussion among 380 Fins")
    assert.equal(await evaluate("document.activeElement.matches('input,textarea,[contenteditable=true]')"), false)
    await tap("[data-shiver-jump]")
    await until("document.querySelector('[data-shiver-scroller]')?.scrollTop === 0", "Back to top still wins")

    // An Apex opened while its Mac is off, the page holding nothing it read there: its digest is what the account lists
    // on its row, as its Mac last said it, with nothing in it to act on and nothing but the bar's moon and the composer
    // saying the Mac is off; the Mac back, its row's word replaces it in place and the moon goes.
    {
      const where = "the Apex, its Mac off"
      await navigate(window, `${new URL("scripts/phone-apex.html", process.env.MAKO_OPEN_URL).href}?app=apex&listed=off&answer=${ANSWER_MS}`)
      await until("Boolean(document.querySelector('[data-thread]'))", `${where}: the list`)
      await evaluate("document.fonts.ready.then(() => true)")
      const row = `[data-thread="${APEX_THREAD}"]`
      await open(`${where}, cold`, row, APEX_NEWEST, false)
      const digest = "[data-phone-digest] > button"
      await until(`Boolean(document.querySelector('[data-phone-digest][data-last-known]'))`, `${where}: its digest, from the account's list`)
      assert.equal(await evaluate(`Boolean(document.querySelector('[data-place="quiet"]'))`), true, `${where}: the bar's moon says its Mac is off`)
      const offLine = await evaluate(`document.querySelector(${JSON.stringify(digest)}).innerText`)
      // Needs you counts its Fins; its plan's lines for the person are On your list, counted apart.
      const waiting = (line) => Number(/(\d+) needs? you/.exec(line)?.[1] ?? 0) + Number(/(\d+) on your list/.exec(line)?.[1] ?? 0)
      const offNeeds = waiting(offLine)
      assert.match(offLine, /\d+ on your list/, `${where}: its plan's lines are on the person's list: ${offLine}`)
      assert.ok(offNeeds >= 2, `${where}: its line says what waits on the person, its plan's two lines among them: ${offLine}`)
      await tap(digest)
      await until(`document.querySelector('[data-phone-digest]').innerText.includes('On your list')`, `${where}: its digest, opened`)
      assert.equal(await evaluate(`document.querySelectorAll('[data-phone-digest-item="plan"]').length`), 1, `${where}: its to-do stands`)
      assert.equal(await evaluate(`document.querySelectorAll('[data-phone-plan-done], [data-phone-answer]').length`), 0, `${where}: nothing in it to act on while the Mac is off`)
      await capture("apex-digest-mac-off.png")
      await tap(digest)
      await until("!document.querySelector('[data-phone-digest][data-expanded]')", "return to the offline conversation")
      // Nothing on screen acts on the Mac while it's off: no answer, approval, Stop all or Stop, and the composer says its
      // message waits for it, as it does for any conversation read from a quiet Mac's copy.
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
      assert.equal(offControls.composer, "Queue a message for when it reconnects", `Mac off: the composer says its message waits: ${JSON.stringify(offControls)}`)
      // The bar's moon and the composer say the Mac is off, the composer what it is and what brings it back; nothing else
      // does: no "Last known", no asleep card or strip,
      // no message-waits line, no "can't continue in the cloud" card.
      assert.equal(offControls.notices, 0, `Mac off: no notice says it again: ${JSON.stringify(offControls)}`)
      assert.deepEqual(offControls.said, [], `Mac off: no notice's words on screen: ${JSON.stringify(offControls)}`)
      assert.equal(offControls.stage, 1, `Mac off: the composer says what it is and what brings it back, once: ${JSON.stringify(offControls)}`)
      await tap(digest)
      await until("!!document.querySelector('[data-phone-digest][data-expanded]')", "reopen before the Mac reconnects")
      await evaluate("window.phoneApex.back(), true")
      await until(`!document.querySelector('[data-phone-digest][data-last-known]') && !document.querySelector('[data-place="quiet"]')`, `${where}: back, the moon gone`)
      await until(`document.querySelectorAll('[data-phone-plan-done]').length === 0 && document.querySelectorAll('[data-phone-answer]').length > 0`, `${where}: back, its question answerable and the to-do its Mac checked off gone`)
      await capture("apex-digest-mac-back.png")
      await tap(digest)
      await until("!document.querySelector('[data-phone-digest][data-expanded]')", "return to the live conversation")
      const backNeeds = waiting(await evaluate(`document.querySelector(${JSON.stringify(digest)}).innerText`))
      // Back, its line is its Mac's word again: the to-do it checked off meanwhile gone, its Fins' live asks counted.
      assert.ok(backNeeds > 0 && backNeeds !== offNeeds, `${where}: back, its line counts what its Mac says now: ${offNeeds} then ${backNeeds}`)
      await pageIdle(page)
      const backControls = await evaluate(`(() => {
      const visible = (node) => node.getClientRects().length > 0
      const answers = [...document.querySelectorAll("[data-fin-answer], [data-plan-answer], [data-phone-answer], [data-phone-plan-done], [data-plan-item=open], [data-plan-item=done]")].filter(visible).length
      const named = [...document.querySelectorAll("button")].filter(visible).map((button) => (button.getAttribute("aria-label") || button.innerText || "").trim()).filter((words) => /^(Allow once|Allow always|Refuse|Stop all|Stop)$/.test(words))
      const composer = [...document.querySelectorAll("textarea")].filter(visible).map((node) => node.getAttribute("placeholder") || "").find(Boolean) ?? null
      return { answers, named, composer }
    })()`)
      assert.ok(backControls.answers > 0 && backControls.named.length > 0, `Mac back: its asks are answerable again: ${JSON.stringify(backControls)}`)
      assert.notEqual(backControls.composer, "Queue a message for when it reconnects", "Mac back: the composer sends to it again")
      console.log(`Opening ${where}: its digest from the account's list, as last said (${offNeeds} need you, nothing to act on); back, ${backNeeds} need you, live`)
    }
  } finally {
    clearTimeout(watchdog)
  }
}
