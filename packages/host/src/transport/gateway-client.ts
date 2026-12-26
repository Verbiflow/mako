import type { ClientSession } from "@mako/protocol"
import { gatewayHostCalls as callsThroughGateway, type GatewayHostCalls, type GatewayHostCallsOptions } from "../contracts/gateway-host-calls.js"
import { z } from "zod"
import { LiveHistoryReadSchema } from "../contracts/live-history.js"
import { hostCorrelation } from "../base/host-client.js"
import { OperationLog } from "./operation-log.js"
import { askPacked, type HistoryBases, historyKey, openPacked } from "./history-packing.js"

const HistoryCallSchema = z.lazy(() => z.tuple([z.string(), LiveHistoryReadSchema]))

export type { GatewayHostCalls, GatewayHostCallsOptions }

/**
 * A forward keeps its caller's correlation. Every operation still has its own ID. On a session that keeps history
 * bases (an account's), a history read asks for its answer packed (`history-packing.ts`) and hands its caller the
 * plain answer, whichever the owner sent.
 */
export function gatewayHostCalls(session: ClientSession & { operationLog?: OperationLog; historyBases?: HistoryBases }, options: GatewayHostCallsOptions): GatewayHostCalls {
  const calls = callsThroughGateway(session, {
    log: session.operationLog ?? new OperationLog("gateway-client", options.trace),
    ...options,
  })
  const reader = "runtimeId" in options ? options.runtimeId : `thread:${options.threadId}`
  return {
    call: (channel, args, inherited = hostCorrelation(), operationId) => {
      const bases = session.historyBases
      const read = bases && channel === "mako:live-read" ? HistoryCallSchema.safeParse(args) : undefined
      if (!bases || !read?.success) return calls.call(channel, args, inherited, operationId)
      const [conversation, input] = read.data
      const asked = askPacked(input, historyKey(reader, conversation, input), bases)
      const send = calls.call(channel, [conversation, asked.input], inherited)
      return async (attempt, signal) => openPacked(asked, await send(attempt, signal), bases)
    },
  }
}
