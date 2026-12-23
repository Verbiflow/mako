import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createServer, request } from "node:http"
import { randomUUID } from "node:crypto"
import { brotliCompressSync } from "node:zlib"
import { z } from "zod"
import { startWebHost } from "@mako/host/transport/server"
import { invokeRuntime, jsonBody, runtimeRequest } from "@mako/host/transport/connection"
import { RuntimeDisconnectedError } from "@mako/host/contracts/host-connection"
import type { RuntimeTransfer } from "@mako/host/transport/response"

const root = await mkdtemp(join(tmpdir(), "mako-runtime-response-"))
// Windows has no Unix sockets in Node: each server there listens on a named pipe of its own.
const endpoint = (name: string) => process.platform === "win32" ? `\\\\.\\pipe\\mako-runtime-response-${randomUUID()}-${name}` : join(root, name)
const socket = endpoint("host.sock")
const payload = {
  image: "0123456789-東京-🐟 ".repeat(10_000),
  empty: "",
  no: false,
  zero: 0,
  absent: null,
}
// Every build of the host has sent this body for this value, and every client reads it.
const encoded = JSON.stringify({ ok: true, value: payload })
const host = await startWebHost(
  socket,
  async () => JSON.stringify(payload),
  async () => new Response("")
)
async function raw(
  accept: string | undefined,
  channel = "mako:boot"
) {
  return new Promise<{ encoding?: string; bytes: Buffer }>(
    (resolve, reject) => {
      const req = request(
        {
          socketPath: socket,
          path: "/rpc",
          method: "POST",
          headers: accept ? { "accept-encoding": accept } : {},
        },
        (response) => {
          const chunks: Buffer[] = []
          response.on("data", (chunk) => chunks.push(chunk))
          response.on("error", reject)
          response.on("end", () =>
            resolve({
              encoding: response.headers["content-encoding"],
              bytes: Buffer.concat(chunks),
            })
          )
        }
      )
      req.on("error", reject)
      req.end(JSON.stringify({ channel, args: [] }))
    }
  )
}
try {
  const compressed = { bytes: brotliCompressSync(Buffer.from(encoded)) }
  for (const accept of [undefined, "identity", "br", "br;q=0"]) {
    const value = await raw(accept)
    assert.equal(value.encoding, undefined)
    assert.equal(value.bytes.toString(), encoded, "Ordinary RPC replies retain exact JSON values")
  }
  const transfers: RuntimeTransfer[] = []
  assert.deepEqual(
    await invokeRuntime(socket, randomUUID(), "mako:boot", [], 1, {
      onTransfer: (value) => transfers.push(value),
    }),
    payload
  )
  assert.equal(transfers[0]!.decodedBytes, Buffer.byteLength(encoded))
  assert.equal(transfers[0]!.wireBytes, Buffer.byteLength(encoded))
  assert.deepEqual(
    await invokeRuntime(socket, randomUUID(), "mako:boot", [], 1, {
      onTransfer: () => {
        throw new Error("observer failed")
      },
    }),
    payload,
    "Telemetry cannot alter a successful read"
  )

  const corruptSocket = endpoint("corrupt.sock")
  const bomb = brotliCompressSync(Buffer.alloc(33 * 1024 * 1024, 65))
  let replies = 0
  const bad = createServer((req, response) => {
    replies++
    const mode = req.headers["x-mako-window"]
    response.writeHead(200, {
      "content-encoding": mode === "unsupported" ? "gzip" : ["valid", "bomb"].includes(String(mode)) ? "br" : "identity",
    })
    response.end(
      mode === "oversized" ? Buffer.alloc(33 * 1024 * 1024, 65) : mode === "bomb"
        ? bomb
        : mode === "valid" ? compressed.bytes : mode === "truncated"
          ? Buffer.from(encoded.slice(0, -1))
          : Buffer.from("bad pixels")
    )
  })
  await new Promise<void>((resolve) => bad.listen(corruptSocket, resolve))
  try {
    for (const mode of ["valid", "malformed", "truncated", "bomb", "unsupported", "oversized"]) {
      await assert.rejects(
        runtimeRequest({
          socket: corruptSocket,
          path: "/rpc",
          client: mode,
          read: jsonBody(z.json()),
        }),
        (error) =>
          error instanceof RuntimeDisconnectedError && error.unconfirmed
      )
    }
    assert.equal(replies, 6, "Invalid accepted responses are never retried")
  } finally {
    bad.close()
    bad.closeAllConnections()
  }
  // A host hears that an answer has left it only once its last byte has: a reader that stops reading holds it back.
  const answeredSocket = endpoint("answered.sock")
  const answered: string[] = []
  const big = JSON.stringify("desk ".repeat(2_000_000))
  const answering = await startWebHost(
    answeredSocket,
    async (channel) => {
      if (channel === "mako:refused") throw new Error("refused")
      return big
    },
    async () => new Response(""),
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    (channel) => answered.push(channel)
  )
  try {
    const read = new Promise<number>((resolve, reject) => {
      const req = request({ socketPath: answeredSocket, path: "/rpc", method: "POST" }, (response) => {
        response.pause()
        setTimeout(() => {
          assert.deepEqual(answered, [], "An answer still waiting for its reader hasn't left the host")
          let bytes = 0
          response.on("data", (chunk: Buffer) => { bytes += chunk.length })
          response.on("end", () => resolve(bytes))
          response.on("error", reject)
          response.resume()
        }, 300)
      })
      req.on("error", reject)
      req.end(JSON.stringify({ channel: "mako:boot", args: [] }))
    })
    assert.ok((await read) > big.length)
    const deadline = Date.now() + 3_000
    while (answered.length === 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10))
    assert.deepEqual(answered, ["mako:boot"])
    await assert.rejects(invokeRuntime(answeredSocket, randomUUID(), "mako:refused", [], 1), /refused/)
    assert.deepEqual(answered, ["mako:boot"], "A refused call has no answer to have left")
  } finally {
    answering.close()
  }
  console.log(
    "Runtime replies: exact ordinary JSON, unnegotiated compression refusal, byte diagnostics, malformed/truncated refusal, no replay, and answers heard as they leave the host passed"
  )
} finally {
  host.close()
  await rm(root, { recursive: true, force: true })
}
