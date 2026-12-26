import { createHash, randomBytes } from "node:crypto"
import { closeSync, fsyncSync, openSync, readFileSync, renameSync, writeSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { syncFolderSync } from "./published-files.js"

/**
 * One start of a host on its data root: its generation there, one more than the last start's, and the data root's own
 * name, so two starts are ordered only where both are of one data root (another device's, or a data root whose record
 * was lost, can't be). Windows order what a host said by it, then by revision (`LiveConversations.epoch`), never by a
 * clock: one moved back would have a newer host read as older.
 *
 * `runtime`: on a cloud machine, the machine runtime its agent started this host as (`<machine>.g<generation>`), which
 * no other machine is ever booted as. A data root restored or forked onto another machine carries the first one's
 * record and, where the kernel's randomness wasn't made the new machine's own, draws the same bits: a root kept only
 * for its own runtime, and made from it, is one no copy can present, so neither is any epoch said under it.
 */
const HostStartSchema = z.lazy(() => z.object({
  generation: z.number().int().positive(),
  root: z.string().regex(/^[A-Za-z0-9_-]{8,16}$/),
  runtime: z.string().min(1).optional(),
}))
export type HostStart = z.infer<typeof HostStartSchema>

/**
 * What a host was started as that its start depends on (`HostConfig`): its data root, and its machine runtime, none but
 * on a cloud machine. Never optional, so no caller leaves it out by forgetting it.
 */
export interface StartedAs {
  environment: { dataRoot: string }
  machineRuntime: string | undefined
}

/**
 * The next start of the host on its data root, kept there before it's used: call it while holding the data root's lock
 * (`acquireHostLock`), so no two hosts take one generation. A record that can't be read starts again at 1 under a new
 * name, which no window orders against the old one's; so does one of another runtime than the host's (`HostStart`).
 * It takes the host's whole configuration, so a caller can't start a cloud machine's host without its runtime.
 */
export function takeHostStart({ environment: { dataRoot }, machineRuntime: runtime }: StartedAs): HostStart {
  const file = join(dataRoot, "host-start.json")
  const kept = keptStart(file)
  const start: HostStart = kept && kept.runtime === runtime
    ? { generation: kept.generation + 1, root: kept.root, ...(runtime && { runtime }) }
    : { generation: 1, root: newRoot(runtime), ...(runtime && { runtime }) }
  // Written whole and synced before it's used, so a start a crash cut short is never taken again.
  const next = `${file}.next`
  const descriptor = openSync(next, "w")
  try {
    writeSync(descriptor, JSON.stringify(start))
    fsyncSync(descriptor)
  } finally {
    closeSync(descriptor)
  }
  renameSync(next, file)
  // And the rename made durable: a power loss after it could otherwise bring back the start before, to be taken again.
  syncFolderSync(dataRoot)
  return start
}

/**
 * A new name for the data root: random, and on a cloud machine made from its runtime with that, so two machines never
 * share one, however alike their randomness.
 */
function newRoot(runtime: string | undefined): string {
  if (!runtime) return randomBytes(6).toString("base64url")
  return createHash("sha256").update(`${runtime}\0`).update(randomBytes(9)).digest("base64url").slice(0, 16)
}

/** The last start kept on the data root, or none where there's no record or it can't be read. */
function keptStart(file: string): HostStart | undefined {
  try {
    return HostStartSchema.safeParse(JSON.parse(readFileSync(file, "utf8"))).data
  } catch {
    return undefined
  }
}
