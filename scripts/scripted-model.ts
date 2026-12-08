import { createHash } from "node:crypto"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import type { Duplex } from "node:stream"
import { gunzipSync } from "node:zlib"
import { z } from "zod"
import type { JsonObject, JsonValue } from "@mako/host/contracts/json"

/**
 * A stand-in for a model provider that answers from a script, so a real
 * harness CLI runs a real turn (reasoning, text, a tool call and its result,
 * a closing answer) without an account, a network or a model. Speaks the
 * four wires Mako's harnesses use, each streamed as its provider streams it:
 * OpenAI Chat Completions (`/chat/completions`), Anthropic Messages
 * (`/messages`), OpenAI Responses (`/responses`, over HTTP or the
 * WebSocket Codex opens first) and Gemini (`/models/<model>:streamGenerateContent`
 * and `:generateContent`, agy's). Any other request is refused.
 */

export interface ScriptedReply {
  reasoning?: string
  /** The reasoning's `encrypted_content`, as a Responses provider seals it for a request that asked to include it (`store: false`). */
  sealed?: string
  text?: string
  /**
   * A function tool takes `arguments`; a freeform one (Codex's `apply_patch`) takes `input` text.
   * `namespace` is the one the request offered the tool in, which a Responses call names.
   */
  call?: { id: string; name: string; namespace?: string } & ({ arguments: JsonObject } | { input: string })
  /** The request fails with this status and the wire's own error shape instead. */
  fail?: { status: number; message: string }
  /** A Responses `compaction` item's content, which only the provider reads. */
  compaction?: string
  /** Milliseconds before each streamed delta of this reply, over the model's own `pace`: one answer streamed slowly. */
  pace?: number
  /** What the server bills for this reply, for a stand-in whose server reports a bill with each one (`scripted-windsurf.ts`). */
  bill?: Bill
}

/**
 * A reply's bill, as Windsurf's server commits it on the last message of a
 * reply (`GetChatMessageResponse`): credits for a seat billed in credits,
 * ACUs for one billed in ACUs, a share of the daily quota in basis points
 * and the overage it drew in cents for one billed by quota.
 */
export interface Bill {
  /** `committed_credit_cost`. */
  credits?: number
  /** `committed_acu_cost`. */
  acus?: number
  /** `committed_quota_cost_basis_points`. */
  quotaBasisPoints?: number
  /** `committed_overage_cost_cents`. */
  overageCents?: number
}

type Wire = "chat" | "messages" | "responses" | "gemini"

const ModelRequest = z.object({ model: z.string().optional(), stream: z.boolean().optional(), tools: z.array(z.json()).optional(), tool_choice: z.json().optional(), input: z.json().optional() }).loose()

/**
 * A Gemini request: the model is the path's (`/v1beta/models/<model>:streamGenerateContent?alt=sse`), streamed or not
 * by the path's method; tools are listed as `functionDeclarations`, and a request that allows exactly one function
 * with mode `ANY` forces it.
 */
const GEMINI_ROUTE = /\/models\/([^/:]+):(streamGenerateContent|generateContent)$/
const GeminiRequest = z.object({
  tools: z.array(z.object({ functionDeclarations: z.array(z.json()).optional() }).loose()).optional(),
  toolConfig: z.object({ functionCallingConfig: z.object({ mode: z.string().optional(), allowedFunctionNames: z.array(z.string()).optional() }).loose().optional() }).loose().optional(),
}).loose()

/** A Gemini request as the other wires' requests are read: its tools, its forced choice, its model, whether it streams. */
function geminiRequest(route: string, text: string): z.infer<typeof ModelRequest> | undefined {
  const [, model, method] = GEMINI_ROUTE.exec(route) ?? []
  const body = GeminiRequest.safeParse(safeJson(text)).data
  if (!model || !body) return undefined
  const tools = (body.tools ?? []).flatMap((tool) => tool.functionDeclarations ?? [])
  const calling = body.toolConfig?.functionCallingConfig
  const forced = calling?.mode === "ANY" && calling.allowedFunctionNames?.length === 1 ? { name: calling.allowedFunctionNames[0]! } : undefined
  return { model, stream: method === "streamGenerateContent", ...tools.length && { tools }, ...forced && { tool_choice: forced } }
}
/**
 * A Responses request on the WebSocket; `generate: false` only warms the
 * connection. One that continues `previous_response_id` sends only what is
 * new since the response it continues, and no tools: it keeps that
 * request's (Codex 0.159.3 does for gpt-6-sol).
 */
const SocketRequest = z.object({
  type: z.literal("response.create"),
  model: z.string().optional(),
  tools: z.array(z.json()).optional(),
  tool_choice: z.json().optional(),
  input: z.json().optional(),
  generate: z.boolean().optional(),
  previous_response_id: z.string().optional(),
}).loose()

/**
 * Tools a Responses request lists in its input instead of `tools`, each
 * namespace's flattened: Codex 0.159.3 sends gpt-6-sol's this way.
 */
const AdditionalTools = z.object({ type: z.literal("additional_tools"), tools: z.array(z.json()) }).loose()
const Namespace = z.object({ type: z.literal("namespace"), name: z.string(), tools: z.array(z.json()) }).loose()

/**
 * Codex 0.159.3's remote compaction asks with a `compaction_trigger` input
 * item and takes exactly one `compaction` item back; the step's text becomes
 * its content.
 */
const CompactionTrigger = z.object({ type: z.literal("compaction_trigger") }).loose()
function compacting(input: JsonValue | undefined, reply: ScriptedReply): ScriptedReply {
  const asked = Array.isArray(input) && input.some((item) => CompactionTrigger.safeParse(item).success)
  return asked && reply.text ? { compaction: reply.text } : reply
}

/** The tools `body` offers the model, wherever its wire lists them; a namespace's each carry its `namespace`. */
function offeredTools(body: { tools?: JsonValue[]; input?: JsonValue }): JsonValue[] | undefined {
  const listed = (Array.isArray(body.input) ? body.input : []).flatMap((item) => AdditionalTools.safeParse(item).data?.tools ?? [])
  const tools = [...body.tools ?? [], ...listed].flatMap((tool) => {
    const namespace = Namespace.safeParse(tool).data
    return namespace ? namespace.tools.map((inner) => JsonRecord.safeParse(inner).success ? { ...JsonRecord.parse(inner), namespace: namespace.name } : inner) : [tool]
  })
  return tools.length ? tools : undefined
}

const OfferedTool = z.object({ name: z.string(), namespace: z.string().optional() }).loose()

/**
 * The call, with the namespace the request offered its tool in: Codex 0.164.0 runs a gpt-6 model's
 * `collaboration.spawn_agent` only so named. A script names an MCP tool by its own name (`js`); where the harness offers
 * it flattened under its server (`mcp__mako-computer__js`, or OpenCode's `mako_js`) and nothing is offered by that name
 * alone, the call takes the offered name.
 */
function namespaced(reply: ScriptedReply, tools: readonly JsonValue[] | undefined): ScriptedReply {
  const call = reply.call
  if (!call) return reply
  const offered = (tools ?? []).flatMap((tool) => OfferedTool.safeParse(tool).data ?? [])
  // Flattened under its server another way (OpenCode's `<server>_<tool>`), where no name matched more closely.
  const found = offered.find((tool) => tool.name === call.name) ?? offered.find((tool) => tool.name.endsWith(`__${call.name}`)) ?? offered.find((tool) => tool.name.endsWith(`_${call.name}`))
  if (!found || (found.name === call.name && !found.namespace)) return reply
  return { ...reply, call: { ...call, name: found.name, ...found.namespace && { namespace: found.namespace } } }
}

/** A tool choice that names one tool: Responses and Anthropic put the name on it, Chat Completions under `function`. */
const NamedChoice = z.object({ name: z.string() }).loose()
const FunctionChoice = z.object({ function: z.object({ name: z.string() }).loose() }).loose()
/** A tool definition's name and the arguments it requires, in any of the three wires' shapes. */
const ToolDefinition = z.object({
  name: z.string().optional(),
  function: z.object({ name: z.string(), parameters: z.json().optional() }).loose().optional(),
  parameters: z.json().optional(),
  input_schema: z.json().optional(),
  /** Gemini's, beside `parameters`. */
  parametersJsonSchema: z.json().optional(),
}).loose()
const Required = z.object({ required: z.array(z.string()) }).loose()

/**
 * A request that forces one named tool is a side request (Grok titles a
 * session this way): it is answered with that tool, each required argument
 * set to the aside text, and takes no step of the script.
 */
function forcedReply(choice: JsonValue | undefined, tools: readonly JsonValue[] | undefined, aside: string): ScriptedReply | undefined {
  const name = NamedChoice.safeParse(choice).data?.name ?? FunctionChoice.safeParse(choice).data?.function.name
  if (!name) return undefined
  const tool = (tools ?? []).map((candidate) => ToolDefinition.safeParse(candidate).data).find((candidate) => (candidate?.function?.name ?? candidate?.name) === name)
  const required = Required.safeParse(tool?.function?.parameters ?? tool?.parameters ?? tool?.input_schema ?? tool?.parametersJsonSchema).data?.required ?? []
  return { call: { id: "call_aside", name, arguments: Object.fromEntries(required.map((field) => [field, aside])) } }
}

/**
 * A streamed event that carries part of a reply, which `pace` spaces out: one whose `type` says so
 * (`response.output_text.delta`, `content_block_delta`), or a Chat Completions chunk with text or reasoning in it, which
 * has no `type` to say it.
 */
const DeltaEvent = z.union([
  z.object({ type: z.string().regex(/delta$/) }),
  z.object({ object: z.literal("chat.completion.chunk"), choices: z.tuple([z.object({ delta: z.union([z.object({ content: z.string().min(1) }), z.object({ reasoning_content: z.string().min(1) })]) })]) }),
  // A Gemini chunk with text or a thought in it.
  z.object({ candidates: z.tuple([z.object({ content: z.object({ parts: z.tuple([z.object({ text: z.string().min(1) })]) }) })]) }),
])

export interface ScriptedModelOptions {
  /** GETs whose path starts with a key, answered with its JSON. */
  answers?: ReadonlyMap<string, string>
  /** The reply to a conversation request, one that carries tools, given the request's text and, where its wire says, the model it names. */
  reply: (heard: string, request?: { model: string | undefined }) => ScriptedReply | undefined | Promise<ScriptedReply | undefined>
  /** What a side request (a title, a summary) gets. */
  aside?: string
  /** A side request that carries the conversation's tools without forcing one, told apart by what it asks. */
  side?: (heard: string) => boolean
  /** What the provider adds to each Chat Completions and Responses reply's `usage`: xAI prices it (`cost_in_usd_ticks`). */
  usage?: JsonObject
  /** A bearer token the provider no longer takes (a refresh retired it): its requests are answered 401. */
  refuses?: (bearer: string) => boolean
  /**
   * The address it listens on and names in its URL: this computer's loopback unless given. A harness on another machine
   * (a local cloud machine in Docker) reaches it at an address this computer has on its network.
   */
  host?: string
  /** A caller-owned listening port; omitted to let the OS choose. */
  port?: number
  /**
   * Milliseconds before each streamed delta of a reply, on any of the three wires, so it arrives at a model's pace
   * rather than all at once (20 is 50 tokens a second): `npm run bench:sync-latency` times each word from here to every
   * device. Unpaced when not given.
   */
  pace?: number
  /** Each streamed event as it is written to the harness, so a caller can time it. */
  sent?: (event: JsonObject) => void
  /** Each request's own text as it arrived (a POST's body, a WebSocket message), before any chain it continues is joined to it. */
  received?: (text: string) => void
}

/** A request a stand-in model received: a conversation's takes a step of the script, and is unscripted when none was left. */
export interface ScriptedRequest {
  path: string
  conversation: boolean
  unscripted?: true
}

export async function scriptedModel(options: ScriptedModelOptions) {
  /** Every request, and whether the script had a step for it. */
  const requests: ScriptedRequest[] = []
  /** The bearer token each request carried (a Gemini key, `x-goog-api-key`, for agy), in order: which sign-in a harness ran on. */
  const bearers: string[] = []
  const server = createServer((request, response) => {
    const bearer = /^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1] ?? [request.headers["x-goog-api-key"]].flat()[0]
    if (bearer) bearers.push(bearer)
    if (bearer && options.refuses?.(bearer)) {
      request.resume()
      response.statusCode = 401
      return void json(response, JSON.stringify({ type: "error", error: { type: "authentication_error", message: "OAuth token has been revoked" } }))
    }
    const chunks: Buffer[] = []
    request.on("data", (chunk: Buffer) => chunks.push(chunk))
    request.on("end", () => void (async () => {
      const path = request.url ?? "/"
      const route = new URL(path, "http://scripted").pathname
      if (request.method === "GET") {
        const answer = [...options.answers ?? []].find(([prefix]) => path.startsWith(prefix))?.[1]
        response.statusCode = answer === undefined ? 404 : 200
        return void json(response, answer ?? "{}")
      }
      const raw = Buffer.concat(chunks)
      const text = (request.headers["content-encoding"] === "gzip" ? gunzipSync(raw) : raw).toString("utf8")
      options.received?.(text)
      if (route.endsWith("/messages/count_tokens")) {
        requests.push({ path: `${request.method} ${path}`, conversation: false })
        return void json(response, JSON.stringify({ input_tokens: USAGE.input }))
      }
      const wire: Wire | undefined = route.endsWith("/chat/completions") ? "chat" : route.endsWith("/messages") ? "messages" : route.endsWith("/responses") ? "responses" : GEMINI_ROUTE.test(route) ? "gemini" : undefined
      const body = wire === "gemini" ? geminiRequest(route, text) : wire && ModelRequest.safeParse(safeJson(text)).data
      if (!wire || !body) {
        requests.push({ path: `${request.method} ${path}`, conversation: false })
        response.statusCode = 400
        return void json(response, JSON.stringify({ error: { type: "invalid_request_error", message: "The scripted model answers Chat Completions, Anthropic Messages, OpenAI Responses and Gemini only" } }))
      }
      const reply = compacting(body.input, await answer(`${request.method} ${path}`, { tools: offeredTools(body), tool_choice: body.tool_choice, model: body.model }, text))
      if (reply.fail) {
        response.statusCode = reply.fail.status
        return void json(response, JSON.stringify(failure(wire, reply.fail)))
      }
      const streams = wire === "chat" ? body.stream !== false : body.stream === true
      const as: Serving = { model: body.model, usage: options.usage }
      if (!streams) return void json(response, JSON.stringify(served(WHOLE[wire](reply), as)))
      response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
      void paced(STREAMED[wire](reply).map((event) => served(event, as)), (event) => {
        // Chat Completions and Gemini name no event; Gemini's ends each with CRLFs, as Google's endpoint does.
        if (wire === "gemini") return void response.write(`data: ${JSON.stringify(event)}\r\n\r\n`)
        const named = wire === "chat" ? "" : `event: ${z.object({ type: z.string() }).parse(event).type}\n`
        response.write(`${named}data: ${JSON.stringify(event)}\n\n`)
      }, reply.pace ?? options.pace).then(() => response.end(wire === "chat" ? "data: [DONE]\n\n" : ""))
    })())
  })
  /** Writes a reply's events in order, each delta `pace` ms after the event before it, telling `options.sent` of each. */
  const paced = async (events: JsonObject[], write: (event: JsonObject) => void, pace = options.pace) => {
    for (const event of events) {
      if (pace && DeltaEvent.safeParse(event).success) await new Promise((resolve) => setTimeout(resolve, pace))
      write(event)
      options.sent?.(event)
    }
  }
  /** The script's next step for a conversation request, the aside for any other. */
  const heard: string[] = []
  const answer = async (path: string, body: { tools?: JsonValue[]; tool_choice?: JsonValue; model?: string | undefined }, text: string): Promise<ScriptedReply> => {
    const aside = options.aside ?? "Notes"
    const forced = forcedReply(body.tool_choice, body.tools, aside)
    const conversation = Boolean(body.tools?.length) && !forced && !options.side?.(text)
    if (conversation) heard.push(text)
    const scripted = conversation ? await options.reply(text, { model: body.model }) : forced ?? { text: aside }
    requests.push({ path, conversation, ...!scripted && { unscripted: true } })
    return scripted ? namespaced(scripted, body.tools) : { text: "The script has no more steps." }
  }
  /** Upgraded sockets, which `closeAllConnections` leaves open. */
  const sockets = new Set<Duplex>()
  /** What each served response's conversation carried, for a request that continues it: a subagent's runs beside its parent's, on its own socket or the same one. */
  const chains = new Map<string, { tools?: JsonValue[]; heard: string; model?: string | undefined }>()
  server.on("upgrade", (request: IncomingMessage, socket: Duplex) => {
    const bearer = /^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1]
    if (bearer) bearers.push(bearer)
    sockets.add(socket)
    socket.on("close", () => sockets.delete(socket))
    const path = request.url ?? "/"
    if (!new URL(path, "http://scripted").pathname.endsWith("/responses"))
      return void socket.end("HTTP/1.1 404 Not Found\r\nconnection: close\r\n\r\n")
    const send = webSocket(request, socket, (text) => {
      options.received?.(text)
      const body = SocketRequest.safeParse(safeJson(text)).data
      if (!body) return void send(JSON.stringify({ type: "error", status: 400, error: { type: "invalid_request_error", message: "The scripted model answers response.create only" } }))
      const continued = body.previous_response_id === undefined ? undefined : chains.get(body.previous_response_id)
      // The whole conversation the request carries, as one sent without `previous_response_id` would.
      const chain = { tools: offeredTools(body) ?? continued?.tools, heard: `${continued?.heard ?? ""}${text}`, model: body.model ?? continued?.model }
      const id = responseId()
      chains.set(`resp_${id}`, chain)
      if (body.generate === false) return void warmUpAnswer(id).forEach(send)
      void (async () => {
        const reply = compacting(body.input, await answer(`WS ${path}`, { tools: chain.tools, tool_choice: body.tool_choice, model: chain.model }, chain.heard))
        if (reply.fail) return void send(JSON.stringify({ type: "error", status: reply.fail.status, error: { type: "server_error", message: reply.fail.message } }))
        void paced(responsesStreamed(reply, id).map((event) => served(event, { model: body.model, usage: options.usage })), (event) => send(JSON.stringify(event)), reply.pace ?? options.pace)
      })()
    })
  })
  const host = options.host ?? "127.0.0.1"
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, host, resolve))
  // SAFETY: a server listening on a TCP port reports its address as an AddressInfo.
  const { port } = server.address() as AddressInfo
  return {
    url: `http://${host}:${port}`,
    requests,
    /** What each conversation request carried, in order. `release` drops it, so a heap check sees the driver rather than this server. */
    heard,
    /** Drops the conversation text this server kept, including a websocket chain's copy of earlier turns. */
    release() {
      heard.length = 0
      requests.length = 0
      chains.clear()
    },
    bearers,
    close: () => new Promise<void>((resolve) => {
      for (const socket of sockets) socket.destroy()
      server.closeAllConnections()
      server.close(() => resolve())
    }),
  }
}

/**
 * Accepts a WebSocket and hands each text message to `heard`; the returned
 * function sends one. Answers pings and closes, and offers no extensions,
 * so frames arrive uncompressed.
 */
export function webSocket(request: IncomingMessage, socket: Duplex, heard: (text: string) => void): (text: string) => void {
  const accept = createHash("sha1").update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64")
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
  const frame = (opcode: number, payload: Buffer) => {
    const length = payload.length
    const head = length < 126 ? Buffer.from([0x80 | opcode, length])
      : length < 65_536 ? Buffer.from([0x80 | opcode, 126, length >> 8, length & 0xff])
      : Buffer.concat([Buffer.from([0x80 | opcode, 127]), (() => { const size = Buffer.alloc(8); size.writeBigUInt64BE(BigInt(length)); return size })()])
    if (!socket.destroyed) socket.write(Buffer.concat([head, payload]))
  }
  let buffer = Buffer.alloc(0)
  let parts: Buffer[] = []
  socket.on("error", () => socket.destroy())
  socket.on("end", () => socket.destroy())
  socket.on("data", (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk])
    while (buffer.length >= 2) {
      const final = (buffer[0]! & 0x80) !== 0
      const opcode = buffer[0]! & 0x0f
      let length = buffer[1]! & 0x7f
      let offset = 2
      if (length === 126) {
        if (buffer.length < 4) return
        length = buffer.readUInt16BE(2)
        offset = 4
      } else if (length === 127) {
        if (buffer.length < 10) return
        length = Number(buffer.readBigUInt64BE(2))
        offset = 10
      }
      const masked = (buffer[1]! & 0x80) !== 0
      const mask = masked ? buffer.subarray(offset, offset + 4) : undefined
      if (masked) offset += 4
      if (buffer.length < offset + length) return
      const payload = Buffer.from(buffer.subarray(offset, offset + length))
      if (mask) for (let index = 0; index < payload.length; index++) payload[index]! ^= mask[index % 4]!
      buffer = buffer.subarray(offset + length)
      if (opcode === 8) {
        frame(8, payload.subarray(0, 2))
        return void socket.end()
      }
      if (opcode === 9) frame(10, payload)
      if (opcode !== 0 && opcode !== 1) continue
      parts.push(payload)
      if (!final) continue
      const text = Buffer.concat(parts).toString("utf8")
      parts = []
      heard(text)
    }
  })
  return (text) => frame(1, Buffer.from(text, "utf8"))
}

function json(response: ServerResponse, text: string): void {
  response.setHeader("content-type", "application/json")
  response.end(text)
}

function safeJson(text: string): JsonValue | undefined {
  try {
    const value: JsonValue = JSON.parse(text)
    return value
  } catch {
    return undefined
  }
}

/** The model a reply names when its request names none; a request that names one is answered by it, as a provider answers. */
const MODEL = "scripted"
/** What every scripted reply spent, on whichever wire it went. */
export const USAGE = { input: 1200, output: 40 }

/** Google's status name for an HTTP status, as its error bodies carry both. */
const GOOGLE_STATUS = new Map([[400, "INVALID_ARGUMENT"], [401, "UNAUTHENTICATED"], [403, "PERMISSION_DENIED"], [404, "NOT_FOUND"], [429, "RESOURCE_EXHAUSTED"], [500, "INTERNAL"], [503, "UNAVAILABLE"], [504, "DEADLINE_EXCEEDED"]])

function failure(wire: Wire, { status, message }: NonNullable<ScriptedReply["fail"]>): JsonObject {
  if (wire === "gemini") return { error: { code: status, message, status: GOOGLE_STATUS.get(status) ?? "UNKNOWN" } }
  return wire === "messages" ? { type: "error", error: { type: "api_error", message } } : { error: { type: "server_error", message } }
}

type Call = NonNullable<ScriptedReply["call"]>
const argumentText = (call: Call) => "input" in call ? call.input : JSON.stringify(call.arguments)

/* ------------------------------------------------------- Chat Completions */

function chatStreamed(reply: ScriptedReply): JsonObject[] {
  const created = Math.floor(Date.now() / 1000)
  const chunk = (delta: JsonObject, finish: string | null = null): JsonObject =>
    ({ id: "scripted", object: "chat.completion.chunk", created, model: MODEL, choices: [{ index: 0, delta, finish_reason: finish }] })
  const chunks: JsonObject[] = [chunk({ role: "assistant", content: "" })]
  for (const part of words(reply.reasoning)) chunks.push(chunk({ reasoning_content: part }))
  for (const part of words(reply.text)) chunks.push(chunk({ content: part }))
  if (reply.call)
    chunks.push(chunk({ tool_calls: [{ index: 0, id: reply.call.id, type: "function", function: { name: reply.call.name, arguments: argumentText(reply.call) } }] }))
  chunks.push(chunk({}, reply.call ? "tool_calls" : "stop"))
  chunks.push({ id: "scripted", object: "chat.completion.chunk", created, model: MODEL, choices: [], usage: CHAT_USAGE })
  return chunks
}

const CHAT_USAGE = { prompt_tokens: USAGE.input, completion_tokens: USAGE.output, total_tokens: USAGE.input + USAGE.output }

function chatWhole(reply: ScriptedReply): JsonObject {
  const message: JsonObject = { role: "assistant", content: reply.text ?? "" }
  if (reply.call) message.tool_calls = [{ id: reply.call.id, type: "function", function: { name: reply.call.name, arguments: argumentText(reply.call) } }]
  return { id: "scripted", object: "chat.completion", created: Math.floor(Date.now() / 1000), model: MODEL, choices: [{ index: 0, message, finish_reason: reply.call ? "tool_calls" : "stop" }], usage: CHAT_USAGE }
}

/* ------------------------------------------------------ Anthropic Messages */

function messageBlocks(reply: ScriptedReply): JsonObject[] {
  const blocks: JsonObject[] = []
  if (reply.reasoning) blocks.push({ type: "thinking", thinking: reply.reasoning, signature: "scripted" })
  if (reply.text) blocks.push({ type: "text", text: reply.text })
  if (reply.call) blocks.push({ type: "tool_use", id: reply.call.id, name: reply.call.name, input: "input" in reply.call ? { input: reply.call.input } : reply.call.arguments })
  return blocks
}

const messageStop = (reply: ScriptedReply) => reply.call ? "tool_use" : "end_turn"
const MESSAGE_USAGE = { input_tokens: USAGE.input, output_tokens: USAGE.output, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }

function messagesStreamed(reply: ScriptedReply): JsonObject[] {
  const id = `msg_${Math.random().toString(36).slice(2)}`
  const events: JsonObject[] = [{
    type: "message_start",
    message: { id, type: "message", role: "assistant", model: MODEL, content: [], stop_reason: null, stop_sequence: null, usage: { ...MESSAGE_USAGE, output_tokens: 1 } },
  }]
  messageBlocks(reply).forEach((block, index) => {
    if (block.type === "thinking") {
      events.push({ type: "content_block_start", index, content_block: { type: "thinking", thinking: "", signature: "" } })
      for (const part of words(reply.reasoning)) events.push({ type: "content_block_delta", index, delta: { type: "thinking_delta", thinking: part } })
      events.push({ type: "content_block_delta", index, delta: { type: "signature_delta", signature: "scripted" } })
    } else if (block.type === "text") {
      events.push({ type: "content_block_start", index, content_block: { type: "text", text: "" } })
      for (const part of words(reply.text)) events.push({ type: "content_block_delta", index, delta: { type: "text_delta", text: part } })
    } else {
      events.push({ type: "content_block_start", index, content_block: { ...block, input: {} } })
      events.push({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) } })
    }
    events.push({ type: "content_block_stop", index })
  })
  events.push({ type: "message_delta", delta: { stop_reason: messageStop(reply), stop_sequence: null }, usage: { output_tokens: USAGE.output } })
  events.push({ type: "message_stop" })
  return events
}

function messagesWhole(reply: ScriptedReply): JsonObject {
  return { id: "msg_scripted", type: "message", role: "assistant", model: MODEL, content: messageBlocks(reply), stop_reason: messageStop(reply), stop_sequence: null, usage: MESSAGE_USAGE }
}

/* --------------------------------------------------------- OpenAI Responses */

interface ResponseItem {
  item: JsonObject
  /** The events between its `output_item.added` and `output_item.done`. */
  deltas: (output_index: number) => JsonObject[]
  /** The item as `output_item.added` carries it, before its deltas. */
  opened: JsonObject
}

function responseItems(reply: ScriptedReply, id: string): ResponseItem[] {
  const items: ResponseItem[] = []
  const { reasoning, sealed, text, call, compaction } = reply
  if (compaction !== undefined) {
    const item = { type: "compaction", id: `cmp_${id}`, encrypted_content: compaction }
    items.push({ item, opened: item, deltas: () => [] })
  }
  if (reasoning) {
    const item_id = `rs_${id}`
    const item = { type: "reasoning", id: item_id, summary: [{ type: "summary_text", text: reasoning }], ...sealed !== undefined && { encrypted_content: sealed } }
    items.push({ item, opened: { ...item, summary: [] }, deltas: (output_index): JsonObject[] => [
      { type: "response.reasoning_summary_part.added", item_id, output_index, summary_index: 0, part: { type: "summary_text", text: "" } },
      ...words(reasoning).map((delta) => ({ type: "response.reasoning_summary_text.delta", item_id, output_index, summary_index: 0, delta })),
      { type: "response.reasoning_summary_text.done", item_id, output_index, summary_index: 0, text: reasoning },
    ] })
  }
  if (text) {
    const item_id = `msg_${id}`
    const item = { type: "message", id: item_id, role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] }
    items.push({ item, opened: { ...item, status: "in_progress", content: [] }, deltas: (output_index): JsonObject[] => [
      { type: "response.content_part.added", item_id, output_index, content_index: 0, part: { type: "output_text", text: "", annotations: [] } },
      ...words(text).map((delta) => ({ type: "response.output_text.delta", item_id, output_index, content_index: 0, delta })),
      { type: "response.output_text.done", item_id, output_index, content_index: 0, text },
    ] })
  }
  if (call && "input" in call) {
    const item_id = `ctc_${id}`
    const item = { type: "custom_tool_call", id: item_id, call_id: call.id, name: call.name, input: call.input, status: "completed" }
    items.push({ item, opened: { ...item, input: "", status: "in_progress" }, deltas: (output_index): JsonObject[] => [
      { type: "response.custom_tool_call_input.delta", item_id, output_index, delta: call.input },
      { type: "response.custom_tool_call_input.done", item_id, output_index, input: call.input },
    ] })
  } else if (call) {
    const args = argumentText(call)
    const item_id = `fc_${id}`
    const item = { type: "function_call", id: item_id, call_id: call.id, name: call.name, ...call.namespace && { namespace: call.namespace }, arguments: args, status: "completed" }
    items.push({ item, opened: { ...item, arguments: "", status: "in_progress" }, deltas: (output_index): JsonObject[] => [
      { type: "response.function_call_arguments.delta", item_id, output_index, delta: args },
      { type: "response.function_call_arguments.done", item_id, output_index, arguments: args },
    ] })
  }
  return items
}

const RESPONSE_USAGE = {
  input_tokens: USAGE.input, input_tokens_details: { cached_tokens: 0 },
  output_tokens: USAGE.output, output_tokens_details: { reasoning_tokens: 0 },
  total_tokens: USAGE.input + USAGE.output,
}

const JsonRecord = z.record(z.string(), z.json())

/** What a provider puts on each reply beyond the script: the model asked for, and what it adds to usage. */
interface Serving {
  model?: string
  usage?: JsonObject
}

/** A reply, a chunk or an event carrying a reply (`message`, `response`), as the provider serves it. */
function served(value: JsonObject, as: Serving): JsonObject {
  const next: JsonObject = { ...value }
  if (as.model && next["model"] !== undefined) next["model"] = as.model
  const usage = JsonRecord.safeParse(next["usage"]).data
  if (as.usage && usage) next["usage"] = { ...usage, ...as.usage }
  for (const key of ["message", "response"]) {
    const inner = JsonRecord.safeParse(next[key]).data
    if (inner) next[key] = served(inner, as)
  }
  return next
}

/** What the Responses API answers a `generate: false` warm-up with: the response created and completed, with no output. */
export function warmUpAnswer(id = responseId()): string[] {
  return [{ type: "response.created", response: responseObject(id, "in_progress", []) }, { type: "response.completed", response: responseObject(id, "completed", []) }].map((event) => JSON.stringify(event))
}

function responseObject(id: string, status: string, output: JsonObject[]): JsonObject {
  return { id: `resp_${id}`, object: "response", created_at: Math.floor(Date.now() / 1000), status, model: MODEL, output, usage: status === "completed" ? RESPONSE_USAGE : null }
}

function responseId(): string {
  return Math.random().toString(36).slice(2)
}

function responsesStreamed(reply: ScriptedReply, id = responseId()): JsonObject[] {
  const items = responseItems(reply, id)
  const events: JsonObject[] = [{ type: "response.created", response: responseObject(id, "in_progress", []) }]
  items.forEach(({ item, opened, deltas }, output_index) => {
    events.push({ type: "response.output_item.added", output_index, item: opened })
    events.push(...deltas(output_index))
    events.push({ type: "response.output_item.done", output_index, item })
  })
  events.push({ type: "response.completed", response: responseObject(id, "completed", items.map(({ item }) => item)) })
  return events.map((event, sequence_number) => ({ ...event, sequence_number }))
}

function responsesWhole(reply: ScriptedReply): JsonObject {
  const id = responseId()
  return responseObject(id, "completed", responseItems(reply, id).map(({ item }) => item))
}

/* ------------------------------------------------------------------ Gemini */

const GEMINI_USAGE = { promptTokenCount: USAGE.input, candidatesTokenCount: USAGE.output, totalTokenCount: USAGE.input + USAGE.output }

/** A call as Gemini's `functionCall` part: arguments only, a freeform tool's input under `input`. */
function geminiCall(call: Call): JsonObject {
  return { functionCall: { name: call.name, args: "input" in call ? { input: call.input } : call.arguments } }
}

function geminiChunk(parts: JsonObject[], last: boolean): JsonObject {
  return {
    candidates: [{ content: { role: "model", parts }, index: 0, ...last && { finishReason: "STOP" } }],
    ...last && { usageMetadata: GEMINI_USAGE },
    modelVersion: MODEL,
  }
}

/** Thoughts (`thought: true`) and text a few words a chunk, the call whole, the last chunk with the finish and the usage. */
function geminiStreamed(reply: ScriptedReply): JsonObject[] {
  const parts: JsonObject[] = [
    ...words(reply.reasoning).map((text) => ({ text, thought: true })),
    ...words(reply.text).map((text) => ({ text })),
    ...reply.call ? [geminiCall(reply.call)] : [],
  ]
  if (!parts.length) return [geminiChunk([{ text: "" }], true)]
  return parts.map((part, index) => geminiChunk([part], index === parts.length - 1))
}

function geminiWhole(reply: ScriptedReply): JsonObject {
  const parts: JsonObject[] = [
    ...reply.reasoning ? [{ text: reply.reasoning, thought: true }] : [],
    ...reply.text ? [{ text: reply.text }] : [],
    ...reply.call ? [geminiCall(reply.call)] : [],
  ]
  return geminiChunk(parts.length ? parts : [{ text: "" }], true)
}

const STREAMED = { chat: chatStreamed, messages: messagesStreamed, responses: responsesStreamed, gemini: geminiStreamed } satisfies Record<Wire, (reply: ScriptedReply) => JsonObject[]>
const WHOLE = { chat: chatWhole, messages: messagesWhole, responses: responsesWhole, gemini: geminiWhole } satisfies Record<Wire, (reply: ScriptedReply) => JsonObject>

/** Text in a few deltas, the way a model streams it. */
export function words(text: string | undefined): string[] {
  if (!text) return []
  return text.match(/\S+\s*/g) ?? [text]
}
