import { z } from "zod"

const Hash = z.string().regex(/^[a-f0-9]{64}$/)
export const PromptAttachmentSchema = z.lazy(() => z.object({
  name: z.string(),
  mimeType: z.string(),
  size: z.number().nonnegative().optional(),
  data: z.string().optional(),
  path: z.string().optional(),
  inlineImage: z.literal(true).optional(),
  upload: Hash.optional(),
}))

/** Only the inline fast path has this budget. Larger files travel in separate resumable pieces. */
export const INLINE_PROMPT_BYTES = 700 * 1024
/** The most one attached file may be. The list of its pieces' hashes still fits one call at this size. */
export const PROMPT_FILE_BYTES = 2 * 1024 ** 3
export const PROMPT_CHUNK = 384 * 1024

/** The most of a text file, and of a PDF, a harness that reads a linked file into its prompt is given a link to. */
const LINKED_TEXT_BYTES = 256 * 1024
const LINKED_PDF_BYTES = 20 * 1024 * 1024

/** Whether a file is small enough for a harness that puts a linked file's whole content in its prompt. */
export function fitsPrompt(file: { mimeType: string; size?: number }): boolean {
  return (file.size ?? 0) <= (file.mimeType === "application/pdf" ? LINKED_PDF_BYTES : LINKED_TEXT_BYTES)
}

/** Make the same choice before admission and on a later attempt, leaving room for metadata. */
export function separatePromptFiles(files: readonly { size?: number }[]) {
  return files.reduce((sum, file) => sum + 4 * Math.ceil((file.size ?? 0) / 3), 0) > INLINE_PROMPT_BYTES - 4096
}

export const PromptUploadSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("plan"), digest: Hash, size: z.number().int().min(0).max(PROMPT_FILE_BYTES),
    hashes: z.array(Hash).max(Math.ceil(PROMPT_FILE_BYTES / PROMPT_CHUNK)) }).strict(),
  z.object({ kind: z.literal("part"), digest: Hash, offset: z.number().int().nonnegative(), data: z.string().max(4 * PROMPT_CHUNK / 3) }).strict(),
  z.object({ kind: z.literal("finish"), digest: Hash }).strict(),
  // Asked before anything is sent: a host too old to take files from a phone refuses it, so the phone can say so.
  z.object({ kind: z.literal("limits") }).strict(),
  // The person took the file out before it was all here. Its pieces are deleted now, not with tomorrow's cleaning.
  z.object({ kind: z.literal("drop"), digest: Hash }).strict(),
]))
export const PromptUploadLimitsSchema = z.lazy(() => z.object({ bytes: z.number().int().positive() }))
export type PromptUpload = z.infer<typeof PromptUploadSchema>
