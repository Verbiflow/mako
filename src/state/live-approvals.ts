import { getMako } from "@/lib/bridge"
import { acpStore, agentAccess } from "@/state/acp-state"
import { latestPendingQuestion } from "@mako/host/contracts/live-questions"
import { hostInterruption } from "@mako/host/contracts/host-connection"
import { readBackLive } from "@/state/live-recovery"
import { ANSWERED_DIFFERENTLY } from "@mako/host/contracts/approval-response"
import type { LivePermissionResponse } from "@mako/host/contracts/providers-acp"
import { toast } from "sonner"
import { createHook, createStore } from "@/state/store"

/**
 * Answers this window gave that their host hasn't settled yet, by the approval's or question's id. While the link to
 * the device that asked is down, its host keeps the answer and sends it again under its one id once the link is back,
 * so the card says the answer is on its way rather than asking again.
 */
const sendingStore = createStore<{ ids: ReadonlySet<string> }>({ ids: new Set() })
const useSending = createHook(sendingStore)

/** Whether this window's answer to `requestId` is still on its way. */
export function answerSending(requestId: string): boolean {
  return sendingStore.get().ids.has(requestId)
}

export function useAnswerSending(requestId: string): boolean {
  return useSending((state) => state.ids.has(requestId))
}

function sending(requestId: string, on: boolean): void {
  sendingStore.set((state) => {
    if (state.ids.has(requestId) === on) return {}
    const ids = new Set(state.ids)
    if (on) ids.add(requestId)
    else ids.delete(requestId)
    return { ids }
  })
}

/** Whether conversation `id` still asks `requestId`, as its approval or its question waiting for an answer. */
function asking(id: string, requestId: string): boolean {
  const held = acpStore.get().conversations[id]
  if (held?.kind !== "live") return false
  return held.permission?.id === requestId || (!!held.control && latestPendingQuestion(held.control, held.requests ?? [])?.id === requestId)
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
  sending(requestId, true)
  try { await getMako().livePermission(id, requestId, response) } catch (error) { failure = error }
  // This window stopped waiting, not its host, which holds the answer until the device that asked takes it or refuses
  // it: the card stays as sending until what it answered leaves the conversation.
  if (failure instanceof Error && hostInterruption(failure)?.interruption === "timeout") {
    const unsubscribe = acpStore.subscribe(() => {
      if (asking(id, requestId)) return
      unsubscribe()
      sending(requestId, false)
    })
    return false
  }
  sending(requestId, false)
  // Read back as it lands, which may be after newer batches: one older than what this window took meanwhile is past.
  const snapshot = await readBackLive(id)
  if (!failure) return true
  const message = failure instanceof Error ? failure.message : String(failure)
  if (message.includes(ANSWERED_DIFFERENTLY)) {
    toast("Already answered", { description: "Someone answered this first, in another window or on another computer. Their answer stands." })
    return false
  }
  if (!snapshot?.control?.approvalResponses?.some(receipt => receipt.id === requestId)) toast.error(message)
  return false
}
