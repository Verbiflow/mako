import { lstatSync, readdirSync, type Stats } from "node:fs"
import { join } from "node:path"
import { parentPort, workerData } from "node:worker_threads"
import { z } from "zod"

/*
 * Settings › Maintenance's measurement where there is no `du` (Windows): a walk of `root` (`measureByWalk`), each
 * entry read with lstat, so a symlink or a junction counts nothing and is never followed. A Windows home holds
 * millions of files: the walk's calls are synchronous on this worker's own thread, one at a time, so neither the
 * host's thread nor libuv's pool waits on it. A file that vanishes or can't be read is left out and the rest still
 * counts; past `deadline` the walk stops and answers with what it counted.
 */
const { root, deadline } = z.object({ root: z.string(), deadline: z.number() }).parse(workerData)

/** How many entries go between looks at the clock. */
const CLOCK_EVERY = 1024

let read = 0, partial = false, timedOut = false

/** The bytes of every file under `path`, a file's own when it is one; null when `path` itself can't be read. */
function bytesUnder(path: string): number | null {
  const top = lstatOrNull(path)
  if (!top) return null
  if (top.isSymbolicLink()) return 0
  if (!top.isDirectory()) return top.size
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
      else if (!info.isSymbolicLink()) total += info.size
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

parentPort?.postMessage((() => {
  try {
    return answer()
  } catch (error) {
    return { ok: false as const, error: error instanceof Error ? error.message : String(error) }
  }
})())
