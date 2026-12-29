import type { Hash } from "node:crypto"
import { constants, createWriteStream, type Stats } from "node:fs"
import { lstat, mkdir, open } from "node:fs/promises"
import { dirname } from "node:path"
import { pipeline } from "node:stream/promises"
import { onMac, onWindows } from "../base/platform.js"

/** A record can travel. Never interpret another system's path here, or contact a share to check a transcript. */
export function localEvidencePath(path: string, windows = onWindows()): boolean {
  return windows ? /^[a-z]:[\\/][^:]+$/i.test(path) : path.startsWith("/")
}

/** A replaced file or directory link cannot redirect a report or a retained copy. macOS aliases its temp roots. */
export async function evidenceStat(path: string) {
  if (!localEvidencePath(path)) return undefined
  const parents: string[] = []
  for (let parent = dirname(path); parent !== dirname(parent); parent = dirname(parent)) {
    if (onMac() && (parent === "/tmp" || parent === "/var")) break
    parents.push(parent)
  }
  for (const parent of parents.reverse()) if (!(await lstat(parent).catch(() => undefined))?.isDirectory()) return undefined
  const file = await lstat(path).catch(() => undefined)
  return file?.isFile() || file?.isDirectory() ? file : undefined
}

/** Copy exactly the regular file checked above, even when its name is reused during the upload. */
export async function snapshot(path: string, info: Stats, destination: string, hash?: Hash): Promise<void> {
  await mkdir(dirname(destination), { recursive: true, mode: 0o700 })
  const source = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const opened = await source.stat()
    if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino || opened.size !== info.size)
      throw new Error("The reported file changed before collection.")
    const input = source.createReadStream({ autoClose: false, ...(info.size && { end: info.size - 1 }) })
    // Hash the same chunks we publish, without reading the staged file again.
    if (hash) input.on("data", (chunk) => hash.update(chunk))
    await pipeline(input, createWriteStream(destination, { flags: "wx", mode: 0o600 }))
    const after = await source.stat()
    if (after.size !== info.size || after.ctimeMs !== info.ctimeMs || after.mtimeMs !== info.mtimeMs)
      throw new Error("The reported file changed during collection.")
  } finally {
    await source.close()
  }
}
