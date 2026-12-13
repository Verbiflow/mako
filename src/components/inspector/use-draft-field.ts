import { useLayoutEffect, useRef, useSyncExternalStore } from "react"
import type { DraftField } from "@/state/review-drafts"

/** A returning annotation can mount before its slot has a box. Restore the caret without scrolling the stream. */
export function useDraftField<T extends HTMLInputElement | HTMLTextAreaElement>(field: DraftField, focus = true) {
  const ref = useRef<T>(null)
  const value = useSyncExternalStore(field.subscribe, () => field.get().text)
  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return
    const initialFocus = document.activeElement
    const restore = () => {
      const saved = field.get()
      node.setSelectionRange(saved.start, saved.end, saved.direction)
      if (!focus || saved.focus === "away") return
      // CodeView parks focus on its scrolling container when it recycles a focused row.
      const active = document.activeElement
      if ((saved.focus === "new" && initialFocus === active) || active === document.body || active?.contains(node)) node.focus({ preventScroll: true })
      field.set({ focus: node === document.activeElement ? "return" : "away" })
    }
    if (node.offsetHeight) {
      restore()
      return
    }
    const observer = new ResizeObserver(() => {
      if (!node.isConnected || !node.offsetHeight) return
      observer.disconnect()
      restore()
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [field, focus])

  const remember = () => {
    const node = ref.current
    if (node) field.set({ text: node.value, start: node.selectionStart ?? 0, end: node.selectionEnd ?? 0, direction: node.selectionDirection ?? "none" })
  }
  return {
    ref,
    "data-review-field": field.id,
    value,
    onChange: remember,
    onSelect: remember,
    onFocus: () => field.set({ focus: "return" }),
    onBlur: (event: React.FocusEvent<T>) => {
      remember()
      if (event.relatedTarget) field.set({ focus: "away" })
    },
  }
}
