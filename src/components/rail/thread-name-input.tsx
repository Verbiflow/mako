import { useRef } from "react"
import type { ThreadRef } from "@/lib/types"
import { renameThreadTitle } from "@/state/thread-titles"

/** Moving straight to another Thread commits an edit too. Escape always discards it. */
export function ThreadNameInput({ thread, row, shown, close, className }: {
  thread?: string
  row: ThreadRef
  shown: string
  close: () => void
  className: string
}) {
  const finished = useRef(false)
  const finish = (title?: string) => {
    if (finished.current) return
    finished.current = true
    if (title !== undefined) void renameThreadTitle({ thread, path: row.path, title, shown, native: row.title })
    close()
  }
  return (
    <input
      autoFocus
      aria-label="Thread name"
      defaultValue={shown}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.nativeEvent.isComposing) return
        if (event.key === "Enter") finish(event.currentTarget.value)
        if (event.key === "Escape") finish()
      }}
      onBlur={(event) => finish(event.currentTarget.value)}
      className={className}
    />
  )
}
