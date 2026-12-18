import type { ClientSession } from "@mako/protocol"
import { gatewayHostCalls as callsThroughGateway, type GatewayHostCalls, type GatewayHostCallsOptions } from "../contracts/gateway-host-calls.js"
import { hostCorrelation } from "../base/host-client.js"
import { OperationLog } from "./operation-log.js"

export type { GatewayHostCalls, GatewayHostCallsOptions }

/** A forward keeps its caller's correlation. Every operation still has its own ID. */
export function gatewayHostCalls(session: ClientSession & { operationLog?: OperationLog }, options: GatewayHostCallsOptions): GatewayHostCalls {
  const calls = callsThroughGateway(session, {
    log: session.operationLog ?? new OperationLog("gateway-client", options.trace),
    ...options,
  })
  return { call: (channel, args, inherited = hostCorrelation()) => calls.call(channel, args, inherited) }
}
