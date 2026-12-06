import { useWake } from "@/lib/wake-state"
import { WakeAction } from "@/components/ui/wake-action"

/** Wake on a quiet device's off panel, where another device is awake on its network (`deskWakeCode`). */
export function PanelWake({ device }: { device: string }) {
  return <WakeAction state={useWake({ name: device, quiet: true })} />
}
