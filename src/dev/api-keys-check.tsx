// Settings › Integrations › API keys as the desktop and a laptop's browser draw it, in Settings' own panes, or as a
// phone's Settings does, from the mock bridge's fixture (`mock-api-keys.ts`): no host, no gateway, no home folder.
// `?theme=dark` draws the dark theme, anything else the light one; `&look=<name>` wears one of the six looks; `&touch`
// draws it as a phone does, alone in a column (`&width=` holds the column to a phone's width); `&make` presses Make a
// key (`&name=` types its name, `&options` opens the disclosure, `&submit` makes it); `&revoke` presses the first key's
// Revoke; `&api-keys=empty|failed` is the mock's scene, `&cloud=signed-out` a Mac that isn't signed in.
import { createRoot } from "react-dom/client"
import { builtInTheme } from "@mako/host/contracts/appearance"
import { TooltipProvider } from "@/components/ui/tooltip"
import { SettingsPanes } from "@/components/settings/settings-panes"
import { SETTINGS_SECTIONS } from "@/components/settings/settings-dialog"
import { ApiKeysSection } from "@/components/settings/api-keys-section"
import { ApiKeysSettings } from "@/components/settings/api-keys"
import { desktopApiKeys } from "@/state/api-keys"
import { previewAppearance } from "@/state/appearance"
import { installMockBridge } from "./mock-bridge"
import { MOCK_MACHINES } from "./mock-cloud-account"
import "../index.css"

const search = new URLSearchParams(location.search)
// The Mac is signed in unless the page says otherwise.
if (!search.has("cloud")) {
  search.set("cloud", "signed-in")
  history.replaceState(null, "", `${location.pathname}?${search}`)
}
document.documentElement.classList.toggle("light", search.get("theme") !== "dark")
installMockBridge()
const look = search.get("look")
if (look) previewAppearance({ theme: builtInTheme(look) })

const touch = search.has("touch")
const width = Number(search.get("width")) || undefined
const root = document.getElementById("root")!

/** Once `find` finds it, `act` on it, once. */
const when = <T,>(find: () => T | null | undefined, act: (found: T) => void) => {
  const found = find()
  if (found) return act(found)
  const watch = new MutationObserver(() => {
    const now = find()
    if (!now) return
    watch.disconnect()
    act(now)
  })
  watch.observe(document.body, { childList: true, subtree: true })
}
const type = (input: HTMLInputElement, value: string) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
  input.dispatchEvent(new Event("input", { bubbles: true }))
}
if (search.has("make"))
  when(() => root.querySelector<HTMLButtonElement>("[data-api-key-make]"), (make) => {
    make.click()
    when(() => root.querySelector<HTMLInputElement>("[data-api-key-form] input"), (field) => {
      const name = search.get("name")
      if (name) type(field, name)
      if (search.has("options")) root.querySelector<HTMLButtonElement>("[data-api-key-options]")?.click()
      if (search.has("submit")) setTimeout(() => root.querySelector<HTMLButtonElement>("[data-api-key-submit]")?.click(), 0)
    })
  })
if (search.has("revoke")) when(() => root.querySelector<HTMLButtonElement>("[data-api-key-revoke]"), (button) => button.click())

const integrations = SETTINGS_SECTIONS.find((section) => section.id === "integrations")!
// The page opens at its API keys part.
when(() => root.querySelector("[data-settings-part='api-keys']"), (part) => part.scrollIntoView({ block: "start" }))
const devices = [{ id: MOCK_MACHINES.online, name: "build-box", accepts: true }, { id: MOCK_MACHINES.quiet, name: "gpu-rig", accepts: false }]

createRoot(root).render(
  <TooltipProvider>
    {touch ? (
      <div className="min-h-screen bg-shell px-4 py-3 text-foreground" style={width ? { width, boxSizing: "border-box" } : undefined} data-fixture-api-keys>
        <div className="mx-auto flex max-w-[560px] flex-col gap-2">
          <h2 className="text-label font-medium text-faint">API keys</h2>
          <ApiKeysSettings client={desktopApiKeys} devices={devices} layout="touch" openUrl={() => undefined} />
        </div>
      </div>
    ) : search.has("alone") ? (
      <div className="min-h-screen bg-surface px-10 py-9 text-foreground" data-fixture-api-keys>
        <div className="mx-auto max-w-[50rem]"><ApiKeysSection /></div>
      </div>
    ) : (
      <div className="flex h-screen flex-col bg-shell text-foreground" data-fixture-api-keys>
        <SettingsPanes sections={SETTINGS_SECTIONS} active={integrations} query="" onQuery={() => {}} onSectionChange={() => {}} />
      </div>
    )}
  </TooltipProvider>,
)
