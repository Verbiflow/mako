import { memo, useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import type { NativeAgent } from "@mako/host/contracts/native-agents"
import { useRowRef } from "@/lib/virtual-row-ref"
import { useVirtualRows } from "@/lib/virtual-rows"

/** A Fin's row before it's measured: its two lines. */
const ROW_ESTIMATE = 48

/**
 * A long section's rows, drawn as they scroll into the panel: an Apex of a few hundred Fins, opened past its first
 * rows, mounts a screenful. The panel's own scroller scrolls them, so the list says where it starts inside it
 * (`scrollMargin`), read again whenever the Overview above it changes height.
 */
export const WindowedFins = memo(function WindowedFins({
  fins,
  row,
}: {
  fins: readonly NativeAgent[]
  /** One Fin's row; the same function while what it closes over stands, so a scroll draws only the rows coming in. */
  row: (agent: NativeAgent) => ReactNode
}) {
  const list = useRef<HTMLDivElement>(null)
  // The list is already in the panel when layout effects run, even on a restored section whose
  // parent hasn't attached its scroll ref yet. Both measurements need that same panel on the first pass.
  const getScrollElement = useCallback(() => list.current?.closest<HTMLDivElement>("[data-sheet-scroll]") ?? null, [])
  const [margin, setMargin] = useState(0)
  useLayoutEffect(() => {
    const element = list.current
    const scrolled = getScrollElement()
    if (!element || !scrolled) return
    const measure = () => {
      const next = Math.round(element.getBoundingClientRect().top - scrolled.getBoundingClientRect().top + scrolled.scrollTop)
      setMargin((held) => (held === next ? held : next))
    }
    measure()
    // Whatever stands above the list (a section opened, folded, a Fin changing section) moves where it starts. Read in
    // the next frame: setting it inside the observer's own pass resizes what it observes, which the browser reports.
    let frame: number | undefined
    const observer = new ResizeObserver(() => {
      frame ??= requestAnimationFrame(() => {
        frame = undefined
        measure()
      })
    })
    for (const above of scrolled.children) observer.observe(above)
    return () => {
      observer.disconnect()
      if (frame !== undefined) cancelAnimationFrame(frame)
    }
  }, [getScrollElement])
  const keyOf = useCallback((index: number) => fins[index]?.nativeId ?? index, [fins])
  const { virtualizer, items, totalSize } = useVirtualRows({
    count: fins.length,
    getScrollElement,
    estimateSize: () => ROW_ESTIMATE,
    overscan: 8,
    scrollMargin: margin,
    getItemKey: keyOf,
  })
  const measureRow = useRowRef(virtualizer)
  return (
    <div ref={list} data-overview-windowed={fins.length} className="relative" style={{ height: totalSize }}>
      {items.map((item) => {
        const agent = fins[item.index]
        return agent ? (
          <div
            key={item.key}
            data-index={item.index}
            ref={measureRow}
            className="absolute inset-x-0 top-0"
            style={{ transform: `translateY(${item.start - margin}px)` }}
          >
            {row(agent)}
          </div>
        ) : null
      })}
    </div>
  )
})
