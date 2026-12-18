import { peerReferenceId } from "@mako/host/contracts/cloud-history"
import { handleSearchKey } from "@/lib/thread-handle"
import { bestReferences, transcriptScorer } from "@/lib/reference-search"
import { cloudAccountStore, useCloudAccount } from "./cloud-account"
import { railAcpStore, useRailAcp, type AcpState } from "./acp-state"

interface PeerReference {
  id: string
  harness: string
  title: string
  alias?: string
  session: string
  device: string
  branch?: string
  detail: string
  blocked?: string
}

type PeerIndex = ReadonlyMap<string, PeerReference>
const indexes = new WeakMap<AcpState["conversations"], { account: string; reader: string; rows: PeerIndex }>()
const none: PeerIndex = new Map()

/** A remote listing has no native path here. Retain the exact placement even when two forks have the same name. */
export function peerReferences(state = railAcpStore.get(), current = cloudAccountStore.get().account?.state): PeerIndex {
  if (current?.status !== "signed-in" || current.connection !== "connected") return none
  const account = current.account.id
  const reader = current.device.id
  const held = indexes.get(state.conversations)
  if (held?.account === account && held.reader === reader) return held.rows
  const rows = new Map<string, PeerReference>()
  for (const live of Object.values(state.conversations)) {
    const source = live.rail?.source
    if (live.kind !== "live" || !live.elsewhere || !source || source.account !== account || source.device === reader ||
        source.session !== live.sessionId || source.thread !== live.threadId || source.conversation !== live.key) continue
    const id = peerReferenceId(source, live.harness)
    const branch = live.rail?.worktree?.branch
    const project = live.rail?.project?.folder
    const detail = [project, branch, live.cwd, live.elsewhere, live.harness, handleSearchKey(source.thread, project)].join(" ").toLowerCase()
    const blocked = live.readRefusal === "sharing" ? "No longer shared" : live.readRefusal ? "Session moved"
      : live.quietSince !== undefined || live.copy ? "Device offline" : undefined
    rows.set(id, { id, harness: live.harness, title: live.threadTitle ?? live.session.title ?? live.title ?? "Untitled conversation",
      alias: live.session.title, session: source.session, device: live.elsewhere, branch, detail, blocked })
  }
  indexes.set(state.conversations, { account, reader, rows })
  return rows
}

export function usePeerReferences(enabled: boolean) {
  const account = useCloudAccount(state => enabled ? state.account?.state : undefined)
  return useRailAcp(state => enabled ? peerReferences(state, account) : undefined)
}

export function matchingPeers(peers: PeerIndex, query: string, local: ReadonlySet<string | undefined>) {
  if (!query.trim()) return []
  const score = transcriptScorer(query)
  return bestReferences([...peers.values()], row => local.has(row.session) ? null :
    score(row.title.toLowerCase(), row.alias?.toLowerCase(), row.detail))
}
