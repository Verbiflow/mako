import { acpStore, railAcpStore } from "@/state/acp-state"
import { interfacePreview } from "@/state/development"
import {
  bindStageReaders,
  deskNotificationEnvironment,
  flushNotificationBursts,
  installNotificationEnvironment,
  notificationsStore,
  reconcileVisible,
  refreshNotificationPermission,
  type NotificationItem,
} from "@/state/notifications"
import { openNotificationSubject } from "@/state/notification-open"
import { tabsStore } from "@/state/tabs"
import { threadsStore } from "@/state/thread-store"
import { threadSiblings } from "@/state/thread-siblings"

/**
 * Wire the attention centre to this window: what is on screen, whether the
 * window is in front, and how to open a thread from a banner. The stage
 * stores are read through readers and the openers are imported lazily, so
 * this module sits beside `session.ts` without importing it at load.
 */
export function bindNotifications(options: {
  /** Renders the in-app card; the component layer owns what a toast looks like. */
  toast?: (item: NotificationItem, open: () => void) => void
} = {}): () => void {
  bindStageReaders({
    acp: () => acpStore.get(),
    viewingPath: () => threadsStore.get().viewing?.ref.path ?? null,
    activeTab: () => tabsStore.get().activeId || null,
    siblings: threadSiblings,
  })
  const uninstall = installNotificationEnvironment(
    deskNotificationEnvironment({
      announces: !interfacePreview,
      open: (subject) => void openNotificationSubject(subject).catch(() => {}),
      toast: options.toast,
    })
  )
  const focused = () => document.visibilityState === "visible" && document.hasFocus()
  const sync = () => {
    const next = focused()
    if (notificationsStore.get().focused !== next) notificationsStore.set({ focused: next })
    if (next) reconcileVisible()
  }
  window.addEventListener("focus", sync)
  window.addEventListener("blur", sync)
  document.addEventListener("visibilitychange", sync)
  sync()

  // What's on screen moves with the rail's facts (the conversation on screen, its file), so the live store is heard
  // through the rail's: a streamed batch says nothing here. The others compare one string.
  let stage = ""
  const watch = () => {
    const acp = acpStore.get()
    const live = acp.activeKey ? acp.conversations[acp.activeKey] : undefined
    const next = [
      acp.activeKey ?? "",
      live?.threadPath ?? "",
      threadsStore.get().viewing?.ref.path ?? "",
      tabsStore.get().activeId,
    ].join("\u0000")
    if (next === stage) return
    stage = next
    reconcileVisible()
  }
  const unsubscribe = [railAcpStore, threadsStore, tabsStore].map((store) => store.subscribe(watch))
  watch()
  void refreshNotificationPermission()

  return () => {
    flushNotificationBursts()
    window.removeEventListener("focus", sync)
    window.removeEventListener("blur", sync)
    document.removeEventListener("visibilitychange", sync)
    for (const off of unsubscribe) off()
    uninstall()
  }
}
