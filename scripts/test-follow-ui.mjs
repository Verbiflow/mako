import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { readFile, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { electronExit, guardElectronCheck } from "./lib/electron-check.mjs"
import { testScratch } from "./lib/test-scratch.mjs"
import { capturedPage, frames, navigate, pageIdle, press } from "./lib/test-window.mjs"

/**
 * The newest turn stays in view while reports pour into a long Apex, on the desk, in a laptop's browser and on a phone,
 * and only the reader's own scrolling of the transcript lets go of it. Trusted input through the real pipeline: bursts,
 * a queued digest, a steer, a shrinking column, a reconnect and the Shiver card growing all keep the end; a wheel over
 * the Shiver card's own list doesn't release it, nor does a tap or a click; a reader back at the end follows again;
 * a browser with no `scrollend` keeps its input from going stale. A reader who's truly up stays exactly where they are
 * through the burst, with what's mounted bounded, and a button they clicked doesn't hold the conversation's memory.
 * First, the desk opening on a conversation shifts its layout by under 0.1 in all. Screenshots land in the printed
 * directory.
 */

if (process.versions.electron) {
  void check().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const root = testScratch("mako-follow-ui-")
  const { uiVite } = await import("./lib/ui-vite.mjs")
  const server = await uiVite({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**"] } } })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-follow-ui", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_UI_TEST_ROOT: root, MAKO_UI_TEST_URL: server.resolvedUrls.local[0] }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((done, fail) => {
      child.once("error", fail)
      child.once("exit", (code, signal) => done(electronExit("The follow UI check", code, signal)))
    })
  } finally {
    await server.close()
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
  const guard = guardElectronCheck({ app, page, name: "The follow UI check", ms: 420_000 })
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
  const wait = (ms) => new Promise((done) => setTimeout(done, ms))
  /** The reader's input has ended, as the pane says (`data-input-settling`, `INPUT_SETTLE_MS` after it last moved). */
  const inputEnded = () => until(`!${VIEW}.hasAttribute('data-input-settling')`, "the reader's input ended")
  /** A person's press on `selector`, failing if it moved between aim and press (`press` in `lib/test-window.mjs`). */
  const click = (selector, options) => press(page, selector, options)
  const load = async (path, width, height, mobile = false) => {
    await window.loadURL("about:blank")
    await page.debugger.sendCommand("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile })
    await navigate(window, `${base}${path}`).catch((error) => {
      if (!/ERR_ABORTED|ERR_FAILED/.test(String(error))) throw error
    })
  }
  const VIEW = "document.querySelector('[data-transcript-viewport]')"
  const install = () => evaluate(`Promise.all([import('/src/state/live-recovery.ts'), import('/src/state/acp-state.ts')]).then(([recovery, acp]) => {
    let n = 0
    const live = () => acp.activeLiveAcp(acp.acpStore.get())
    window.__report = (extra = {}) => {
      const at = live(); n += 1
      const id = crypto.randomUUID()
      const text = '[mako · from your Fins, not the person]\\n1 finished:\\n  • "fin-' + n + '" done: Report ' + n + ' is in.'
      const request = { id, createdAt: Date.now(), text, attachments: [], status: 'dispatching', digest: { sentAt: Date.now(), notices: [] } }
      recovery.applyLiveBatch({ id: at.key, epoch: at.epoch, revision: (at.revision ?? 0) + 1, updates: [
        { kind: 'user', id: 'wake-' + n, text, requestId: id },
        { kind: 'text', id: 'reply-' + n, text: 'Noted report ' + n + '. ' + 'It changes nothing else in the plan, so the rest stands as it was. '.repeat(1 + n % 4) },
      ], requestChanges: [request], ...extra })
      const after = live()
      recovery.applyLiveBatch({ id: at.key, epoch: at.epoch, revision: (after.revision ?? 0) + 1, updates: [], requestChanges: [{ ...request, status: 'completed' }] })
    }
    window.__burst = (count, every) => new Promise((done) => {
      let left = count
      const timer = setInterval(() => { window.__report(); if (--left <= 0) { clearInterval(timer); done(true) } }, every)
    })
    return true
  })`)
  /**
   * The transcript holding still: the same height and offset for six frames, or 1.5 s if it never does. What a fixed
   * pause stood in for, without waiting it out on a page that settled sooner, or reading one that settles later.
   */
  const settled = () => evaluate(`new Promise((done) => {
    const node = ${VIEW}, started = performance.now()
    let last = "", still = 0
    const step = () => {
      const now = node.scrollHeight + ":" + node.scrollTop
      still = now === last ? still + 1 : 0
      last = now
      if (still >= 6 || performance.now() - started > 1500) done(true)
      else requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  })`)
  const reading = () => evaluate(`(() => { const node = ${VIEW}; return { away: Math.round(node.scrollHeight - node.scrollTop - node.clientHeight), rows: node.querySelectorAll('[data-exchange]').length, height: node.scrollHeight } })()`)
  // The way back a reader has: follow is on again, not just the offset.
  const toEnd = async () => {
    await evaluate(`import('/src/components/transcript/transcript-end.ts').then(({ TRANSCRIPT_END_EVENT }) => { ${VIEW}.dispatchEvent(new Event(TRANSCRIPT_END_EVENT, { bubbles: true })); return true })`)
    // At the end and still, or a second on: where it got to is each trial's to say ("NOT FOLLOWING FIRST").
    for (const deadline = Date.now() + 1_000; Date.now() < deadline; await wait(20))
      if (await evaluate(`(() => { const node = ${VIEW}; return node.scrollHeight - node.scrollTop - node.clientHeight <= 1 })()`)) break
    await settled()
    await evaluate(`(() => { const probe = ${VIEW}; return probe.scrollTop })()`)
  }
  /**
   * A report, then whether the end followed it: once the transcript has grown by its turn and holds still, or a second on
   * if it never grows. It only says how a trial began, so it never fails one.
   */
  const follows = async () => {
    const height = await evaluate(`${VIEW}.scrollHeight`)
    await evaluate("window.__report(); true")
    for (const deadline = Date.now() + 1_000; Date.now() < deadline; await wait(20))
      if (await evaluate(`${VIEW}.scrollHeight !== ${height}`)) break
    await settled()
    return (await reading()).away <= 96
  }
  const trial = async (name, before, during, { burst = true } = {}) => {
    await toEnd()
    const pinnedBefore = await follows()
    await before?.()
    const start = await reading()
    // Without a burst, a quiet stretch of 18 frames (300 ms at 60 Hz) while `during` lands.
    await Promise.all([burst ? evaluate("window.__burst(24, 30)") : frames(page, 18), during?.()])
    await settled()
    const end = await reading()
    console.log(`TRIAL ${name.padEnd(50)} ${pinnedBefore ? "" : "(NOT FOLLOWING FIRST) "}away ${String(start.away).padStart(6)} → ${String(end.away).padStart(6)}  ${end.away > 96 ? "LOST" : "kept"}`)
    return end.away <= 96
  }
  const batch = (body) => evaluate(`Promise.all([import('/src/state/live-recovery.ts'), import('/src/state/acp-state.ts')]).then(([recovery, acp]) => { const at = acp.activeLiveAcp(acp.acpStore.get()); recovery.applyLiveBatch({ id: at.key, epoch: at.epoch, revision: (at.revision ?? 0) + 1, ...${body} }); return true })`)
  const wheel = async (x, y, deltaY) => {
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY })
    await frames(page, 4)
  }
  /** A hand's wheel trace, each event its gap after the last, in the page's frames (a 24 ms gap is one at 60 Hz). */
  const replay = async (at, events) => {
    for (const [gap, deltaY] of events) {
      if (gap) await frames(page, Math.max(1, Math.round(gap / (1000 / 60))))
      await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseWheel", x: at.x, y: at.y, deltaX: 0, deltaY })
    }
  }
  const centre = (selector) => evaluate(`(() => { const box = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect(); return box ? { x: box.left + box.width / 2, y: box.top + Math.min(box.height / 2, 200) } : null })()`)

  // `MAKO_FOLLOW_PART` runs one part, as CI's UI shards do: `desk`, the load and the desk's bursts; `rest`, the laptop's
  // browser's and the phone's; or `long`, the long Apex after them. Unset, the whole check runs.
  const part = process.env.MAKO_FOLLOW_PART
  // `MAKO_UI_SMOKE`: the core of it alone, for CI's smoke set (`ci-suites.mjs --smoke`): on the desk, a burst of
  // reports keeps the newest turn in view with hands off, and a reader who's up stays exactly where they are.
  const SMOKE = process.env.MAKO_UI_SMOKE === "1"
  if (!SMOKE && (!part || part === "desk")) {
    // Opening a conversation moves nothing: its layout shifts add up to under 0.1, what counts as good (Chromium's own
    // `layout-shift` entries, as a person's metrics read them). The turns that fill the pane stay laid out while they're
    // on screen (`layOutEnd`): handed back to `content-visibility: auto` there, Chromium counted the whole visible answer
    // as shifted, 0.24 of a packaged desk's 0.33 as it loaded, though nothing moved.
    await load("/?mock&app=apex&turns=12", 1440, 900)
    await until("Boolean(document.querySelector('.thread-jump-scope [data-apex-row]'))", "the desk's rail")
    await click(".thread-jump-scope [data-apex-row]")
    await until(`document.querySelectorAll('[data-transcript-viewport] [data-exchange]').length > 0`, "the desk's conversation")
    // The conversation drawn and holding still, and whatever its opening queued run.
    await settled()
    await pageIdle(page)
    // Chromium keeps a page's layout shifts from its start for an observer that asks for them (`buffered`).
    // None at all never calls it back: the half second says so.
    const shifts = await evaluate(`new Promise((done) => { setTimeout(() => done([]), 500); new PerformanceObserver((list, observer) => { observer.disconnect(); done(list.getEntries().filter((entry) => !entry.hadRecentInput).map((entry) => ({ value: entry.value, sources: entry.sources.map((source) => source.node?.nodeName + '.' + String(source.node?.className ?? '').split(' ')[0]) }))) }).observe({ type: 'layout-shift', buffered: true }) })`)
    const newest = await evaluate(`(() => { const turn = [...document.querySelectorAll('[data-transcript-viewport] [data-exchange]')].at(-1); return { visibility: getComputedStyle(turn).contentVisibility, settling: turn.hasAttribute('data-settling') } })()`)
    assert.equal(newest.visibility, "visible", `the newest turn, on screen, stays laid out: ${JSON.stringify(newest)}`)
    const shifted = shifts.reduce((sum, shift) => sum + shift.value, 0)
    console.log("LOAD SHIFT", JSON.stringify({ cls: Number(shifted.toFixed(4)), shifts }))
    assert.ok(shifted < 0.1, `the desk's load moves nothing: cumulative layout shift ${shifted.toFixed(3)} from ${JSON.stringify(shifts)}`)
  }

  for (const [form, path, width, height, mobile] of [
    ["desk", "/?mock&app=apex&turns=260", 1440, 900, false],
    ["laptop browser", "/scripts/web-desk.html?thread=apex&theme=dark", 1280, 800, false],
    ["phone", "/scripts/phone-apex.html?app=apex", 390, 844, true],
  ].filter(([form]) => (SMOKE ? form === "desk" : !part || (part === "desk" ? form === "desk" : part === "rest" && form !== "desk")))) {
    console.log(`=== ${form}`)
    const open = async () => {
      await load(path, width, height, mobile)
      if (form === "desk") {
        // Its Fins hang under the Apex once it's unfolded (folded is the default).
        await evaluate("import('/src/state/prefs.ts').then(({prefsStore}) => { prefsStore.set({openApexes: ['1ead1ead-0000-4000-8000-000000001ead']}); return true })")
        await until("document.querySelectorAll('.thread-jump-scope [data-asking-fin]').length === 2", "the rail")
        await click(".thread-jump-scope [data-apex-row]")
      }
      if (form === "phone") {
        await until("Boolean(document.querySelector('[data-thread][data-apex-row]'))", "the list")
        await click("[data-thread][data-apex-row]")
      }
      await until(`Boolean(${VIEW}) && Boolean(document.querySelector('[data-shiver]'))`, "the Apex")
      await install()
      await settled()
      await toEnd()
    }
    await open()
    const keeps = async (name, ...args) => assert.ok(await trial(name, ...args), `${form}: ${name} keeps the end`)
    await keeps("a burst, hands off")
    // The smoke set (`MAKO_UI_SMOKE`) keeps a burst hands off and a reader who is up; the rest is the whole check's.
    if (!SMOKE) {
      if (form === "desk") {
        // An answer growing under a reader following its end ends a scroll of the transcript's own each paint, and says
        // where the reader is at most once a second (`growth`). Its `scrollend` once asked for that report after every
        // paint: a frame that read every mounted turn's box, about 10 a second while an answer streamed. And the end it
        // follows is the end, on a fraction of a pixel too: lines of a fractional height once left the offset half a
        // pixel past the rounded height, read as past the end, stopped and set back with a frame more, every paint.
        await toEnd()
        const grown = await evaluate(`new Promise((done) => {
          const node = ${VIEW}
          const paragraph = [...node.querySelectorAll('[data-exchange] p')].at(-1)
          const raf = window.requestAnimationFrame
          let reports = 0
          window.requestAnimationFrame = (callback) => { if (callback.name === 'report') reports += 1; return raf(callback) }
          let stopped = 0
          const styles = new MutationObserver((records) => { stopped += records.length })
          styles.observe(node, { attributes: true, attributeFilter: ['style'] })
          const words = []
          let left = 30
          const timer = setInterval(() => {
            const word = document.createElement('span')
            word.style.display = 'block'
            word.style.height = '13.37px'
            paragraph.append(word)
            words.push(word)
            if (--left > 0) return
            clearInterval(timer)
            setTimeout(() => {
              window.requestAnimationFrame = raf
              styles.disconnect()
              const away = Math.round(node.scrollHeight - node.scrollTop - node.clientHeight)
              for (const word of words) word.remove()
              done({ reports, stopped, away })
            }, 300)
          }, 50)
        })`)
        console.log("GROWN", JSON.stringify(grown))
        assert.ok(grown.away <= 1, `an answer growing keeps the end: ${JSON.stringify(grown)}`)
        assert.ok(grown.reports <= 3, `an answer growing under a followed end reads the reader's place at most once a second: ${JSON.stringify(grown)}`)
        assert.equal(grown.stopped, 0, `an answer growing under a followed end never stops the scroll: ${JSON.stringify(grown)}`)
        await settled()
      }
      await keeps("a queued digest behind the turn", () => batch("{ updates: [], requestChanges: [{ id: crypto.randomUUID(), createdAt: Date.now(), text: '[mako · from your Fins, not the person]\\nqueued', attachments: [], status: 'queued' }] }"))
      await keeps("a steer landing in the turn", undefined, () => batch("{ updates: [{ kind: 'user', text: 'A steer', steeringFor: at.requests?.at(-1)?.id, requestId: crypto.randomUUID() }] }"))
      await keeps("a reply retracted, the column shrinking", undefined, () => batch("{ updates: [{ kind: 'retract', ids: ['reply-2', 'reply-3'] }] }"))
      await keeps("a reconnect reading the snapshot again", undefined, () => evaluate(`Promise.all([import('/src/state/live-recovery.ts'), import('/src/state/acp-state.ts')]).then(async ([recovery, acp]) => { await new Promise((done) => setTimeout(done, 200)); const now = acp.activeLiveAcp(acp.acpStore.get()); recovery.applyLiveSnapshot({ session: now.session, revision: (now.revision ?? 0) + 1, epoch: 'reconnected', createdAt: Date.now(), threadPath: now.threadPath, threadId: now.threadId, sessionId: now.sessionId, base: null, permissions: [], requests: now.requests, blocks: now.blocks, control: now.control, nativeAgents: now.nativeAgents }); return true })`))
      await keeps("the Shiver card growing", undefined, () => evaluate("(() => { const fins = window.apexScene?.children?.(); if (fins) window.apexScene.setChildren(fins.map((fin) => ({ ...fin }))); return true })()"))
      const stale = async (name, input) => {
        // Input that moved nothing must leave nothing behind: the layout shifting a moment later isn't the reader.
        await open()
        await evaluate("window.addEventListener('scrollend', (event) => event.stopImmediatePropagation(), true); true")
        await keeps(name, async () => { await input(); await inputEnded() }, () => evaluate(`(() => { const node = ${VIEW}; node.scrollTop = node.scrollHeight - node.clientHeight - 300; return true })()`))
      }
      if (form !== "phone") {
        await open()
        await keeps("a wheel down at the end", async () => { const at = await centre("[data-transcript-viewport]"); await wheel(at.x, at.y, 40) })
        await keeps("a wheel up over the Shiver card's own list", async () => {
          const at = await centre("[data-shiver-scroller]")
          if (!at) return
          await wheel(at.x, at.y, 200)
          await wheel(at.x, at.y, -60)
        })
        // The compositor moves the list before the wheel reaches the page, so a wheel that takes it to its top finds it
        // there; the transcript never moved, and the end is kept.
        await keeps("a wheel up taking the Shiver card's list to its top", async () => {
          const at = await centre("[data-shiver-scroller]")
          if (!at) return
          await evaluate("(() => { document.querySelector('[data-shiver-scroller]').scrollTop = 30; return true })()")
          await until("document.querySelector('[data-shiver-scroller]').scrollTop === 30", `${form}: the list a little down`)
          await settled()
          await wheel(at.x, at.y, -60)
          assert.equal(await evaluate("document.querySelector('[data-shiver-scroller]').scrollTop"), 0, `${form}: the wheel took the list to its top`)
        })
        await open()
        await keeps("read up, then wheeled back to the end", async () => {
          const at = await centre("[data-transcript-viewport]")
          await wheel(at.x, at.y, -900)
          await settled()
          assert.ok((await reading()).away > 96, `${form}: the wheel left the end`)
          for (let step = 0; step < 10; step += 1) await wheel(at.x, at.y, 300)
          await settled()
        })
        // Up, then exactly as far back, and the hand stops: inside one wheel window its net is nothing, which fingers at
        // rest also come to, and main left the end it came back to unfollowed. Clear of the Shiver card, so no wheel goes
        // to its list.
        await open()
        await keeps("read up, then wheeled exactly back to the end", async () => {
          const at = await evaluate(`(() => { const box = ${VIEW}.getBoundingClientRect(); return { x: box.left + 200, y: box.top + 60 } })()`)
          await wheel(at.x, at.y, -900)
          // Read as soon as its scroll is applied, so the way back lands inside the wheel's window with the move up: on the
          // runner, 250 ms here put the third wheel past it one run in six, and main's net then followed again.
          let up = await reading()
          for (const deadline = Date.now() + 1_000; up.away <= 96 && Date.now() < deadline; up = await reading()) await frames(page, 1)
          assert.ok(up.away > 96, `${form}: the wheel left the end`)
          for (let step = 0; step < 3; step += 1) await wheel(at.x, at.y, 300)
          // As far back as it went up is the end, once the last wheel's scroll is applied: read straight after it, a runner
          // at load read it short of the end (#1784's run, 2026-12-05), with nothing else moving the view before the burst.
          let back = await reading()
          for (const deadline = Date.now() + 1_000; back.away > 1 && Date.now() < deadline; back = await reading()) await wait(16)
          assert.ok(back.away <= 1, `${form}: the wheel came back to the end (${back.away} px away)`)
          await settled()
        })
        // What a hand does: a trackpad at rest lets go of nothing, and a move on purpose lets go at once.
        const { traces } = JSON.parse(await readFile(resolve("scripts/fixtures/wheel-traces.json"), "utf8"))
        for (const [name, trace] of Object.entries(traces)) {
          await open()
          // Over the transcript itself, clear of the Shiver card's list, which would take the wheel.
          const point = await evaluate(`(() => { const box = ${VIEW}.getBoundingClientRect(); return { x: box.left + 200, y: box.top + 60 } })()`)
          if (trace.expect === "keeps") {
            await keeps(name, () => replay(point, trace.events))
          } else {
            await replay(point, trace.events)
            await settled()
            const left = await reading()
            await evaluate("window.__burst(10, 20)")
            await settled()
            const after = await reading()
            console.log(`TRIAL ${name.padEnd(50)} away ${left.away} → ${after.away}  ${after.away > left.away + 40 ? "released" : "HELD"}`)
            assert.ok(after.away > left.away + 40, `${form}: ${name} lets go of the end: ${left.away} → ${after.away}`)
          }
        }
        if (form === "desk") {
          await open()
          const at = await evaluate(`(() => { const box = ${VIEW}.getBoundingClientRect(); return { x: box.left + 200, y: box.top + 60 } })()`)
          const key = async (key, windowsVirtualKeyCode) => {
            for (const type of ["rawKeyDown", "keyUp"])
              await page.debugger.sendCommand("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode })
            await inputEnded()
            await settled()
          }
          await evaluate(`${VIEW}.focus({ preventScroll: true })`)
          await key("PageUp", 33)
          assert.ok((await reading()).away > 96, "Page Up leaves the end")
          await key("PageDown", 34)
          // Measuring the rows brought into view can leave the end just over one page away.
          if ((await reading()).away > 1) await key("PageDown", 34)
          assert.ok((await reading()).away <= 1 && await follows(), "Page Down reaches the end and follows")
          await key("ArrowUp", 38)
          assert.ok((await reading()).away > 1 && !await follows(), "an upward arrow key leaves the end through a report")
          await key("End", 35)
          assert.ok((await reading()).away <= 1 && await follows(), "End lands at the newest turn and follows")

          // A touch can outlive its starting row, then coast beyond the lift. Both directions cross virtual rows.
          const fling = (yDistance) => page.debugger.sendCommand("Input.synthesizeScrollGesture", {
            ...at, yDistance, speed: 1400, gestureSourceType: "touch", preventFling: false,
          })
          await fling(320)
          await inputEnded()
          await settled()
          const coast = await reading()
          assert.ok(coast.away > 96 && !await follows(), "the reader stays up after lifting a finger")
          await fling(-((await reading()).away + 300))
          await inputEnded()
          await settled()
          assert.ok((await reading()).away <= 1 && await follows(), "a fling back to the end follows through the next report")

          // A downward gesture stopping in the jump button's margin is still short of the end.
          await wheel(at.x, at.y, -180)
          await wheel(at.x, at.y, 120)
          await inputEnded()
          const short = await reading()
          assert.ok(short.away > 1 && short.away < 96 && !await follows(), `the reader stopped just short: ${short.away} px`)
          await toEnd()
          await wheel(at.x, at.y, -180)
          await wheel(at.x, at.y, 170)
          await inputEnded()
          await wheel(at.x, at.y, 12)
          await inputEnded()
          assert.ok((await reading()).away <= 1 && await follows(), "the last few pixels back to the end resume following")
          // The jump button changes direction while still arriving. Freeze its transition halfway to
          // check continuity independently of how many frames the test runner can draw.
          const jump = "document.querySelector('[data-transcript-jump]')"
          await page.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] })
          await until(`${jump}.inert && !${jump}.getAnimations().length`, "the previous jump to finish leaving")
          await evaluate(`(() => {
            const node = ${jump}
            const motion = window.__jumpMotion = {}
            // Observe each change before the next paint. Even on a slow frame the transition hasn't run past us.
            const observer = new MutationObserver(() => {
              const leaving = node.inert
              if (leaving) observer.disconnect()
              const glide = node.getAnimations().find(a => a.transitionProperty === 'transform')
              if (glide && !leaving) {
                glide.pause()
                glide.currentTime = glide.effect.getTiming().duration / 2
              }
              // Chromium can scale the raw transition keyframes by the display scale. Read both positions
              // from the element in CSS pixels, as the exit starts and while the entrance is paused.
              motion[leaving ? 'reversed' : 'halfway'] = glide ? new DOMMatrix(getComputedStyle(node).transform).m42 : null
            })
            observer.observe(node, { attributes: true, attributeFilter: ['inert'] })
          })()`)
          await wheel(at.x, at.y, -600)
          await until("window.__jumpMotion.halfway !== undefined", "the jump entering")
          const halfway = await evaluate("window.__jumpMotion.halfway")
          assert.ok(halfway > 0 && halfway < 4, `jump arrives from below: ${halfway}`)
          await click("[data-transcript-jump] > button")
          await until("window.__jumpMotion.reversed !== undefined", "the jump leaving")
          const reversed = await evaluate("window.__jumpMotion.reversed")
          assert.ok(reversed !== null && Math.abs(reversed - halfway) < 0.1, `jump turns around where it was drawn: ${halfway} → ${reversed}`)
          await until(`!${jump}.getAnimations().length`, "the reversed jump to finish leaving")
          assert.equal(await evaluate(`new DOMMatrix(getComputedStyle(${jump}).transform).m42`), 4, "the jump returns below its resting place")
          await settled()
          assert.ok((await reading()).away <= 1, "interrupting the jump's arrival still lands on the newest turn")
          await page.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] })
          await wheel(at.x, at.y, -600)
          assert.equal(await evaluate(`getComputedStyle(${jump}).transform`), "none", "the jump stays still under reduced motion")
          await page.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [] })
          console.log("Follow through keys, flings and a precise return", { coast: coast.away, short: short.away })
        }
        await stale("no scrollend: a wheel, then the layout shifting", async () => { const at = await centre("[data-transcript-viewport]"); await wheel(at.x, at.y, 40) })
        await stale("no scrollend: a click, then the layout shifting", async () => {
          await click("[data-transcript-viewport]")
        })
      } else {
        await stale("a tap, then the layout shifting", async () => {
          await click("[data-transcript-viewport]", { touch: true })
        })
      }
    }

    // A reader who's truly up: where they are holds through the burst, and nothing piles up behind them.
    await open()
    await evaluate(`(() => { const node = ${VIEW}; node.dispatchEvent(new WheelEvent('wheel', { deltaY: -1, bubbles: true })); return true })()`)
    if (form !== "phone") {
      const at = await centre("[data-transcript-viewport]")
      await wheel(at.x, at.y, -1200)
    } else {
      const at = await centre("[data-transcript-viewport]")
      await page.debugger.sendCommand("Input.synthesizeScrollGesture", { x: at.x, y: at.y, yDistance: 900, gestureSourceType: "touch" })
    }
    await settled()
    const up = await evaluate(`(() => { const node = ${VIEW}; const first = [...node.querySelectorAll('[data-exchange]')].find((row) => row.getBoundingClientRect().bottom > node.getBoundingClientRect().top); return { id: first.dataset.exchange, top: first.getBoundingClientRect().top } })()`)
    await evaluate("window.__burst(60, 12)")
    await settled()
    const held = await evaluate(`(() => { const row = document.querySelector('[data-exchange="' + ${JSON.stringify(up.id)} + '"]'); return row ? row.getBoundingClientRect().top : null })()`)
    assert.ok(held !== null && Math.abs(held - up.top) <= 1, `${form}: a reader who's up stays put: ${up.top} → ${held}`)
    const mounted = (await reading()).rows
    console.log(`MOUNTED ${form}: ${mounted} turns with the reader up`)
  }

  if (!SMOKE && (!part || part === "long")) {
    // What's mounted on the desk stays a window however many turns arrive, for a reader up or at the end.
    await load("/?mock&app=apex&turns=260", 1440, 900)
    // The Apex unfolded, as the desk's bursts leave it, so its Fins hang under it when they didn't run.
    await evaluate("import('/src/state/prefs.ts').then(({prefsStore}) => { prefsStore.set({openApexes: ['1ead1ead-0000-4000-8000-000000001ead']}); return true })")
    await until("document.querySelectorAll('.thread-jump-scope [data-asking-fin]').length === 2", "the long Apex's rail")
    await click(".thread-jump-scope [data-apex-row]")
    await until(`Boolean(${VIEW}) && Boolean(document.querySelector('[data-shiver]'))`, "the long Apex")
    await install()
    await settled()
    await wheel(700, 400, -2400)
    await settled()
    await evaluate("window.__burst(120, 6)")
    await settled()
    const windowed = (await reading()).rows
    assert.ok(windowed <= 40, `a reader up in a long Apex keeps a window mounted, not its history: ${windowed}`)
    // A button clicked in a turn leaves focus there: that turn is kept, and the rest can still go.
    await evaluate(`(() => { const button = [...${VIEW}.querySelectorAll('[data-exchange] button')].find((node) => node.getBoundingClientRect().height > 0); button.focus(); return true })()`)
    await pageIdle(page)
    const reader = await evaluate(`Promise.all([import('/src/state/transcript-reading.ts'), import('/src/state/acp-state.ts')]).then(([reading, acp]) => { const held = reading.transcriptReaders.protected(reading.liveReadingSource(acp.activeLiveAcp(acp.acpStore.get()).key)); return { bounded: held !== undefined, size: held?.size ?? 0, focused: held?.has(document.activeElement.closest('[data-exchange]').dataset.exchange) ?? false } })`)
    assert.ok(reader.bounded, "focus resting in a turn doesn't hold every turn in memory")
    assert.equal(reader.focused, true, "and the turn it rests in is kept")
    console.log("MEMORY", JSON.stringify({ windowed, ...reader }))
    // A button held through a wheel, past when its input would settle, in a browser with no `scrollend`: its release ends
    // the input, or the pane counts as moving for good and every turn stays in memory.
    await evaluate("window.addEventListener('scrollend', (event) => event.stopImmediatePropagation(), true); true")
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mousePressed", x: 700, y: 400, button: "left", clickCount: 1 })
    await wheel(700, 400, -600)
    // Held until its input would have settled, had the button not been down.
    await inputEnded()
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseReleased", x: 700, y: 400, button: "left", clickCount: 1 })
    await evaluate("getSelection().removeAllRanges(); true")
    await inputEnded()
    await pageIdle(page)
    const released = await evaluate(`Promise.all([import('/src/state/transcript-reading.ts'), import('/src/state/acp-state.ts')]).then(([reading, acp]) => reading.transcriptReaders.protected(reading.liveReadingSource(acp.activeLiveAcp(acp.acpStore.get()).key))?.size ?? null)`)
    console.log("RELEASED", JSON.stringify({ size: released }))
    assert.ok(released !== null && released <= 40, `a button held through a wheel lets go of memory as it's released: ${released}`)

    // Crossing into a window under a reader who's up: they stay where they are, and what's mounted falls.
    await load("/?mock&app=apex&turns=12", 1440, 900)
    await until("document.querySelectorAll('.thread-jump-scope [data-asking-fin]').length === 2", "the Apex just short of a window's rail")
    await click(".thread-jump-scope [data-apex-row]")
    await until(`Boolean(${VIEW}) && Boolean(document.querySelector('[data-shiver]'))`, "the Apex just short of a window")
    await install()
    await settled()
    await wheel(700, 400, -1800)
    await settled()
    const crossing = await evaluate(`(() => { const node = ${VIEW}; const first = [...node.querySelectorAll('[data-exchange]')].find((row) => row.getBoundingClientRect().bottom > node.getBoundingClientRect().top + 40); return { id: first.dataset.exchange, top: first.getBoundingClientRect().top } })()`)
    assert.equal(await evaluate(`${VIEW}.hasAttribute('data-virtualized')`), false, "the Apex starts short of a window, or nothing crosses")
    await evaluate("window.__burst(60, 10)")
    // The crossing waits for the reader's input to settle (`CROSSING_WAIT_MS` at most), then lays out at once.
    await until(`${VIEW}.hasAttribute('data-virtualized')`, "the crossing into a window")
    await settled()
    const crossed = await evaluate(`(() => { const row = document.querySelector('[data-exchange="' + ${JSON.stringify(crossing.id)} + '"]'); return { top: row ? row.getBoundingClientRect().top : null, windowed: ${VIEW}.hasAttribute('data-virtualized'), rows: ${VIEW}.querySelectorAll('[data-exchange]').length } })()`)
    console.log("CROSSING", JSON.stringify({ before: crossing.top, ...crossed }))
    assert.equal(crossed.windowed, true, "past 120 items the transcript is windowed")
    assert.ok(crossed.top !== null && Math.abs(crossed.top - crossing.top) <= 2, `crossing into a window moves nothing under the reader: ${crossing.top} → ${crossed.top}`)
    assert.ok(crossed.rows <= 40, `and what's mounted falls: ${crossed.rows}`)


  }

  guard.done()
  console.log("Follow UI: the end kept through every burst, let go only by the reader, and memory bounded behind one who's up")
  app.exit(0)
}
