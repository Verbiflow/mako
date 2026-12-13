import { useLayoutEffect, useRef, useState, type RefObject } from "react"
import type { CodeViewScrollTarget, SelectedLineRange } from "@pierre/diffs"
import type { CodeViewHandle } from "@pierre/diffs/react"
import type { LineMatch, MatchEnd } from "@/lib/review-matches"

export function lines(end: MatchEnd, length: number) {
  return `${end.start}–${end.start + length - 1}`
}

export function describe(match: LineMatch) {
  return `${match.there.path} · ${match.there.side === "additions" ? "added" : "removed"} lines ${lines(match.there, match.length)}`
}

type Viewer = NonNullable<ReturnType<CodeViewHandle<undefined>["getInstance"]>>
type Target = Extract<CodeViewScrollTarget, { type: "item" | "line" }>
export interface ReviewFocus {
  field?: string
  button?: string
}
export function reviewFocus(): ReviewFocus {
  const active = document.activeElement
  const data = active instanceof HTMLElement ? active.dataset : undefined
  return { field: data?.reviewField, button: data?.reviewMatch }
}

interface Place extends ReviewFocus {
  target: Target
  selection: { id: string; range: SelectedLineRange } | null
}
interface Visit {
  revision: symbol
  view: string
  history: Place[]
  place: Place
  announcement: string
}

/** Save the actual row at the viewport edge. A document offset is wrong as soon as an earlier
 * preview opens, or a long line above this one wraps at a different width. */
function remember(viewer: Viewer, header: number, focus = reviewFocus()): Place | undefined {
  const top = viewer.getScrollTop()
  const selection = viewer.getSelectedLines()
  for (const item of viewer.getRenderedItems()) {
    const y = viewer.getTopForItem(item.id)
    if (y === undefined || y + item.element.offsetHeight <= top) continue
    const line = y < top && item.type === "diff" ? item.instance.getNumericScrollAnchor(top - y + header) : undefined
    const target: Target = line
      ? { type: "line", id: item.id, align: "start", side: line.side, lineNumber: line.lineNumber, offset: y + line.top - top - header }
      : { type: "item", id: item.id, align: "start", offset: y - top }
    return { target, selection, ...focus }
  }
}

export function useReviewJumps(handle: RefObject<CodeViewHandle<undefined> | null>, stream: RefObject<HTMLDivElement | null>, revision: symbol, view: string, header: number, entries: ReadonlyMap<string, unknown>, open: (path: string) => void) {
  const [last, setLast] = useState<Visit>()
  const visit = last?.revision === revision && last.view === view ? last : undefined
  const previous = visit?.history.at(-1)
  const revisit = useRef<(() => void) | null>(null)
  useLayoutEffect(() => {
    revisit.current?.()
  }, [entries])
  const projected = useRef<Place["selection"]>(null)

  const jump = (path: string, match?: LineMatch, focus?: ReviewFocus) => {
    const viewer = handle.current?.getInstance()
    if (!viewer?.getItem(path)) return
    const source = remember(viewer, header, focus)
    const history = source ? [...(visit?.history ?? []).slice(-11), source] : []
    const place: Place = match ? {
      target: { type: "line", id: path, side: match.there.side, lineNumber: match.there.start, align: "start", offset: 12 },
      selection: { id: path, range: { side: match.there.side, start: match.there.start, end: match.there.start + match.length - 1, endSide: match.there.side } },
    } : { target: { type: "item", id: path, align: "start" }, selection: viewer.getSelectedLines() }
    open(path)
    setLast({ revision, view, history, place, announcement: match ? `Matching lines in ${describe(match)}` : path })
  }
  const back = () => {
    if (!previous || !visit) return
    setLast({ revision, view, history: visit.history.slice(0, -1), place: previous, announcement: `Back to ${previous.target.id}` })
  }

  useLayoutEffect(() => {
    const viewer = handle.current?.getInstance()
    const root = stream.current
    if (!root || !viewer) return
    if (!visit) {
      if (projected.current && viewer.getSelectedLines() === projected.current) viewer.clearSelectedLines({ notify: false })
      projected.current = null
      return
    }
    const { target, field, button, selection } = visit.place
    // A match is a visual highlight, never a new comment selection.
    viewer.setSelectedLines(selection, { notify: false })
    projected.current = selection
    root.focus({ preventScroll: true })
    let frame = 0
    let lastTop: number | undefined
    let remaining = 0
    const settle = () => {
      const top = viewer.getTopForItem(target.id)
      const rows = viewer.getRenderedItems()
      const destination = rows.find((row) => row.id === target.id)
      const lineTop = target.type === "line" && destination?.type === "diff"
        ? destination.instance.getLinePosition(target.lineNumber, target.side)?.top : undefined
      const position = top === undefined ? undefined : top + (lineTop ?? 0)
      if (position !== undefined && (lastTop !== position || !destination)) {
        viewer.scrollTo({ ...target, behavior: "instant" })
        lastTop = position
      }
      if (destination && document.activeElement === root) {
        const control = field ? root.querySelector<HTMLElement>(`[data-review-field="${field}"]`)
          : button ? rows.find((row) => row.id === button)?.element.querySelector<HTMLElement>("[data-review-match]") : null
        if (control?.offsetHeight) control.focus({ preventScroll: true })
      }
      if (--remaining > 0) frame = requestAnimationFrame(settle)
    }
    // Header estimates can survive for a whole network round trip. Recheck on each actual
    // layout change, including delayed reads and resizing, until the person takes over.
    const recheck = () => {
      cancelAnimationFrame(frame)
      remaining = 3
      frame = requestAnimationFrame(settle)
    }
    const resize = new ResizeObserver(() => {
      lastTop = undefined
      recheck()
    })
    const stop = () => {
      resize.disconnect()
      revisit.current = null
      cancelAnimationFrame(frame)
    }
    revisit.current = recheck
    resize.observe(root)
    remaining = 3
    settle()
    const events = ["wheel", "pointerdown", "touchstart", "keydown"]
    for (const event of events) root.addEventListener(event, stop, true)
    return () => {
      stop()
      for (const event of events) root.removeEventListener(event, stop, true)
    }
  }, [handle, stream, visit])

  return { jump, highlight: visit?.place.selection, announcement: visit?.announcement, previous: previous?.target.id, back: previous ? back : undefined }
}
