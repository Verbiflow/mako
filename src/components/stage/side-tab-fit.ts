import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type RefObject } from "react"
import { flushSync } from "react-dom"
import { EASE_OUT, motionMs, reducedMotion } from "@/lib/motion"

/**
 * How much a tab bar's tabs say, from the most to the least: the open tab's icon and name, every other tab its icon,
 * each with its count (`named`); icons and counts (`bare`); icons alone, a word tab drawn tighter (`tight`). The bar
 * picks the first that fits its real width, so the tabs never scroll and never clip. Only the open tab ever shows its
 * name: the rest name themselves in their tooltips.
 */
export const TAB_FITS = ["named", "bare", "tight"] as const
export type TabFit = (typeof TAB_FITS)[number]

export interface TabBarFit {
  fit: TabFit
  /** A tab's label or reading changed, or a tab came or went: what each fit needs is measured again. */
  changed: () => void
  /** This tab was just opened: once the bar has fitted itself, the tabs glide from where they stood (`glideTabs`). */
  opened: (tab: HTMLElement) => void
}

export const TabBarFitContext = createContext<TabBarFit>({ fit: "named", changed: () => undefined, opened: () => undefined })

/** A tab's reading tells its tab the words it stands for, so the tab can carry them in its name and tooltip. */
export const TabWordsContext = createContext<(words: string | undefined) => void>(() => undefined)

export function useTabFit(): TabFit {
  return useContext(TabBarFitContext).fit
}

export function useTabWords(words: string | undefined): void {
  const report = useContext(TabWordsContext)
  useLayoutEffect(() => {
    report(words)
    return () => report(undefined)
  }, [report, words])
}

/**
 * The fit a bar's tabs take: measured with a ResizeObserver on the bar, never from a breakpoint.
 * Each fit's natural width is remembered once drawn, so the bar steps back up only to a fit known (or not yet known) to
 * fit, and a reading's words changing forgets them all. Once it rests, where each tab stands is noted, so a tab opened
 * next can glide the others from there.
 */
export function useTabBarFit(bar: RefObject<HTMLElement | null>, row: RefObject<HTMLElement | null>): TabBarFit {
  const [level, setLevel] = useState(0)
  const current = useRef(0)
  const needs = useRef<Array<number | undefined>>([])
  const places = useRef(new Map<HTMLElement, number>())
  const opening = useRef<HTMLElement | null>(null)
  const measure = useCallback(function measure(): void {
    const outer = bar.current
    const inner = row.current
    if (!outer || !inner) return
    const style = getComputedStyle(outer)
    // The open panel's own controls at the bar's end (`SideTabs`' actions) take their width from the tabs' room.
    const actions = outer.querySelector<HTMLElement>("[data-tab-actions]")?.getBoundingClientRect().width ?? 0
    const room = outer.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - actions
    const need = inner.getBoundingClientRect().width
    const at = current.current
    needs.current[at] = need
    let next = at
    if (need > room + 0.5 && at < TAB_FITS.length - 1) next = at + 1
    else if (at > 0) {
      const above = needs.current[at - 1]
      if (above === undefined || above <= room + 0.5) next = at - 1
    }
    if (next === at) {
      // At rest: a tab just opened glides the others from where they stood, against the fit the bar settled on.
      const tab = opening.current
      opening.current = null
      if (tab) glideTabs(inner, tab, places.current)
      places.current = placesOf(inner)
      return
    }
    current.current = next
    // Drawn now, before the frame paints, and measured again: two fits can be the same width (no readings to drop).
    flushSync(() => setLevel(next))
    measure()
  }, [bar, row])
  useLayoutEffect(() => {
    const outer = bar.current
    const inner = row.current
    if (!outer || !inner) return
    // Only the bar is watched: redrawing the tabs inside an observer that also watches them is a ResizeObserver loop.
    // What changes the tabs' own width is a label or a reading's words (`changed`), or the font arriving.
    // Refitted in the next frame, not inside the observer's callback: a fit that shows or hides the open tab's name
    // moves what other observers on the page watch, and redrawing it within this callback was a ResizeObserver loop.
    let frame = 0
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(measure)
    })
    observer.observe(outer)
    // Out of the layout effect (no flushSync inside one), still before the first paint.
    queueMicrotask(measure)
    let live = true
    void document.fonts?.ready.then(() => {
      if (live) {
        needs.current = []
        measure()
      }
    })
    return () => {
      live = false
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [bar, row, measure])
  const changed = useCallback(() => {
    needs.current = []
    queueMicrotask(measure)
  }, [measure])
  const opened = useCallback((tab: HTMLElement) => {
    opening.current = tab
  }, [])
  return { fit: TAB_FITS[level] ?? "named", changed, opened }
}

const GLIDE = "tab-glide"

/** Where each tab is laid out in its row, transforms aside (the row is the tabs' offset parent). */
function placesOf(row: HTMLElement): Map<HTMLElement, number> {
  return new Map([...row.querySelectorAll<HTMLElement>("[role=tab]")].map((tab) => [tab, tab.offsetLeft]))
}

/**
 * Another tab opened: the name went with it, so the tabs past the one that closed changed place. They're laid out
 * once at their new places and glide there from where they were drawn, by `transform`, and the new name fades in;
 * nothing lays out per frame. A glide still running turns around from where it's drawn. Nothing moves on the bar's
 * first fit, in a hidden window or under reduced motion.
 */
function glideTabs(row: HTMLElement, opened: HTMLElement, before: Map<HTMLElement, number>): void {
  if (before.size === 0 || document.hidden || reducedMotion()) return
  const origin = row.getBoundingClientRect().left
  const timing = { id: GLIDE, duration: motionMs("menu"), easing: EASE_OUT }
  for (const [tab, now] of placesOf(row)) {
    const was = before.get(tab)
    if (was === undefined) continue
    // Where it's drawn this instant: its old place, and whatever a glide still running adds to it.
    const drawn = was + (tab.getBoundingClientRect().left - origin - now)
    for (const running of tab.getAnimations()) if (running.id === GLIDE) running.cancel()
    const delta = drawn - now
    if (Math.abs(delta) >= 0.5) tab.animate([{ transform: `translateX(${delta}px)` }, { transform: "none" }], timing)
  }
  opened.querySelector("[data-tab-name]")?.animate([{ opacity: 0 }, { opacity: 1 }], timing)
}
