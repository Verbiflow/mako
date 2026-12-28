import { createHash, randomUUID } from "node:crypto"
import { realpathSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { OpenCodeEvent } from "@opencode/client"
import { z } from "zod"
import { startedFor } from "../../base/started-for.js"
import { PROVIDER_MARK } from "../../base/host-environment.js"
import { environmentForExecutable } from "../../base/executable.js"
import { hostWarn } from "../../base/host-log.js"
import { errorMessage } from "../../base/error-message.js"
import { publishFile } from "../../base/published-files.js"
import type { ProviderLaunchTrace } from "../provider-launch.js"
import { startOpenCodeApi, type OpenCodeApi } from "./native-api.js"
import { configureOpenCodePoolPlugin, openCodePoolPluginFolder } from "./pool-plugin.js"
import { OpenCodeRelay, type RelayConversation, type RelayHost } from "./relay.js"
import type { OpenCodeLease, OpenCodeLeaseEnd } from "./server-lease.js"
import type { OpenCodeServers } from "./servers.js"

/** How long a shared server with no conversation left stays up for the next one. */
const LINGER_MS = 30_000
/** Conversations one shared server runs at most; one more starts another. A crash ends them all at once. */
const FOLDERS_PER_SERVER = 8
/** How long a folder's plugin has to load and say so before the conversation gets a server of its own instead. */
const HELLO_MS = 30_000
/** How long leaving waits on the server for the conversation's turn to stop and its MCP servers to go. */
const LEAVE_MS = 5_000

/** A folder as given and as its real path, so `/var` and `/private/var` are one folder. */
function spellings(folder: string): string[] {
  try {
    const real = realpathSync(folder)
    return real === folder ? [folder] : [folder, real]
  } catch {
    return [folder]
  }
}

/** What routing reads of an event: its type, the folder it names, and its data, which may name a session. */
export interface RoutedEvent {
  type: string
  location?: { directory?: string }
  data?: unknown
}

/** An event's session, and for a new one the session that started it. */
const SessionOf = z.lazy(() => z.object({ sessionID: z.string(), parentID: z.string().nullish() }))

/**
 * Which of a server's events are one conversation's: one about a session only if the session is its root or a
 * subagent started under it (OpenCode's `session.created` names the parent), and any other only if it names the
 * conversation's folder. An event that says neither is nobody's. Each conversation records what it receives, so an
 * event of another's must never reach it.
 */
export class OpenCodeEventRoute {
  readonly #folder: string[]
  readonly #sessions = new Set<string>()

  constructor(folder: string) {
    this.#folder = spellings(folder)
  }

  adopt(root: string): void {
    this.#sessions.add(root)
  }

  accepts(event: RoutedEvent): boolean {
    const of = SessionOf.safeParse(event.data)
    if (of.success) {
      const { sessionID, parentID } = of.data
      if (event.type === "session.created" && parentID && this.#sessions.has(parentID)) this.#sessions.add(sessionID)
      return this.#sessions.has(sessionID)
    }
    const directory = event.location?.directory
    return directory !== undefined && (this.#folder.includes(directory) || spellings(directory).some((spelling) => this.#folder.includes(spelling)))
  }
}

interface Subscriber<Event> {
  accepts(event: Event): boolean
  queue: Event[]
  wake?: () => void
  ended?: { error: Error }
  upstream?: Upstream<Event>
}

interface Upstream<Event> {
  abort: AbortController
  hello?: Event
}

/** What ended a stream or a subscription, as an error the driver's stream reader reports. */
function ending(reason: Error | string | undefined): Error {
  return reason instanceof Error ? reason : new Error(reason ?? "OpenCode's event stream ended")
}

/**
 * One event stream from a shared server, handed to each conversation on it filtered to its own (`OpenCodeEventRoute`).
 * Each subscription starts with the server's `server.connected`, as a stream of a server of its own does. When the
 * stream fails every subscription ends with it, and each conversation subscribes again and reconciles what it missed,
 * as it does on its own server; the first to come back opens the next stream.
 */
export class OpenCodeEventFanout<Event extends RoutedEvent = OpenCodeEvent> {
  readonly #subscribers = new Set<Subscriber<Event>>()
  #upstream?: Upstream<Event>
  readonly #open: (signal: AbortSignal) => AsyncIterable<Event>

  constructor(open: (signal: AbortSignal) => AsyncIterable<Event>) {
    this.#open = open
  }

  async *subscribe(accepts: (event: Event) => boolean, signal: AbortSignal): AsyncGenerator<Event> {
    const subscriber: Subscriber<Event> = { accepts, queue: [] }
    const abort = () => {
      subscriber.ended ??= { error: ending(signal.reason) }
      subscriber.wake?.()
    }
    signal.addEventListener("abort", abort, { once: true })
    if (signal.aborted) abort()
    this.#subscribers.add(subscriber)
    try {
      this.#join(subscriber)
      for (;;) {
        const next = subscriber.queue.shift()
        if (next) {
          yield next
          continue
        }
        if (subscriber.ended) throw subscriber.ended.error
        await new Promise<void>((resolve) => { subscriber.wake = resolve })
        subscriber.wake = undefined
      }
    } finally {
      signal.removeEventListener("abort", abort)
      this.#subscribers.delete(subscriber)
      // Nobody left to read it: a later subscriber opens a new one.
      if (![...this.#subscribers].some((other) => other.upstream === subscriber.upstream)) subscriber.upstream?.abort.abort()
    }
  }

  #join(subscriber: Subscriber<Event>): void {
    const upstream = this.#upstream && !this.#upstream.abort.signal.aborted ? this.#upstream : this.#start()
    subscriber.upstream = upstream
    if (upstream.hello) this.#deliver(subscriber, upstream.hello)
  }

  #deliver(subscriber: Subscriber<Event>, event: Event): void {
    subscriber.queue.push(event)
    subscriber.wake?.()
  }

  #start(): Upstream<Event> {
    const upstream: Upstream<Event> = { abort: new AbortController() }
    this.#upstream = upstream
    void (async () => {
      let error = ending(undefined)
      try {
        for await (const event of this.#open(upstream.abort.signal)) {
          const mine = [...this.#subscribers].filter((subscriber) => subscriber.upstream === upstream)
          if (!upstream.hello) {
            if (event.type !== "server.connected") throw new Error("OpenCode's event stream did not open")
            upstream.hello = event
            for (const subscriber of mine) this.#deliver(subscriber, event)
            continue
          }
          for (const subscriber of mine) if (subscriber.accepts(event)) this.#deliver(subscriber, event)
        }
      } catch (caught) {
        error = caught instanceof Error ? caught : ending(String(caught))
      }
      upstream.abort.abort()
      if (this.#upstream === upstream) this.#upstream = undefined
      for (const subscriber of this.#subscribers) if (subscriber.upstream === upstream) {
        subscriber.ended ??= { error }
        subscriber.wake?.()
      }
    })()
    return upstream
  }
}

/** One start's ask of the pool: its folder, the server it needs, and what its folder's plugin asks the relay for. */
export interface OpenCodeLeaseInput {
  command: string
  folder: string
  /** The server's environment: the account's, with the access tier's config, and nothing of one conversation's. */
  env: NodeJS.ProcessEnv
  conversation: RelayConversation
  /** Where the plugin records each request the model was sent (`openCodeRequestsFolder`). */
  requests?: string
  conversationId: string
  trace: ProviderLaunchTrace
  signal?: AbortSignal
  fetch?: typeof globalThis.fetch
}

interface Shared {
  key: string
  ready: Promise<{ api: OpenCodeApi; host: RelayHost; events: OpenCodeEventFanout; pluginFolder: string }>
  /** The folders it runs, each by its spellings; reserved before the server is up. */
  folders: Set<string[]>
  /** Takes no new conversation: one was killed on it, or it is closing. */
  retired: boolean
  exited: boolean
  linger?: NodeJS.Timeout
  tokens: string
}

function poolKey(command: string, env: NodeJS.ProcessEnv): string {
  const entries = Object.entries(env).filter(([, value]) => value !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  return createHash("sha256").update(JSON.stringify([command, entries])).digest("hex")
}

/**
 * OpenCode servers that run several conversations each, one per folder: one server per build, account and access
 * tier, instead of one per conversation, which at 8 conversations took about 2.6 GB against 0.27 GB (2.5.1,
 * 2026-12-20). What differs between conversations stays out of the server: each folder's plugin asks Mako's relay
 * for its conversation's shell environment, primer and gate (`pool-plugin.ts`, `relay.ts`), and its MCP servers are
 * added at its folder. A conversation whose folder the plugin can't serve that way gets a server of its own.
 */
export class OpenCodePool {
  readonly #relay: OpenCodeRelay
  readonly #servers = new Map<string, Shared[]>()
  /** Servers whose plugin loaded without the hooks a shared server needs: their conversations get their own. */
  readonly #refused = new Set<string>()

  readonly #processes: OpenCodeServers
  readonly #lingerMs: number
  readonly #helloMs: number

  constructor(servers: OpenCodeServers, options: { relay?: OpenCodeRelay; lingerMs?: number; helloMs?: number } = {}) {
    this.#processes = servers
    this.#relay = options.relay ?? new OpenCodeRelay()
    this.#lingerMs = options.lingerMs ?? LINGER_MS
    this.#helloMs = options.helloMs ?? HELLO_MS
  }

  /** A place for the conversation's folder on a shared server, or nothing when it needs a server of its own. */
  async lease(input: OpenCodeLeaseInput): Promise<OpenCodeLease | undefined> {
    const key = poolKey(input.command, input.env)
    if (this.#refused.has(key)) return undefined
    const folder = spellings(input.folder)
    const server = this.#pick(key, folder, input)
    server.folders.add(folder)
    clearTimeout(server.linger)
    let leaving = () => {
      server.folders.delete(folder)
      this.#idle(server)
    }
    try {
      const signal = input.signal ?? new AbortController().signal
      const { api, host, events, pluginFolder } = await abortable(server.ready, signal)
      const part = randomUUID()
      host.register(input.folder, { ...input.conversation, env: { ...input.conversation.env, [PROVIDER_MARK]: part } })
      const registered = leaving
      leaving = () => {
        host.release(input.folder)
        registered()
      }
      const watch = api.newWatch()
      const hooks = await watch.step("Mako's plugin", (async () => {
        // Asking for the folder loads it, and Mako's plugin with it.
        void api.client.plugin.list({ location: { directory: input.folder } }, { signal }).catch(() => {})
        return host.hello(input.folder, AbortSignal.any([signal, AbortSignal.timeout(this.#helloMs)]))
      })()).catch((error) => {
        if (signal.aborted) watch.dispose()
        signal.throwIfAborted()
        hostWarn("opencode", "a shared server's plugin did not load in the folder", { conversation: input.conversationId, error: errorMessage({ error }) })
        return undefined
      })
      // The first folder to load has read the token's file; it is gone either way.
      void rm(server.tokens, { recursive: true, force: true }).catch(() => {})
      if (!hooks?.shell || !hooks.context || !hooks.tool) {
        watch.dispose()
        if (hooks) {
          this.#refused.add(key)
          hostWarn("opencode", "this OpenCode's plugins can't keep conversations apart; each gets its own server", { hooks: JSON.stringify(hooks) })
        }
        leaving()
        return undefined
      }
      return this.#lease(server, api, host, events, watch, pluginFolder, input, part, leaving)
    } catch (error) {
      leaving()
      throw error
    }
  }

  /** Ends every shared server now; their conversations see them exit. */
  async close(): Promise<void> {
    const all = [...this.#servers.values()].flat()
    await Promise.all(all.map((server) => this.#end(server)))
  }

  /** A running or starting server for the key with room for the folder, or a new one. */
  #pick(key: string, folder: string[], input: OpenCodeLeaseInput): Shared {
    const list = this.#servers.get(key) ?? []
    const found = list.find((server) => !server.retired && !server.exited && server.folders.size < FOLDERS_PER_SERVER
      && ![...server.folders].some((held) => held.some((spelling) => folder.includes(spelling))))
    if (found) return found
    const server = this.#start(key, input)
    this.#servers.set(key, [...list, server])
    return server
  }

  #start(key: string, input: OpenCodeLeaseInput): Shared {
    // `ready` reads the server only once it has awaited, after the object exists.
    const server: Shared = { key, folders: new Set(), retired: false, exited: false, tokens: "", ready: this.#boot(input, () => server) }
    void server.ready.catch(() => {})
    return server
  }

  async #boot(input: OpenCodeLeaseInput, self: () => Shared): Promise<Awaited<Shared["ready"]>> {
    const tokens = await mkdtemp(join(tmpdir(), "mako-opencode-pool-token-"))
    const server = self()
    server.tokens = tokens
    let api: OpenCodeApi | undefined
    const host = await this.#relay.open(async (sessionID) => {
      if (!api) return undefined
      const session = await api.client.session.get({ sessionID }, { signal: AbortSignal.timeout(LEAVE_MS) })
      return { directory: session.location.directory, parentID: session.parentID ?? undefined }
    })
    try {
      const tokenFile = join(tokens, "token")
      await publishFile(tokenFile, host.token, { mode: 0o600, exclusive: true })
      const pluginFolder = await openCodePoolPluginFolder()
      const env = { ...input.env }
      configureOpenCodePoolPlugin(env, pluginFolder, { relay: host.url, tokenFile, ...input.requests && { requests: input.requests } })
      // Its own life, not the first conversation's: a start that conversation cancels leaves it for the others.
      api = await startOpenCodeApi({
        command: input.command, cwd: input.folder, env, conversationId: "opencode-pool", trace: input.trace, servers: this.#processes, fetch: input.fetch,
        watches: FOLDERS_PER_SERVER,
      })
      api.watch.dispose()
      const started = api
      void started.exited.then(() => {
        server.exited = true
        this.#forget(server, host)
      })
      return { api, host, pluginFolder, events: new OpenCodeEventFanout((signal) => started.client.event.subscribe({ signal })) }
    } catch (error) {
      this.#forget(server, host)
      throw error
    }
  }

  #lease(server: Shared, api: OpenCodeApi, host: RelayHost, events: OpenCodeEventFanout, watch: OpenCodeApi["watch"], pluginFolder: string, input: OpenCodeLeaseInput, part: string, leaving: () => void): OpenCodeLease {
    const folder = input.folder
    const route = new OpenCodeEventRoute(folder)
    const ended = new AbortController()
    let root: string | undefined
    const added = new Set<string>()
    let end: (value: OpenCodeLeaseEnd) => void = () => {}
    const exited = new Promise<OpenCodeLeaseEnd>((resolve) => { end = resolve })
    void api.exited.then(end)
    let left: Promise<void> | undefined
    const owner = startedFor(input.conversation.env)
    if (owner) api.share(part, owner)
    const leave = (reason?: string) => left ??= (async () => {
      // From here its plugin answers nothing for the folder: a turn still running can't call a tool or reach its model.
      host.release(folder)
      if (!server.exited) {
        const signal = AbortSignal.timeout(LEAVE_MS)
        const location = { directory: folder }
        if (root) await api.client.session.interrupt({ sessionID: root }, { signal }).catch(() => {})
        await api.endPart(part, async () => {
          await Promise.all([...added].map((name) => api.client.mcp.remove({ server: name, location }, { signal }).catch(() => {})))
          // The folder's own MCP servers would stay for as long as the server runs for others.
          await api.client.debug.location.evict({ location }, { signal }).catch(() => {})
        })
      }
      watch.dispose()
      ended.abort(new Error("The conversation left its OpenCode server"))
      end({ code: null, signal: null, memory: false, ...reason && { reason } })
      leaving()
    })()
    return {
      client: api.client,
      watch,
      newWatch: api.newWatch,
      info: api.info,
      signal: AbortSignal.any([api.signal, ended.signal]),
      exited,
      stderr: api.stderr,
      pluginFolder,
      events: (signal) => events.subscribe((event) => route.accepts(event), AbortSignal.any([signal, ended.signal])),
      adopt(session) {
        root = session
        route.adopt(session)
        host.adopt(folder, session)
      },
      added(names) {
        for (const name of names) added.add(name)
      },
      close: () => leave(),
      kill(reason) {
        server.retired = true
        return leave(reason)
      },
    }
  }

  /** A server nobody runs on closes after a while, or at once once it takes nobody new. */
  #idle(server: Shared): void {
    if (server.folders.size) return
    clearTimeout(server.linger)
    if (server.retired || server.exited) {
      void this.#end(server)
      return
    }
    server.linger = setTimeout(() => { void this.#end(server) }, this.#lingerMs)
    server.linger.unref()
  }

  async #end(server: Shared): Promise<void> {
    server.retired = true
    clearTimeout(server.linger)
    const ready = await server.ready.catch(() => undefined)
    if (!ready) return
    this.#forget(server, ready.host)
    await ready.api.close().catch((error) => {
      hostWarn("opencode", "a shared server did not close", { error: errorMessage({ error }) })
    })
  }

  #forget(server: Shared, host: RelayHost): void {
    server.retired = true
    host.close()
    const list = this.#servers.get(server.key)?.filter((other) => other !== server) ?? []
    if (list.length) this.#servers.set(server.key, list)
    else this.#servers.delete(server.key)
    if (server.tokens) void rm(server.tokens, { recursive: true, force: true }).catch(() => {})
  }
}

function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener("abort", abort, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort))
  })
}

/**
 * The environment a conversation's shells start with on a shared server: what its own server would have run with and
 * passed on, without OpenCode's password and inline config, which are the server's.
 */
export function openCodeShellEnvironment(command: string, env: NodeJS.ProcessEnv): Record<string, string> {
  const shell = environmentForExecutable(command, env)
  for (const name of ["OPENCODE_PASSWORD", "OPENCODE_SERVER_PASSWORD", "OPENCODE_CONFIG_CONTENT"]) delete shell[name]
  if (env.MAKO_OPENCODE_ZEN === "1") delete shell.OPENCODE_API_KEY
  return Object.fromEntries(Object.entries(shell).filter((entry): entry is [string, string] => entry[1] !== undefined))
}
