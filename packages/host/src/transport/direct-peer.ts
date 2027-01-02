import type { ReaderApprovals } from "./reader-approvals.js"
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

/** Provided by a desktop build with a native data channel implementation. No renderer bridge or media APIs. */
export interface DesktopReader {
  readers: ReaderApprovals
  RTCPeerConnection: new (options: { iceServers: never[]; iceCandidatePoolSize: 0 }) => DevicePeer
}

export function desktopPeer({ readers, RTCPeerConnection }: DesktopReader, addresses: () => string[]): PeerAuthority {
  return { readers, addresses, create: () => new RTCPeerConnection({ iceServers: [], iceCandidatePoolSize: 0 }) }
}

export interface PeerAuthority {
  /** Only an explicitly paired reader with a current grant for this exact placement may signal. */
  readers: ReaderApprovals
  create(): DevicePeer
  /** A device discloses only the addresses on which it already offers direct routes. */
  addresses(): string[]
}

export type PeerGrant = { scope: PeerScope; expiresAt: number; current(): boolean }

/** The browser initiates ICE. Never ask a device to dial addresses supplied by the caller. */
export async function answerPeer(authority: PeerAuthority, account: string, device: string, request: PeerOffer, sessionExpiry: number,
  current: () => boolean, pending: Map<PeerSocket, string>, accept: (socket: PeerSocket, grant: PeerGrant) => boolean) {
  const received = PeerOfferSchema.safeParse(request)
  if (!received.success) return null
  const { scope, offer } = received.data
  if (/^a=candidate:/im.test(offer) || !dataDescription(offer)) return null
  const allowed = await authority.readers.take(account, device, received.data)
  if (!allowed || !Number.isFinite(allowed.expiresAt)) return null
  const expiresAt = Math.min(Date.now() + 60_000, sessionExpiry, allowed.expiresAt)
  const grant = { scope, expiresAt, current: () => !allowed.revoked.aborted && Date.now() < expiresAt && current() && allowed.current() }
  if (!grant.current() || pending.size >= 4) return null
  if (!authority.addresses().length) return null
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
  let authenticated = false
  socket.addEventListener("open", () => {
    if (!authenticated || !pending.has(socket) || !grant.current() || !accept(socket, grant)) return socket.close()
    finished()
  })
  try {
    await peer.setRemoteDescription({ type: "offer", sdp: offer })
    if (!grant.current() || !pending.has(socket)) {
      socket.close()
      return null
    }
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
    if (answer && dataDescription(answer) && /^a=candidate:/m.test(answer) && grant.current() && pending.has(socket)) {
      const response = await allowed.answer(answer)
      if (grant.current() && pending.has(socket)) {
        authenticated = true
        return response
      }
    }
  } catch {
    // Session descriptions include ephemeral credentials. Never log a parser exception.
  }
  socket.close()
  return null
}
