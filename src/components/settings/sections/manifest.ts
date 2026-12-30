import type { ComponentType } from "react"
import type { LucideIcon } from "lucide-react"
import { settingAnchor } from "@/lib/setting-anchor"

/**
 * The four nav groups, in the order the rail lists them: the agents and what they run on, how the app behaves and
 * looks, the work (projects, Git and what agents are handed), and Mako itself.
 */
export const SETTINGS_GROUPS = [
  "Agents",
  "App",
  "Work",
  "Mako",
] as const

export type SettingsGroup = (typeof SETTINGS_GROUPS)[number]

/**
 * One settings section: what the nav calls it, where it sits, what the
 * search index knows it by, and what renders in the panel. Ids are part of
 * the deep-link contract — `mako:settings` events carry them — so they never
 * change even when a title does.
 */
export interface SettingsSection {
  readonly id: string
  /** Ids of sections merged into this one, so their deep links still land here. */
  readonly aliases?: readonly string[]
  readonly title: string
  readonly group: SettingsGroup
  readonly icon: LucideIcon
  readonly keywords: readonly string[]
  /** Bring a row on a nested page into view before looking for its anchor. */
  readonly onReveal?: (anchor: string) => void
  /** The section has a row per harness, so every harness's name finds it too. */
  readonly perHarness?: true
  /** Its settings one by one, in the order drawn: what a search or the palette finds and lands on (`section#anchor`). */
  readonly rows?: readonly SettingsRow[]
  readonly Component: ComponentType
}

/**
 * One setting in a section, or one group of them drawn as one (a list of models, a table): its name as drawn, which
 * finds and anchors it, and the other words people use for it.
 */
export interface SettingsRow {
  readonly title: string
  /** Where it's drawn, when that isn't its name's `settingAnchor` (a row whose name changes, a group's own id). */
  readonly anchor?: string
  /** A short link above long lists for a group that is always present. */
  readonly shortcut?: string
  readonly keywords?: readonly string[]
}

/** Where a row of a section lands: `settingAnchor` of its name unless it names its own. */
export function rowAnchor(row: SettingsRow): string {
  return row.anchor ?? settingAnchor(row.title)
}

/** The deep link to a row: its section's id, then its anchor, as `mako:settings` takes it. */
export function rowLink(section: Pick<SettingsSection, "id">, row: SettingsRow): string {
  return `${section.id}#${rowAnchor(row)}`
}

/** Whether a row answers a search: its name or one of its words holds the lowercase `term`. */
function rowMatches(row: SettingsRow, term: string): boolean {
  return row.title.toLowerCase().includes(term) || (row.keywords?.some((keyword) => keyword.toLowerCase().includes(term)) ?? false)
}

/**
 * The section a link (`section#anchor`) lands on: the one its id or an alias names. A link to a setting whose page it
 * moved off (`appearance#open-files-with` once Editor joined General) lands where that setting is now drawn, so every
 * link written before the pages were merged still reaches its setting.
 */
export function sectionForLink<Section extends Pick<SettingsSection, "id" | "title" | "aliases" | "rows">>(sections: readonly Section[], link: string): Section | undefined {
  const [id = "", anchor] = link.split("#")
  const named = sections.find((entry) => entry.id === id || entry.aliases?.includes(id))
  if (!anchor || named?.rows?.some((row) => rowAnchor(row) === anchor)) return named
  // Some former subheadings are now pages of their own.
  const page = sections.find((entry) => entry.id === anchor || settingAnchor(entry.title.replace(" & ", " and ")) === anchor)
  return sections.find((entry) => entry.rows?.some((row) => rowAnchor(row) === anchor)) ?? page ?? named
}

/** The rows of a section a search finds, named ones first, in the order drawn. */
export function matchedRows(section: SettingsSection, term: string): SettingsRow[] {
  if (!term) return []
  const rows = section.rows ?? []
  const named = rows.filter((row) => row.title.toLowerCase().includes(term))
  const other = rows.filter((row) => !named.includes(row) && rowMatches(row, term))
  const words = term.split(/\s+/)
  if (words.length < 2) return [...named, ...other]
  const title = section.title.toLowerCase()
  const combined = rows.filter((row) => {
    if (rowMatches(row, term) || !words.some((word) => rowMatches(row, word))) return false
    return words.every((word) => title.includes(word) || rowMatches(row, word))
  })
  return [...named, ...other, ...combined]
}

/** A section's search words: its own, and every harness's names when it has a row per harness. */
export function sectionKeywords(
  section: SettingsSection,
  harnesses: readonly { provider: string; displayName: string }[]
): readonly string[] {
  return section.perHarness
    ? [...section.keywords, ...harnesses.flatMap((harness) => [harness.displayName, harness.provider])]
    : section.keywords
}

/** Whether a section answers a search: its name, one of its words, or one of its rows. Every section answers none. */
export function sectionMatches(
  section: SettingsSection,
  term: string,
  harnesses: readonly { provider: string; displayName: string }[]
): boolean {
  if (!term) return true
  return (
    section.title.toLowerCase().includes(term) ||
    sectionKeywords(section, harnesses).some((keyword) => keyword.toLowerCase().includes(term)) ||
    matchedRows(section, term).length > 0
  )
}

/** Prefer a page named explicitly, then the best row title before looser keyword matches. */
export function enterLanding(shown: readonly SettingsSection[], activeId: string, term: string): { section: SettingsSection; row?: SettingsRow } | undefined {
  if (!term) return undefined
  const page = shown.find((entry) => entry.title.toLowerCase() === term || entry.title.toLowerCase().startsWith(`${term} & `))
  if (page) return { section: page }
  const hits = shown.flatMap((section) => matchedRows(section, term).map((row) => ({ section, row })))
  const best = hits.find(({ row }) => row.title.toLowerCase() === term)
    ?? hits.find(({ row }) => row.title.toLowerCase().includes(term))
    ?? hits.find(({ section }) => section.id === activeId)
    ?? hits[0]
  if (best) return best
  return shown[0] ? { section: shown[0] } : undefined
}
