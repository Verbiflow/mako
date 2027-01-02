import type { JsonValue } from "./json.js"
import { z } from "zod"
import { keyIdOf, seal, sealed, type NamedTrustKey, type TrustSigner } from "@mako/protocol/device-trust"
import { PeerAnswerSchema, PeerScopeSchema, type PeerOffer, type PeerScope } from "./direct-peer.js"

/** Both sides obtain the other key from verified pairing, never from a session description or its relay. */
export const ReaderPermissionSchema = z.lazy(() => z.object({
  id: z.uuid(),
  env: z.string().min(1).max(2048),
  account: z.string().min(1).max(200),
  reader: z.uuid(),
  scope: PeerScopeSchema,
  expiresAt: z.int().positive(),
}).strict())
export type ReaderPermission = z.infer<typeof ReaderPermissionSchema>

export interface BrowserReader {
  permission: ReaderPermission
  browser: TrustSigner
  desktop: NamedTrustKey
  revoked: AbortSignal
}

export function sameReaderScope(a: PeerScope, b: PeerScope): boolean {
  return a.runtimeId === b.runtimeId && a.thread === b.thread && a.session === b.session &&
    a.conversation === b.conversation && a.generation === b.generation
}

export async function pinned(key: NamedTrustKey): Promise<boolean> {
  return key.id === await keyIdOf(key.spki, key.mldsa?.spki)
}

/** A journal and its listing must agree. Another row naming either end makes ownership ambiguous. */
export function singleReaderJournal(scope: PeerScope, rows: readonly (Omit<PeerScope, "runtimeId"> & {
  capture?: unknown; move?: unknown; continued?: unknown
})[] | undefined): boolean {
  let found = false
  for (const row of rows ?? []) {
    if (row.conversation !== scope.conversation && row.session !== scope.session) continue
    if (found || row.capture || row.move || row.continued || row.session !== scope.session ||
        row.conversation !== scope.conversation || row.thread !== scope.thread || row.generation !== scope.generation) return false
    found = true
  }
  return found
}

/** Sign the whole description, including its DTLS fingerprint. A reply also commits to the exact offer. */
function exchange(permission: ReaderPermission, browser: NamedTrustKey, desktop: NamedTrustKey, offer: string) {
  return { ...permission, purpose: "session-reader-v1", browserKey: browser.id, desktopKey: desktop.id, offer }
}

export async function readerOffer(reader: BrowserReader, offer: string): Promise<PeerOffer> {
  const { permission, browser, desktop } = reader
  if (reader.revoked.aborted || Date.now() >= permission.expiresAt || !await pinned(desktop)) throw new Error("Reader unavailable")
  const signature = await seal(browser, "reader-offer", exchange(permission, browser, desktop, offer))
  return { scope: permission.scope, id: permission.id, offer, signature }
}

export async function readerSigned(permission: ReaderPermission, browser: NamedTrustKey, desktop: NamedTrustKey, request: PeerOffer) {
  return request.id === permission.id && sameReaderScope(permission.scope, request.scope) &&
    sealed(browser, request.signature, "reader-offer", exchange(permission, browser, desktop, request.offer))
}

export async function desktopAnswer(permission: ReaderPermission, browser: NamedTrustKey, desktop: TrustSigner, offer: string, answer: string) {
  const signature = await seal(desktop, "reader-answer", { ...exchange(permission, browser, desktop, offer), answer })
  return { answer, signature }
}

export async function verifiedAnswer(reader: BrowserReader, offer: string, value: JsonValue | undefined): Promise<string | undefined> {
  const { permission, browser, desktop } = reader
  const result = PeerAnswerSchema.safeParse(value)
  if (!result.success || !await pinned(desktop)) return
  const { answer, signature } = result.data
  if (await sealed(desktop, signature, "reader-answer", { ...exchange(permission, browser, desktop, offer), answer }) &&
      !reader.revoked.aborted && Date.now() < permission.expiresAt) return answer
}
