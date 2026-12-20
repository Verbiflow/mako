import { useContext, useMemo } from "react"
import { PlayIcon } from "lucide-react"
import { shellCommand } from "@/lib/shell-blocks"
import { cn } from "@/lib/utils"
import { useAcpConversation, type AcpConversation } from "@/state/acp-state"
import { shellPlace } from "@/state/shell-place"
import { useTranscriptSource } from "./source-context"
import { SentProseContext, ShellRunContext } from "./shell-run-context"

const placed = (conversation: AcpConversation | undefined) => shellPlace(conversation) !== undefined

/**
 * Run on a code block: offered on a shell block (`shellCommand`) of an answer whose fence closed and that has finished,
 * in a conversation this window can open a shell for (`shellPlace`). Nothing runs until the person clicks it.
 */
export function ShellRunButton({ source, language, closed, streaming, className }: {
  source: string
  language: string | null
  /** The fence's closing line was written: a block cut off partway is never run. */
  closed: boolean
  streaming: boolean
  className?: string
}) {
  const run = useContext(ShellRunContext)
  const sent = useContext(SentProseContext)
  const { liveId } = useTranscriptSource()
  const offered = Boolean(run) && !sent && closed && !streaming
  const here = useAcpConversation(offered ? liveId : undefined, placed)
  const command = useMemo(() => (offered && here ? shellCommand(source, language) : undefined), [offered, here, source, language])
  if (!run || !liveId || command === undefined) return null
  return (
    <button
      type="button"
      aria-label="Run in terminal"
      title="Run in this Thread's terminal"
      data-shell-run
      onClick={() => run(liveId, command)}
      className={cn(
        "pressable flex h-5 items-center gap-1 px-1.5 text-label",
        "text-faint opacity-0 transition-opacity duration-150",
        "group-hover:opacity-100 hover:text-foreground focus-visible:opacity-100",
        className
      )}
    >
      <PlayIcon className="size-3" />
      <span>Run</span>
    </button>
  )
}
