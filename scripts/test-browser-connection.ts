import assert from "node:assert/strict"
import { z } from "zod"
import { WebSocketServer } from "ws"
import { BrowserConnection, type BrowserStall } from "../packages/control-runtime/src/browser-connection.js"
import { BrowserFault } from "../packages/control-runtime/src/contracts/browser-control.js"
const server = new WebSocketServer({ host: "127.0.0.1", port: 0 })
await new Promise<void>((resolve) => server.once("listening", resolve))
let calls = 0
const diagnoses: { sentAt: number; method: string; sessionId?: string }[] = []
let answersDiagnosis = true
server.on("connection", (socket) => socket.on("message", (data) => {
  const { id, method, params, sessionId } = JSON.parse(data.toString())
  if (method === "Accessibility.getFullAXTree") {
    socket.send(`{"id":${id},"result":{"nodes":[{"value":1e400}]}}`)
    socket.send(`{"id":${id},"result":{"nodes":[{"nodeId":"7","__proto__":{"name":"wrong"},"meta":[true,null,0]}]}}`)
    return
  }
  calls++
  if (method === "Mako.stallDiagnosis") {
    diagnoses.push({ ...params, sessionId })
    if (answersDiagnosis) socket.send(JSON.stringify({ id, result: { restarted: false, lastEventMsAgo: 29_000, tabExists: true } }))
    return
  }
  if (method === "Runtime.evaluate" || method === "Page.navigate") return
  socket.send(JSON.stringify({ id, error: { code: -32000,
    message: method === "Input.insertText" ? "Detached while handling command." : "Invalid parameters" } }))
}))
const address = z.object({ port: z.number() }).parse(server.address())
const connection = await BrowserConnection.connect(`ws://127.0.0.1:${address.port}`, AbortSignal.timeout(1000))
try {
  for (const [method, outcome] of [["Input.insertText", "unknown"], ["DOM.resolveNode", "rejected"]]) {
    await assert.rejects(connection.send(method!, {}, AbortSignal.timeout(1000)),
      (error: Error) => error instanceof BrowserFault && error.detail.outcome === outcome)
  }
  assert.equal(calls, 2, "uncertain input is never replayed")
  assert.deepEqual(await connection.send("Accessibility.getFullAXTree", {}, AbortSignal.timeout(1000)),
    { nodes: [{ nodeId: "7", meta: [true, null, 0] }] },
    "An overflowing number invalidates a frame and prototype keys are still omitted from nested objects")
  await assert.rejects(connection.send("Runtime.evaluate", {}, AbortSignal.timeout(20)),
    (error: Error) => error instanceof BrowserFault && error.detail.code === "cancelled" && error.detail.message.includes("Runtime.evaluate"),
    "a request never answered says which it was")
  assert.equal(diagnoses.length, 0, "a connection nobody listens on for stalls asks nothing")

  // A command whose time ran out is asked about once, of the extension, and said with its answer; a cancel isn't.
  const stalls: BrowserStall[] = []
  let heard: () => void = () => {}
  connection.onStall((stall) => {
    stalls.push(stall)
    heard()
  })
  const told = new Promise<void>((resolve) => { heard = resolve })
  await assert.rejects(connection.send("Page.navigate", { url: "http://127.0.0.1/" }, AbortSignal.timeout(20), "session-1"))
  await told
  assert.deepEqual(diagnoses.map(({ method, sessionId }) => ({ method, sessionId })), [{ method: "Page.navigate", sessionId: "session-1" }])
  assert.equal(stalls.length, 1)
  assert.equal(stalls[0]!.method, "Page.navigate")
  assert.ok("answer" in stalls[0]! && stalls[0].answer.lastEventMsAgo === 29_000 && stalls[0].answer.tabExists === true && !stalls[0].answer.restarted)
  const cancel = new AbortController()
  const cancelled = connection.send("Page.navigate", { url: "http://127.0.0.1/" }, cancel.signal)
  cancel.abort()
  await assert.rejects(cancelled)
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(diagnoses.length, 1, "the person's cancel is no stall")

  // An extension that doesn't answer the diagnosis either: said as unanswered, and the diagnosis isn't diagnosed.
  answersDiagnosis = false
  const unanswered = new Promise<void>((resolve) => { heard = resolve })
  await assert.rejects(connection.send("Page.navigate", { url: "http://127.0.0.1/" }, AbortSignal.timeout(20), "session-1"))
  await unanswered
  assert.equal(diagnoses.length, 2)
  assert.ok("unanswered" in stalls[1]! && /Mako\.stallDiagnosis/.test(stalls[1].unanswered), JSON.stringify(stalls[1]))
  console.log("Browser connection: in-flight detach is uncertain, explicit rejection remains rejected, no replay, an unanswered request is named, and why it got no answer is asked once")
} finally {
  connection.close()
  await new Promise<void>((resolve) => server.close(() => resolve()))
}
