import { hostClient } from "../base/host-client.js"
import { AdmissionRefusedError } from "../contracts/host-connection.js"
import type { LiveSummary } from "../contracts/live-conversations.js"
import { archivedByKeys, liveArchiveKeys } from "../contracts/thread-lifecycle.js"
import type { SessionPublication, ThreadStore } from "../threads/index.js"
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
function grant(id: string, access: PeerHistoryAccess | undefined): string {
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
        return JSON.stringify([enrollment, placed.thread, placed.session, execution?.generation, harness, nativeId])
    }
  }
  throw new AdmissionRefusedError("This conversation is no longer shared by this device.")
}

export async function readPeerHistory<T>(access: (() => PeerHistoryAccess | undefined) | undefined, id: string, read: () => Promise<T>): Promise<T> {
  if (!access || !hostClient().startsWith("gateway:desktop:")) return read()
  const before = grant(id, access())
  const answer = await read()
  if (before !== grant(id, access())) throw new AdmissionRefusedError("This conversation moved. Open it again from its Thread.")
  return answer
}
