import { useContext, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ComponentType, type KeyboardEvent, type ReactNode } from "react"
import { TabBarFitContext, TabWordsContext, useTabBarFit, useTabFit, useTabWords } from "@/components/stage/side-tab-fit"
import { Keys } from "@/components/ui/kit"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"

/**
 * One tab of the right panel's bar. On the desk (and a laptop's browser) it's the surface's icon, 16px, with a small
 * count after it where one asks for the eye; the open tab says its name after its icon too, and no other tab ever does.
 * As the bar narrows the open tab's name goes, then the counts (`useTabBarFit`). The tooltip names the tab and its key,
 * and what the count stands for is in its accessible name, never a sentence on screen. A touch sheet's tab is its word
 * and the count. The open tab sits on a quiet fill; the rest are muted with a hover fill.
 */
export function SideTab({ label, active, icon: Icon, keys, reading, touch = false, className, ...rest }: Omit<ComponentProps<"button">, "children" | "ref"> & {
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
  const { fit, changed, opened } = useContext(TabBarFitContext)
  const [words, setWords] = useState<string>()
  const button = useRef<HTMLButtonElement>(null)
  const wasOpen = useRef(active)
  // A label, a reading's words or which tab is open (the open tab's name is the one shown) is what can change the bar's
  // widths; the bar's own fit changing is not. A tab opened (not one that mounts open) glides the bar to its new places.
  useLayoutEffect(() => {
    if (active && !wasOpen.current && button.current) opened(button.current)
    wasOpen.current = active
    changed()
  }, [changed, opened, label, words, active])
  // A tab going away moves the ones after it.
  useLayoutEffect(() => () => changed(), [changed])
  const named = words ? `${label}, ${words}` : label
  const iconic = Boolean(Icon) && !touch
  // Only the open tab's name, and only while the bar has room for it.
  const showsName = iconic && active && fit === "named"
  const tab = (
    <button
      ref={button}
      type="button"
      role="tab"
      aria-label={named}
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      data-open={active || undefined}
      data-fit={fit}
      data-icon-tab={iconic || undefined}
      data-named={showsName || undefined}
      className={cn(
        "pressable flex shrink-0 items-center whitespace-nowrap transition-colors duration-100",
        iconic
          ? "h-7 min-w-8 justify-center gap-1.5 px-2 text-label font-medium"
          : cn("gap-1.5 text-ui", touch ? "h-10" : "h-7", fit === "tight" ? "px-1.5" : "px-2.5"),
        active
          ? iconic ? "bg-fill-selected text-foreground" : "bg-raised text-foreground"
          : "text-muted-foreground hover:bg-fill-hover hover:text-foreground",
        className
      )}
      {...rest}
    >
      {iconic && Icon ? <Icon className="size-4 shrink-0" /> : label}
      {showsName ? <span data-tab-name>{label}</span> : null}
      {/* Kept mounted whatever the fit, so a reading's words stay in the tab's name while it shows none of them. */}
      {reading ? (
        <TabWordsContext.Provider value={setWords}>
          <span className={fit === "tight" ? "hidden" : "contents"}>{reading}</span>
        </TabWordsContext.Provider>
      ) : null}
    </button>
  )
  if (!iconic) return tab
  return (
    <Tooltip>
      <TooltipTrigger asChild>{tab}</TooltipTrigger>
      <TooltipContent side="bottom" data-tab-tooltip className="gap-2">
        <span>{label}</span>
        {keys?.length ? <Keys keys={keys} inverted /> : null}
      </TooltipContent>
    </Tooltip>
  )
}

/**
 * A tab's reading: its count after the icon (and the open tab's name) or word, or a dot where it has no number (a live control), until the bar
 * is too narrow for it. Its words ("2 need you") go only to the tab's accessible name: on screen the count says it.
 */
export function TabReading({ words, count, attention = false, live = false }: {
  words: string
  /** What the tab shows; left out, a dot. */
  count?: string
  attention?: boolean
  /** Something running now: the dot in the positive hue. */
  live?: boolean
}) {
  const fit = useTabFit()
  useTabWords(words)
  if (fit === "tight") return null
  if (!count) return <span data-tab-reading="dot" aria-hidden className={cn("size-1.5 shrink-0 rounded-full", attention ? "bg-attention" : live ? "bg-positive" : "bg-faint")} />
  return (
    <span data-tab-reading="count" className={cn("tabular shrink-0 text-label leading-none", attention ? "font-medium text-attention" : "text-faint")}>
      {count}
    </span>
  )
}

/**
 * The bar the tabs sit in: 40px, one line, never scrolling or clipping, the open panel's controls at its end. As its
 * real width runs out the open tab's name goes, then the counts (`useTabBarFit`). Another tab opening takes the name
 * with it, and the tabs glide to their new places rather than jump (the row is their offset parent, so it can read
 * where they're laid out).
 */
export function SideTabs({ label, touch = false, actions, children }: {
  label: string
  touch?: boolean
  /** The open panel's own few controls, at the bar's end, so the panel needs no header row of its own. */
  actions?: ReactNode
  children: ReactNode
}) {
  const bar = useRef<HTMLElement>(null)
  const row = useRef<HTMLDivElement>(null)
  const { fit, changed, opened } = useTabBarFit(bar, row)
  const value = useMemo(() => ({ fit, changed, opened }), [fit, changed, opened])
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
      <div ref={row} className={cn("relative flex w-max shrink-0 items-center", touch ? "gap-0.5" : "gap-1.5")}>
        <TabBarFitContext.Provider value={value}>{children}</TabBarFitContext.Provider>
      </div>
      {actions ? <div data-tab-actions className="ml-auto flex shrink-0 items-center gap-0.5 pl-2">{actions}</div> : null}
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
