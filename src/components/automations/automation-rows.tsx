import { useLayoutEffect, useRef, type ReactNode } from "react"

export function AutomationRows({ start, count, children }: { start: number; count: number; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const height = useRef<{ count: number; pixels: number } | undefined>(undefined)
  const mounted = Boolean(children)
  useLayoutEffect(() => {
    const page = ref.current!
    if (!mounted) {
      page.style.height = height.current?.count === count ? `${height.current.pixels}px` : `${count * 3.5}rem`
      return
    }
    page.style.height = ""
    const watch = new ResizeObserver(([entry]) => {
      if (entry) height.current = { count, pixels: entry.contentRect.height }
    })
    watch.observe(page)
    return () => watch.disconnect()
  }, [count, mounted])
  return <div ref={ref} data-automation-start={start}>{children}</div>
}
