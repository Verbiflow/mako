import { useMemo } from "react"
import { Share2Icon } from "lucide-react"
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover"
import { CodePiece } from "@/components/ui/code-piece"
import { sharePanelCode } from "@/desk/pieces"
import { threadShares, useShares } from "@/state/thread-shares"

/**
 * The Share panel of the Thread whose menu or button asked for it (`threadShares.openDialog`), on the desk and in a
 * laptop's browser alike: the desk's popover (`components/ui/popover`), anchored where it was asked for, with nothing
 * dimmed and the rest of the desk live. Escape or a click outside closes it; a menu closing as it opens, which moves
 * focus, doesn't. Mounted once per window.
 */
export function ShareDialogSlot() {
  const dialog = useShares((state) => state.dialog)
  const at = dialog?.at
  const anchor = useMemo(() => ({ current: { getBoundingClientRect: () => DOMRect.fromRect(at ?? { x: 0, y: 0, width: 0, height: 0 }) } }), [at])
  return (
    <Popover open={dialog !== null} onOpenChange={(open) => (open ? undefined : threadShares.closeDialog())}>
      <PopoverAnchor virtualRef={anchor} />
      <PopoverContent
        data-share-dialog
        side={at?.side ?? "bottom"}
        align={at?.side === "right" ? "start" : "end"}
        sideOffset={6}
        // Room kept above the composer and its cards at the window's foot: the panel shifts or flips clear of them.
        collisionPadding={{ top: 12, right: 12, left: 12, bottom: 320 }}
        onFocusOutside={(event) => event.preventDefault()}
        onOpenAutoFocus={(event) => event.preventDefault()}
        className="w-[22rem] gap-3 p-3.5"
      >
        <div className="flex min-w-0 items-center gap-2">
          <Share2Icon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="text-ui font-semibold">Share</span>
          {dialog?.title ? <span className="min-w-0 truncate text-label text-faint">{dialog.title}</span> : null}
        </div>
        {dialog ? <CodePiece code={sharePanelCode} what="Share">{({ SharePanel }) => <SharePanel conversation={dialog.conversation} compact />}</CodePiece> : null}
      </PopoverContent>
    </Popover>
  )
}
