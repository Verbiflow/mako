import { getMako } from "@/lib/bridge"
import { acpStore, agentAccess } from "@/state/acp-state"
import { latestPendingQuestion } from "@mako/host/contracts/live-questions"
import { hostInterruption } from "@mako/host/contracts/host-connection"
import { readBackLive } from "@/state/live-recovery"
import { ANSWERED_DIFFERENTLY } from "@mako/host/contracts/approval-response"
import type { LivePermissionResponse } from "@mako/host/contracts/providers-acp"
import { toast } from "sonner"
import { createHook, createStore } from "@/state/store"
import type { HeldAnswer, HeldAnswerEnd } from "@mako/host/contracts/held-answers"

/**
 * Answers on their way, by the approval's or question's id: this window's own calls still out (`calling`), and every
 * answer its host is sending, from any window (`host`: sent, or held while the device that asked can't be reached, so
 * it goes once the link is back). The card says the answer is on its way rather than asking again. `waited`: this
 * window's answers whose own call stopped waiting (45 s) before the host settled them, by id to their conversation:
 * the host's word on how each ended (`held-answers`) is said here.
 */
const sendingStore = createStore<{ calling: ReadonlySet<string>; host: ReadonlyMap<string, HeldAnswer> }>({ calling: new Set(), host: new Map() })
const useSending = createHook(sendingStore)
const waited = new Map<string, string>()

/** Whether an answer to `requestId` is on its way, from this window or another. */
export function answerSending(requestId: string): boolean {
  const { calling, host } = sendingStore.get()
  return calling.has(requestId) || host.has(requestId)
}

export function useAnswerSending(requestId: string): boolean {
  return useSending((state) => state.calling.has(requestId) || state.host.has(requestId))
}

/**
 * Whether the host holds `requestId`'s answer waiting for the device that asked, which the person can take back before
 * it goes. One whose try is on its way can't be: it may land.
 */
export function useAnswerHeld(requestId: string): boolean {
  return useSending((state) => !!state.host.get(requestId)?.waiting && !state.calling.has(requestId))
}

function calling(requestId: string, on: boolean): void {
  sendingStore.set((state) => {
    if (state.calling.has(requestId) === on) return {}
    const ids = new Set(state.calling)
    if (on) ids.add(requestId)
    else ids.delete(requestId)
    return { calling: ids }
  })
}

function hostHolds(held: readonly HeldAnswer[]): void {
  sendingStore.set({ host: new Map(held.map((answer) => [answer.requestId, answer])) })
}

/** The host's answers on their way changed (`held-answers`): one this window stopped waiting for is said as it ended. */
export function heldAnswersChanged(held: readonly HeldAnswer[], ended?: HeldAnswerEnd): void {
  hostHolds(held)
  if (!ended || waited.get(ended.requestId) !== ended.conversationId) return
  waited.delete(ended.requestId)
  // Taken back here: the person did that themselves, and the card asks again, unless a try may have landed first: then
  // it's read back, and said if it didn't.
  if (ended.outcome === "cancelled" && !ended.unconfirmed) return
  const reason = ended.outcome === "taken" ? undefined : ended.unconfirmed ? `${ended.reason} It may have reached its device before the link dropped.` : ended.reason
  void settled(ended.conversationId, ended.requestId, reason)
}

/**
 * What the host is sending, read as this window starts and after each reconnect. An answer this window stopped waiting
 * for that the host no longer has ended while nobody was listening (the host stopped, or settled it): read back, and
 * asked again if it's still asked.
 */
export async function readHeldAnswers(): Promise<void> {
  let held: HeldAnswer[]
  try {
    held = await getMako().heldAnswers()
  } catch {
    // A host from before held answers: it holds none.
    held = []
  }
  hostHolds(held)
  for (const [requestId, conversation] of waited) {
    if (held.some((answer) => answer.requestId === requestId)) continue
    waited.delete(requestId)
    await readBackLive(conversation)
    if (asking(conversation, requestId))
      toast.error("Your answer wasn't sent", { description: "The device that asked is still waiting for an answer." })
  }
}

/** Takes back an answer the host holds, before it reaches the device that asked; the card asks again once it's back. */
export async function takeBackAnswer(requestId: string): Promise<void> {
  const held = sendingStore.get().host.get(requestId)
  if (!held) return
  // A host that's away says what it holds again as it's back (`readHeldAnswers`).
  const left = await getMako().heldAnswers({ conversationId: held.conversationId, requestId }).catch(() => undefined)
  if (left) hostHolds(left)
}

/** Whether conversation `id` still asks `requestId`, as its approval or its question waiting for an answer. */
function asking(id: string, requestId: string): boolean {
  const held = acpStore.get().conversations[id]
  if (held?.kind !== "live") return false
  return held.permission?.id === requestId || (!!held.control && latestPendingQuestion(held.control, held.requests ?? [])?.id === requestId)
}

/**
 * How an answer ended, said once: taken, read back; refused, why (`refused`: what the call failed with, or the host's
 * word on a held one this window stopped waiting for). True when the host took it.
 */
async function settled(id: string, requestId: string, refused?: string): Promise<boolean> {
  // Read back as it lands, which may be after newer batches: one older than what this window took meanwhile is past.
  const snapshot = await readBackLive(id)
  if (refused === undefined) return true
  if (refused.includes(ANSWERED_DIFFERENTLY)) {
    toast("Already answered", { description: "Someone answered this first, in another window or on another computer. Their answer stands." })
    return false
  }
  if (!snapshot?.control?.approvalResponses?.some(receipt => receipt.id === requestId)) toast.error(refused)
  return false
}

/**
 * Recover the saved receipt after either RPC outcome; never resend an answer
 * here. The host keeps the first answer and records the plan an approval
 * builds, so a click that lost to another window's answer only says so.
 * True only when the host took this answer.
 */
export async function answerLiveApproval(id: string, requestId: string, response: LivePermissionResponse): Promise<boolean> {
  const owner = acpStore.get().conversations[id]
  if (owner?.kind !== "live" || agentAccess(owner) === "read-only") return false
  if (owner.elsewhere !== undefined) {
    const current = owner.permission ?? (owner.control && latestPendingQuestion(owner.control, owner.requests ?? []))
    if (current?.id !== requestId || owner.permission?.gone) return false
  }
  // One answer at a time: a second click while the first is on its way would only be refused.
  if (answerSending(requestId)) return false
  let failure: unknown
  calling(requestId, true)
  try { await getMako().livePermission(id, requestId, response) } catch (error) { failure = error }
  calling(requestId, false)
  // This window stopped waiting, not its host, which sends the answer until the device that asked takes it or refuses
  // it: the card says so while the host has it, and its end is said when the host says it (`heldAnswersChanged`).
  if (failure instanceof Error && hostInterruption(failure)?.interruption === "timeout" && sendingStore.get().host.has(requestId)) {
    waited.set(requestId, id)
    return false
  }
  return settled(id, requestId, failure === undefined ? undefined : failure instanceof Error ? failure.message : String(failure))
}
