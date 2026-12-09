import { Share2Icon } from "lucide-react"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { threadShares, useShares } from "@/state/thread-shares"
import { SharePanel } from "./share-panel"

/**
 * The Share dialog of the Thread whose menu opened it (`threadShares.openDialog`), on the desk and in a laptop's
 * browser alike: mounted once per window, open while a conversation is being shared.
 */
export function ShareDialogSlot() {
  const dialog = useShares((state) => state.dialog)
  return (
    <Dialog open={dialog !== null} onOpenChange={(open) => (open ? undefined : threadShares.closeDialog())}>
      <DialogContent data-share-dialog className="flex max-w-[30rem] flex-col gap-4 p-5">
        <div className="flex items-center gap-3">
          <span className="flex size-8 shrink-0 items-center justify-center bg-raised text-muted-foreground">
            <Share2Icon className="size-4" />
          </span>
          <div className="min-w-0">
            <DialogTitle className="text-title font-semibold">Share this Thread</DialogTitle>
            {dialog?.title ? <p className="mt-0.5 truncate text-label text-muted-foreground">{dialog.title}</p> : null}
          </div>
        </div>
        {dialog ? <SharePanel conversation={dialog.conversation} /> : null}
      </DialogContent>
    </Dialog>
  )
}
