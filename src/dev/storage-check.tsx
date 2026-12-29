// Settings › Maintenance as the production component draws it, from the mock bridge's
// fixture (`mock-storage.ts`). `?theme=dark` draws the dark theme, anything else the
// light one; `&storage=low` a disk under the warning line; `&free` presses Free up space
// once the parts are measured; `&open` opens the largest family, and
// `&confirm` reviews the first checkpoint set. No host is touched.
import { createRoot } from "react-dom/client"
import { StorageSection } from "@/components/settings/storage-section"
import { TooltipProvider } from "@/components/ui/tooltip"
import { installMockBridge } from "./mock-bridge"
import "../index.css"

const search = new URLSearchParams(location.search)
// The app is dark unless `light` is on the root.
document.documentElement.classList.toggle("light", search.get("theme") !== "dark")

installMockBridge()
const root = document.getElementById("root")
if (root && search.has("free")) {
  const press = new MutationObserver(() => {
    if (!root.querySelector("[data-storage-parts]")) return
    press.disconnect()
    ;[...root.querySelectorAll("button")].find((button) => button.textContent?.includes("Free up space"))?.click()
  })
  press.observe(root, { childList: true, subtree: true })
}
if (root && (search.has("open") || search.has("confirm"))) {
  const press = new MutationObserver(() => {
    const family = root.querySelector<HTMLElement>("[data-family] summary")
    if (!family) return
    if (search.has("open") && !root.querySelector("[data-family][open]")) family.click()
    if (search.has("confirm")) {
      const card = root.querySelector("[data-checkpoints]")
      const checkbox = card?.querySelector<HTMLButtonElement>('[role="checkbox"]')
      if (checkbox?.ariaChecked === "false") { checkbox.click(); return }
      const review = [...root.querySelectorAll("button")].find(button => button.textContent === "Review selection")
      if (!review) return
      review.click()
    }
    press.disconnect()
  })
  press.observe(root, { childList: true, subtree: true })
}
if (root)
  createRoot(root).render(
    <TooltipProvider>
      <div className="min-h-screen bg-background p-6 text-foreground">
        <div className={search.has("narrow") ? "max-w-[320px]" : "max-w-[720px]"} data-fixture-storage>
          <StorageSection />
        </div>
      </div>
    </TooltipProvider>,
  )
