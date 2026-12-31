import { z } from "zod"

export const FileGrantSchema = z.lazy(() => z.object({ url: z.url(), expiresAt: z.number().optional() }))
export type FileGrant = z.infer<typeof FileGrantSchema>
const MAX_AGE = 30 * 60_000
const MAX_OWNERS = 128

/** A desktop or browser shares one request for the address of an owner's signed files. */
export class FileOrigins {
  readonly #held = new Map<string, { until: number; origin: Promise<string> }>()

  get(key: string, ask: () => Promise<FileGrant>): Promise<string> {
    const now = Date.now()
    const held = this.#held.get(key)
    if (held && now < held.until) return held.origin
    const origin = ask().then(({ url, expiresAt }) => {
      if (expiresAt !== undefined) {
        if (expiresAt <= Date.now()) throw new Error("The file address expired. Try again.")
        entry.until = Math.min(entry.until, expiresAt)
      }
      return url.endsWith("/") ? url : `${url}/`
    })
    const entry = { until: now + MAX_AGE, origin }
    this.#held.delete(key)
    this.#held.set(key, entry)
    if (this.#held.size > MAX_OWNERS) this.#held.delete(this.#held.keys().next().value!)
    origin.catch(() => this.forget(key, origin))
    return origin
  }

  /** A late refusal belongs only to the address that received it. */
  forget(key: string, origin: Promise<string>): void {
    if (this.#held.get(key)?.origin === origin) this.#held.delete(key)
  }
}
