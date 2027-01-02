import { PeerSocket } from "@mako/protocol/direct-routes"
import { candidateAddress, PeerAnswerSchema, type PeerScope } from "@mako/host/contracts/direct-peer"
import type { Gateway } from "./gateway"

/** Only the authenticated gateway exchanges descriptions. The browser needs no LAN certificate exception. */
export async function openPeer(gateway: Gateway, scope: PeerScope, signal: AbortSignal) {
  signal.throwIfAborted()
  const peer = new RTCPeerConnection({ iceServers: [] })
  const channel = peer.createDataChannel("mako.v1", { negotiated: true, id: 0 })
  channel.binaryType = "arraybuffer"
  const socket = new PeerSocket(channel, () => peer.close(), 8 * 1024 * 1024)
  const close = () => socket.close()
  signal.addEventListener("abort", close, { once: true })
  peer.addEventListener("connectionstatechange", () => {
    if (["closed", "disconnected", "failed"].includes(peer.connectionState)) close()
  })
  try {
    const offer = await peer.createOffer()
    await peer.setLocalDescription(offer)
    signal.throwIfAborted()
    const signedIn = await gateway.connection()
    const value = await gateway.rest("POST", `/v1/runtimes/${encodeURIComponent(scope.runtimeId)}/direct-peer`, { scope, offer: offer.sdp }, {
      authorize: (account, device) => !signal.aborted && account === signedIn.account.id && device === signedIn.deviceId,
    })
    const { answer } = PeerAnswerSchema.parse(value)
    const candidates = answer.split(/\r?\n/).filter(line => /^a=candidate:/i.test(line))
    const local = location.hostname === "localhost" || location.hostname.endsWith(".localhost") || location.hostname === "127.0.0.1"
    if (!candidates.length || candidates.some(line => {
      const address = candidateAddress(line)
      return !address || (address === "127.0.0.1" && !local)
    })) throw new Error("No local address")
    signal.throwIfAborted()
    await peer.setRemoteDescription({ type: "answer", sdp: answer })
    signal.throwIfAborted()
    return socket
  } catch {
    close()
    throw new Error("No direct reader")
  } finally {
    signal.removeEventListener("abort", close)
  }
}
