import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ComponentType, type KeyboardEvent, type ReactNode } from "react"
import { TabBarFitContext, TabWordsContext, useTabBarFit, useTabFit, useTabWords } from "@/components/stage/side-tab-fit"
import { Keys } from "@/components/ui/kit"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"

/** Whether the tab a reading sits in is drawn as its icon: the reading is then a count or a dot beside it. */
const IconTabContext = createContext(false)

/**
 * One tab of the right panel's bar. On the desk (and a laptop's browser) it's the surface's icon, 16px, with a small
 * count beside it where one asks for the eye; its name, what the count stands for and its key are in the tooltip. A
 * touch sheet has no pointer to ask a tooltip, so there the tab is its word. The open tab sits on a quiet fill; the
 * rest are muted with a hover fill.
 */
export function SideTab({ label, active, icon: Icon, keys, reading, touch = false, className, ...rest }: Omit<ComponentProps<"button">, "children"> & {
  label: string
  active: boolean
  /** The surface's mark. Left out (a plugin's surface without one, a touch sheet), the tab is its word. */
  icon?: ComponentType<{ className?: string }>
  /** The chord that opens it, for the tooltip. */
  keys?: string[]
  reading?: ReactNode
  /** A tablet's or phone's sheet: the same tab at a finger's height. */
  touch?: boolean
}) {
  const { fit, changed } = useContext(TabBarFitContext)
  const [words, setWords] = useState<string>()
  // A label or a reading's words changing is what can change the bar's widths; the bar's own fit changing is not.
  useLayoutEffect(() => changed(), [changed, label, words])
  const named = words ? `${label}, ${words}` : label
  const iconic = Boolean(Icon) && !touch
  const tab = (
    <button
      type="button"
      role="tab"
      aria-label={named}
      title={!iconic && words && fit !== "words" ? named : undefined}
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      data-open={active || undefined}
      data-fit={fit}
      data-icon-tab={iconic || undefined}
      className={cn(
        "pressable flex shrink-0 items-center whitespace-nowrap transition-colors duration-100",
        iconic
          ? "h-7 min-w-7 justify-center gap-1 px-1.5"
          : cn("gap-1.5 text-ui", touch ? "h-10" : "h-7", fit === "tight" ? "px-1.5" : "px-2.5"),
        active
          ? iconic ? "bg-fill-selected text-foreground" : "bg-raised text-foreground"
          : "text-muted-foreground hover:bg-fill-hover hover:text-foreground",
        className
      )}
      {...rest}
    >
      {iconic && Icon ? <Icon className="size-4 shrink-0" /> : label}
      {/* Kept mounted whatever the fit, so a reading's words stay in the tab's name while it shows none of them. */}
      {reading ? (
        <IconTabContext.Provider value={iconic}>
          <TabWordsContext.Provider value={setWords}>
            <span className={fit === "bare" || fit === "tight" ? "hidden" : "contents"}>{reading}</span>
          </TabWordsContext.Provider>
        </IconTabContext.Provider>
      ) : null}
    </button>
  )
  if (!iconic) return tab
  return (
    <Tooltip>
      <TooltipTrigger asChild>{tab}</TooltipTrigger>
      <TooltipContent side="bottom" data-tab-tooltip className="gap-2">
        <span>
          {label}
          {words ? <span className="opacity-60"> · {words}</span> : null}
        </span>
        {keys?.length ? <Keys keys={keys} inverted /> : null}
      </TooltipContent>
    </Tooltip>
  )
}

/**
 * A tab's reading, as the bar has room for it. A word tab says its words, then only its count (in the same hue), then
 * nothing; an icon tab says its count beside the icon, or a dot where the reading has no number (a live control). The
 * words go to the tab's name and tooltip whichever is shown.
 */
export function TabReading({ words, count, attention = false, live = false, title }: {
  words: string
  /** What it shortens to when the bar is tight, and what an icon tab shows; left out, it goes with the words. */
  count?: string
  attention?: boolean
  /** Something running now: an icon tab marks it with a dot in the positive hue. */
  live?: boolean
  title?: string
}) {
  const fit = useTabFit()
  const iconic = useContext(IconTabContext)
  useTabWords(words)
  if (iconic) {
    if (fit === "bare" || fit === "tight") return null
    if (!count) return <span data-tab-reading="dot" aria-hidden className={cn("size-1.5 shrink-0 rounded-full", attention ? "bg-attention" : live ? "bg-positive" : "bg-faint")} />
    return (
      <span data-tab-reading="count" className={cn("tabular shrink-0 text-label leading-none", attention ? "font-medium text-attention" : "text-faint")}>
        {count}
      </span>
    )
  }
  const shown = fit === "words" ? words : fit === "count" ? count : undefined
  if (!shown) return null
  return (
    <span data-tab-reading={fit} title={title} className={cn("tabular shrink-0 text-label", attention ? "font-medium text-attention" : "text-faint")}>
      {shown}
    </span>
  )
}

/**
 * The bar the tabs sit in: 40px, one line, never scrolling or clipping. As its real width runs out the readings say
 * less (`useTabBarFit`): their words (a count beside an icon), a count, nothing, then tighter tabs.
 */
export function SideTabs({ label, touch = false, children }: { label: string; touch?: boolean; children: ReactNode }) {
  const bar = useRef<HTMLElement>(null)
  const row = useRef<HTMLDivElement>(null)
  const { fit, changed } = useTabBarFit(bar, row)
  const value = useMemo(() => ({ fit, changed }), [fit, changed])
  return (
    <nav
      ref={bar}
      role="tablist"
      aria-label={label}
      aria-orientation="horizontal"
      data-side-rail
      data-fit={fit}
      className={cn("flex shrink-0 items-center overflow-hidden", touch ? "h-12 px-1.5" : "h-10 px-2")}
      onKeyDown={moveInTabs}
    >
      <div ref={row} className="flex w-max shrink-0 items-center gap-0.5">
        <TabBarFitContext.Provider value={value}>{children}</TabBarFitContext.Provider>
      </div>
    </nav>
  )
}

const KEYS = ["ArrowLeft", "ArrowRight", "Home", "End"]

/** Arrows along the tabs: each opens what it opens, and focus goes with it (the ARIA tabs pattern, automatic activation). */
function moveInTabs(event: KeyboardEvent<HTMLElement>): void {
  if (!KEYS.includes(event.key)) return
  const tabs = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=tab]")]
  const index = tabs.findIndex((tab) => tab === event.target)
  if (index < 0) return
  event.preventDefault()
  const next = event.key === "Home" ? tabs[0] : event.key === "End" ? tabs.at(-1) : tabs[(index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length]
  if (!next) return
  next.click()
  next.focus()
}
