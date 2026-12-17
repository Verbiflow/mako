import type { AutomationStart } from "@mako/host/contracts/automations"
import { harnessLabel } from "@/components/rail/harness-meta"
import { accessLoweredWords } from "@/lib/automation-words"
import { providerAccessModes } from "@/state/provider-access"
import { useThreads } from "@/state/thread-store"

/** Says when the harness an automation names lacks its access, so its runs would stop for approvals (`accessLoweredWords`). */
export function AccessLowered({ harness, access }: { harness?: string; access: AutomationStart["access"] }) {
  const modes = useThreads((state) => (harness ? providerAccessModes(state, harness) : undefined))
  const words = harness && modes ? accessLoweredWords(harnessLabel(harness), modes, access) : undefined
  return words ? <p data-access-lowered className="-mt-1 text-label text-caution">{words}</p> : null
}
