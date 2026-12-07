import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, capturedPage, navigate, withMotion } from "./lib/test-window.mjs"

// Every mark of work in progress moves for as long as its work runs, in
// production components on the isolated live workflow fixture: the sweep
// over each call running at once and over agents started together, a
// spinner, a loading bar's glint, and the rail's worker-painted orb. Each is read as the browser
// runs it (its animation's name, play state and clock, a sweep's crest as
// its own clock moves it, or the orb's pixels)
// while it is on screen, after its window is hidden and shown again, left
// unattended and pointed at again, after
// it is scrolled out of view and back, and under reduced motion, where it
// stands still. A running call carries no orb and nothing draws a heartbeat.
// Pass a dev web desk's URL to use its Vite server; with none it serves its own.
if (process.versions.electron) {
  void check().catch(async (error) => {
    console.error(error)
    const { app, BrowserWindow } = await import("electron")
    const window = BrowserWindow.getAllWindows()[0]
    try {
      if (window) {
        const out = join(process.env.MAKO_TEST_EVIDENCE ?? process.env.MAKO_ANIMATIONS_UI_ROOT, "animations")
        await mkdir(out, { recursive: true })
        await writeFile(join(out, "failure.png"), (await capturedPage(window.webContents)).toPNG())
        await writeFile(join(out, "failure.json"), JSON.stringify(await window.webContents.executeJavaScript(`({
          samples: window.animationSamples,
          visibility: document.visibilityState,
          reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
          viewport: [innerWidth, innerHeight],
          marks: [...document.querySelectorAll('.shimmer-text, [data-spinner], .live-mark-body')].map((element) => ({
            text: element.textContent.trim().slice(0, 60),
            name: getComputedStyle(element).animationName,
            state: getComputedStyle(element).animationPlayState,
            gate: getComputedStyle(element).getPropertyValue('--visible-animation-state'),
            clock: element.getAnimations()[0]?.currentTime,
            pending: element.getAnimations()[0]?.pending,
          })),
        })`), null, 2))
        console.error(`Animation evidence: ${out}`)
      }
    } catch (evidenceError) {
      console.error("Could not capture animation evidence:", evidenceError)
    }
    app.exit(1)
  })
} else {
  const root = testScratch("mako-animations-ui-")
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-animations-ui", main: fileURLToPath(import.meta.url) }))
  const given = process.argv[2]
  let server
  if (!given) {
    const { uiVite } = await import("./lib/ui-vite.mjs")
    server = await uiVite({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**"] } } })
    await server.listen()
  }
  const env = { ...process.env, MAKO_ANIMATIONS_UI_ROOT: root, MAKO_ANIMATIONS_UI_URL: given ?? server.resolvedUrls.local[0] }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((done, fail) => {
      child.once("error", fail)
      child.once("exit", (code) => done(code ?? 1))
    })
  } finally {
    await server?.close()
  }
}

async function check() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_ANIMATIONS_UI_ROOT
  app.setPath("userData", join(root, "profile"))
  app.dock?.hide()
  withMotion(app)
  await app.whenReady()
  const window = new BrowserWindow({ width: 1440, height: 900, show: false, webPreferences: { backgroundThrottling: false } })
  atSize(window, 1440, 900)
  const page = window.webContents
  const evaluate = (code) => page.executeJavaScript(code)
  const pause = (ms) => new Promise((done) => setTimeout(done, ms))
  const until = async (code, label = code) => {
    const deadline = Date.now() + 20_000
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) throw new Error(`Timed out: ${label}`)
      await pause(40)
    }
  }
  page.debugger.attach("1.3")
  const reduceMotion = (reduce) => page.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: reduce ? "reduce" : "no-preference" }] })

  await navigate(window, new URL("scripts/live-workflow.html", process.env.MAKO_ANIMATIONS_UI_URL).href)
  await until("Boolean(document.querySelector('[data-fixture=turn-parallel]'))", "the fixture")

  /**
   * The marks `selector` finds, each as the browser runs it: its first
   * animation's name and play state, and how far its clock moved while the
   * page's timeline moved 400 ms. An animation's clock moves only with the
   * timeline, which moves only with the frames the page draws, and the runner
   * once drew none for the whole of a 400 ms wait (its timeline read 2661.8
   * ms at both ends): a running spinner "moved 0 ms", and a resting one would
   * have passed for still whatever it did. So the wait is the timeline's 400
   * ms, however long the frames take to come (5 s at most).
   * A paused animation's ready promise resolves before its intersection gate
   * has opened. Wait for the requested state on every mark before sampling;
   * reduced-motion samples pass null because their animations may be absent.
   */
  const read = async (selector, state = "running") => {
    if (state) await until(`(() => {
      const elements = [...document.querySelectorAll(${JSON.stringify(selector)})]
      return elements.length > 0 && elements.every((element) => {
        const style = getComputedStyle(element)
        const animation = element.getAnimations()[0]
        return style.animationPlayState === ${JSON.stringify(state)} && !animation?.pending
      })
    })()`, `${selector} ready to be ${state}`)
    return evaluate(`(async () => {
    const elements = [...document.querySelectorAll(${JSON.stringify(selector)})]
    const clock = (element) => element.getAnimations()[0]?.currentTime ?? null
    // Styles first, so a gate set just now applies; a pause or play takes hold on the next frame (\`ready\`).
    for (const element of elements) getComputedStyle(element).animationPlayState
    await Promise.all(elements.map((element) => element.getAnimations()[0]?.ready))
    const snapshot = (element) => {
      const animation = element.getAnimations()[0]
      const style = getComputedStyle(element)
      const rect = element.getBoundingClientRect()
      return { clock: clock(element), timeline: document.timeline.currentTime, state: style.animationPlayState, gate: style.getPropertyValue("--visible-animation-state"), pending: animation?.pending, start: animation?.startTime, connected: element.isConnected, rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } }
    }
    const initial = elements.map(snapshot)
    const before = elements.map(clock)
    const from = document.timeline.currentTime
    const started = performance.now()
    while (document.timeline.currentTime - from < 400 && performance.now() - started < 5000)
      await new Promise((done) => { requestAnimationFrame(done); setTimeout(done, 100) })
    const timelineMoved = Math.round(document.timeline.currentTime - from)
    const waited = Math.round(performance.now() - started)
    const marks = elements.map((element, index) => {
      const style = getComputedStyle(element)
      const animation = element.getAnimations()[0]
      const after = clock(element)
      return { initial: initial[index], final: snapshot(element), text: element.textContent.trim().slice(0, 60), name: style.animationName, state: style.animationPlayState, running: animation?.playState, moved: before[index] === null || after === null ? 0 : after - before[index], timelineMoved, waited }
    })
    ;(window.animationSamples ??= []).push({ selector: ${JSON.stringify(selector)}, expected: ${JSON.stringify(state)}, marks })
    return marks
  })()`)
  }
  const moving = (marks, what, name) => {
    assert.ok(marks.length > 0, `${what}: on screen`)
    for (const mark of marks) {
      assert.equal(mark.name, name, `${what} "${mark.text}" runs ${name}`)
      assert.equal(mark.state, "running", `${what} "${mark.text}" plays`)
      assert.equal(mark.running, "running", `${what} "${mark.text}" is running`)
      assert.ok(mark.moved > 200, `${what} "${mark.text}" moved ${mark.moved} ms while the page's timeline moved ${mark.timelineMoved} ms (${mark.waited} ms waited)`)
    }
  }
  const resting = (marks, what) => {
    for (const mark of marks) {
      assert.equal(mark.state, "paused", `${what} "${mark.text}" rests`)
      assert.ok(mark.timelineMoved >= 400, `${what} "${mark.text}": the page drew no frames to rest through (its timeline moved ${mark.timelineMoved} ms in ${mark.waited} ms)`)
      assert.equal(mark.moved, 0, `${what} "${mark.text}" stands still while it rests`)
    }
  }
  /**
   * The sweeps `selector` finds (`.shimmer-text`), each as its clock moves it (`visible-animation.ts`): its gate, and how many
   * places its crest (`--shimmer-at`) took. Waits for the gate to say `state` on every one first and, to be running, for
   * the clock to have placed each one's crest: the gate is set at once, but the clock (`shimmer-sweep.ts`) is imported
   * with the first label that sweeps, and a cold dev server on the runner took longer than a sample to serve it.
   * The places are the clock's own writes, heard as they're made, not read once a frame: a loaded runner drew few
   * frames a second, and a crest read at three of them took three places in 1.3 s though its clock moved it nine
   * times a second. A resting one is heard for 1.3 s, more than one cycle's rest; a running one until it has taken four
   * places, or 5 s.
   */
  const readSweeps = async (selector, state) => {
    await until(`(() => {
      const elements = [...document.querySelectorAll(${JSON.stringify(selector)})]
      return elements.length > 0 && elements.every((element) => getComputedStyle(element).getPropertyValue('--visible-animation-state').trim() === ${JSON.stringify(state)}
        && (${JSON.stringify(state)} !== 'running' || element.style.getPropertyValue('--shimmer-at') !== ''))
    })()`, `${selector} ready to be ${state}`)
    return evaluate(`(async () => {
      const elements = [...document.querySelectorAll(${JSON.stringify(selector)})]
      const seen = elements.map((element) => new Set([element.style.getPropertyValue('--shimmer-at')]))
      const observer = new MutationObserver((records) => {
        for (const record of records) {
          const index = elements.indexOf(record.target)
          if (index >= 0) seen[index].add(record.target.style.getPropertyValue('--shimmer-at'))
        }
      })
      for (const element of elements) observer.observe(element, { attributes: true, attributeFilter: ['style'] })
      const started = performance.now()
      // What the page drew meanwhile, for the evidence: its frames, and its longest wait between two.
      let frames = 0, last = started, longest = 0
      const counting = () => { const at = performance.now(); frames += 1; longest = Math.max(longest, at - last); last = at; if (!stopped) requestAnimationFrame(counting) }
      let stopped = false
      requestAnimationFrame(counting)
      const enough = () => ${JSON.stringify(state)} === 'running' ? seen.every((places) => places.size > 3) || performance.now() - started > 5000 : performance.now() - started > 1300
      while (!enough()) await new Promise((done) => setTimeout(done, 50))
      observer.disconnect()
      stopped = true
      const heard = Math.round(performance.now() - started)
      const marks = elements.map((element, index) => ({ text: element.textContent.trim().slice(0, 60), gate: getComputedStyle(element).getPropertyValue('--visible-animation-state').trim(), places: seen[index].size, heard, frames, longestFrameMs: Math.round(longest), animation: getComputedStyle(element).animationName, clip: getComputedStyle(element).backgroundClip.split(',')[0].trim() }))
      ;(window.animationSamples ??= []).push({ selector: ${JSON.stringify(selector)}, expected: ${JSON.stringify(state)}, marks })
      return marks
    })()`)
  }
  const sweeping = (marks, what) => {
    assert.ok(marks.length > 0, `${what}: on screen`)
    for (const mark of marks) {
      assert.equal(mark.gate, "running", `${what} "${mark.text}" is on its gate`)
      assert.equal(mark.animation, "none", `${what} "${mark.text}" is no CSS animation, which restyles every frame`)
      assert.equal(mark.clip, "text", `${what} "${mark.text}" draws its sweep through its words`)
      assert.ok(mark.places > 3, `${what} "${mark.text}" moved its crest (${mark.places} places in ${mark.heard} ms)`)
    }
  }
  const stillSweeps = (marks, what) => {
    for (const mark of marks) {
      assert.equal(mark.gate, "paused", `${what} "${mark.text}" rests`)
      assert.equal(mark.places, 1, `${what} "${mark.text}" holds its crest while it rests (${mark.places} places in ${mark.heard} ms)`)
    }
  }
  /** Distinct pictures of the element `selector` finds, over `count` frames 150 ms apart. */
  const pictures = async (selector, count = 6) => {
    const rect = await evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.floor(r.x), y: Math.floor(r.y), width: Math.ceil(r.width), height: Math.ceil(r.height) } })()`)
    const seen = new Set()
    for (let index = 0; index < count; index++) {
      seen.add((await capturedPage(page, rect)).toBitmap().toString("base64"))
      await pause(150)
    }
    return seen.size
  }
  /**
   * The loading bar's glint (`.skeleton::after`), as the browser runs it: its play state and how far its clock moved
   * over 400 ms, once its play state reads `state`.
   */
  const glint = "[data-fixture=skeleton] .skeleton"
  const readGlint = async (state) => {
    await until(`(() => { const bar = document.querySelector(${JSON.stringify(glint)}); const animation = bar?.getAnimations({ subtree: true }).find((each) => each.effect?.pseudoElement === '::after'); return Boolean(animation) && getComputedStyle(bar, '::after').animationPlayState === ${JSON.stringify(state)} && !animation.pending })()`, `the loading glint ready to be ${state}`)
    return evaluate(`(async () => {
      const bar = document.querySelector(${JSON.stringify(glint)})
      const animation = bar.getAnimations({ subtree: true }).find((each) => each.effect?.pseudoElement === '::after')
      const before = animation.currentTime
      await new Promise((done) => setTimeout(done, 400))
      return { name: animation.animationName, state: getComputedStyle(bar, '::after').animationPlayState, moved: animation.currentTime - before }
    })()`)
  }
  /** The page told its window was hidden, then shown, as a covered or minimized window is. */
  const visibility = (state) => evaluate(`Object.defineProperty(document, "visibilityState", { configurable: true, get: () => ${JSON.stringify(state)} }); document.dispatchEvent(new Event("visibilitychange")); true`)

  // Three calls running at once: each sweeps, and none carries an orb.
  await evaluate("document.querySelector('[data-fixture=turn-parallel]').click(), true")
  const rows = "[data-live-step] .shimmer-text"
  await until(`document.querySelectorAll(${JSON.stringify(rows)}).length >= 3`, "three running rows")
  sweeping(await readSweeps(rows, "running"), "a running call")
  assert.equal(await evaluate("document.querySelectorAll('[data-live-step] .activity-orb, [data-live-step] canvas').length"), 0, "a running call's only signal is its sweep: no orb")
  assert.equal(await evaluate("document.querySelectorAll('.lucide-activity, .activity-meter').length"), 0, "nothing draws a heartbeat")

  // A spinner and the rail's working fin, which runs on the shared clock: at the timeline's own point of its loop.
  const spinner = "[data-fixture=spinner] [data-spinner]"
  const fin = "[data-fixture=status-marks] [data-live-mark=working] .live-mark-body"
  const inPhase = `(() => { const animation = document.querySelector(${JSON.stringify(fin)}).getAnimations()[0]; const period = animation.effect.getComputedTiming().duration; return Math.abs((animation.currentTime % period) - (document.timeline.currentTime % period)) < 20 })()`
  moving(await read(spinner), "a spinner", "spinner-turn")
  moving(await read(fin), "the working fin", "live-mark-bob")
  const loading = await readGlint("running")
  assert.ok(loading.name === "mako-skeleton-glint" && loading.moved > 200, `a loading bar's glint moves: ${JSON.stringify(loading)}`)
  assert.ok((await pictures(fin)) > 1, "the working fin moves")
  assert.equal(await evaluate(inPhase), true, "the fin runs on the shared clock")
  // Each moves 30 times a second, not at the display's rate, on one grid of steps: every loop's steps fall on the same
  // frames, so the compositor draws the marks on screen together, 30 times a second.
  const steps = await evaluate(`[...document.querySelectorAll(${JSON.stringify(`${spinner}, [data-fixture=status-marks] .live-mark`)})].flatMap((element) => element.getAnimations({ subtree: true })).filter((animation) => animation.playState === "running").map((animation) => {
    const { duration, easing } = animation.effect.getTiming()
    return { name: animation.animationName, duration, easing, start: animation.startTime }
  })`)
  assert.ok(steps.length >= 3, `the spinner and the working marks run: ${JSON.stringify(steps)}`)
  for (const each of steps) {
    assert.equal(each.easing, `steps(${Math.round((each.duration * 30) / 1000)})`, `${each.name} steps 30 times a second: ${each.easing} over ${each.duration} ms`)
    const offGrid = Math.abs(each.start - Math.round(each.start / (1000 / 30)) * (1000 / 30))
    assert.ok(offGrid < 0.01, `${each.name} starts on the steps' grid: ${each.start}`)
  }
  assert.ok((await pictures(fin, 8)) > 1, "stepped, the working fin still moves")

  // Covered or minimized, they rest; shown again, every one moves again.
  await visibility("hidden")
  stillSweeps(await readSweeps(rows, "paused"), "a running call, hidden")
  resting(await read(spinner, "paused"), "a spinner, hidden")
  resting(await read(fin, "paused"), "the working fin, hidden")
  assert.equal((await readGlint("paused")).moved, 0, "a loading bar's glint, hidden, stands still")
  await visibility("visible")
  sweeping(await readSweeps(rows, "running"), "a running call, shown again")
  moving(await read(spinner), "a spinner, shown again", "spinner-turn")
  moving(await read(fin), "the working fin, shown again", "live-mark-bob")
  assert.ok((await readGlint("running")).moved > 200, "a loading bar's glint, shown again, moves")
  assert.equal(await evaluate(inPhase), true, "shown again, the fin is back on the shared clock rather than where it rested")

  // Unattended (no focus, and no pointer, key or wheel in the window, here for 300 ms rather than two minutes), they
  // rest, since a window covered by others still reads visible; the pointer over it moves them again.
  const attendedFor = (ms) => evaluate(`import("/src/lib/visible-animation.ts").then((gate) => (gate.setUnattendedAfter(${ms}), true))`)
  await attendedFor(300)
  await pause(600)
  stillSweeps(await readSweeps(rows, "paused"), "a running call, unattended")
  resting(await read(spinner, "paused"), "a spinner, unattended")
  resting(await read(fin, "paused"), "the working fin, unattended")
  // A hidden test window takes no real pointer; the event the gate listens for stands in for one. Read at once: 300 ms
  // later this window is unattended again.
  const woken = await evaluate(`(() => {
    document.body.dispatchEvent(new PointerEvent("pointermove", { bubbles: true }))
    return [...document.querySelectorAll(${JSON.stringify(`${rows}, ${spinner}`)})].map((element) => getComputedStyle(element).getPropertyValue("--visible-animation-state").trim())
  })()`)
  assert.ok(woken.length > 3 && woken.every((state) => state === "running"), `pointed at, every running call and the spinner move again: ${woken}`)
  await attendedFor(120_000)
  sweeping(await readSweeps(rows, "running"), "a running call, attended again")
  moving(await read(spinner), "a spinner, attended again", "spinner-turn")

  // Covered, as the desktop app reads it on a Mac (`window-cover-electron.ts`), they rest at once; in view they move,
  // and while the app says either, the unattended stand-in stays off. Said nothing again, the stand-in is back.
  const coveredAs = (value) => evaluate(`import("/src/lib/visible-animation.ts").then((gate) => (gate.setWindowCovered(${JSON.stringify(value)}), true))`)
  await coveredAs(true)
  stillSweeps(await readSweeps(rows, "paused"), "a running call, covered")
  resting(await read(spinner, "paused"), "a spinner, covered")
  resting(await read(fin, "paused"), "the working fin, covered")
  await coveredAs(false)
  await attendedFor(300)
  await pause(600)
  sweeping(await readSweeps(rows, "running"), "a running call, in view without focus past the stand-in's wait")
  moving(await read(spinner), "a spinner, in view without focus past the stand-in's wait", "spinner-turn")
  await coveredAs(null)
  await pause(600)
  resting(await read(spinner, "paused"), "a spinner, the stand-in back and unattended")
  await attendedFor(120_000)
  moving(await read(spinner), "a spinner, attended again", "spinner-turn")

  // Scrolled out of view the rows rest; scrolled back they sweep again.
  const scroller = "document.querySelector('[data-live-step]').closest('.scroll-fade-scroller')"
  await evaluate(`(() => { const spacer = document.createElement("div"); spacer.id = "animations-spacer"; spacer.style.height = "4000px"; ${scroller}.firstElementChild.append(spacer); ${scroller}.scrollTop = ${scroller}.scrollHeight; return true })()`)
  stillSweeps(await readSweeps(rows, "paused"), "a running call, scrolled away")
  await evaluate(`(() => { document.getElementById("animations-spacer").remove(); document.querySelector('[data-live-step]').scrollIntoView({ block: "center" }); return true })()`)
  sweeping(await readSweeps(rows, "running"), "a running call, scrolled back")

  // Agents started together sweep as one row.
  await evaluate("document.querySelector('[data-fixture=turn-agents]').click(), true")
  await until("Boolean(document.querySelector('[data-agent-group] .shimmer-text'))", "the agent group")
  sweeping(await readSweeps("[data-agent-group] .shimmer-text", "running"), "agents running")
  assert.equal(await evaluate("document.querySelectorAll('[data-live-step] .activity-orb, [data-live-step] canvas').length"), 0, "agents running carry no orb")

  // Reduced motion: the words stand still in their own colours, the spinner and the fin stand still.
  await reduceMotion(true)
  await pause(200)
  for (const mark of await readSweeps("[data-agent-group] .shimmer-text", "paused")) assert.ok(mark.places === 1 && mark.clip !== "text", "reduced motion: the words stand still, each part in its own colour")
  for (const mark of await read(spinner, null)) assert.ok(mark.running !== "running" || mark.moved === 0, "reduced motion: the spinner stands still")
  assert.equal(await pictures(fin), 1, "reduced motion: the fin stands still")
  await reduceMotion(false)

  console.log("Every mark of work in progress moves while it is seen, rests while it is not, and moves again when seen.")
  app.exit(0)
}
