import type { ClientSessionOverSockets, Operation } from "@mako/protocol"
import { hostLog, hostWarn } from "../base/host-log.js"
import { LogFold } from "../base/log-fold.js"
import type { GatewayCallLog } from "../contracts/gateway-host-calls.js"

/** One per session or serving link. Neither a peer nor a request ID is a bucket. */
export class OperationLog implements GatewayCallLog {
  readonly #fold = new LogFold()
  readonly #scope: string
  readonly #trace: boolean
  #gateway?: WeakSet<Operation>

  constructor(scope: string, trace = process.env.MAKO_GATEWAY_TRACE === "1") {
    this.#scope = scope
    this.#trace = trace
  }

  /** A sticky retry or a large call can go through the gateway while a direct route is up.
   * The router chooses synchronously. Observe that dispatch without keeping any operation alive. */
  gateway(sockets: ClientSessionOverSockets): ClientSessionOverSockets {
    const sent = this.#gateway ??= new WeakSet<Operation>()
    return {
      ...sockets,
      call(operation, signal, timing) {
        sent.add(operation)
        return sockets.call(operation, signal, timing)
      },
    }
  }

  route(operation: Operation) {
    return !this.#gateway || this.#gateway.has(operation) ? "gateway" : "direct"
  }

  info(message: string, fields: Record<string, string | number>) {
    this.#write(hostLog, message, fields)
  }

  warn(message: string, fields: Record<string, string | number>) {
    this.#write(hostWarn, message, fields)
  }

  #write(write: typeof hostLog, message: string, fields: Record<string, string | number>) {
    const { op, stage, route, outcome, reason, target, delivery, passive, elapsedMs, attempt } = fields
    const slow = Number(elapsedMs) >= 1_000
    const retry = Number(attempt) > 1
    const key = [op, stage, route, outcome, reason, target, delivery, passive, slow, retry].join("/")
    const said = this.#trace ? { repeats: 0 } : this.#fold.say(key)
    if (said) write(this.#scope, message, said.repeats ? { ...fields, repeats: said.repeats } : fields)
  }
}
