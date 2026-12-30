import { HarnessIcon } from "@/components/ui/provider-icon"
import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react"
import { cn } from "@/lib/utils"
import { browsingModels } from "@/lib/mentions"
import { modelMentions, type MentionCatalog } from "./model-mentions"

/** Browsing never includes destinations. Pin navigation to the exact token as catalogs settle. */
export function useModelMenu(catalog: MentionCatalog, query: string | undefined, pick: (value: string) => void, close: () => void) {
  const id = useId()
  const list = useRef<HTMLDivElement>(null)
  const [choice, setChoice] = useState<{ query: string; value: string }>()
  const rows = useMemo(() => query === undefined ? [] : modelMentions(catalog, query), [catalog, query])
  const open = query !== undefined && (browsingModels(query) || rows.length > 0 || choice?.query === query)
  if (choice && choice.query !== query) setChoice(undefined)
  const active = choice && choice.query === query ? rows.findIndex(row => row.value === choice.value) : 0
  useLayoutEffect(() => {
    if (open) list.current?.children[active]?.scrollIntoView({ block: "nearest" })
  }, [active, open, query])
  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (!open || query === undefined || event.nativeEvent.isComposing || event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return false
    if (!["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].includes(event.key)) return false
    event.preventDefault()
    event.stopPropagation()
    if (event.key === "Escape") close()
    else if (event.key === "Enter" || event.key === "Tab") {
      const row = rows[active]
      const prose = event.key === "Enter" && query.includes(" ") && !choice && !browsingModels(query)
      if (row && !prose) pick(row.value)
      else close()
    } else if (rows.length) {
      const next = event.key === "ArrowDown" ? (active + 1) % rows.length : (active <= 0 ? rows.length : active) - 1
      setChoice({ query, value: rows[next]!.value })
    }
    return true
  }
  const menu = open ? (
    <div className="absolute bottom-full inset-x-0 z-20 mb-1.5 bg-popover p-1 shadow-(--elevation-floating)" data-model-menu>
      <p className="px-2 py-1.5 text-label text-muted-foreground" id={id + "-hint"}>
        <span className="font-medium text-foreground">Mention only</span> · The recipient stays the same
      </p>
      <div ref={list} role="listbox" id={id} aria-label="Models and harnesses" className="max-h-[min(35dvh,22rem)] overflow-y-auto overscroll-contain">
        {rows.map((row, index) => (
          <button key={row.value} id={id + "-" + index} type="button" role="option" tabIndex={-1}
            aria-selected={index === active} title={row.value} onMouseDown={event => event.preventDefault()} onClick={() => pick(row.value)}
            className={cn("flex min-h-8 w-full items-center gap-2 px-2 py-1 text-left text-ui hover:bg-fill-hover pointer-coarse:min-h-11", index === active && "bg-fill-selected")}>
            <HarnessIcon harness={row.harness} className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate">{row.title}</span>
            <span className="max-w-1/2 truncate text-label text-muted-foreground">{row.model ? row.label : "Harness"}{row.model || row.title.toLowerCase() !== row.id ? " · " + row.id : ""}</span>
          </button>
        ))}
      </div>
      {!rows.length && <p role="status" className="px-2 py-3 text-ui text-muted-foreground">No matches. Try another name or press Esc.</p>}
    </div>
  ) : null
  return { menu, keyDown, aria: open ? { "aria-controls": id, "aria-describedby": id + "-hint", "aria-activedescendant": rows[active] ? id + "-" + active : undefined } : {} }
}
