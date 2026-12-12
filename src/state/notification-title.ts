import { threadName } from "@mako/host/contracts/thread-names"
import { harnessLabel } from "@/lib/harness-label"
import { railAcpStore } from "@/state/acp-state"
import type { NotificationSubject } from "@/state/notifications"
import { prefsStore } from "@/state/prefs"
import { threadTitlesStore, threadTitle } from "@/state/thread-titles"

/** Keep only identity and fallback words. A queued banner mustn't hold a conversation's transcript alive. */
export interface NotificationName {
  threadId?: string
  path?: string
  liveKey?: string
  listed?: string
  fallback: string
}

/** A rename changes the words alone. The Session's path or key still opens the same conversation. */
function currentTitle(name: NotificationName, thread?: string): string {
  const live = name.liveKey ? railAcpStore.get().conversations[name.liveKey] : undefined
  const id = thread ?? name.threadId ?? live?.threadId
  const path = name.path ?? live?.threadPath
  const override = path ? prefsStore.get().titleOverrides[path] : undefined
  const listed = live && live.threadId === id ? live.threadTitle : name.listed
  return override ?? threadTitle(id) ?? (listed?.trim() || name.fallback)
}

export function notificationName(session: { harness: string; title?: string; threadId?: string; path?: string; liveKey?: string; threadTitle?: string }) {
  const { path, liveKey, threadId, threadTitle: listed } = session
  const name = { path, liveKey, listed, threadId, fallback: threadName(undefined, session, harnessLabel) }
  return { name, title: currentTitle(name) }
}

export function notificationTitle(subject: NotificationSubject, thread?: string): string {
  return subject.name ? currentTitle(subject.name, thread) : subject.title
}

/** A visible card follows renames in place without restarting the toast or announcing the outcome again. */
export function subscribeNotificationTitles(changed: () => void): () => void {
  const stops = [threadTitlesStore, prefsStore, railAcpStore].map((store) => store.subscribe(changed))
  return () => {
    for (const stop of stops) stop()
  }
}
