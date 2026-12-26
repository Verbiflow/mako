import { z } from "zod"
import { heavy } from "../base/heavy-packages.js"
import { untilStopped } from "../base/host-stopping.js"
import { hostFetch } from "../base/host-fetch.js"
import { DeviceMcpAnswer, type DeviceMcp, type DeviceMcpCall } from "../contracts/device-mcp.js"
import { isMakoExternal } from "../contracts/mcp-reach.js"
import type { McpProxyDeps } from "./mcp-proxy.js"

const Endpoint = z.url({ protocol: /^https$/ }).max(2048).refine((text) => {
  const url = new URL(text)
  return !url.username && !url.password && !/[?#]/.test(text)
})
const Integer = z.int()
const Flag = z.boolean()
const RequestBody = z.string()
const Method = z.lazy(() => z.object({ method: z.string(), id: z.number().optional() }))

const MAX_REPLY = 256 * 1024
// Bound decoded bytes too. A server must give a single JSON-RPC answer, never a stream to resume.
async function bounded(response: Response, signal: AbortSignal, id: number | undefined): Promise<Response> {
  const reader = response.body?.getReader()
  try {
    if (response.status !== 200 || !reader || !/^application\/json(?:;|$)/i.test(response.headers.get("content-type") ?? "")) throw new Error()
    const chunks: Buffer[] = []
    let size = 0
    for (;;) {
      const part = await untilStopped(reader.read(), signal)
      if (part.done) break
      size += part.value.byteLength
      if (size > MAX_REPLY) throw new Error()
      chunks.push(Buffer.from(part.value))
    }
    const rpc = Rpc.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")))
    if (rpc.id !== id) throw new Error()
    return Response.json(rpc)
  } finally {
    void reader?.cancel().catch(() => undefined)
  }
}

const Rpc = z.lazy(() => z.object({ jsonrpc: z.literal("2.0"), id: z.number(), result: z.record(z.string(), z.unknown()) }).strict())
const Catalog = z.lazy(() => z.object({
  tools: z.array(z.object({ name: z.string(), inputSchema: z.object({ type: z.literal("object"), properties: z.record(z.string(), z.object({ type: z.string().optional() })).optional(), required: z.array(z.string()).optional() }) })).max(256),
  nextCursor: z.never().optional(),
}))
const Text = z.lazy(() => z.object({ isError: z.literal(false).optional(), content: z.array(z.object({ type: z.literal("text"), text: z.string() })).min(1).max(32) }))

async function invoke(call: DeviceMcpCall, url: string, token: string, send: typeof fetch, signal: AbortSignal, check: (effect?: boolean) => Promise<void>): Promise<string> {
  const { Client, StreamableHTTPClientTransport } = await heavy.mcpClients.load("an explicitly shared device tool")
  const client = new Client({ name: "mako", version: "1" })
  const methods = ["initialize", "notifications/initialized", "tools/list", "tools/call"]
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    fetch: async (target, init) => {
      // The SDK normally opens an unsolicited event stream. This one-shot client accepts no server requests.
      if (init?.method === "GET") return new Response(null, { status: 405 })
      if (String(target) !== url || init?.method !== "POST") throw new Error()
      const { method, id } = Method.parse(JSON.parse(RequestBody.parse(init.body)))
      if (methods.shift() !== method) throw new Error()
      const headers = new Headers(init.headers)
      headers.set("authorization", `Bearer ${token}`)
      await check(method === "tools/call")
      signal.throwIfAborted()
      const response = await send(url, { method: "POST", body: init.body, headers, signal, redirect: "error" })
      if (response.headers.has("mcp-session-id") || method === "notifications/initialized") {
        void response.body?.cancel().catch(() => undefined)
        if (response.headers.has("mcp-session-id") || response.status !== 202) throw new Error()
        return new Response(null, { status: 202 })
      }
      return bounded(response, signal, id)
    },
  })
  try {
    await client.connect(transport, { signal })
    if (!client.getServerCapabilities()?.tools) throw new Error()
    // Read only the names and inputs. A remote server's output schema must never be compiled here.
    const catalog = await client.request({ method: "tools/list" }, Catalog, { signal })
    const found = catalog.tools.filter((item) => item.name === call.tool)
    const input = found[0]?.inputSchema
    if (found.length !== 1 || !input || input.required?.some((key) => !Object.hasOwn(call.args, key))
      || Object.entries(call.args).some(([key, value]) => {
        const type = input.properties?.[key]?.type
        if (Integer.safeParse(value).success) return type !== "integer" && type !== "number"
        return type !== (Flag.safeParse(value).success ? "boolean" : "string")
      })) throw new Error()
    const answer = Text.parse(await client.callTool({ name: call.tool, arguments: call.args }, undefined, { signal }))
    const text = DeviceMcpAnswer.parse(answer.content.map((part) => part.text).join("\n"))
    if (text.replace(/\s/g, "").includes(token) || /\b(?:bearer|basic)\s+|(?:authorization|cookie|x-api-key)\s*:/i.test(text)) throw new Error()
    return text
  } finally {
    await client.close()
  }
}

/** Only this device's own OAuth server can answer. Errors, session IDs and headers never leave the host. */
export function deviceTools(deps: McpProxyDeps): DeviceMcp {
  let busy = 0
  return {
    async connection(name) {
      if (deps.onMachine || !deps.oauth?.deviceToken || !deps.oauth.deviceLogin) return
      const entries = (await deps.list.listed()).filter((server) => server.name === name)
      const server = entries[0]
      if (entries.length !== 1 || !server?.enabled || server.project !== undefined || server.transport !== "http"
        || server.auth !== "oauth" || server.secrets.length || isMakoExternal(server)) return
      const url = Endpoint.parse(server.url)
      if (new URL(url).href !== url) return
      const login = await deps.oauth.deviceLogin(deps.list.signInKey(name), url)
      if (login && Endpoint.safeParse(login.issuer).success) return { url, ...login }
    },
    async run(call, { url, issuer, login }, signal, check) {
      if (busy >= 4) throw new Error("Too many calls on this device.")
      busy++
      try {
        const key = deps.list.signInKey(call.server)
        const auth = await untilStopped(Promise.resolve(deps.oauth?.deviceToken?.(key, url, issuer, login)), signal)
        if (!auth || !/^[A-Za-z0-9._~+/-]+=*$/.test(auth.token)) throw new Error()
        return await invoke(call, url, auth.token, deps.fetch ?? hostFetch, signal, async (effect) => {
          await check(effect)
          if (!await auth.current()) throw new Error()
        })
      } catch {
        throw new Error("The device could not confirm a safe MCP result. The outcome is unknown. Do not repeat the operation.")
      } finally {
        busy--
      }
    },
  }
}
