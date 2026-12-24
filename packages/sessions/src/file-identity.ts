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
  /** Its modification time in nanoseconds: a rewrite in place at the same size moves only this. */
  written: string
}

export function identityOf(info: BigIntStats): FileIdentity | null {
  return info.nlink === 0n ? null : { id: `${info.dev}:${info.ino}:${info.birthtimeNs}`, bytes: Number(info.size), written: String(info.mtimeNs) }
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
