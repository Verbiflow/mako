import { toast } from "sonner"
import { pullSection, pullTrouble, type BoardPull } from "@mako/host/contracts/project-pulls"

/* What the Pull requests rows say and do beyond drawing: shared by the panel and the page. */

/** The code column's width: the longest code in the list, so every title starts at the same place. */
export function codeWidth(codes: readonly string[]): string {
  return `${Math.max(3, ...codes.map((code) => code.length))}ch`
}

/**
 * The quiet words after a title, for a reader who can't see the hue: the next step's reason (a review asked of them,
 * what's in the way, what it waits on), else its approval.
 */
export function pullNote(pull: BoardPull): string | undefined {
  if (pull.state !== "open" || pull.draft) return undefined
  if (pull.reviewRequested) return "Review requested"
  switch (pullTrouble(pull)) {
    case "conflicts": return "Conflicts"
    case "checks": return pull.fixing ? "Fixing checks" : "Checks failing"
    case "changes": return "Changes requested"
    case "behind": return `Behind ${pull.base}`
    case undefined: break
  }
  if (pullSection(pull) === "review") return pull.review === "approved" ? "Held by branch rules" : "Review required"
  if (pull.review === "approved") return "Approved"
  return undefined
}

export function copyReference(row: { repository: string; number: number; url: string }): void {
  void navigator.clipboard.writeText(`${row.repository}#${row.number}`)
  toast.success(`Copied ${row.repository}#${row.number}`)
}

