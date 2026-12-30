import { useEffect, useLayoutEffect, useRef, type RefObject } from "react"

/*
 * The keys of every list page (`components/ui/list.tsx`), the same on each: walk, open, back, search, views, check.
 */

const TYPING = "input, textarea, select, [contenteditable=''], [contenteditable='true']"

/** The rows the keyboard walks, in order: every row drawn, none inside a folded section. */
export function walkedRows(root: HTMLElement | null): HTMLElement[] {
  if (!root) return []
  return [...root.querySelectorAll<HTMLElement>("[data-list-row]")].filter((row) => !row.closest("[inert]"))
}

interface ListKeys {
  /** Where the rows are. */
  root: RefObject<HTMLElement | null>
  /** Listening: the page is showing and nothing covers it. */
  enabled: boolean
  /** Complete keyboard order when the DOM contains only a window into the list. */
  windowed?: { order: readonly string[]; reveal: (key: string) => void }
  /** The keyboard's row, kept by the page's store so it comes back with the page. */
  selected: string | undefined
  onSelect: (key: string | undefined) => void
  /** Enter on the selected row. */
  onOpen?: (key: string) => void
  /** Escape, once nothing is being typed. */
  onBack?: () => void
  /** `/` focuses it. */
  search?: RefObject<HTMLInputElement | null>
  /** Number keys pick a view, 1 the first. */
  views?: { count: number; pick: (index: number) => void }
  /**
   * A page's own keys, asked first with the selected row; true when it took the key. Asked for keys typed in a field
   * too (`typing`), where only Escape goes on to the list's own.
   */
  onKey?: (event: KeyboardEvent, selected: string | undefined, typing: boolean) => boolean
}

/**
 * Every list page's keys, from the window while the page shows: `j`/`k` or the arrows walk the rows (the row taking
 * focus and scrolling into view), Enter opens, Escape goes back (first leaving a field), `/` searches, 1–9 pick a view,
 * `x` checks. A key a menu, a dialog or a modifier holds is left alone. The first row is selected when none is, and a
 * row that leaves hands the selection to the one now in its place.
 */
export function useListKeys(keys: ListKeys): void {
  const current = useRef(keys)
  const index = useRef(0)
  useLayoutEffect(() => {
    current.current = keys
  })

  // Keep the selection on a row that's drawn: the first at the start, the one in a departed row's place after.
  useLayoutEffect(() => {
    if (!keys.enabled) return
    const rows = keys.windowed?.order ?? walkedRows(keys.root.current).map(row => row.dataset.listRow!)
    const at = keys.selected === undefined ? -1 : rows.indexOf(keys.selected)
    if (at !== -1) {
      index.current = at
      return
    }
    const next = rows[Math.min(index.current, rows.length - 1)]
    if (next !== keys.selected) keys.onSelect(next)
  })

  // The selected row takes focus as the page opens, and holds it while focus is on the page or nowhere, so Enter and
  // its own keys reach it.
  const focused = useRef(false)
  useEffect(() => {
    if (!keys.enabled) {
      focused.current = false
      return
    }
    if (keys.selected === undefined) return
    const root = keys.root.current
    const row = walkedRows(root).find((each) => each.dataset.listRow === keys.selected)
    const active = document.activeElement
    if (!row || active === row) return
    const resting = !active || active === document.body || (root?.contains(active) && !active.matches(TYPING) && active.closest("[data-list-row]") !== null)
    // Opening, it takes focus from whatever the page now covers (a composer, a rail row).
    if (active?.matches("[data-list-check]")) return
    if (resting || (!focused.current && !root?.contains(active))) {
      row.focus({ preventScroll: true })
      if (keys.windowed?.order) row.scrollIntoView({ block: "nearest" })
    }
    focused.current = true
  }, [keys.enabled, keys.selected, keys.root, keys.windowed?.order])

  useEffect(() => {
    if (!keys.enabled) return
    const onKey = (event: KeyboardEvent) => {
      const { root, onSelect, onOpen, onBack, search, views, onKey: own } = current.current
      let { selected } = current.current
      if (event.defaultPrevented || event.isComposing) return
      if (document.querySelector("[role=dialog], [role=menu], [role=listbox][data-state=open]")) return
      const target = event.target instanceof HTMLElement ? event.target : null
      // The bulk action has its own keyboard controls. A shortcut here must never answer the Inbox row behind it.
      if (target?.closest("[data-list-bulk]")) return
      // Keys pressed elsewhere (the rail, another pane's field) aren't the list's, but Escape outside a field still goes back.
      if (target && target !== document.body && !root.current?.contains(target)) {
        if (event.key === "Escape" && onBack && !target.matches(TYPING) && !event.metaKey && !event.ctrlKey && !event.altKey) {
          event.preventDefault()
          onBack()
        }
        return
      }
      const typing = Boolean(target?.matches(TYPING))
      // A row focused another way (Tab, a click on it) is the selected one.
      const focusedRow = target?.matches("[data-list-row],[data-list-check]") ? target.closest<HTMLElement>("[data-list-row]")?.dataset.listRow : undefined
      if (target?.matches("[data-list-check]") && event.key === "Enter" && !event.ctrlKey && !event.metaKey && !event.altKey && focusedRow) {
        event.preventDefault()
        onOpen?.(focusedRow)
        return
      }
      if (focusedRow !== undefined && focusedRow !== selected) {
        selected = focusedRow
        onSelect(focusedRow)
      }
      if (own?.(event, selected, typing)) {
        event.preventDefault()
        return
      }
      if (typing) {
        if (event.key !== "Escape") return
        event.preventDefault()
        target!.blur()
        walkedRows(root.current).find((row) => row.dataset.listRow === selected)?.focus({ preventScroll: true })
        return
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return
      const down = event.key === "ArrowDown" || event.key === "j"
      const up = event.key === "ArrowUp" || event.key === "k"
      if (down || up) {
        const { windowed } = current.current
        const mounted = walkedRows(root.current)
        const rows = windowed?.order ?? mounted.map(row => row.dataset.listRow!)
        if (!rows.length) return
        const at = selected === undefined ? -1 : rows.indexOf(selected)
        const key = rows[at === -1 ? 0 : Math.max(0, Math.min(rows.length - 1, at + (down ? 1 : -1)))]!
        event.preventDefault()
        let next = mounted.find(row => row.dataset.listRow === key)
        if (!next && windowed) {
          windowed.reveal(key)
          next = walkedRows(root.current).find(row => row.dataset.listRow === key)
        }
        if (!next) return
        onSelect(key)
        next.focus({ preventScroll: true })
        next.scrollIntoView({ block: "nearest" })
        return
      }
      // Enter on a button or link inside a row is that control's own.
      if (event.key === "Enter" && target?.closest("button, a, [role=button]")) return
      if (event.key === "Enter" && selected !== undefined && onOpen) {
        event.preventDefault()
        onOpen(selected)
      } else if (event.key === "Escape" && onBack) {
        event.preventDefault()
        onBack()
      } else if (event.key === "/" && search?.current) {
        event.preventDefault()
        search.current.focus()
        search.current.select()
      } else if (views && /^[1-9]$/.test(event.key) && Number(event.key) <= views.count) {
        event.preventDefault()
        views.pick(Number(event.key) - 1)
      }
    }
    // Ahead of the conversation's own keys: the page covers it, so its Escape and the rest are the page's.
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [keys.enabled])
}
