import { PeerSocket } from "@mako/protocol/direct-routes"
import { candidateAddress, type PeerScope } from "@mako/host/contracts/direct-peer"
import { readerOffer, sameReaderScope, verifiedAnswer, type BrowserReader } from "@mako/host/contracts/reader-permission"
import type { Gateway } from "./gateway"

/** Only the authenticated gateway exchanges descriptions. The browser needs no LAN certificate exception. */
export async function openPeer(gateway: Pick<Gateway, "connection" | "rest">, scope: PeerScope, reader: BrowserReader, signal: AbortSignal) {
  signal.throwIfAborted()
  const active = () => !signal.aborted && !reader.revoked.aborted && Date.now() < reader.permission.expiresAt && sameReaderScope(scope, reader.permission.scope)
  if (!active()) throw new Error("Reader unavailable")
  const peer = new RTCPeerConnection({ iceServers: [], iceCandidatePoolSize: 0 })
  let channel: RTCDataChannel
  try {
    channel = peer.createDataChannel("mako.v1", { negotiated: true, id: 0 })
    channel.binaryType = "arraybuffer"
  } catch {
    peer.close()
    throw new Error("No direct reader")
  }
  const socket = new PeerSocket(channel, () => peer.close(), 8 * 1024 * 1024)
  const available = () => active() && socket.readyState !== 3
  const close = () => socket.close()
  signal.addEventListener("abort", close, { once: true })
  reader.revoked.addEventListener("abort", close, { once: true })
  const expiry = setTimeout(close, reader.permission.expiresAt - Date.now())
  socket.addEventListener("close", () => {
    clearTimeout(expiry)
    reader.revoked.removeEventListener("abort", close)
  })
  peer.addEventListener("connectionstatechange", () => {
    if (["closed", "disconnected", "failed"].includes(peer.connectionState)) close()
  })
  try {
    const offer = await peer.createOffer()
    if (!available()) throw new Error("Reader unavailable")
    const signedIn = await gateway.connection()
    const { account, reader: deviceId } = reader.permission
    if (!available() || !offer.sdp || signedIn.cloud !== reader.permission.env || signedIn.account.id !== account || signedIn.deviceId !== deviceId) throw new Error("Reader unavailable")
    const signed = await readerOffer(reader, offer.sdp)
    if (!available()) throw new Error("Reader unavailable")
    const value = await gateway.rest("POST", `/v1/runtimes/${encodeURIComponent(scope.runtimeId)}/direct-peer`, signed, {
      authorize: (account, device) => available() && account === signedIn.account.id && device === signedIn.deviceId,
    })
    const answer = await verifiedAnswer(reader, offer.sdp, value)
    if (!answer) throw new Error("Reader unavailable")
    const candidates = answer.split(/\r?\n/).filter(line => /^a=candidate:/i.test(line))
    const local = location.hostname === "localhost" || location.hostname.endsWith(".localhost") || location.hostname === "127.0.0.1"
    if (!candidates.length || candidates.some(line => {
      const address = candidateAddress(line)
      return !address || (address === "127.0.0.1" && !local)
    })) throw new Error("No local address")
    // Installing the local offer starts ICE gathering. Wait for the paired desktop to authenticate its answer.
    if (!available()) throw new Error("Reader unavailable")
    await peer.setLocalDescription(offer)
    if (!available()) throw new Error("Reader unavailable")
    await peer.setRemoteDescription({ type: "answer", sdp: answer })
    if (!available()) throw new Error("Reader unavailable")
    return socket
  } catch {
    close()
    throw new Error("No direct reader")
  } finally {
    signal.removeEventListener("abort", close)
  }
}
