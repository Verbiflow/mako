import { createHash } from "node:crypto"
import { copyPlacementText, type CopyBinding } from "@mako/protocol/records"
import type { ReportedSession } from "@mako/protocol/thread-listing"

export function displayBinding(account: string, device: string, row: ReportedSession): CopyBinding {
  return { session: row.session, tag: createHash("sha256").update(copyPlacementText(account, device, row)).digest("hex") }
}
