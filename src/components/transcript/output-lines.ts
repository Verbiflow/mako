/**
 * A huge output's lines, as `WindowedLines` draws them in parts: where each line starts in the text, how tall each
 * part would stand before it's drawn, and which parts a scroll box's view needs.
 */

/**
 * Past this many lines an output shown whole draws only the lines near its box's view. Console draws a row per line:
 * a 60,000-line log was 60,000 nodes and nearly a second in one press; Reader's one text node laid out 3.5 MB at once.
 */
export const WINDOW_LINES = 1_000
/** Lines in a part: drawn, measured and kept together. */
export const PART_LINES = 64
/** Parts drawn past each edge of the box's view, so a scroll's next lines are there before they show. */
const OVERSCAN = 1

/** An output's lines, each with where it starts in the text. */
export interface OutputLines {
  text: string
  lines: string[]
  starts: Int32Array
}

export function splitLines(text: string): OutputLines {
  // As Console's rows always read it: a last newline ends the last line rather than starting an empty one.
  const whole = text.replace(/\n$/, "")
  const lines = whole.split("\n")
  const starts = new Int32Array(lines.length)
  for (let line = 1; line < lines.length; line += 1) starts[line] = starts[line - 1]! + lines[line - 1]!.length + 1
  return { text: whole, lines, starts }
}

/** How many lines `text` holds, counted without splitting it. */
export function lineCount(text: string): number {
  let count = 1
  for (let at = text.indexOf("\n"); at !== -1 && at < text.length - 1; at = text.indexOf("\n", at + 1)) count += 1
  return count
}

/** The line holding offset `at`. */
export function lineAt(starts: Int32Array, at: number): number {
  let low = 0
  let high = starts.length - 1
  while (low < high) {
    const middle = (low + high + 1) >> 1
    if (starts[middle]! <= at) low = middle
    else high = middle - 1
  }
  return low
}

/** A part's first line and the text offsets it covers, `[start, end)`. */
export function partSpan(model: OutputLines, part: number): readonly [number, number] {
  const first = part * PART_LINES
  const last = Math.min(model.lines.length, first + PART_LINES) - 1
  return [model.starts[first]!, model.starts[last]! + model.lines[last]!.length]
}

/** What a box's text measures: a line's height, a character's width and the width lines wrap at. */
export interface Metrics {
  lineHeight: number
  charWidth: number
  width: number
}

/** Until the box is laid out: about the transcript's label type in a pane of ordinary width. */
export const FIRST_METRICS: Metrics = { lineHeight: 19, charWidth: 7, width: 640 }

/** Each part's height before it's drawn: each line's rows at the box's width, as it wraps them. */
export function estimateParts(lines: readonly string[], metrics: Metrics): Float64Array {
  const perRow = Math.max(1, Math.floor(metrics.width / metrics.charWidth))
  const heights = new Float64Array(Math.ceil(lines.length / PART_LINES))
  for (let line = 0; line < lines.length; line += 1) heights[Math.floor(line / PART_LINES)]! += Math.max(1, Math.ceil(lines[line]!.length / perRow)) * metrics.lineHeight
  return heights
}

/** Where each part starts down the box: `tops[part]`, and the whole height last. */
export function partTops(heights: Float64Array): Float64Array {
  const tops = new Float64Array(heights.length + 1)
  for (let part = 0; part < heights.length; part += 1) tops[part + 1] = tops[part]! + heights[part]!
  return tops
}

/** A run of parts, first and last inclusive. */
export interface PartRange {
  first: number
  last: number
}

/** The parts a view from `top` to `bottom` needs drawn, with one past each edge. */
export function partsInView(heights: Float64Array, top: number, bottom: number): PartRange {
  const tops = partTops(heights)
  const parts = heights.length
  let first = 0
  while (first < parts - 1 && tops[first + 1]! <= top) first += 1
  let last = first
  while (last < parts - 1 && tops[last + 1]! < bottom) last += 1
  return { first: Math.max(0, first - OVERSCAN), last: Math.min(parts - 1, last + OVERSCAN) }
}
