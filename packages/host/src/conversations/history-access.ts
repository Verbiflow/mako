import type { ArchiveSession } from "@mako/protocol/session-history"
import type { ThreadRef } from "@mako/sessions"
import { listedUnderApex } from "../contracts/agents.js"
import type { LocalHistoryTarget } from "../contracts/cloud-history.js"
import type { LiveSummary } from "../contracts/live-conversations.js"
import { SessionIdSchema, ThreadIdSchema, type ThreadId } from "../contracts/thread-identity.js"
import { archivedByKeys, liveArchiveKeys } from "../contracts/thread-lifecycle.js"
import { coldHistoryRow, listedAsThread } from "../contracts/thread-list.js"
import type { SessionPublication, ThreadStore } from "../threads/index.js"
import { nativeConversation } from "./session-report.js"

interface Sources {
  store?: Pick<ThreadStore, "execution" | "sessionPlacement" | "journalPlacement" | "edges"> | null
  published: SessionPublication
  hidden: ReadonlySet<string>
  summary(id: string): LiveSummary | undefined
  moving(thread: ThreadId): boolean
  native(harness: string, nativeId: string): ThreadRef | undefined
}

/** No catalog placement, registration or recovery here. Only an existing local row can be opened. */
export function historyAccess({ store, published, hidden, summary, moving, native }: Sources) {
  return (row: ArchiveSession): LocalHistoryTarget | undefined => {
    const { harness, nativeId, conversation } = row
    if (!store || !published.sessions.has(row.session) || !published.threads.has(row.thread) ||
        published.natives.get(`${harness}\n${nativeId}`) !== row.session) return
    const session = SessionIdSchema.parse(row.session)
    const thread = ThreadIdSchema.parse(row.thread)
    const execution = store.execution(session)
    const placement = store.sessionPlacement(session)
    if (execution?.state !== "here" || execution.owner.kind !== "device" || execution.generation !== row.generation ||
        moving(thread) || placement?.thread !== thread || placement.session !== session) return
    const edge = store.edges().of(thread)
    if (listedUnderApex(edge)) {
      if (edge.placed || row.parent?.session !== edge.parentSession || row.parent.thread !== edge.parent) return
    } else if (row.parent) return
    if (row.kind === "journal") {
      if (!published.conversations.has(conversation)) return
      const placed = store.journalPlacement(conversation)
      const live = summary(conversation)
      if (placed?.thread !== thread || placed.session !== session || !live || live.elsewhere || live.session.id !== conversation ||
          live.session.harness !== harness || live.session.nativeId !== nativeId || archivedByKeys(liveArchiveKeys(live), hidden, undefined)) return
      return { kind: "journal", conversation, nativeId }
    }
    if (row.kind !== "native" || conversation !== nativeConversation(session)) return
    const ref = native(harness, nativeId)
    if (!ref || ref.harness !== harness || ref.nativeId !== nativeId || ref.threadId !== thread || ref.sessionId !== session ||
        (ref.archived && !coldHistoryRow(ref)) || ref.copyOnly || ref.nativeArchived || !listedAsThread(ref) ||
        archivedByKeys(liveArchiveKeys({ session: { id: conversation, harness, nativeId }, nativePaths: [ref.path] }), hidden, ref)) return
    return { kind: "native", ref }
  }
}
