import { useLayoutEffect, useRef, type RefObject } from "react"
import { EXIT_GLIDE } from "@/components/ui/exit-motion"

/**
 * Rows that change place glide there instead of teleporting.
 *
 * Every rail row and header carries a `data-flip-key`. After each commit that
 * can have changed their order the rows' positions are read once; a row whose place in the list moved since
 * the previous commit is animated from where it was to where it is, over
 * transform only, so the main thread pays nothing while tokens land next
 * door. A row that was not there before arrives with the same short ease-out
 * the rest of the desk uses. Nothing animates on first fill, on a change of
 * scene (another view, a search) — those arrive, they do not move —
 * offscreen, or under reduced motion.
 *
 * **A place is measured inside the scrolled content, never on screen.** The
 * viewport rectangle was the whole bug behind the rail "jumping around":
 * scrolling moves every row's `getBoundingClientRect().top` without moving
 * any row relative to the others, so the next commit for any reason at all —
 * the minute timer, a thread reporting, the pointer entering and freezing the
 * order — read the scroll distance as a move and slid the entire visible list
 * back through it. Scroll the rail, then move the mouse into it, and the
 * whole column lurched. An offset within the content changes only when a row
 * actually changes place, which is the one thing worth animating.
 */
const FLIP = "rail-flip"
const MOVE_MS = 220
const ENTER_MS = 160
/** Past a folder's fold and a row's glide: when what a commit started has come to rest. */
const SETTLE_MS = 400
/** How far outside the scroller a row may sit and still be worth moving. */
const NEAR_PX = 80

let easeOut: string | null = null

function easing(): string {
  easeOut ??=
    getComputedStyle(document.documentElement).getPropertyValue("--ease-out").trim() ||
    "ease-out"
  return easeOut
}

/**
 * When the frame is idle. WebKit has no `requestIdleCallback` (Safari, every iPhone browser): there it's the next task,
 * which still lands after the commit's paint.
 */
const idleCallbacks = "requestIdleCallback" in globalThis
const whenIdle = (callback: () => void): number => (idleCallbacks ? requestIdleCallback(callback) : window.setTimeout(callback, 1))
const cancelIdle = (handle: number): void => (idleCallbacks ? cancelIdleCallback(handle) : window.clearTimeout(handle))

function reducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches
}

function measure(root: HTMLElement, nodes: HTMLElement[]) {
  const bounds = root.getBoundingClientRect()
  // The row's top within the scrolled content: what the scrollbar reveals,
  // not what the window happens to be showing.
  const origin = bounds.top - root.scrollTop
  const tops = new Map<string, number>()
  for (const node of nodes) {
    const key = node.dataset["flipKey"]
    if (key) tops.set(key, node.getBoundingClientRect().top - origin)
  }
  return { bounds, origin, tops }
}

/** A row on its way somewhere: here, or into the room a row that left gave up (`exit.tsx`). Its place is read once it's there. */
function gliding(node: HTMLElement): boolean {
  return node.getAnimations().some((running) => running.id === FLIP || running.id === EXIT_GLIDE)
}

interface Places {
  scene: string
  order: string
  tops: Map<string, number>
}

/**
 * Reads the rows' order and places as they stand now, for the next commit that moves one to start from. Not while a
 * row glides: its place would be read mid-way.
 */
function notePlaces(root: HTMLElement, previous: { current: Places | null }): void {
  const held = previous.current
  if (!held) return
  const nodes = [...root.querySelectorAll<HTMLElement>("[data-flip-key]")]
  if (nodes.some(gliding)) return
  previous.current = { scene: held.scene, order: nodes.map((node) => node.dataset["flipKey"] ?? "").join("\n"), tops: measure(root, nodes).tops }
}

/**
 * Most commits (a selection, a status pip, the minute timer) leave every
 * row where it was. `order` is the caller's word on that, whatever it draws
 * its rows from: one value while nothing that places a row has changed, and
 * the page is read only on a commit that brings a new one. Of those, most still leave the rows in
 * order. Reading each row's rectangle forces layout inside the commit, so
 * they only note the order, and the places are read again when the frame is
 * idle, ready for the next commit that moves a row. They're read once more
 * when what the commit started has settled (`SETTLE_MS`): a folder folding
 * away moves every row under it and takes its own rows out of the page
 * without another commit here, and places read before that would send those
 * rows gliding the next time anything moved. A commit that brings no new
 * `order` reads nothing itself, and asks for the same idle reading.
 */
export function useRowFlip<Order>(
  scroller: RefObject<HTMLElement | null>,
  scene: string,
  order: Order
): void {
  const previous = useRef<Places | null>(null)
  const refresh = useRef<number | null>(null)
  const settle = useRef<number | undefined>(undefined)
  useLayoutEffect(() => {
    const root = scroller.current
    if (!root) return
    window.clearTimeout(settle.current)
    settle.current = window.setTimeout(() => notePlaces(root, previous), SETTLE_MS)
    const nodes = [...root.querySelectorAll<HTMLElement>("[data-flip-key]")]
    const order = nodes.map((node) => node.dataset["flipKey"] ?? "").join("\n")
    if (refresh.current !== null) {
      cancelIdle(refresh.current)
      refresh.current = null
    }
    // Rows in the same order, a first fill or a new scene: nothing moves, and the places are read when the frame is
    // idle, never by forcing a layout inside the commit. At start that read was the whole desk's first layout, about a
    // sixth of the long task before the first Thread, and the rail's rows arriving read it again (`npm run audit:desk`,
    // `start`).
    if (previous.current?.scene !== scene) previous.current = null
    const before = previous.current
    if (!before || before.order === order) {
      refresh.current = whenIdle(() => {
        refresh.current = null
        if (previous.current !== before || nodes.some(gliding)) return
        previous.current = { scene, order, tops: measure(root, nodes).tops }
      })
      return
    }
    // A move still in flight would be measured mid-glide; settle it first.
    for (const node of nodes)
      for (const running of node.getAnimations())
        if (running.id === FLIP) running.cancel()
    const { bounds, origin, tops } = measure(root, nodes)
    previous.current = { scene, order, tops }
    if (document.hidden || reducedMotion()) return
    // Back to screen coordinates for the "is this worth animating" test: a
    // row nobody can see should not schedule an animation.
    const near = (top: number) =>
      top + origin >= bounds.top - NEAR_PX && top + origin <= bounds.bottom + NEAR_PX
    for (const node of nodes) {
      const key = node.dataset["flipKey"]
      if (!key) continue
      const now = tops.get(key)
      if (now === undefined) continue
      const was = before.tops.get(key)
      if (was === undefined) {
        // A folder opening brings its rows back as it unfolds: they come in with the fold, not each on its own.
        if (near(now) && !node.closest("[data-folding]"))
          node.animate(
            [
              { opacity: 0, transform: "translateY(4px)" },
              { opacity: 1, transform: "none" },
            ],
            { id: FLIP, duration: ENTER_MS, easing: easing() }
          )
        continue
      }
      const delta = was - now
      if (Math.abs(delta) < 1 || (!near(now) && !near(was))) continue
      node.animate(
        [{ transform: `translateY(${delta}px)` }, { transform: "none" }],
        { id: FLIP, duration: MOVE_MS, easing: easing() }
      )
    }
  }, [scroller, scene, order])
  useLayoutEffect(() => {
    const root = scroller.current
    if (!root || refresh.current !== null) return
    refresh.current = whenIdle(() => {
      refresh.current = null
      notePlaces(root, previous)
    })
  })
  useLayoutEffect(
    () => () => {
      if (refresh.current !== null) cancelIdle(refresh.current)
      window.clearTimeout(settle.current)
    },
    []
  )
}
