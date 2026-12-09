// Isolated fixture for the desk's anchored popovers; never imported by the application entry point.
import { useRef, useState } from "react"
import { createRoot } from "react-dom/client"
import type { LostVersion } from "@mako/host/contracts/thread-changes"
import { MoreHorizontalIcon, PlusIcon } from "lucide-react"
import { RestoreVersions } from "@/components/rail/restore-versions"
import { WaitAtHost } from "@/components/composer/wait-at"
import { ConfirmHost } from "@/components/ui/confirm-host"
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu"
import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import { confirmAction } from "@/state/confirm"
import { bindTheme, prefsStore } from "@/state/prefs"
import { askWaitAt } from "@/state/wait-at"
import { installMockBridge } from "./mock-bridge"
import "../index.css"

/*
 * A desk's outline (a rail with Threads, a transcript, a composer) and the real popovers asked for from it:
 * `confirmAction` from a rail row's button and from a menu's row, Wait › At a time… from the composer's menu, and a
 * Thread's Restore a version from a row at the rail's foot, whose list arrives after it opens
 * (`window.__answerVersions()`), so a check can see it hold its place where growing would push it off the window. `?theme=light`.
 */

const search = new URLSearchParams(location.search)
installMockBridge()
prefsStore.set({ theme: search.get("theme") === "light" ? "light" : "dark" })
bindTheme()

const lost: LostVersion[] = [
  { root: "/Users/someone/src/payments", entry: 1, path: "/Users/someone/src/payments/src/retry.ts", at: Date.now() - 40 * 60_000, size: 2_310, by: "thread" },
  { root: "/Users/someone/src/payments", entry: 2, path: "/Users/someone/src/payments/src/backoff.ts", at: Date.now() - 50 * 60_000, size: 1_204, by: "thread" },
  { root: "/Users/someone/src/payments", entry: 3, path: "/Users/someone/src/payments/test/retry.test.ts", at: Date.now() - 55 * 60_000, size: 3_877, by: "thread" },
]
let answer: ((found: LostVersion[]) => void) | undefined
window.mako!.lostVersions = () => new Promise((resolve) => { answer = resolve })
window.mako!.restoreVersion = async (_root, entry) => ({ path: lost.find((version) => version.entry === entry)?.path ?? "" })
Object.assign(window, { __answerVersions: () => answer?.(lost) })

const threads = ["Retry failed charges with backoff", "Rename the billing exports", "Flaky checkout test on CI", "Move receipts to the new bucket"]

export function Desk() {
  const [restoring, setRestoring] = useState(false)
  const restoreAnchor = useRef<HTMLButtonElement>(null)
  return (
    <div className="flex h-screen bg-shell text-foreground">
      <nav className="flex w-64 shrink-0 flex-col gap-px p-2" data-fixture-rail>
        <p className="px-2 py-1.5 text-label text-faint">payments</p>
        {threads.map((title, index) => (
          <div key={title} className="group flex h-8 items-center gap-2 px-2 text-ui hover:bg-fill-hover" data-fixture-row={index}>
            <span className="min-w-0 flex-1 truncate">{title}</span>
            {index === 1 ? (
              <button
                type="button"
                data-fixture-remove
                className="pressable h-6 px-1.5 text-label text-muted-foreground hover:bg-fill-hover"
                onClick={() => void confirmAction({
                  title: "Remove this worktree?",
                  body: "Its folder is deleted. The branch stays, with every commit on it.",
                  confirm: "Remove",
                  tone: "negative",
                  icon: "remove",
                  subjects: [{ kind: "folder", name: "billing-exports", detail: "Deleted", lost: true }, { kind: "branch", name: "mako/billing-exports", detail: "Kept" }],
                }).then((yes) => document.body.setAttribute("data-fixture-answer", String(yes)))}
              >
                Remove
              </button>
            ) : null}
          </div>
        ))}
        <div className="mt-auto flex h-8 items-center gap-2 px-2 text-ui text-muted-foreground" data-fixture-earlier>
          <span className="min-w-0 flex-1 truncate">Earlier: {threads[0]}</span>
          <button
            type="button"
            ref={restoreAnchor}
            data-fixture-restore
            aria-label="Restore a version"
            className="pressable flex size-6 items-center justify-center text-muted-foreground hover:bg-fill-hover"
            onClick={() => setRestoring(true)}
          >
            <MoreHorizontalIcon className="size-3.5" />
          </button>
        </div>
      </nav>
      <main className="flex min-w-0 flex-1 flex-col bg-surface">
        <div className="flex-1 space-y-3 overflow-hidden p-8 text-ui leading-relaxed text-muted-foreground">
          <p className="text-foreground">Retry failed charges with exponential backoff, capped at five tries.</p>
          <p>I added a retry loop around the charge call in src/retry.ts, with the delay doubling from 200 ms and a cap of five attempts. The tests cover a charge that succeeds on its third try and one that never does.</p>
          <p>Next I'll move the cap into the billing settings so support can change it without a deploy.</p>
        </div>
        <div className="m-4 mt-0 flex items-center gap-2 bg-raised p-2" data-fixture-composer>
          <span className="min-w-0 flex-1 px-2 text-ui text-faint">Ask for follow-up changes</span>
          <Menu>
            <MenuTrigger asChild>
              <button type="button" data-fixture-menu className="pressable flex h-7 items-center gap-1 px-2 text-ui text-muted-foreground hover:bg-fill-hover">
                <PlusIcon className="size-3.5" /> More
              </button>
            </MenuTrigger>
            <MenuContent align="end" side="top">
              <MenuItem data-fixture-discard onSelect={() => void confirmAction({ title: "Discard changes to retry.ts?", body: "Its edits since the last commit go to git stash, where git stash pop brings them back.", confirm: "Discard", tone: "negative", icon: "remove" })}>
                Discard changes…
              </MenuItem>
              <MenuItem data-fixture-wait onSelect={() => void askWaitAt({ title: "personal is out for the next hour", earliest: Date.now() + 3_600_000, initial: Date.now() + 2 * 3_600_000 })}>
                Wait › At a time…
              </MenuItem>
            </MenuContent>
          </Menu>
        </div>
      </main>
      <RestoreVersions thread={restoring ? "fixture-thread" : undefined} title={threads[0]!} anchor={restoreAnchor} onClose={() => setRestoring(false)} />
    </div>
  )
}

createRoot(document.getElementById("root")!).render(
  <TooltipProvider>
    <Desk />
    <ConfirmHost />
    <WaitAtHost />
    <Toaster />
  </TooltipProvider>
)
