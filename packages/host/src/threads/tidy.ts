import { activityStamp, doneProof } from "../base/done-proof.js"
import type { HostEvent } from "../contracts/host-events-boot.js"
import type { LiveRequest, LiveSummary } from "../contracts/live-conversations.js"
import { archivedByKeys, liveArchiveKeys } from "../contracts/thread-lifecycle.js"
import { ThreadIdSchema, type ThreadId } from "../contracts/thread-identity.js"
import { TIDY_REASONS, type TidyCandidate, type TidyDecisions, type TidyReview } from "../contracts/tidy.js"
import type { ThreadMarkEntry } from "../contracts/thread-marks.js"
import type { LiveThreads, NativeQueue } from "./lifecycle.js"
import type { ThreadStore } from "./store.js"
import type { ThreadCatalog } from "./catalog.js"
import type { ThreadArchives } from "./archives.js"

export interface TidySources {
  automationStore: { runByConversation(id: string): unknown }
  threads: { store: ThreadStore | null; archives: Pick<ThreadArchives, "hidden">; catalog: Pick<ThreadCatalog, "activity"> }
  live: Pick<LiveThreads, "blocksArchive"> & {
    summaries(only?: ReadonlySet<string>): LiveSummary[]
    lastMoved(id: string): number | undefined
    coldSettled(id: string): boolean
    requests(id: string): readonly Pick<LiveRequest, "status">[] | undefined
  }
  native: Pick<NativeQueue, "list">
  emit(event: HostEvent): void
}

interface Owner extends TidyDecisions {
  proof(conversation: string): string | undefined
  review(thread: ThreadId, review: TidyReview, operationId: string): ThreadMarkEntry
}

/** A decision always runs at the device that owns all Sessions. Re-read just those Sessions at click time. */
export function tidyDecisions({ threads, live, native, emit, automationStore }: TidySources): Owner {
  function candidate(store: ThreadStore, thread: ThreadId, rows?: readonly LiveSummary[]): TidyCandidate | undefined {
    const held = store.thread(thread)
    if (!held || held.id !== thread || !held.sessions.length || store.apex(thread) || store.queuedSpawns().some(spawn => spawn.tree === thread)) return
    const ids = new Set<string>()
    const stamps: string[] = []
    for (const session of held.sessions) {
      const execution = store.execution(session)
      if (execution?.state !== "here") return
      stamps.push(session + ":" + execution.generation)
      const conversations = store.conversationsOf(session)
      if (!conversations.length) return
      for (const id of conversations) ids.add(id)
    }
    const all = rows ?? live.summaries(ids)
    const hidden = threads.archives.hidden()
    let latest: LiveSummary | undefined
    let activity = 0
    for (const row of all) {
      const { id, status } = row.session
      if (!ids.delete(id) || row.threadId !== thread || row.elsewhere || row.parent || row.copy ||
          row.hasCompactionRecovery || row.hasSignInHold || row.hasSessionQuestions || row.folderHold ||
          row.wakeAt || row.waitingOn || (status !== "ready" && status !== "closed") ||
          (row.children && row.children.total !== row.children.done) || store.hasPendingTurnWait(id) || live.blocksArchive(id) || archivedByKeys(liveArchiveKeys(row), hidden, undefined)) return
      if (automationStore.runByConversation(id)) return
      const requests = live.requests(id)
      if (!requests && !live.coldSettled(id)) return
      if (requests?.some(request => request.status === "queued" || request.status === "held" ||
          request.status === "dispatching" || request.status === "uncertain")) return
      const paths = new Set(row.nativePaths)
      if (row.threadPath) paths.add(row.threadPath)
      if (paths.size && ([...paths].some(path => threads.catalog.activity()[path]) ||
          native.list().some(request => paths.has(request.input.path) && (request.status === "dispatching" || request.status === "queued")))) return
      const moved = live.lastMoved(id)
      if (!moved || !Number.isSafeInteger(moved)) return
      stamps.push(id + ":" + moved)
      if (!latest || moved > activity || (moved === activity && id < latest.session.id)) {
        activity = moved
        latest = row
      }
    }
    if (ids.size || !latest) return
    const stamp = activityStamp(stamps)
    return { thread, stamp, activity, conversationId: latest.session.id, cwd: latest.session.cwd }
  }

  return {
    proof(conversation) {
      const { store } = threads
      if (!store?.writable || store.self.kind !== "device") return
      const thread = store.journalPlacement(conversation)?.thread
      const mark = thread && store.markEntry(thread)
      if (!thread || !mark?.doneRequest || mark.by !== "person" || mark.status !== "done" || mark.statusAt === null) return
      const current = candidate(store, thread)
      if (!current || current.activity > mark.statusAt) return
      return doneProof(thread, mark.doneRequest, mark.statusAt, current.stamp)
    },
    candidates() {
      const { store } = threads
      if (!store?.writable || store.self.kind !== "device") return []
      const grouped = new Map<ThreadId, LiveSummary[]>()
      for (const row of live.summaries()) {
        const id = ThreadIdSchema.safeParse(row.threadId)
        if (!id.success) continue
        const rows = grouped.get(id.data) ?? []
        rows.push(row)
        grouped.set(id.data, rows)
      }
      const results: TidyCandidate[] = []
      for (const [thread, rows] of grouped) {
        const mark = store.markEntry(thread)
        if (!mark || mark.status || mark.unreadAt !== null) continue
        const item = candidate(store, thread, rows)
        if (item && store.canSuggest(thread, item.stamp)) results.push(item)
      }
      return results
    },
    suggest(item, reason, notificationDelivery) {
      const { store } = threads
      const explanation = TIDY_REASONS.find(text => text === reason)
      if (!store?.writable || store.self.kind !== "device" || !explanation) return
      const id = ThreadIdSchema.parse(item.thread)
      const fresh = candidate(store, id)
      if (!fresh || fresh.stamp !== item.stamp) return
      const entry = store.propose(id, fresh.stamp, fresh.activity, explanation, notificationDelivery)
      if (entry) emit({ type: "thread-marks", marks: [entry] })
      return entry?.tidy
    },
    review(thread, review, operationId) {
      const { store } = threads
      if (!store?.writable) throw new Error("Open this Thread on its own device to review it.")
      return store.reviewTidy(thread, review, operationId, () => candidate(store, thread)?.stamp)
    },
  }
}
