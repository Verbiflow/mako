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

/** The native provider owns a single interface-bound UDP transport, including its route changes.
 * No wildcard socket, candidate pool, discovery server or fallback transport is admissible here.
 * It must revoke the binding before the path can change, including a change retaining the same IP. */
export interface DesktopReader {
  readonly address: string
  readonly lost: AbortSignal
  readonly createBound: (this: void) => DevicePeer | undefined
}

export interface PeerAuthority extends DesktopReader {
  readonly readers: ReaderApprovals
  listening(): boolean
}

export type PeerGrant = { scope: PeerScope; expiresAt: number; current(): boolean }

/** The browser initiates ICE. Never ask a device to dial addresses supplied by the caller. */
export async function answerPeer(authority: PeerAuthority, account: string, device: string, request: PeerOffer, sessionExpiry: number,
  current: () => boolean, pending: Map<PeerSocket, string>, accept: (socket: PeerSocket, grant: PeerGrant) => boolean) {
  const received = PeerOfferSchema.safeParse(request)
  if (!received.success) return null
  const { scope, offer } = received.data
  if (/^a=candidate:/im.test(offer) || !dataDescription(offer)) return null
  const { address, lost } = authority
  const allowed = await authority.readers.take(account, device, received.data)
  if (!allowed || !Number.isFinite(allowed.expiresAt)) return null
  const expiresAt = Math.min(Date.now() + 60_000, sessionExpiry, allowed.expiresAt)
  const grant = { scope, expiresAt, current: () => !lost.aborted && authority.lost === lost && authority.address === address && authority.listening() && !allowed.revoked.aborted && Date.now() < expiresAt && current() && allowed.current() }
  if (!grant.current() || pending.size >= 4) return null
  const peer = authority.createBound()
  if (!peer) return null
  if (!grant.current()) {
    peer.close()
    return null
  }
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
  lost.addEventListener("abort", revoke, { once: true })
  socket.addEventListener("close", () => {
    lost.removeEventListener("abort", revoke)
    allowed.revoked.removeEventListener("abort", revoke)
  })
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
    if (!grant.current()) {
      socket.close()
      return null
    }
    await peer.setRemoteDescription({ type: "offer", sdp: offer })
    if (!grant.current() || !pending.has(socket)) {
      socket.close()
      return null
    }
    const local = await peer.createAnswer()
    if (!grant.current() || !pending.has(socket)) {
      socket.close()
      return null
    }
    await peer.setLocalDescription(local)
    if (peer.iceGatheringState !== "complete") await new Promise<void>((resolve) => {
      const check = () => {
        if (peer.iceGatheringState === "complete" || socket.readyState === 3) resolve()
      }
      peer.addEventListener("icegatheringstatechange", check)
      socket.addEventListener("close", resolve)
      check()
    })
    // An unexpected candidate means the provider did not confine gathering. Never sign a filtered subset.
    const answer = peer.localDescription?.sdp.replace(/^c=[^\r\n]*/gim, "c=IN IP4 0.0.0.0")
    const candidates = answer?.split(/\r?\n/).filter(line => /^a=candidate:/i.test(line))
    if (answer && dataDescription(answer) && candidates?.length && candidates.every(line => candidateAddress(line) === address) &&
        grant.current() && pending.has(socket)) {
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
