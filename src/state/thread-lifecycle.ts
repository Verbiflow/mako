import { createHook, createStore } from "@/state/store"
import { getMako, hasBridge } from "@/lib/bridge"
import { acpForThread, acpStore, updateAcpConversation } from "@/state/acp-state"
import type { AcpPresence } from "@/state/acp-presence"
import { markSeen, subjectId } from "@/state/notifications"
import { markThreadReviewed } from "@/state/thread-status"
import { threadsStore } from "@/state/thread-store"
import type { TranscriptDepth, TranscriptSource } from "@mako/host/contracts/transcript-document"
import { ARCHIVE_BUSY, archivedByKeys, threadArchiveKey, type ArchiveCommand, type ThreadTarget, type ThreadArchiveSnapshot, type StopTarget } from "@mako/host/contracts/thread-lifecycle"
import { cloudArchiveSettled } from "@/state/cloud-archive"
import { type ThreadRef } from "@mako/host/contracts/conversation-session"
import { offerUndo } from "@/state/archive-undo"
import { toast } from "sonner"

export const threadArchiveStore = createStore({ revision: -1, keys: new Set<string>() })
export const useThreadArchives = createHook(threadArchiveStore)
export type { ThreadTarget, ThreadControls } from "@mako/host/contracts/thread-lifecycle"

export function applyThreadArchives(snapshot: ThreadArchiveSnapshot) {
  if (snapshot.revision < threadArchiveStore.get().revision) return
  threadArchiveStore.set({ revision: snapshot.revision, keys: new Set(snapshot.keys) })
}

export function nativeThreadTarget(ref: ThreadRef): ThreadTarget {
  const owner = acpForThread(acpStore.get(), ref)
  if (owner?.kind === "live") return { kind: "live", id: owner.key }
  return ref.nativeId ? { kind: "native", provider: ref.harness, nativeId: ref.nativeId } : { kind: "file", path: ref.path }
}

/** The keys a ref's own record and Session are archived by, made once per ref: the rail asks of every Thread on each change. */
const recordKeys = new WeakMap<ThreadRef, readonly string[]>()

export function archivedThread(ref: ThreadRef, keys: ReadonlySet<string>): boolean {
  let own = recordKeys.get(ref)
  if (!own) {
    const file = threadArchiveKey({ kind: "file", path: ref.path })
    own = ref.nativeId ? [file, threadArchiveKey({ kind: "native", provider: ref.harness, nativeId: ref.nativeId })] : [file]
    recordKeys.set(ref, own)
  }
  // And its conversation's, while one reads it (`nativeThreadTarget`).
  const owner = acpForThread(acpStore.get(), ref)
  return archivedByKeys(owner?.kind === "live" ? [threadArchiveKey({ kind: "live", id: owner.key }), ...own] : own, keys, ref)
}

export function archivedLive(presence: AcpPresence, keys: ReadonlySet<string>): boolean {
  return keys.has(threadArchiveKey({ kind: "live", id: presence.key })) || (presence.nativeId ? keys.has(threadArchiveKey({ kind: "native", provider: presence.harness, nativeId: presence.nativeId })) : false) || (presence.threadPath ? keys.has(threadArchiveKey({ kind: "file", path: presence.threadPath })) : false)
}

/** Where a cloud Thread's conversation runs, as its row says it (`CLOUD_FOLDER_WHERE`). */
const CLOUD_WHERE = "a cloud machine"

/** Whether a target is a conversation that runs, or ran, in the cloud: its archive is the cloud's, not this Mac's. */
export function inCloud(target: ThreadTarget): boolean {
  return target.kind === "live" && acpStore.get().conversations[target.id]?.elsewhere === CLOUD_WHERE
}

/** The thread paths and live key a lifecycle target is known by in the renderer. */
interface ThreadTargetIdentity {
  paths: string[]
  liveKey?: string
}

function threadTargetIdentity(target: ThreadTarget): ThreadTargetIdentity {
  const paths = new Set<string>()
  let liveKey: string | undefined
  if (target.kind === "file") paths.add(target.path)
  if (target.kind === "native")
    for (const ref of threadsStore.get().threads)
      if (ref.harness === target.provider && ref.nativeId === target.nativeId) paths.add(ref.path)
  if (target.kind === "live") {
    liveKey = target.id
    const conversation = acpStore.get().conversations[target.id]
    if (conversation?.threadPath) paths.add(conversation.threadPath)
  } else {
    for (const path of paths) {
      const owner = acpForThread(acpStore.get(), { path })
      if (owner?.kind === "live") liveKey = owner.key
    }
  }
  return { paths: [...paths], liveKey }
}

/** What opening the thread would have done: its outcomes are seen. */
export function acknowledgeThread(target: ThreadTarget): void {
  const { paths, liveKey } = threadTargetIdentity(target)
  for (const path of paths) markThreadReviewed(path)
  if (liveKey) {
    const conversation = acpStore.get().conversations[liveKey]
    if (conversation?.kind === "live" && conversation.session.status === "failed" && !conversation.failureSeen)
      updateAcpConversation(liveKey, (current) => ({ ...current, failureSeen: true }))
  }
  markSeen([
    ...paths.map((path) => subjectId({ kind: "thread", path })),
    ...(liveKey ? [subjectId({ kind: "live", key: liveKey })] : []),
  ])
}

export const threadLifecycle = {
  async load() {
    if (!hasBridge()) return
    try { applyThreadArchives(await getMako().threadArchives()) }
    catch (error) { toast.error("Archived threads could not be loaded", { description: error instanceof Error ? error.message : String(error) }) }
  },
  controls(target: ThreadTarget) { return getMako().threadControls(target) },
  /**
   * Archive or restore a thread; a Thread with several Sessions passes one
   * target per Session. A caller that says what happened itself passes
   * `announce: false`; failures are always reported.
   */
  async archive(targets: readonly ThreadTarget[], archived: boolean, announce = true, anyway = false): Promise<boolean> {
    // A device drops its archived Sessions from the account list. Once gone, a restore can only be routed there.
    const peers = new Set<string>()
    const changed: ThreadTarget[] = []
    const undo = async () => { await threadLifecycle.archive(changed, false) }
    let cloud = false
    let refused = false
    let completed = 0
    try {
      // Check the entire selection first. The owner checks again on each write in case work starts meanwhile.
      if (archived && targets.length > 1) {
        for (const target of targets) {
          if ((await getMako().threadControls(target)).archiveBlocked) {
            toast("Nothing archived", { description: ARCHIVE_BUSY })
            return false
          }
        }
      }
      for (const one of targets) {
        const place = one.kind === "live" && acpStore.get().conversations[one.id]?.elsewhere
        const command: ArchiveCommand = { id: crypto.randomUUID(), target: one, archived }
        if (anyway) command.anyway = true
        const answer = await getMako().archiveThread(command)
        applyThreadArchives(answer)
        if (answer.cloud) {
          cloud = true
          // Retry only the refused cloud Thread. Earlier successes must never be sent again.
          cloudArchiveSettled(answer.cloud, archived, () => void threadLifecycle.archive([one], archived, announce, true), () => void threadLifecycle.archive([one], archived, announce))
          if (answer.cloud.kind === "refused") {
            refused = true
            break
          }
        } else if (place) peers.add(place)
        else changed.push(one)
        completed++
        // Putting a thread away is at least as much an acknowledgement as
        // opening it: its unread answer or failure stops counting in the
        // app icon's badge, and the row's mark stands down so a
        // restore does not bring back news you have already dismissed.
        if (archived) acknowledgeThread(one)
      }
      if ((announce || refused) && archived && changed.length) offerUndo(changed.length === 1 ? "Thread archived" : "Selection archived", undo, "Find it again in Archived or search.")
      else if (announce && !archived && !cloud) toast("Thread restored")
      return !refused
    } catch (error) {
      const description = error instanceof Error ? error.message : String(error)
      const action = archived ? "archived" : "restored"
      if (archived && changed.length) offerUndo(`${changed.length} local sessions archived`, undo, description)
      else toast.error(completed ? `${completed} of ${targets.length} sessions ${action}` : "The change wasn’t confirmed", { description })
      return false
    } finally {
      if (archived && peers.size) toast("Archived on another device", { description: `Restore from Archived on ${[...peers].join(", ")}.` })
    }
  },
  async stop(target: StopTarget) {
    try {
      const accepted = await getMako().stopThread(target)
      toast(accepted ? "Stop requested. Queued messages are paused." : "That run already finished. No other run was stopped.")
    } catch (error) { toast.error("The run could not be stopped", { description: error instanceof Error ? error.message : String(error) }) }
  },
  /**
   * The host's copy of the conversation (`buildTranscript`, folded), the one the transcript tab shows: of its record
   * (`file`) on the desk, or of the conversation (`live`), read of the host that runs it, wherever that is.
   */
  async copyTranscript(source: TranscriptSource, depth: TranscriptDepth) {
    try {
      const document = await getMako().transcriptDocument(source, depth)
      await navigator.clipboard.writeText(document.markdown)
      toast(depth === "concise" ? "Copied the concise transcript" : "Copied the full transcript")
    } catch (error) {
      toast.error("The transcript could not be copied", { description: error instanceof Error ? error.message : String(error) })
    }
  },
}
