import { PINCH_OPEN_DISTANCE, PINCH_OPEN_GAP_MS, PinchOpen, wheelPixels } from "../src/lib/pinch-open"
import assert from "node:assert/strict"
import {
  FIT,
  PINCH_IDLE_MS,
  ZoomPan,
  clampView,
  isZoomed,
  maxScale,
  panLimit,
  pinchFactor,
  projectFlick,
  rubberView,
  rubberband,
  stepScale,
  toggleTarget,
  zoomAround,
  type ZoomHost,
  type ZoomMeasure,
  type ZoomPointer,
  type ZoomView,
  type ZoomWheel,
} from "../src/lib/zoom-pan"

/**
 * Zooming a picture as Preview does (`src/lib/zoom-pan.ts`), with no window: the math of where a zoomed picture sits,
 * and every gesture `ZoomPan` reads (a trackpad pinch as ctrl-wheels, two-finger scroll, a mouse drag, a double-click,
 * the keys, a phone's two-finger pinch, a drag's flick, a double tap and a swipe down that closes a phone's viewer)
 * driven on a fake clock. What it looks like
 * on the page, on the desk and on a phone, is `test-image-zoom-ui.mjs`'s.
 */

const near = (actual: number, expected: number, message: string, tolerance = 0.01) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: ${actual} is not ${expected}`)

// A picture fitted at 1000 × 625 in a 1000 × 700 box. `large` has three times the pixels it's fitted with (a big
// screenshot), so Actual size is 3; `small` is already drawn at its own pixels, so Actual size is fitted.
const box = { width: 1000, height: 700 }
const fitted = { width: 1000, height: 625 }
const centre = { x: 500, y: 400 }
const large: ZoomMeasure = { viewport: box, content: fitted, centre, actual: 3 }
const small: ZoomMeasure = { viewport: box, content: fitted, centre, actual: 1 }

// The point under the cursor stays under it, whatever the scale.
{
  const anchor = { x: 200, y: -100 }
  const view = zoomAround(FIT, 2.5, anchor)
  // The picture point under the anchor before: (anchor - t) / s.
  const before = { x: (anchor.x - FIT.x) / FIT.scale, y: (anchor.y - FIT.y) / FIT.scale }
  const after = { x: (anchor.x - view.x) / view.scale, y: (anchor.y - view.y) / view.scale }
  near(after.x, before.x, "x under the cursor")
  near(after.y, before.y, "y under the cursor")
  const back = zoomAround(view, 1, anchor)
  near(back.x, 0, "zooming back out at the same point retraces x")
  near(back.y, 0, "zooming back out at the same point retraces y")
}

// A fitted picture can't be panned; a zoomed one pans only as far as keeps its edges at the box's.
{
  assert.deepEqual(panLimit(1, fitted, box), { x: 0, y: 0 })
  assert.deepEqual(panLimit(2, fitted, box), { x: 500, y: 275 })
  assert.deepEqual(clampView({ scale: 1, x: 120, y: -40 }, large), FIT, "a fitted picture stays centred")
  assert.deepEqual(clampView({ scale: 2, x: 900, y: -900 }, large), { scale: 2, x: 500, y: -275 })
  assert.equal(clampView({ scale: 0.4, x: 0, y: 0 }, large).scale, 1, "never smaller than fitted")
  assert.equal(clampView({ scale: 99, x: 0, y: 0 }, large).scale, maxScale(3), "never past the most it zooms")
  assert.equal(maxScale(1), 8)
  assert.equal(maxScale(4), 16, "a picture far larger than its box zooms to four times actual size")
}

// Past an edge it resists more the further it's pulled, and never runs away.
{
  const one = rubberband(50, 700)
  const two = rubberband(100, 700)
  assert.ok(one > 0 && one < 50, "it follows less than the finger")
  assert.ok(two > one && two - one < one, "and less the further it goes")
  assert.ok(rubberband(1e9, 700) < 700, "however far, never more than the box")
  assert.equal(rubberband(-50, 700), -one, "the same on either side")
  const pulled = rubberView({ scale: 2, x: 700, y: 0 }, large)
  assert.ok(pulled.x > 500 && pulled.x < 700, `a pan past the edge gives a little: ${pulled.x}`)
  const pinchedIn = rubberView({ scale: 0.5, x: 0, y: 0 }, large)
  assert.ok(pinchedIn.scale < 1 && pinchedIn.scale > 0.6, `a pinch below fitted gives a little: ${pinchedIn.scale}`)
}

// A double-click goes in to actual size where that's a real step, twice fitted otherwise, and back out from any zoom.
{
  const anchor = { x: 100, y: 50 }
  const into = toggleTarget(FIT, large, anchor)
  assert.equal(into.scale, 3, "a large picture goes to actual size")
  near((anchor.x - into.x) / into.scale, anchor.x, "at the point double-clicked")
  assert.equal(toggleTarget(FIT, small, anchor).scale, 2, "one already at its own size goes to twice")
  assert.deepEqual(toggleTarget({ scale: 1.3, x: 10, y: 0 }, large, anchor), FIT)
  const corner = toggleTarget(FIT, large, { x: 500, y: 350 })
  assert.deepEqual(corner, clampView(corner, large), "a double-click at a corner still leaves no gap")
}

// A key step stops at actual size on its way past.
{
  near(stepScale(1, 1, 3), Math.SQRT2, "one step in")
  assert.equal(stepScale(2.5, 1, 3), 3, "a step past actual size stops there")
  assert.equal(stepScale(3.5, -1, 3), 3, "on the way out too")
  near(stepScale(3, 1, 3), 3 * Math.SQRT2, "and goes on from it")
}

// Wheels in lines or pages count in pixels; a mouse's notch is a step, a pinch's deltas many small ones.
{
  assert.equal(wheelPixels(3, 1, 700), 48)
  assert.equal(wheelPixels(1, 2, 700), 700)
  assert.equal(pinchFactor(-100), pinchFactor(-32), "one notch is capped")
  assert.ok(pinchFactor(-4) > 1 && pinchFactor(4) < 1, "spread zooms in, pinch zooms out")
  near(pinchFactor(-4) * pinchFactor(4), 1, "and the same distance back retraces it")
  near(projectFlick(1), 499, "a flick of a pixel a millisecond coasts about 500 px", 1)
}

/** A page with a fake clock: frames run when `run` is called, timers when the clock passes them. */
function fakePage(measure: ZoomMeasure | null = large, reduced = false, pull?: ZoomHost["pull"]) {
  let time = 0
  let frames: (() => void)[] = []
  let timers: { at: number; callback: () => void; live: boolean }[] = []
  const drawn: { view: ZoomView; moving: boolean }[] = []
  const rests: ZoomView[] = []
  const host: ZoomHost = {
    measure: () => measure,
    render: (view, moving) => drawn.push({ view, moving }),
    rest: (view) => rests.push(view),
    now: () => time,
    frame(callback) {
      frames.push(callback)
      return frames.length
    },
    cancelFrame() {
      frames = []
    },
    timer(callback, ms) {
      const timer = { at: time + ms, callback, live: true }
      timers.push(timer)
      return () => { timer.live = false }
    },
    reducedMotion: () => reduced,
    pull,
  }
  const zoom = new ZoomPan(host)
  const advance = (ms: number) => {
    const end = time + ms
    while (time < end) {
      time = Math.min(end, time + 16)
      const due = timers.filter((timer) => timer.live && timer.at <= time)
      timers = timers.filter((timer) => !due.includes(timer))
      for (const timer of due) timer.callback()
      const now = frames
      frames = []
      for (const frame of now) frame()
    }
  }
  const pointer = (id: number, kind: ZoomPointer["kind"], clientX: number, clientY: number): ZoomPointer => ({ id, kind, button: 0, clientX, clientY, time })
  return {
    zoom,
    drawn,
    rests,
    advance,
    pointer,
    get time() { return time },
    settle() { advance(3000) },
    setMeasure(next: ZoomMeasure | null) { measure = next },
  }
}

/** A wheel, made at `timeStamp` on the page's clock: when the trackpad made it, not when the page handles it. */
function wheel(deltaY: number, clientX: number, clientY: number, ctrlKey: boolean, deltaX = 0, timeStamp = 0): ZoomWheel {
  return { deltaX, deltaY, deltaMode: 0, ctrlKey, clientX, clientY, timeStamp }
}

// A trackpad pinch (ctrl-wheels) zooms at the cursor, is the picture's and never the page's, and the point under the
// cursor stays there the whole way.
{
  const page = fakePage()
  const at = { x: 700, y: 300 }
  for (let i = 0; i < 20; i++) assert.equal(page.zoom.wheel(wheel(-5, at.x, at.y, true)), true, "the page never zooms")
  const view = page.zoom.view
  assert.ok(view.scale > 2.5, `twenty spreads zoom well in: ${view.scale}`)
  const anchor = { x: at.x - centre.x, y: at.y - centre.y }
  near((anchor.x - view.x) / view.scale, anchor.x, "the picture point under the cursor stays under it", 0.5)
  near((anchor.y - view.y) / view.scale, anchor.y, "on both axes", 0.5)
  assert.ok(page.drawn.at(-1)?.moving, "drawn as moving while the pinch goes on")
  page.settle()
  assert.equal(page.drawn.at(-1)?.moving, false, "at rest once the pinch stops")
  assert.ok(page.rests.length > 0, "and the controls hear where it rests")
  assert.deepEqual(page.zoom.view, clampView(page.zoom.view, large), "resting where it can rest")
}

// A pinch a busy renderer hands over late, its wheels made 8 ms apart but handled 300 ms apart, is still one pinch:
// the idle timer lets the picture settle between two of them (back to the middle, while it's no taller than its box),
// and the next carries on from where the pinch had got to, so the point under the cursor stays under it the whole way
// and it ends where the same pinch handled on time does (CI's Macs handled a pinch's wheels up to a second late).
{
  const at = { x: 700, y: 300 }
  const pinch = (late: number) => {
    const page = fakePage()
    for (let i = 0; i < 18; i++) {
      page.advance(late)
      page.zoom.wheel(wheel(-6, at.x, at.y, true, 0, i * 8))
    }
    page.settle()
    return page.zoom.view
  }
  const onTime = pinch(0)
  const late = pinch(300)
  assert.ok(late.scale > 2.5, `a late pinch zooms as far: ${late.scale}`)
  near(late.scale, onTime.scale, "to the same scale", 0.001)
  near(late.x, onTime.x, "and the same place", 0.5)
  near(late.y, onTime.y, "on both axes", 0.5)
  const anchor = { x: at.x - centre.x, y: at.y - centre.y }
  near((anchor.y - late.y) / late.scale, anchor.y, "the picture point under the cursor stayed under it", 0.5)
}

// Two pinches, a pause apart by their stamps, are two: the second starts from where the first settled, however soon
// the page handles it.
{
  const page = fakePage()
  for (let i = 0; i < 10; i++) page.zoom.wheel(wheel(10, 500, 400, true, 0, i * 8))
  page.settle()
  assert.deepEqual(page.zoom.view, FIT, "a pinch below fitted springs back")
  page.zoom.wheel(wheel(-5, 500, 400, true, 0, 72 + PINCH_IDLE_MS + 1))
  assert.ok(page.zoom.view.scale > 1, `the next zooms in from fitted, not from below it: ${page.zoom.view.scale}`)
}

// The pinch that opened the picture, still going when it opens, never zooms it: its wheels were made before the
// picture was, and those that follow on from them by their stamps are the same pinch. A pause, and the next pinch zooms.
{
  const page = fakePage()
  for (const stamp of [-24, -16, -8, 0, 8, 16]) assert.equal(page.zoom.wheel(wheel(-4, 600, 400, true, 0, stamp)), true, "held from the page")
  page.settle()
  assert.deepEqual(page.zoom.view, FIT, "the picture opens fitted")
  page.zoom.wheel(wheel(-6, 600, 400, true, 0, 16 + PINCH_IDLE_MS + 1))
  assert.ok(page.zoom.zoomed, "a pinch after a pause zooms")
}

// A scroll between two pinches ends the first: the next starts from where the scroll left the picture.
{
  const page = fakePage()
  for (let i = 0; i < 18; i++) page.zoom.wheel(wheel(-6, 500, 400, true, 0, i * 8))
  page.zoom.wheel(wheel(0, 500, 400, false, 40, 140))
  const scrolled = page.zoom.view
  page.zoom.wheel(wheel(-1, 500, 400, true, 0, 150))
  near(page.zoom.view.x, scrolled.x * pinchFactor(-1), "the pinch zooms the scrolled picture about the cursor", 0.5)
}

// A plain wheel on a fitted picture is the page's; on a zoomed one it pans, never past an edge.
{
  const page = fakePage()
  assert.equal(page.zoom.wheel(wheel(40, 500, 400, false)), false, "a fitted picture leaves a scroll to the page")
  page.zoom.doubleClick(500, 400)
  page.settle()
  assert.ok(page.zoom.zoomed)
  assert.equal(page.zoom.wheel(wheel(40, 500, 400, false, 30)), true, "a zoomed one takes it")
  near(page.zoom.view.x, -30, "two fingers right move the picture left, as a scroll does")
  near(page.zoom.view.y, -40, "and down moves it up")
  for (let i = 0; i < 200; i++) page.zoom.wheel(wheel(80, 500, 400, false, 80))
  assert.deepEqual(page.zoom.view, clampView(page.zoom.view, large), "however far it's scrolled, its edge stops at the box's")
  near(page.zoom.view.x, -panLimit(page.zoom.view.scale, fitted, box).x, "at the right edge")
}

// A pinch below fitted gives a little, and springs back to fitted once the fingers lift.
{
  const page = fakePage()
  for (let i = 0; i < 30; i++) page.zoom.wheel(wheel(10, 500, 400, true))
  const pinched = page.zoom.view.scale
  assert.ok(pinched < 1 && pinched > 0.6, `it resists: ${pinched}`)
  page.advance(200)
  assert.ok(page.zoom.moving, "springing back")
  page.settle()
  assert.deepEqual(page.zoom.view, FIT, "back to fitted")
}

// Pinching back out of a rubber-band retraces it: the raw pinch, not the resisting one, is what it follows.
{
  const page = fakePage()
  for (let i = 0; i < 10; i++) page.zoom.wheel(wheel(10, 500, 400, true))
  for (let i = 0; i < 10; i++) page.zoom.wheel(wheel(-10, 500, 400, true))
  near(page.zoom.view.scale, 1, "back where it started")
}

// A double-click goes in at the point, a second goes back out; the motion is a spring from where it's drawn.
{
  const page = fakePage()
  page.zoom.doubleClick(800, 600)
  page.advance(48)
  const midway = page.zoom.view.scale
  assert.ok(midway > 1 && midway < 3, `animated, not a jump: ${midway}`)
  page.settle()
  assert.equal(page.zoom.view.scale, 3)
  assert.deepEqual(page.zoom.view, clampView(page.zoom.view, large))
  page.zoom.doubleClick(800, 600)
  page.settle()
  assert.deepEqual(page.zoom.view, FIT)
}

// A second double-click while the first still springs back to fitted goes in again, as the browser sends it: two
// presses and then the double-click. Neither press catches the picture part way.
{
  const page = fakePage()
  const { zoom } = page
  const doubleClick = (x: number, y: number) => {
    for (let press = 0; press < 2; press++) {
      zoom.pointerDown(page.pointer(1, "mouse", x, y))
      zoom.pointerUp(page.pointer(1, "mouse", x, y))
    }
    zoom.doubleClick(x, y)
  }
  doubleClick(600, 400)
  page.settle()
  assert.equal(zoom.view.scale, 3)
  doubleClick(600, 400)
  page.advance(48)
  assert.ok(zoom.view.scale > 1.05, "still springing back")
  doubleClick(600, 400)
  page.settle()
  assert.equal(zoom.view.scale, 3, "and the double-click on its way out goes back in")
  // The same with a finger's double tap.
  page.advance(1000)
  const tap = (x: number, y: number) => {
    zoom.pointerDown(page.pointer(2, "touch", x, y))
    page.advance(16)
    zoom.pointerUp(page.pointer(2, "touch", x, y))
  }
  tap(600, 400)
  page.advance(80)
  tap(600, 400)
  page.advance(48)
  assert.ok(zoom.view.scale > 1.05 && zoom.view.scale < 3, "a double tap springs out")
  tap(600, 400)
  page.advance(80)
  tap(600, 400)
  page.settle()
  assert.equal(zoom.view.scale, 3, "and a second on its way out goes back in")
}

// Reduced motion: every change lands at once.
{
  const page = fakePage(large, true)
  page.zoom.doubleClick(500, 400)
  assert.equal(page.zoom.view.scale, 3, "no animation")
  assert.equal(page.zoom.moving, false)
}

// ⌘+ ⌘− ⌘0, and the arrows only while zoomed and only while they can move it.
{
  const page = fakePage()
  assert.equal(page.zoom.key("0"), false, "⌘0 on a fitted picture is the app's")
  assert.equal(page.zoom.key("ArrowRight"), false, "an arrow on a fitted picture is the gallery's")
  assert.equal(page.zoom.key("="), true)
  assert.equal(page.zoom.key("+"), true, "presses add up while it moves")
  page.settle()
  near(page.zoom.view.scale, 2, "two steps of √2")
  assert.equal(page.zoom.key("ArrowLeft"), true)
  page.settle()
  near(page.zoom.view.x, 64, "an arrow pans")
  for (let i = 0; i < 20; i++) { page.zoom.key("ArrowLeft"); page.settle() }
  assert.equal(page.zoom.key("ArrowLeft"), false, "an arrow that can't pan further goes on to the gallery")
  assert.equal(page.zoom.key("-"), true)
  page.settle()
  near(page.zoom.view.scale, Math.SQRT2, "⌘− steps back")
  assert.equal(page.zoom.key("0"), true)
  page.settle()
  assert.deepEqual(page.zoom.view, FIT, "⌘0 fits")
  for (let i = 0; i < 40; i++) page.zoom.key("+")
  page.settle()
  assert.equal(page.zoom.view.scale, maxScale(3), "⌘+ stops at the most it zooms")
  assert.equal(page.zoom.key("x"), false)
}

// Fit and Actual size, for the lightbox's buttons.
{
  const page = fakePage()
  page.zoom.actualSize()
  page.settle()
  assert.equal(page.zoom.view.scale, 3)
  page.zoom.fit()
  page.settle()
  assert.deepEqual(page.zoom.view, FIT)
}

// Two fingers on a phone pinch at their middle, and pan as their middle moves; lifting springs back inside.
{
  const page = fakePage()
  const { zoom, pointer } = page
  assert.equal(zoom.pointerDown(pointer(1, "touch", 400, 400)), true, "a finger is held to see if a second joins")
  assert.equal(zoom.pointerDown(pointer(2, "touch", 600, 400)), true)
  zoom.pointerMove(pointer(1, "touch", 300, 400))
  zoom.pointerMove(pointer(2, "touch", 700, 400))
  near(zoom.view.scale, 2, "fingers twice as far apart, twice the size")
  near(zoom.view.x, 0, "about their middle, the box's centre here", 0.5)
  zoom.pointerMove(pointer(1, "touch", 400, 450))
  zoom.pointerMove(pointer(2, "touch", 800, 450))
  near(zoom.view.x, 100, "their middle moving pans", 0.5)
  near(zoom.view.y, 50, "on both axes", 0.5)
  zoom.pointerUp(pointer(1, "touch", 400, 450))
  zoom.pointerMove(pointer(2, "touch", 850, 450))
  near(zoom.view.x, 150, "the finger left carries on panning", 0.5)
  zoom.pointerUp(pointer(2, "touch", 850, 450))
  page.settle()
  assert.deepEqual(zoom.view, clampView(zoom.view, large))
  assert.ok(zoom.zoomed)
}

// A finger's flick on a zoomed picture coasts on, and stops inside the box.
{
  const page = fakePage()
  const { zoom } = page
  zoom.doubleClick(500, 400)
  page.settle()
  const start = zoom.view.x
  zoom.pointerDown(page.pointer(1, "touch", 500, 400))
  for (let i = 1; i <= 5; i++) {
    page.advance(16)
    zoom.pointerMove(page.pointer(1, "touch", 500 - i * 16, 400))
  }
  const lifted = zoom.view.x
  near(lifted, start - 80, "tracked one to one", 0.5)
  zoom.pointerUp(page.pointer(1, "touch", 420, 400))
  page.advance(100)
  assert.ok(zoom.view.x < lifted - 20, `it coasts on after the finger lifts: ${zoom.view.x}`)
  page.settle()
  assert.deepEqual(zoom.view, clampView(zoom.view, large), "and stops at the edge at the latest")
}

// A phone's viewer closes by a swipe down, as Photos' does: a fitted picture follows the finger down, shrinking, and let
// go far enough or fast enough it closes the viewer; a short, slow pull springs back.
{
  const pulls = () => {
    const said = { progress: new Array<number>(), dismissed: 0 }
    const page = fakePage(large, false, { moved: (progress) => said.progress.push(progress), dismiss: () => { said.dismissed += 1 } })
    const drag = (to: { x: number; y: number }[], ms = 16) => {
      page.zoom.pointerDown(page.pointer(1, "touch", 500, 350))
      for (const point of to) {
        page.advance(ms)
        page.zoom.pointerMove(page.pointer(1, "touch", point.x, point.y))
      }
      page.zoom.pointerUp(page.pointer(1, "touch", to.at(-1)!.x, to.at(-1)!.y))
    }
    return { page, said, drag }
  }
  {
    const { page, said } = pulls()
    page.zoom.pointerDown(page.pointer(1, "touch", 500, 350))
    for (let step = 1; step <= 10; step++) {
      page.advance(40)
      page.zoom.pointerMove(page.pointer(1, "touch", 500 + step, 350 + step * 20))
    }
    near(page.zoom.view.y, 200, "the picture follows the finger down", 0.5)
    near(page.zoom.view.x, 10, "and across", 0.5)
    assert.ok(page.zoom.view.scale < 1, `shrinking as it goes: ${page.zoom.view.scale}`)
    near(said.progress.at(-1)!, 200 / 350, "the viewer is told how far, to fade with it")
    page.advance(100)
    page.zoom.pointerUp(page.pointer(1, "touch", 510, 550))
    assert.equal(said.dismissed, 1, "let go 200 px down, it closes")
  }
  {
    const { page, said, drag } = pulls()
    drag([{ x: 500, y: 380 }, { x: 500, y: 410 }], 80)
    assert.equal(said.dismissed, 0, "a short, slow pull doesn't close it")
    assert.equal(said.progress.at(-1), 0, "the viewer comes back")
    page.settle()
    assert.deepEqual(page.zoom.view, FIT, "and the picture springs back")
  }
  {
    const { said, drag } = pulls()
    drag([{ x: 500, y: 370 }, { x: 500, y: 390 }, { x: 500, y: 410 }])
    assert.equal(said.dismissed, 1, "a flick down closes it, however short")
  }
  {
    const { page, said, drag } = pulls()
    drag([{ x: 560, y: 360 }, { x: 640, y: 370 }])
    assert.deepEqual(page.zoom.view, FIT, "a finger moved across doesn't pull")
    drag([{ x: 500, y: 300 }, { x: 500, y: 200 }])
    page.settle()
    assert.deepEqual(page.zoom.view, FIT, "nor one moved up")
    assert.equal(said.dismissed, 0)
  }
  {
    const { page, said, drag } = pulls()
    page.zoom.doubleClick(500, 350)
    page.settle()
    drag([{ x: 500, y: 450 }, { x: 500, y: 600 }])
    assert.equal(said.dismissed, 0, "a zoomed picture pans down, it isn't pulled away")
    assert.equal(said.progress.length, 0)
  }
  {
    const { page, said } = pulls()
    page.zoom.pointerDown(page.pointer(1, "touch", 500, 350))
    page.advance(16)
    page.zoom.pointerMove(page.pointer(1, "touch", 500, 450))
    page.zoom.pointerDown(page.pointer(2, "touch", 600, 450))
    assert.equal(said.progress.at(-1), 0, "a second finger turns a pull into a pinch")
    page.zoom.pointerMove(page.pointer(2, "touch", 700, 450))
    page.zoom.pointerUp(page.pointer(2, "touch", 700, 450))
    page.zoom.pointerUp(page.pointer(1, "touch", 500, 450))
    page.settle()
    assert.equal(said.dismissed, 0)
  }
  {
    // Without a viewer that closes by a swipe (the desk's lightbox, the Files view), a finger never moves a fitted picture.
    const page = fakePage()
    page.zoom.pointerDown(page.pointer(1, "touch", 500, 350))
    page.advance(16)
    page.zoom.pointerMove(page.pointer(1, "touch", 500, 600))
    assert.deepEqual(page.zoom.view, FIT)
    page.zoom.pointerUp(page.pointer(1, "touch", 500, 600))
  }
}

// On an iPhone two fingers send pointers and Safari's gesture both: the pointers zoom the picture, and the gesture is
// still held, so the page never zooms under it.
{
  const page = fakePage()
  page.zoom.pointerDown(page.pointer(1, "touch", 400, 400))
  page.zoom.pointerDown(page.pointer(2, "touch", 600, 400))
  assert.equal(page.zoom.safariGesture("start", 1, 500, 400), true)
  assert.equal(page.zoom.safariGesture("change", 3, 500, 400), true)
  page.zoom.pointerMove(page.pointer(2, "touch", 700, 400))
  near(page.zoom.view.scale, 1.5, "the pointers alone zoom it")
}

// A double tap toggles at the tap; two taps too slow or too far apart don't.
{
  const page = fakePage()
  const { zoom } = page
  const tap = (x: number, y: number) => {
    zoom.pointerDown(page.pointer(1, "touch", x, y))
    page.advance(32)
    zoom.pointerUp(page.pointer(1, "touch", x, y))
  }
  tap(600, 400)
  page.advance(500)
  tap(600, 400)
  page.settle()
  assert.deepEqual(zoom.view, FIT, "too slow")
  tap(600, 400)
  page.advance(100)
  tap(700, 400)
  page.settle()
  assert.deepEqual(zoom.view, FIT, "too far apart")
  tap(600, 400)
  page.advance(100)
  tap(605, 402)
  assert.equal(zoom.recentTouch, true, "the browser's double-click after a double tap is known as a repeat")
  page.settle()
  assert.equal(zoom.view.scale, 3, "a double tap zooms in")
  page.advance(1000)
  tap(605, 402)
  page.advance(100)
  tap(605, 402)
  page.settle()
  assert.deepEqual(zoom.view, FIT, "and another zooms back out")
}

// A mouse drag pans a zoomed picture and does nothing to a fitted one.
{
  const page = fakePage()
  const { zoom } = page
  assert.equal(zoom.pointerDown(page.pointer(1, "mouse", 500, 400)), false, "a fitted picture leaves the mouse be")
  zoom.pointerUp(page.pointer(1, "mouse", 500, 400))
  zoom.doubleClick(500, 400)
  page.settle()
  assert.equal(zoom.pointerDown({ ...page.pointer(1, "mouse", 500, 400), button: 2 }), false, "a right button is the menu's")
  assert.equal(zoom.pointerDown(page.pointer(1, "mouse", 500, 400)), true)
  zoom.pointerMove(page.pointer(1, "mouse", 450, 380))
  near(zoom.view.x, -50, "the picture follows the mouse")
  near(zoom.view.y, -20, "on both axes")
  zoom.pointerMove(page.pointer(1, "mouse", -5000, 380))
  assert.deepEqual(zoom.view, clampView(zoom.view, large), "never past an edge")
  zoom.pointerUp(page.pointer(1, "mouse", -5000, 380))
}

// A new picture, a closed viewer: straight back to fitted. A box that grows keeps the zoom and the picture inside it.
{
  const page = fakePage()
  page.zoom.doubleClick(900, 700)
  page.settle()
  page.zoom.reset()
  assert.deepEqual(page.zoom.view, FIT)
  page.zoom.doubleClick(900, 700)
  page.settle()
  const before = page.zoom.view
  page.setMeasure({ ...large, viewport: { width: 2000, height: 1200 } })
  page.zoom.remeasure()
  assert.equal(page.zoom.view.scale, before.scale, "the zoom is kept")
  assert.deepEqual(page.zoom.view, clampView(page.zoom.view, { ...large, viewport: { width: 2000, height: 1200 } }), "and no gap opens")
}

// Before the picture has a size, nothing it's asked does anything.
{
  const page = fakePage(null)
  assert.equal(page.zoom.wheel(wheel(-10, 0, 0, true)), false)
  assert.equal(page.zoom.pointerDown(page.pointer(1, "touch", 0, 0)), false)
  assert.equal(page.zoom.key("+"), true, "a key is still the picture's, so the window behind it never zooms")
  assert.deepEqual(page.zoom.view, FIT)
}

// A pinch out on a thumbnail opens the viewer once it has gone far enough (`PinchOpen`): a trackpad's many small
// deltas add up, a pause between two wheels by their own stamps starts afresh, and a busy page handing them over late
// doesn't matter, since only their stamps are read.
{
  const page = 800
  // A trackpad's pinch: a wheel every 8 ms, 3 px each.
  const trackpad = (pinch: PinchOpen, from: number, count: number, deltaY = -3, every = 8) =>
    Array.from({ length: count }, (_, at) => pinch.wheel(deltaY, 0, from + at * every, page))
  {
    const pinch = new PinchOpen()
    const opened = trackpad(pinch, 1000, 12)
    const first = opened.indexOf(true)
    assert.equal(first, Math.floor(PINCH_OPEN_DISTANCE / 3), `small deltas add up past ${PINCH_OPEN_DISTANCE} px, then open: ${opened}`)
    assert.equal(opened.filter(Boolean).length, 1, "and open once, the pinch going on afterwards starting afresh")
  }
  {
    const pinch = new PinchOpen()
    assert.equal(pinch.wheel(-PINCH_OPEN_DISTANCE, 0, 0, page), false, "exactly the distance isn't past it")
    assert.equal(pinch.wheel(-1, 0, 8, page), true, "a pixel more is")
  }
  {
    const pinch = new PinchOpen()
    // Six wheels 8 ms apart: 18 px, the last stamped at 40 ms.
    assert.deepEqual(trackpad(pinch, 0, 6), [false, false, false, false, false, false], "18 px: not yet")
    const afresh = 40 + PINCH_OPEN_GAP_MS + 1
    assert.deepEqual(trackpad(pinch, afresh, 6), [false, false, false, false, false, false], "a pause past the gap by their stamps starts afresh")
    assert.equal(trackpad(pinch, afresh + 40 + PINCH_OPEN_GAP_MS, 4).includes(true), true, "a pause of exactly the gap carries on")
  }
  {
    // A renderer busy for 600 ms: twelve wheels the trackpad made 8 ms apart arrive together. Only their stamps count.
    const pinch = new PinchOpen()
    const stamps = Array.from({ length: 12 }, (_, at) => 5000 + at * 8)
    assert.equal(stamps.map((stamp) => pinch.wheel(-3, 0, stamp, page)).includes(true), true, "a late, bunched pinch still opens")
  }
  {
    const pinch = new PinchOpen()
    trackpad(pinch, 0, 6)
    assert.equal(trackpad(pinch, 48, 6, 3).includes(true), false, "a pinch in takes back what the pinch out gathered")
    assert.equal(trackpad(pinch, 96, 8).includes(true), false, "so the pinch out starts again from nothing")
    assert.equal(pinch.wheel(-2, 1, 200, page), true, "wheels in lines count 16 px a line")
    assert.equal(new PinchOpen().wheel(-0.05, 2, 0, page), true, "and in pages, the page's height")
    assert.equal(new PinchOpen().wheel(40, 0, 0, page), false, "a pinch in never opens")
  }
  {
    const pinch = new PinchOpen()
    trackpad(pinch, 1000, 6)
    assert.equal(pinch.wheel(-10, 0, 500, page), false, "a stamp from before the last (a new time origin) starts afresh")
    assert.equal(pinch.gesture(1.1), false)
    assert.equal(pinch.gesture(1.3), true, "Safari's pinch opens past 1.2")
  }
}

assert.equal(isZoomed({ scale: 1.0005, x: 0, y: 0 }), false, "a rounding error isn't a zoom")
console.log("zoom-pan: ok")
