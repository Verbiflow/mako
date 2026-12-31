import { readerPhase } from "../base/worker-evidence.js"
import { join } from "node:path"
import { parentPort, workerData } from "node:worker_threads"
import { z } from "zod"
import type { Stats } from "node:fs"
import { disk } from "../base/physical-files.js"

// The disk as it is (`base/physical-files.ts`): under Electron's Node, `node:fs` opens an `.asar` it meets (every
// `node_modules/electron` holds one) as a folder, and keeps it open.
const { lstatSync, readdirSync } = disk

/*
 * Settings › Maintenance's measurement where there is no `du` (Windows): a walk of `root` (`walk` in `storage.ts`), each
 * entry read with lstat, so a symlink or a junction counts nothing and is never followed. A Windows home holds
 * millions of files: the walk's calls are synchronous on this worker's own thread, one at a time, so neither the
 * host's thread nor libuv's pool waits on it. A file with several names (Mako links a shared file by a hard link on
 * Windows, `base/links.ts`) counts once in a walk, at the first name read, as `du` counts it. A file that vanishes or
 * can't be read is left out and the rest still counts; past `deadline` the walk stops and answers with what it counted.
 */
const { root, deadline } = z.object({ root: z.string(), deadline: z.number() }).parse(workerData)

/** How many entries go between looks at the clock. */
const CLOCK_EVERY = 1024

let read = 0, partial = false, timedOut = false
/** Each file with more than one name already counted, by its volume and file index. */
const counted = new Set<string>()

/** A file's length, or nothing when another of its names was counted already. */
function fileBytes(path: string, info: Stats): number {
  if (info.nlink <= 1) return info.size
  // The exact index: as a number, Windows' 64-bit file index can lose its low bits.
  const exact = (() => {
    try {
      return lstatSync(path, { bigint: true })
    } catch {
      return null
    }
  })()
  if (!exact) return info.size
  const key = `${exact.dev}:${exact.ino}`
  if (counted.has(key)) return 0
  counted.add(key)
  return info.size
}

/** The bytes of every file under `path`, a file's own when it is one; null when `path` itself can't be read. */
function bytesUnder(path: string): number | null {
  const top = lstatOrNull(path)
  if (!top) return null
  if (top.isSymbolicLink()) return 0
  if (!top.isDirectory()) return fileBytes(path, top)
  let total = 0
  const folders = [path]
  while (folders.length) {
    const folder = folders.pop()!
    let names: string[]
    try {
      names = readdirSync(folder)
    } catch {
      partial = true
      continue
    }
    for (const name of names) {
      if (++read % CLOCK_EVERY === 0 && Date.now() > deadline) {
        timedOut = partial = true
        return total
      }
      const child = join(folder, name)
      const info = lstatOrNull(child)
      if (!info) partial = true
      else if (info.isDirectory()) folders.push(child)
      else if (!info.isSymbolicLink()) total += fileBytes(child, info)
    }
  }
  return total
}

function lstatOrNull(path: string): Stats | null {
  try {
    return lstatSync(path)
  } catch {
    return null
  }
}

/** Each top-level entry of a folder on its own, as `du -d 1` lists them, and their sum; a file is its own total. */
function answer() {
  const top = lstatOrNull(root)
  if (!top) return { ok: false as const, error: `${root} can't be read` }
  const entries: [string, number][] = []
  // A root that can't be listed fails the whole walk, as `du` prints nothing for it.
  if (top.isDirectory()) {
    for (const name of readdirSync(root)) {
      if (timedOut) break
      const bytes = bytesUnder(join(root, name))
      if (bytes === null) partial = true
      else entries.push([name, bytes])
    }
  }
  const total = top.isDirectory() ? entries.reduce((sum, [, bytes]) => sum + bytes, 0) : top.isSymbolicLink() ? 0 : top.size
  return { ok: true as const, total, entries, partial, timedOut }
}

readerPhase("walk")
parentPort?.postMessage((() => {
  try {
    return answer()
  } catch (error) {
    return { ok: false as const, error: error instanceof Error ? error.message : String(error) }
  }
})())
