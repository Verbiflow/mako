import { copyFile, stat, utimes } from "node:fs/promises"
import { cloneFile } from "@mako/lazy/clone-file"

/**
 * A copy of a Git index that Git reads as it reads the original. Git trusts an entry's stat (to the whole second on
 * macOS) except where the entry is no older than the index file itself: then it reads the file again, since it may
 * have changed in the second the index was written. A copy made later would take that second away, and an edit made
 * then, at the same size, would read as unchanged: left out of a move's checkpoint, a rewind's snapshot or a move's
 * backup. So the copy keeps the original's time, rounded down, which can only make Git look again more often.
 *
 * A copy made where nothing is yet is a clone where the volume makes one (`cloneFile`): each turn's checkpoint copies
 * the checkout's index into a folder of its own, and a 1.3 MB index was written whole each time, 4 to 7 MB a minute
 * on a Mac with a few Threads at work. Git writes an index it changes anew, by rename, so the clone is never written
 * through. A copy over an index already there writes it in place, as before.
 */
export async function copyGitIndex(from: string, to: string): Promise<void> {
  await cloneFile(from, to).catch(async (error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error
    await copyFile(from, to)
  })
  const { atimeMs, mtimeMs } = await stat(from)
  await utimes(to, Math.floor(atimeMs) / 1000, Math.floor(mtimeMs) / 1000)
}
