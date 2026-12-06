import assert from "node:assert/strict"
import {
  addMark,
  arrowHead,
  flattenMarks,
  inkLightness,
  markedName,
  NO_MARKS,
  paintMarks,
  redoMark,
  undoMark,
  type DecodedPicture,
  type Mark,
  type MarkContext,
  type MarkSurface,
} from "../src/lib/image-marks.ts"

/**
 * What the person draws on a picture before sending it (`src/lib/image-marks.ts`): which marks are kept, undo and redo,
 * what each kind paints, and the flattened picture at the original's own size with its marks in its own pixels.
 * `test-image-markup-ui.mjs` draws them with a pointer on the mock desk and sends the result.
 */

const red = "oklch(0.63 0.22 27)"
const white = "oklch(1 0 0)"
const pen: Mark = { kind: "pen", color: red, width: 8, points: [{ x: 10, y: 10 }, { x: 30, y: 20 }, { x: 60, y: 25 }] }
const arrow: Mark = { kind: "arrow", color: red, width: 8, from: { x: 100, y: 100 }, to: { x: 300, y: 100 } }
const rect: Mark = { kind: "rect", color: red, width: 8, from: { x: 400, y: 300 }, to: { x: 200, y: 120 } }
const text: Mark = { kind: "text", color: white, size: 40, at: { x: 50, y: 600 }, text: "This button\nis wrong" }

// Kept marks, and the ones too small to mean anything.
let marks = addMark(addMark(addMark(addMark(NO_MARKS, pen), arrow), rect), text)
assert.deepEqual(marks.drawn, [pen, arrow, rect, text])
assert.equal(addMark(marks, { ...pen, points: [{ x: 1, y: 1 }] }), marks, "a tap with the pen draws nothing")
assert.equal(addMark(marks, { ...arrow, to: { x: 110, y: 100 } }), marks, "an arrow shorter than its head isn't one")
assert.equal(addMark(marks, { ...rect, to: { x: 402, y: 500 } }), marks, "a rectangle without width isn't one")
assert.equal(addMark(marks, { ...text, text: "  \n " }), marks, "blank words aren't a label")

// Undo walks back one mark at a time, redo forward again; a new mark forgets what was undone.
marks = undoMark(undoMark(marks))
assert.deepEqual(marks.drawn, [pen, arrow])
assert.deepEqual(marks.undone, [text, rect])
marks = redoMark(marks)
assert.deepEqual(marks.drawn, [pen, arrow, rect])
assert.deepEqual(marks.undone, [text])
const branched = addMark(marks, { ...arrow, color: white })
assert.deepEqual(branched.undone, [], "a new mark after an undo can't be redone over")
assert.equal(redoMark(branched), branched)
assert.equal(undoMark(NO_MARKS), NO_MARKS)
assert.equal(redoMark(NO_MARKS), NO_MARKS)
marks = undoMark(undoMark(undoMark(marks)))
assert.deepEqual(marks, { drawn: [], undone: [text, rect, arrow, pen] })
for (let step = 0; step < 4; step++) marks = redoMark(marks)
assert.deepEqual(marks.drawn, [pen, arrow, rect, text], "everything undone comes back in order")

// What each mark paints, read off a context that records its calls.
type Call = [string, ...unknown[]]
class Recorder implements MarkContext {
  readonly calls: Call[] = []
  #state = { strokeStyle: "", fillStyle: "", lineWidth: 1, font: "" }
  lineCap: CanvasLineCap = "butt"
  lineJoin: CanvasLineJoin = "miter"
  textBaseline: CanvasTextBaseline = "alphabetic"
  get strokeStyle() { return this.#state.strokeStyle }
  set strokeStyle(value: string) { this.#set("strokeStyle", value) }
  get fillStyle() { return this.#state.fillStyle }
  set fillStyle(value: string) { this.#set("fillStyle", value) }
  get lineWidth() { return this.#state.lineWidth }
  set lineWidth(value: number) { this.#set("lineWidth", value) }
  get font() { return this.#state.font }
  set font(value: string) { this.#set("font", value) }
  #set(key: "strokeStyle" | "fillStyle" | "lineWidth" | "font", value: string | number) {
    this.calls.push([`set ${key}`, value])
    Object.assign(this.#state, { [key]: value })
  }
  #record = (name: string) => (...args: unknown[]) => {
    this.calls.push([name, ...args])
  }
  save = this.#record("save")
  restore = this.#record("restore")
  beginPath = this.#record("beginPath")
  moveTo = this.#record("moveTo")
  lineTo = this.#record("lineTo")
  quadraticCurveTo = this.#record("quadraticCurveTo")
  stroke = this.#record("stroke")
  strokeRect = this.#record("strokeRect")
  fillText = this.#record("fillText")
  strokeText = this.#record("strokeText")
}
function recorder() {
  const context = new Recorder()
  return { context, calls: context.calls }
}

{
  const { context, calls } = recorder()
  paintMarks(context, [rect], "Geist")
  assert.deepEqual(calls.find(([name]) => name === "strokeRect"), ["strokeRect", 200, 120, 200, 180], "a rectangle dragged up and left is the same box")
  assert.ok(calls.some(([name, value]) => name === "set lineWidth" && value === 8))
}
{
  const { context, calls } = recorder()
  paintMarks(context, [arrow], "Geist")
  const [left, right] = arrowHead(arrow.from, arrow.to, arrow.width)
  assert.ok(left.x < 300 && right.x < 300 && (left.y - 100) * (right.y - 100) < 0, "the head sweeps back from the tip on both sides")
  assert.deepEqual(calls.filter(([name]) => name === "moveTo" || name === "lineTo").map(([, x, y]) => [x, y]), [[100, 100], [300, 100], [left.x, left.y], [300, 100], [right.x, right.y]])
}
{
  const { context, calls } = recorder()
  paintMarks(context, [pen], "Geist")
  assert.deepEqual(calls.filter(([name]) => name === "quadraticCurveTo").length, 2, "a pen line curves through the points it passed")
  assert.deepEqual(calls.findLast(([name]) => name === "lineTo"), ["lineTo", 60, 25], "and ends where the pen lifted")
}
{
  const { context, calls } = recorder()
  paintMarks(context, [text], "Geist")
  assert.ok(calls.some(([name, value]) => name === "set font" && value === "640 40px Geist"))
  assert.deepEqual(calls.filter(([name]) => name === "fillText").map(([, words, , y]) => [words, y]), [["This button", 600], ["is wrong", 650]], "each line of a label sits under the last")
  assert.ok(calls.findIndex(([name]) => name === "strokeText") < calls.findIndex(([name]) => name === "fillText"), "the edge goes under the words")
  assert.ok(calls.some(([name, value]) => name === "set strokeStyle" && value === "rgb(0 0 0 / 55%)"), "a light ink is edged in dark")
}
assert.ok(inkLightness("oklch(0.2 0 0)") < 0.5 && inkLightness("oklch(92% 0.1 95)") > 0.9 && inkLightness("#ffffff") > 0.99)

// The flattened picture is the original's own size, painted at its own scale, and a PNG.
{
  const sizes: Array<[number, number]> = []
  const { context, calls } = recorder()
  const surface = (width: number, height: number): MarkSurface<string> => {
    sizes.push([width, height])
    return { context, place: (image) => calls.push(["place", image]), png: async () => new Blob(["png"], { type: "image/png" }) }
  }
  const picture: DecodedPicture<string> = { width: 5120, height: 2880, image: "a 5K screenshot" }
  const blob = await flattenMarks(picture, [arrow, rect], "Geist", surface)
  assert.deepEqual(sizes, [[5120, 2880]], "exported at the original's resolution, not the screen's")
  assert.deepEqual(calls[0], ["place", "a 5K screenshot"], "the original's every pixel first")
  assert.ok(calls.some(([name, ...args]) => name === "strokeRect" && args.join() === "200,120,200,180"), "marks in the picture's own coordinates")
  assert.equal(blob.type, "image/png")
}
assert.equal(markedName("Screenshot 2026-12-05 at 10.12.04.jpeg"), "Screenshot 2026-12-05 at 10.12.04.png")
assert.equal(markedName("capture.png"), "capture.png")
assert.equal(markedName("pasted"), "pasted.png")

console.log("image marks: kept and dropped marks, undo and redo, each kind painted, flattened at the original's size as a PNG")
