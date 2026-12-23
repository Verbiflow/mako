/**
 * What a streaming answer draws, and where its parse may be cut.
 *
 * Both read the Markdown line by line and track code fences, the one block
 * whose inside is never Markdown. Neither renders anything; `Prose` feeds
 * what they return to the same parser a settled answer gets.
 */

import type { Root } from "hast"
import { startsWithText } from "./text-head"

/** An opening fence: three or more backticks or tildes, at most three spaces in. A backtick fence's info has no backtick. */
const OPENER = /^( {0,3})(`{3,}(?=[^`]*$)|~{3,})/
/** A closing fence: only the fence characters and trailing spaces. */
const CLOSER = /^ {0,3}(`{3,}|~{3,})[ \t]*$/
/** A table's delimiter row, whole: `| --- | :-: |` or `--- | ---`. */
const DELIMITER_ROW = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/
/** The start of a delimiter row still arriving: pipes, dashes, colons and spaces, with a dash or a pipe. */
const DELIMITER_START = /^ {0,3}[|:\- \t]*$/
/** A line that opens a table with a pipe. */
const PIPE_ROW = /^ {0,3}\|/
/**
 * A last line that is only marks so far: under a paragraph `-` or `=` turns
 * it into a heading, alone it is a rule, and one or two backticks may be a
 * fence on its way. Each settles with its next character.
 */
const MARKS_ONLY = /^ {0,3}(?:[-=*_]+[ \t]*|`{1,2}|~{1,2})$/
/**
 * A line outside code whose reach is the whole document: a link reference or
 * footnote definition (`[x]: …`, `[^1]: …`) changes text anywhere, and an
 * HTML block can swallow what looks like a fence.
 */
const NON_LOCAL_LINE = /^ {0,3}(?:\[[^\]]+\]:|<[A-Za-z/!?])/
/** A carriage return or a byte-order mark changes how every line is read. */
const NON_LOCAL_TEXT = /\r|\uFEFF/

interface Line {
  /** Offset of its first character. */
  start: number
  text: string
  /** Ends in a newline: nothing more will be added to it. */
  complete: boolean
}

interface Fence {
  mark: string
  length: number
  /** The opening line's index. */
  line: number
  /** At the left edge, so no list or quote can hold it. */
  topLevel: boolean
}

/** Whether `line` closes `fence`: the same character, at least as many. */
function closes(fence: Fence, line: string): boolean {
  const run = CLOSER.exec(line)?.[1]
  return run !== undefined && run[0] === fence.mark && run.length >= fence.length
}

function opens(line: string, index: number): Fence | undefined {
  const match = OPENER.exec(line)
  if (!match) return undefined
  const run = match[2]!
  return { mark: run[0]!, length: run.length, line: index, topLevel: match[1] === "" }
}

const blank = (line: string) => line.trim() === ""

/**
 * A streaming answer's lines read once each. Both readings below go line by line, and what a line does depends only on
 * the lines above it, so the state after the last whole line is kept with where it ended: a text that goes on from the
 * one read last is read from there, and only its unfinished last line is read again each time. Read whole on every
 * paint, a 200 KB answer cost 1 to 5 ms a paint in these two scans alone. A text that doesn't go on from the last (a
 * new answer, a shorter one) is read from its start. Only offsets are kept, never pieces of an earlier text, which would
 * hold that whole string alive.
 */
abstract class LineScan<State> {
  /** The text read last, and how much of it is whole lines already read. */
  #text = ""
  #read = 0
  /** Where each whole line read so far starts. */
  protected starts: number[] = []
  protected state: State

  constructor() {
    this.state = this.initial()
  }

  protected abstract initial(): State
  protected abstract copy(state: State): State
  /** Reads the next line into `state`; `last` when no line follows it. */
  protected abstract step(state: State, line: Line, index: number, last: boolean): void

  /** Reads `text`'s whole lines not yet read; returns the state with its unfinished last line read too. */
  protected readTo(text: string): State {
    if (text !== this.#text && !startsWithText(text, this.#text.slice(0, this.#read))) {
      this.#read = 0
      this.starts = []
      this.state = this.initial()
    }
    this.#text = text
    let start = this.#read
    for (;;) {
      const end = text.indexOf("\n", start)
      if (end < 0) break
      const index = this.starts.length
      this.starts.push(start)
      if (!this.stopped(this.state)) this.step(this.state, { start, text: text.slice(start, end), complete: true }, index, end + 1 === text.length)
      start = end + 1
    }
    this.#read = start
    if (start === text.length) return this.state
    const state = this.copy(this.state)
    if (!this.stopped(state)) this.step(state, this.unfinished(text), this.starts.length, true)
    return state
  }

  /** Whether nothing after this state can change what it reads. */
  protected abstract stopped(state: State): boolean

  /** How many lines `text` has, its unfinished last one counted. */
  protected count(text: string): number {
    return this.starts.length + (this.#read < text.length ? 1 : 0)
  }

  /** Line `index` of the text read last. */
  protected line(text: string, index: number): Line {
    if (index >= this.starts.length) return this.unfinished(text)
    const start = this.starts[index]!
    const end = index + 1 < this.starts.length ? this.starts[index + 1]! - 1 : this.#read - 1
    return { start, text: text.slice(start, end), complete: true }
  }

  private unfinished(text: string): Line {
    return { start: this.#read, text: text.slice(this.#read), complete: false }
  }
}

interface DrawnState {
  fence: Fence | undefined
  /** The first line of the block still being written: after the last blank line outside a fence. */
  block: number
}

/** What `streamingMarkdown` reads, kept between the texts of one streaming answer. */
class DrawnScan extends LineScan<DrawnState> {
  protected initial(): DrawnState {
    return { fence: undefined, block: 0 }
  }

  protected copy(state: DrawnState): DrawnState {
    return { ...state }
  }

  // Every line can change what's drawn.
  protected stopped(): boolean {
    return false
  }

  protected step(state: DrawnState, line: Line, index: number): void {
    if (state.fence) {
      if (closes(state.fence, line.text)) {
        state.fence = undefined
        state.block = index + 1
      }
      return
    }
    state.fence = opens(line.text, index)
    if (!state.fence && blank(line.text)) state.block = index + 1
  }

  drawn(text: string): string {
    const { fence, block } = this.readTo(text)
    const count = this.count(text)
    if (fence) {
      const opener = this.line(text, fence.line)
      if (!opener.complete) return text.slice(0, opener.start)
      const tail = this.line(text, count - 1)
      // A possible closing fence must not flash as a line of code, then vanish.
      const run = !tail.complete && /^ {0,3}(`+|~+)$/.exec(tail.text)?.[1]
      return run && run[0] === fence.mark ? text.slice(0, tail.start) : text
    }
    const last = count ? this.line(text, count - 1) : undefined
    let next = block < count ? this.line(text, block) : undefined
    for (let index = block; index < count; index++) {
      const line = next!
      next = index + 1 < count ? this.line(text, index + 1) : undefined
      if (!line.text.includes("|")) continue
      // A row of pipes with nothing under it yet, or with its delimiter still arriving, is a table on its way.
      if (PIPE_ROW.test(line.text) && (!next || (!next.complete && DELIMITER_START.test(next.text))))
        return text.slice(0, line.start)
      if (next?.complete && DELIMITER_ROW.test(next.text)) {
        // A table: only its finished rows.
        return last && !last.complete ? text.slice(0, last.start) : text
      }
    }
    // A delimiter arriving under a header without pipes at its edge would draw the header as a heading meanwhile.
    if (last && !last.complete && (MARKS_ONLY.test(last.text) || (DELIMITER_START.test(last.text) && /-/.test(last.text))))
      return text.slice(0, last.start)
    return text
  }
}

interface PieceState {
  /** Where the text may be cut. */
  cuts: number[]
  fence: (Fence & { indent: number }) | undefined
  afterBlank: boolean
  /** The block above is a fence closed at the left edge: it ended any list or quote, so whatever comes next is its own. */
  afterFence: boolean
  /** A line whose reach is the whole document, or a carriage return or byte-order mark anywhere: the text stays one piece. */
  whole: boolean
  /** A line left a nested fence's indent: where the fence ends is no longer known, so nothing after it is cut. */
  stopped: boolean
}

/** What `streamPieces` reads, kept between the texts of one streaming answer. */
class PieceScan extends LineScan<PieceState> {
  protected initial(): PieceState {
    return { cuts: [], fence: undefined, afterBlank: false, afterFence: false, whole: false, stopped: false }
  }

  // The cuts are only ever added to: a copy for an unfinished line shares them up to their length then.
  protected copy(state: PieceState): PieceState {
    return { ...state, cuts: state.cuts.slice() }
  }

  protected stopped(state: PieceState): boolean {
    return state.whole
  }

  protected step(state: PieceState, line: Line, index: number, last: boolean): void {
    // Every character but the newlines is in a line, so this is the whole text's test, a line at a time.
    if (NON_LOCAL_TEXT.test(line.text)) {
      state.whole = true
      return
    }
    if (state.stopped) return
    const fence = state.fence
    if (fence) {
      if (fence.indent > 0 && /\S/.test(line.text.slice(0, fence.indent))) {
        state.stopped = true
        return
      }
      if (closes(fence, line.text)) {
        state.afterFence = fence.topLevel
        state.fence = undefined
      }
      return
    }
    if (blank(line.text)) {
      // An unfinished blank last line may yet be text: only a whole one, or one with more after it, is a blank line.
      state.afterBlank = state.afterBlank || line.complete || !last
      return
    }
    if (NON_LOCAL_LINE.test(line.text)) {
      state.whole = true
      return
    }
    if (state.afterBlank && line.start > 0 && (state.afterFence || (!CONTINUES.test(line.text) && !JOINS.test(line.text))))
      state.cuts.push(line.start)
    state.afterBlank = false
    state.afterFence = false
    const opened = opens(line.text, index)
    state.fence = opened && { ...opened, indent: line.text.length - line.text.trimStart().length }
  }

  pieces(text: string): string[] {
    const { cuts, whole } = this.readTo(text)
    if (whole) return [text]
    const segments: string[] = []
    let from = 0
    for (const cut of cuts) {
      segments.push(text.slice(from, cut))
      from = cut
    }
    segments.push(text.slice(from))
    return segments
  }
}

/**
 * One streaming answer's readings, kept between its paints so each reads only what was added (`LineScan`): what to
 * draw now (`streamingMarkdown`) and where its parse may be cut (`streamPieces`).
 */
export class StreamCuts {
  readonly #drawn = new DrawnScan()
  readonly #pieces = new PieceScan()

  drawn(text: string): string {
    return this.#drawn.drawn(text)
  }

  pieces(text: string): string[] {
    return this.#pieces.pieces(text)
  }
}

/**
 * The part of a streaming answer to draw now. Everything stays live except
 * the trailing block's half-built structure, which would flash as something
 * it isn't: a table is drawn once its header and delimiter rows have arrived,
 * then a row at a time; a fence waits for the end of its opening line (after
 * that the code streams in it as code); and a last line that is only marks
 * so far waits for the character that says what it is. Paragraphs, lists and
 * headings stream word by word.
 */
export function streamingMarkdown(text: string): string {
  return new DrawnScan().drawn(text)
}

/**
 * After a blank line, a line that still belongs to the block above: indented (a list item's own lines, indented code)
 * or a list marker (the list goes on). Any other line starts a block of its own, whatever came before.
 */
const CONTINUES = /^(?:[ \t]|(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$))/
/**
 * A line whose block may join the one before it once drawn: a picture or a link alone is a gallery's next item
 * (`rehypeAssetGroups`), so the answer is never cut before one.
 */
const JOINS = /^ {0,3}!?\[/

/**
 * The answer cut where its parse can be cached: at a blank line after which a block starts that nothing above can
 * reach. Markdown is not context-free at every blank line (a list with spaced items goes on across one, as does an
 * item's indented text), so a cut is made only before a line that starts a block of its own (`CONTINUES`), outside
 * code, or after a fence closed at the left edge, which ends any list or quote above it. A fence nested in a list ends where a line leaves its indent, which this doesn't follow, so nothing after such
 * a line is cut. The pieces join back to `text` exactly, and each parses alone as it does in the whole. A document
 * whose context is not local (definitions or HTML blocks outside code, `\r`, a byte-order mark) stays one piece, and
 * so does a picture or a link alone after a blank line, which may join a gallery (`JOINS`).
 *
 * T3 Code cuts its streaming answers by the same rule (`markdownStreamBlocks.ts`); before this Mako cut only after a
 * closed fence, so an answer of prose and lists, most of them, was parsed whole on every frame it streamed.
 */
export function streamPieces(text: string): string[] {
  return new PieceScan().pieces(text)
}

/**
 * A piece consisting solely of a growing, unindented fence needs no Markdown parse of its body. Mirror the code
 * node rehype draws. Leave indentation, escaped info strings, line-ending conversion and closing fences to remark.
 */
export function growingFence(text: string): Root | undefined {
  const opening = /^(`{3,}|~{3,})([\w+-]*)\n/.exec(text)
  if (!opening || /[\r\0]/.test(text)) return
  const body = text.slice(opening[0].length)
  if (/^ {0,3}(`{3,}|~{3,})[ \t]*$/m.test(body)) return
  const value = body.endsWith("\n") ? body.slice(0, -1) : body
  const properties = {
    ...(opening[2] && { className: [`language-${opening[2]}`] }),
    ...(!text.endsWith("\n") && { "data-partial-line": "true" }),
  }
  return {
    type: "root",
    children: [{
      type: "element", tagName: "pre", properties: {},
      children: [{
        type: "element", tagName: "code", properties,
        children: value ? [{ type: "text", value: value + "\n" }] : [],
      }],
    }],
  }
}
