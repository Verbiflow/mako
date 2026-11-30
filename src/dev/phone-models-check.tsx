// Explicit isolated fixture for the phone's Settings › Models; never imported by the application entry point.
import { createRoot } from "react-dom/client"
import { Toaster } from "@/components/ui/sonner"
import { getMako } from "@/lib/bridge"
import { threadsStore } from "@/state/thread-store"
import { ModelsGroup } from "@/web-client/models-settings"
import type { MacCall } from "@/web-client/fins"
import { applyTheme } from "@/web-client/theme"
import { webPreferencesStore, type WebPreferences } from "@/web-client/account-preferences"
import type { PreferenceName } from "@mako/host/contracts/preferences"
import { fixtureHarnesses } from "./harness-fixtures"
import { installMockBridge } from "./mock-bridge"
import "../web-client/style.css"

/**
 * The phone's Settings › Models (`ModelsGroup`) on the mock bridge's catalogs, as a Mac answers them through the
 * gateway: `?pinned` holds a second Claude model in the account's list, `?away=<harness>` reads that harness as not
 * signed in, `?theme=light` the light theme, and `?mac=none` the screen with every Mac asleep.
 */

const search = new URLSearchParams(location.search)
applyTheme(search.get("theme") === "light" ? "light" : "dark")
installMockBridge()
threadsStore.set({ descriptors: fixtureHarnesses })
const away = search.get("away")

const call: MacCall = async <Result,>(channel: string, args: readonly unknown[]) => {
  const mako = getMako()
  const answer = channel === "mako:fin-defaults"
    ? await mako.finDefaults()
    : channel === "mako:harness-tuning"
      ? await mako.harnessTuning(String(args[0])).then((profile) => (profile.id === away ? { ...profile, available: false, error: "Not signed in" } : profile))
      : undefined
  if (answer === undefined) throw new Error(`The fixture answers no ${channel}`)
  // SAFETY: each channel answers what its bridge method declares, as the Mac's host does through the gateway.
  return answer as Result
}

/** The account's preferences, kept in memory: a change is in effect at once, as the browser's own store makes it. */
const preferences: Pick<WebPreferences, "set"> = {
  set: async (name: PreferenceName, value) => {
    const { values, held } = webPreferencesStore.get()
    webPreferencesStore.set({ values: { ...values, [name]: value ?? undefined }, held: new Set([...held, name]), read: true })
  },
}
if (search.get("pinned") !== null)
  void preferences.set("models.order", [{ harness: "claude" }, { harness: "codex" }, { harness: "claude", model: "claude-sonnet-5" }])
// What the account holds, for a test to read as it reads the Mac's choices through `window.mako`.
Object.assign(window, { accountPreferences: () => webPreferencesStore.get().values })

createRoot(document.getElementById("root")!).render(
  <div className="flex min-h-dvh flex-col bg-shell">
    <header className="web-bar flex shrink-0 items-center px-5">
      <h1 className="flex-1 text-ui font-semibold">Settings</h1>
    </header>
    <div className="mx-auto flex w-full max-w-[560px] flex-col gap-7 px-4 pt-3">
      <ModelsGroup {...(search.get("mac") !== "none" && { call })} preferences={preferences} />
    </div>
    <Toaster position="top-center" />
  </div>
)
