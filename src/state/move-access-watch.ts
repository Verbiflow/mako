import type { MoveAccess } from "@mako/host/contracts/cloud-threads"
import { getMako, hasBridge } from "@/lib/bridge"
import { cloudMovesStore, retryFailedMove } from "@/state/cloud-moves"

/** How often a move kept for a repository's access asks whether it can go now, and for how long. */
const ACCESS_LOOK_MS = 5_000
const ACCESS_WATCH_MS = 15 * 60_000

/**
 * A move kept here because a cloud machine couldn't clone `access.repository`: asked again every few seconds while its
 * notice stands, and moved as soon as the cloud says it can, whether the person gave the App access from the notice's
 * button or anywhere else. A notice dismissed or replaced stops it.
 */
export function watchAccess(conversationId: string, move: string, access: MoveAccess): void {
  if (!hasBridge()) return
  const until = Date.now() + ACCESS_WATCH_MS
  const look = async (): Promise<void> => {
    if (cloudMovesStore.get().failedMoves[conversationId]?.move !== move || Date.now() >= until) return
    const answer = await getMako().githubAccess(`https://github.com/${access.repository}`).catch(() => undefined)
    if (cloudMovesStore.get().failedMoves[conversationId]?.move !== move) return
    if (answer?.state === "granted") {
      void retryFailedMove(conversationId, move)
      return
    }
    setTimeout(() => void look(), ACCESS_LOOK_MS)
  }
  setTimeout(() => void look(), ACCESS_LOOK_MS)
}
