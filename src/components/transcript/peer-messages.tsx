import { useContext } from "react"
import { ChevronRightIcon } from "lucide-react"
import { ChatStyleContext } from "./chat-style"
import { CompactPresentationContext } from "./compact-presentation"
import { StillMark } from "./message-avatar"
import { Prose } from "./markdown"
import { useTranscriptSource } from "./source-context"
import { cn } from "@/lib/utils"
import { formatTime } from "@/lib/format"
import { PhoneFinFold } from "./phone-fin-fold"
import { canFoldDelivery, foldPeers, type PeerMessage } from "@/lib/peer-messages"
import type { LiveRequest } from "@/lib/types"
import { setTurnFoldOpen, turnFoldKey, useTurnFolds } from "@/state/turn-folds"

export function PeerMessages({ id, messages, request, within }: { id: string; within?: boolean; messages: PeerMessage[]; request: LiveRequest }) {
  const source = useTranscriptSource()
  const key = turnFoldKey(source.liveId ?? source.threadPath, `peers:${request.id}`, 0)
  const open = useTurnFolds((state) => state.open.has(key))
  const compact = useContext(CompactPresentationContext)
  const phone = compact?.navigator === false
  const consoleLook = useContext(ChatStyleContext) === "console" && !compact
  const fold = !phone && foldPeers(request, messages, consoleLook)
  const rows = (
    <div className="flex min-w-0 flex-col gap-1 text-ui">
      {messages.map(({ name, body, at }, index) => (
        <div key={index} className={cn("flex items-baseline gap-1.5", phone && !fold && "flex-wrap")}>
          <StillMark size={14} className="mt-0.5 shrink-0 self-start" />
          <span className={cn("font-medium text-foreground [overflow-wrap:anywhere]", phone && !fold && "min-w-0 flex-1")}>{name}</span>
          {fold ? <span className="min-w-0 flex-1 text-muted-foreground">{body}</span> :
            <Prose text={body} className={cn("min-w-0 prompt-prose whitespace-normal text-muted-foreground", phone ? "order-last w-full [overflow-wrap:anywhere]" : "flex-1")} />}
          {at ? <time className="tabular shrink-0 text-label text-faint" dateTime={new Date(at).toISOString()}>{formatTime(at)}</time> : null}
        </div>
      ))}
      <details data-find-skip>
        <summary className={cn("pressable w-fit cursor-pointer text-label text-faint hover:text-foreground", compact && "min-h-11 py-3")}>Original message</summary>
        <pre className="whitespace-pre-wrap text-label text-muted-foreground [overflow-wrap:anywhere]">{request.text}</pre>
      </details>
    </div>
  )
  if (phone && !within && canFoldDelivery(request)) {
    const title = messages.length === 1 ? "Message from " + messages[0]!.name : messages.length + " messages from " + messages[0]!.name
    return <PhoneFinFold id={id} title={title}>{rows}</PhoneFinFold>
  }
  if (!fold) return rows
  return (
    <details data-peer-messages open={open} onToggle={(event) => setTurnFoldOpen(key, event.currentTarget.open)}>
      <summary data-fold-line aria-expanded={open} className={cn(
        "pressable flex w-fit max-w-full cursor-pointer items-center gap-2 text-ui text-muted-foreground hover:text-foreground focus-visible:bg-fill-hover [&::-webkit-details-marker]:hidden",
        compact ? "h-11" : "h-7"
      )}>
        <ChevronRightIcon aria-hidden className={cn("size-3.5 shrink-0 text-faint", open && "rotate-90")} />
        <span data-fold-title className="shrink-0">{messages.length} messages</span>
        <StillMark size={14} />
        <span className="truncate text-faint">{messages[0]!.name}</span>
      </summary>
      {rows}
    </details>
  )
}
