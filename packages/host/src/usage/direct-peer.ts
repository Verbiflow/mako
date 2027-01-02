import { hostClient } from "../base/host-client.js"
import type { MethodTable } from "../base/methods.js"
import type { PeerOffer } from "../contracts/direct-peer.js"
import type { DirectRoutesHost } from "../transport/index.js"

/** Only the gateway supplies the authenticated account, reader and deadline for a signaling request. */
export function declareDirectPeer(methods: MethodTable, connected: () => Pick<DirectRoutesHost, "offer"> | undefined): void {
  methods.handle("mako:direct-peer", (request: PeerOffer, reader: string, account: string, expiresAt: number) => {
    if (hostClient() !== "gateway:runtime:gateway:peer") return null
    return connected()?.offer(reader, request, account, expiresAt) ?? null
  })
}
