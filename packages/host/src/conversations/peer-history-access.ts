import { hostClient } from "../base/host-client.js"
import { AdmissionRefusedError } from "../contracts/host-connection.js"
import type { LiveSummary } from "../contracts/live-conversations.js"
import { archivedByKeys, liveArchiveKeys } from "../contracts/thread-lifecycle.js"
import type { SessionPublication, ThreadStore } from "../threads/index.js"
import type { finLocation } from "./fin-location.js"
import { nativeConversation } from "./session-report.js"

export interface PeerHistoryAccess {
  enrollment: string
  published: SessionPublication
  hidden: ReadonlySet<string>
  store: Pick<ThreadStore, "journalPlacement" | "execution">
  summary(id: string): LiveSummary | undefined
}

/** The compact list may omit an opted-out child alongside eligible overflow Fins. Check the
 * journal itself on its owner, even for details and subsequent parts of an already open view. */
export function peerGrant(id: string, access: PeerHistoryAccess | undefined) {
  if (access) {
    const { store, published, enrollment, hidden } = access
    const placed = store.journalPlacement(id)
    const summary = access.summary(id)
    if (placed && summary && published.threads.has(placed.thread) && published.sessions.has(placed.session) &&
        (published.conversations.has(id) || id === nativeConversation(placed.session)) &&
        !archivedByKeys(liveArchiveKeys(summary), hidden, undefined)) {
      const { harness, nativeId } = summary.session
      const execution = store.execution(placed.session)
      if ((!execution || execution.state === "here") &&
          (!nativeId || published.natives.get(harness + "\n" + nativeId) === placed.session))
        return { enrollment, thread: placed.thread, session: placed.session, generation: execution?.generation, harness, nativeId }
    }
  }
}

/** A stale roster cannot authorize a child whose journal was withdrawn or moved. */
export function peerLocation(
  access: (() => PeerHistoryAccess | undefined) | undefined, id: string, location: ReturnType<typeof finLocation>
) {
  if (!location || !access || !hostClient().startsWith("gateway:desktop:")) return location
  const current = access()
  const parent = peerGrant(id, current)
  const child = location.agent.child
  if (!parent || parent.thread !== location.parent.thread || parent.session !== location.parent.session || !child?.conversation) return null
  const target = peerGrant(child.conversation, current)
  if (!target || target.thread !== child.thread || target.session !== child.session || target.harness !== location.agent.provider ||
      child.nativeId && target.nativeId !== child.nativeId) return null
  return location
}

export async function readPeerHistory<T>(access: (() => PeerHistoryAccess | undefined) | undefined, id: string, read: (published?: SessionPublication) => Promise<T>): Promise<T> {
  if (!access || !hostClient().startsWith("gateway:desktop:")) return read()
  const current = access()
  const before = peerGrant(id, current)
  if (!before) throw new AdmissionRefusedError("This conversation is no longer shared by this device.")
  const answer = await read(current?.published)
  const after = peerGrant(id, access())
  if (!after) throw new AdmissionRefusedError("This conversation is no longer shared by this device.")
  if (JSON.stringify(before) !== JSON.stringify(after)) throw new AdmissionRefusedError("This conversation moved. Open it again from its Thread.")
  return answer
}
