import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"
import { errorMessage } from "../base/error-message.js"
import { hostLog } from "../base/host-log.js"
import { publishFile } from "../base/published-files.js"

/**
 * The person's stdio servers that didn't start, on this device, by what each is (`stdioKey`). A server that failed
 * `TRIES` launches in a row isn't started again until its wait is over (ten minutes, doubling up to a day): launches
 * leave it out, a harness's own copy of it too where Mako can say so, and Settings › Integrations › MCP servers shows
 * why with one action, Try again, which forgets the failures so the next launch starts it. A start that answers forgets
 * them as well. Only what failed is kept: a reason Mako wrote, never a server's own output, which can hold a value.
 */

/** Launches in a row a server may fail before it waits. */
export const TRIES = 3
const FIRST_WAIT_MS = 10 * 60_000
const LONGEST_WAIT_MS = 24 * 60 * 60_000
/** Servers kept: the most recently failed stay. */
const KEPT = 64

const FailureSchema = z.lazy(() => z.object({ name: z.string(), count: z.number(), at: z.number(), reason: z.string() }))
const FileSchema = z.lazy(() => z.object({ version: z.literal(1), failures: z.record(z.string(), z.unknown()) }))

export type McpFailure = z.infer<typeof FailureSchema>

/** What a server waits for: why it isn't started, and when it's tried again. */
export interface McpBackoff {
  reason: string
  failures: number
  retryAt: number
}

export function mcpFailuresPath(userRoot: string): string {
  return join(userRoot, "mcp-failures.json")
}

/** Ten minutes after the last of `TRIES` failures, then twice as long after each more, up to a day. */
function waitFor(count: number): number {
  return Math.min(FIRST_WAIT_MS * 2 ** Math.max(0, count - TRIES), LONGEST_WAIT_MS)
}

export class McpFailures {
  readonly #path: string | undefined
  readonly #now: () => number
  #kept: Promise<Map<string, McpFailure>> | undefined
  /** The failures once read: what a launch, which can't wait for the file, goes by. */
  #loaded: Map<string, McpFailure> | undefined
  #writing = Promise.resolve()

  constructor(path?: string, now: () => number = Date.now) {
    this.#path = path
    this.#now = now
    void this.#read()
  }

  #read(): Promise<Map<string, McpFailure>> {
    this.#kept ??= (async () => {
      const kept = new Map<string, McpFailure>()
      if (!this.#path) return kept
      try {
        const file = FileSchema.parse(JSON.parse(await readFile(this.#path, "utf8")))
        for (const [key, value] of Object.entries(file.failures)) {
          const failure = FailureSchema.safeParse(value)
          if (failure.success) kept.set(key, failure.data)
        }
      } catch {
        // No file yet: nothing has failed here.
      }
      this.#loaded = kept
      return kept
    })()
    return this.#kept
  }

  /** Whether `key` waits now, and why: undefined while it may be started. */
  async backoff(key: string): Promise<McpBackoff | undefined> {
    await this.#read()
    return this.backoffNow(key)
  }

  /** As `backoff`, by what's been read so far: nothing waits before the file is read. */
  backoffNow(key: string): McpBackoff | undefined {
    const failure = this.#loaded?.get(key)
    if (!failure || failure.count < TRIES) return undefined
    const retryAt = failure.at + waitFor(failure.count)
    return retryAt > this.#now() ? { reason: failure.reason, failures: failure.count, retryAt } : undefined
  }

  /** Every server that waits now, by key. */
  async waiting(): Promise<Map<string, McpBackoff>> {
    const waiting = new Map<string, McpBackoff>()
    for (const key of (await this.#read()).keys()) {
      const backoff = await this.backoff(key)
      if (backoff) waiting.set(key, backoff)
    }
    return waiting
  }

  async failed(key: string, name: string, reason: string): Promise<void> {
    const kept = await this.#read()
    const count = (kept.get(key)?.count ?? 0) + 1
    kept.delete(key)
    kept.set(key, { name, count, at: this.#now(), reason })
    while (kept.size > KEPT) kept.delete(kept.keys().next().value!)
    if (count >= TRIES) hostLog("tools", "a stdio server failed to start and waits before the next try", { server: name, failures: count, reason })
    await this.#save()
  }

  /** It started, or the person asked for it to be tried again. */
  async forget(key: string): Promise<void> {
    const kept = await this.#read()
    if (kept.delete(key)) await this.#save()
  }

  /** Forgets every failure of the server named `name`: Settings' Try again names it, not its key. */
  async forgetNamed(name: string): Promise<void> {
    const kept = await this.#read()
    let changed = false
    for (const [key, failure] of kept) if (failure.name === name) changed = kept.delete(key) || changed
    if (changed) await this.#save()
  }

  #save(): Promise<void> {
    const path = this.#path
    if (!path) return Promise.resolve()
    this.#writing = this.#writing.then(async () => {
      const kept = await this.#read()
      await publishFile(path, JSON.stringify({ version: 1, failures: Object.fromEntries(kept) }), { mode: 0o600, dirMode: 0o700 })
    }).catch((error) => hostLog("tools", "the stdio servers' failures weren't kept", { problem: errorMessage({ error }).slice(0, 200) }))
    return this.#writing
  }
}
