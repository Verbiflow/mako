import { FIN_PATH_LIMIT, type FinPath, type LiveHistoryChunk, type LiveHistoryRead } from "../contracts/live-history.js"
import { NATIVE_AGENT_LIMIT } from "../contracts/native-agents.js"
import type { FinGrant } from "../contracts/history-pages.js"
import { historyReading, type GateReason } from "./owner-history-log.js"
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
  const decision = grantFor(id, access)
  return "reason" in decision ? undefined : decision
}

function withheld(reason: GateReason) {
  return { reason }
}

// Never expose which publication check failed to the requesting device.
function grantFor(id: string, access: PeerHistoryAccess | undefined) {
  if (!access) return withheld("access-unavailable")
  const { store, published, enrollment, hidden } = access
  const placed = store.journalPlacement(id)
  const summary = access.summary(id)
  if (!placed) return withheld("unplaced")
  if (!summary) return withheld("unlisted")
  if (!published.threads.has(placed.thread)) return withheld("thread-unpublished")
  if (!published.sessions.has(placed.session)) return withheld("session-unpublished")
  if (!published.conversations.has(id) && id !== nativeConversation(placed.session)) return withheld("journal-unpublished")
  if (archivedByKeys(liveArchiveKeys(summary), hidden, undefined)) return withheld("archived")
  const { harness, nativeId } = summary.session
  const execution = store.execution(placed.session)
  if (execution && execution.state !== "here") return withheld("execution-away")
  if (nativeId && published.natives.get(harness + "\n" + nativeId) !== placed.session) return withheld("native-owner")
  return { enrollment, thread: placed.thread, session: placed.session, generation: execution?.generation, harness, nativeId }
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

type Denied = (stage: "owner.access" | "owner.recheck", reason: GateReason) => void

function checkPath(access: PeerHistoryAccess | undefined, id: string, via: FinPath, refuse: (reason: GateReason, message: string) => never) {
  const placement = PEER_REFUSALS.placement
  if (!access || via.at(-1)?.conversation !== id) return refuse("path-target", placement)
  const threads = new Set<string>()
  for (const [index, hop] of via.entries()) {
    const actual = grantFor(hop.conversation, access)
    if ("reason" in actual) return refuse(actual.reason, PEER_REFUSALS.sharing)
    if (threads.has(hop.thread)) return refuse("path-loop", placement)
    if (hop.thread !== actual.thread || hop.session !== actual.session) return refuse("path-placement", placement)
    if (hop.harness !== actual.harness || hop.nativeId !== actual.nativeId) return refuse("path-identity", placement)
    if (hop.generation !== (actual.generation ?? 1)) return refuse("path-generation", placement)
    if (index > 0 && !sameEdge(access, via[index - 1], hop.thread)) return refuse("path-edge", placement)
    threads.add(hop.thread)
  }
}

/** Only a passive desktop can discover a branch. A leaf of a listed parent needs no extra
 * work. For deeper routes the owner checks each child before advertising its generation. */
export async function readPeerChunk(access: (() => PeerHistoryAccess | undefined) | undefined, id: string, input: LiveHistoryRead,
  read: (published?: SessionPublication, grant?: FinGrant, scope?: string) => Promise<LiveHistoryChunk>): Promise<LiveHistoryChunk> {
  const via = "via" in input ? input.via : undefined
  if (!access || !hostClient().startsWith("gateway:desktop:")) return read()
  const started = performance.now()
  const denied: Denied = (stage, reason) => historyReading(access, input, started, { stage, outcome: "refused", reason })
  if (via && input.kind !== "part" && (!("passive" in input) || input.passive !== "peer")) {
    denied("owner.access", "path-mode")
    throw new AdmissionRefusedError(PEER_REFUSALS.placement)
  }
  const frame = await readPeerHistory(access, id, (published, current, approved) => {
    if (!current || input.kind !== "snapshot" || input.passive !== "peer" || (via?.length ?? 1) >= FIN_PATH_LIMIT) return read(published)
    const scope = input.prefix && !via && approved ? JSON.stringify([hostClient(), approved]) : undefined
    const parent = current.store.journalPlacement(id)
    const edges = current.store.edges?.()
    if (!parent || !edges) return read(published, undefined, scope)
    return read(published, (thread, session, conversation, harness, nativeId) => {
      const branch = edges.children(thread).slice(0, NATIVE_AGENT_LIMIT).some(edge =>
        !edge.remote && !edge.placed && edge.parentSession === session && published?.threads.has(edge.child))
      if ((!branch && !via) || !sameEdge(current, parent, thread)) return
      const grant = peerGrant(conversation, current)
      if (grant && grant.thread === thread && grant.session === session && grant.harness === harness && grant.nativeId === nativeId)
        return { generation: grant.generation ?? 1, branch }
    }, scope)
  }, via, denied)
  if (input.kind !== "part" && frame.data.length) historyReading(access, input, started, {
    stage: "owner.delivery", outcome: "returned", reason: frame.next === null ? "single" : "multipart",
  })
  return via ? { ...frame, verifiedPath: true } : frame
}

export async function readPeerHistory<T>(access: (() => PeerHistoryAccess | undefined) | undefined, id: string, read: (published?: SessionPublication, current?: PeerHistoryAccess, approved?: ReturnType<typeof peerGrant>) => Promise<T>, via?: FinPath, denied?: Denied): Promise<T> {
  if (!access || !hostClient().startsWith("gateway:desktop:")) return read()
  let stage: Parameters<Denied>[0] = "owner.access"
  const refuse = (reason: GateReason, message: string): never => {
    denied?.(stage, reason)
    throw new AdmissionRefusedError(message)
  }
  const current = access()
  const before = grantFor(id, current)
  if ("reason" in before) return refuse(before.reason, PEER_REFUSALS.sharing)
  if (via) checkPath(current, id, via, refuse)
  const answer = await read(current?.published, current, before)
  stage = "owner.recheck"
  const latest = access()
  if (via) checkPath(latest, id, via, refuse)
  const after = grantFor(id, latest)
  if ("reason" in after) return refuse(after.reason, PEER_REFUSALS.sharing)
  if (JSON.stringify(before) !== JSON.stringify(after)) return refuse("grant-changed", "This conversation moved. Open it again from its Thread.")
  return answer
}
