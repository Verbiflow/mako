import { join } from "node:path"
import { setImmediate } from "node:timers/promises"
import { disk } from "../base/physical-files.js"
import { onMac, onWindows } from "../base/platform.js"
import { PrivateSizes } from "./private-sizes.js"
import { FOOTPRINT_FIRST_STEP_BYTES, FOOTPRINT_PARTS, type FootprintParts } from "../contracts/thread-footprint.js"
import type { FootprintRoots } from "./thread-footprints.js"

// One walk per Thread. Keep the identity set well inside the worker's 64 MB heap even for a linked install.
const MAX_LINKS = 32_768
const MAX_ENTRIES = 500_000
const MAX_DEPTH = 96

/** File lengths on Windows, where Node supplies no block count. Zero blocks elsewhere can mean a sparse file. */
export function footprintBytes(size: bigint, blocks: bigint, lengths: boolean): number {
  return Number(lengths ? size : blocks * 512n)
}

/** A Thread's displayed estimate only. The budget and retention walks have their own accounting. */
export async function footprintWalk(roots: FootprintRoots, limit = MAX_ENTRIES, links = MAX_LINKS) {
  const parts: FootprintParts = { scratch: 0, data: 0, worktree: 0 }
  const largest: { path: string; bytes: number }[] = []
  const counted = new Set<string>()
  const sample = onMac() ? new PrivateSizes() : undefined
  const lengths = onWindows()
  let partial = false, visited = 0, logical = 0
  const visit = async (path: string, depth: number, skipGit: boolean): Promise<number> => {
    if (visited >= limit) {
      partial = true
      return 0
    }
    // Keep the stat on this worker, out of the host's libuv pool. Yield between batches for retention jobs.
    if (++visited % 256 === 0) await setImmediate()
    let info
    try {
      info = disk.lstatSync(path, { bigint: true, throwIfNoEntry: false })
    } catch {
      partial = true
      return 0
    }
    if (!info) {
      if (depth) partial = true
      return 0
    }
    if (info.isSymbolicLink() || (!depth && !info.isDirectory())) return 0
    let bytes = footprintBytes(info.size, info.blocks, lengths)
    if (!info.isDirectory()) {
      if (!info.isFile()) return 0
      logical += Number(info.size)
      if (info.nlink > 1n) {
        const key = `${info.dev}:${info.ino}`
        if (counted.has(key)) return 0
        if (!info.ino || counted.size >= links) {
          partial = true
          return 0
        }
        counted.add(key)
      }
      sample?.offer(path, info, bytes)
      return bytes
    }
    // Stream names so a single wide folder can't fill the heap before the entry limit takes effect.
    let folder
    try {
      folder = disk.opendirSync(path)
      for (let entry = folder.readSync(); entry; entry = folder.readSync()) {
        if (!depth && skipGit && entry.name === ".git") continue
        if (visited >= limit || depth >= MAX_DEPTH) {
          partial = true
          break
        }
        const child = join(path, entry.name)
        const size = await visit(child, depth + 1, skipGit)
        bytes += size
        if (!depth && size && (largest.length < 3 || size > largest[2]!.bytes)) {
          largest.push({ path: child, bytes: size })
          largest.sort((a, b) => b.bytes - a.bytes)
          if (largest.length > 3) largest.pop()
        }
      }
    } catch {
      partial = true
    } finally {
      folder?.closeSync()
    }
    return bytes
  }
  for (const part of FOOTPRINT_PARTS) {
    const root = roots[part]
    if (root) parts[part] = await visit(root, 0, part === "worktree")
  }
  const bytes = parts.scratch + parts.data + parts.worktree
  const sharing = bytes >= FOOTPRINT_FIRST_STEP_BYTES ? await sample?.measure() : undefined
  return { bytes, parts, largest, partial, logical, lengths, sharing }
}
