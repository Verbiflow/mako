import { rm } from "node:fs/promises"
import { join } from "node:path"
import type { SnapshotCatalog } from "./snapshot-catalog.js"
import { z } from "zod"
import { WorkspaceSnapshotSchema } from "../contracts/workspace-snapshots.js"
import { snapshotPayloadBytes } from "./snapshot-git.js"

const oid = z.string().regex(/^[a-f0-9]{40,64}$/)
export const SnapshotRecordSchema = WorkspaceSnapshotSchema.extend({
  gitDir: z.string(),
  head: z.string(),
  tree: oid,
  commit: oid.optional(),
  storage: z
    .object({
      kind: z.literal("private"),
      bytes: z.number().int().nonnegative(),
    })
    .optional(),
  indexDigest: z.union([
    z.literal("absent"),
    z.string().regex(/^[a-f0-9]{64}$/),
  ]),
  /** Files a writer rewrote as this checkpoint read them, which it doesn't hold: a rewind leaves each as it is. */
  unreadable: z.array(z.string()).max(32).optional(),
  retainUntil: z.number().finite().optional(),
  retiring: z.boolean().optional(),
  /** No turn names it and none will: it was refused by the turn it was taken for, or shown in a rewind's preview. */
  unnamed: z.boolean().optional(),
})
export type SnapshotRecord = z.infer<typeof SnapshotRecordSchema>
export const SnapshotRetentionPolicySchema = z.lazy(() => z.object({
  maxSnapshots: z.number().int().positive().default(1000),
  maxStorageBytes: z
    .number()
    .int()
    .positive()
    .default(1024 ** 3),
  maxSnapshotBytes: z
    .number()
    .int()
    .positive()
    .default(512 * 1024 ** 2),
  maxAgeMs: z
    .number()
    .int()
    .positive()
    .default(30 * 24 * 60 * 60 * 1000),
  previewTtlMs: z
    .number()
    .int()
    .positive()
    .default(30 * 60 * 1000),
}))
export type SnapshotRetentionPolicy = z.infer<
  typeof SnapshotRetentionPolicySchema
>
async function recordBytes(
  root: string,
  record: SnapshotRecord
): Promise<number> {
  if (record.storage) return record.storage.bytes
  try {
    return await snapshotPayloadBytes(join(root, record.id))
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return 0
    throw error
  }
}
export async function retainedSnapshotBytes(
  catalog: SnapshotCatalog,
  root: string,
  scope: string
): Promise<number> {
  let bytes = 0
  for (const record of catalog.scope(scope))
    bytes += await recordBytes(root, record)
  return bytes
}

export async function pruneSnapshotRecords({
  catalog,
  root,
  scope,
  gitDir,
  protectedIds,
  policy,
  removeRefs,
  additionalBytes = 0,
}: {
  catalog: SnapshotCatalog
  root: string
  scope: string
  gitDir: string
  protectedIds: ReadonlySet<string>
  policy: SnapshotRetentionPolicy
  additionalBytes?: number
  removeRefs: (records: readonly SnapshotRecord[]) => Promise<void>
}): Promise<number> {
  const now = Date.now()
  const protectedRecord = (record: SnapshotRecord) =>
    record.retiring || protectedIds.has(record.id) || (record.retainUntil ?? 0) > now
  // Newest first; a list the catalog replaces, never changes, as records go below.
  const records = catalog.scope(scope)
  let budget = policy.maxStorageBytes - additionalBytes
  for (const record of records) {
    if (protectedRecord(record)) budget -= await recordBytes(root, record)
  }
  const expired: SnapshotRecord[] = []
  let position = 0
  for (const record of records) {
    position++
    if (protectedRecord(record)) continue
    const bytes = await recordBytes(root, record)
    if (
      position <= policy.maxSnapshots &&
      record.createdAt > now - policy.maxAgeMs &&
      bytes <= budget
    ) {
      budget -= bytes
      continue
    }
    // Only a checkpoint kept as refs needs the repository it was taken in; one that holds its own objects goes with its
    // folder. A worktree made again at the same path has a new Git folder, which can't say what such a ref holds: it
    // stays, and the others go on. Refusing the whole cleanup for it kept every other checkpoint of that folder too.
    if (!record.storage && record.gitDir !== gitDir) continue
    expired.push(record)
    if (expired.length === 64) break
  }
  if (expired.length) await removeRefs(expired)
  for (const record of expired) {
    await rm(join(root, record.id), { recursive: true, force: true })
    await catalog.delete(record.id)
  }
  return expired.length
}
