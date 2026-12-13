import { useState } from "react"
import { useCloudHold } from "@/state/cloud-recovery"
import { checkCloudStatus } from "@/state/live-recovery"

/** This Thread alone needs attention. Checking its state cannot deliver another message or Stop. */
export function CloudRecoveryLine({ id }: { id: string }) {
  const hold = useCloudHold(id)
  const [checking, setChecking] = useState(false)
  if (!hold) return null
  return (
    <div role="status" data-cloud-recovery className="mx-auto flex max-w-content flex-wrap items-center justify-center gap-2 px-3 py-2 text-label text-muted-foreground">
      <span>This cloud Thread needs recovery.{hold === "unknown" ? " The last action wasn’t confirmed." : hold === "not-applied" ? " The last action didn’t go through." : ""}</span>
      <button type="button" className="pressable px-2 py-1 text-foreground hover:bg-fill-hover" disabled={checking} onClick={() => {
        setChecking(true)
        void checkCloudStatus(id).finally(() => setChecking(false))
      }}>{checking ? "Checking…" : "Check status"}</button>
    </div>
  )
}
