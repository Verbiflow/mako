import type { LiveSteering } from "@/lib/types"

/** What sending into the running turn does, in the provider's own terms. */
export function steeringTitle(kind: LiveSteering | null): string {
  switch (kind) {
    case "interrupt":
      return "Interrupt the current step and continue with this message"
    case "step":
      return "Send into the running turn at its next step"
    default:
      return "Send into the running turn"
  }
}
