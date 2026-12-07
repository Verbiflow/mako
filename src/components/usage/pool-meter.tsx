import { useEffect, useRef, useState, type ReactNode } from "react"
import { RotateCcwIcon } from "lucide-react"
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover"
import { Action } from "@/components/ui/kit"
import { MeterBar } from "@/components/usage/meter-bar"
import { resetWhen, resetWords } from "@/lib/usage-meter"
import { leftWords, paceWords, TONE_TEXT } from "@/lib/usage-meter-words"
import { refillWords, shortLabel, spanWords, type PoolSegment, type PoolWindow } from "@/lib/usage-pool"
import { planText, readingAgeText, usageWindowName } from "@/lib/usage-window"
import { cn } from "@/lib/utils"

/*
 * A plan window read on its own (Settings › Usage, the phone): what's left as a figure, what the next reset gives back
 * and when, and the bar. With one account the bar is its meter; with several it's one segment per account, side by
 * side, each its own meter with its own pace's gap and what its reset gives back hatched. A segment opens a card of
 * its account's window. Nothing here switches accounts: that's the person's one click ("Continue on …").
 */

/** How a pooled window lays out: beside its figure on a desk's width, under it on a phone's. */
type Form = "desk" | "phone"

export function PoolMeter({
  pool,
  now,
  form = "desk",
  named,
  manage,
}: {
  pool: PoolWindow
  now: number
  form?: Form
  /** The harness has other accounts this window isn't read on (a model's own limit): whose it is, as its segments name it. */
  named?: string
  manage?: () => void
}) {
  const several = pool.segments.length > 1
  const refill = refillWords(pool, now)
  const pace = paceWords({ pace: pool.pace })
  return (
    <div
      role="group"
      aria-label={pool.name}
      data-pool-window={pool.key}
      data-pool-left={pool.left}
      {...(several && { "data-pooled": pool.segments.length })}
      className={cn(form === "desk" ? "grid grid-cols-[9.5rem_minmax(0,1fr)] items-start gap-x-6" : "flex flex-col gap-3")}
    >
      <div className="flex min-w-0 flex-col">
        <span className="truncate text-label text-muted-foreground">{pool.name}</span>
        {/* On a phone the refill sits on the figure's line, at its end. */}
        <span className={cn("mt-1 flex items-baseline", form === "phone" && "justify-between gap-3")}>
          <span
            role="meter"
            aria-label={several ? `${pool.name}, across ${pool.segments.length} accounts` : pool.name}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pool.left}
            aria-valuetext={[pool.out ? "out" : `${pool.left}% left`, pace, refill && `${refill} at the next reset`].filter(Boolean).join(", ")}
            className="flex items-baseline gap-1.5"
          >
            <span data-pool-figure className={cn("text-figure font-medium tabular", pool.tone === "caution" ? "text-caution" : "text-foreground")}>
              {pool.out ? "Out" : `${pool.left}%`}
            </span>
            {pool.out ? null : <span className="text-label text-faint">left</span>}
          </span>
          {form === "phone" ? <Refill pool={pool} now={now} /> : null}
        </span>
        {form === "desk" ? <Refill pool={pool} now={now} className="mt-1" /> : null}
        {several && pace ? <span className="mt-0.5 text-label text-faint first-letter:uppercase" data-pool-pace>{pace}</span> : null}
      </div>
      <div className={cn("min-w-0", form === "desk" && "pt-7.75")}>
        {several ? <Segments pool={pool} now={now} form={form} manage={manage} /> : <Single segment={pool.segments[0]!} now={now} named={named} />}
      </div>
    </div>
  )
}

/** What the next reset gives back, and when: "↺ +20% in 2h". */
function Refill({ pool, now, className }: { pool: PoolWindow; now: number; className?: string }) {
  return (
    <span className={cn("flex min-h-4 items-center gap-1 text-label text-faint tabular", className)} data-pool-refill>
      {pool.next ? (
        <>
          <RotateCcwIcon aria-hidden className="size-3 shrink-0" />
          <span className="truncate">
            <span className="text-muted-foreground">+{pool.next.restores}%</span> in {spanWords(pool.next.at - now)}
          </span>
        </>
      ) : null}
    </span>
  )
}

/** One account's window: its bar, what its reset gives back hatched, then its pace in words and when it resets. */
function Single({ segment, now, named }: { segment: PoolSegment; now: number; named?: string }) {
  const { reading } = segment
  const off = paceWords(reading)
  const pace = named ? [named, off].filter(Boolean).join(" · ") : off
  const resets = segment.held ? `out until ${resetWhen(segment.restoresAt ?? now, now)}` : resetWords(reading, now)
  return (
    <div className="flex flex-col gap-2" data-pool-segment={segment.account.key}>
      <MeterBar left={reading.left} tone={reading.tone} paceAt={reading.paceAt} refill={segment.restoresAt !== null ? segment.restores : undefined} size="md" />
      <span className="flex items-baseline justify-between gap-3 text-label text-faint">
        <span className={cn("min-w-0 truncate", !named && "first-letter:uppercase")} {...(off && { "data-pace-words": true })}>{pace}</span>
        {resets ? <span className="shrink-0 tabular">{resets}</span> : null}
      </span>
    </div>
  )
}

/** A segment's few words under its part of the bar: whose, what's left, and when it comes back. */
function legend(segment: PoolSegment, now: number) {
  const { reading } = segment
  if (reading.out) return { left: "out", when: segment.restoresAt !== null ? resetWhen(segment.restoresAt, now) : null }
  return { left: `${reading.left}% left`, when: reading.refilled ? "just reset" : reading.resetsAt !== null ? resetWhen(reading.resetsAt, now) : null }
}

function Segments({ pool, now, form, manage }: { pool: PoolWindow; now: number; form: Form; manage?: () => void }) {
  const peers = pool.segments.map((segment) => segment.account)
  return (
    <div className="flex flex-col gap-2">
      {/* One row of parts, each as wide as its share, never too narrow to name its account. */}
      <div className="flex gap-2" data-pool-bar>
        {pool.segments.map((segment) => (
          <SegmentCard key={segment.account.key} segment={segment} pool={pool} now={now} manage={manage}>
            {(open) => {
              const words = legend(segment, now)
              return (
                <span className="flex min-w-0 flex-col gap-1.5 text-left">
                  <MeterBar
                    left={segment.reading.left}
                    tone={segment.reading.tone}
                    paceAt={segment.reading.paceAt}
                    refill={pool.next?.segment === segment ? segment.restores : undefined}
                    size="md"
                    className={cn("transition-opacity duration-(--duration-press)", open ? "opacity-100" : "group-hover/segment:opacity-90")}
                  />
                  {form === "desk" ? (
                    <span className="flex min-w-0 flex-col text-label leading-4">
                      <span className="flex min-w-0 items-baseline gap-1.5">
                        <span className={cn("min-w-0 truncate", segment.account.active ? "text-foreground/85" : "text-muted-foreground")}>
                          {shortLabel(segment.account, peers)}
                        </span>
                        <span className={cn("shrink-0 tabular", TONE_TEXT[segment.reading.tone])}>{words.left}</span>
                      </span>
                      <span className="flex min-w-0 items-center gap-1 text-faint tabular">
                        {words.when ? <RotateCcwIcon aria-hidden className="size-3 shrink-0" /> : null}
                        <span className="truncate">{words.when}</span>
                      </span>
                    </span>
                  ) : null}
                </span>
              )
            }}
          </SegmentCard>
        ))}
      </div>
      {form === "phone" ? (
        // A phone's parts are too narrow to name their accounts: a row each under the bar, a finger's height, each
        // opening the same card. The account's name has the room: it never shrinks while the figures beside it can,
        // so the reset's column (a set width while there's space, so the rows' figures line up) gives way first, and
        // the name truncates only past what leaves "58% left" its place. A shrink shared by weight won't do: a name
        // taking a tenth of a pixel of it already ends in "…".
        <div className="flex flex-col">
          {pool.segments.map((segment) => {
            const words = legend(segment, now)
            return (
              <SegmentCard key={segment.account.key} segment={segment} pool={pool} now={now} manage={manage} row>
                {() => (
                  <span className="flex min-h-11 w-full items-center gap-3 text-row">
                    <span className={cn("max-w-[calc(100%-4.5rem)] shrink-0 truncate", segment.account.active ? "text-foreground" : "text-muted-foreground")} data-pool-account-name>{segment.account.label}</span>
                    <span className="flex min-w-0 flex-1 items-center justify-end gap-3">
                      <span className={cn("shrink-0 tabular", TONE_TEXT[segment.reading.tone])}>{words.left}</span>
                      {words.when ? (
                        <span className="flex min-w-0 flex-[0_1_7rem] items-center justify-end gap-1 overflow-hidden text-label text-faint tabular" data-pool-account-when>
                          <RotateCcwIcon aria-hidden className="size-3 shrink-0" />
                          <span className="truncate">{words.when}</span>
                        </span>
                      ) : <span className="min-w-0 flex-[0_1_7rem]" />}
                    </span>
                  </span>
                )}
              </SegmentCard>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}

/** How long the pointer rests on a segment before its card opens, and lingers off it before the card closes. */
const HOVER_OPEN_MS = 180
const HOVER_CLOSE_MS = 120

/**
 * A segment, and the card of its account's window it opens: on hover where there's a pointer that hovers, and on a
 * click or a tap anywhere, which keeps it open until dismissed.
 */
function SegmentCard({
  segment,
  pool,
  now,
  manage,
  row = false,
  children,
}: {
  segment: PoolSegment
  pool: PoolWindow
  now: number
  manage?: () => void
  /** The phone's legend row rather than the bar's part. */
  row?: boolean
  children: (open: boolean) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const pinned = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const hover = (next: boolean) => (event: React.PointerEvent) => {
    if (event.pointerType !== "mouse" || pinned.current) return
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setOpen(next), next ? HOVER_OPEN_MS : HOVER_CLOSE_MS)
  }
  const label = `${segment.account.label}: ${leftWords(segment.reading, now)}`
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (!next) pinned.current = false
        setOpen(next)
      }}
    >
      <PopoverAnchor asChild>
        <button
          type="button"
          aria-label={label}
          aria-expanded={open}
          aria-haspopup="dialog"
          data-pool-segment={segment.account.key}
          data-segment-left={segment.reading.left}
          {...(segment.reading.out && { "data-out": true })}
          onPointerEnter={hover(true)}
          onPointerLeave={hover(false)}
          onClick={() => {
            clearTimeout(timer.current)
            pinned.current = !open || !pinned.current
            setOpen(pinned.current)
          }}
          className={cn(
            "group/segment pressable min-w-0 outline-none focus-visible:ring-1 focus-visible:ring-ring",
            row ? "-mx-1 flex w-full px-1 text-left hover:bg-fill-hover" : "flex-1 basis-0 text-left"
          )}
          style={row ? undefined : { flexGrow: segment.share, minWidth: "3.5rem" }}
        >
          {children(open)}
        </button>
      </PopoverAnchor>
      <PopoverContent
        align="start"
        sideOffset={8}
        className="w-64 gap-0 p-0"
        data-segment-card={segment.account.key}
        onPointerEnter={() => clearTimeout(timer.current)}
        onPointerLeave={(event) => {
          if (event.pointerType === "mouse" && !pinned.current) timer.current = setTimeout(() => setOpen(false), HOVER_CLOSE_MS)
        }}
        onOpenAutoFocus={(event) => {
          // Opened by hover, the pointer's still on the bar: focus stays there. Opened by a click, it moves in.
          if (!pinned.current) event.preventDefault()
        }}
      >
        <SegmentDetail segment={segment} pool={pool} now={now} manage={manage} />
      </PopoverContent>
    </Popover>
  )
}

/** The card: the account, its plan, and its window in full. */
export function SegmentDetail({ segment, pool, now, manage }: { segment: PoolSegment; pool: PoolWindow; now: number; manage?: () => void }) {
  const { account, reading } = segment
  const age = readingAgeText(account.readAt, now)
  const rows: [string, ReactNode, string?][] = [
    ["Now", <span className={TONE_TEXT[reading.tone]}>{leftWords(reading, now).replace(/^out/, "Out")}</span>],
  ]
  if (segment.held && segment.held !== segment.window)
    rows.push(["Held by", usageWindowName(segment.held).toLowerCase()])
  else if (reading.resetsAt !== null) rows.push(["Resets", resetWhen(reading.resetsAt, now)])
  if (reading.paceAt !== undefined)
    rows.push(["Even pace", `${Math.round(reading.paceAt * 100)}% left by now`, reading.pace?.off ? paceWords(reading) ?? undefined : undefined])
  if (segment.restoresAt !== null && segment.restores > 0)
    rows.push(["Next reset", `+${segment.restores}%`, `+${Math.max(1, Math.round(segment.restores * segment.share))}% of the pool`])
  return (
    <div className="flex flex-col" data-segment-detail>
      <div className="flex items-baseline gap-2 px-3 pt-2.5 pb-1">
        <span className="min-w-0 flex-1 truncate text-ui text-foreground">{account.label}</span>
        {account.plan ? <span className="shrink-0 text-label text-faint">{planText(account.plan)}</span> : null}
      </div>
      <span className="px-3 text-label text-faint">
        {pool.name}
        {account.active ? " · in use" : ""}
      </span>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 px-3 pt-2.5 pb-3 text-label">
        {rows.map(([term, value, note]) => (
          <div key={term} className="contents">
            <dt className="text-faint">{term}</dt>
            <dd className="min-w-0 text-right tabular text-foreground/85">
              {value}
              {note ? <span className="block truncate text-faint first-letter:uppercase">{note}</span> : null}
            </dd>
          </div>
        ))}
      </dl>
      {age || manage ? (
        <div className="flex items-center gap-2 px-1 pb-1">
          {age ? <span className="min-w-0 flex-1 truncate px-2 text-label text-faint">{age}</span> : <span className="flex-1" />}
          {manage ? (
            <Action size="xs" data-segment-manage onClick={manage} className="text-muted-foreground">
              Manage accounts
            </Action>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
