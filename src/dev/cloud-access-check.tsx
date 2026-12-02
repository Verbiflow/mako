// Settings › Cloud access as the desktop draws it, in Settings' own panes, from the mock bridge's fixture
// (`mock-cloud-access.ts`) and fixture projects: no host, no real project or path. `?theme=dark` draws the dark theme,
// anything else the light one; `&project=acme/web` opens that project; `&connect=<kind>` presses its Connect (and
// `&account=<id>` types the AWS account ID), `&view=template|policy` picks the AWS setup's view, `&test=<kind>` presses
// its Test, `&claims` shows the token's claims; `&cloud-access=unavailable|failed|empty` is the mock's scene.
import { createRoot } from "react-dom/client"
import { TooltipProvider } from "@/components/ui/tooltip"
import { SettingsPanes } from "@/components/settings/settings-panes"
import { SETTINGS_SECTIONS } from "@/components/settings/settings-dialog"
import { CloudAccessSettings } from "@/components/settings/cloud-access"
import { CLOUD_ACCESS_SETTINGS } from "@mako/host/contracts/cloud-access"
import { cloudAccessChoiceStore, desktopCloudAccess, type CloudAccessCandidate } from "@/state/cloud-access"
import { installMockBridge } from "./mock-bridge"
import "../index.css"

const search = new URLSearchParams(location.search)
// The app is dark unless `light` is on the root.
document.documentElement.classList.toggle("light", search.get("theme") !== "dark")
installMockBridge()

const candidates: CloudAccessCandidate[] = [
  { name: "web", repository: "https://github.com/acme/web" },
  { name: "api", repository: "https://github.com/acme/api" },
  { name: "mobile", repository: "https://github.com/acme/mobile" },
  { name: "notes", repository: null },
]
const project = search.get("project")
if (project) cloudAccessChoiceStore.set({ chosen: `https://github.com/${project}` })

export function Fixture() {
  return <CloudAccessSettings client={desktopCloudAccess} candidates={candidates} apexes={["Infra", "Release"]} />
}
const sections = SETTINGS_SECTIONS.map((section) => (section.id === CLOUD_ACCESS_SETTINGS ? { ...section, Component: Fixture } : section))
const active = sections.find((section) => section.id === CLOUD_ACCESS_SETTINGS)!

const root = document.getElementById("root")!
/** Once `find` finds it, `act` on it, once. */
const when = <T,>(find: () => T | null | undefined, act: (found: T) => void) => {
  const watch = new MutationObserver(() => {
    const found = find()
    if (!found) return
    watch.disconnect()
    act(found)
  })
  watch.observe(root, { childList: true, subtree: true })
}
const button = (scope: ParentNode, text: string) => [...scope.querySelectorAll("button")].find((each) => each.textContent?.trim() === text)
/** Types into a React field as a person does: the native setter, then the input event React listens for. */
const type = (input: HTMLInputElement, value: string) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
  input.dispatchEvent(new Event("input", { bubbles: true }))
}
const connect = search.get("connect")
if (connect)
  when(() => root.querySelector<HTMLButtonElement>(`[data-cloud-connect="${connect}"]:not(:disabled)`), (found) => {
    found.click()
    when(() => root.querySelector(`[data-cloud-setup="${connect}"]`), (setup) => {
      const account = search.get("account")
      const field = setup.querySelector<HTMLInputElement>("input[aria-label='AWS account ID']")
      if (account && field) type(field, account)
      const view = search.get("view")
      if (view) button(setup, view === "template" ? "CloudFormation" : "Trust policy")?.click()
    })
  })
const test = search.get("test")
if (test) when(() => root.querySelector(`[data-cloud="${test}"][data-cloud-connected]`), (row) => button(row, "Test")?.click())
if (search.has("claims")) when(() => button(root, "Show the token’s claims"), (found) => found.click())

createRoot(root).render(
  <TooltipProvider>
    <div className="flex h-screen flex-col bg-shell text-foreground" data-fixture-cloud-access>
      <SettingsPanes sections={sections} active={active} query="" onQuery={() => {}} onSectionChange={() => {}} />
    </div>
  </TooltipProvider>,
)
