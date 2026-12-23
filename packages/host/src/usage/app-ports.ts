import { z } from "zod"
import { decodeRuntimeValue } from "../contracts/runtime-value.js"
import type { SharedPort } from "../contracts/thread-app.js"
import type { HostInvoke } from "../transport/index.js"

/** What `mako:shared-ports` answers, as far as a port request needs it. */
const SharedPortsSchema = z.array(z.object({ port: z.number().int() }).loose()) satisfies z.ZodType<Array<Pick<SharedPort, "port">>>

/**
 * The ports this host's Threads share with the person's other devices now: each running app's processes', each server an
 * agent left running, and each port an agent's process listens on. A phone's preview and another device's port tunnel
 * reach these and nothing else. It's this host reading its own list, so it calls as itself: a `gateway:` client is
 * another device, which may not read it.
 */
export async function appPorts(invoke: (channel: string, args: unknown[], client: string, history: boolean) => ReturnType<HostInvoke>): Promise<ReadonlySet<number>> {
  const shared = SharedPortsSchema.parse(decodeRuntimeValue(await invoke("mako:shared-ports", [], "host:ports", false)))
  return new Set(shared.map((each) => each.port))
}
