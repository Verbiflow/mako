import { memo, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react"
import { CheckIcon, CopyIcon, PaperclipIcon, ChevronDownIcon } from "lucide-react"
import { cn } from "@/lib/utils"
import { formatDay, formatTime } from "@/lib/format"
import { ChangingLabel } from "@/components/ui/changing-label"
import { copyWithAttachments } from "@/state/prompt-copy"
import { headingInto, type Point } from "./navigator-aim"
import { navigatorRows, type Navigation, type NavigatorPrompt, type NavigatorRow as Row } from "./navigator-prompts"

/**
 * Width of the scroller's own overlay scrollbar track at the pane edge. The
 * ticks sit inward of it: the gutter is padding inside the scroller, so the
 * scrollbar paints in the same column, and a `nav` laid over the track took
 * every pointer event meant for the thumb — it could not be grabbed for the
 * middle of the pane, and hovering it opened the flyout instead.
 */
const SCROLLBAR_TRACK = 12

/** Width of the tick column, inward of the scrollbar track. */
const TICKS_WIDTH = 26

/** Width of the reserved gutter. The scroller pads by this, so nothing overlaps. */
export const NAVIGATOR_WIDTH = SCROLLBAR_TRACK + TICKS_WIDTH

/**
 * Below this the pane is too tight to give up a gutter, and the navigator
 * would be sitting on top of the prose instead of beside it.
 */
const MIN_PANE_WIDTH = 360

const numbers = new Intl.NumberFormat()
/** The column's padding above its first row and below its last (`py-2`): rows are counted from inside it. */
const INSET = 8

/**
 * How long the pointer may rest on another tick while heading for the open card before the card follows it: long
 * enough to cross a few ticks on the way, short enough that a pointer that stops there still reads that tick.
 */
const AIM_GRACE = 180

/** How long the card outlives the pointer leaving the rail, so a path that cuts a corner on its way still reaches it. */
const LEAVE_GRACE = 200

/** When a question was sent, as the flyout says it: the time today, the day and time before. */
function sentWhen(at: number | undefined): string {
  if (at === undefined) return ""
  const date = new Date(at)
  return date.toDateString() === new Date().toDateString() ? formatTime(at) : `${formatDay(at)}, ${formatTime(at)}`
}

/**
 * Calls `changed` on the frame after `node` resizes, and returns the stop. Setting state in the observer's own
 * callback redrew the ticks inside the browser's resize pass, which then reported a resize loop.
 */
function watchSize(node: Element, changed: () => void): () => void {
  let frame = 0
  const observer = new ResizeObserver(() => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(changed)
  })
  observer.observe(node)
  return () => {
    cancelAnimationFrame(frame)
    observer.disconnect()
  }
}

/**
 * The turn navigator.
 *
 * A tick per question, in a gutter the scroller reserves for it: every question
 * of the conversation, the ones on pages not loaded yet too (the prompt index),
 * so the whole conversation is legible as a shape. Hovering a tick reads its
 * question back without moving the view, with a Copy of its whole words, and
 * clicking jumps to it, loading its page first when it isn't loaded. Past one
 * row a question, neighbouring questions share a row and its flyout lists them.
 *
 * It occupies reserved space rather than floating over the transcript, and it
 * withdraws entirely on a narrow pane — a navigation aid that covers the thing
 * being navigated is worse than no aid at all.
 */
export const TurnNavigator = memo(function TurnNavigator({
  navigation,
  activeId,
  loadingId,
  onJump,
  words,
  wholeWords,
  paneRef,
}: {
  navigation: Navigation
  activeId: string | null
  /** The question a jump is loading the page of. */
  loadingId?: string
  onJump: (id: string) => void
  /** A question's words as the flyout shows them. */
  words: (prompt: NavigatorPrompt) => string
  /** A question's whole words, for Copy: read from its owner when only their head is held. */
  wholeWords: (prompt: NavigatorPrompt) => Promise<string>
  /** The pane the navigator sits in, watched for available width. */
  paneRef: React.RefObject<HTMLElement | null>
}) {
  const { prompts } = navigation
  const [width, setWidth] = useState(MIN_PANE_WIDTH)
  const wide = width >= MIN_PANE_WIDTH
  const [height, setHeight] = useState(0)
  /**
   * How far the tick column starts below the nav's top. The nav centres the column, so with few questions it starts
   * well inside the nav, and a card placed from the nav's top alone opened far above its tick.
   */
  const [columnTop, setColumnTop] = useState(0)
  /** The row the pointer or the keyboard is on; the flyout shows it while set. */
  const [hoverId, setHoverId] = useState<string | null>(null)
  const [focusId, setFocusId] = useState<string | null>(null)
  const column = useRef<HTMLDivElement>(null)
  const nav = useRef<HTMLElement>(null)
  /** Set while a jump puts focus back on a tick, so that focus doesn't open the flyout the jump closed. */
  const settling = useRef(false)
  /** Where the pointer last moved over the ticks, to tell a move toward the open card from one along the rail. */
  const lastPoint = useRef<Point | null>(null)
  /** Moves the card to the tick the pointer rests on while heading for the card (`AIM_GRACE`). */
  const aimTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  /** Closes the card once the pointer has stayed off the rail and the card (`LEAVE_GRACE`). */
  const leaveTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const holdStill = () => {
    clearTimeout(aimTimer.current)
    clearTimeout(leaveTimer.current)
  }
  useEffect(() => () => {
    clearTimeout(aimTimer.current)
    clearTimeout(leaveTimer.current)
  }, [])

  // The pane's width changes when either side panel opens, not only when the
  // window resizes — so observe the element rather than the viewport.
  useEffect(() => {
    const node = paneRef.current
    if (!node) return
    return watchSize(node, () => {
      setWidth(node.clientWidth)
      if (node.clientWidth < MIN_PANE_WIDTH) {
        setHoverId(null)
        setFocusId(null)
      }
    })
  }, [paneRef])

  useLayoutEffect(() => {
    const node = nav.current
    if (!node) return
    setHeight(node.clientHeight)
    return watchSize(node, () => setHeight(node.clientHeight))
  }, [wide])

  const { rows, pitch } = navigatorRows(prompts.length, Math.max(0, height - 2 * INSET))
  useLayoutEffect(() => {
    setColumnTop(column.current?.offsetTop ?? 0)
  }, [wide, height, rows.length, pitch])
  const rowOf = (index: number) => {
    if (index < 0 || !rows.length) return -1
    if (rows.length === prompts.length) return index
    return Math.min(rows.length - 1, Math.floor(((index + 1) * rows.length) / prompts.length - 1e-9))
  }
  const active = activeId ? rowOf(navigation.indexOf(activeId)) : -1
  const loading = loadingId ? rowOf(navigation.indexOf(loadingId)) : -1
  // A resize regroups ticks and an earlier page can shift every position.
  const hovered = hoverId ? rowOf(navigation.indexOf(hoverId)) : -1
  const shown = hovered >= 0 ? hovered : null
  const focused = focusId ? rowOf(navigation.indexOf(focusId)) : -1
  const focusRow = focused >= 0 ? focused : null
  const firstId = (row: number) => prompts[rows[row]!.first]!.id

  useEffect(() => {
    clearTimeout(aimTimer.current)
  }, [wide, prompts, height])

  if (!wide) return null

  const focus = (row: number) => {
    const next = Math.max(0, Math.min(rows.length - 1, row))
    setFocusId(firstId(next))
    setHoverId(firstId(next))
    column.current?.querySelector<HTMLButtonElement>(`[data-row="${next}"]`)?.focus()
  }
  // A jump closes the flyout, so it doesn't cover the question it lands on, and leaves focus on that question's tick
  // for the keyboard to go on from. The next move of the pointer or key opens it again.
  const jump = (id: string) => {
    const row = rowOf(navigation.indexOf(id))
    settling.current = true
    if (row >= 0) {
      setFocusId(id)
      column.current?.querySelector<HTMLButtonElement>(`[data-row="${row}"]`)?.focus({ preventScroll: true })
    }
    settling.current = false
    holdStill()
    setHoverId(null)
    onJump(id)
  }
  const jumpRow = (row: number) => {
    const target = rows[row]
    const prompt = target && prompts[target.first]
    if (prompt) jump(prompt.id)
  }
  const onColumnKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = focusRow ?? (active >= 0 ? active : rows.length - 1)
    const keys = new Map([["ArrowUp", at - 1], ["ArrowDown", at + 1], ["Home", 0], ["End", rows.length - 1], ["PageUp", at - 10], ["PageDown", at + 10]])
    const next = keys.get(event.key)
    if (next !== undefined) {
      event.preventDefault()
      focus(next)
      return
    }
    if ((event.key === "c" && !event.metaKey && !event.ctrlKey && !event.altKey) || ((event.metaKey || event.ctrlKey) && event.key === "c")) {
      const row = rows[at]
      if (row && row.first === row.last) {
        event.preventDefault()
        nav.current?.querySelector<HTMLButtonElement>("[data-copy-question]")?.click()
      }
    }
  }
  const total = numbers.format(prompts.length)

  return (
    <nav
      ref={nav}
      aria-label="Previous prompts"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          holdStill()
          setHoverId(null)
          setFocusId(null)
        }
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && shown !== null) {
          event.stopPropagation()
          holdStill()
          setHoverId(null)
        }
      }}
      // The card is inside the nav, so the pointer reaching it never leaves; leaving the rail on the way to it does.
      onMouseEnter={() => clearTimeout(leaveTimer.current)}
      onMouseLeave={() => {
        clearTimeout(leaveTimer.current)
        leaveTimer.current = setTimeout(() => {
          clearTimeout(aimTimer.current)
          if (!nav.current?.contains(document.activeElement)) setHoverId(null)
        }, LEAVE_GRACE)
      }}
      style={{ width: TICKS_WIDTH, right: SCROLLBAR_TRACK }}
      className="absolute top-[15%] bottom-[15%] z-10 flex items-center justify-end"
    >
      <div
        ref={column}
        role="group"
        aria-label={prompts.length === 1 ? "1 question" : `${total} questions`}
        onKeyDown={onColumnKey}
        onPointerMove={(event) => {
          const box = column.current?.getBoundingClientRect()
          if (!box || !rows.length) return
          const point = { x: event.clientX, y: event.clientY }
          const from = lastPoint.current
          lastPoint.current = point
          const row = Math.floor((point.y - box.top - INSET) / pitch)
          if (row < 0 || row >= rows.length) return
          clearTimeout(aimTimer.current)
          if (row === hovered) return
          // On its way to the open card the pointer crosses other ticks: the card stays on its row unless it rests.
          const card = nav.current?.querySelector("[data-navigator-flyout]")?.getBoundingClientRect()
          if (from && card && headingInto(from, point, card)) aimTimer.current = setTimeout(() => setHoverId(firstId(row)), AIM_GRACE)
          else setHoverId(firstId(row))
        }}
        onPointerLeave={() => {
          lastPoint.current = null
        }}
        className="flex w-full flex-col py-2"
      >
        {rows.map((row, index) => {
          const single = row.first === row.last
          const first = prompts[row.first]!
          const isActive = index === active
          const isHovered = index === shown
          const label = single
            ? `Question ${numbers.format(row.first + 1)} of ${total}: ${first.label}`
            : `Questions ${numbers.format(row.first + 1)} to ${numbers.format(row.last + 1)} of ${total}`
          return (
            <button
              key={single ? first.id : `${row.first}-${row.last}`}
              type="button"
              data-row={index}
              data-navigator-tick
              tabIndex={index === (focusRow ?? (active >= 0 ? active : rows.length - 1)) ? 0 : -1}
              aria-label={label}
              aria-current={isActive ? "true" : undefined}
              aria-busy={index === loading ? true : undefined}
              onFocus={() => {
                if (settling.current) return
                setFocusId(first.id)
                setHoverId(first.id)
              }}
              onClick={() => jumpRow(index)}
              style={{ height: pitch }}
              className="group/tick flex w-full shrink-0 items-center justify-end pr-2.5 outline-none"
            >
              <span
                className={cn(
                  "block h-[2px] w-3.5 origin-right",
                  // Length and ink are the only channels: length reads as position, without adding a colour.
                  "bg-foreground [transition:transform_160ms_var(--ease-out),opacity_120ms_var(--ease-swift)]",
                  index === loading && "motion-safe:animate-pulse",
                  isActive
                    ? "scale-x-100 opacity-80"
                    : isHovered
                      ? "scale-x-100 opacity-70"
                      : shown !== null
                        ? "scale-x-75 opacity-40"
                        : "scale-x-50 opacity-30"
                )}
              />
            </button>
          )
        })}
      </div>

      {shown !== null ? (
        <Flyout
          key={rows.length === prompts.length ? "one" : "rows"}
          prompts={prompts}
          row={rows[shown]!}
          top={columnTop + INSET + (shown + 0.5) * pitch}
          width={width - NAVIGATOR_WIDTH}
          height={height}
          total={total}
          activeId={activeId}
          loadingId={loadingId}
          onJump={jump}
          onEnter={() => clearTimeout(aimTimer.current)}
          words={words}
          wholeWords={wholeWords}
        />
      ) : null}
    </nav>
  )
})

/**
 * What the hovered row holds: its question's first lines, when it was sent, its files and a Copy; or, for a row of
 * several, a list of them. It opens inward of the ticks, follows the row the pointer is on, and stays inside the nav.
 */
function Flyout({ prompts, row, top, width, height, total, activeId, loadingId, onJump, onEnter, words, wholeWords }: {
  prompts: readonly NavigatorPrompt[]
  row: Row
  /** The row's centre, from the top of the nav. */
  top: number
  width: number
  height: number
  total: string
  activeId: string | null
  loadingId?: string
  onJump(id: string): void
  /** The pointer reached the card: it stays on its row. */
  onEnter(): void
  words: (prompt: NavigatorPrompt) => string
  wholeWords: (prompt: NavigatorPrompt) => Promise<string>
}) {
  const panel = useRef<HTMLDivElement>(null)
  const [own, setOwn] = useState(0)
  useLayoutEffect(() => {
    const node = panel.current
    if (!node) return
    setOwn(node.offsetHeight)
    return watchSize(node, () => setOwn(node.offsetHeight))
  }, [])
  // It slides from row to row, but opens in place: its first offset, worked out before its height was known, would
  // otherwise slide it up from below its tick as it opened.
  const [placed, setPlaced] = useState(false)
  useEffect(() => {
    if (!own || placed) return
    const frame = requestAnimationFrame(() => setPlaced(true))
    return () => cancelAnimationFrame(frame)
  }, [own, placed])
  const offset = Math.max(0, Math.min(height - own, top - own / 2))
  const single = row.first === row.last
  const prompt = prompts[row.first]!
  return (
    <div
      ref={panel}
      data-navigator-flyout
      onPointerEnter={onEnter}
      role="group"
      aria-label={single ? `Question ${numbers.format(row.first + 1)} of ${total}` : `Questions ${numbers.format(row.first + 1)} to ${numbers.format(row.last + 1)} of ${total}`}
      style={{ maxWidth: width, transform: `translateY(${offset}px)`, visibility: own ? undefined : "hidden" }}
      className={cn(
        // Opens inward, and is clamped so it can never reach past the
        // transcript's own column into the pane beside it.
        "absolute top-0 right-6 flex max-h-full w-[min(24rem,50vw)] flex-col overflow-hidden",
        "overlay-panel bg-popover",
        placed && "motion-safe:[transition:transform_140ms_var(--ease-out)]"
      )}
    >
      {single ? (
        <Question key={prompt.id} prompt={prompt} number={row.first + 1} total={total} loading={prompt.id === loadingId}
          words={words} wholeWords={wholeWords} />
      ) : (
        <>
          <div className="flex items-baseline gap-1.5 px-3 pt-2 pb-1 text-label text-faint tabular">
            <span>{`Questions ${numbers.format(row.first + 1)} to ${numbers.format(row.last + 1)} of ${total}`}</span>
            <BucketDays first={prompt.at} last={prompts[row.last]!.at} />
          </div>
          <ul key={prompt.id} className="min-h-0 overflow-y-auto px-1 pb-1">
            {prompts.slice(row.first, row.last + 1).map((each, offset) => (
              <BucketItem key={each.id} prompt={each} number={row.first + offset + 1} current={each.id === activeId}
                loading={each.id === loadingId} onJump={onJump} wholeWords={wholeWords} />
            ))}
          </ul>
        </>
      )}
    </div>
  )
}

function Question({ prompt, number, total, loading, words, wholeWords }: {
  prompt: NavigatorPrompt
  number: number
  total: string
  loading: boolean
  words: (prompt: NavigatorPrompt) => string
  wholeWords: (prompt: NavigatorPrompt) => Promise<string>
}) {
  const when = sentWhen(prompt.at)
  const [open, setOpen] = useState(false)
  return (
    <div className="flex min-h-0 flex-col gap-1.5 overflow-y-auto px-3 pt-2 pb-2.5">
      <div className="flex min-h-6 items-center gap-1.5 text-label text-faint">
        <span className="tabular">{`${numbers.format(number)} of ${total}`}</span>
        {when ? <span aria-hidden>·</span> : null}
        {when ? <time className="tabular">{when}</time> : null}
        <Files names={prompt.attachments} />
        <Expand open={open} toggle={() => setOpen(!open)} />
        <CopyQuestion prompt={prompt} wholeWords={wholeWords} className="-mr-1.5" />
      </div>
      {/* Its first lines, each paragraph on its own: a blank line between two would take one of the four. */}
      {open ? <FullQuestion prompt={prompt} wholeWords={wholeWords} /> : (
        <p className="line-clamp-4 shrink-0 text-ui leading-snug break-words whitespace-pre-line text-foreground">{words(prompt).replace(/\n\s*\n+/g, "\n")}</p>
      )}
      {loading ? <p role="status" className="text-label text-faint">Loading earlier turns…</p> : null}
    </div>
  )
}

function BucketItem({ prompt, number, current, loading, onJump, wholeWords }: {
  prompt: NavigatorPrompt
  number: number
  current: boolean
  loading: boolean
  onJump(id: string): void
  wholeWords: (prompt: NavigatorPrompt) => Promise<string>
}) {
  const [open, setOpen] = useState(false)
  return (
    <li className={cn("group/item flex flex-wrap items-center hover:bg-fill-hover focus-within:bg-fill-hover", current && "bg-fill-selected")}>
      <button
        type="button"
        onClick={() => onJump(prompt.id)}
        aria-current={current ? "true" : undefined}
        aria-busy={loading ? true : undefined}
        className="pressable flex min-w-0 flex-1 items-baseline gap-2 py-1.5 pl-2 text-left text-ui outline-none"
      >
        <span aria-hidden className="w-9 shrink-0 text-right text-label text-faint tabular">{numbers.format(number)}</span>
        <span className={cn("min-w-0 flex-1 truncate", loading && "motion-safe:animate-pulse")}>{prompt.label}</span>
        {prompt.attachments.length ? <PaperclipIcon aria-label="With files" className="size-3 shrink-0 self-center text-faint" /> : null}
        {prompt.at === undefined ? null : (
          <time className="shrink-0 text-label text-faint tabular" title={sentWhen(prompt.at)}>{formatTime(prompt.at)}</time>
        )}
      </button>
      <Expand open={open} toggle={() => setOpen(!open)} />
      <CopyQuestion prompt={prompt} wholeWords={wholeWords} quiet className="mr-1" />
      {open ? <FullQuestion prompt={prompt} wholeWords={wholeWords} /> : null}
    </li>
  )
}

function Expand({ open, toggle }: { open: boolean; toggle(): void }) {
  const label = open ? "Collapse question" : "Show full question"
  return (
    <button type="button" title={label} aria-label={label} aria-expanded={open} onClick={toggle}
      className="pressable ml-auto grid size-6 shrink-0 place-items-center text-faint hover:text-foreground">
      <ChevronDownIcon className={cn("size-3.5", open && "rotate-180")} />
    </button>
  )
}

function FullQuestion({ prompt, wholeWords }: {
  prompt: NavigatorPrompt
  wholeWords: (prompt: NavigatorPrompt) => Promise<string>
}) {
  const [text, setText] = useState<string | null>()
  useEffect(() => {
    let current = true
    void wholeWords(prompt).then(words => { if (current) setText(words) }, () => { if (current) setText(null) })
    return () => { current = false }
  }, [prompt, wholeWords])
  return (
    <p className="w-full shrink-0 px-1 py-1 text-ui leading-snug break-words whitespace-pre-wrap text-foreground">
      {text === null ? "Close and reopen to try again." : text ?? "Loading question…"}
    </p>
  )
}

/** The days a row of questions was sent over, beside its numbers: its items then say only the time. */
function BucketDays({ first, last }: { first?: number; last?: number }) {
  if (first === undefined || last === undefined) return null
  const from = formatDay(first)
  const to = formatDay(last)
  return (
    <>
      <span aria-hidden>·</span>
      <span>{from === to ? from : `${from} – ${to}`}</span>
    </>
  )
}

function Files({ names }: { names: readonly string[] }) {
  if (!names.length) return null
  const said = names.length === 1 ? names[0]! : `${numbers.format(names.length)} files`
  return (
    <span className="flex min-w-0 items-center gap-1" title={names.join("\n")}>
      <PaperclipIcon aria-hidden className="size-3 shrink-0" />
      <span className="truncate">{said}</span>
    </span>
  )
}

/** Copies a question's whole words, reading them from its owner first when the flyout holds only their head. */
function CopyQuestion({ prompt, wholeWords, quiet, className }: {
  prompt: NavigatorPrompt
  wholeWords: (prompt: NavigatorPrompt) => Promise<string>
  /** In a list: shown on the row's hover or focus. */
  quiet?: boolean
  className?: string
}) {
  const [state, setState] = useState<"idle" | "copying" | "copied" | "failed">("idle")
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const copy = async () => {
    clearTimeout(timer.current)
    setState("copying")
    try {
      const copied = await copyWithAttachments(await wholeWords(prompt), [], { notify: false })
      setState(copied ? "copied" : "failed")
    } catch {
      setState("failed")
    }
    timer.current = setTimeout(() => setState("idle"), 1400)
  }
  const said = state === "copied" ? "Copied" : state === "failed" ? "Couldn't copy" : "Copy"
  return (
    <button
      type="button"
      data-copy-question
      aria-label={state === "idle" ? "Copy this question" : said}
      title="Copy the whole question"
      onClick={() => void copy()}
      onKeyDown={(event) => event.stopPropagation()}
      className={cn(
        "pressable flex h-6 shrink-0 items-center gap-1 px-1.5 text-label text-faint hover:text-foreground focus-visible:text-foreground",
        quiet && state === "idle" && "opacity-0 group-hover/item:opacity-100 group-focus-within/item:opacity-100 [@media(hover:none)]:opacity-100",
        className
      )}
    >
      {state === "copied" ? <CheckIcon className="size-3 text-positive" /> : <CopyIcon className={cn("size-3", state === "copying" && "motion-safe:animate-pulse")} />}
      {quiet ? null : <span role="status" className="min-w-12"><ChangingLabel text={said} /></span>}
    </button>
  )
}
