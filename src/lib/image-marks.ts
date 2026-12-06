/**
 * What the person draws on a picture before sending it (`image-markup.tsx`): the marks, in the picture's own pixels,
 * how they're undone and done again, how they're painted, and the picture they make flattened at its own size.
 * React-free, so `scripts/test-image-marks.ts` holds it in Node.
 *
 * A mark keeps the picture's coordinates, never the screen's: the editor shows the picture fitted to the window, and the
 * same marks paint the view and the file sent, so what was drawn is what goes. A line's width and a label's size are
 * chosen on screen (a few pixels there) and stored at the picture's scale, so a 5K screenshot and a small photo both
 * get lines that read the way they looked while drawing.
 */

export interface Point {
  readonly x: number
  readonly y: number
}

export type MarkTool = "pen" | "arrow" | "rect" | "text"

export type Mark =
  | { readonly kind: "pen"; readonly color: string; readonly width: number; readonly points: readonly Point[] }
  | { readonly kind: "arrow"; readonly color: string; readonly width: number; readonly from: Point; readonly to: Point }
  | { readonly kind: "rect"; readonly color: string; readonly width: number; readonly from: Point; readonly to: Point }
  | { readonly kind: "text"; readonly color: string; readonly size: number; readonly at: Point; readonly text: string }

/** The marks on a picture, and the ones undone, the last undone last, which a new mark forgets. */
export interface Marks {
  readonly drawn: readonly Mark[]
  readonly undone: readonly Mark[]
}

export const NO_MARKS: Marks = { drawn: [], undone: [] }

/** A line on screen is this many CSS pixels wide, and a label this tall. */
export const LINE_SCREEN_WIDTH = 4
export const LABEL_SCREEN_SIZE = 20

/** A mark too small to mean anything (a tap with the pen, an arrow shorter than its head, blank words) isn't kept. */
export function meaningful(mark: Mark): boolean {
  switch (mark.kind) {
    case "pen":
      return mark.points.length >= 2
    case "arrow":
      return Math.hypot(mark.to.x - mark.from.x, mark.to.y - mark.from.y) >= mark.width * 2
    case "rect":
      return Math.abs(mark.to.x - mark.from.x) >= mark.width && Math.abs(mark.to.y - mark.from.y) >= mark.width
    case "text":
      return mark.text.trim().length > 0
  }
}

export function addMark(marks: Marks, mark: Mark): Marks {
  return meaningful(mark) ? { drawn: [...marks.drawn, mark], undone: [] } : marks
}

export function undoMark(marks: Marks): Marks {
  const last = marks.drawn.at(-1)
  return last ? { drawn: marks.drawn.slice(0, -1), undone: [...marks.undone, last] } : marks
}

export function redoMark(marks: Marks): Marks {
  const last = marks.undone.at(-1)
  return last ? { drawn: [...marks.drawn, last], undone: marks.undone.slice(0, -1) } : marks
}

/** The two ends of an arrow's head, swept back from its tip. */
export function arrowHead(from: Point, to: Point, width: number): readonly [Point, Point] {
  const length = Math.hypot(to.x - from.x, to.y - from.y)
  const head = Math.min(width * 4.5, length * 0.6)
  const angle = Math.atan2(to.y - from.y, to.x - from.x)
  const end = (turn: number): Point => ({ x: to.x - head * Math.cos(angle + turn), y: to.y - head * Math.sin(angle + turn) })
  return [end(-Math.PI / 7), end(Math.PI / 7)]
}

/** What painting needs of a 2D context: the browser's, or a test's that records what it's asked. */
export type MarkContext = Pick<
  CanvasRenderingContext2D,
  | "save" | "restore" | "beginPath" | "moveTo" | "lineTo" | "quadraticCurveTo" | "stroke" | "strokeRect"
  | "fillText" | "strokeText"
> & {
  strokeStyle: CanvasRenderingContext2D["strokeStyle"]
  fillStyle: CanvasRenderingContext2D["fillStyle"]
  lineWidth: number
  lineCap: CanvasLineCap
  lineJoin: CanvasLineJoin
  font: string
  textBaseline: CanvasTextBaseline
}

/** A label's weight (the window's semibold) and the family it's set in, which the editor reads off the window. */
export function labelFont(size: number, family: string): string {
  return `640 ${size}px ${family}`
}

/**
 * Paints `marks` in picture coordinates. A label is outlined in a contrasting edge first, so it reads on a white page and
 * a dark terminal alike; a pen line is smoothed through the midpoints of the points it passed.
 */
export function paintMarks(context: MarkContext, marks: readonly Mark[], family: string): void {
  context.save()
  context.lineCap = "round"
  context.lineJoin = "round"
  for (const mark of marks) {
    if (mark.kind === "text") {
      context.font = labelFont(mark.size, family)
      context.textBaseline = "top"
      context.lineWidth = mark.size / 6
      context.strokeStyle = labelEdge(mark.color)
      context.fillStyle = mark.color
      for (const [index, line] of mark.text.split("\n").entries()) {
        const y = mark.at.y + index * mark.size * 1.25
        context.strokeText(line, mark.at.x, y)
        context.fillText(line, mark.at.x, y)
      }
      continue
    }
    context.strokeStyle = mark.color
    context.lineWidth = mark.width
    if (mark.kind === "rect") {
      context.strokeRect(Math.min(mark.from.x, mark.to.x), Math.min(mark.from.y, mark.to.y), Math.abs(mark.to.x - mark.from.x), Math.abs(mark.to.y - mark.from.y))
      continue
    }
    context.beginPath()
    if (mark.kind === "arrow") {
      const [left, right] = arrowHead(mark.from, mark.to, mark.width)
      context.moveTo(mark.from.x, mark.from.y)
      context.lineTo(mark.to.x, mark.to.y)
      context.moveTo(left.x, left.y)
      context.lineTo(mark.to.x, mark.to.y)
      context.lineTo(right.x, right.y)
    } else {
      const [first, ...rest] = mark.points
      if (!first) continue
      context.moveTo(first.x, first.y)
      let previous = first
      for (const point of rest) {
        context.quadraticCurveTo(previous.x, previous.y, (previous.x + point.x) / 2, (previous.y + point.y) / 2)
        previous = point
      }
      context.lineTo(previous.x, previous.y)
    }
    context.stroke()
  }
  context.restore()
}

/** A light ink is edged in black and a dark one in white, each translucent. */
function labelEdge(color: string): string {
  return inkLightness(color) > 0.6 ? "rgb(0 0 0 / 55%)" : "rgb(255 255 255 / 80%)"
}

/** The lightness of an `oklch(…)` ink (the editor's tokens), or of a hex one; mid-grey for anything else. */
export function inkLightness(color: string): number {
  const oklch = /^oklch\(\s*([\d.]+)(%?)/i.exec(color.trim())
  if (oklch) return Number(oklch[1]) / (oklch[2] ? 100 : 1)
  const hex = /^#([\da-f]{6})$/i.exec(color.trim())
  if (!hex) return 0.5
  const value = Number.parseInt(hex[1]!, 16)
  return (0.2126 * (value >> 16) + 0.7152 * ((value >> 8) & 255) + 0.0722 * (value & 255)) / 255
}

/** A decoded picture: its pixels' size, and what a surface draws (the browser's `ImageBitmap`). */
export interface DecodedPicture<Image = CanvasImageSource> {
  readonly width: number
  readonly height: number
  readonly image: Image
}

/** A canvas of the picture's size: the picture placed on it, the marks painted over, and the whole as a PNG. */
export interface MarkSurface<Image = CanvasImageSource> {
  readonly context: MarkContext
  place(image: Image): void
  png(): Promise<Blob>
}

/** The browser's surface, a canvas outside the page. */
export function browserSurface(width: number, height: number): MarkSurface {
  const canvas = document.createElement("canvas")
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext("2d")
  if (!context) throw new Error("This browser can't draw the picture")
  return {
    context,
    place: (image) => context.drawImage(image, 0, 0, width, height),
    png: () => new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The picture couldn't be encoded"))), "image/png")),
  }
}

/**
 * The picture with its marks painted in, as a PNG of the picture's own size: every pixel of the original, the marks
 * over them. The editor paints on `browserSurface`; a test on its own.
 */
export async function flattenMarks<Image>(
  picture: DecodedPicture<Image>,
  marks: readonly Mark[],
  family: string,
  surface: (width: number, height: number) => MarkSurface<Image>
): Promise<Blob> {
  const target = surface(picture.width, picture.height)
  target.place(picture.image)
  paintMarks(target.context, marks, family)
  return target.png()
}

/** The marked-up file's name: the original's, as a PNG. */
export function markedName(name: string): string {
  const dot = name.lastIndexOf(".")
  return `${dot > 0 ? name.slice(0, dot) : name}.png`
}
