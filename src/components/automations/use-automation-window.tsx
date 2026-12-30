import { useLayoutEffect, useState, type FocusEvent, type ReactNode, type RefObject } from "react"
import { flushSync } from "react-dom"
import { AutomationRows } from "./automation-rows"

const PAGE = 24

/** Keep sections in normal flow, including variable-height fixes and open proposals. A page keeps its measured
 * height when it leaves the viewport. Only its rows and their menus are expensive. */
export function useAutomationWindow(root: RefObject<HTMLDivElement | null>, order: string[], selected?: string, reviewing?: string) {
  const large = order.length > PAGE
  const [visible, setVisible] = useState(() => new Set<number>())
  const [focused, setFocused] = useState<string>()

  useLayoutEffect(() => {
    if (!large || !root.current) return
    const intersecting = new Set<number>()
    const observer = new IntersectionObserver(changes => {
      for (const change of changes) {
        const start = Number(change.target.getAttribute("data-automation-start"))
        if (change.isIntersecting) intersecting.add(start)
        else intersecting.delete(start)
      }
      const next = new Set(intersecting)
      setVisible(previous => next.size === previous.size && [...next].every(index => previous.has(index)) ? previous : next)
    }, { root: root.current, rootMargin: "160px 0px" })
    for (const page of root.current.querySelectorAll("[data-automation-start]")) observer.observe(page)
    return () => observer.disconnect()
  }, [root, large, order])

  const pinned = [selected, reviewing, focused].map(key => key ? order.indexOf(key) : -1)
  function render<T extends { key: string }>(rows: T[], row: (item: T) => ReactNode) {
    if (!large || !rows.length) return rows.map(row)
    const offset = order.indexOf(rows[0]!.key)
    const pages: ReactNode[] = []
    for (let i = 0; i < rows.length; i += PAGE) {
      const start = offset + i
      const count = Math.min(PAGE, rows.length - i)
      const mounted = start === 0 || visible.has(start) || pinned.some(index => index >= start && index < start + count)
      pages.push(
        <AutomationRows key={start} start={start} count={count}>
          {mounted && rows.slice(i, i + count).map(row)}
        </AutomationRows>,
      )
    }
    return pages
  }

  function onFocus(event: FocusEvent) {
    if (!large) return
    // The first page stays mounted. Moving focus within it needs no additional pin or list render.
    const page = event.target.closest<HTMLElement>("[data-automation-start]")
    const key = event.target.closest<HTMLElement>("[data-list-row]")?.dataset.listRow
    setFocused(page?.dataset.automationStart === "0" ? undefined : key)
  }

  // The keyboard may move straight to an unmounted check. Mount it before the caller transfers DOM focus.
  function reveal(key: string) {
    flushSync(() => setFocused(key))
  }

  return { large, render, onFocus, reveal }
}
