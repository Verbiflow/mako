import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react"
import { SectionTitleContext } from "@/components/settings/section-title"
import { ArrowDownIcon, SearchIcon, MenuIcon } from "lucide-react"
import { cn } from "@/lib/utils"
import { enterLanding, matchedRows, rowAnchor, sectionKeywords, sectionMatches, SETTINGS_GROUPS, type SettingsRow, type SettingsSection } from "@/components/settings/sections/manifest"
import { revealSetting } from "@/lib/setting-anchor"
import type { HarnessDescriptor } from "@/lib/types"
import { useThreads } from "@/state/thread-store"
import { Keys } from "@/components/ui/kit"

/** The keyword that earned a row its place in a filtered nav — shown as a
 * small chip so a hit on "daemon" under Agents is legible, not mysterious. */
function matchedKeyword(
  entry: SettingsSection,
  term: string,
  harnesses: readonly HarnessDescriptor[]
): string | undefined {
  if (entry.title.toLowerCase().includes(term) || matchedRows(entry, term).length) return undefined
  return sectionKeywords(entry, harnesses).find((keyword) => keyword.toLowerCase().includes(term))
}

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
  const shown = sections.filter((entry) => sectionMatches(entry, term, descriptors))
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
    main.current?.focus({ preventScroll: true })
  }
  return (
    <div className="flex min-h-0 flex-1 max-md:flex-col">
      <nav
        aria-label="Settings"
        data-takes-escape={expanded || undefined}
        onKeyDown={(event) => {
          if (event.key === "Escape" && expanded && !query) {
            event.stopPropagation()
            setExpanded(false)
            menu.current?.focus()
          }
        }}
        className="flex w-56 shrink-0 flex-col max-md:max-h-full max-md:w-full"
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
            className="pressable flex size-8 shrink-0 items-center justify-center hover:bg-fill-hover md:hidden"
          >
            <MenuIcon className="size-4" />
          </button>
          <label className="flex h-8 min-w-0 flex-1 items-center gap-2 bg-raised px-2.5 focus-within:[box-shadow:inset_0_0_0_1px_var(--border)]">
            <SearchIcon className="size-3.5 shrink-0 text-faint" />
            <input
              ref={searchRef}
              value={query}
              onChange={(event) => onQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && query) {
                  event.stopPropagation()
                  onQuery("")
                } else if (event.key === "Enter" && term && !event.nativeEvent.isComposing) {
                  // Enter goes to the first setting found, or the first section when no setting is.
                  event.preventDefault()
                  const first = enterLanding(shown, active.id, term)
                  if (first) go(first.section, first.row)
                }
              }}
              placeholder="Search settings"
              aria-label="Search settings"
              className="min-w-0 flex-1 bg-transparent text-ui placeholder:text-faint focus:outline-none"
            />
            {query ? null : <Keys keys={["⌘", "F"]} />}
          </label>
        </div>

        <div className={cn("flex min-h-0 flex-1 flex-col overflow-y-auto px-3 pb-3 max-md:flex-auto", !expanded && !term && "max-md:hidden")}>
          {shown.length === 0 ? (
            <p className="px-2 pt-3 text-ui text-faint">
              Nothing matches “{query.trim()}”.
            </p>
          ) : (
            SETTINGS_GROUPS.map((group) => {
              const entries = shown.filter((entry) => entry.group === group)
              if (entries.length === 0) return null
              return (
                <div key={group} className="flex shrink-0 flex-col gap-px">
                  <div className="px-2 pt-3 pb-1 text-label text-faint">
                    {group}
                  </div>
                  {entries.map((entry) => {
                    const chip = term ? matchedKeyword(entry, term, descriptors) : undefined
                    const rows = term ? matchedRows(entry, term) : []
                    const selected = active.id === entry.id
                    const Icon = entry.icon
                    return (
                      <div key={entry.id} className="flex flex-col gap-px">
                        <button
                          type="button"
                          data-settings-section={entry.id}
                          aria-current={selected ? "page" : undefined}
                          onClick={() => go(entry)}
                          className={cn(
                            "pressable flex h-7 w-full items-center gap-2.5 px-2 text-left text-ui transition-colors duration-100",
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
                          {chip ? (
                            <span className="max-w-20 truncate text-label text-faint">
                              {chip}
                            </span>
                          ) : null}
                        </button>
                        {rows.map((row) => (
                          <button
                            key={rowAnchor(row)}
                            type="button"
                            data-settings-row={`${entry.id}#${rowAnchor(row)}`}
                            onClick={() => go(entry, row)}
                            className="pressable flex min-h-7 w-full items-center py-1 pr-2 pl-8.5 text-left text-label text-muted-foreground transition-colors duration-100 hover:bg-fill-hover hover:text-foreground"
                          >
                            <span className="min-w-0">{row.title}</span>
                          </button>
                        ))}
                      </div>
                    )
                  })}
                </div>
              )
            })
          )}
          {foot && !term ? <div className="mt-auto flex flex-col items-start gap-0.5 pt-3">{foot}</div> : null}
        </div>
      </nav>

      <main ref={main} tabIndex={-1} aria-label={active.title} className="min-w-0 flex-1 overflow-y-auto bg-surface outline-hidden">
        <div
          key={active.id}
          className="flex w-full max-w-[50rem] flex-col gap-8 max-md:gap-4 px-[clamp(1rem,2vw,2rem)] pt-5 pb-16 lg:pt-9 animate-in fade-in-0 slide-in-from-bottom-1 duration-200"
        >
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
            <h2 className="text-title font-semibold">
              {active.title}
            </h2>
            {shortcuts.length ? (
              <div className="flex flex-wrap gap-1">
                {shortcuts.map((row) => (
                  <button
                    key={rowAnchor(row)}
                    type="button"
                    onClick={() => go(active, row)}
                    className="pressable flex h-7 items-center gap-1 px-2 text-label text-muted-foreground hover:bg-fill-hover hover:text-foreground"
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
