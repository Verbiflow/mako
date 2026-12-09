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
  /** Select a destination within the section for a search result, using the trimmed, lowercase query. */
  readonly onSearch?: (query: string) => void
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
export function rowMatches(row: SettingsRow, term: string): boolean {
  return row.title.toLowerCase().includes(term) || (row.keywords?.some((keyword) => keyword.toLowerCase().includes(term)) ?? false)
}

/**
 * The section a link (`section#anchor`) lands on: the one its id or an alias names. A link to a setting whose page it
 * moved off (`appearance#open-files-with` once Editor joined General) lands where that setting is now drawn, so every
 * link written before the pages were merged still reaches its setting.
 */
export function sectionForLink<Section extends Pick<SettingsSection, "id" | "aliases" | "rows">>(sections: readonly Section[], link: string): Section | undefined {
  const [id = "", anchor] = link.split("#")
  const named = sections.find((entry) => entry.id === id || entry.aliases?.includes(id))
  if (!anchor || named?.rows?.some((row) => rowAnchor(row) === anchor)) return named
  return sections.find((entry) => entry.rows?.some((row) => rowAnchor(row) === anchor)) ?? named
}

/** The rows of a section a search finds, named ones first, in the order drawn. */
export function matchedRows(section: SettingsSection, term: string): SettingsRow[] {
  if (!term) return []
  const rows = section.rows ?? []
  const named = rows.filter((row) => row.title.toLowerCase().includes(term))
  return [...named, ...rows.filter((row) => !named.includes(row) && rowMatches(row, term))]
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

/** Where a search goes as it's typed, and the setting it lights. */
export interface SearchLanding {
  readonly section: SettingsSection
  readonly row?: SettingsRow
}

/**
 * Where Settings' search lands as `term` is typed: the open section while it has a setting the words name, or while it
 * answers at all, else the first section that does; with the first setting there the words name.
 */
export function searchLanding(
  sections: readonly SettingsSection[],
  activeId: string,
  term: string,
  harnesses: readonly { provider: string; displayName: string }[]
): SearchLanding | undefined {
  if (!term) return undefined
  const hits = sections.filter((entry) => sectionMatches(entry, term, harnesses))
  const section = hits.find((entry) => entry.id === activeId && matchedRows(entry, term).length) ?? hits.find((entry) => entry.id === activeId) ?? hits[0]
  if (!section) return undefined
  const row = matchedRows(section, term)[0]
  return row ? { section, row } : { section }
}

/**
 * Where Enter in Settings' search goes, among the sections `shown` for `term`: the first setting found (the open
 * section's first), or the first section when no setting is.
 */
export function enterLanding(shown: readonly SettingsSection[], activeId: string, term: string): SearchLanding | undefined {
  if (!term) return undefined
  const section = shown.find((entry) => entry.id === activeId && matchedRows(entry, term).length) ?? shown.find((entry) => matchedRows(entry, term).length) ?? shown[0]
  if (!section) return undefined
  const row = matchedRows(section, term)[0]
  return row ? { section, row } : { section }
}
