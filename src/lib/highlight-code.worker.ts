import { z } from "zod"
import { blockTokenizer } from "./highlight-code"
import type { HighlightReply } from "./highlight-client"

globalThis.addEventListener("message", (event: MessageEvent<unknown>) => {
  const port = event.ports[0]
  if (!port) return
  const language = z.string().safeParse(event.data)
  if (!language.success) return port.close()
  const tokenize = blockTokenizer(language.data)
  // A port belongs to one block. Its client waits for each reply before sending the next suffix.
  port.onmessage = async (request: MessageEvent<unknown>) => {
    if (typeof request.data !== "string") return port.close()
    let reply: HighlightReply
    try {
      reply = { ok: true, lines: await tokenize(request.data) }
    } catch {
      reply = { ok: false }
    }
    port.postMessage(reply)
  }
})
