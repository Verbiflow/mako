import { inboxView } from "@/state/inbox-view"
import type { NotificationSubject } from "@/state/notifications"
import { openWhenListed } from "@/state/open-when-listed"
import { tabsStore } from "@/state/tabs"
import { threadsStore } from "@/state/thread-store"

/**
 * Opens what a notice names, from its card, its desktop banner or a `mako:` link: a Thread, a conversation (once this
 * window lists it), or a tab. The openers are imported lazily, so this sits beside `session.ts` without importing it.
 */
export async function openNotificationSubject(subject: NotificationSubject): Promise<void> {
  const target = subject.target
  switch (target.kind) {
    case "thread": {
      const ref = threadsStore.get().threads.find((entry) => entry.path === target.path)
      if (!ref) return
      const by = inboxView.beginOpen()
      const { threads } = await import("@/state/threads")
      if (by.mine()) await threads.view(by, ref)
      return
    }
    case "live": {
      // The Inbox stays open until the conversation does: one this window doesn't list yet (another device's, on a
      // slow link) opens once the listing names it, and one it never lists leaves the person where they were.
      const by = inboxView.pendingOpen()
      const { acp } = await import("@/state/acp")
      openWhenListed(by, target.key, "notification", (key, held) => acp.open(held, key))
      return
    }
    case "tab": {
      if (!tabsStore.get().tabs.some((tab) => tab.id === target.id)) return
      const by = inboxView.beginOpen()
      const { actions } = await import("@/state/session")
      if (by.mine()) await actions.switchTab(target.id)
    }
  }
}
