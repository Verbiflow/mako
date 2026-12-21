import { mkdirSync, readFileSync, rmSync } from "node:fs"
import { dirname } from "node:path"
import { z } from "zod"
import { writeFileAtomicallySync } from "@mako/lazy/atomic-file"
import { errorMessage } from "./error-message.js"
import { hostWarn } from "./host-log.js"

const FileSchema = z.lazy(() => z.object({ version: z.literal(1), asked: z.array(z.object({ conversation: z.string(), at: z.number() })) }))

/**
 * The moves agents asked for and end their turns to wait on, kept on disk until each agent has heard how its own went.
 * A move lives in memory, so a host that stops first would leave its agent waiting on nothing: the next host reads here
 * whom it still owes word (`left`).
 */
export class AskedMoves {
  readonly #file: string | undefined
  readonly #asked = new Map<string, number>()
  /** What the last host left, whose agents haven't heard yet. */
  readonly #left = new Map<string, number>()

  /** `file`: where they're kept; in memory alone without it. */
  constructor(file: string | undefined) {
    this.#file = file
    if (!file) return
    let text: string
    try {
      text = readFileSync(file, "utf8")
    } catch {
      return
    }
    try {
      for (const { conversation, at } of FileSchema.parse(JSON.parse(text)).asked) this.#left.set(conversation, at)
    } catch (error) {
      hostWarn("moves", "the moves the last host left couldn't be read", { error: errorMessage({ error }) })
    }
  }

  /** The conversations whose move the last host left, each with when it was asked. */
  left(): [conversation: string, at: number][] {
    return [...this.#left]
  }

  isLeft(conversation: string): boolean {
    return this.#left.has(conversation)
  }

  /** Whether its agent is still owed word. */
  owed(conversation: string): boolean {
    return this.#asked.has(conversation) || this.#left.has(conversation)
  }

  asks(conversation: string): void {
    const left = this.#left.delete(conversation)
    if (this.#asked.has(conversation) && !left) return
    this.#asked.set(conversation, Date.now())
    this.#save()
  }

  /** Its agent heard how it went, or nobody is left to hear. */
  heard(conversation: string): void {
    const asked = this.#asked.delete(conversation)
    if (this.#left.delete(conversation) || asked) this.#save()
  }

  #save(): void {
    if (!this.#file) return
    const asked = [...this.#left, ...this.#asked].map(([conversation, at]) => ({ conversation, at }))
    try {
      if (!asked.length) return rmSync(this.#file, { force: true })
      mkdirSync(dirname(this.#file), { recursive: true })
      writeFileAtomicallySync(this.#file, JSON.stringify({ version: 1, asked }))
    } catch (error) {
      hostWarn("moves", "an agent's move couldn't be kept for the next start", { error: errorMessage({ error }) })
    }
  }
}
