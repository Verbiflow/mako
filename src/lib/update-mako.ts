import type { UpdateState } from "@/lib/types"

/** The update button's words, whether it's busy, and what a press does. */
export interface UpdateMakoStep {
  label: string
  busy: boolean
  act: "install" | "check" | "settings"
}

/**
 * Mako's own update as one button (`useUpdateMakoAction`): install one that's ready (a download, or a local build the
 * Mac measured), check for one on a signed build, and otherwise open Settings › Maintenance, where a local or development
 * build says how it updates. Busy while it checks or downloads.
 */
export function updateMakoStep(
  status: UpdateState["status"],
  distribution: string | undefined,
  localReady: boolean
): UpdateMakoStep {
  const ready = status === "ready" || localReady
  const label = ready ? "Install update" : status === "checking" ? "Checking…" : status === "downloading" ? "Downloading…" : "Update"
  return { label, busy: status === "checking" || status === "downloading", act: ready ? "install" : distribution === "signed" ? "check" : "settings" }
}
