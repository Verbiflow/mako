import { statSync, type BigIntStats } from "node:fs"

/**
 * Which file is at a path, whatever it holds, its size and when it was last written. A file is its device, its inode
 * and its birth time: an inode number a file system gave again to a file made in a deleted one's place (ext4 does)
 * comes with a new birth time, and NTFS, which can give a file made in a deleted one's place its birth time back,
 * numbers it anew. Where a file system keeps no birth time, a file smaller than when last seen was replaced or
 * rewritten. Read as bigints: an NTFS file ID can pass 2^53, and a number would drop its low bits, so two files could
 * read as one.
 */
export interface FileIdentity {
  id: string
  bytes: number
  /**
   * Its modification time in nanoseconds: a rewrite in place at the same size moves only this, when the two writes are
   * further apart than the tick files are stamped from. That's the file system's on FAT (2 s), HFS+ (1 s) and exFAT
   * (10 ms), and the kernel's elsewhere, however fine the time it stores: about 15.6 ms on Windows, 1 to 10 ms on Linux
   * before 6.13.
   */
  written: string
}

export function identityOf(info: BigIntStats): FileIdentity | null {
  if (info.nlink === 0n) return null
  return { id: `${info.dev}:${info.ino}:${info.birthtimeNs}`, bytes: Number(info.size), written: String(info.mtimeNs) }
}

/** The same file, as long and last written at the same time: nothing seen moved it. */
export function sameContents(a: FileIdentity, b: FileIdentity): boolean {
  return a.id === b.id && a.bytes === b.bytes && a.written === b.written
}

/** The file at `path` now, or null when none is. */
export function fileIdentity(path: string): FileIdentity | null {
  try {
    const info = statSync(path, { bigint: true, throwIfNoEntry: false })
    return info ? identityOf(info) : null
  } catch {
    return null
  }
}
