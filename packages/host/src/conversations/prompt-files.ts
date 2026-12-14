import { z } from "zod"
import { openStaged, REATTACH } from "../base/staged-attachments.js"
import { hashPromptSource, readPromptRange } from "../base/prompt-file.js"
import { AdmissionRefusedError, CloudRecoveryError, HostCallTimeoutError, RuntimeDisconnectedError } from "../contracts/host-connection.js"
import { INLINE_PROMPT_BYTES, PROMPT_CHUNK, PROMPT_FILE_BYTES, separatePromptFiles, type PromptUpload } from "../contracts/prompt-attachments.js"
import type { PromptAttachment } from "../contracts/providers-acp.js"
import { decodeRuntimeValue, type EncodedValue } from "../contracts/runtime-value.js"
import type { LiveAssets } from "./live-assets.js"

export type UploadCall = (channel: "mako:prompt-upload", args: [PromptUpload]) => Promise<EncodedValue>
const Planned = z.lazy(() => z.object({ missing: z.array(z.number().int().nonnegative()).max(Math.ceil(PROMPT_FILE_BYTES / PROMPT_CHUNK)) }))
const Received = z.lazy(() => z.object({ received: z.number() }))
const Finished = z.lazy(() => z.object({ ready: z.string() }))
const TOO_LARGE = "This message is too large. Shorten the text or attach files up to 256 MB each."
const UPDATE = "The destination could not prepare the attachment. Check its space and update Mako there before trying again."

type Source = { staged?: string; owner?: Pick<LiveAssets, "openRetained">; upload?: UploadCall; moving?: boolean; editing?: Set<string> }
type Read = (offset: number, length: number) => Promise<Buffer>

/** The receiver can only request offsets in this already-open file. A range reply never admits a message. */
async function uploadFile(upload: UploadCall, size: number, read: Read, expected?: string) {
  const { digest, hashes } = await hashPromptSource(read, size, { pieces: true })
  if (expected && expected !== digest) throw new AdmissionRefusedError(REATTACH)
  const call = async (command: PromptUpload) => decodeRuntimeValue(await upload("mako:prompt-upload", [command]))
  try {
    const { missing } = Planned.parse(await call({ kind: "plan", size, hashes, digest }))
    let last = -1
    for (const offset of missing) {
      if (offset <= last || offset % PROMPT_CHUNK || offset >= Math.max(1, size)) throw new AdmissionRefusedError(UPDATE)
      last = offset
      const bytes = await read(offset, Math.min(PROMPT_CHUNK, size - offset))
      const answer = Received.parse(await call({ kind: "part", digest, offset, data: bytes.toString("base64") }))
      if (answer.received !== offset) throw new AdmissionRefusedError(UPDATE)
    }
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
    return { name, mimeType, size, upload: await uploadFile(source.upload, size, read, digest) }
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
    const result = await transfer(before.size, (offset, length) => readPromptRange(held, offset, length), retained?.digest)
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
  if (source.upload) left = separatePromptFiles(sources) ? 0 : Math.min(left, INLINE_PROMPT_BYTES)
  for (const [index, item] of sources.entries()) {
    const file = await prepare(item, left, source).catch((error: Error) => {
      if (error instanceof AdmissionRefusedError || error instanceof RuntimeDisconnectedError || error instanceof CloudRecoveryError) throw error
      throw new AdmissionRefusedError(REATTACH)
    })
    files[index] = file
    left -= file.data?.length ?? 0
  }
}
