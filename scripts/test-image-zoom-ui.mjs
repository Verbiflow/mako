import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { electronExit, guardElectronCheck } from "./lib/electron-check.mjs"
import { literal } from "./lib/page-code.mjs"
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, bringIntoView, capturedPage, frames, navigate, press, withMotion } from "./lib/test-window.mjs"

/**
 * Zooming a picture in the lightbox (`ZoomImage`, `src/components/viewer/zoom-surface.tsx`), with trusted input, on a
 * turn's screenshots as the transcript draws them (`scripts/media-shelf-browser.html`):
 *
 * - On the desk: a trackpad pinch out on a screenshot in the transcript (ctrl-wheels, as Chromium sends a pinch) opens
 *   the lightbox, and the window's own zoom never moves. There a pinch zooms at the cursor, the picture point under it
 *   staying under it; a two-finger scroll pans, never past an edge; a double-click goes back to fitted and in again at
 *   the point; ⌘+ and ⌘0 zoom and fit; Actual size and Fit press; an arrow on a fitted picture still steps to the next;
 *   a picture opened again starts fitted.
 * - On a phone (an iPhone's size, fingers): two fingers spread on a screenshot in the transcript open it in the
 *   viewer, which fills the screen, and never zoom the page; there two fingers spread on the picture zoom it about
 *   their middle and the page stays at its own scale; a double tap goes back to fitted and in again; and a fitted
 *   picture pulled down follows the finger and closes the viewer.
 *
 * Screenshots go to the printed directory, kept when it's MAKO_ZOOM_SHOTS. `--url <base>` uses a running Vite server.
 */

if (process.versions.electron) {
  void check().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const given = process.argv.indexOf("--url")
  const root = testScratch("mako-image-zoom-ui-", { given: process.env.MAKO_ZOOM_SHOTS })
  let server
  let base = given > 0 ? process.argv[given + 1] : undefined
  if (!base) {
    const { uiVite } = await import("./lib/ui-vite.mjs")
    server = await uiVite({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**"] } } })
    await server.listen()
    base = server.resolvedUrls.local[0]
  }
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-image-zoom-ui", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_UI_TEST_ROOT: root, MAKO_UI_TEST_URL: base }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((done, fail) => {
      child.once("error", fail)
      child.once("exit", (code, signal) => done(electronExit("The image zoom UI check", code, signal)))
    })
  } finally {
    await server?.close()
  }
  console.log(`UI evidence: ${root}`)
}

/** The device pixels to a CSS pixel the pages are drawn at, as on a Mac's screen. */
const SCALE = 2
const PICTURE = "[data-expanded-file-preview] [data-zoom-surface] img"
const SURFACE = "[data-expanded-file-preview] [data-zoom-surface]"
/**
 * The page's record of the input it has handled, for a check to wait on rather than a number of frames: every wheel's
 * size added up (Chromium may coalesce a busy page's wheels, never their sum), how many fingers came down or lifted
 * (never coalesced), and the fingers its last touch event had down. A check reads it between the page's tasks, so once
 * it shows an event, the page's own handlers for that event have run.
 */
const INPUT_SEEN = `window.__inputSeen ??= (() => {
  const seen = { wheel: 0, downsAndUps: 0, touches: null }
  addEventListener("wheel", (event) => { seen.wheel += Math.abs(event.deltaX) + Math.abs(event.deltaY) }, { capture: true, passive: true })
  for (const name of ["touchstart", "touchmove", "touchend", "touchcancel"]) {
    addEventListener(name, (event) => {
      if (name !== "touchmove") seen.downsAndUps++
      seen.touches = [...event.touches].map((touch) => [touch.clientX, touch.clientY])
    }, { capture: true, passive: true })
  }
  return seen
})(), true`

async function check() {
  const { app, BrowserWindow, screen } = await import("electron")
  const root = process.env.MAKO_UI_TEST_ROOT
  const base = process.env.MAKO_UI_TEST_URL.replace(/\/$/, "")
  app.setPath("userData", join(root, "profile"))
  withMotion(app)
  await app.whenReady()
  // Sized again once made: a CI Mac's 1024 × 768 screen cuts a window asked for larger (`atSize`).
  const window = atSize(new BrowserWindow({ width: 1280, height: 860, show: false, webPreferences: { backgroundThrottling: false } }), 1280, 860)
  const page = window.webContents
  const guard = guardElectronCheck({ app, page, name: "The image zoom UI check", ms: 180_000 })
  page.debugger.attach("1.3")
  const send = (method, params) => page.debugger.sendCommand(method, params)
  const evaluate = (code) => page.executeJavaScript(code)
  const capture = async (name) => {
    await evaluate("document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))")
    await writeFile(join(root, name), (await capturedPage(page)).toPNG())
  }
  const until = async (code, label = code) => {
    guard.at(label)
    const deadline = Date.now() + 20_000
    while (!(await evaluate(code).catch(() => false))) {
      if (Date.now() > deadline) {
        await capture("failure.png")
        throw new Error(`Timed out waiting for ${label}`)
      }
      await frames(page, 2)
    }
  }
  const load = async (path, width, height, mobile = false) => {
    await window.loadURL("about:blank")
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: SCALE, mobile })
    await send("Emulation.setTouchEmulationEnabled", mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false })
    await navigate(window, `${base}${path}`)
    await evaluate(INPUT_SEEN)
  }
  /**
   * The middle of a match of `selector` that's on screen, where a press or a wheel lands on it: one already in view
   * if there is (the transcript opens at its end), else the first, brought into view as a reader would.
   */
  const middleOf = async (selector) => {
    const onScreen = (pick) => `(() => {
      const nodes = [...document.querySelectorAll(${literal(selector)})]
      const node = ${pick}
      if (!node) return null
      const r = node.getBoundingClientRect()
      const point = { x: r.x + r.width / 2, y: r.y + r.height / 2 }
      const hit = document.elementFromPoint(point.x, point.y)
      return hit && node.contains(hit) ? point : null
    })()`
    const seen = await evaluate(onScreen("nodes.find((node) => { const r = node.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight })"))
    if (seen) return seen
    await bringIntoView(page, `document.querySelector(${literal(selector)})`)
    // The wheel that scrolled it there would carry on to the scroller, not the picture, until its gesture ends.
    await frames(page, 30)
    const point = await evaluate(onScreen("nodes[0]"))
    assert.ok(point, `${selector} is on screen and nothing covers its middle`)
    return point
  }
  /** The lightbox's picture: its drawn box, its box, its state, and whether it's at rest. */
  const picture = () => evaluate(`(() => {
    const image = document.querySelector(${literal(PICTURE)})
    const surface = document.querySelector(${literal(SURFACE)})
    if (!image || !surface || !image.complete || !image.naturalWidth) return null
    const r = image.getBoundingClientRect()
    const s = surface.getBoundingClientRect()
    return {
      rect: { x: r.x, y: r.y, width: r.width, height: r.height },
      box: { x: s.x + surface.clientLeft, y: s.y + surface.clientTop, width: surface.clientWidth, height: surface.clientHeight },
      fitted: { width: image.offsetWidth, height: image.offsetHeight },
      fit: image.dataset.imageFit,
      resting: !image.style.willChange,
      pageScale: visualViewport.scale,
    }
  })()`)
  const resting = (fit) => until(`(() => { const image = document.querySelector(${literal(PICTURE)}); return image && !image.style.willChange && image.dataset.imageFit === ${literal(fit)} })()`, `the picture at rest, ${fit}`)
  const scaleOf = (state) => state.rect.width / state.fitted.width
  /** Where `point` falls on the picture, as a share of its drawn width and height. */
  const share = (state, point) => ({ x: (point.x - state.rect.x) / state.rect.width, y: (point.y - state.rect.y) / state.rect.height })
  /** No edge of an overflowing picture inside its box. */
  const covers = (state) => {
    const { rect, box } = state
    const tolerance = 1
    const x = rect.width <= box.width + tolerance || (rect.x <= box.x + tolerance && rect.x + rect.width >= box.x + box.width - tolerance)
    const y = rect.height <= box.height + tolerance || (rect.y <= box.y + tolerance && rect.y + rect.height >= box.y + box.height - tolerance)
    return x && y
  }
  /**
   * Chromium scales a wheel sent here by the screen's own scale over the one emulated, so a CI Mac's 1× screen halves
   * it. Sent at `WHEEL` times its size, a wheel reaches the page at the size given.
   */
  const WHEEL = SCALE / screen.getDisplayMatching(window.getBounds()).scaleFactor
  /**
   * Wheels at `point`, stamped as a trackpad's hardware stamps them: 8 ms apart from now, or at `stamps` (ms since the
   * epoch). Returns once the page has handled them all, by the size of every wheel it saw added up (`INPUT_SEEN`), so
   * what's read next is what they did however late a busy runner hands them over, and whether or not it coalesced them.
   */
  const wheel = async (point, deltaY, { ctrl = false, deltaX = 0, times = 1, stamps } = {}) => {
    const before = await evaluate("window.__inputSeen.wheel")
    const start = Date.now()
    for (let at = 0; at < times; at++) {
      const timestamp = (stamps ? stamps[at] : start + at * 8) / 1000
      await send("Input.dispatchMouseEvent", { type: "mouseWheel", x: point.x, y: point.y, deltaX: deltaX * WHEEL, deltaY: deltaY * WHEEL, modifiers: ctrl ? 2 : 0, timestamp })
    }
    const each = Math.abs(deltaX) + Math.abs(deltaY)
    await until(`window.__inputSeen.wheel >= ${before + times * each - each / 4}`, `the page handled ${times} wheel${times === 1 ? "" : "s"}`)
  }
  const key = async (key, code, keyCode, modifiers = 0) => {
    await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code, windowsVirtualKeyCode: keyCode, modifiers })
    await send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: keyCode, modifiers })
  }
  const META = process.platform === "darwin" ? 4 : 2
  const opened = () => until(`Boolean(document.querySelector(${literal(PICTURE)})?.naturalWidth)`, "the lightbox's picture")
  /**
   * A pinch out on a thumbnail at `point`, which opens the lightbox. A trackpad's (`trackpad`) is eight small ⌃-wheels
   * stamped 8 ms apart, as Chromium hands over a real pinch, which open only once they add up; a mouse's is one ⌃-wheel
   * notch. Either opens however late a busy runner hands the page its wheels (a CI Mac handled these up to a second
   * after their stamps), since the page tells pinches apart by the wheels' own stamps. The wheels the page saw, how late it handled each after it was made, and what they landed on
   * go to the log, and into the error if it doesn't open.
   */
  const pinchOpen = async (point, { trackpad = false } = {}) => {
    await evaluate(`window.__zoomWheels = [], addEventListener("wheel", (event) => window.__zoomWheels.push({ stamp: Math.round(event.timeStamp), late: Math.round(performance.now() - event.timeStamp), ctrl: event.ctrlKey, deltaY: event.deltaY, mode: event.deltaMode, on: event.target.closest?.("button")?.getAttribute("aria-label") ?? event.target.tagName, prevented: event.defaultPrevented }), true), true`)
    // The trackpad made the whole pinch, 8 ms a wheel, before the page has any of it: so each wheel after the one that
    // opens the lightbox is the same pinch finishing, which never zooms what it opened (`ZoomPan.wheel`).
    if (trackpad) {
      const start = Date.now() - 64
      await wheel(point, -4, { ctrl: true, times: 8, stamps: Array.from({ length: 8 }, (_, at) => start + at * 8) })
    } else await wheel(point, -40, { ctrl: true })
    const seen = async () => JSON.stringify(await evaluate("window.__zoomWheels"))
    try {
      await opened()
    } catch (error) {
      throw new Error(`${error.message}; the page saw these wheels: ${await seen()}`, { cause: error })
    }
    const sizes = await evaluate("window.__zoomWheels.map((wheel) => wheel.deltaY)")
    assert.ok(sizes.length > 0 && sizes.every((size) => Math.abs(size - (trackpad ? -4 : -40)) < 0.5), `each wheel reached the page at the size sent: ${await seen()}`)
    console.log(`A ${trackpad ? "trackpad" : "mouse"} pinch opened the lightbox; the page saw these wheels: ${await seen()}`)
  }
  const LONE = "[data-inline-media=image] button"

  try {
    // On the desk.
    await load("/scripts/media-shelf-browser.html?scene=conversation", 1280, 860)
    await until(`Boolean(document.querySelector(${literal(LONE)}))`, "a screenshot in the transcript")
    const inline = await middleOf(LONE)
    // A picture drawn lazily loads once it's near the screen.
    await until(`Boolean(document.elementFromPoint(${inline.x}, ${inline.y})?.closest(${literal(LONE)})?.querySelector("img")?.naturalWidth)`, "the screenshot loaded")
    // A trackpad's pinch out on it opens the lightbox; the window never zooms.
    await pinchOpen(inline, { trackpad: true })
    assert.equal(page.getZoomFactor(), 1, "the window's zoom never moved")
    await resting("fit")
    let state = await picture()
    assert.equal(state.pageScale, 1, "nor the page's")
    assert.ok(Math.abs(scaleOf(state) - 1) < 0.01, "the lightbox opens fitted")
    await capture("desk-1-fitted.png")

    // A pinch at a point zooms there: the picture point under the cursor stays under it.
    const cursor = { x: state.rect.x + state.rect.width * 0.7, y: state.rect.y + state.rect.height * 0.35 }
    const under = share(state, cursor)
    await wheel(cursor, -6, { ctrl: true, times: 18 })
    await resting("zoomed")
    state = await picture()
    assert.ok(scaleOf(state) > 2, `a pinch out zooms well in: ${scaleOf(state)}`)
    const after = share(state, cursor)
    assert.ok(Math.abs(after.x - under.x) < 0.01 && Math.abs(after.y - under.y) < 0.01, `the point under the cursor stayed: ${JSON.stringify({ under, after })}`)
    assert.equal(page.getZoomFactor(), 1, "the window's zoom never moved")
    assert.equal(state.pageScale, 1)
    assert.ok(covers(state), "no gap opened at an edge")
    await capture("desk-2-pinched.png")

    // A two-finger scroll pans it, and stops at the edge.
    const before = state.rect
    await wheel(cursor, 0, { deltaX: 120 })
    state = await picture()
    assert.ok(state.rect.x < before.x - 60, `a scroll right moved the picture left: ${before.x} → ${state.rect.x}`)
    await wheel(cursor, 400, { deltaX: 400, times: 30 })
    state = await picture()
    assert.ok(covers(state), "however far it's scrolled, its edge stops at the box's")
    assert.ok(Math.abs(state.rect.x + state.rect.width - (state.box.x + state.box.width)) < 1.5, "at the right edge")
    await capture("desk-3-panned.png")

    // A double-click goes back to fitted, and another goes in at its point.
    await press(page, SURFACE, { clickCount: 2 })
    await resting("fit")
    state = await picture()
    assert.ok(Math.abs(scaleOf(state) - 1) < 0.01)
    await press(page, SURFACE, { clickCount: 2 })
    await resting("zoomed")

    // ⌘0 fits, ⌘+ zooms in, and the window's own zoom keys never reach the window.
    await key("0", "Digit0", 48, META)
    await resting("fit")
    await key("=", "Equal", 187, META)
    await resting("zoomed")
    state = await picture()
    assert.ok(Math.abs(scaleOf(state) - Math.SQRT2) < 0.02, `one ⌘+ is one step: ${scaleOf(state)}`)
    assert.equal(page.getZoomFactor(), 1)

    // Fit and Actual size press.
    await press(page, "[data-expanded-file-preview] button", { text: "Fit" })
    await resting("fit")
    await press(page, "[data-expanded-file-preview] button", { text: "Actual size" })
    // One picture pixel to one device pixel: its natural width over the `SCALE` device pixels a CSS pixel. A picture that
    // fitted already shows at that size, and Actual size leaves it fitted.
    const natural = await evaluate(`document.querySelector(${literal(PICTURE)}).naturalWidth`)
    const larger = natural / SCALE > state.fitted.width + 1
    await resting(larger ? "actual" : "fit")
    state = await picture()
    assert.ok(Math.abs(state.rect.width - Math.max(natural / SCALE, state.fitted.width)) < 2, `Actual size draws its pixels one to one: ${state.rect.width} for ${natural}`)
    assert.equal(await evaluate("[...document.querySelectorAll('[data-expanded-file-preview] button')].find((button) => button.textContent === 'Actual size')?.getAttribute('aria-pressed')"), "true", "Actual size reads pressed")
    await press(page, "[data-expanded-file-preview] button", { text: "Fit" })
    await resting("fit")

    // Closed zoomed, a picture opens again fitted.
    await wheel(cursor, -6, { ctrl: true, times: 10 })
    await resting("zoomed")
    await key("Escape", "Escape", 27)
    await until("!document.querySelector('[data-expanded-file-preview]')", "the lightbox closed")
    await press(page, LONE)
    await opened()
    await resting("fit")

    // Two pictures `show` showed together: an arrow on a zoomed one pans it, on a fitted one steps to the next, which
    // starts fitted. A mouse's ⌃-wheel on a grid's tile opens it too.
    await load("/scripts/media-shelf-browser.html?scene=show", 1280, 860)
    const TILE = "[data-media-tile] button"
    await until(`Boolean(document.querySelector(${literal(TILE)}))`, "the shown pictures' tiles")
    const tile = await middleOf(TILE)
    await until(`Boolean(document.elementFromPoint(${tile.x}, ${tile.y})?.closest(${literal(TILE)})?.querySelector("img")?.naturalWidth)`, "the tile loaded")
    await pinchOpen(tile)
    await resting("fit")
    assert.equal(page.getZoomFactor(), 1)
    const name = () => evaluate("document.querySelector('[data-expanded-file-preview]')?.getAttribute('data-expanded-file-preview')")
    const first = await name()
    state = await picture()
    const centre = { x: state.box.x + state.box.width / 2, y: state.box.y + state.box.height / 2 }
    await wheel(centre, -6, { ctrl: true, times: 18 })
    await resting("zoomed")
    await key("ArrowRight", "ArrowRight", 39)
    await key("ArrowLeft", "ArrowLeft", 37)
    await resting("zoomed")
    assert.equal(await name(), first, "an arrow on a zoomed picture pans it rather than leaving it")
    await key("0", "Digit0", 48, META)
    await resting("fit")
    // Toward whichever neighbour it has.
    const last = await evaluate("Boolean(document.querySelector('[data-expanded-file-preview] button[aria-label=\"Next attachment\"]')?.disabled)")
    await (last ? key("ArrowLeft", "ArrowLeft", 37) : key("ArrowRight", "ArrowRight", 39))
    await until(`document.querySelector('[data-expanded-file-preview]')?.getAttribute('data-expanded-file-preview') !== ${literal(first)}`, "the neighbouring picture")
    await opened()
    await resting("fit")

    // On a phone.
    await load("/scripts/media-shelf-browser.html?scene=conversation", 390, 844, true)
    await until(`Boolean(document.querySelector(${literal(LONE)}))`, "a screenshot in the phone's transcript")
    /**
     * Fingers at `points`, stamped `at` (ms since the epoch) as the screen stamps them: a gesture's touches are 16 ms
     * apart by their stamps, which is what a tap, a double tap and a flick are told by, however late the page gets
     * them.
     */
    const finger = (type, points, at) => send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })), timestamp: at / 1000 })
    /**
     * A gesture's touches, in order, each `[type, points]`, stamped 16 ms apart from now. Returns once the page has
     * handled them all (`INPUT_SEEN`): every finger down and up, and its last touch with the last points sent.
     */
    const gesture = async (steps) => {
      const before = await evaluate("window.__inputSeen.downsAndUps")
      const start = Date.now()
      for (const [at, [type, points]] of steps.entries()) await finger(type, points, start + at * 16)
      const downsAndUps = before + steps.filter(([type]) => type !== "touchMove").length
      const last = steps.at(-1)[0] === "touchEnd" ? [] : steps.at(-1)[1]
      await until(`(() => {
        const seen = window.__inputSeen, sent = ${JSON.stringify(last)}
        return seen.downsAndUps >= ${downsAndUps} && seen.touches?.length === sent.length && sent.every(([x, y], at) => Math.abs(seen.touches[at][0] - x) < 1 && Math.abs(seen.touches[at][1] - y) < 1)
      })()`, `the page handled the gesture ending ${JSON.stringify(steps.at(-1))}`)
    }
    const spread = (centre, from, by, steps) => Array.from({ length: steps }, (_, step) => {
      const half = from + (step + 1) * by
      return ["touchMove", [[centre.x - half, centre.y], [centre.x + half, centre.y]]]
    })
    // A single tap opens the same viewer and leaves the thumbnail available for another gesture.
    const tap = async ({ x, y }) => gesture([["touchStart", [[x, y]]], ["touchEnd", []]])
    await tap(await middleOf(LONE))
    await opened()
    await resting("fit")
    await tap(await middleOf('[aria-label="Close preview"]'))
    await until(`!document.querySelector("[data-expanded-file-preview]")`, "the phone viewer closed after a tap")
    // Two fingers spread on the screenshot in the transcript: Chrome on a phone sends no gesture event and no ⌃-wheel
    // for them, only touches, and without the thumbnail's own hold on them they zoomed the whole page.
    const thumb = await middleOf(LONE)
    await gesture([["touchStart", [[thumb.x - 20, thumb.y], [thumb.x + 20, thumb.y]]], ...spread(thumb, 20, 8, 8), ["touchEnd", []]])
    await opened()
    await resting("fit")
    state = await picture()
    assert.equal(state.pageScale, 1, "a pinch on the transcript's screenshot opened it and never zoomed the page")
    const screen = await evaluate("(() => { const r = document.querySelector('[data-expanded-file-preview]').getBoundingClientRect(); return [r.x, r.y, r.width, r.height, innerWidth, innerHeight] })()")
    assert.deepEqual(screen.slice(0, 4), [0, 0, screen[4], screen[5]], `on a phone the viewer is the whole screen: ${screen}`)
    await capture("phone-1-fitted.png")
    // Two fingers on the viewer's bar, above the picture, hold the page still too: the viewer is all the phone shows.
    const bar = await evaluate("(() => { const r = document.querySelector('[data-expanded-file-preview] h2, [data-expanded-file-preview] [data-slot=dialog-title]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()")
    await gesture([["touchStart", [[bar.x - 20, bar.y], [bar.x + 20, bar.y]]], ...spread(bar, 20, 8, 8), ["touchEnd", []]])
    // Handled, and drawn: a pinch the page let through would have zoomed it by now.
    await frames(page, 10)
    assert.equal(await evaluate("visualViewport.scale"), 1, "a pinch on the viewer's bar never zooms the page behind it")
    const middle = { x: state.rect.x + state.rect.width / 2, y: state.rect.y + state.rect.height / 2 }
    // Two fingers spread from 30 px either side of the middle to 120 px, still down.
    await gesture([["touchStart", [[middle.x - 30, middle.y], [middle.x + 30, middle.y]]], ...spread(middle, 30, 9, 10)])
    state = await picture()
    assert.ok(Math.abs(scaleOf(state) - 4) < 0.05, `fingers four times as far apart, four times the size: ${scaleOf(state)}`)
    await capture("phone-2-pinching.png")
    await gesture([["touchEnd", []]])
    await resting("zoomed")
    state = await picture()
    assert.equal(state.pageScale, 1, "the page never zoomed")
    assert.ok(covers(state), "no gap opened at an edge")
    await capture("phone-3-pinched.png")

    // A double tap goes back to fitted, and in again: two taps 16 ms long, 16 ms apart, by their stamps.
    const doubleTap = () => gesture([["touchStart", [[middle.x, middle.y]]], ["touchEnd", []], ["touchStart", [[middle.x, middle.y]]], ["touchEnd", []]])
    await doubleTap()
    await resting("fit")
    await doubleTap()
    // A double tap goes in to actual size, which on a phone is well past fitted.
    await resting("actual")
    state = await picture()
    assert.ok(scaleOf(state) > 1.5, `a double tap zooms in: ${scaleOf(state)}`)
    assert.equal(state.pageScale, 1)
    await capture("phone-4-double-tapped.png")

    // Fitted again, a finger pulls the picture down after it, and let go it closes the viewer, as Photos' does.
    await doubleTap()
    await resting("fit")
    const pull = [["touchStart", [[middle.x, middle.y]]], ...Array.from({ length: 10 }, (_, step) => ["touchMove", [[middle.x + step + 1, middle.y + (step + 1) * 20]]])]
    await gesture(pull)
    state = await picture()
    assert.ok(state.rect.y > middle.y - state.rect.height / 2 + 100 && scaleOf(state) < 1, `the picture follows the finger down, smaller: ${JSON.stringify(state.rect)}`)
    await capture("phone-5-pulling.png")
    // Its release closes the viewer, its touch's target with it, so the page's record never sees that touch end: what
    // it did is the wait.
    await finger("touchEnd", [], Date.now())
    await until(`!document.querySelector("[data-expanded-file-preview]")`, "the viewer closed")
    assert.equal(await evaluate("visualViewport.scale"), 1)
    await load("/scripts/media-shelf-browser.html?scene=phone-collections", 390, 844, true)
    await until('document.querySelectorAll("figure[data-copy-file] > [data-media-tile] img").length === 2', "two captioned thumbnails")
    const captions = await evaluate('Array.from(document.querySelectorAll("figcaption"), node => node.lastChild.textContent)')
    assert.deepEqual(captions, ["Sign-in keeps its own layout.", "The new invoice button is on the right.", "Screens after the navigation change."])
    await until('document.querySelector("[data-inline-media=video] video")?.preload === "none"', "a video waits for play without a poster")
    assert.equal(await evaluate('document.querySelectorAll("[data-media-tile] video, iframe").length'), 0)
    await capture("phone-6-collections.png")
    await press(page, '[data-media-tile] [aria-label="Open sign-in-flow.mp4"]', { touch: true })
    await until('document.querySelector("[data-phone-viewer] video")?.controls', "a posterless tile opens the player")
    await page.executeJavaScript('document.querySelector("[data-phone-viewer] video").play().then(() => true)', true)
    await until('document.querySelector("[data-phone-viewer] video")?.currentTime > 0', "video playback advances")
    await press(page, '[aria-label="Close preview"]', { touch: true })
    await until('!document.querySelector("[data-phone-viewer]")', "the video closes")
    for (const name of ["report.html", "signups.html"]) {
      await press(page, `[aria-label="Show ${name}"]`, { touch: true })
      await until(`document.querySelector('[data-inline-page] iframe')?.title === ${literal("Page " + name)}`, "one tap opens " + name)
      assert.equal(await evaluate('document.querySelectorAll("iframe").length'), 1)
      assert.equal(await evaluate('document.querySelectorAll("[data-page-toggle]").length'), 0)
    }
    await press(page, '[aria-label="Show signups.html"]', { touch: true })
    await until('!document.querySelector("iframe")', "the selected chip closes the last page")
    // Hold only the originals. A reader can zoom and pan the tile immediately, even through rotation.
    const requests = []
    const paused = (_event, method, params) => {
      if (method === "Fetch.requestPaused") requests.push(params.requestId)
    }
    page.debugger.on("message", paused)
    await send("Fetch.enable", { patterns: [{ urlPattern: "*original", resourceType: "Image" }] })
    await load("/scripts/media-shelf-browser.html?scene=show&cold", 390, 844, true)
    await until(`[...document.querySelectorAll('${TILE} img')].filter(i => i.naturalWidth).length === 2`, "both thumbnails loaded")
    const preview = `document.querySelector('${SURFACE} canvas:not([hidden])')`
    const original = `document.querySelector('${PICTURE}')`
    await evaluate('addEventListener("click", () => performance.mark("tap"), {capture:true, once:true}), true')
    await press(page, TILE, { touch: true })
    await until(`${preview}?.offsetWidth && !${original}.complete`, "an immediate preview before original bytes")
    const elapsed = () => evaluate('performance.now() - performance.getEntriesByName("tap")[0].startTime')
    const usable = await elapsed()
    // Compare the rendered pixels, not just the size of a possibly blank canvas. This fixture is same-origin.
    const matchesTile = () => evaluate(`(() => {
      const layer = ${preview}
      const tile = [...document.querySelectorAll('${TILE} img')].find(img => img.alt === ${original}.alt)
      if (!tile) return false
      const reference = document.createElement("canvas")
      reference.width = layer.width
      reference.height = layer.height
      reference.getContext("2d").drawImage(tile, 0, 0, layer.width, layer.height)
      return reference.toDataURL() === layer.toDataURL()
    })()`)
    assert.ok(await matchesTile(), "the preview shows the selected thumbnail")
    await send("Emulation.setDeviceMetricsOverride", { width: 844, height: 390, deviceScaleFactor: SCALE, mobile: true })
    await until("innerWidth === 844", "landscape")
    // Landscape exposes the desktop controls. Actual size must use the original's dimensions even now.
    await press(page, "[data-expanded-file-preview] button", { text: "Actual size" })
    await resting("actual")
    await key("=", "Equal", 187, META)
    await resting("zoomed")
    await key("ArrowRight", "ArrowRight", 39)
    await until(`${preview}.getBoundingClientRect().x < (innerWidth - ${preview}.getBoundingClientRect().width) / 2 - 1`, "the preview pans")
    await resting("zoomed")
    await capture("phone-7-preview.png")
    const bounds = node => evaluate(`(() => { const {x,y,width,height} = ${node}.getBoundingClientRect(); return [x,y,width,height] })()`)
    const previewBounds = await bounds(preview)
    assert.equal(requests.length, 1, "only the selected original was requested")
    const released = await elapsed()
    await send("Fetch.continueRequest", { requestId: requests[0] })
    await until(`!${preview} && ${original}?.naturalWidth && getComputedStyle(${original}).opacity === "1"`, "decoded original replaces preview")
    console.log("Cold zoom milliseconds including controlled hold", { usable, released, full: await elapsed() })
    const fullBounds = await bounds(original)
    assert.ok(fullBounds.every((value, i) => Math.abs(value - previewBounds[i]) < 1), `zoom and pan survived decode: ${previewBounds} → ${fullBounds}`)
    assert.equal(requests.length, 1, "decoding did not fetch the original again")
    await capture("phone-8-original.png")
    await key("0", "Digit0", 48, META)
    await resting("fit")
    await press(page, '[aria-label="Next attachment"]:enabled, [aria-label="Previous attachment"]:enabled', { touch: true })
    await until(`${preview}?.offsetWidth && !${original}.complete`, "the next preview appears while its own original is held")
    assert.ok(await matchesTile(), "moving to the next entry borrows only its own pixels")
    await evaluate(`window.retiredImage = ${original}, true`)
    await press(page, '[aria-label="Close preview"]', { touch: true })
    await until('!window.retiredImage.isConnected && !window.retiredImage.hasAttribute("src")', "closing retires the pending original")
    await send("Fetch.disable")
    page.debugger.off("message", paused)
    console.log("image-zoom-ui: ok")
    guard.done()
    app.exit(0)
  } catch (error) {
    await capture("failure.png").catch(() => undefined)
    throw error
  }
}
