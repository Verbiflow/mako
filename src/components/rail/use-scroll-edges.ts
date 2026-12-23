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
 * The mean of a ramp from 0 at an edge to 1 at `fade` px in, over a row from `near` to `far` px in: how much of the
 * row the edge's fade would have shown.
 */
function shownOf(near: number, far: number, fade: number): number {
  const area = (at: number) => (at <= 0 ? 0 : at <= fade ? (at * at) / (2 * fade) : fade / 2 + at - fade)
  return far > near ? (area(far) - area(near)) / (far - near) : 1
}

/**
 * Read at most once a frame: on scroll, and when the list or any of its sections changes size or order, as a folder
 * opening or a row arriving does.
 *
 * A row at an edge with more beyond it fades by its own opacity, the share of it the edge's ramp would show. The list
 * had a CSS mask of that ramp, which fades the rows themselves over any look and the window's artwork alike; but a
 * masked list re-renders through a pass of its own each frame anything in it moves, and with its working marks moving a
 * working Apex held 186 MB more in the GPU process (`npm run audit:desk -- --phases layers`). Each line's place is read
 * when the list changes, not as it scrolls, so a scroll writes the opacity of the few rows at its edges and reads none.
 */
function watchEdges(node: HTMLElement): () => void {
  let frame = 0
  let lines: Line[] | null = null
  /** Each faded row's own opacity, which its fade multiplies, and the inline opacity it had, which it gets back. */
  let faded = new Map<HTMLElement, { own: number; inline: string }>()
  const measure = () => {
    const base = node.getBoundingClientRect().top - node.scrollTop
    const found: Line[] = []
    const walk = (parent: Element) => {
      for (const child of parent.children) {
        if (!(child instanceof HTMLElement)) continue
        const { top, height } = child.getBoundingClientRect()
        // A box with no height may still hold lines (`display: contents`).
        if (height > LINE || height === 0) walk(child)
        else found.push({ element: child, top: top - base, height })
      }
    }
    walk(node)
    return found
  }
  const clear = () => {
    for (const [element, { inline }] of faded) element.style.opacity = inline
    faded = new Map()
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
    const next = new Map<HTMLElement, { own: number; inline: string }>()
    for (const line of lines) {
      const start = line.top - top
      const end = start + line.height
      if (end <= 0 || start >= height) continue
      const shown = Math.min(above ? shownOf(start, end, FADE_ABOVE) : 1, below ? shownOf(height - end, height - start, FADE_BELOW) : 1)
      if (shown > 0.99) continue
      const was = faded.get(line.element) ?? { own: Number(getComputedStyle(line.element).opacity), inline: line.element.style.opacity }
      next.set(line.element, was)
      line.element.style.opacity = (was.own * shown).toFixed(3)
    }
    for (const [element, { inline }] of faded) if (!next.has(element)) element.style.opacity = inline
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
