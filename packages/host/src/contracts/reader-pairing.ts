import { PairingAnswerSchema, pairingCode, type NamedTrustKey, type PairingAnswer } from "@mako/protocol/device-trust"
import { pinned, type ReaderPermission } from "./reader-permission.js"

/** Public halves only. A reader never creates the possession proof used for joining the account's device list. */
export function pairingPart(key: NamedTrustKey, name: string, nonce: string): PairingAnswer {
  return { by: key.id, spki: key.spki, ...(key.mldsa && { mldsa: key.mldsa.spki }), name, nonce }
}

export async function pairingKey(value: PairingAnswer): Promise<NamedTrustKey | undefined> {
  const part = PairingAnswerSchema.safeParse(value).data
  if (!part) return
  const key = { id: part.by, spki: part.spki, ...(part.mldsa && { mldsa: { spki: part.mldsa } }) }
  return await pinned(key) ? key : undefined
}

export function readerCode(browser: NamedTrustKey, desktop: NamedTrustKey, newNonce: string, trustedNonce: string) {
  return pairingCode({ newSpki: browser.spki, newMldsa: browser.mldsa?.spki,
    trustedSpki: desktop.spki, trustedMldsa: desktop.mldsa?.spki, newNonce, trustedNonce })
}

/** Only the answer and reveal traverse signaling. The owner enters the comparison code locally. */
export interface ReaderConfirmation {
  reveal(answer: PairingAnswer, signal: AbortSignal): Promise<string>
  enterCode(permission: ReaderPermission, signal: AbortSignal): Promise<string | undefined>
}
