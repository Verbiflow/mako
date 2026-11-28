import { useEffect, type ReactNode } from "react"
import { ListCard, SettingRow, Toggle } from "@/components/ui/kit"
import { providers, useProviders } from "@/state/providers"
import { AppearanceSection } from "./appearance-section"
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

/** Settings › General: how Mako looks, which editor opens files, and what this install tells Mako. */
export function GeneralSection() {
  return (
    <div className="flex flex-col gap-8">
      <Part title="Appearance">
        <AppearanceSection />
      </Part>
      <Part title="Editor">
        <EditorSection />
      </Part>
      <Part title="Privacy">
        <PrivacySection />
      </Part>
      <KeepSyncing />
    </div>
  )
}

/**
 * Whether the sessions daemon starts at login, so the sidebar's sessions are current when Mako opens. On by default;
 * drawn only where the host can change it (a Mac, sharing the person's data).
 */
function KeepSyncing() {
  const loginStart = useProviders((state) => state.daemonLogin)
  useEffect(() => {
    void providers.loadStatus()
  }, [])
  if (loginStart === null) return null
  return (
    <Part title="When Mako is closed">
      <ListCard>
        <SettingRow
          title="Keep sessions in sync"
          description="A small background process keeps your agents' sessions read, so Mako opens straight onto them. Off, Mako reads them each time it opens."
        >
          <Toggle label="Keep syncing when closed" on={loginStart} onChange={() => void providers.setDaemonLogin(!loginStart)} />
        </SettingRow>
      </ListCard>
    </Part>
  )
}
