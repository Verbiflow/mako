/**
 * How long a peer Thread's Changes and Files wait after their last read before asking its owner again. The owner's
 * agent's work already asks every few seconds while it streams (`changedFloor` on the host); this is for what changes
 * there with no agent working (the person's editor, a commit in a terminal), which nothing tells this window. A kept
 * owner answers in tens of milliseconds (`KeptGit`), so 7.5 small reads a minute is the most an idle panel asks.
 */
export const PEER_REFRESH_MS = 8_000

export interface PeerRefreshPorts {
  /** Reads the owner's status again; refused, failed for good or already under way, it changes nothing. */
  read: () => void
  /** Calls `listener` when a read ended: the status or its failure changed. Returns how to stop. */
  answered: (listener: () => void) => () => void
  /** The window is shown and focused. */
  attentive: () => boolean
  /** Calls `listener` when the window is shown, hidden, focused or left. Returns how to stop. */
  attention: (listener: () => void) => () => void
  after?: (run: () => void, ms: number) => () => void
}

/**
 * While a peer Thread's Changes or Files panel is on screen, its owner's status is read again `PEER_REFRESH_MS` after
 * the last read ended, and only while the window is shown and focused. Each answer, from any cause, starts the wait
 * over, so a busy agent's own reads leave nothing for this to ask. A read that changes nothing (a refusal, the owner
 * gone quiet, a read already under way) arms nothing: it waits for the next answer or the next return to the window.
 * The panel isn't mounted while its owner is off, so a quiet owner is never asked.
 */
export function followPeerWorkspace(ports: PeerRefreshPorts): () => void {
  const after = ports.after ?? ((run, ms) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer) })
  let cancel: (() => void) | undefined
  const arm = () => {
    cancel?.()
    cancel = undefined
    if (!ports.attentive()) return
    cancel = after(() => {
      cancel = undefined
      ports.read()
    }, PEER_REFRESH_MS)
  }
  const stopAnswers = ports.answered(arm)
  const stopAttention = ports.attention(arm)
  arm()
  return () => {
    cancel?.()
    cancel = undefined
    stopAnswers()
    stopAttention()
  }
}
