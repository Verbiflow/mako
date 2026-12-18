import { PencilIcon } from "lucide-react"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import type { Attachment } from "@/lib/attachments"
import { useSendRecovery } from "@/state/send-recovery"

/** While a send waits, its pins are still available to revise. The first keystroke puts just that pin back. */
export function PinNotes({ draftKey, items, edit }: {
  draftKey: string
  items: readonly Attachment[]
  edit(item: Attachment, text: string): void
}) {
  const { pending, interrupted } = useSendRecovery(state => state)
  const pins = new Map<string, Attachment>()
  for (const draft of [...interrupted, ...pending.values()]) {
    if (draft.key !== draftKey) continue
    for (const item of draft.attachments) {
      if (item.feedback?.kind === "pin") pins.set(`${item.feedback.frame}:${item.feedback.id}`, item)
    }
  }
  for (const item of items) {
    if (item.feedback?.kind === "pin") pins.set(`${item.feedback.frame}:${item.feedback.id}`, item)
  }
  if (!pins.size) return null
  return (
    <Popover>
      <PopoverTrigger className="mx-4 mt-2 flex w-fit items-center gap-1 text-label text-muted-foreground hover:text-foreground">
        <PencilIcon className="size-3" />Edit pin notes
      </PopoverTrigger>
      <PopoverContent align="start" side="top" className="max-h-[55vh] overflow-auto">
        {[...pins].map(([id, item]) => item.detail?.kind === "element" && (
          <label key={id} className="text-label font-medium">
            {item.contextLabel}
            {!items.includes(item) && <span className="ml-2 text-faint">Edits go into your next draft</span>}
            <textarea rows={2} maxLength={2000} className="mt-1 block w-full bg-shell p-2 text-ui font-normal"
              value={item.detail.comment ?? ""} onChange={event => edit(item, event.target.value)} />
          </label>
        ))}
      </PopoverContent>
    </Popover>
  )
}
