import { randomUUID } from "node:crypto"
import { link, open, rename, rm } from "node:fs/promises"
import { dirname } from "node:path"
import { onWindows } from "./platform.js"

export interface AtomicWriteOptions {
  /** The file's mode; 0600 unless said. */
  mode?: number
  /**
   * The file's bytes and its directory entry reach the disk before this returns: what a later step depends on surviving
   * a power cut (a rotation's published keys before any record moves; each moved record before the old key retires).
   */
  durable?: boolean
  /** Marks the temporary file's name, so a sweep can clear only the leftovers of its own killed run (`stagedLeftover`). */
  tag?: string
}

/** A whole file written beside `path`, not yet in place: `commit` puts it there, `discard` drops it. */
export interface StagedFile {
  readonly temporary: string
  /** Replaces `path` by rename, or with `exclusive` links it in place only if none is there yet (EEXIST otherwise). */
  commit(options?: { exclusive?: boolean }): Promise<void>
  discard(): Promise<void>
}

/** Whether `name` is a temporary file `stageFile` made with `tag` that a killed process left behind. */
export function stagedLeftover(name: string, tag: string): boolean {
  return name.endsWith(".tmp") && name.includes(`.${tag}-`)
}

async function syncDirectory(directory: string): Promise<void> {
  // Windows opens no directory to sync; NTFS journals the rename itself.
  if (onWindows()) return
  const handle = await open(directory, "r")
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

/**
 * Writes `data` whole to a new temporary file beside `path`: a unique name, created exclusively (`wx`), so two
 * writers never share one, and synced first when `durable`. Nothing at `path` changes until `commit`.
 */
export async function stageFile(path: string, data: string, { mode = 0o600, durable = false, tag }: AtomicWriteOptions = {}): Promise<StagedFile> {
  const temporary = `${path}.${tag ? `${tag}-` : ""}${randomUUID()}.tmp`
  const handle = await open(temporary, "wx", mode)
  try {
    await handle.writeFile(data)
    if (durable) await handle.sync()
  } catch (error) {
    await handle.close().catch(() => undefined)
    await rm(temporary, { force: true })
    throw error
  }
  await handle.close()
  const discard = () => rm(temporary, { force: true })
  return {
    temporary,
    discard,
    async commit({ exclusive = false } = {}) {
      try {
        if (exclusive) await link(temporary, path)
        else await rename(temporary, path)
        if (durable) await syncDirectory(dirname(path))
      } finally {
        // After a rename there's nothing left to remove; after a link, or a failure, the temporary name goes.
        await discard()
      }
    },
  }
}

/**
 * Replaces the file at `path` with `data` atomically: a reader sees the old file or the new one, never part of
 * either. With `exclusive`, makes the file only if none exists, failing with EEXIST when another writer won.
 */
export async function writeFileAtomically(path: string, data: string, options: AtomicWriteOptions & { exclusive?: boolean } = {}): Promise<void> {
  const staged = await stageFile(path, data, options)
  await staged.commit({ exclusive: options.exclusive ?? false })
}
