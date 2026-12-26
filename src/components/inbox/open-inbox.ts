import { toast } from "sonner"
import { inboxModel, inboxView, inboxViewStore, openInboxItem } from "@/state/inbox"
import { inboxListStore } from "@/state/inbox-view"
import { stage } from "@/state/stage"
import { viewer } from "@/state/viewer"
import { personNow } from "@/state/screen-origin"

/**
 * The Inbox in the main pane, over the conversation, and the first item ready for Enter; or, given one (`select`), that
 * row selected, so its answers (a proposal's change and Approve) are open under it.
 */
export function openInbox(select?: string): void {
  viewer.showAgent(personNow())
  stage.showChat()
  if (select) inboxListStore.set({ selected: select })
  inboxView.open()
  requestAnimationFrame(() => (document.querySelector<HTMLElement>(select ? `[data-inbox-item="${CSS.escape(select)}"]` : "[data-inbox-item]") ?? document.querySelector<HTMLElement>("[data-inbox-item]"))?.focus())
}

/**
 * Cmd+Shift+U: the Inbox; pressed again with it open, the first thing in it,
 * which is what the chord did before the Inbox.
 */
export function inboxShortcut(): void {
  if (!inboxViewStore.get().open) return openInbox()
  const first = inboxModel().asks[0] ?? inboxModel().toRead[0]
  if (first) openInboxItem(first)
  else toast("Nothing is waiting for you")
}

