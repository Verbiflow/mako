import { Share2Icon } from "lucide-react"
import { IconAction } from "@/components/ui/kit"
import { activeAcp, useAcp } from "@/state/acp"
import { useCloudAccount } from "@/state/cloud-account"
import { anchorOf, threadShares } from "@/state/thread-shares"

/**
 * Share in the open Thread's header: its panel opens from the button (`ShareDialogSlot`), as from the Thread's menu.
 * Offered for a live conversation once the desk is signed in to the account, which keeps shares.
 */
export function ShareButton() {
  const live = useAcp((state) => {
    const active = activeAcp(state)
    return active?.kind === "live" ? { key: active.key, title: active.title ?? "" } : undefined
  }, (left, right) => left?.key === right?.key && left?.title === right?.title)
  const signedIn = useCloudAccount((state) => state.account?.state.status === "signed-in")
  if (!live || !signedIn) return null
  return (
    <IconAction label="Share" size="xs" data-thread-action="share-header" onClick={(event) => threadShares.openDialog(live.key, live.title, anchorOf(event.currentTarget))}>
      <Share2Icon />
    </IconAction>
  )
}
