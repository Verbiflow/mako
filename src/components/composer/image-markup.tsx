import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type KeyboardEvent, type PointerEvent, type ReactNode } from "react"
import { MoveUpRightIcon, PencilIcon, RedoIcon, SquareIcon, TypeIcon, UndoIcon } from "lucide-react"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Action, IconAction, MendLine } from "@/components/ui/kit"
import { TooltipProvider } from "@/components/ui/tooltip"
import type { Mend } from "@/lib/mend"
import { cn } from "@/lib/utils"
import {
  addMark,
  browserSurface,
  flattenMarks,
  LABEL_SCREEN_SIZE,
  LINE_SCREEN_WIDTH,
  markedName,
  NO_MARKS,
  paintMarks,
  redoMark,
  undoMark,
  type DecodedPicture,
  type Mark,
  type Marks,
  type MarkTool,
  type Point,
} from "@/lib/image-marks"

/**
 * Drawing on a picture before it's sent: a pen, arrows, rectangles and words, in a few inks, with undo and redo. Done
 * hands back the picture flattened at its own size as a PNG, which takes the attachment's place; Cancel leaves it as it
 * was. Read as code of its own when it opens (`image-markup-slot.tsx`), never with the window.
 *
 * Keyboard first on the desk: Esc cancels, ⌘Z undoes and ⇧⌘Z redoes, ⌘↩ is Done, P, A, R and T pick a tool and 1 to 5
 * an ink. Under a finger the picture takes the screen: Cancel and Done above it, the inks and tools in a thumb's reach
 * below, each a 44 px target.
 */

const TOOLS: ReadonlyArray<{ tool: MarkTool; label: string; key: string; Icon: typeof PencilIcon }> = [
  { tool: "pen", label: "Pen", key: "P", Icon: PencilIcon },
  { tool: "arrow", label: "Arrow", key: "A", Icon: MoveUpRightIcon },
  { tool: "rect", label: "Rectangle", key: "R", Icon: SquareIcon },
  { tool: "text", label: "Text", key: "T", Icon: TypeIcon },
]

/** The inks, by their tokens in `index.css`; a drawing starts in the first. */
const INKS = [
  { token: "--ink-red", label: "Red" },
  { token: "--ink-yellow", label: "Yellow" },
  { token: "--ink-blue", label: "Blue" },
  { token: "--ink-white", label: "White" },
  { token: "--ink-black", label: "Black" },
] as const

/** A picture larger than the window is fitted to it; a small one is drawn at most this much larger. */
const MOST_ENLARGED = 2

/** How the picture is shown: CSS pixels per picture pixel, and its box. */
interface Shown {
  scale: number
  width: number
  height: number
}

/** Words being written, at a point of the picture. */
interface Draft {
  at: Point
  text: string
}

export interface ImageMarkupProps {
  /** Where the picture is read from: an object URL, or a file's URL on the window's own origin. */
  source: string
  name: string
  /** The marked-up picture, to take the attachment's place. */
  onDone(file: File): void
  /** Cancelled, done with nothing drawn, or the picture couldn't be read: the attachment stays as it was. */
  onCancel(): void
  /** Where the keys go once it's closed: the composer it came from, to write on and send. */
  focusAfter?(): HTMLElement | null | undefined
}

/** Drawing and pinning both need the full picture, a title and a way back to the draft. */
export function PictureEditor({ title, onCancel, children, ...props }: ComponentProps<typeof DialogContent> & {
  title: string
  onCancel: () => void
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && onCancel()}>
      <DialogContent
        overlayClassName="z-60"
        className="inset-6 z-60 flex w-auto max-w-none translate-x-0 translate-y-0 flex-col overflow-hidden bg-surface pointer-coarse:inset-0 pointer-coarse:pt-[env(safe-area-inset-top)] pointer-coarse:pb-[var(--safe-bottom,env(safe-area-inset-bottom))]"
        {...props}
      >
        <DialogTitle className="sr-only">{title}</DialogTitle>
        {children}
      </DialogContent>
    </Dialog>
  )
}

export function ImageMarkup({ source, name, onDone, onCancel, focusAfter }: ImageMarkupProps) {
  const [picture, setPicture] = useState<DecodedPicture>()
  const [unreadable, setUnreadable] = useState(false)
  const [marks, setMarks] = useState<Marks>(NO_MARKS)
  const [tool, setTool] = useState<MarkTool>("pen")
  const [ink, setInk] = useState<string>(INKS[0].token)
  const [draft, setDraft] = useState<Draft>()
  const [shown, setShown] = useState<Shown>()
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState<Mend>()
  const stage = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const live = useRef<{ pointer: number; mark: Mark } | null>(null)
  const frame = useRef(0)
  const [coarse] = useState(() => matchMedia("(pointer: coarse)").matches)

  // The picture's own pixels, decoded once, upright as its camera meant.
  useEffect(() => {
    let current = true
    let decoded: ImageBitmap | undefined
    void fetch(source)
      .then((response) => response.blob())
      .then((blob) => createImageBitmap(blob, { imageOrientation: "from-image" }))
      .then(
        (bitmap) => {
          decoded = bitmap
          if (current) setPicture({ width: bitmap.width, height: bitmap.height, image: bitmap })
          else bitmap.close()
        },
        (cause: unknown) => {
          console.warn(`[mako] the picture to draw on couldn't be read ${JSON.stringify({ error: String(cause) })}`)
          if (current) setUnreadable(true)
        }
      )
    return () => {
      current = false
      decoded?.close()
    }
  }, [source])
  // Nothing to draw on: the editor goes and the attachment stays; the cause is in the log.
  useEffect(() => {
    if (unreadable) onCancel()
  }, [unreadable, onCancel])

  // Fitted to the room the window gives it, and again as the window changes.
  useLayoutEffect(() => {
    const room = stage.current
    if (!room || !picture) return
    const observer = new ResizeObserver(() => {
      const scale = Math.min(MOST_ENLARGED, room.clientWidth / picture.width, room.clientHeight / picture.height)
      setShown({ scale, width: Math.floor(picture.width * scale), height: Math.floor(picture.height * scale) })
    })
    observer.observe(room)
    return () => observer.disconnect()
  }, [picture])

  // The view is painted from the marks, the one being drawn last, by the same code that paints the file sent.
  const paint = () => {
    frame.current = 0
    const node = canvas.current
    const context = node?.getContext("2d")
    if (!node || !context || !shown) return
    const ratio = node.width / shown.width
    context.setTransform(1, 0, 0, 1, 0, 0)
    context.clearRect(0, 0, node.width, node.height)
    context.setTransform(ratio * shown.scale, 0, 0, ratio * shown.scale, 0, 0)
    paintMarks(context, live.current ? [...marks.drawn, live.current.mark] : marks.drawn, fontFamily())
  }
  useLayoutEffect(paint)
  useEffect(() => () => cancelAnimationFrame(frame.current), [])
  const paintSoon = () => {
    if (!frame.current) frame.current = requestAnimationFrame(paint)
  }

  const pointAt = (event: { clientX: number; clientY: number }): Point => {
    const box = canvas.current?.getBoundingClientRect()
    const scale = shown?.scale ?? 1
    return { x: (event.clientX - (box?.left ?? 0)) / scale, y: (event.clientY - (box?.top ?? 0)) / scale }
  }

  /** The marks with the words being written set down, if there are any. */
  const withDraft = (from: Marks): Marks =>
    draft && shown ? addMark(from, { kind: "text", color: inkColor(ink), size: LABEL_SCREEN_SIZE / shown.scale, at: draft.at, text: draft.text }) : from
  const settleDraft = () => {
    if (!draft) return
    setMarks(withDraft(marks))
    setDraft(undefined)
  }

  const down = (event: PointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0 || !shown || saving || live.current) return
    event.preventDefault()
    const at = pointAt(event)
    if (tool === "text") {
      // A press while writing sets the words down; the next press starts new ones where it lands.
      if (draft) settleDraft()
      else setDraft({ at, text: "" })
      return
    }
    settleDraft()
    event.currentTarget.setPointerCapture(event.pointerId)
    const color = inkColor(ink)
    const width = LINE_SCREEN_WIDTH / shown.scale
    live.current = { pointer: event.pointerId, mark: tool === "pen" ? { kind: "pen", color, width, points: [at] } : { kind: tool, color, width, from: at, to: at } }
  }
  const move = (event: PointerEvent<HTMLCanvasElement>) => {
    const drawing = live.current
    if (!drawing || drawing.pointer !== event.pointerId) return
    const at = pointAt(event)
    const mark = drawing.mark
    drawing.mark = mark.kind === "pen" ? { ...mark, points: [...mark.points, at] } : mark.kind === "text" ? mark : { ...mark, to: at }
    paintSoon()
  }
  const up = (event: PointerEvent<HTMLCanvasElement>) => {
    const drawing = live.current
    if (!drawing || drawing.pointer !== event.pointerId) return
    live.current = null
    if (event.type === "pointerup") setMarks((current) => addMark(current, drawing.mark))
    else paintSoon()
  }

  const undo = () => (draft ? setDraft(undefined) : setMarks(undoMark))
  const redo = () => setMarks(redoMark)
  const pick = (next: MarkTool) => {
    settleDraft()
    setTool(next)
  }

  const done = async () => {
    if (saving || !picture) return
    const final = withDraft(marks)
    setMarks(final)
    setDraft(undefined)
    if (!final.drawn.length) return onCancel()
    setSaving(true)
    setProblem(undefined)
    try {
      const png = await flattenMarks(picture, final.drawn, fontFamily(), browserSurface)
      onDone(new File([png], markedName(name), { type: "image/png", lastModified: Date.now() }))
    } catch (cause) {
      setSaving(false)
      // Said where it happened with the one action that mends it (`lib/mend.ts`); the cause goes to the log.
      console.warn(`[mako] the drawing couldn't be flattened ${JSON.stringify({ error: String(cause) })}`)
      setProblem({ line: "The drawing couldn't be made into a picture.", label: "Try again", run: () => void done() })
    }
  }

  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return
    const mod = event.metaKey || event.ctrlKey
    const key = event.key.toLowerCase()
    const writing = event.target instanceof HTMLTextAreaElement
    let handled = true
    if (key === "escape") {
      // Esc while writing words lets go of them; otherwise it cancels the drawing.
      if (draft) setDraft(undefined)
      else onCancel()
    } else if (mod && key === "enter") void done()
    else if (writing) {
      // Enter sets the words down, ⇧↩ starts a new line of them; the field keeps its own undo.
      if (key === "enter" && !event.shiftKey) settleDraft()
      else handled = false
    } else if (mod && key === "z") (event.shiftKey ? redo : undo)()
    else if (mod && key === "y") redo()
    else if (mod || event.altKey) handled = false
    else if (/^[1-5]$/.test(key)) setInk(INKS[Number(key) - 1]!.token)
    else {
      const chosen = TOOLS.find((each) => each.key.toLowerCase() === key)
      if (chosen) pick(chosen.tool)
      else handled = false
    }
    if (!handled) return
    event.preventDefault()
    event.stopPropagation()
  }

  const target = "pointer-coarse:size-11"
  const tools = TOOLS.map(({ tool: each, label, key, Icon }) => (
    <IconAction key={each} label={label} keys={[key]} data-on={tool === each} aria-pressed={tool === each} className={target} onClick={() => pick(each)}>
      <Icon />
    </IconAction>
  ))
  const inks = (
    <div role="radiogroup" aria-label="Ink" className="flex shrink-0 items-center">
      {INKS.map(({ token, label }, index) => (
        <button
          key={token}
          type="button"
          role="radio"
          aria-checked={ink === token}
          aria-label={label}
          title={`${label} · ${index + 1}`}
          onClick={() => setInk(token)}
          className={cn("pressable flex size-7 items-center justify-center hover:bg-fill-hover", target, ink === token && "bg-fill-selected")}
        >
          <span className="size-3.5 ring-1 ring-foreground/25 ring-inset pointer-coarse:size-5" style={{ background: `var(${token})` }} />
        </button>
      ))}
    </div>
  )
  const history = (
    <>
      <IconAction label="Undo" keys={["⌘", "Z"]} className={target} disabled={!marks.drawn.length && !draft} onClick={undo}>
        <UndoIcon />
      </IconAction>
      <IconAction label="Redo" keys={["⇧", "⌘", "Z"]} className={target} disabled={!marks.undone.length} onClick={redo}>
        <RedoIcon />
      </IconAction>
    </>
  )
  const finish = (
    <>
      <Action className="pointer-coarse:h-11 pointer-coarse:px-3" onClick={onCancel}>
        Cancel
      </Action>
      <Action tone="solid" className="pointer-coarse:h-11 pointer-coarse:px-4" data-markup-done disabled={saving || !picture} title="Done · ⌘↩" onClick={() => void done()}>
        Done
      </Action>
    </>
  )
  const bar = (children: ReactNode, className?: string) => <div className={cn("flex shrink-0 items-center gap-1 px-2", className)}>{children}</div>

  return (
    <PictureEditor
        title={`Draw on ${name}`}
        onCancel={onCancel}
        ref={content}
        data-image-markup
        onKeyDown={keys}
        onCloseAutoFocus={(event) => {
          const next = focusAfter?.()
          if (!next) return
          event.preventDefault()
          next.focus({ preventScroll: true })
        }}
        // Esc is the editor's own (`keys`), whatever has focus in it: a tool's tooltip, a layer of its own, would take
        // the first one.
        onEscapeKeyDown={(event) => event.preventDefault()}
        // The keys go to the editor, not its first tool, whose tooltip would open over the bar.
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          content.current?.focus()
        }}
      >
        <TooltipProvider delayDuration={350}>
          {bar(
            <>
              {coarse ? null : (
                <div role="toolbar" aria-label="Drawing" className="flex min-w-0 items-center gap-1">
                  {tools}
                  <span className="w-3" />
                  {inks}
                  <span className="w-3" />
                  {history}
                </div>
              )}
              {problem ? <MendLine mend={problem} className="min-w-0 px-2" /> : null}
              <span className="flex-1" />
              {finish}
            </>,
            "h-11 pointer-coarse:h-14 pointer-coarse:justify-between"
          )}
          <div className="relative min-h-0 flex-1 bg-shell p-6 pointer-coarse:p-3">
            <div ref={stage} className="relative size-full">
            {shown ? (
              <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2" style={{ width: shown.width, height: shown.height }}>
                <img src={source} alt="" draggable={false} className="size-full select-none outline-1 outline-hairline" />
                <canvas
                  ref={canvas}
                  role="img"
                  aria-label={`Draw on ${name}`}
                  data-markup-canvas
                  data-marks={marks.drawn.length}
                  width={Math.round(shown.width * devicePixelRatio)}
                  height={Math.round(shown.height * devicePixelRatio)}
                  className={cn("absolute inset-0 size-full touch-none", tool === "text" ? "cursor-text" : "cursor-crosshair")}
                  onPointerDown={down}
                  onPointerMove={move}
                  onPointerUp={up}
                  onPointerCancel={up}
                />
                {draft ? (
                  <textarea
                    autoFocus
                    rows={1}
                    aria-label="Words on the picture"
                    value={draft.text}
                    onChange={(event) => setDraft({ ...draft, text: event.target.value })}
                    className="absolute min-w-24 resize-none overflow-hidden bg-transparent p-0 font-semibold whitespace-pre outline-1 outline-ring outline-dashed [field-sizing:content]"
                    // Set as the label will paint: its size on screen, its first line's top where the press was.
                    style={{
                      left: draft.at.x * shown.scale,
                      top: draft.at.y * shown.scale - LABEL_SCREEN_SIZE * 0.125,
                      fontSize: LABEL_SCREEN_SIZE,
                      lineHeight: 1.25,
                      color: `var(${ink})`,
                    }}
                  />
                ) : null}
              </div>
            ) : null}
            </div>
          </div>
          {coarse ? (
            <div role="toolbar" aria-label="Drawing" className="flex shrink-0 flex-col items-center pb-1">
              {bar(inks, "h-12")}
              {bar(<>{tools}<span className="w-3" />{history}</>, "h-12")}
            </div>
          ) : null}
        </TooltipProvider>
    </PictureEditor>
  )
}

/** The window's own type, which a label is set in, on screen and in the file. */
function fontFamily(): string {
  return getComputedStyle(document.body).fontFamily
}

/** An ink's colour as the canvas paints it, from its token. */
function inkColor(token: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(token).trim()
}
