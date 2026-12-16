import { removeAttachmentReference } from "@/lib/attachment-references"
import type { RejectedDraft } from "./drafts"
import type { Attachment } from "@/lib/attachments"
import type { Feedback } from "@/lib/context-detail"
import { acpStore } from "./acp-state"
import { deliveryState, hasMessageReceipt } from "./message-outbox"
import { ownerKey } from "./review-drafts"
import { acceptReviewNotes } from "./review"
import { interruptSendingDraft, sendRecoveryStore, settleSendingDraft, takeInterruptedSend } from "./send-recovery"

function sameNote(a: Feedback, b: Feedback): boolean {
  if (a.id !== b.id) return false
  if (a.kind === "pin") return b.kind === "pin" && a.frame === b.frame
  return b.kind === "diff" && ownerKey(a.owner) === ownerKey(b.owner)
}

/** Restore refused words and files alongside the new draft, keeping its newer copy of any shared note. */
export function recoverFeedback(draft: RejectedDraft, current: readonly Attachment[]): RejectedDraft {
  let text = draft.text
  const attachments = draft.attachments.filter(({ id, feedback }) => {
    if (!feedback || !current.some(item => item.feedback && sameNote(feedback, item.feedback))) return true
    text = removeAttachmentReference(text, draft.attachments, id)
    return false
  })
  return { ...draft, text, attachments }
}

/** A pin already sent keeps its staged file. Its preview URL belongs to the old draft and may be revoked. */
export function revisePin(item: Attachment, text: string, inDraft: boolean): Attachment {
  if (item.feedback?.kind !== "pin" || item.detail?.kind !== "element") throw new Error("Choose a pin to edit.")
  return {
    ...item,
    ...(!inDraft && { id: crypto.randomUUID(), preview: undefined }),
    feedback: { ...item.feedback, editId: crypto.randomUUID() },
    detail: { ...item.detail, comment: text },
  }
}

/** A second Add or Send cannot acquire a note while the original request still owns it. */
export function feedbackInFlight(note: Feedback): boolean {
  const { pending, interrupted } = sendRecoveryStore.get()
  return [...pending.values(), ...interrupted].some(draft =>
    draft.attachments.some(item => item.feedback && note.editId === item.feedback.editId && sameNote(note, item.feedback)))
}

/** File staging may fill in a path. A different note, crop, or attachment needs another send. */
export function sameFeedbackDraft(before: readonly Attachment[], after: readonly Attachment[]) {
  return before.length === after.length && before.every((item, index) => {
    const current = after[index]
    return current === item || (item.pending && current?.id === item.id && current.preview === item.preview &&
      current.detail === item.detail && current.feedback === item.feedback)
  })
}

/** The outbox also returns true when the answer is unknown. Keep its recovery copy until a receipt arrives. */
export async function finishFeedback(id: string): Promise<void> {
  const draft = sendRecoveryStore.get().pending.get(id)
  if (!draft) return
  if (deliveryState(id)) {
    interruptSendingDraft(id)
    return
  }
  await acceptReviewNotes(draft.attachments)
  settleSendingDraft(id)
}

/** Resume only the receipt check. Never resend the prompt, including after a window was closed mid-call. */
export function followFeedbackReceipts() {
  const check = () => {
    const { conversations } = acpStore.get()
    for (const { id, conversation, attachments } of sendRecoveryStore.get().interrupted) {
      if (!attachments.some(item => item.feedback)) continue
      // A new conversation has no ID when the draft leaves. Its original request ID follows it on promotion.
      const candidates = conversation ? [conversations[conversation]] : Object.values(conversations)
      const accepted = candidates.some(live => live?.kind === "live" && hasMessageReceipt(live, id))
      if (!accepted) continue
      const draft = takeInterruptedSend(id, true)
      if (draft) void acceptReviewNotes(draft.attachments).then(() => settleSendingDraft(id))
    }
  }
  const unsubscribe = acpStore.subscribe(check)
  const recovery = sendRecoveryStore.subscribe(check)
  check()
  return () => { unsubscribe(); recovery() }
}
