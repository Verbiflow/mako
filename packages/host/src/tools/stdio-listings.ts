import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"
import type { Result } from "@modelcontextprotocol/sdk/types.js"
import { errorMessage } from "../base/error-message.js"
import { heavy } from "../base/heavy-packages.js"
import { hostLog } from "../base/host-log.js"
import { publishFile } from "../base/published-files.js"

/**
 * What the person's stdio MCP servers answered as they started, kept by what each server is (`stdioKey`): its
 * `initialize` result, by the protocol version its client asked for, and the first page of each list (`tools/list`,
 * `prompts/list`, `resources/list`, `resources/templates/list`). A launch that has them answers its harness's handshake
 * and listings from here and starts the server only when the agent first calls it (`LazyStdio`); a harness that
 * measures listings (agy's tool budget, `ToolListings`) reads them here instead of starting a copy to ask. Every real
 * start answers again and replaces what was kept, so a server that changed is listed as it is from its next launch.
 *
 * Nothing here is a value: a server's environment is named in its key, never stored.
 */

/** A stdio server as it is started: what runs, with what, and the names of the variables it's given. */
export interface StdioDefinition {
  command: string
  args: readonly string[]
  envNames: readonly string[]
}

/** A server's identity across launches and hosts: its command, arguments and its variables' names, never their values. */
export function stdioKey(server: StdioDefinition): string {
  return createHash("sha256").update(JSON.stringify(["stdio", server.command, server.args, [...server.envNames].sort()])).digest("hex").slice(0, 32)
}

/** The lists a client asks for on connecting, which a kept listing answers. */
export const KEPT_LISTS: ReadonlySet<string> = new Set(["tools/list", "prompts/list", "resources/list", "resources/templates/list"])

/** A JSON-RPC result a server answered with, kept as it came. */
export type KeptAnswer = Result

/** What a server answered a request its client made before `initialize`: a result, or its error. */
export type KeptReply = { result: KeptAnswer } | { error: { code: number; message: string } }

export interface StdioListing {
  /** `initialize`'s result, by the `protocolVersion` the client asked for. */
  hello: Record<string, KeptAnswer>
  /** Each list's first page, by method. */
  lists: Record<string, KeptAnswer>
  /**
   * What it answered, by method, to what its client asks before `initialize` (Claude Code asks `server/discover`, which
   * most servers refuse), so that too is answered without starting it.
   */
  early?: Record<string, KeptReply>
  at: number
  /**
   * It asked its client something Mako's endpoint can't pass on (sampling, elicitation): a harness's own server that
   * does is left to that harness from then on, so it can answer.
   */
  asks?: true
}

/** A kept listing's shape; each answer in it is read again as MCP's result (`ResultSchema`). */
const ListingSchema = z.lazy(() => z.object({
  hello: z.record(z.string(), z.json()),
  lists: z.record(z.string(), z.json()),
  early: z.record(z.string(), z.json()).optional(),
  at: z.number(),
  asks: z.literal(true).optional(),
}))
const ErrorSchema = z.lazy(() => z.object({ error: z.object({ code: z.number(), message: z.string() }) }))
const AnsweredSchema = z.lazy(() => z.object({ result: z.json() }))
const FileSchema = z.lazy(() => z.object({ version: z.literal(1), listings: z.record(z.string(), z.unknown()) }))

/** Servers kept, the most recently answered staying. */
const KEPT = 64
/** A listing larger than this isn't kept: the file is written whole. */
const LISTING_BYTES = 512 * 1024
/** How long after a change the file is written, so a launch's several answers are one write. */
const WRITE_MS = 1_000

/** Where a user root keeps them, for every host on it. */
export function stdioListingsPath(userRoot: string): string {
  return join(userRoot, "mcp-stdio-listings.json")
}

export class StdioListings {
  readonly #path: string | undefined
  #kept: Promise<Map<string, StdioListing>> | undefined
  #timer: NodeJS.Timeout | undefined
  #writing = Promise.resolve()

  /** `path`: the file kept between hosts; none keeps them in memory alone. */
  constructor(path?: string) {
    this.#path = path
  }

  #read(): Promise<Map<string, StdioListing>> {
    this.#kept ??= (async () => {
      const kept = new Map<string, StdioListing>()
      if (!this.#path) return kept
      try {
        const file = FileSchema.parse(JSON.parse(await readFile(this.#path, "utf8")))
        const { ResultSchema } = await heavy.mcpTypes.load("the stdio servers' kept listings")
        const answers = (each: z.infer<typeof ListingSchema>["hello"]) => {
          const read: Record<string, KeptAnswer> = {}
          for (const [name, answer] of Object.entries(each)) {
            const parsed = ResultSchema.safeParse(answer)
            if (parsed.success) read[name] = parsed.data
          }
          return read
        }
        for (const [key, value] of Object.entries(file.listings)) {
          const listing = ListingSchema.safeParse(value)
          if (!listing.success) continue
          const early: Record<string, KeptReply> = {}
          for (const [method, reply] of Object.entries(listing.data.early ?? {})) {
            const refused = ErrorSchema.safeParse(reply)
            const answered = AnsweredSchema.safeParse(reply)
            const result = answered.success ? ResultSchema.safeParse(answered.data.result) : undefined
            if (refused.success) early[method] = { error: refused.data.error }
            else if (result?.success) early[method] = { result: result.data }
          }
          kept.set(key, { ...listing.data, hello: answers(listing.data.hello), lists: answers(listing.data.lists), early })
        }
      } catch {
        // No file yet, or a torn one: each server's next start answers again.
      }
      return kept
    })()
    return this.#kept
  }

  async get(key: string): Promise<StdioListing | undefined> {
    return (await this.#read()).get(key)
  }

  /** Keeps what a server just answered, over what was kept for it. */
  async update(key: string, change: (kept: StdioListing) => StdioListing): Promise<void> {
    const kept = await this.#read()
    const next = change(kept.get(key) ?? { hello: {}, lists: {}, at: Date.now() })
    if (Buffer.byteLength(JSON.stringify(next)) > LISTING_BYTES) return
    kept.delete(key)
    kept.set(key, { ...next, at: Date.now() })
    while (kept.size > KEPT) kept.delete(kept.keys().next().value!)
    this.#schedule()
  }

  #schedule(): void {
    if (!this.#path || this.#timer) return
    this.#timer = setTimeout(() => {
      this.#timer = undefined
      this.#writing = this.#writing.then(() => this.#write())
    }, WRITE_MS)
    this.#timer.unref()
  }

  async #write(): Promise<void> {
    if (!this.#path) return
    const kept = await this.#read()
    try {
      await publishFile(this.#path, JSON.stringify({ version: 1, listings: Object.fromEntries(kept) }), { mode: 0o600, dirMode: 0o700 })
    } catch (error) {
      hostLog("tools", "the stdio servers' listings weren't kept", { problem: errorMessage({ error }).slice(0, 200) })
    }
  }

  /** Writes what's waiting now: a host that ends keeps what its launches learned. */
  async flush(): Promise<void> {
    if (this.#timer) {
      clearTimeout(this.#timer)
      this.#timer = undefined
      this.#writing = this.#writing.then(() => this.#write())
    }
    await this.#writing
  }
}
