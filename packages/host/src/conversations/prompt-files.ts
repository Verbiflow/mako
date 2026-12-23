import { z } from "zod"
import { mapLimit } from "@mako/protocol/map-limit"
import { openStaged, REATTACH } from "../base/staged-attachments.js"
import { hashPromptSource, readPromptRange } from "../base/prompt-file.js"
import { AdmissionRefusedError, CloudRecoveryError, HostCallTimeoutError, RuntimeDisconnectedError } from "../contracts/host-connection.js"
import { INLINE_PROMPT_BYTES, PROMPT_CHUNK, PROMPT_FILE_BYTES, separatePromptFiles, type PromptUpload } from "../contracts/prompt-attachments.js"
import type { PromptAttachment } from "../contracts/providers-acp.js"
import { decodeRuntimeValue, type EncodedValue } from "../contracts/runtime-value.js"
import type { LiveAssets } from "./live-assets.js"

export type UploadCall = {
  (channel: "mako:prompt-upload", args: [PromptUpload]): Promise<EncodedValue>
  /** Separate calls can share bytes only on the same signed-in connection, for the same owner. */
  destination?: { session: object; key: string }
}
const Planned = z.lazy(() => z.object({ missing: z.array(z.number().int().nonnegative()).max(Math.ceil(PROMPT_FILE_BYTES / PROMPT_CHUNK)) }))
const Received = z.lazy(() => z.object({ received: z.number() }))
const Finished = z.lazy(() => z.object({ ready: z.string() }))
/** Pieces of one file on their way at once: four keep a local network's round trip full, at about 6 MB held. */
export const PARTS_IN_FLIGHT = 4
const TOO_LARGE = "This message is too large. Shorten the text or attach files up to 2 GB each."
const UPDATE = "The destination could not prepare the attachment. Check its space and update Mako there before trying again."

type Source = { signal?: AbortSignal; staged?: string; owner?: Pick<LiveAssets, "openRetained">; upload?: UploadCall; moving?: boolean; editing?: Set<string> }
/** A file's bytes at `offset`, read into `into` where the source reads files, which the caller keeps only until it next reads. */
type Read = (offset: number, length: number, into?: Buffer) => Promise<Buffer>

const transfers = new WeakMap<object, { active: number; jobs: Map<string, Promise<string>> }>()

function uploadState(upload: UploadCall) {
  const scope = upload.destination?.session ?? upload
  let state = transfers.get(scope)
  if (!state) {
    state = { active: 0, jobs: new Map() }
    transfers.set(scope, state)
  }
  return state
}

/** Each sender hashes its own open file. Only a verified transfer can answer another send, never an admission.
 * If the first sender leaves, the next one resumes from its own descriptor and the receiver's verified offsets. */
async function uploadFile(upload: UploadCall, size: number, read: Read, expected?: string, signal?: AbortSignal) {
  const { digest, hashes } = await hashPromptSource(read, size, { pieces: true })
  if (expected && expected !== digest) throw new AdmissionRefusedError(REATTACH)
  const { jobs } = uploadState(upload)
  const key = JSON.stringify([upload.destination?.key, digest])
  for (;;) {
    signal?.throwIfAborted()
    const running = jobs.get(key)
    if (!running) break
    let cancel!: () => void
    const stopped = new Promise<void>(resolve => { cancel = resolve })
    signal?.addEventListener("abort", cancel, { once: true })
    try {
      const ready = await Promise.race([running.catch(() => undefined), stopped])
      signal?.throwIfAborted()
      if (ready) return ready
    } finally { signal?.removeEventListener("abort", cancel) }
  }
  const job = sendFile(upload, size, read, digest, hashes, signal)
  jobs.set(key, job)
  try { return await job }
  finally { jobs.delete(key) }
}

/** The receiver can only request offsets in this already-open file. A range reply never admits a message. */
async function sendFile(upload: UploadCall, size: number, read: Read, digest: string, hashes: string[], signal?: AbortSignal) {
  const call = async (command: PromptUpload) => {
    signal?.throwIfAborted()
    return decodeRuntimeValue(await upload("mako:prompt-upload", [command]))
  }
  try {
    const { missing } = Planned.parse(await call({ kind: "plan", size, hashes, digest }))
    let last = -1
    for (const offset of missing) {
      if (offset <= last || offset % PROMPT_CHUNK || offset >= Math.max(1, size)) throw new AdmissionRefusedError(UPDATE)
      last = offset
    }
    // The receiver takes pieces in any order, one file's writes after another's, so pieces on their way overlap its
    // writing with their round trips: one at a time, a 2 GB file waited out 5,462 round trips.
    // Each piece is read into room another has done with: it's needed only until it's written as text.
    const rooms: Buffer[] = []
    await mapLimit(missing, PARTS_IN_FLIGHT, async (offset) => {
      const room = rooms.pop() ?? Buffer.allocUnsafeSlow(PROMPT_CHUNK)
      const data = (await read(offset, Math.min(PROMPT_CHUNK, size - offset), room)).toString("base64")
      rooms.push(room)
      const answer = Received.parse(await call({ kind: "part", digest, offset, data }))
      if (answer.received !== offset) throw new AdmissionRefusedError(UPDATE)
    })
    if (Finished.parse(await call({ kind: "finish", digest })).ready !== digest) throw new AdmissionRefusedError(UPDATE)
    return digest
  } catch (error) {
    // Even a lost finish leaves only bytes. The one call that can admit the message has not started.
    if (error instanceof CloudRecoveryError) throw new CloudRecoveryError(false, error.conversationId)
    if (error instanceof RuntimeDisconnectedError || error instanceof HostCallTimeoutError) throw new RuntimeDisconnectedError(false)
    throw error instanceof AdmissionRefusedError ? error : new AdmissionRefusedError(UPDATE)
  }
}

async function prepare(file: PromptAttachment, left: number, source: Source): Promise<PromptAttachment> {
  const { name, mimeType, data, path } = file
  if (path && source.editing?.has(path) && data === undefined) return { name, mimeType, path, size: file.size }
  if (file.upload && data === undefined && file.size !== undefined) return { name, mimeType, size: file.size, upload: file.upload }
  const transfer = async (size: number, read: Read, digest?: string) => {
    if (size > PROMPT_FILE_BYTES) throw new AdmissionRefusedError(TOO_LARGE)
    if (!source.moving && file.size !== undefined && size !== file.size) throw new AdmissionRefusedError(REATTACH)
    if (4 * Math.ceil(size / 3) <= left) {
      const result = await hashPromptSource(read, size, { prefix: size })
      if (digest && result.digest !== digest) throw new AdmissionRefusedError(REATTACH)
      return { name, mimeType, size, data: result.prefix.toString("base64") }
    }
    if (!source.upload) throw new AdmissionRefusedError(TOO_LARGE)
    const checkedRead: Read = (offset, length, into) => {
      source.signal?.throwIfAborted()
      return read(offset, length, into)
    }
    return { name, mimeType, size, upload: await uploadFile(source.upload, size, checkedRead, digest, source.signal) }
  }
  if (data !== undefined) {
    if (data.length % 4) throw new AdmissionRefusedError(REATTACH)
    const size = data.length / 4 * 3 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0)
    return transfer(size, async (offset, length) => {
      const piece = data.slice(offset / 3 * 4, offset / 3 * 4 + Math.ceil(length / 3) * 4)
      const bytes = Buffer.from(piece, "base64")
      if (bytes.length !== length || bytes.toString("base64") !== piece) throw new AdmissionRefusedError(REATTACH)
      return bytes
    })
  }
  if (!path) throw new AdmissionRefusedError(REATTACH)
  const retained = await source.owner?.openRetained(file)
  const held = retained?.file ?? (source.staged && await openStaged(source.staged, path))
  if (!held) throw new AdmissionRefusedError(REATTACH)
  try {
    const before = retained?.info ?? await held.stat()
    const result = await transfer(before.size, (offset, length, into) => readPromptRange(held, offset, length, into), retained?.digest)
    const after = await held.stat()
    if (after.size !== before.size || after.ctimeMs !== before.ctimeMs || after.mtimeMs !== before.mtimeMs)
      throw new AdmissionRefusedError(REATTACH)
    return result
  } finally {
    await held.close()
  }
}

/** Reserve even the largest reference before opening any file. The inline allowance is shared by all files. */
export function reserveFiles(files: PromptAttachment[], sources: readonly PromptAttachment[]) {
  for (const { name, mimeType } of sources) files.push({ name, mimeType, size: PROMPT_FILE_BYTES, upload: "0".repeat(64) })
}

export async function prepareFiles(files: PromptAttachment[], sources: readonly PromptAttachment[], left: number, source: Source) {
  if (left < 0 || sources.some(file => (file.size ?? 0) > PROMPT_FILE_BYTES)) throw new AdmissionRefusedError(TOO_LARGE)
  const state = source.upload && uploadState(source.upload)
  if (source.upload) left = separatePromptFiles(sources) ? 0 : Math.min(left, INLINE_PROMPT_BYTES)
  for (const [index, item] of sources.entries()) {
    // Bound open files, outstanding hash lists and waiters even when many Threads send at once.
    if (state && state.active >= 32) throw new AdmissionRefusedError("Try again when another file finishes transferring.")
    if (state) state.active++
    try {
      source.signal?.throwIfAborted()
      const file = await prepare(item, left, source)
      source.signal?.throwIfAborted()
      files[index] = file
      left -= file.data?.length ?? 0
    } catch (error) {
      if (source.signal?.aborted) throw new AdmissionRefusedError("Attachment transfer cancelled.")
      if (error instanceof AdmissionRefusedError || error instanceof RuntimeDisconnectedError || error instanceof CloudRecoveryError) throw error
      throw new AdmissionRefusedError(REATTACH)
    } finally { if (state) state.active-- }
  }
}
