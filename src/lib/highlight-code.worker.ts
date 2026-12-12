import { z } from "zod"
import { blockTokenizer } from "./highlight-code"
import type { HighlightReply } from "./highlight-client"

const input = z.string()

globalThis.addEventListener("message", (event: MessageEvent<unknown>) => {
  const port = event.ports[0]
  if (!port) return
  const language = input.safeParse(event.data)
  if (!language.success) return port.close()
  const tokenize = blockTokenizer(language.data)
  // A port belongs to one block. Its client waits for each reply before sending the next suffix.
  port.onmessage = async (request: MessageEvent<unknown>) => {
    const source = input.safeParse(request.data)
    if (!source.success) return port.close()
    let reply: HighlightReply
    try {
      reply = { ok: true, lines: await tokenize(source.data) }
    } catch {
      reply = { ok: false }
    }
    port.postMessage(reply)
  }
})
