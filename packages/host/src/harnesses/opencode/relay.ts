import { createHash, randomBytes } from "node:crypto"
import { realpathSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { z } from "zod"
import { hostFetch } from "../../base/host-stopping.js"
import { BUILD_HOOK_SECONDS, buildWaitUrl } from "../../contracts/build-gate.js"
import type { JsonObject, JsonValue } from "../../contracts/json.js"
import { OPENCODE_SHELL_TOOLS } from "./call-plugin.js"

/** What one conversation gives its folder on a shared server, which the server's plugin asks the relay for. */
export interface RelayConversation {
  /** The environment its shells start with, as its own server would have given them. */
  env: Record<string, string>
  /** Mako's primer, added to each request its sessions send their model. */
  primer?: string
  /** Instruction files OpenCode doesn't read itself (a `CLAUDE.md`), read again for each request. */
  files: readonly string[]
  /** Its conversation server's gate (`/calls`) and the token that names the conversation there; absent, calls aren't gated. */
  gate?: { url: string; token: string }
}

/** Where a session sits, as the server that runs it says: its folder and the session that started it. */
export type SessionPlace = (sessionID: string) => Promise<{ directory: string; parentID?: string } | undefined>

/** The hooks a plugin found when it loaded in a folder. The pool runs a conversation there only with all three. */
export interface RelayHooks {
  shell: boolean
  context: boolean
  tool: boolean
}

/** How long the relay waits for a conversation's gate: under the plugin's own wait for the relay. */
const GATE_MS = 8_000
const BODY_BYTES = 32 * 1024 * 1024
/** How far up a subagent's parents the relay follows before it gives up on finding the conversation's root. */
const DEPTH = 16

/** What the plugin posts: always its folder; a session for what's asked for one; its hooks in a hello; a call to gate. */
const Request = z.lazy(() => z.object({
  folder: z.string().min(1),
  session: z.string().min(1).optional(),
  hooks: z.object({ shell: z.boolean(), context: z.boolean(), tool: z.boolean() }).optional(),
  tool_name: z.json().optional(),
  tool_input: z.json().optional(),
}))
type RelayRequest = z.infer<typeof Request>
/** A gate's answer, passed back as it came; anything else is no answer. */
const GateAnswer = z.lazy(() => z.record(z.string(), z.json()).catch({}))
const Listening = z.lazy(() => z.object({ port: z.number().int().positive() }))

/** A folder as given and as its real path, so `/var` and `/private/var` are the same folder. */
function spellings(folder: string): string[] {
  try {
    const real = realpathSync(folder)
    return real === folder ? [folder] : [folder, real]
  } catch {
    return [folder]
  }
}

function sameFolder(known: readonly string[], folder: string): boolean {
  return known.includes(folder) || spellings(folder).some((spelling) => known.includes(spelling))
}

interface Folder {
  spellings: string[]
  conversation: RelayConversation
  /** The conversation's own session, once it exists; until then no request for this folder names a session it owns. */
  root?: string
  /** Its subagents' sessions the relay has followed back to `root`. */
  sessions: Set<string>
}

/**
 * One shared server's place at the relay: the token its plugin authenticates with, and the conversation each of its
 * folders runs. A request names its folder, and any session it names must be that folder's conversation's root or a
 * subagent under it, as the server itself says (`SessionPlace`); anything else is refused.
 */
export class RelayHost {
  readonly #folders: Folder[] = []
  readonly #hellos = new Map<string, RelayHooks>()
  readonly #waiting = new Set<{ folder: string; resolve: (hooks: RelayHooks) => void }>()

  readonly token: string
  readonly url: string
  readonly close: () => void
  readonly #place: SessionPlace

  constructor(token: string, url: string, place: SessionPlace, close: () => void) {
    this.token = token
    this.url = url
    this.#place = place
    this.close = close
  }

  /** Gives `folder` to one conversation; a folder runs one conversation at a time on a server. */
  register(folder: string, conversation: RelayConversation): void {
    if (this.#find(folder)) throw new Error("This OpenCode server already runs a conversation in that folder")
    this.#folders.push({ spellings: spellings(folder), conversation, sessions: new Set() })
  }

  /** The conversation's root session, which every session a request names must be or descend from. */
  adopt(folder: string, root: string): void {
    const entry = this.#find(folder)
    if (!entry) return
    entry.root = root
    entry.sessions.clear()
  }

  /** The folder no longer runs the conversation: every request for it is refused from now on. */
  release(folder: string): void {
    const entry = this.#find(folder)
    if (entry) this.#folders.splice(this.#folders.indexOf(entry), 1)
  }

  /** What the plugin reported when it loaded in `folder`, once it has. A folder loads once in a server's life. */
  hello(folder: string, signal: AbortSignal): Promise<RelayHooks> {
    const known = [...this.#hellos].find(([spelling]) => sameFolder(spellings(folder), spelling))?.[1]
    if (known) return Promise.resolve(known)
    return new Promise((resolve, reject) => {
      const waiter = { folder, resolve: (hooks: RelayHooks) => { signal.removeEventListener("abort", abort); resolve(hooks) } }
      const abort = () => { this.#waiting.delete(waiter); reject(signal.reason) }
      if (signal.aborted) return abort()
      signal.addEventListener("abort", abort, { once: true })
      this.#waiting.add(waiter)
    })
  }

  /** Answers one plugin request, already authenticated as this server's; the status and body to send back. */
  async answer(path: string, request: RelayRequest): Promise<{ status: number; body: JsonObject }> {
    const { folder } = request
    if (path === "/hello") {
      const hooks = request.hooks
      if (!hooks) return { status: 400, body: {} }
      this.#hellos.set(folder, hooks)
      for (const waiter of this.#waiting) if (sameFolder(spellings(waiter.folder), folder)) {
        this.#waiting.delete(waiter)
        waiter.resolve(hooks)
      }
      return { status: 200, body: {} }
    }
    const entry = this.#find(folder)
    if (!entry) return { status: 403, body: {} }
    if (path === "/env") return { status: 200, body: { env: entry.conversation.env } }
    if (!request.session) return { status: 400, body: {} }
    if (!await this.#owns(entry, request.session)) return { status: 403, body: {} }
    // Released while the session was looked up.
    if (!this.#folders.includes(entry)) return { status: 403, body: {} }
    if (path === "/context") return { status: 200, body: { text: await instructions(entry.conversation) } }
    if (path === "/pre" || path === "/post")
      return { status: 200, body: await gate(entry.conversation.gate, path, { tool_name: request.tool_name ?? null, tool_input: request.tool_input ?? null }) }
    return { status: 404, body: {} }
  }

  #find(folder: string): Folder | undefined {
    const asked = spellings(folder)
    return this.#folders.find((entry) => asked.some((spelling) => entry.spellings.includes(spelling)))
  }

  /** Whether `session` is the folder's root or a subagent under it, in the folder, as the server says. */
  async #owns(entry: Folder, session: string): Promise<boolean> {
    const root = entry.root
    if (!root) return false
    if (session === root || entry.sessions.has(session)) return true
    let id = session
    for (let depth = 0; depth < DEPTH; depth++) {
      const place = await this.#place(id).catch(() => undefined)
      if (!place?.parentID || !sameFolder(entry.spellings, place.directory)) return false
      id = place.parentID
      if (id === root || entry.sessions.has(id)) {
        if (entry.root === root) entry.sessions.add(session)
        return entry.root === root
      }
    }
    return false
  }
}

/** The text the plugin adds to a request: each instruction file under its path, as OpenCode adds its own, then the primer. */
async function instructions(conversation: RelayConversation): Promise<string> {
  const files = await Promise.all(conversation.files.map(async (path) => {
    const text = await readFile(path, "utf8").catch(() => undefined)
    return text?.trim() ? `Instructions from: ${path}\n${text.trim()}` : undefined
  }))
  return [...files, conversation.primer?.trim()].filter(Boolean).join("\n\n")
}

/**
 * The conversation's own gate, posted as its own server's plugin would. One that doesn't answer leaves the call as it was.
 * A shell's call may be held there while a build waits for room on the machine (`BuildLane`), as long as it says.
 */
async function gate(to: RelayConversation["gate"], path: string, call: { tool_name: JsonValue; tool_input: JsonValue }): Promise<JsonObject> {
  if (!to) return {}
  const build = path === "/pre" && OPENCODE_SHELL_TOOLS.some((name) => name === call.tool_name)
  try {
    const response = await hostFetch(`${to.url}${path}${build ? buildWaitUrl("") : ""}`, {
      method: "POST",
      headers: { authorization: `Bearer ${to.token}`, "content-type": "application/json" },
      body: JSON.stringify(call),
      redirect: "error",
      signal: AbortSignal.timeout(build ? BUILD_HOOK_SECONDS * 1000 : GATE_MS),
    })
    return GateAnswer.parse(response.ok ? await response.json() : {})
  } catch {
    return {}
  }
}

function digest(token: string): string {
  return createHash("sha256").update(token).digest("hex")
}

/**
 * The loopback listener every shared OpenCode server's plugin asks, in this host: for its folder's shell environment,
 * its conversation's primer, and its calls' gate. Each server has its own token, which its plugin reads once from a
 * private file and deletes, so it is never in the server's environment or arguments, where any process of the same
 * user can read it. Conversations' gate tokens and Thread values never enter the shared server: the relay holds them.
 */
export class OpenCodeRelay {
  readonly #hosts = new Map<string, RelayHost>()
  #listening?: Promise<{ server: Server; url: string }>

  /** A new server's place; its token goes to the server's plugin, and nowhere else. */
  async open(place: SessionPlace): Promise<RelayHost> {
    const { url } = await (this.#listening ??= this.#listen())
    const token = randomBytes(32).toString("base64url")
    const key = digest(token)
    const host = new RelayHost(token, url, place, () => {
      this.#hosts.delete(key)
      if (!this.#hosts.size) this.#stop()
    })
    this.#hosts.set(key, host)
    return host
  }

  #stop(): void {
    const listening = this.#listening
    this.#listening = undefined
    void listening?.then(({ server }) => {
      server.close()
      server.closeAllConnections()
    }, () => {})
  }

  async #listen(): Promise<{ server: Server; url: string }> {
    const server = createServer((request, response) => { void this.#serve(request, response) })
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject)
        server.listen(0, "127.0.0.1", () => {
          server.off("error", reject)
          resolve()
        })
      })
    } catch (error) {
      this.#listening = undefined
      throw error
    }
    // The servers it answers end with the host; the relay doesn't hold the host up.
    server.unref()
    return { server, url: `http://127.0.0.1:${Listening.parse(server.address()).port}` }
  }

  async #serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const reply = (status: number, body: JsonObject = {}) => {
      if (!response.headersSent) response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body))
    }
    try {
      const bearer = /^Bearer (\S+)$/.exec(request.headers.authorization ?? "")?.[1]
      const host = bearer ? this.#hosts.get(digest(bearer)) : undefined
      // Only the plugin posts here, and never from a page: a browser's request carries an origin.
      if (request.headers.origin || !host || request.method !== "POST") {
        request.resume()
        return reply(host && !request.headers.origin ? 404 : 401)
      }
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of request) {
        const data: Buffer = chunk
        size += data.length
        if (size > BODY_BYTES) { request.destroy(); return reply(413) }
        chunks.push(data)
      }
      const asked = Request.safeParse(JSON.parse(Buffer.concat(chunks).toString("utf8")))
      if (!asked.success) return reply(400)
      const answer = await host.answer(new URL(request.url ?? "/", "http://relay").pathname, asked.data)
      reply(answer.status, answer.body)
    } catch {
      reply(400)
    }
  }
}
