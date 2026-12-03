import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import type { ScriptedReply } from "./scripted-model.ts"

/** Gemini's `streamGenerateContent`, scripted, for agy: a title request is answered with text; the conversation's take steps. */
export async function scriptedGemini(reply: (body: string) => ScriptedReply) {
  const chunk = (parts: unknown[]) => "data: " + JSON.stringify({ candidates: [{ content: { role: "model", parts }, index: 0, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10, totalTokenCount: 110 } }) + "\r\n\r\n"
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on("data", (data: Buffer) => chunks.push(data))
    request.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8")
      response.writeHead(200, { "content-type": "text/event-stream" })
      if (!body.includes("functionDeclarations")) return void response.end(chunk([{ text: "A title" }]))
      const next = reply(body)
      const call = next.call && "arguments" in next.call ? { name: next.call.name, args: next.call.arguments } : undefined
      response.end(chunk([...next.text ? [{ text: next.text }] : [], ...call ? [{ functionCall: call }] : []]))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  // SAFETY: a server listening on a TCP port reports its address as an AddressInfo.
  const { port } = server.address() as AddressInfo
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()) }) }
}
