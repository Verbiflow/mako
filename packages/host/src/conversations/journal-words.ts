import { Worker } from "node:worker_threads"
import { redactSharedText } from "@mako/protocol/shares"
import { scrubSecrets } from "@mako/sessions/process-log"
import { z } from "zod"
import { maskWritten } from "../base/written-mask.js"
import { workerLimits } from "../base/worker-limits.js"

/** Each prompt and each final reply is cut to this, so a long paste can't crowd out the rest. */
const PART_CHARS = 600
/** A batch's reads end by then; a journal not reached gives no words this time and is read on a later sweep. */
const READ_TIMEOUT_MS = 60_000

/**
 * What a Thread's index row may say of it: the person's saved values masked, then every credential shape a shared
 * Thread masks (keys, tokens, private keys, a URL's password) and home folders as `~`.
 */
export function maskedWords(text: string): string {
  return redactSharedText(scrubSecrets(maskWritten(text)))
}

/** The words a row carries, from a journal's turns: each masked whole, then cut, newest first, up to `limit`. */
export function wordsOf(turns: readonly string[], limit: number): string | undefined {
  const parts: string[] = []
  let used = 0
  for (const turn of turns) {
    if (used >= limit) break
    const line = maskedWords(turn).replace(/\s+/g, " ").trim().slice(0, PART_CHARS)
    if (!line) continue
    parts.push(line)
    used += line.length + 1
  }
  return parts.join("\n").slice(0, limit) || undefined
}

const ReadSchema = z.lazy(() => z.array(z.array(z.string()).nullable()))

/**
 * Each journal's words, read off the host's thread (one of 444 MB takes over 100 ms) and masked on it, where the
 * person's saved values are known. A failed or timed-out batch gives none, to be tried again on a later sweep.
 */
export function journalWords(paths: readonly string[], limit: number): Promise<(string | undefined)[]> {
  if (!paths.length) return Promise.resolve([])
  return new Promise((resolve) => {
    const worker = new Worker(new URL("./journal-words-worker.js", import.meta.url), {
      workerData: { paths: [...paths] }, resourceLimits: workerLimits({ maxOldGenerationSizeMb: 64 }),
    })
    let settled = false
    const finish = (turns: (readonly string[] | null)[] | undefined) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      void worker.terminate()
      resolve(paths.map((_, at) => {
        const read = turns?.[at]
        return read ? wordsOf(read, limit) : undefined
      }))
    }
    const timer = setTimeout(() => finish(undefined), READ_TIMEOUT_MS)
    timer.unref?.()
    worker.once("message", (value) => finish(ReadSchema.safeParse(value).data))
    worker.once("error", () => finish(undefined))
    worker.once("exit", () => finish(undefined))
  })
}
