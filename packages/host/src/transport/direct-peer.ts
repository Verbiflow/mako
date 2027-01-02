import { DIRECT_FRAME_BYTES, PeerSocket, type OrderedChannel } from "@mako/protocol/direct-routes"
import { candidateAddress, dataDescription, PeerOfferSchema, type PeerOffer, type PeerScope } from "../contracts/direct-peer.js"

/** The subset of WebRTC needed by a device. No STUN, TURN, audio or video. */
export interface DevicePeer {
  createDataChannel(name: string, options: { negotiated: true; id: number }): OrderedChannel
  setRemoteDescription(description: { type: "offer"; sdp: string }): Promise<void>
  createAnswer(): Promise<{ type: "answer"; sdp: string }>
  setLocalDescription(description: { type: "answer"; sdp: string }): Promise<void>
  readonly localDescription: { sdp: string } | null
  readonly iceGatheringState: string
  readonly connectionState: string
  addEventListener(event: "icegatheringstatechange" | "connectionstatechange", changed: () => void): void
  close(): void
}

export interface PeerAuthority {
  /** Only an explicitly paired reader with a current grant for this exact placement may signal. */
  grant(account: string, device: string, scope: PeerScope): PeerPermission | undefined
  create(): DevicePeer
  /** A device discloses only the addresses on which it already offers direct routes. */
  addresses(): string[]
}

export interface PeerPermission {
  /** Bounded by the authorization of this browser session. A renewal requires fresh signaling. */
  expiresAt: number
  revoked: AbortSignal
  current(): boolean
}

export type PeerGrant = { scope: PeerScope; expiresAt: number; current(): boolean }

/** The browser initiates ICE. Never ask a device to dial addresses supplied by the caller. */
export async function answerPeer(authority: PeerAuthority, account: string, device: string, request: PeerOffer, sessionExpiry: number,
  current: () => boolean, pending: Map<PeerSocket, string>, accept: (socket: PeerSocket, grant: PeerGrant) => boolean) {
  const received = PeerOfferSchema.safeParse(request)
  if (!received.success) return null
  const { scope, offer } = received.data
  if (/^a=candidate:/im.test(offer) || !dataDescription(offer)) return null
  const allowed = authority.grant(account, device, scope)
  if (!allowed || !Number.isFinite(allowed.expiresAt)) return null
  const expiresAt = Math.min(Date.now() + 60_000, sessionExpiry, allowed.expiresAt)
  const grant = { scope, expiresAt, current: () => !allowed.revoked.aborted && Date.now() < expiresAt && current() && allowed.current() }
  if (!grant.current()) return null
  const peer = authority.create()
  let channel: OrderedChannel
  try {
    channel = peer.createDataChannel("mako.v1", { negotiated: true, id: 0 })
  } catch {
    peer.close()
    return null
  }
  const socket = new PeerSocket(channel, () => peer.close(), DIRECT_FRAME_BYTES)
  pending.set(socket, device)
  const revoke = () => socket.close()
  allowed.revoked.addEventListener("abort", revoke, { once: true })
  socket.addEventListener("close", () => allowed.revoked.removeEventListener("abort", revoke))
  const deadline = setTimeout(() => socket.close(), Math.min(10_000, expiresAt - Date.now()))
  deadline.unref()
  const finished = () => {
    clearTimeout(deadline)
    pending.delete(socket)
  }
  socket.addEventListener("close", finished)
  peer.addEventListener("connectionstatechange", () => {
    if (["closed", "failed", "disconnected"].includes(peer.connectionState)) socket.close()
  })
  socket.addEventListener("open", () => {
    if (!pending.has(socket) || !grant.current() || !accept(socket, grant)) return socket.close()
    finished()
  })
  try {
    await peer.setRemoteDescription({ type: "offer", sdp: offer })
    await peer.setLocalDescription(await peer.createAnswer())
    if (peer.iceGatheringState !== "complete") await new Promise<void>((resolve) => {
      const check = () => {
        if (peer.iceGatheringState === "complete" || socket.readyState === 3) resolve()
      }
      peer.addEventListener("icegatheringstatechange", check)
      socket.addEventListener("close", resolve)
      check()
    })
    const addresses = new Set(authority.addresses())
    const answer = peer.localDescription?.sdp.split("\r\n").filter((line) => {
      if (!line.startsWith("a=candidate:")) return true
      const address = candidateAddress(line)
      return address !== undefined && addresses.has(address)
    }).map(line => line.startsWith("c=") ? "c=IN IP4 0.0.0.0" : line).join("\r\n")
    if (answer && /^a=candidate:/m.test(answer) && grant.current() && pending.has(socket)) return { answer }
  } catch {
    // Session descriptions include ephemeral credentials. Never log a parser exception.
  }
  socket.close()
  return null
}
