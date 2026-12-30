import { ListCard, Segmented, SettingRow } from "@/components/ui/kit"
import { setPref, usePrefs, type Theme } from "@/state/prefs"
import { undoAppearance } from "@/state/account-preferences"
import { ThemePicker } from "./theme-picker"

/**
 * The theme, one choice of palette, background and chrome together with a Customize for the rest, and the mode it's
 * worn in. The mode's preference is still called `theme` (`prefs.ts`); the person reads it as Mode.
 */
export function AppearanceSection() {
  const mode = usePrefs((prefs) => prefs.theme)
  const appearance = usePrefs((prefs) => prefs.appearance)
  const saved = usePrefs((prefs) => prefs.savedThemes)

  return (
    <ListCard>
      <SettingRow title="Mode">
        <Segmented<Theme>
          label="Mode"
          value={mode}
          options={[
            { value: "system", label: "System" },
            { value: "light", label: "Light" },
            { value: "dark", label: "Dark" },
          ]}
          onChange={(next) => setPref("theme", next)}
        />
      </SettingRow>
      <div data-setting-row="theme" className="pb-3">
        <span className="sr-only" data-setting-title>Theme</span>
        <ThemePicker
          appearance={appearance}
          saved={saved}
          onChoose={(next) => setPref("appearance", next)}
          onSave={(next) => setPref("savedThemes", next)}
          onUndo={undoAppearance}
        />
      </div>
    </ListCard>
  )
}
