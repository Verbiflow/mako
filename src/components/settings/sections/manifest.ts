import type { ComponentType } from "react"
import type { LucideIcon } from "lucide-react"
import { settingAnchor } from "@/lib/setting-anchor"

/**
 * The five nav groups, in the order the rail lists them: the agents and what they run on, how the app behaves, each
 * project, the tools agents are handed, and Mako itself.
 */
export const SETTINGS_GROUPS = [
  "Agents",
  "App",
  "Projects",
  "Tools",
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
