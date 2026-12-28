import { personNow } from "@/state/screen-origin"
import { toast } from "sonner"
import { offerUndo } from "@/state/archive-undo"
import { selectAcpPresence } from "@/state/acp-presence"
import { acpStore } from "@/state/acp-state"
import { threadGroupsStore } from "@/state/thread-groups"
import { archivedLive, archivedThread, threadArchiveStore, inCloud, nativeThreadTarget, threadLifecycle, type ThreadTarget } from "@/state/thread-lifecycle"
import { currentOnScreen, currentThreadTabs, openSessionTab, type SessionTab } from "@/state/thread-sessions"
import { threadsStore } from "@/state/threads"

/**
 * What archiving a Thread with several Sessions acts on: every Session with
 * a row in the catalog or a live conversation, found in the whole list, not
 * the rows a filter or search left showing.
 */
export function wholeThreadTargets(thread: string, restoring = false): ThreadTarget[] | undefined {
  const group = threadGroupsStore.get().groups[thread]
  if (!group) return undefined
  const refs = threadsStore.get().threads
  const live = selectAcpPresence(acpStore.get())
  const keys = threadArchiveStore.get().keys
  const targets = new Map<string, ThreadTarget>()
  for (const member of group.sessions) {
    const ref = refs.find((entry) => entry.sessionId === member.id)
    const presence = ref ? undefined : live.find((entry) => entry.sessionId === member.id)
    // Undo restores only what this action hid, never a Session put away earlier.
    if (!restoring && ((ref && archivedThread(ref, keys)) || (presence && archivedLive(presence, keys)))) continue
    const target: ThreadTarget | undefined = ref ? nativeThreadTarget(ref) : presence && { kind: "live", id: presence.key }
    if (target) targets.set(JSON.stringify(target), target)
  }
  return targets.size ? [...targets.values()] : undefined
}

function tabTarget(tab: Extract<SessionTab, { kind: "session" }>): ThreadTarget | null {
  if (tab.ref) return nativeThreadTarget(tab.ref)
  return tab.presence ? { kind: "live", id: tab.presence.key } : null
}

/**
 * Archive one Session of a Thread from its tab. The
 * Thread's other tabs stay, and the one on screen hands over to its
 * neighbour only after the host accepts.
 */
export async function archiveSessionTab(tab: Extract<SessionTab, { kind: "session" }>, thread: string): Promise<boolean> {
  const target = tabTarget(tab)
  if (!target) return false
  // One machine runs every Session of a cloud Thread, so the Thread is archived whole, from its row.
  if (inCloud(target)) {
    toast("A thread in the cloud is archived whole", { description: "Archive it from its row in the sidebar: its cloud machine ends, and its history is kept." })
    return false
  }
  const by = personNow()
  const sessions = currentThreadTabs(thread).filter((candidate) => candidate.kind === "session")
  const at = sessions.findIndex((candidate) => candidate.id === tab.id)
  const neighbour = sessions[at + 1] ?? sessions[at - 1]
  if (!(await threadLifecycle.archive([target], true, false))) return false
  if (neighbour && currentOnScreen().session === tab.id) openSessionTab(by, neighbour)
  if (!tab.presence?.elsewhere) offerUndo("Session archived", async () => { await threadLifecycle.archive([target], false, false) })
  return true
}
