import { useCallback, useRef, type RefCallback, type RefObject } from "react"

/**
 * A list's ref that marks which of its edges have rows beyond them (`data-more-above`, `data-more-below`), so its
 * stylesheet fades only those: the callback goes on the list, the object is for code that reads it. A ref callback, not
 * an effect, so a list that mounts after its component (an Overview waiting on its first Fin) is watched once it's there.
 */
export function useScrollEdges<T extends HTMLElement>(): [RefObject<T | null>, RefCallback<T>] {
  const scroller = useRef<T>(null)
  const watch = useCallback(
    (node: T) => {
      scroller.current = node
      const stop = watchEdges(node)
      return () => {
        stop()
        scroller.current = null
      }
    },
    []
  )
  return [scroller, watch]
}

/** How far in from an edge with rows beyond it a row has faded out entirely, in px: less above, where the list starts. */
const FADE_ABOVE = 16
const FADE_BELOW = 24
/** A box this tall or shorter is one line of the list (a row, a heading), faded as one; a taller one holds lines. */
const LINE = 48

interface Line {
  element: HTMLElement
  /** Its top in the list's content, and its height, in px. */
  top: number
  height: number
}

/**
 * A row's own fade, from `start` to `end` px down the list's box of `height`: the list's edge ramp (0 at an edge with
 * more beyond it, 1 at `FADE_ABOVE` or `FADE_BELOW` px in) over the row alone, as a gradient in the row's own px, or
 * null where the ramp doesn't reach it. The stops are the row's ends and each bend of the ramp inside it.
 */
function rowFade(start: number, end: number, height: number, above: boolean, below: boolean): string | null {
  const shown = (at: number) =>
    Math.max(0, Math.min(1, above ? at / FADE_ABOVE : 1, below ? (height - at) / FADE_BELOW : 1))
  const bends = [start, end, ...(above ? [0, FADE_ABOVE] : []), ...(below ? [height - FADE_BELOW, height] : [])]
    .filter((at) => at >= start && at <= end)
    .sort((a, b) => a - b)
  if (bends.every((at) => shown(at) > 0.995)) return null
  const stops = bends.map((at) => `rgb(0 0 0 / ${shown(at).toFixed(3)}) ${(at - start).toFixed(1)}px`)
  return `linear-gradient(to bottom, ${stops.join(", ")})`
}

/**
 * Read at most once a frame: on scroll, and when the list or any of its sections changes size or order, as a folder
 * opening or a row arriving does.
 *
 * A row at an edge with more beyond it fades through a gradient of its own, the edge's ramp over that row alone, so the
 * list reads as it did under one mask of the ramp: text fades out before the edge cuts it, over any look and the
 * window's artwork alike. The list itself has no mask: a masked list re-renders through a pass of its own each frame
 * anything in it moves, and with its working marks moving a working Apex held 186 MB more in the GPU process (`npm run
 * audit:desk -- --phases layers`); the one to three rows at its edges are small. Each line's place is read when the
 * list changes, not as it scrolls, so a scroll writes the gradients of the rows at its edges and reads no layout.
 */
function watchEdges(node: HTMLElement): () => void {
  let frame = 0
  let lines: Line[] | null = null
  /** The rows wearing an edge's fade. */
  let faded = new Set<HTMLElement>()
  const measure = () => {
    const found: Line[] = []
    const walk = (parent: Element) => {
      for (const child of parent.children) {
        if (!(child instanceof HTMLElement)) continue
        const height = child.offsetHeight
        // A box with no height may still hold lines (`display: contents`).
        if (height > LINE || height === 0) walk(child)
        else {
          // The positioned scroller anchors layout offsets. A rectangle would cache a row's
          // mid-glide transform until the next layout change, fading an interior row.
          let top = child.offsetTop
          let ancestor = child.offsetParent
          while (ancestor instanceof HTMLElement && ancestor !== node) {
            top += ancestor.offsetTop + ancestor.clientTop
            ancestor = ancestor.offsetParent
          }
          if (ancestor === node) found.push({ element: child, top, height })
        }
      }
    }
    walk(node)
    return found
  }
  const clear = () => {
    for (const element of faded) element.style.maskImage = ""
    faded = new Set()
  }
  const read = () => {
    frame = 0
    const top = node.scrollTop
    const height = node.clientHeight
    const above = top > 0.5
    const below = node.scrollHeight - top - height > 0.5
    node.toggleAttribute("data-more-above", above)
    node.toggleAttribute("data-more-below", below)
    if (!above && !below) return clear()
    lines ??= measure()
    const next = new Set<HTMLElement>()
    for (const line of lines) {
      const start = line.top - top
      const end = start + line.height
      if (end <= 0 || start >= height) continue
      // Only edge rows need gradient stops. Skip allocating and sorting them for every full line on each frame.
      if ((!above || start >= FADE_ABOVE) && (!below || end <= height - FADE_BELOW)) continue
      const fade = rowFade(start, end, height, above, below)
      if (!fade) continue
      next.add(line.element)
      line.element.style.maskImage = fade
    }
    for (const element of faded) if (!next.has(element)) element.style.maskImage = ""
    faded = next
  }
  const soon = () => {
    frame ||= requestAnimationFrame(read)
  }
  const changed = () => {
    lines = null
    soon()
  }
  const sizes = new ResizeObserver(changed)
  const watch = () => {
    sizes.disconnect()
    sizes.observe(node)
    for (const section of node.children) sizes.observe(section)
  }
  const sections = new MutationObserver((records) => {
    if (records.some((record) => record.target === node)) watch()
    changed()
  })
  // The whole list, for rows that move within a section without changing its size.
  sections.observe(node, { childList: true, subtree: true })
  node.addEventListener("scroll", soon, { passive: true })
  watch()
  read()
  return () => {
    cancelAnimationFrame(frame)
    node.removeEventListener("scroll", soon)
    sections.disconnect()
    sizes.disconnect()
    clear()
  }
}
