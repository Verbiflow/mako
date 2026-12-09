// Settings › Projects & Git › Environment's Setup part as the production component draws it, from the mock bridge's fixture
// (`mock-environment-setup.ts`). `?theme=dark` draws the dark theme; `&setup=building|behind|off` the fixture's other
// states; `&open=<build>` opens that build's log; `&test=<ref>` asks for a test build at a ref. No host is touched.
import { createRoot } from "react-dom/client"
import { EnvironmentSection } from "@/components/settings/project-environment"
import { TooltipProvider } from "@/components/ui/tooltip"
import { installMockBridge } from "./mock-bridge"
import "../index.css"

const search = new URLSearchParams(location.search)
document.documentElement.classList.toggle("light", search.get("theme") !== "dark")

installMockBridge()
const root = document.getElementById("root")
const open = search.get("open")
const test = search.get("test")
if (root && (open || test)) {
  const press = new MutationObserver(() => {
    const builds = [...root.querySelectorAll<HTMLElement>("[data-setup-build]")]
    if (!builds.length) return
    press.disconnect()
    if (open) builds[Number(open)]?.querySelector<HTMLButtonElement>("button")?.click()
    if (test) {
      const field = root.querySelector<HTMLInputElement>("[data-setup-test-ref]")
      if (field) {
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
        set.call(field, test)
        field.dispatchEvent(new Event("input", { bubbles: true }))
        setTimeout(() => root.querySelector<HTMLButtonElement>("[data-setup-action='test']")?.click(), 50)
      }
    }
  })
  press.observe(root, { childList: true, subtree: true })
}
if (root)
  createRoot(root).render(
    <TooltipProvider>
      <div className="min-h-screen bg-background p-6 text-foreground">
        <div className="w-[720px]">
          <EnvironmentSection root="/fixture/shop" />
        </div>
      </div>
    </TooltipProvider>,
  )
