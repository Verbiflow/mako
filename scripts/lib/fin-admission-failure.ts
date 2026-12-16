import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { createServer } from "node:http"
import { json } from "node:stream/consumers"
import { mock } from "node:test"
import { z } from "zod"
import { memorySecrets } from "@mako/host/base/secrets"
import { memoryAccountEventCursors } from "@mako/host/usage/account-event-cursor"
import { CloudAccounts } from "@mako/host/usage/cloud-account"
import { CLOUD_FINS_PATH, CLOUD_FIN_START_PATH, CloudFinStartSchema, type CloudFinStatus } from "@mako/protocol/cloud-fins"

const ListeningSchema = z.object({ port: z.number() })
const RequestThread = CloudFinStartSchema.pick({ thread: true }).strip()

/** Let the actual account parse a refusal before losing the next in-flight response. */
export async function finAdmissionFailure(deviceId: string, limits: CloudFinStatus, failure: "timeout" | "disconnect" | "truncated") {
  const device = { id: deviceId, name: "Source", kind: "desktop", platform: "macOS", appVersion: "1", enrolledBy: "browser", createdAt: "", lastSeenAt: "" }
  const account = { id: "fixture", name: "Test", email: "test@example.com", image: null, entitlements: [] }
  const denied = Promise.withResolvers<void>()
  const deadline = new AbortController()
  let first: string | undefined
  let refused: string | undefined
  const requests: string[] = []
  const server = createServer(async (request, reply) => {
    if (request.url === "/v1/devices/token") {
      request.resume()
      reply.end(JSON.stringify({ account, device, connection: { token: randomUUID(), expiresAt: Date.now() + 60_000 } }))
      return
    }
    requests.push(request.url ?? "")
    // The two sockets can arrive in either order. Refuse the first call the source dispatched.
    if (RequestThread.parse(await json(request)).thread === first) {
      reply.end(JSON.stringify(request.url === CLOUD_FIN_START_PATH
        ? { ok: false, reason: "closed", detail: "Refused." } : { ok: false, reason: "slots", limits }))
      return
    }
    await denied.promise
    await new Promise(resolve => setImmediate(resolve))
    if (failure === "timeout") deadline.abort(new DOMException("Deadline", "TimeoutError"))
    else if (failure === "disconnect") reply.destroy()
    else reply.end('{"ok":true,')
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = ListeningSchema.parse(server.address())
  const url = `http://127.0.0.1:${address.port}`
  const secrets = memorySecrets()
  const secretName = randomUUID()
  await secrets.write("mako-sign-in", secretName, JSON.stringify({ version: 1, cloud: url, credential: randomUUID(), device, account }))
  const cloud = new CloudAccounts({
    url, fixture: true, secrets, secretName, eventCursors: memoryAccountEventCursors(), links: false,
    device: async () => device, openExternal: async () => assert.fail(), onChange: () => {},
  })
  await cloud.ready()
  await cloud.optionalConnectionToken()
  const timeout = failure === "timeout" ? mock.method(AbortSignal, "timeout", () => deadline.signal) : undefined
  return {
    async race<T extends { ok: boolean }>(thread: string, call: Promise<T>) {
      first ??= thread
      try {
        const result = await call
        if (!result.ok) refused = thread
        return result
      } finally {
        denied.resolve()
      }
    },
    cloud,
    async close(reserve: boolean) {
      timeout?.mock.restore()
      server.closeAllConnections()
      server.close()
      await cloud.close()
      const route = reserve ? `${CLOUD_FINS_PATH}/reserve` : CLOUD_FIN_START_PATH
      assert.deepEqual(requests, [route, route], "neither mutation was replayed")
      assert.equal(refused, first)
    },
  }
}
