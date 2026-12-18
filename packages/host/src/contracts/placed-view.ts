import type { ListedProjectSource } from "./live-conversations.js"
import { sha256Hex } from "./sha256.js"

/** A desktop selector is never a journal ID. The owner recomputes the placement digest before dispatch. */
export const VIEW_PREFIX = "peer-view:"

/** Only a collision needs a qualified window address. Keep the same field order across builds. */
export function placedAddress(account: string, device: string | false, row: Omit<ListedProjectSource, "account" | "device">, harness: string) {
  const scope = sha256Hex(JSON.stringify([account, device, row.generation, row.thread, row.session, row.conversation, harness]))
  return VIEW_PREFIX + row.session + ":" + scope + ":" + row.conversation
}

export function placedView(id: string) {
  if (!id.startsWith(VIEW_PREFIX)) return
  const [, session, digest, conversation] = /^peer-view:([\da-f-]{36}):([\da-f]{64}):(.+)$/i.exec(id) ?? []
  return session && digest && conversation ? { session, conversation } : undefined
}

export function journalId(id: string): string {
  return placedView(id)?.conversation ?? id
}
