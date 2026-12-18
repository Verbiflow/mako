import { FIN_PATH_LIMIT, type FinPath, type LiveHistoryChunk, type LiveHistoryRead } from "../contracts/live-history.js"
import { NATIVE_AGENT_LIMIT } from "../contracts/native-agents.js"
import type { FinGrant } from "../contracts/history-pages.js"
import { hostClient } from "../base/host-client.js"
import { AdmissionRefusedError, PEER_REFUSALS } from "../contracts/host-connection.js"
import type { LiveSummary } from "../contracts/live-conversations.js"
import { archivedByKeys, liveArchiveKeys } from "../contracts/thread-lifecycle.js"
import type { SessionPublication, ThreadStore } from "../threads/index.js"
import type { finLocation } from "./fin-location.js"
import { nativeConversation } from "./session-report.js"

export interface PeerHistoryAccess {
  enrollment: string
  published: SessionPublication
  hidden: ReadonlySet<string>
  store: Pick<ThreadStore, "journalPlacement" | "execution"> & {
    edges?(): {
      of(thread: string): { parent: string; parentSession: string; placed?: unknown; remote?: unknown } | undefined
      children(thread: string): readonly { child: string; parentSession: string; placed?: unknown; remote?: unknown }[]
    }
  }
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

// A roster alone proves no grant. Bind each hop to a local edge and its exact current journal.
function sameEdge(access: PeerHistoryAccess, parent: { thread: string; session: string }, thread: string) {
  const edge = access.store.edges?.().of(thread)
  return edge && !edge.remote && !edge.placed && edge.parent === parent.thread && edge.parentSession === parent.session
}

function checkPath(access: PeerHistoryAccess | undefined, id: string, via: FinPath) {
  if (!access || via.at(-1)?.conversation !== id) throw new AdmissionRefusedError(PEER_REFUSALS.placement)
  const threads = new Set<string>()
  for (const [index, hop] of via.entries()) {
    const actual = peerGrant(hop.conversation, access)
    if (!actual) throw new AdmissionRefusedError(PEER_REFUSALS.sharing)
    if (threads.has(hop.thread) || hop.thread !== actual.thread || hop.session !== actual.session ||
        hop.harness !== actual.harness || hop.nativeId !== actual.nativeId || hop.generation !== (actual.generation ?? 1) ||
        index > 0 && !sameEdge(access, via[index - 1], hop.thread)) throw new AdmissionRefusedError(PEER_REFUSALS.placement)
    threads.add(hop.thread)
  }
}

/** Only a passive desktop can discover a branch. A leaf of a listed parent needs no extra
 * work. For deeper routes the owner checks each child before advertising its generation. */
export async function readPeerChunk(access: (() => PeerHistoryAccess | undefined) | undefined, id: string, input: LiveHistoryRead,
  read: (published?: SessionPublication, grant?: FinGrant) => Promise<LiveHistoryChunk>): Promise<LiveHistoryChunk> {
  const via = "via" in input ? input.via : undefined
  if (!access || !hostClient().startsWith("gateway:desktop:")) return read()
  if (via && input.kind !== "part" && (!("passive" in input) || input.passive !== "peer"))
    throw new AdmissionRefusedError(PEER_REFUSALS.placement)
  const frame = await readPeerHistory(access, id, (published, current) => {
    if (!current || input.kind !== "snapshot" || input.passive !== "peer" || (via?.length ?? 1) >= FIN_PATH_LIMIT) return read(published)
    const parent = current.store.journalPlacement(id)
    const edges = current.store.edges?.()
    if (!parent || !edges) return read(published)
    return read(published, (thread, session, conversation, harness, nativeId) => {
      const branch = edges.children(thread).slice(0, NATIVE_AGENT_LIMIT).some(edge =>
        !edge.remote && !edge.placed && edge.parentSession === session && published?.threads.has(edge.child))
      if ((!branch && !via) || !sameEdge(current, parent, thread)) return
      const grant = peerGrant(conversation, current)
      if (grant && grant.thread === thread && grant.session === session && grant.harness === harness && grant.nativeId === nativeId)
        return { generation: grant.generation ?? 1, branch }
    })
  }, via)
  return via ? { ...frame, verifiedPath: true } : frame
}

export async function readPeerHistory<T>(access: (() => PeerHistoryAccess | undefined) | undefined, id: string, read: (published?: SessionPublication, current?: PeerHistoryAccess) => Promise<T>, via?: FinPath): Promise<T> {
  if (!access || !hostClient().startsWith("gateway:desktop:")) return read()
  const current = access()
  const before = peerGrant(id, current)
  if (!before) throw new AdmissionRefusedError("This conversation is no longer shared by this device.")
  if (via) checkPath(current, id, via)
  const answer = await read(current?.published, current)
  const latest = access()
  if (via) checkPath(latest, id, via)
  const after = peerGrant(id, latest)
  if (!after) throw new AdmissionRefusedError("This conversation is no longer shared by this device.")
  if (JSON.stringify(before) !== JSON.stringify(after)) throw new AdmissionRefusedError("This conversation moved. Open it again from its Thread.")
  return answer
}
