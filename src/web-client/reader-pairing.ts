import type { JsonValue } from "@mako/host/contracts/json"
import { newBrowserSigner, pairingNonce, type PairingAnswer } from "@mako/protocol/device-trust"
import { pairingKey, pairingPart, readerCode } from "@mako/host/contracts/reader-pairing"
import { ReaderPermissionSchema, sameReaderScope, type BrowserReader } from "@mako/host/contracts/reader-permission"
import type { PeerScope } from "@mako/host/contracts/direct-peer"

/** A tab keeps one key for one comparison. Only its commitment, public key and nonce go over signaling. */
export async function beginReader(scope: PeerScope, identity: { account: string; reader: string; env: string }, revoked: AbortSignal) {
  revoked.throwIfAborted()
  // Older browsers without hybrid signatures stay on the gateway.
  const browser = await newBrowserSigner().catch(() => undefined)
  if (!browser || revoked.aborted) return
  const { nonce, commit } = await pairingNonce()
  let answered = false
  return {
    commitment: pairingPart(browser, "Browser", commit),
    async answer(value: PairingAnswer) {
      if (answered || revoked.aborted) return
      answered = true
      const answer = structuredClone(value)
      const desktop = await pairingKey(answer)
      if (!desktop?.mldsa || desktop.id === browser.id) return
      const code = await readerCode(browser, desktop, nonce, answer.nonce)
      if (revoked.aborted) return
      let compared = false
      return {
        reveal: nonce,
        code,
        /** The owner saw the desktop accept this code. A relay's acknowledgement cannot confirm it. */
        confirm(value: JsonValue, acceptedLocally: boolean): BrowserReader | undefined {
          if (compared || revoked.aborted) return
          compared = true
          const permission = ReaderPermissionSchema.safeParse(value).data
          if (!acceptedLocally || !permission || permission.account !== identity.account || permission.env !== identity.env ||
              permission.reader !== identity.reader || !sameReaderScope(scope, permission.scope) ||
              permission.expiresAt <= Date.now()) return
          return { permission, browser, desktop, revoked }
        },
      }
    },
  }
}
