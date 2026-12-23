import { createHash } from "node:crypto"
import type { FileHandle } from "node:fs/promises"
import { PROMPT_CHUNK } from "../contracts/prompt-attachments.js"

/** `length` bytes at `offset`, into the start of `into` when given (as long as `length` at least), so a reader reuses it. */
export async function readPromptRange(file: FileHandle, offset: number, length: number, into?: Buffer) {
  const bytes = into ? into.subarray(0, length) : Buffer.allocUnsafe(length)
  for (let at = 0; at < length;) {
    const { bytesRead } = await file.read(bytes, at, length - at, offset + at)
    if (!bytesRead) throw new Error("The attachment changed during transfer.")
    at += bytesRead
  }
  return bytes
}

/** Hash the opened descriptor in bounded pieces. Keep only what the caller will actually use. */
export async function hashPromptSource(read: (offset: number, length: number, into?: Buffer) => Promise<Buffer>, size: number, options: { pieces?: boolean; prefix?: number } = {}) {
  const whole = createHash("sha256")
  const hashes: string[] = []
  const prefix = Buffer.alloc(Math.min(size, options.prefix ?? 0))
  // One piece's room, read into again and again: a new one for each piece left a 2 GB file's worth for the collector.
  const into = Buffer.allocUnsafeSlow(Math.min(PROMPT_CHUNK, Math.max(size, 1)))
  for (let offset = 0; offset < Math.max(size, 1); offset += PROMPT_CHUNK) {
    const bytes = await read(offset, Math.min(PROMPT_CHUNK, size - offset), into)
    whole.update(bytes)
    if (offset < prefix.length) bytes.copy(prefix, offset)
    if (options.pieces) hashes.push(createHash("sha256").update(bytes).digest("hex"))
  }
  return { digest: whole.digest("hex"), hashes, prefix }
}

export function hashPromptFile(file: FileHandle, size: number, options?: { prefix?: number }) {
  return hashPromptSource((offset, length) => readPromptRange(file, offset, length), size, options)
}
