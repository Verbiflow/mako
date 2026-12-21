/** One message between two Fins of a lead, as the sender being counted sees it. */
export interface PeerSend {
  mine: boolean
  at: number
}

/**
 * What a Fin sent a sibling, told apart from its answers. `messages` is what the two sent each other, oldest first: one
 * that follows an unanswered message of the other's answers it, and any other is new. Only new ones count against the
 * hourly limit (`recent`, since `since`), and an answer opens nothing, so two Fins answering each other still end.
 * `answers` is whether the sender's next message would answer one.
 */
export function newPeerSends(messages: readonly PeerSend[], since: number): { recent: number[]; answers: boolean } {
  const open = { mine: 0, theirs: 0 }
  const recent: number[] = []
  for (const { mine, at } of messages) {
    const [own, other] = mine ? (["mine", "theirs"] as const) : (["theirs", "mine"] as const)
    if (open[other] > 0) open[other] -= 1
    else {
      open[own] += 1
      if (mine && at >= since) recent.push(at)
    }
  }
  return { recent, answers: open.theirs > 0 }
}
