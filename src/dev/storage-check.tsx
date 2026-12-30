// Settings › Maintenance as the production component draws it, from the mock bridge's
// fixture (`mock-storage.ts`). `?theme=dark` draws the dark theme, anything else the
// light one; `&storage=low` a disk under the warning line; `&free` presses Free up space
// once the parts are measured; `&open` opens the largest family, and
// `&confirm` reviews the first checkpoint set. No host is touched.
import { createRoot } from "react-dom/client"
import { TidyResults } from "@/components/inbox/tidy-desk"
import { StorageSection } from "@/components/settings/storage-section"
import { TooltipProvider } from "@/components/ui/tooltip"
import { installMockBridge } from "./mock-bridge"
import { hydrateLiveSummaries } from "@/state/live-recovery"
import { loadThreadTitles } from "@/state/thread-titles"
import { applyThreadMarks, loadThreadMarks } from "@/state/thread-marks"
import { threadsStore } from "@/state/thread-store"
import "../index.css"

const search = new URLSearchParams(location.search)
// The app is dark unless `light` is on the root.
document.documentElement.classList.toggle("light", search.get("theme") !== "dark")

installMockBridge()
// ?scratch exercises the one-time choice with a mock bridge and no filesystem.
if (search.has("scratch") && window.mako) {
  const large = search.has("large")
  const threads = [large ? "Prepare the calendar release" : "Measure search speed", "Fix duplicate reminder emails", "Test calendar sync across time zones"].map((title, i) => ({
    title, threadId: crypto.randomUUID(), path: `fixture-${i}`, nativeId: String(i), harness: "fixture",
  }))
  threadsStore.set({ threads })
  if (!large) applyThreadMarks(threads.map(({ threadId }) => ({ thread: threadId, status: "done", by: "pull", statusAt: 1, unreadAt: null })))
  const generation = "a".repeat(64)
  const held = { eligible: false, allocatedBytes: null, reason: "A .keep file protects this scratch." }
  const retired = { state: "retired", reason: "Verified benchmark copies were removed.", at: 1, allocatedBytes: 24 * 1024 ** 2, freeBefore: 48 * 1024 ** 3, freeAfter: 48 * 1024 ** 3 } as const
  let removed = false
  window.mako.localWindow = !search.has("remote") || undefined
  const storage = window.mako.storage
  const ids = threads.map(({ threadId }) => threadId)
  const at = Date.now() - 600_000
  const gib = 1024 ** 3
  const checkouts = Array.from({ length: 280 }, (_, i) => ({
    thread: ids[i + 1] ?? crypto.randomUUID(),
    title: threads[i + 1]?.title ?? (i === 2 ? "Check that recurring events keep the correct start time when a team member changes their home time zone during daylight saving time" : `Verify calendar import for team ${i + 1}`),
    parent: ids[0], parentTitle: threads[0]!.title, project: "Calendar",
    bytes: i === 2 ? undefined : Math.round(2.5 * gib / (i + 1)),
  }))
  const tidy = {
    at, remaining: 0, pending: 0,
    ...(large && { checkouts, attention: { inbox: true }, checked: 24, total: 340 }),
    choice: !large && search.has("inbox") ? { thread: ids[0]!, allocatedBytes: 24 * 1024 ** 2, inbox: true } : undefined,
    threads: threads.map(({ threadId, title }, i) => ({
      thread: threadId, title, family: ids[i === 1 || large ? 0 : i]!, familyDone: !large,
      ...(large && { familyMembers: 300, closedFins: 280, familyBytes: 120 * gib, closed: i > 0 }),
      familyTitle: large || i < 2 ? threads[0]!.title : title, done: !large,
      hold: i === 1 ? "Protected by .keep." : large ? "Files changed or are missing. The previous size needs a new measurement." : undefined,
      parts: { scratch: (3 - i) * gib, data: gib / 2, worktree: gib }, measuredAt: at, bytes: (4.5 - i) * gib,
    })),
    caches: [{ name: "Example", consumers: 4, bytes: 12 * gib, incremental: 5 * gib, measuredAt: at, partial: false, lengths: false }],
  }
  window.mako.storage = async measure => ({ ...await storage(measure), tidy })
  const plan = window.mako.planStorage
  window.mako.planStorage = async () => ({ ...await plan(), tidy })
  const allocatedBytes = checkouts[1]?.bytes ?? null
  let retiredFin = false
  const interruption = search.has("interrupted") ? {
    reason: "The previous retirement may have stopped partway. Check the saved checkout before continuing.",
    recovery: "/Users/someone/worktrees/project/.mako-retiring-0123456789abcdef01234567",
  } : undefined
  window.mako.previewFinCheckout = async thread => {
    if (thread !== ids[2]) return { thread, ...held, reason: "This copy is protected by a .keep file. Mako will leave it here." }
    if (retiredFin) return { thread, ...held, reason: "No managed checkout here.", ...interruption }
    return { thread, eligible: true, generation, allocatedBytes, reason: "The checkout matches its saved commits. A new message restores it." }
  }
  window.mako.approveFinCheckout = async (thread, version) => {
    if (thread !== ids[2] || version !== generation || retiredFin) throw new Error("Preview changed")
    retiredFin = true
    if (interruption) return { ...retired, allocatedBytes, ...interruption, state: "uncertain" }
    return { ...retired, allocatedBytes, reason: "The checkout was retired. Its commits and restore record remain." }
  }
  if (!search.has("tidy")) window.mako.previewDone = async ids => ids.map(thread => ({
    thread, ...held,
    scratch: thread === threads[0]?.threadId
      ? removed ? { ...held, receipt: retired } : { ...held, generation, allocatedBytes: 24 * 1024 ** 2, reason: "Automatic scratch removal is off." }
      : thread === threads[1]?.threadId ? held : { ...held, receipt: { ...retired, state: "uncertain", reason: "Removal is unconfirmed." } },
  }))
  window.mako.approveDoneScratch = async (thread, version) => {
    if (removed || thread !== threads[0]?.threadId || generation !== version) throw new Error("Stale preview")
    removed = true
    return retired
  }
}
const root = document.getElementById("root")
// Exercise the last suggestion disappearing while the review still shows its receipt.
if (root && search.has("tidy") && window.mako) {
  const bridge = window.mako
  bridge.onEvent(event => {
    if (event.type === "thread-marks") applyThreadMarks(event.marks)
  })
  void bridge.boot().then(async boot => {
    hydrateLiveSummaries(boot.live, "reconnect")
    await loadThreadTitles()
    await loadThreadMarks()
  })
}
if (root && search.has("review")) {
  const review = new MutationObserver(() => {
    const trigger = root.querySelector<HTMLButtonElement>("[data-tidy-review]:enabled")
    if (trigger?.ariaExpanded === "false" && (!search.has("approve") || trigger.textContent?.includes("Review 3") || trigger.textContent?.includes("Review 4"))) trigger.click()
    if (!search.has("approve") && document.querySelector('[aria-label="Search project copies"]')) review.disconnect()
    if (!search.has("approve")) return
    const approve = [...document.querySelectorAll("button")].find(button => button.textContent === "Mark 3 Done")
    if (approve && !approve.disabled) {
      review.disconnect()
      approve.click()
    }
  })
  review.observe(document.body, { childList: true, subtree: true, attributes: true })
}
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
          {search.has("inbox") ? <TidyResults /> : <StorageSection />}
        </div>
      </div>
    </TooltipProvider>,
  )
