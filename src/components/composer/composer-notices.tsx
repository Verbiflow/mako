import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentType, type ReactNode, type RefObject } from "react"
import {
  CheckIcon,
  ChevronDownIcon,
  CircleCheckIcon,
  CircleDotIcon,
  EllipsisIcon,
  InfoIcon,
  OctagonXIcon,
  TriangleAlertIcon,
  XIcon,
  type LucideProps,
} from "lucide-react"
import { Spinner } from "@/components/ui/spinner"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Menu, MenuContent, MenuItem, MenuLabel, MenuTrigger } from "@/components/ui/menu"
import { useRegistry } from "@/extend/registry"
import { noticeProducers, orderNotices, type ComposerNotice, type ComposerNoticeAction, type ComposerNoticeProps, type ComposerNoticeTone, type NoticeProducer, type NoticeRegistration } from "@/extend/notices"
import { cn } from "@/lib/utils"

const GLYPHS = {
  progress: { icon: Spinner, className: "text-muted-foreground" },
  info: { icon: InfoIcon, className: "text-muted-foreground" },
  success: { icon: CircleCheckIcon, className: "text-positive" },
  caution: { icon: TriangleAlertIcon, className: "text-caution" },
  attention: { icon: CircleDotIcon, className: "text-attention" },
  danger: { icon: OctagonXIcon, className: "text-negative" },
} satisfies Record<ComposerNoticeTone, { icon: ComponentType<LucideProps>; className: string }>

/** The lip of the notice behind the front one, in that notice's tone. */
const LIPS = {
  danger: "bg-negative/30",
  caution: "bg-caution/30",
  attention: "bg-attention/30",
  progress: "bg-foreground/15",
  info: "bg-foreground/15",
  success: "bg-positive/25",
} satisfies Record<ComposerNoticeTone, string>

interface Entry {
  notice: ComposerNotice
  order: number
}

/**
 * What each producer answers now, by its id. Producers write here from a
 * layout effect, before paint, so a notice and the line it changes arrive in
 * the same frame; the stack reads it whole.
 */
class NoticeBoard {
  private entries = new Map<string, Entry>()
  private snapshot: Entry[] = []
  private listeners = new Set<() => void>()

  set(id: string, entry: Entry | null): void {
    if (entry) this.entries.set(id, entry)
    else if (!this.entries.delete(id)) return
    this.snapshot = [...this.entries.values()]
    for (const listener of this.listeners) listener()
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  read = () => this.snapshot
}

/**
 * The notices above the composer, one line at a time.
 *
 * Every condition worth saying before a send (a harness too old, an account
 * signed out, a message that failed out of sight) is one item from a
 * registered producer (`registerNotice`). Only the most urgent is drawn; the
 * next one's tone shows as a lip behind it, and hovering or focusing the
 * stack, or its "more" count, opens the rest above it over the transcript, so
 * the composer never grows by more than one line. Escape folds them again.
 * The count stays put while they're open: a mouse opens them on its way to it,
 * and a count that went as they opened took the press meant for it.
 * A line too long for the width, or one with more to say, opens its whole
 * text from the line's info button.
 */
export function ComposerNotices({ meta, draftKey }: ComposerNoticeProps) {
  const registry = useRegistry(noticeProducers)
  const [board] = useState(() => new NoticeBoard())
  const entries = useSyncExternalStore(board.subscribe, board.read, board.read)
  const ordered = useMemo(() => orderNotices(entries), [entries])
  return (
    <>
      {registry.list().map((registration) => (
        <NoticeSource key={registration.id} registration={registration} meta={meta} draftKey={draftKey} board={board} />
      ))}
      {ordered.length ? <NoticeStack entries={ordered} /> : null}
    </>
  )
}

/**
 * One producer's notice drawn as the stack draws it, alone: for a page or a
 * check that shows a single notice outside the composer.
 */
export function ProducedNotice({ use, meta, draftKey = "" }: { use: NoticeProducer; meta?: ComposerNoticeProps["meta"]; draftKey?: string }) {
  const notice = use({ meta, draftKey })
  return notice ? <NoticeStack entries={[{ notice, order: 0 }]} /> : null
}

const NoticeSource = memo(function NoticeSource({
  registration,
  meta,
  draftKey,
  board,
}: ComposerNoticeProps & { registration: NoticeRegistration; board: NoticeBoard }) {
  const notice = registration.use({ meta, draftKey })
  useLayoutEffect(() => {
    board.set(registration.id, notice ? { notice, order: registration.order } : null)
  }, [board, registration, notice])
  useLayoutEffect(() => () => board.set(registration.id, null), [board, registration.id])
  return null
})

/** How long the pointer may leave the stack before it folds; crossing the gap to the open list keeps it open. */
const FOLD_DELAY_MS = 160

function NoticeStack({ entries }: { entries: readonly Entry[] }) {
  const [open, setOpen] = useState(false)
  const [detailOpen, setDetailOpen] = useState<string | null>(null)
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(new Set())
  const fold = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const root = useRef<HTMLDivElement>(null)
  const shown = entries.filter((entry) => !leaving.has(entry.notice.id) || entries.length === 1)
  const front = shown[0] ?? entries[0]!
  const rest = entries.filter((entry) => entry !== front)
  const next = rest.find((entry) => !leaving.has(entry.notice.id))
  const expanded = (open || detailOpen !== null) && rest.length > 0
  // The stack arrives whole, its bar and words together; only a later front fades its words in, in a bar already there.
  const [arrival] = useState(front.notice.id)

  useEffect(() => () => clearTimeout(fold.current), [])
  // A notice that went away on its own takes its open detail with it.
  if (detailOpen && !entries.some((entry) => entry.notice.id === detailOpen)) setDetailOpen(null)

  const dismiss = useCallback((notice: ComposerNotice) => {
    if (!notice.onDismiss) return
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      notice.onDismiss()
      return
    }
    setLeaving((current) => new Set(current).add(notice.id))
  }, [])
  const left = useCallback((notice: ComposerNotice) => {
    notice.onDismiss?.()
    setLeaving((current) => {
      const nextSet = new Set(current)
      nextSet.delete(notice.id)
      return nextSet
    })
  }, [])

  const row = (entry: Entry, place: "front" | "list") => (
    <NoticeRow
      key={entry.notice.id}
      notice={entry.notice}
      place={place}
      replacing={place === "front" && entry.notice.id !== arrival}
      leaving={leaving.has(entry.notice.id)}
      more={place === "front" ? rest.length : 0}
      expanded={expanded}
      onMore={() => setOpen(true)}
      detailOpen={detailOpen === entry.notice.id}
      onDetail={(value) => setDetailOpen(value ? entry.notice.id : null)}
      onDismiss={dismiss}
      onLeft={left}
    />
  )

  return (
    <div
      ref={root}
      role="region"
      aria-label="Notices"
      data-composer-notices={entries.length}
      data-expanded={expanded || undefined}
      className="relative shrink-0 px-3 pb-2"
      onPointerEnter={() => {
        clearTimeout(fold.current)
        setOpen(true)
      }}
      onPointerLeave={() => {
        clearTimeout(fold.current)
        fold.current = setTimeout(() => setOpen(false), FOLD_DELAY_MS)
      }}
      onFocus={() => setOpen(true)}
      onBlur={(event) => {
        if (!root.current?.contains(event.relatedTarget)) setOpen(false)
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !expanded) return
        event.stopPropagation()
        setOpen(false)
        setDetailOpen(null)
      }}
    >
      {rest.length ? (
        <div
          inert={!expanded}
          data-notice-list
          className={cn(
            "overlay-panel absolute inset-x-3 bottom-full z-20 mb-1 flex flex-col-reverse gap-px p-1",
            "transition-[opacity,translate] duration-150 ease-[var(--ease-out)] motion-reduce:transition-none",
            expanded ? "translate-y-0 opacity-100" : "pointer-events-none translate-y-1 opacity-0"
          )}
        >
          {rest.map((entry) => row(entry, "list"))}
        </div>
      ) : null}
      {next && !expanded ? (
        <span
          aria-hidden
          data-notice-peek={next.notice.tone}
          className={cn("absolute inset-x-6 top-[3px] h-3 transition-colors duration-150", LIPS[next.notice.tone])}
        />
      ) : null}
      <div className={cn("raised-panel relative", ARRIVE)}>
        {row(front, "front")}
      </div>
    </div>
  )
}

/** How a notice comes in: up from the composer as it fades in. */
const ARRIVE = "motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-1 motion-safe:duration-200 motion-safe:ease-[var(--ease-out)]"

function NoticeRow({
  notice,
  place,
  replacing,
  leaving,
  more,
  expanded,
  onMore,
  detailOpen,
  onDetail,
  onDismiss,
  onLeft,
}: {
  notice: ComposerNotice
  place: "front" | "list"
  /** The front notice that took another's place, in a bar already drawn. */
  replacing: boolean
  leaving: boolean
  more: number
  /** The rest are open above: "N more" stays where it was, as the pointer that opened them may be on its way to it. */
  expanded: boolean
  onMore(): void
  detailOpen: boolean
  onDetail(open: boolean): void
  onDismiss(notice: ComposerNotice): void
  onLeft(notice: ComposerNotice): void
}) {
  const line = useRef<HTMLParagraphElement>(null)
  const words = notice.description ? `${notice.title} · ${notice.description}` : notice.title
  const clipped = useClipped(line, words)
  const glyph = GLYPHS[notice.tone]
  const Glyph = glyph.icon
  return (
    <div
      role={place === "front" ? "status" : undefined}
      data-notice-row={notice.id}
      data-notice-tone={notice.tone}
      data-notice-place={place}
      {...notice.data}
      onTransitionEnd={(event) => {
        if (leaving && event.target === event.currentTarget && event.propertyName === "opacity") onLeft(notice)
      }}
      className={cn(
        "@container flex min-h-9 min-w-0 items-center gap-2 py-1 pr-1 pl-2.5 text-ui",
        "transition-[opacity,translate] duration-200 ease-[var(--ease-swift)]",
        replacing && ARRIVE,
        leaving && "-translate-y-1 opacity-0"
      )}
    >
      <span aria-hidden className={cn("flex size-4 shrink-0 items-center justify-center [&_svg]:size-3.5", !notice.icon && glyph.className)}>
        {notice.icon ?? <Glyph />}
      </span>
      {notice.keepTitle ? (
        <>
          {/* The title (a limit's "Out until Fri 12:59 PM PST") is never what gives way: short of room, the
              description goes first, then an action's own words (`NoticeAction`'s `yields`), never the title. */}
          <span className="shrink-0 whitespace-nowrap text-foreground" title={words}>{notice.title}</span>
          {/* Short of room, the description goes whole rather than leave a dot: the line's tip says it. */}
          <p ref={line} className="-ml-1 min-w-0 flex-1 shrink-[100] truncate text-muted-foreground" title={words}>
            {notice.description ? <span className="hidden @md:inline">· {notice.description}</span> : null}
          </p>
        </>
      ) : (
        <p ref={line} className="min-w-0 flex-1 truncate" title={clipped ? undefined : words}>
          <span className="text-foreground">{notice.title}</span>
          {notice.description ? <span className="text-muted-foreground"> · {notice.description}</span> : null}
        </p>
      )}
      {more ? (
        <button
          type="button"
          aria-expanded={expanded}
          data-notice-more
          onClick={onMore}
          className="pressable shrink-0 px-1 text-label text-faint hover:text-foreground"
        >
          {more} more
        </button>
      ) : null}
      {notice.actions?.map((action) => <NoticeAction key={action.label} action={action} yields={notice.keepTitle} />)}
      {clipped || notice.detail ? (
        <NoticeDetail notice={notice} open={detailOpen} onOpenChange={onDetail} />
      ) : null}
      {notice.onDismiss ? (
        <button
          type="button"
          aria-label={notice.dismissLabel ?? "Dismiss"}
          title={notice.dismissLabel ?? "Dismiss"}
          onClick={() => onDismiss(notice)}
          className="pressable grid size-6 shrink-0 place-items-center text-faint transition-colors duration-100 hover:bg-fill-hover hover:text-foreground"
        >
          <XIcon className="size-3.5" />
        </button>
      ) : null}
    </div>
  )
}

const ACTION = "pressable h-6 shrink-0 px-2 text-label transition-colors duration-100 disabled:opacity-45"

/**
 * One of a line's actions: a button, or a button that opens its choices ("Wait ▾", and the line's "⋯" for what's
 * rarely wanted). The menu opens above the line, as the stack opens its other notices, so it never covers the composer.
 */
function NoticeAction({ action, yields }: { action: ComposerNoticeAction; /** Its words give way before a kept title's (`keepTitle`). */ yields?: boolean }) {
  const look = action.primary
    ? "bg-fill-selected font-medium text-foreground hover:bg-foreground/15"
    : "text-muted-foreground hover:bg-fill-hover hover:text-foreground data-[state=open]:bg-fill-hover data-[state=open]:text-foreground"
  if (!action.menu)
    return (
      <button type="button" disabled={action.disabled} title={action.title ?? (yields ? action.label : undefined)} onClick={action.onClick} className={cn(ACTION, look, yields && "min-w-12 shrink truncate")}>
        {action.label}
      </button>
    )
  return (
    <Menu modal={false}>
      <MenuTrigger asChild>
        <button
          type="button"
          disabled={action.disabled}
          title={action.title ?? (action.more ? action.label : undefined)}
          aria-label={action.more ? action.label : undefined}
          data-notice-menu={action.label}
          className={cn(ACTION, look, action.more ? "grid w-6 place-items-center px-0" : "flex items-center gap-1 pr-1.5")}
        >
          {action.more ? <EllipsisIcon className="size-3.5" /> : <>{action.label}<ChevronDownIcon aria-hidden className="size-3 opacity-60" /></>}
        </button>
      </MenuTrigger>
      <MenuContent side="top" align="end" className="min-w-52">
        {action.menu.map((choice) =>
          choice.onSelect ? (
            <MenuItem key={choice.label} disabled={choice.disabled} onSelect={choice.onSelect} data-notice-choice={choice.label}>
              <span className="min-w-0 flex-1 truncate">{choice.label}</span>
              {choice.hint ? <span className="shrink-0 text-label text-faint">{choice.hint}</span> : null}
              <CheckIcon aria-hidden className={cn("size-3.5 shrink-0", !choice.checked && "invisible")} />
            </MenuItem>
          ) : (
            <MenuLabel key={choice.label}>{choice.label}</MenuLabel>
          ))}
      </MenuContent>
    </Menu>
  )
}

/** The whole of a notice: its line unclipped, and whatever it keeps for later. */
function NoticeDetail({ notice, open, onOpenChange }: { notice: ComposerNotice; open: boolean; onOpenChange(open: boolean): void }) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="More about this"
          title="More about this"
          className="pressable grid size-6 shrink-0 place-items-center text-faint transition-colors duration-100 hover:bg-fill-hover hover:text-foreground data-[state=open]:bg-fill-hover data-[state=open]:text-foreground"
        >
          <InfoIcon className="size-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" align="end" sideOffset={8} className="w-96 max-w-[calc(100vw-2rem)] gap-1.5 p-3 text-ui">
        <p className="text-ui text-foreground">{notice.title}</p>
        {notice.description ? <p className="text-label leading-relaxed text-muted-foreground">{sentence(notice.description)}</p> : null}
        {notice.detail ? <NoticeBody>{notice.detail}</NoticeBody> : null}
      </PopoverContent>
    </Popover>
  )
}

/** The line's continuation, said on its own: a capital to start it. */
function sentence(words: string): string {
  return words.charAt(0).toUpperCase() + words.slice(1)
}

function NoticeBody({ children }: { children: ReactNode }) {
  return <div className="max-h-72 overflow-y-auto pt-1 text-label leading-relaxed text-muted-foreground">{children}</div>
}

/** Whether the line is cut at its end, measured when its words change and as the pane resizes. */
function useClipped(line: RefObject<HTMLElement | null>, words: string): boolean {
  const [clipped, setClipped] = useState(false)
  useLayoutEffect(() => {
    const node = line.current
    if (!node) return
    // Observing reports the first size at once, so a change of words is measured too.
    // Measured in the next frame: a line that changes width as it's measured (its menu opening, its words changing)
    // would otherwise leave the observer a loop it can't deliver.
    let frame = 0
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => setClipped(node.scrollWidth > node.clientWidth + 1))
    })
    observer.observe(node)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [line, words])
  return clipped
}
