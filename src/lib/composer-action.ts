/** `save`: a queued message being edited in the composer goes back in its place in the queue (`queued-edit.ts`). */
export type ComposerActionKind = "send" | "queue" | "steer" | "stop" | "resume" | "save"

export function composerTurnRunning({
  builtinRunning,
  livePresent,
  liveRunning,
  liveThreadPath,
  viewingPath,
  viewingRunning,
}: {
  builtinRunning: boolean
  livePresent: boolean
  liveRunning: boolean
  liveThreadPath?: string
  viewingPath?: string
  viewingRunning: boolean
}): boolean {
  if (viewingPath && (!livePresent || viewingPath !== liveThreadPath))
    return viewingRunning
  if (livePresent) return liveRunning
  return builtinRunning
}

export function composerActionKind({
  running,
  hasContent,
  steer = false,
  resume = false,
  straight = false,
}: {
  running: boolean
  hasContent: boolean
  /** The running turn takes messages now and the user prefers that over queueing. */
  steer?: boolean
  /** The newest turn can be picked up (`useComposerResume`): an empty, idle composer offers that instead of Send. */
  resume?: boolean
  /** The words go to a Fin straight, never into this turn: they send now, whatever the turn is doing. */
  straight?: boolean
}): Exclude<ComposerActionKind, "save"> {
  if (!running) return !hasContent && resume ? "resume" : "send"
  if (!hasContent) return "stop"
  if (straight) return "send"
  return steer ? "steer" : "queue"
}

export type ComposerEnterAction = "queue" | "steer"

/**
 * What Enter does while a turn runs. Steering needs a running turn the
 * provider can take a message into; otherwise Enter can only queue, whatever
 * the preference says.
 */
export function composerEnterAction({
  canSteer,
  steerOnEnter,
}: {
  canSteer: boolean
  steerOnEnter: boolean
}): ComposerEnterAction {
  return canSteer && steerOnEnter ? "steer" : "queue"
}

/**
 * The empty composer's promise over a saved session (`routed`, its harness): where a reply goes. Another harness chosen
 * moves it; one its harness can't resume, or only Mako's copy of (`kept: "copy"`), goes on in a new session; one whose
 * records Mako kept is restored for its harness to resume, unless a newer version of the harness wrote them
 * (`outdated`), when it goes on from its transcript until the harness is updated.
 */
export function savedSessionPlaceholder({
  routed,
  chosen,
  title,
  resumeUnavailable,
  kept,
  outdated,
  running,
  fins,
}: {
  routed: string
  chosen: string
  title: (harness: string) => string
  resumeUnavailable: boolean
  kept: "copy" | "records" | null
  outdated: boolean
  running: boolean
  fins: string | null
}): string {
  if (chosen !== routed) return `Reply — moves this conversation to ${title(chosen)}`
  if (resumeUnavailable) return `Reply — continues in a new ${title(routed)} session`
  if (kept === "copy") return `Reply — continues from this transcript in a new ${title(routed)} session`
  if (kept === "records") return outdated
    ? `Reply — continues from its transcript in a new ${title(routed)} session`
    : `Reply — Mako restores this session and ${title(routed)} resumes it`
  if (running) return `Queue for ${title(routed)}`
  return fins ? `Ask anything, or @ a ${fins}` : "Ask anything"
}

/**
 * The empty composer's promise while a turn runs. It names the Enter action
 * first and the modifiers second, so the words on screen never contradict the
 * key that sends. ⌥↩ stops the turn and starts the next with the message, on
 * every harness.
 */
export function composerRunningPlaceholder(
  harness: string,
  enter: ComposerEnterAction,
  canSteer: boolean
): string {
  if (enter === "steer") return `Steer ${harness} · ⌘↩ queues · ⌥↩ interrupts`
  if (canSteer) return `Queue for ${harness} · ⌘↩ steers · ⌥↩ interrupts`
  return `Queue for ${harness} · ⌥↩ interrupts`
}
