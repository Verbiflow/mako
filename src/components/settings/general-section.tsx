import { useEffect, type ReactNode } from "react"
import { ListCard, Segmented, SettingRow, Toggle } from "@/components/ui/kit"
import { hasMenuBar } from "@/state/application"
import { setPref, usePrefs } from "@/state/prefs"
import { providers, useProviders } from "@/state/providers"
import { EditorSection } from "./editor-section"
import { PrivacySection } from "./privacy-section"

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-ui font-medium">{title}</h3>
      {children}
    </section>
  )
}

/** Settings › General's own rows: which editor opens files, what this install tells Mako, and syncing while closed. */
export function GeneralSection() {
  return (
    <div className="flex flex-col gap-8">
      <Part title="Editor">
        <EditorSection />
      </Part>
      <Part title="Privacy">
        <PrivacySection />
      </Part>
      <WhenClosed />
    </div>
  )
}

/**
 * What Quit does, and what runs while Mako is closed. "When I quit" is a Mac's: Mako stays in the menu bar with its
 * agents at work (`electron/menu-bar.ts`), or quits completely, the host too. Keeping sessions in sync is drawn only
 * where the host can change it (a Mac, sharing the person's data).
 */
function WhenClosed() {
  const loginStart = useProviders((state) => state.daemonLogin)
  const whenQuit = usePrefs((prefs) => prefs.whenQuit)
  useEffect(() => {
    void providers.loadStatus()
  }, [])
  const menuBar = hasMenuBar()
  if (loginStart === null && !menuBar) return null
  return (
    <Part title="When Mako is closed">
      <ListCard>
        {menuBar ? (
          <SettingRow
            title="When I quit"
            description={
              whenQuit === "menu-bar"
                ? "Mako closes its windows and stays in the menu bar, so agents keep working. Open it or quit it completely from there."
                : "Mako and its agents stop. Turns at work pause and go on when you open Mako again."
            }
          >
            <Segmented
              label="When I quit"
              value={whenQuit}
              options={[
                { value: "menu-bar", label: "Keep in menu bar" },
                { value: "quit", label: "Quit completely" },
              ]}
              onChange={(value) => setPref("whenQuit", value)}
            />
          </SettingRow>
        ) : null}
        {loginStart === null ? null : (
          <SettingRow
            title="Keep sessions in sync"
            description="A small background process keeps your agents' sessions read, so Mako opens straight onto them. Off, Mako reads them each time it opens."
          >
            <Toggle label="Keep syncing when closed" on={loginStart} onChange={() => void providers.setDaemonLogin(!loginStart)} />
          </SettingRow>
        )}
      </ListCard>
    </Part>
  )
}
