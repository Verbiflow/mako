import { useLayoutEffect, useRef, useState, type ReactNode } from "react"

const PAGE = 20

/** Mount inside the disclosure so closing it also forgets how far we paged. */
export function PagedRows<T>({ rows, render }: { rows: readonly T[]; render: (row: T) => ReactNode }) {
  const [limit, setLimit] = useState(PAGE)
  const list = useRef<HTMLDivElement>(null)
  const focusFrom = useRef<number | null>(null)
  useLayoutEffect(() => {
    if (focusFrom.current === null) return
    // The last press removes the button. Keep keyboard readers at the start of the new page.
    list.current?.querySelectorAll<HTMLElement>("[data-thread-row]")[focusFrom.current]?.focus()
    focusFrom.current = null
  }, [limit])

  const remaining = rows.length - limit
  return (
    <div ref={list} className="contents">
      {rows.slice(0, limit).map(render)}
      {remaining > 0 ? (
        <button
          type="button"
          data-rail-more={remaining}
          onClick={() => {
            focusFrom.current = limit
            setLimit(limit + PAGE)
          }}
          className="pressable flex h-7 w-full items-center px-2.5 text-left text-label text-faint hover:bg-fill-hover hover:text-muted-foreground"
        >
          Show {Math.min(remaining, PAGE)} more
          <span className="tabular ml-1.5 text-faint/60">of {remaining}</span>
        </button>
      ) : null}
    </div>
  )
}
