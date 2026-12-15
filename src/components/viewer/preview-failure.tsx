import { useContext } from "react"
import { DownloadIcon, FileSymlinkIcon, FolderOpenIcon, ImageOffIcon, RotateCwIcon } from "lucide-react"
import { toast } from "sonner"
import { Action } from "@/components/ui/kit"
import { useTranscriptSource } from "@/components/transcript/source-context"
import { desktop, useCanOpenHere } from "@/state/desktop"
import { useSession } from "@/state/session"
import { cn } from "@/lib/utils"
import { hostWords } from "@/lib/mend"
import { PreviewRecoveryContext } from "./preview-recovery"

/**
 * Where a preview would draw, once it couldn't: what didn't load, and what can be done about it from here (read it
 * again, open the original in its own app, show it in Finder, save it), from the reader's `PreviewRecovery`.
 */
export function PreviewFailure({ what, reason, className }: {
  /** What it is, in a word: "video", "picture", "document". */
  what: string
  /** Why, where the reader knows; otherwise that it didn't load. */
  reason?: string
  className?: string
}) {
  const { retry, path, download } = useContext(PreviewRecoveryContext)
  const fileManager = useSession((state) => state.machine.fileManager)
  const original = useCanOpenHere(useTranscriptSource(), path) && fileManager !== null && path && (path.startsWith("/") || path.startsWith("~/")) ? path : undefined
  const attempt = (run: () => Promise<void>) => () => void run().catch((cause) => toast(hostWords(cause)))
  return (
    <div role="status" data-preview-failure={what} className={cn("flex flex-wrap items-center gap-x-3 gap-y-2 p-4 text-ui", className)}>
      <span className="flex min-w-0 flex-1 basis-60 items-center gap-2 text-muted-foreground">
        <ImageOffIcon className="size-3.5 shrink-0 text-faint" aria-hidden />
        <span className="min-w-0">{reason ?? `This ${what} didn't load.`}</span>
      </span>
      <span className="flex shrink-0 flex-wrap items-center gap-1">
        {retry ? <Action tone="tonal" onClick={() => retry()}><RotateCwIcon />Try again</Action> : null}
        {original ? <Action onClick={attempt(() => desktop.revealPath(original))}><FileSymlinkIcon />Open original</Action> : null}
        {original ? <Action onClick={attempt(() => desktop.showInFolder(original))}><FolderOpenIcon />{fileManager === "finder" ? "Show in Finder" : "Show in folder"}</Action> : null}
        {download ? <Action onClick={download}><DownloadIcon />Download</Action> : null}
      </span>
    </div>
  )
}
