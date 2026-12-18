import { placedAddress, VIEW_PREFIX } from "@mako/host/contracts/placed-view"
import type { CloudAccount } from "@/lib/types"
import type { AcpConversation } from "./acp-state"

/** Match the exact listing without reading its history. The host still checks each requested action. */
export function listedDesktop(row: AcpConversation, account?: CloudAccount["state"]) {
  const source = row.rail?.source
  if (!row.elsewhere || !source || account?.status !== "signed-in" ||
      source.account !== account.account.id || source.device === account.device.id ||
      source.thread !== row.threadId || source.session !== row.sessionId) return
  if (row.key.startsWith(VIEW_PREFIX)) {
    if (row.key !== placedAddress(source.account, source.device, source, row.harness)) return
  } else if (row.key !== source.conversation) return
  return source
}
