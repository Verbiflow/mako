export { ReaderApprovals } from "./reader-approvals.js"
/**
 * How a host is reached: the socket it serves and the method table every
 * domain declares on, and the other end of the same wire, which a host uses
 * to start, find and call another. A client outside the host imports the
 * file it needs, so a desktop loads the wire's client end without the server.
 */
export { HostMethods, type HostMethodsOptions, type RoutedCall } from "./methods.js"
export { startWebHost, type HostInvoke } from "./server.js"
export { CarriedOperations, gatewayCompactLine, gatewayEventLine, historyChangedNotice, hostOperationHandler, liveLines, serveHostThroughGateway, writtenFor, type GatewayHostOptions, type LiveLines } from "./gateway.js"
export { PortRelay } from "./port-relay.js"
export { TunnelMux, loopbackOpener, type TunnelOpener, type TunnelReadings } from "./port-tunnel.js"
export { DirectServer, DirectWatchers, type DirectSink, type DirectSource, type DirectReadings } from "./direct-server.js"
export { KeptUpdates, keptAsSent, servedFor, DIRECT_KEPT, GATEWAY_KEPT, type KeptBound, type KeptReadings, type KeptUpdate, type NumberFloor, type ServedUpdate } from "./kept-updates.js"
export { DirectRoutesHost, ConnectionKeys, localNetworkAddresses, NOT_LOCAL_NETWORK, privateIPv4, serveHolder, tailnetName, tailscaleCli, DIRECT_TAILNET_PORT, type DirectRoutesHostOptions, type TailscaleRun } from "./direct-network.js"
export { makeDirectCertificate, certificateFingerprint } from "./direct-cert.js"
export { SshRelay } from "./ssh-relay.js"
export { gatewayHostCalls, type GatewayHostCallsOptions } from "./gateway-client.js"
export { HistoryBases, historyKey, packHistoryChunk, unpackedRead, OWNER_BASES_PER_KEY } from "./history-packing.js"
export { invokeRuntime, invokeRuntimeEncoded, jsonBody, probeRuntime, runtimeFile, runtimeInfo, runtimeRequest, settleRuntime, subscribeRuntime } from "./connection.js"
export { drawHostPipe, isPublishedHostPipe, publishHostPipe, publishedHostPipe, retractHostPipe, runtimeIdentity, windowsRuntimeDirectory } from "./pipe.js"
export { AGENT_VIEWS_CLIENT, appDataFolder, clientRoot, ensureRuntime, runtimeDataRoot, runtimeLocation } from "./service.js"
export { SocketPeers, peerMatters, peerRefusal, AGENT_DOORS, lineageOf, type PeerAgent, type SocketPeer } from "./socket-peer.js"
export { OperationLog } from "./operation-log.js"
export { RouteCounts, routeCountsPath } from "./route-counts.js"
