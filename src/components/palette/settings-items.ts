import { settingAnchor } from "@/lib/setting-anchor"
import { fieldsOf, type PaletteItem } from "@/components/palette/palette-search"
import { openSettings } from "@/lib/open-settings"

/*
 * Settings in the palette: each section, and each setting of one by its own name (`palette-sources.ts` loads them).
 */

export interface SettingsEntry {
  id: string
  title: string
  group: string
  keywords: readonly string[]
  onSearch?: (query: string) => void
  /** Its settings one by one, each found by its name and words and opened at its row (`section#anchor`). */
  rows?: readonly { title: string; anchor?: string; keywords?: readonly string[] }[]
}

/**
 * Settings' sections as rows: each opens its section, at what was typed when a section can find it there, unless a
 * command of its own opens it (`commanded`: Usage's ⌘U), which is found instead. Then each setting of a section, found
 * by its own name: it opens its section with that row in view and lit.
 */
export function settingsItems(sections: readonly SettingsEntry[], commanded: (section: SettingsEntry) => boolean = () => false): PaletteItem[] {
  return [
    ...sections.filter((section) => !commanded(section)).map(sectionItem),
    ...sections.flatMap((section) => (section.rows ?? []).map((row) => settingItem(section, row))),
  ]
}

function settingItem(section: SettingsEntry, row: NonNullable<SettingsEntry["rows"]>[number]): PaletteItem {
  const link = `${section.id}#${row.anchor ?? settingAnchor(row.title)}`
  return {
    id: `settings:${link}`,
    group: "settings",
    title: row.title,
    fields: fieldsOf(row.title, ...(row.keywords ?? [])),
    primary: 1,
    meta: `Settings › ${section.title}`,
    icon: { kind: "glyph", name: "setting" },
    queryOnly: true,
    run: () => {
      openSettings(link)
    },
  }
}

function sectionItem(section: SettingsEntry): PaletteItem {
  return {
    id: `settings:${section.id}`,
    group: "settings",
    title: section.title,
    fields: fieldsOf(section.title, ...section.keywords),
    primary: 1,
    meta: `Settings · ${section.group}`,
    icon: { kind: "glyph", name: "setting" },
    queryOnly: true,
    run: (query) => {
      const term = query.trim().toLowerCase()
      if (term) section.onSearch?.(term)
      openSettings(section.id)
    },
  }
}
