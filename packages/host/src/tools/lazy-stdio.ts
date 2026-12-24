import { pathToFileURL } from "node:url"
import { basename } from "node:path"
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js"
import { errorMessage } from "../base/error-message.js"
import { hostLog } from "../base/host-log.js"
import type { McpFailures } from "./mcp-failures.js"
import type { HostStdioTransport } from "./stdio-server.js"
import { KEPT_LISTS, stdioKey, type KeptAnswer, type KeptReply, type StdioDefinition, type StdioListings } from "./stdio-listings.js"

/**
 * One grant's stdio server, started when its agent first needs it rather than as its harness connects. A harness
 * connects to every server as its session opens and lists them; a session that never calls one held its process all
 * the same (seven sessions, seven copies of one 40-90 MB server). Here the handshake and the listings are answered
 * from what the server answered last (`StdioListings`), and the process starts on the first request they can't answer
 * (a call, a read, a later page), which then waits for the start. A server with nothing kept yet starts as its harness
 * connects, as before, and what it answers is kept for the next launch.
 *
 * A start that fails (its command isn't found, it exits or errs before answering, or doesn't answer in time) is
 * counted against the server (`McpFailures`); one that answers clears its count.
 */

/** JSON-RPC's error for a request a server asks through Mako that its harness can't be asked from here. */
const NOT_THROUGH_MAKO = -32601
/** JSON-RPC's internal error, for a server that couldn't be started. */
const NOT_STARTED = -32603
/** How long a server gets to answer `initialize`. */
const HELLO_MS = 30_000

export interface LazyStdioDeps {
  listings: StdioListings
  failures?: McpFailures
  /** The folder its harness works in: the root a server that asks (`roots/list`) is told. */
  cwd?: string
}

/** A server's own process: its transport, and the requests it hasn't answered yet. */
interface Process {
  transport: HostStdioTransport
  answers: Map<string | number, { resolve(message: JSONRPCMessage): void; reject(error: Error): void }>
  /** Answers `initialize`: until then it isn't started. */
  hello: Promise<void>
  /** It answered `initialize`. */
  greeted: boolean
  exited: boolean
}

/** Why a start failed, as the person reads it: never the server's own output, which can hold a value. */
class StartFailed extends Error {}

type Request = Extract<JSONRPCMessage, { method: string; id: string | number }>
const isRequest = (message: JSONRPCMessage): message is Request => "method" in message && "id" in message
const isAnswer = (message: JSONRPCMessage): message is Extract<JSONRPCMessage, { result: unknown }> => "result" in message

/** The protocol version a client's `initialize` asks for, which its kept answer is filed under. */
function versionOf(request: Request): string {
  return String(request.params?.protocolVersion ?? "")
}

/** A request's answer from what its server answered the same request with before. */
function keptAnswer(id: string | number, result: KeptAnswer): JSONRPCMessage {
  return { jsonrpc: "2.0", id, result }
}

export class LazyStdio {
  readonly #name: string
  readonly #key: string
  readonly #command: string
  readonly #spawn: () => Promise<HostStdioTransport>
  readonly #deps: LazyStdioDeps
  #process: Process | undefined
  /** What the client said as it connected, which a start says to the server in its place. */
  #hello: Request | undefined
  #initialized = false
  #ids = 0
  #closed = false
  /** A launch counts one failed start against its server, however many times its harness asked. */
  #counted = false

  /** `spawn` makes the server's transport, its values read then; it throws for a value that isn't saved. */
  constructor(name: string, definition: StdioDefinition, spawn: () => Promise<HostStdioTransport>, deps: LazyStdioDeps) {
    this.#name = name
    this.#key = stdioKey(definition)
    this.#command = definition.command
    this.#spawn = spawn
    this.#deps = deps
  }

  get key(): string {
    return this.#key
  }

  /** Whether its process runs now. */
  get running(): boolean {
    return this.#process !== undefined && !this.#process.exited
  }

  /** Whether a launch can answer its harness's handshake from what's kept, without starting it. */
  async known(): Promise<boolean> {
    return Object.keys((await this.#deps.listings.get(this.#key))?.hello ?? {}).length > 0
  }

  /**
   * One message from the harness: its answer, or undefined for a notification. A request that needs the server waits
   * for its start; one whose start failed is answered with why.
   */
  async handle(message: JSONRPCMessage, signal: AbortSignal): Promise<JSONRPCMessage | undefined> {
    // An answer of the harness's to a request of the server's: Mako answers those itself, so there are none to pass on.
    if (!("method" in message)) return undefined
    if (!isRequest(message)) {
      if (message.method === "notifications/initialized") this.#initialized = true
      if (this.running) await this.#process!.transport.send(message).catch(() => undefined)
      return undefined
    }
    const each = message
    if (each.method === "initialize") return this.#initialize(each, signal)
    if (!this.#hello) return this.#early(each, signal)
    if (!this.running) {
      const kept = await this.#kept(each)
      if (kept) return keptAnswer(each.id, kept)
    }
    let process: Process
    try {
      process = await this.#start(signal)
    } catch (error) {
      if (error instanceof StartFailed) return { jsonrpc: "2.0", id: each.id, error: { code: NOT_STARTED, message: `${this.#name} didn't start: ${error.message}.` } }
      throw error
    }
    let answer: JSONRPCMessage
    try {
      answer = await this.#ask(process, message, signal)
    } catch (error) {
      if (error instanceof StartFailed) return { jsonrpc: "2.0", id: each.id, error: { code: NOT_STARTED, message: `${this.#name} didn't answer: ${error.message}.` } }
      throw error
    }
    if (KEPT_LISTS.has(each.method) && !each.params?.cursor && isAnswer(answer)) void this.#keepList(each.method, answer.result)
    return answer
  }

  /** Starts it now where nothing is kept to answer its harness's handshake with: a harness that doesn't wait (Grok) finds it up. */
  async warm(): Promise<void> {
    if (await this.known()) return
    await this.#start(AbortSignal.timeout(HELLO_MS), { hello: false }).catch(() => undefined)
  }

  /** What's kept that answers `request` without the server: a ping, or a list's first page. */
  async #kept(request: Request): Promise<KeptAnswer | undefined> {
    if (request.method === "ping") return {}
    if (!KEPT_LISTS.has(request.method) || request.params?.cursor) return undefined
    return (await this.#deps.listings.get(this.#key))?.lists[request.method]
  }

  async #initialize(request: Request, signal: AbortSignal): Promise<JSONRPCMessage> {
    // A client that starts over: the server it had started answers `initialize` once, so a new one starts if needed.
    if (this.#hello) await this.#stop()
    this.#hello = request
    this.#initialized = false
    const kept = (await this.#deps.listings.get(this.#key))?.hello[versionOf(request)]
    // A process started for what was asked before (`#early`) hears this handshake itself.
    if (kept && !this.running) return keptAnswer(request.id, kept)
    try {
      const process = await this.#start(signal, { hello: false })
      const answer = await this.#greet(process, request, signal)
      process.hello = Promise.resolve()
      return answer
    } catch (error) {
      if (error instanceof StartFailed) return { jsonrpc: "2.0", id: request.id, error: { code: NOT_STARTED, message: `${this.#name} didn't start: ${error.message}.` } }
      throw error
    }
  }

  /**
   * A request before the client's `initialize`: answered as its server answered it last, or by its server, which starts
   * for it without a handshake (as it would under its harness) and is greeted when the client's comes.
   */
  async #early(request: Request, signal: AbortSignal): Promise<JSONRPCMessage> {
    if (!this.running) {
      const kept = (await this.#deps.listings.get(this.#key))?.early?.[request.method]
      if (kept) return { jsonrpc: "2.0", id: request.id, ...kept }
    }
    let answer: JSONRPCMessage
    try {
      answer = await this.#ask(await this.#start(signal, { hello: false }), request, AbortSignal.any([signal, AbortSignal.timeout(HELLO_MS)]))
    } catch (error) {
      if (error instanceof StartFailed) return { jsonrpc: "2.0", id: request.id, error: { code: NOT_STARTED, message: `${this.#name} didn't start: ${error.message}.` } }
      throw error
    }
    const reply: KeptReply | undefined = isAnswer(answer) ? { result: answer.result } : "error" in answer ? { error: { code: answer.error.code, message: answer.error.message } } : undefined
    if (reply) void this.#deps.listings.update(this.#key, (listing) => ({ ...listing, early: { ...listing.early, [request.method]: reply } }))
    return answer
  }

  /** Its process, started if it isn't, and past its handshake unless `hello` is false (the client's own is under way). */
  #start(signal: AbortSignal, options: { hello?: boolean } = {}): Promise<Process> {
    if (this.#closed) return Promise.reject(new Error("This task grant is no longer active"))
    const running = this.#process
    if (running && !running.exited) return options.hello === false ? Promise.resolve(running) : running.hello.then(() => running)
    return this.#launch(signal, options.hello !== false)
  }

  async #launch(signal: AbortSignal, hello: boolean): Promise<Process> {
    const transport = await this.#spawn()
    const process: Process = { transport, answers: new Map(), hello: Promise.resolve(), greeted: false, exited: false }
    this.#process = process
    transport.onmessage = (message) => this.#heard(process, message)
    transport.onclose = () => {
      process.exited = true
      if (this.#process === process) this.#process = undefined
      for (const pending of process.answers.values()) pending.reject(new StartFailed(process.greeted ? "it exited while answering" : "it exited before answering"))
      process.answers.clear()
    }
    try {
      await transport.start()
    } catch (error) {
      this.#process = undefined
      throw await this.#failed(/ENOENT/.test(errorMessage({ error })) ? `its command ${basename(this.#command)} wasn't found` : "its process couldn't be started")
    }
    hostLog("tools", "started a stdio server", { server: this.#name, lazily: hello })
    if (!hello) return process
    const said = this.#hello
    if (!said) {
      await this.#stop()
      throw new Error("No client has connected to this server")
    }
    // The harness's handshake was answered from what was kept: the server hears it now, as the harness said it.
    process.hello = (async () => {
      await this.#greet(process, { ...said, id: `mako:${++this.#ids}` }, signal)
      if (this.#initialized) await transport.send({ jsonrpc: "2.0", method: "notifications/initialized" })
      void this.#refresh(process)
    })()
    process.hello.catch(() => undefined)
    await process.hello
    return process
  }

  /**
   * Says `initialize` to a process just started and keeps its answer. A server that exits, errs or doesn't answer in
   * time has failed to start, which counts against it; a harness that hung up meanwhile hasn't.
   */
  async #greet(process: Process, request: Request, signal: AbortSignal): Promise<JSONRPCMessage> {
    const late = AbortSignal.timeout(HELLO_MS)
    let answer: JSONRPCMessage
    try {
      answer = await this.#ask(process, request, AbortSignal.any([signal, late]))
    } catch (error) {
      if (signal.aborted && !late.aborted) {
        await this.#stop()
        throw error
      }
      throw await this.#failed(error instanceof StartFailed ? error.message : "it didn't answer in time")
    }
    if (!isAnswer(answer)) throw await this.#failed("it answered its start with an error")
    process.greeted = true
    void this.#deps.failures?.forget(this.#key)
    void this.#deps.listings.update(this.#key, (listing) => ({ ...listing, hello: { ...listing.hello, [versionOf(request)]: answer.result } }))
    return answer
  }

  /** After a start the handshake skipped, each list kept is asked again, so the next launch lists what it has now. */
  async #refresh(process: Process): Promise<void> {
    const kept = await this.#deps.listings.get(this.#key)
    for (const method of Object.keys(kept?.lists ?? {})) {
      const answer = await this.#ask(process, { jsonrpc: "2.0", id: `mako:${++this.#ids}`, method, params: {} }, AbortSignal.timeout(HELLO_MS)).catch(() => undefined)
      if (answer && isAnswer(answer)) await this.#keepList(method, answer.result)
    }
  }

  async #keepList(method: string, result: KeptAnswer): Promise<void> {
    await this.#deps.listings.update(this.#key, (listing) => ({ ...listing, lists: { ...listing.lists, [method]: result } }))
  }

  /** Sends `request` and waits for its answer, or for the request's end. */
  #ask(process: Process, request: Request, signal: AbortSignal): Promise<JSONRPCMessage> {
    const id = request.id
    return new Promise<JSONRPCMessage>((resolve, reject) => {
      if (signal.aborted) return reject(signal.reason)
      const abort = () => {
        process.answers.delete(id)
        reject(signal.reason)
      }
      signal.addEventListener("abort", abort, { once: true })
      process.answers.set(id, {
        resolve: (message) => { signal.removeEventListener("abort", abort); resolve(message) },
        reject: (error) => { signal.removeEventListener("abort", abort); reject(error) },
      })
      process.transport.send(request).catch((error: Error) => {
        process.answers.delete(id)
        signal.removeEventListener("abort", abort)
        reject(new StartFailed(`it couldn't be written to (${error.message.slice(0, 80)})`))
      })
    })
  }

  /** A message of the server's: an answer to a request, or a request of its own, which Mako answers. */
  #heard(process: Process, message: JSONRPCMessage): void {
    if (!("method" in message)) {
      if (!("id" in message) || message.id === undefined) return
      process.answers.get(message.id)?.resolve(message)
      process.answers.delete(message.id)
      return
    }
    if (!isRequest(message)) return
    if (message.method === "roots/list" && this.#deps.cwd) {
      // As its harness would answer: the folder it works in.
      void process.transport.send({ jsonrpc: "2.0", id: message.id, result: { roots: [{ uri: pathToFileURL(this.#deps.cwd).href, name: basename(this.#deps.cwd) }] } }).catch(() => undefined)
      return
    }
    void process.transport.send({ jsonrpc: "2.0", id: message.id, error: { code: NOT_THROUGH_MAKO, message: "Not available through Mako's endpoint" } }).catch(() => undefined)
    void this.#deps.listings.update(this.#key, (listing) => ({ ...listing, asks: true }))
  }

  /** Counts a failed start against the server, and gives the error its request is answered with. */
  async #failed(reason: string): Promise<StartFailed> {
    hostLog("tools", "a stdio server didn't start", { server: this.#name, reason })
    if (!this.#counted) await this.#deps.failures?.failed(this.#key, this.#name, reason).catch(() => undefined)
    this.#counted = true
    const process = this.#process
    this.#process = undefined
    await process?.transport.close().catch(() => undefined)
    return new StartFailed(reason)
  }

  async #stop(): Promise<void> {
    const process = this.#process
    this.#process = undefined
    await process?.transport.close().catch(() => undefined)
  }

  /** Stops its process, and everything it started; nothing starts it again. */
  async close(): Promise<void> {
    this.#closed = true
    await this.#stop()
  }
}
