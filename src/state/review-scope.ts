import { acpStore } from "@/state/acp-state"
import { inboxView } from "@/state/inbox-view"
import { createHook, createStore } from "@/state/store"
import { stage } from "@/state/stage"
import { reviewOpener } from "@/state/review-opener"

/** One finished turn of a live conversation, as the Changes surface reviews it. */
export interface TurnScope {
  kind: "turn"
  conversation: string
  requestId: string
  /** The words the turn answered, for the scope menu. */
  prompt: string
}

/**
 * A turn the transcript asked Changes to review, with the repository its
 * checkpoints saved. It stands until the person picks another scope there,
 * so the review stays on that turn whatever the panel's layout or a clean
 * working tree would otherwise show.
 */
export interface TurnReviewRequest {
  workspace: string
  turn: TurnScope
}

const reviewScopeStore = createStore<{ requested: TurnReviewRequest | null }>({ requested: null })
export const useReviewScope = createHook(reviewScopeStore)

/** The turn requested for `workspace`, or null: a request for another repository waits for its own. */
export function requestedTurn(requested: TurnReviewRequest | null, workspace: string): TurnScope | null {
  return requested && requested.workspace === workspace ? requested.turn : null
}

/** Opens Changes on what one turn changed. */
export function reviewTurn(workspace: string, turn: Omit<TurnScope, "kind">): void {
  const opener = reviewOpener()
  if (opener) return opener(workspace, { kind: "turn", ...turn })
  reviewScopeStore.set({ requested: { workspace, turn: { kind: "turn", ...turn } } })
  stage.open("changes")
}

/** Opens Changes on the Thread a conversation is in, wherever the person is by then. */
export async function reviewThread(conversationId: string): Promise<void> {
  const by = inboxView.beginOpen()
  const { acp } = await import("@/state/acp")
  if (!by.mine() || !acpStore.get().conversations[conversationId]) return
  if (acpStore.get().activeKey !== conversationId) acp.open(by, conversationId)
  stage.open("changes")
}

/** The person chose another scope: the transcript's request has been answered. */
export function releaseReviewTurn(): void {
  if (reviewScopeStore.get().requested) reviewScopeStore.set({ requested: null })
}

/**
 * The Review stream's steps through the open conversation's turns, while one is shown: Changes' "Turn 3 of 7", its
 * Earlier and Later controls, `[` and `]` in the stream, and the Earlier turn and Later turn commands (⌥[ and ⌥])
 * all go through it. `step` says whether there was a turn that way.
 */
const turnStepsStore = createStore<{ step: ((by: 1 | -1) => boolean) | null }>({ step: null })

/** Offers `step` until the returned function is called. */
export function offerTurnSteps(step: (by: 1 | -1) => boolean): () => void {
  turnStepsStore.set({ step })
  return () => {
    if (turnStepsStore.get().step === step) turnStepsStore.set({ step: null })
  }
}

/** True while a Review stream offers turns to step through. */
export function canStepTurns(): boolean {
  return turnStepsStore.get().step !== null
}

/** The turn before (-1) or after (1) the one Changes shows; from another scope, -1 goes to the last turn. */
export function stepReviewTurn(by: 1 | -1): boolean {
  return turnStepsStore.get().step?.(by) ?? false
}
