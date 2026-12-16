import { z } from "zod"

const Path = z.string().min(1).max(4096)
const Digest = z.string().regex(/^[a-f0-9]{64}$/)
const Bytes = z.number().int().nonnegative()
export const ScratchSelection = z.lazy(() => z.array(Path).min(1).max(256))
export const ScratchList = z.object({
  direction: z.enum(["pull", "push"]), path: Path, cursor: Bytes.optional(), revision: Digest.optional(), reason: z.string().max(500).optional(),
}).strict()
export const ScratchCopy = ScratchList.omit({ cursor: true }).extend({
  local: Path, revision: Digest, select: ScratchSelection, preview: z.boolean(), overwrite: z.boolean().optional(),
})
export const ScratchItem = z.lazy(() => z.object({
  path: Path, kind: z.enum(["file", "dir", "unsupported"]), size: Bytes, version: Digest,
}).strict())
export const ScratchPage = z.object({
  entries: z.array(ScratchItem).max(256), revision: Digest, bytes: Bytes, count: Bytes, next: Bytes.optional(),
})
export const ScratchEstimate = z.lazy(() => z.object({
  preview: z.boolean(), required: Bytes, available: Bytes, reserve: Bytes, verified: Bytes, skipped: Bytes, firstSkipped: Path.optional(),
  fitFiles: Bytes, fitPaths: z.array(Path).max(256), skippedPaths: z.array(Path).max(256), pathsTruncated: z.boolean(),
  fits: z.boolean(), advice: z.string().optional(),
}))
