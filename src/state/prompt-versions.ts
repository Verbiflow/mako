import type { PromptVersionsByRequest } from "@mako/host/contracts/live-conversations"
import { getMako, hasBridge } from "@/lib/bridge"
import { acp } from "@/state/acp"
import { inboxView } from "@/state/inbox-view"
import { acpStore, railAcpStore, railDerived } from "@/state/acp-state"
import { readLive } from "@/state/live-recovery"
import { cloudAccountStore } from "@/state/cloud-account"
import { transcriptOwner, type TranscriptOwner } from "@/state/transcript-owner"

/** A Fin arriving or a turn streaming says nothing about edits. A fork can add a version to an
 * unloaded ancestor, so ask the owner for the whole chain when the fork index changes. */
const forkIndex = railDerived<{ key: string; revision: number }>((state, previous) => {
  const forks: string[] = []
  for (const live of Object.values(state.conversations)) {
    const fork = live.control?.ancestry
    if (fork || live.rail?.forkOf)
      forks.push(live.key, fork?.parentId ?? live.rail?.forkOf ?? "", fork?.firstRequest ?? "")
  }
  const key = JSON.stringify(forks)
  return previous?.key === key ? previous : { key, revision: (previous?.revision ?? 0) + 1 }
})

interface Versions {
  listeners: Set<() => void>
  stop?: () => void
  answer?: PromptVersionsByRequest
  revision?: number
  pending?: boolean
  revisit: number
}

// The transcript already bounds its owner cache and replaces an owner on reconnect or account change.
const versions = new WeakMap<TranscriptOwner, Versions>()

export function promptVersion(owner: TranscriptOwner | undefined, requestId: string) {
  return owner && versions.get(owner)?.answer?.[requestId]
}

function loadPromptVersions(conversation: string, owner: TranscriptOwner, entry: Versions): void {
  if (entry.pending || !hasBridge() || transcriptOwner(conversation) !== owner) return
  const { revision } = forkIndex(railAcpStore.get())
  if (revision === entry.revision && performance.now() < entry.revisit) return
  entry.revision = revision
  entry.pending = true
  void getMako().livePromptVersions(conversation).then((answer) => {
    if (transcriptOwner(conversation) !== owner || forkIndex(railAcpStore.get()).revision !== revision) return
    // An edit made elsewhere may have no listing here. Revalidate on a later visit, never on a timer.
    entry.revisit = performance.now() + 30_000
    entry.answer = answer
    for (const notify of entry.listeners) notify()
  }, () => {
    // One failed read must not turn scrolling through a transcript into a retry per row.
    entry.revisit = performance.now() + 5_000
  }).finally(() => {
    entry.pending = false
    if (entry.listeners.size && forkIndex(railAcpStore.get()).revision !== revision)
      loadPromptVersions(conversation, owner, entry)
  })
}

/** Only the first mounted prompt listens for new forks. The other rows read their own request from its answer. */
export function watchPromptVersions(conversation: string, owner: TranscriptOwner | undefined, notify: () => void): () => void {
  if (!owner || owner.unavailable) return () => {}
  const entry: Versions = versions.get(owner) ?? { listeners: new Set(), revisit: 0 }
  if (!entry.listeners.size) {
    const account = cloudAccountStore.get().account?.state
    if (owner.remote && account && (account.status !== "signed-in" || account.connection === "offline")) return () => {}
    versions.set(owner, entry)
    entry.stop = railAcpStore.subscribe(() => {
      if (forkIndex(railAcpStore.get()).revision !== entry.revision) loadPromptVersions(conversation, owner, entry)
    })
    loadPromptVersions(conversation, owner, entry)
  } else if (!entry.pending && !entry.answer && performance.now() >= entry.revisit) {
    // Scrolling in new prompts can also recover a failed first read while an earlier row stays mounted.
    loadPromptVersions(conversation, owner, entry)
  }
  entry.listeners.add(notify)
  return () => {
    entry.listeners.delete(notify)
    if (!entry.listeners.size) entry.stop?.()
  }
}

/** Opens the conversation holding another version, read in first when this window hasn't it yet. */
export async function showPromptVersion(conversation: string): Promise<void> {
  // The person's open, from the click: read in seconds later on a slow link, it opens only if they opened nothing since.
  const current = inboxView.pendingOpen()
  if (!acpStore.get().conversations[conversation]) await readLive(conversation, () => getMako().liveSnapshot(conversation))
  if (current()) acp.open(conversation)
}
