import type { MethodTable } from "../base/methods.js"
import { GATEWAY_CLIENT, hostClient, hostSocketCall } from "../base/host-client.js"
import type { CheckoutPreview, CheckoutReceipt, DonePreview, DoneReceipt } from "../contracts/done-preview.js"
import { ThreadIdSchema } from "../contracts/thread-identity.js"
import type { DoneRetirement } from "./done-retirement.js"

/** Only a local window with an active event stream can make this one-time choice. */
export function declareDoneMethods(methods: MethodTable, done: DoneRetirement | undefined, windowStream?: (client: string) => string | undefined) {
  function local() {
    const socket = hostSocketCall(), client = hostClient()
    const stream = windowStream?.(client)
    if (!socket || socket.sessionProof !== undefined || client.startsWith(GATEWAY_CLIENT) || !stream)
      throw new Error("Only a window on this computer can review cleanup.")
    if (!done) throw new Error("Cleanup is unavailable on this device.")
    return { service: done, stream }
  }
  methods.handle("mako:done-checkout-preview", async (thread: string): Promise<CheckoutPreview> => {
    const { service, stream } = local()
    return service.previewCheckout(ThreadIdSchema.parse(thread), stream)
  })
  methods.handle("mako:done-checkout-approve", async (thread: string, generation: string): Promise<CheckoutReceipt> => {
    const { service, stream } = local()
    return service.approveCheckout(ThreadIdSchema.parse(thread), stream, generation)
  })
  methods.handle("mako:done-scratch-approve", async (thread: string, generation: string): Promise<DoneReceipt> => {
    const { service } = local()
    return service.approveScratch(ThreadIdSchema.parse(thread), generation)
  })
  methods.handle("mako:done-preview", async (threads: string[]): Promise<DonePreview[]> => {
    if (!done || threads.length > 50) throw new Error("Select up to 50 Threads on this device.")
    return done.preview(threads.map(thread => ThreadIdSchema.parse(thread)))
  })
}
