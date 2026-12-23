import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react"
import { flushSync } from "react-dom"
import { cn } from "@/lib/utils"
import { registerFindSource, sourceDrew, type FindSource } from "@/components/transcript/find-sources"
import {
  estimateParts,
  FIRST_METRICS,
  lineAt,
  PART_LINES,
  partSpan,
  partsInView,
  partTops,
  splitLines,
  type Metrics,
} from "@/components/transcript/output-lines"

function measure(box: HTMLElement): Metrics {
  const style = getComputedStyle(box)
  const fontSize = Number.parseFloat(style.fontSize) || 12
  const lineHeight = Number.parseFloat(style.lineHeight) || fontSize * 1.6
  const context = document.createElement("canvas").getContext("2d")
  let charWidth = fontSize * 0.6
  if (context) {
    context.font = style.font || `${style.fontSize} ${style.fontFamily}`
    charWidth = context.measureText("0".repeat(100)).width / 100 || charWidth
  }
  const width = box.clientWidth - (Number.parseFloat(style.paddingLeft) || 0) - (Number.parseFloat(style.paddingRight) || 0)
  return { lineHeight, charWidth, width: Math.max(width, charWidth * 20) }
}

/** A drawn part's height, from its element: what it measures laid out. */
const heightOf = (element: Element) => element.getBoundingClientRect().height

/** The parts `node`'s view needs at heights `by`, as an update that keeps the view it has when that's the same. */
function viewOf(node: HTMLElement, by: Float64Array) {
  const next = partsInView(by, node.scrollTop, node.scrollTop + node.clientHeight)
  return (now: { first: number; last: number }) => (now.first === next.first && now.last === next.last ? now : next)
}

/**
 * A huge output shown whole, as its own scroll box: the lines in view and a part past each edge are drawn, the rest
 * stands as room at the height it would take (estimated from its lines until drawn, measured after). It registers its
 * whole text as a find source, so the find bar searches it all and reveals a match wherever it is, and a copy of a
 * selection in it (⌘A inside it selects all of it) holds every line, drawn or not. A part holding the selection's
 * start stays drawn while the selection is dragged past it. `rows` draws a row per line for Console's tree.
 */
export function WindowedLines({ text, rows, className, label }: { text: string; rows: boolean; className?: string; label: string }) {
  const model = useMemo(() => splitLines(text), [text])
  const parts = Math.ceil(model.lines.length / PART_LINES)
  const box = useRef<HTMLPreElement>(null)
  /** The parts drawn now, by number: read by the find source and the measuring, never in render. */
  const drawnParts = useRef(new Map<number, HTMLElement>())
  /** Each part's height, for this text: estimated at the box's width until drawn, then as measured. */
  const [layout, setLayout] = useState(() => ({ text: model.text, heights: estimateParts(model.lines, FIRST_METRICS) }))
  const heights = layout.text === model.text ? layout.heights : estimateParts(model.lines, FIRST_METRICS)
  /** The parts in view and past them: first and last, inclusive. */
  const [view, setView] = useState(() => ({ first: 0, last: Math.min(parts - 1, 2) }))
  /** Parts kept drawn wherever the view is: the selection's start, and the find bar's match. */
  const [pinned, setPinned] = useState({ selection: -1, found: -1 })

  /** What the observers below read: the text and heights this render drew with. */
  const drew = useRef({ model, heights })
  useLayoutEffect(() => {
    drew.current = { model, heights }
  }, [model, heights])

  // Each drawn part measured as it lays out or changes size, before it's painted. A part above the view that measured
  // other than its room moves what's below it, so the box's scroll takes up the difference and the lines in view stay
  // put.
  const partObserver = useRef<ResizeObserver>(null)
  useLayoutEffect(() => {
    if (typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver((entries) => {
      const node = box.current
      const { model: now, heights: was } = drew.current
      if (!node) return
      const tops = partTops(was)
      let measured: Float64Array | undefined
      let above = 0
      for (const entry of entries) {
        const element = entry.target as HTMLElement
        const part = Number(element.dataset.outputPart)
        if (!element.isConnected || !(part < was.length)) continue
        const height = heightOf(element)
        if (Math.abs(height - was[part]!) < 0.5) continue
        if (tops[part + 1]! <= node.scrollTop + 0.5) above += height - was[part]!
        measured ??= Float64Array.from(was)
        measured[part] = height
      }
      if (above) node.scrollTop += above
      if (!measured) return
      drew.current = { model: now, heights: measured }
      setLayout({ text: now.text, heights: measured })
      setView(viewOf(node, measured))
    })
    // The parts drawn before it was made; those drawn after observe themselves.
    for (const element of drawnParts.current.values()) observer.observe(element)
    partObserver.current = observer
    return () => {
      observer.disconnect()
      partObserver.current = null
    }
  }, [])

  // The box's width and type, read as it's first laid out, before it's painted, and again whenever its width changes:
  // every part not drawn is estimated again at it; those drawn are read as they stand.
  useLayoutEffect(() => {
    const node = box.current
    if (!node) return
    let width = -1
    const fit = () => {
      const read = measure(node)
      if (Math.abs(read.width - width) < 1) return
      width = read.width
      const { model: now } = drew.current
      const estimated = estimateParts(now.lines, read)
      for (const [part, element] of drawnParts.current) if (part < estimated.length) estimated[part] = heightOf(element)
      drew.current = { model: now, heights: estimated }
      setLayout({ text: now.text, heights: estimated })
      setView(viewOf(node, estimated))
    }
    fit()
    if (typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(fit)
    observer.observe(node)
    return () => observer.disconnect()
  }, [model])

  // Once drawn, the find bar is told, so it lights the matches now on screen.
  useLayoutEffect(() => {
    if (box.current) sourceDrew(box.current)
  }, [view, pinned, heights, rows])

  // The part holding the selection's start stays drawn, so a selection dragged far past it isn't lost when its start
  // would scroll out of the drawn lines.
  useEffect(() => {
    const onSelection = () => {
      const node = box.current
      const anchor = document.getSelection()?.anchorNode
      const element = anchor && node?.contains(anchor) ? (anchor instanceof Element ? anchor : anchor.parentElement)?.closest<HTMLElement>("[data-output-part]") : null
      const part = element ? Number(element.dataset.outputPart) : -1
      setPinned((now) => (now.selection === part ? now : { ...now, selection: part }))
    }
    document.addEventListener("selectionchange", onSelection)
    return () => document.removeEventListener("selectionchange", onSelection)
  }, [])

  useEffect(() => {
    const node = box.current
    if (!node) return
    const range = (start: number, end: number): Range | null => {
      const line = lineAt(model.starts, start)
      const part = Math.floor(line / PART_LINES)
      const element = drawnParts.current.get(part)
      if (!element) return null
      const [base, length, textNode] = rows
        ? [model.starts[line]!, model.lines[line]!.length, element.children[line - part * PART_LINES]?.firstChild]
        : [partSpan(model, part)[0], partSpan(model, part)[1] - partSpan(model, part)[0], element.firstChild]
      if (!(textNode instanceof Text)) return null
      const found = document.createRange()
      found.setStart(textNode, Math.min(length, start - base))
      found.setEnd(textNode, Math.min(length, Math.max(start, end) - base))
      return found
    }
    const source: FindSource = {
      text: model.text,
      range,
      reveal(start, end) {
        const part = Math.floor(lineAt(model.starts, start) / PART_LINES)
        if (!drawnParts.current.has(part)) flushSync(() => setPinned((now) => ({ ...now, found: part })))
        else setPinned((now) => (now.found === part ? now : { ...now, found: part }))
        const found = range(start, end)
        if (!found) return null
        const at = found.getBoundingClientRect()
        const frame = node.getBoundingClientRect()
        if (at.top < frame.top || at.bottom > frame.bottom) node.scrollTop += at.top - frame.top - (frame.height - at.height) / 2
        return found
      },
      drawn: () => [...drawnParts.current.keys()].sort((a, b) => a - b).map((part) => partSpan(model, part)),
      offsetOf(target, offset) {
        if (target === node || (target instanceof HTMLElement && target.dataset.outputGap !== undefined)) {
          // Between the box's children: the next part's start, or the end of the text past the last.
          const after = target === node ? node.childNodes[offset] : offset === 0 ? target : target.nextSibling
          for (let child = after ?? null; child; child = child.nextSibling) {
            if (!(child instanceof HTMLElement)) continue
            const part = child.dataset.outputPart ?? child.dataset.outputGap
            if (part !== undefined) return partSpan(model, Number(part))[0]
          }
          return model.text.length
        }
        const holder = target instanceof Element ? target : target.parentElement
        const element = holder?.closest<HTMLElement>("[data-output-part]")
        if (!element || !node.contains(element)) return 0
        const part = Number(element.dataset.outputPart)
        const before = (container: Node) => {
          const piece = document.createRange()
          piece.setStart(container, 0)
          piece.setEnd(target, offset)
          return piece.toString().length
        }
        const [start, end] = partSpan(model, part)
        if (!rows) return Math.min(end, start + before(element))
        const row = holder?.closest<HTMLElement>("[data-tree-row]")
        if (!row) {
          // Between a part's rows: the start of the row after, or the end of the part's last line.
          const line = part * PART_LINES + offset
          return line < Math.min(model.lines.length, (part + 1) * PART_LINES) ? model.starts[line]! : end
        }
        const line = part * PART_LINES + [...element.children].indexOf(row)
        return model.starts[line]! + Math.min(model.lines[line]!.length, before(row))
      },
    }
    return registerFindSource(node, source)
  }, [model, rows])

  // ⌘A (Ctrl+A) in the box selects its whole output, as it would in a text view: a copy then holds every line.
  const onKeyDown = (event: KeyboardEvent<HTMLPreElement>) => {
    if (event.key.toLowerCase() !== "a" || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return
    event.preventDefault()
    event.stopPropagation()
    document.getSelection()?.selectAllChildren(event.currentTarget)
  }

  const shown = new Set<number>()
  for (let part = view.first; part <= Math.min(view.last, parts - 1); part += 1) shown.add(part)
  for (const part of [pinned.selection, pinned.found]) if (part >= 0 && part < parts) shown.add(part)
  const children: ReactNode[] = []
  let next = 0
  const gap = (from: number, to: number) => {
    let height = 0
    for (let part = from; part < to; part += 1) height += heights[part]!
    children.push(<div key={`gap-${from}`} aria-hidden data-output-gap={from} style={{ height }} />)
  }
  for (const part of [...shown].sort((a, b) => a - b)) {
    if (part > next) gap(next, part)
    const lines = model.lines.slice(part * PART_LINES, (part + 1) * PART_LINES)
    children.push(
      <div
        key={part}
        data-output-part={part}
        ref={(element) => {
          if (!element) return
          drawnParts.current.set(part, element)
          partObserver.current?.observe(element)
          return () => {
            if (drawnParts.current.get(part) === element) drawnParts.current.delete(part)
            partObserver.current?.unobserve(element)
          }
        }}
      >
        {rows
          ? lines.map((line, index) => <span key={index} data-tree-row>{line || " "}</span>)
          : // A block ending in an empty line draws it only with a newline after it.
            `${lines.join("\n")}${lines.at(-1) === "" ? "\n" : ""}`}
      </div>
    )
    next = part + 1
  }
  if (next < parts) gap(next, parts)

  return (
    <pre
      ref={box}
      tabIndex={0}
      aria-label={label}
      data-find-source=""
      data-windowed-output=""
      onScroll={(event) => setView(viewOf(event.currentTarget, heights))}
      onKeyDown={onKeyDown}
      className={cn(className, "[overflow-anchor:none] focus-visible:outline-1 focus-visible:outline-focus")}
    >
      {children}
    </pre>
  )
}
