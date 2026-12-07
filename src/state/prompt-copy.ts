import type { Attachment } from "@/lib/attachments"
import { promptClipboard } from "@/lib/prompt-clipboard"
import { actions } from "@/state/session"

/**
 * Copies `text` with its attachments in Mako's own form (`promptClipboard`): pasted into a composer they come back as
 * chips, and other apps paste the words as an agent reads them, or `plainText`. Built here, beside what offers such a
 * copy, not in the store's `copy`, so the desk's start loads none of the attachment and draft code it needs.
 */
export function copyWithAttachments(
  text: string,
  attachments: readonly Attachment[],
  {
    notify,
    plainText,
  }: {
    notify?: boolean
    /** What apps other than Mako paste, when the draft's own wording would point them at a file they cannot read. */
    plainText?: string
  } = {}
): Promise<boolean> {
  if (!attachments.length) return actions.copy(text, { notify })
  let rich: { text: string; html: string }
  try {
    rich = promptClipboard(text, attachments)
  } catch {
    // Imported inline media may have no reusable local file. Its words
    // must remain copyable even when rich attachment metadata cannot be.
    return actions.copy(plainText ?? text, { notify })
  }
  return actions.copy(text, { notify, rich: plainText === undefined ? rich : { ...rich, text: plainText } })
}
