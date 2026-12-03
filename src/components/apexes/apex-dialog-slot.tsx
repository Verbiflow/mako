import { apexDialogCode } from "@/desk/pieces"
import { useApexDialog } from "@/state/apexes"

/** The Apex dialog once its code is here; asked for sooner, it opens as the code lands. */
export function ApexDialogSlot() {
  const open = useApexDialog((state) => state.open !== null)
  const code = apexDialogCode.use()
  if (code) return <code.ApexDialog />
  if (open) void apexDialogCode.read().catch(() => undefined)
  return null
}
