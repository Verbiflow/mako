import { createElement } from "react"
import type { LucideIcon } from "lucide-react"
import { SettingsParts, type SettingsPart } from "./parts"
import type { SettingsGroup, SettingsRow, SettingsSection } from "./manifest"

/** A part of a page, as the section it was before: its name, words, rows and what it draws. */
type Part = Pick<SettingsSection, "title" | "keywords" | "rows" | "perHarness" | "Component"> & { readonly heading?: string }

/**
 * One Settings page made of the sections that were pages of their own: their words and rows together, so search and
 * the palette find each setting where it is now, and each drawn under its own heading. The old pages' ids are the new
 * one's `aliases`, so their links land here.
 */
export function composeSection(page: {
  id: string
  title: string
  group: SettingsGroup
  icon: LucideIcon
  aliases: readonly string[]
  keywords?: readonly string[]
  parts: readonly Part[]
}): SettingsSection {
  const parts: SettingsPart[] = page.parts.map((part) => ({ title: part.heading ?? part.title, Component: part.Component }))
  const rows: SettingsRow[] = page.parts.flatMap((part) => [
    // A part's heading is found by its name; its words find its settings, so a search lands on the setting itself.
    ...(part.heading ?? part.title) === page.title ? [] : [{ title: part.heading ?? part.title }],
    ...(part.rows ?? []),
  ])
  const section: SettingsSection = {
    id: page.id,
    aliases: page.aliases,
    title: page.title,
    group: page.group,
    icon: page.icon,
    keywords: [...new Set([...(page.keywords ?? []), ...page.parts.flatMap((part) => part.keywords)])],
    rows,
    Component: () => createElement(SettingsParts, { page: page.title, parts }),
  }
  return page.parts.some((part) => part.perHarness) ? { ...section, perHarness: true } : section
}
