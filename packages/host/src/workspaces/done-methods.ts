import type { MethodTable } from "../base/methods.js"
import { GATEWAY_CLIENT, hostClient, hostSocketCall } from "../base/host-client.js"
import type { DonePreview, DoneReceipt } from "../contracts/done-preview.js"
import { ThreadIdSchema } from "../contracts/thread-identity.js"
import type { DoneRetirement } from "./done-retirement.js"

export function localReview(windowStream?: (client: string) => string | undefined) {
  const socket = hostSocketCall(), client = hostClient()
  return Boolean(socket && socket.sessionProof === undefined && !client.startsWith(GATEWAY_CLIENT) && windowStream?.(client))
}

/** Only a local window with an active event stream can make this one-time choice. */
export function declareDoneMethods(methods: MethodTable, done: DoneRetirement | undefined, windowStream?: (client: string) => string | undefined) {
  methods.handle("mako:done-scratch-approve", async (thread: string, generation: string): Promise<DoneReceipt> => {
    if (!localReview(windowStream))
      throw new Error("Only a window on this computer can approve scratch cleanup.")
    if (!done) throw new Error("Scratch cleanup is unavailable on this device.")
    return done.approveScratch(ThreadIdSchema.parse(thread), generation)
  })
  methods.handle("mako:done-preview", async (threads: string[]): Promise<DonePreview[]> => {
    if (!done || threads.length > 50) throw new Error("Select up to 50 Threads on this device.")
    return done.preview(threads.map(thread => ThreadIdSchema.parse(thread)))
  })
}
