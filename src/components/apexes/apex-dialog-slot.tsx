import { apexDialogCode } from "@/desk/pieces"
import { useApexDialog, useHostApexDialog } from "@/state/apexes"

/**
 * The Apex dialog once its code is here; asked for sooner, it opens as the code lands. Mounted, it's what makes this
 * window offer Make this an Apex and Promote folder to Apex (`usePromoteOffered`).
 */
export function ApexDialogSlot() {
  useHostApexDialog()
  const open = useApexDialog((state) => state.open !== null)
  const code = apexDialogCode.use()
  if (code) return <code.ApexDialog />
  if (open) void apexDialogCode.read().catch(() => undefined)
  return null
}
