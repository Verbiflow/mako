/**
 * Text the page holds more of than it draws: a huge output shown whole draws only the lines near its box's view
 * (`WindowedLines`), so neither the find bar's DOM walk nor the browser's copy would see the rest. Each such element
 * registers a source here, which the find bar reads instead of its DOM, and which a copy reads for the part of a
 * selection that falls inside it, so search, select-all and copy still have the whole text.
 */

export interface FindSource {
  /** The whole text, as the offsets below count it. */
  readonly text: string
  /** The characters `[start, end)` as a DOM range while they're drawn; null while they aren't. */
  range(start: number, end: number): Range | null
  /** Draws the line holding `start` and scrolls the source's own box to it; its range once drawn. */
  reveal(start: number, end: number): Range | null
  /** The parts of the text drawn now, as `[start, end)` offsets, in order. */
  drawn(): ReadonlyArray<readonly [number, number]>
  /** The text offset a DOM boundary inside the source's element stands at. */
  offsetOf(node: Node, offset: number): number
}

/** Marks a source's element, so a walk over the page knows to read the source and skip what's drawn inside. */
export const FIND_SOURCE_ATTRIBUTE = "data-find-source"

const sources = new Map<Element, FindSource>()
const drawnListeners = new Set<(element: Element) => void>()

/** The source an element stands for, if it's one. */
export function findSourceOf(element: Element): FindSource | undefined {
  return sources.get(element)
}

/** Registers `element`'s whole text; the returned function takes it back. */
export function registerFindSource(element: Element, source: FindSource): () => void {
  sources.set(element, source)
  installCopy()
  return () => {
    if (sources.get(element) === source) sources.delete(element)
  }
}

/** Tells the find bar what a source draws changed, so it can light the matches now drawn. */
export function sourceDrew(element: Element): void {
  for (const listener of drawnListeners) listener(element)
}

export function onSourceDrew(listener: (element: Element) => void): () => void {
  drawnListeners.add(listener)
  return () => drawnListeners.delete(listener)
}

let copyInstalled = false

function installCopy() {
  if (copyInstalled || typeof document === "undefined") return
  copyInstalled = true
  document.addEventListener("copy", (event) => {
    const copied = selectedText()
    if (!copied || !event.clipboardData) return
    event.clipboardData.setData("text/plain", copied.text)
    event.clipboardData.setData("text/html", copied.html)
    event.preventDefault()
  })
}

/**
 * What a copy of the current selection holds when it crosses a source: the source's own text for the part inside
 * it, drawn or not, and the page's own reading (the selection's `toString`) for the parts outside. Undefined when the
 * selection touches no source, so the browser copies as it always does.
 */
export function selectedText(): { text: string; html: string } | undefined {
  const selection = document.getSelection()
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return undefined
  const range = selection.getRangeAt(0)
  const crossed = [...sources.keys()]
    .filter((element) => element.isConnected && range.intersectsNode(element))
    .sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
  if (!crossed.length) return undefined
  let text = ""
  let html = ""
  const outside = (piece: Range) => {
    if (piece.collapsed) return
    selection.removeAllRanges()
    selection.addRange(piece)
    const read = selection.toString()
    if (read && text && !text.endsWith("\n") && !read.startsWith("\n")) text += "\n"
    text += read
    const holder = document.createElement("div")
    holder.append(piece.cloneContents())
    html += holder.innerHTML
  }
  try {
    let from: [Node, number] = [range.startContainer, range.startOffset]
    for (const element of crossed) {
      const source = sources.get(element)!
      let start = 0
      if (element.contains(range.startContainer)) start = source.offsetOf(range.startContainer, range.startOffset)
      else {
        const piece = document.createRange()
        piece.setStart(...from)
        piece.setEndBefore(element)
        outside(piece)
      }
      const end = element.contains(range.endContainer) ? source.offsetOf(range.endContainer, range.endOffset) : source.text.length
      const inside = source.text.slice(start, Math.max(start, end))
      if (inside && text && !text.endsWith("\n")) text += "\n"
      text += inside
      html += `<pre>${escapeHtml(inside)}</pre>`
      const after = document.createRange()
      after.setStartAfter(element)
      from = [after.startContainer, after.startOffset]
    }
    const last = crossed.at(-1)!
    if (!last.contains(range.endContainer)) {
      const piece = document.createRange()
      piece.setStart(...from)
      piece.setEnd(range.endContainer, range.endOffset)
      outside(piece)
    }
  } finally {
    selection.removeAllRanges()
    selection.addRange(range)
  }
  return { text, html }
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>]/g, (char) => (char === "&" ? "&amp;" : char === "<" ? "&lt;" : "&gt;"))
}
