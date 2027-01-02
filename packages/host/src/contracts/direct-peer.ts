import { TrustSig } from "@mako/protocol/device-trust"
import type { Operation } from "@mako/protocol"
import { z } from "zod"

/** A reader follows one placement, never everything reachable through the device. */
export const PeerScopeSchema = z.lazy(() => z.object({
  runtimeId: z.string().startsWith("d-").max(200),
  thread: z.uuid(),
  session: z.uuid(),
  conversation: z.string().min(1).max(512),
  generation: z.int().positive(),
}).strict())
export type PeerScope = z.infer<typeof PeerScopeSchema>
export const PeerOfferSchema = z.lazy(() => z.object({ id: z.uuid(), signature: TrustSig, scope: PeerScopeSchema, offer: z.string().min(1).max(16_384) }).strict())
export type PeerOffer = z.infer<typeof PeerOfferSchema>
/** Both descriptions carry one data channel. Both paired keys authenticate the descriptions. */
export function dataDescription(sdp: string): boolean {
  return sdp.match(/^m=/gm)?.length === 1 && /^m=application \d+ UDP\/DTLS\/SCTP webrtc-datachannel\r?$/m.test(sdp) &&
    sdp.match(/^a=fingerprint:/gim)?.length === 1 && /^a=fingerprint:sha-256 (?:[0-9a-f]{2}:){31}[0-9a-f]{2}\r?$/im.test(sdp) && !/^a=remote-candidates:/im.test(sdp)
}

const ipv4 = z.ipv4()

/** A device offers only UDP on a private address. Loopback is reserved for a local proof. */
export function candidateAddress(line: string): string | undefined {
  const [, , transport, , address, , marker, kind] = line.split(" ")
  if (!address || kind !== "host" || marker !== "typ" || transport?.toLowerCase() !== "udp" || !ipv4.safeParse(address).success) return
  if (address === "127.0.0.1" || /^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/.test(address)) return address
}

export const PeerAnswerSchema = z.lazy(() => z.object({ signature: TrustSig, answer: z.string().min(1).max(32_768).refine(dataDescription) }))

const argument = z.lazy(() => z.object({ kind: z.literal("value"), value: z.string() }))
const state = z.lazy(() => z.object({ args: z.tuple([argument]) }))
const history = z.lazy(() => z.object({ args: z.tuple([argument, z.object({
  kind: z.literal("value"),
  // A path can name a Fin in another placement. The gateway checks those reads separately.
  value: z.object({ kind: z.enum(["snapshot", "earlier"]), via: z.never().optional() }),
})]) }))

/** Check the call on both sides. Never treat the client's repeatable bit as a read permission. */
export function peerReads(scope: PeerScope, operation: Operation): boolean {
  if (operation.target.kind !== "runtime" || operation.target.runtimeId !== scope.runtimeId ||
      operation.actor.kind !== "client" || operation.actor.client !== "web" ||
      (operation.op !== "host.live-read" && operation.op !== "host.live-state")) return false
  try {
    const read = (operation.op === "host.live-state" ? state : history).safeParse(operation.input.decode())
    return read.success && read.data.args[0].value === scope.conversation
  } catch {
    return false
  }
}
