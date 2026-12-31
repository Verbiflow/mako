import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react"
import { SectionTitleContext } from "@/components/settings/section-title"
import { ArrowDownIcon, SearchIcon, MenuIcon, XIcon, CornerDownLeftIcon } from "lucide-react"
import { cn } from "@/lib/utils"
import { settingsResults, rowAnchor, rowLink, SETTINGS_GROUPS, type SettingsRow, type SettingsSection } from "@/components/settings/sections/manifest"
import { revealSetting } from "@/lib/setting-anchor"
import { useThreads } from "@/state/thread-store"
import { Keys } from "@/components/ui/kit"

/**
 * Settings' two panes, wherever Settings is drawn: the desktop's window and a laptop's browser alike. A grouped nav
 * with its search-as-index at the side, one section at a time in a readable column beside it. What the sections are is
 * the caller's: the desktop's, or what a browser can reach.
 */
export function SettingsPanes({ sections, active, query, onQuery, onSectionChange, searchRef, foot, asked }: {
  sections: readonly SettingsSection[]
  active: SettingsSection
  query: string
  onQuery: (query: string) => void
  onSectionChange: (id: string) => void
  searchRef?: RefObject<HTMLInputElement | null>
  /** Under the nav: what the window says of itself (its settings file, its version). */
  foot?: ReactNode
  /**
   * A setting of the active section a link asked for (`section#anchor`), and when: lit as it's drawn, and again each
   * time it's asked for.
   */
  asked?: { anchor?: string; at: number }
}) {
  const descriptors = useThreads((state) => state.descriptors)
  // Search filters the nav. The page still updates from its own state, context and subscriptions.
  const { Component } = active
  const page = useMemo(() => <Component />, [Component])
  const term = query.trim().toLowerCase()
  const results = settingsResults(sections, active.id, term, descriptors)
  const firstResult = useRef<HTMLButtonElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const search = searchRef ?? field
  const clear = () => {
    onQuery("")
    search.current?.focus()
  }
  const shortcuts = active.rows?.filter((row) => row.shortcut) ?? []
  const main = useRef<HTMLElement>(null)
  const [expanded, setExpanded] = useState(false)
  const menu = useRef<HTMLButtonElement>(null)
  const [picked, setPicked] = useState<{ section: string; anchor?: string; at: number }>()
  const latest = picked && picked.section === active.id && (!asked || picked.at > asked.at) ? picked : asked
  const anchor = latest?.anchor
  const at = latest?.at
  useEffect(() => {
    if (!anchor) {
      main.current?.scrollTo(0, 0)
      return
    }
    active.onReveal?.(anchor)
    const row = active.rows?.find((entry) => rowAnchor(entry) === anchor)
    return revealSetting({ anchor, title: row?.title }, () => main.current)
  }, [active, anchor, at])
  // Keep the editor mounted while filtering. Only a choice or Enter opens another page.
  const go = (entry: SettingsSection, row?: SettingsRow) => {
    setPicked({ section: entry.id, anchor: row && rowAnchor(row), at: performance.now() })
    onSectionChange(entry.id)
    onQuery("")
    setExpanded(false)
  }
  useEffect(() => {
    if (picked) main.current?.focus({ preventScroll: true })
  }, [picked])
  return (
    <div className="flex min-h-0 flex-1 max-md:flex-col">
      <nav
        aria-label="Settings"
        data-takes-escape={expanded || !!query || undefined}
        onKeyDown={(event) => {
          if (event.key === "Escape" && query) {
            event.stopPropagation()
            clear()
          } else if (event.key === "Escape" && expanded) {
            event.stopPropagation()
            setExpanded(false)
            menu.current?.focus()
          }
        }}
        className={cn("flex w-56 shrink-0 flex-col max-md:max-h-full max-md:w-full", (expanded || term) && "max-md:flex-1")}
      >
        <div className="flex items-center gap-2 p-3 pb-1 max-md:pb-3">
          <button
            type="button"
            ref={menu}
            aria-label="Settings sections"
            aria-expanded={expanded || !!term}
            onClick={() => {
              onQuery("")
              setExpanded(!expanded && !term)
            }}
            className="pressable flex h-10 shrink-0 items-center gap-1 px-2 text-ui hover:bg-fill-hover md:hidden"
          >
            <MenuIcon className="size-4" /> Sections
          </button>
          <div className="flex h-8 max-md:h-10 min-w-0 flex-1 items-center gap-2 bg-raised pl-2.5 pr-1 focus-within:[box-shadow:inset_0_0_0_1px_var(--border)]">
            <SearchIcon className="size-3.5 shrink-0 text-faint" />
            <input
              ref={search}
              value={query}
              onChange={(event) => onQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return
                if (event.key === "ArrowDown" && results.length) {
                  event.preventDefault()
                  firstResult.current?.focus()
                } else if (event.key === "Enter" && term) {
                  event.preventDefault()
                  const first = results[0]
                  if (first) go(first.section, first.row)
                }
              }}
              placeholder="Search settings"
              aria-label="Search settings"
              className="min-w-0 flex-1 bg-transparent text-ui placeholder:text-faint focus:outline-none"
            />
            {query ? (
              <button type="button" aria-label="Clear search" onClick={clear} className="pressable grid size-7 place-items-center text-muted-foreground hover:bg-fill-hover max-md:size-9">
                <XIcon className="size-4" />
              </button>
            ) : searchRef ? (
              <span className="pr-1 max-md:hidden"><Keys keys={[globalThis.navigator?.platform?.includes("Mac") ? "⌘" : "Ctrl", "F"]} /></span>
            ) : null}
          </div>
        </div>

        <div role="status" className="sr-only">
          {term && results.length ? `${results.length} results. Enter opens ${results[0]?.section.title} ${results[0]?.row?.title ?? ""}` : null}
        </div>
        <div key={term} className={cn("flex min-h-0 flex-1 flex-col overflow-y-auto px-3 pb-3 max-md:flex-auto", !expanded && !term && "max-md:hidden")}>
          {term ? (
            results.length ? results.map(({ section, row, keyword }, index) => {
              const Icon = section.icon
              return (
                <button
                  key={row ? rowLink(section, row) : section.id}
                  type="button"
                  ref={index === 0 ? firstResult : undefined}
                  data-settings-section={row ? undefined : section.id}
                  data-settings-row={row ? rowLink(section, row) : undefined}
                  onClick={() => go(section, row)}
                  onKeyDown={(event) => {
                    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return
                    event.preventDefault()
                    const button = event.currentTarget
                    const next = event.key === "ArrowUp" ? button.previousElementSibling ?? search.current : button.nextElementSibling
                    if (next instanceof HTMLElement) next.focus()
                  }}
                  className={cn("pressable flex shrink-0 items-center gap-2 px-2 py-2 text-left hover:bg-fill-hover focus-visible:bg-fill-selected", index === 0 && "bg-fill-selected")}
                >
                  <Icon className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 text-ui">
                    {row?.title ?? section.title}
                    <span className="block text-label text-muted-foreground">{row ? section.title : keyword ?? section.group}</span>
                  </span>
                  {index === 0 ? <CornerDownLeftIcon aria-hidden className="size-3.5 text-muted-foreground" /> : null}
                </button>
              )
            }) : (
              <p role="status" className="px-2 pt-3 text-ui text-muted-foreground wrap-anywhere">
                No settings found for “{query.trim()}”.
              </p>
            )
          ) : (
            SETTINGS_GROUPS.map((group) => {
              const entries = sections.filter((entry) => entry.group === group)
              if (entries.length === 0) return null
              return (
                <div key={group} className="flex shrink-0 flex-col gap-px">
                  <div className="px-2 pt-3 pb-1 text-label text-faint">
                    {group}
                  </div>
                  {entries.map((entry) => {
                    const selected = active.id === entry.id
                    const Icon = entry.icon
                    return (
                      <button
                        key={entry.id}
                        type="button"
                        data-settings-section={entry.id}
                        aria-current={selected ? "page" : undefined}
                        onClick={() => go(entry)}
                        className={cn(
                          "pressable flex h-7 max-md:h-11 w-full items-center gap-2.5 px-2 text-left text-ui transition-colors duration-100",
                          selected
                            ? "bg-fill-selected font-medium text-foreground"
                            : "text-muted-foreground hover:bg-fill-hover hover:text-foreground"
                        )}
                      >
                        <Icon
                          className={cn(
                            "size-4 shrink-0",
                            selected ? "text-foreground" : "text-faint"
                          )}
                        />
                        <span className="min-w-0 flex-1 truncate">{entry.title}</span>
                      </button>
                    )
                  })}
                </div>
              )
            })
          )}
          {foot && !term ? <div className="mt-auto flex flex-col items-start gap-0.5 pt-3">{foot}</div> : null}
        </div>
      </nav>

      <main ref={main} tabIndex={-1} aria-label={active.title} className={cn("@container/settings min-w-0 flex-1 overflow-y-auto bg-surface outline-hidden", (expanded || term) && "max-md:hidden")}>
        <div
          key={active.id}
          className="flex w-full max-w-[50rem] flex-col gap-8 max-md:gap-4 px-[clamp(1rem,2vw,2rem)] pt-5 pb-16 lg:pt-9 animate-in fade-in-0 slide-in-from-bottom-1 duration-200"
        >
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
            <h2 className="text-title font-semibold">
              {active.title}
            </h2>
            {shortcuts.length ? (
              <div aria-label="Jump to" role="group" className="flex flex-wrap gap-1">
                {shortcuts.map((row) => (
                  <button
                    key={rowAnchor(row)}
                    type="button"
                    onClick={() => go(active, row)}
                    className="pressable flex min-h-7 max-md:min-h-9 items-center gap-1 bg-shell/55 px-2 text-label text-foreground hover:bg-fill-hover hover:text-foreground"
                  >
                    {row.shortcut}
                    <ArrowDownIcon className="size-3 text-faint" />
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          <SectionTitleContext value={active.title}>
            {page}
          </SectionTitleContext>
        </div>
      </main>
    </div>
  )
}
