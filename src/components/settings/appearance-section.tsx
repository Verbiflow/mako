import { ListCard, Segmented, SettingRow } from "@/components/ui/kit"
import { setPref, usePrefs, type Theme } from "@/state/prefs"
import { undoAppearance } from "@/state/account-preferences"
import { BackgroundPicker, ThemePicker } from "./theme-picker"

export function AppearanceSection() {
  const theme = usePrefs((prefs) => prefs.theme)
  const appearance = usePrefs((prefs) => prefs.appearance)
  const saved = usePrefs((prefs) => prefs.savedThemes)

  return (
    <ListCard>
      <SettingRow
        title="Theme"
        description="Follows the system when set to Auto"
      >
        <Segmented<Theme>
          value={theme}
          options={[
            { value: "dark", label: "Dark" },
            { value: "light", label: "Light" },
            { value: "system", label: "Auto" },
          ]}
          onChange={(next) => setPref("theme", next)}
        />
      </SettingRow>
      <div data-setting-row="palette" className="flex flex-col gap-3 py-3">
        <div>
          <div data-setting-title className="text-ui font-medium">Palette</div>
          <p className="mt-0.5 max-w-[34rem] text-label leading-relaxed text-muted-foreground">On every window and device; your agents can change it too</p>
        </div>
        <ThemePicker
          appearance={appearance}
          saved={saved}
          onChoose={(next) => setPref("appearance", next)}
          onSave={(next) => setPref("savedThemes", next)}
          onUndo={undoAppearance}
        />
      </div>
      <div data-setting-row="background" className="flex flex-col gap-3 py-3">
        <div>
          <div data-setting-title className="text-ui font-medium">Background</div>
          <p className="mt-0.5 max-w-[34rem] text-label leading-relaxed text-muted-foreground">Behind an empty Thread. Moving ones rest while you type, and whenever the window is out of sight</p>
        </div>
        <BackgroundPicker appearance={appearance} onChoose={(next) => setPref("appearance", next)} />
      </div>
    </ListCard>
  )
}
