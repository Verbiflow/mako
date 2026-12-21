import { PROMPT_CHUNK, type PromptUpload } from "@mako/host/contracts/prompt-attachments"
import { mapLimit } from "@mako/protocol/map-limit"
import { z } from "zod"

/**
 * One file from this browser to the computer that will read it, through the resumable prompt upload every device uses
 * (`mako:prompt-upload`): read and hashed a slice at a time, so a video is never whole in memory, and sent in pieces of
 * which the receiver asks only for what it doesn't have. What to do about an interruption is the caller's
 * (`held-files.ts`): asked again, this carries on from the pieces that arrived.
 */

/** A file by its content: the SHA-256 of all of it, and of each piece, as the receiver checks them. */
export interface FileHashes {
  digest: string
  pieces: string[]
}

/** What a computer says to a step of an upload, read where the call comes back; each step needs its own part of it. */
export const UploadAnswerSchema = z.lazy(() => z.object({ bytes: z.number(), missing: z.array(z.number().int().nonnegative()), received: z.number(), ready: z.string(), dropped: z.string() }).partial())
export type UploadAnswer = z.infer<typeof UploadAnswerSchema>
export type SendUpload = (command: PromptUpload) => Promise<UploadAnswer>

const Planned = z.lazy(() => z.object({ missing: z.array(z.number().int().nonnegative()) }))
const Received = z.lazy(() => z.object({ received: z.number() }))
const Finished = z.lazy(() => z.object({ ready: z.string() }))

/** The file on this device can't be read any more: iOS let go of the copy it gave the page, or the file changed. */
export class FileGoneError extends Error {
  constructor(name: string) {
    super(`${name} can't be read any more. Attach it again.`)
    this.name = "FileGoneError"
  }
}

const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")

async function slice(file: Blob, offset: number, name: string): Promise<ArrayBuffer> {
  try {
    const bytes = await file.slice(offset, offset + PROMPT_CHUNK).arrayBuffer()
    if (bytes.byteLength === Math.min(PROMPT_CHUNK, file.size - offset)) return bytes
  } catch {
    // Said below: whatever the browser calls it, the bytes aren't there.
  }
  throw new FileGoneError(name)
}

/**
 * Hashes a file a piece at a time. Each piece's hash is the browser's own, off this thread; the whole file's is worked
 * out here, since no browser hashes a stream, a few milliseconds between reads that let everything else run.
 */
export async function hashFile(file: Blob, name: string, signal: AbortSignal, read: (bytes: number) => void): Promise<FileHashes> {
  const { sha256 } = await import("@noble/hashes/sha2.js")
  const whole = sha256.create()
  const pieces: string[] = []
  for (let offset = 0; offset < Math.max(1, file.size); offset += PROMPT_CHUNK) {
    const bytes = await slice(file, offset, name)
    signal.throwIfAborted()
    const piece = crypto.subtle.digest("SHA-256", bytes)
    whole.update(new Uint8Array(bytes))
    pieces.push(hex(new Uint8Array(await piece)))
    read(Math.min(file.size, offset + PROMPT_CHUNK))
  }
  return { digest: hex(whole.digest()), pieces }
}

/** A piece as the call carries it, encoded by the browser off this thread. */
function encoded(bytes: ArrayBuffer): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""))
    reader.onerror = () => reject(reader.error ?? new Error("The file couldn't be read"))
    reader.readAsDataURL(new Blob([bytes]))
  })
}

/** Pieces on their way at once: never more than this, however fast the connection, so a phone holds a few megabytes. */
const MOST_AT_ONCE = 8
/** Pieces answered faster than this leave room for another; slower than `SLOW_MS`, and they are only queueing. */
const QUICK_MS = 1_500
const SLOW_MS = 4_000

/**
 * How many pieces are on their way at once, shared by every file this browser sends. More fill a fast connection's
 * round trip; on a slow one they would only wait behind each other, long enough that the connection looks dead.
 */
export class Pace {
  #most = 2
  #going = 0
  readonly #waiting: (() => void)[] = []

  get most(): number {
    return this.#most
  }

  async run<Result>(piece: () => Promise<Result>): Promise<Result> {
    while (this.#going >= this.#most) await new Promise<void>((resolve) => this.#waiting.push(resolve))
    this.#going++
    const full = this.#going >= this.#most
    const began = performance.now()
    try {
      const answer = await piece()
      const took = performance.now() - began
      if (took > SLOW_MS) this.#most = Math.max(1, Math.floor(this.#most / 2))
      else if (took < QUICK_MS && full) this.#most = Math.min(MOST_AT_ONCE, this.#most + 1)
      return answer
    } catch (error) {
      this.#most = Math.max(1, Math.floor(this.#most / 2))
      throw error
    } finally {
      this.#going--
      for (const next of this.#waiting.splice(0)) next()
    }
  }
}

/**
 * Sends what the receiver doesn't have of a file and has it checked whole. `sent` hears how much is there, first what
 * was there already. Throws the first failure, once every piece on its way has settled.
 */
export async function sendFile(file: Blob, name: string, hashes: FileHashes, send: SendUpload, pace: Pace, signal: AbortSignal, sent: (bytes: number) => void): Promise<void> {
  const { digest, pieces } = hashes
  const { missing } = Planned.parse(await send({ kind: "plan", digest, size: file.size, hashes: pieces }))
  signal.throwIfAborted()
  const length = (offset: number) => Math.min(PROMPT_CHUNK, file.size - offset)
  let there = file.size - missing.reduce((sum, offset) => sum + length(offset), 0)
  sent(there)
  // A piece that waited its turn while another failed has nothing left to send for.
  const failed = new AbortController()
  await mapLimit(missing, MOST_AT_ONCE, (offset) => pace.run(async () => {
    signal.throwIfAborted()
    failed.signal.throwIfAborted()
    try {
      const data = await encoded(await slice(file, offset, name))
      Received.parse(await send({ kind: "part", digest, offset, data }))
    } catch (error) {
      failed.abort(error)
      throw error
    }
    there += length(offset)
    if (!signal.aborted) sent(there)
  }))
  signal.throwIfAborted()
  Finished.parse(await send({ kind: "finish", digest }))
}
