import { useCallback, useState, type ReactNode } from "react"
import { CodePiece } from "@/components/ui/code-piece"
import { chunk, readOnIdle } from "@/lib/code-chunk"
import { acpStore, finActionOwner, useAcp, useRailAcp } from "@/state/acp-state"
import { stopFins } from "@/state/live-stop"
import { stopCounts, threadChildren } from "@/state/apex-fins"

/**
 * Stop in an Apex's composer. While any of its Fins works, Stop asks first,
 * in a small card on the button: stop the Apex alone (the default, focused),
 * or it and every Fin still going. With no Fin at work, Stop
 * stops at once, as anywhere else. The composer reads its Fins only when
 * Stop is pressed; the open card follows them live.
 */
/** The card (`stop-apex-card.tsx`), code of its own: it opens on a press, never in the first paint. Read on idle. */
const stopApexCardCode = chunk(() => import("@/components/composer/stop-apex-card"))
readOnIdle(stopApexCardCode)

interface ApexStop {
  /** What the composer's Stop does: asks, puts the card away, or stops. */
  press: () => void
  open: boolean
  /** The card, drawn on the Stop button's wrapper. */
  popover: ReactNode
}

export function useApexStop({ conversationKey, onStopApex, phone }: { conversationKey: string | undefined; onStopApex: () => void; phone?: boolean }): ApexStop {
  const thread = useAcp((state) => (conversationKey ? state.conversations[conversationKey]?.threadId : undefined))
  const owner = useRailAcp(state => finActionOwner(state, thread))
  const [confirming, setConfirming] = useState<string>()
  const open = Boolean(owner && owner === confirming)
  const close = useCallback(() => setConfirming(undefined), [])
  const press = () => {
    if (open) close()
    else if (owner && stopCounts(threadChildren(acpStore.get(), thread)).working > 0) setConfirming(owner)
    else onStopApex()
  }
  const stopApex = () => {
    close()
    onStopApex()
  }
  const stopAll = () => {
    close()
    if (!owner || finActionOwner(acpStore.get(), thread) !== owner) return
    onStopApex()
    stopFins(owner)
  }
  return {
    press,
    open,
    popover: open ? (
      <CodePiece code={stopApexCardCode} what="Stop">
        {({ StopApexCard }) => <StopApexCard thread={thread} phone={phone} onApex={stopApex} onAll={stopAll} onClose={close} />}
      </CodePiece>
    ) : null,
  }
}
