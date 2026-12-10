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
      <div data-setting-row="theme" className="flex flex-col gap-3 py-3">
        <div>
          <div data-setting-title className="text-ui font-medium">Theme</div>
          <p className="mt-0.5 max-w-[34rem] text-label leading-relaxed text-muted-foreground">Colours, background and sidebars together, on every window and device; your agents can change it too</p>
        </div>
        <ThemePicker
          appearance={appearance}
          saved={saved}
          onChoose={(next) => setPref("appearance", next)}
          onSave={(next) => setPref("savedThemes", next)}
          onUndo={undoAppearance}
        />
      </div>
      <SettingRow
        title="Mode"
        description="Follows the system when set to Auto"
      >
        <Segmented<Theme>
          label="Mode"
          value={mode}
          options={[
            { value: "dark", label: "Dark" },
            { value: "light", label: "Light" },
            { value: "system", label: "Auto" },
          ]}
          onChange={(next) => setPref("theme", next)}
        />
      </SettingRow>
    </ListCard>
  )
}
