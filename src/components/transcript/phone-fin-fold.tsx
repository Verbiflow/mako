import { ChevronRightIcon } from "lucide-react"
import type { ReactNode } from "react"
import { setTurnFoldOpen, turnFoldKey, useTurnFolds } from "@/state/turn-folds"
import { useTranscriptSource } from "./source-context"

/** Keep the text in the same native disclosure Find already knows how to open for peer messages. */
export function PhoneFinFold({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  const source = useTranscriptSource()
  const key = turnFoldKey(source.liveId ?? source.threadPath, `fin-messages:${id}`, 0)
  const open = useTurnFolds((state) => state.open.has(key))
  return (
    <details data-peer-messages data-phone-fin-fold open={open} onToggle={(event) => setTurnFoldOpen(key, event.currentTarget.open)}>
      <summary data-fold-line aria-expanded={open} className="pressable flex min-h-11 cursor-pointer items-center gap-2 text-ui text-muted-foreground focus-visible:bg-fill-hover [&::-webkit-details-marker]:hidden">
        <ChevronRightIcon aria-hidden className={open ? "size-4 shrink-0 rotate-90" : "size-4 shrink-0"} />
        <span data-fold-title className="truncate">{title}</span>
      </summary>
      <div className="flex min-w-0 flex-col gap-3">{children}</div>
    </details>
  )
}
