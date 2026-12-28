import { diskFiles } from "../base/physical-files.js"
import { join } from "node:path"
import { parentPort } from "node:worker_threads"
import { z } from "zod"
import { errorMessage } from "../base/error-message.js"
import { strictlyInside } from "../base/real-folders.js"

// The disk as it is: these walks go through checkouts, scratch and caches, and every `node_modules/electron` holds an
// `.asar` that `node:fs` would open, and keep open, as a folder (`base/physical-files.ts`).
const { lstat, readFile, readdir, realpath } = diskFiles

/*
 * The retention passes' walks of whole trees (`TreeWalks`), each a stat of every entry: the hourly passes ran up to
 * 50,000 of them per checkout and one per entry of 3,700 folders on the host's main thread (2026-12-19 profiles). Here
 * they cost the worker's thread, and the host only reads the answer.
 */
const JobSchema = z.lazy(() => z.object({
  id: z.number(),
  job: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("folders"),
      folders: z.array(z.object({ path: z.string(), parts: z.array(z.object({ path: z.string(), saved: z.object({ entry: z.string(), newest: z.number() }).optional() })) })),
      limit: z.number(),
    }),
    z.object({ kind: z.literal("allocated"), paths: z.array(z.string()) }),
    z.object({ kind: z.literal("footprint"), path: z.string(), skip: z.array(z.string()), largest: z.number() }),
    z.object({ kind: z.literal("checkout"), path: z.string(), members: z.array(z.string()), marker: z.string(), markerMaxBytes: z.number(), cutoff: z.number(), limit: z.number() }),
  ]),
}))
type Asked = z.infer<typeof JobSchema>
type Job = Asked["job"]

/** A part's own entry and its newest write; `walked` when it was read now, not taken from what the host saved. */
type PartFacts = { entry: string; newest: number; walked: boolean } | { error: string }
/** What the app-data pass reads of a folder: where it really is, whether it holds `.keep`, and each part's newest write. */
interface FolderFacts {
  real: string | null
  keep: boolean
  parts: PartFacts[]
}

/** What a checkout's walk found; `stopped` says why it ended early, and what it found before stays. */
interface Found {
  packages: { path: string; device: number; inode: number }[]
  outside: boolean
  recent: boolean
  markerText?: string
  stopped?: string
}

/** The newest modification time in a tree, reading at most `limit` entries; links are not followed. */
async function newestWrite(path: string, limit: number): Promise<number> {
  const info = await lstat(path)
  let newest = info.mtimeMs, read = 0
  if (!info.isDirectory()) return newest
  const queue = [path]
  while (queue.length && read < limit) {
    const folder = queue.shift()!
    const entries = await readdir(folder, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (++read > limit) break
      const child = join(folder, entry.name)
      const stat = await lstat(child).catch(() => undefined)
      if (!stat) continue
      newest = Math.max(newest, stat.mtimeMs)
      if (entry.isDirectory()) queue.push(child)
    }
  }
  return newest
}

/**
 * Each folder's facts, in one answer for a whole pass. A part whose own entry is what the host saved keeps the newest
 * write it saved: a write deep inside changes no entry above it, which is why a removal never asks with one saved.
 */
async function folderFacts(job: Extract<Job, { kind: "folders" }>): Promise<FolderFacts[]> {
  const answers: FolderFacts[] = []
  for (const folder of job.folders) {
    const real = await realpath(folder.path).catch(() => null)
    const keep = await lstat(join(folder.path, ".keep")).then(() => true, () => false)
    const parts: PartFacts[] = []
    for (const part of folder.parts) {
      try {
        const info = await lstat(part.path)
        const entry = `${info.dev}:${info.ino}:${info.mtimeMs}:${info.ctimeMs}`
        parts.push(part.saved?.entry === entry ? { entry, newest: part.saved.newest, walked: false } : { entry, newest: await newestWrite(part.path, job.limit), walked: true })
      } catch (error) {
        parts.push({ error: errorMessage({ error }) })
      }
    }
    answers.push({ real, keep, parts })
  }
  return answers
}

/** Allocated bytes of the trees at `paths`, as `du` counts them; links are not followed. */
async function allocatedBytes(paths: readonly string[]): Promise<number> {
  let total = 0
  const queue = [...paths]
  while (queue.length) {
    const path = queue.pop()!
    const info = await lstat(path).catch(() => undefined)
    if (!info) continue
    total += info.blocks * 512
    if (info.isDirectory()) for (const name of await readdir(path).catch((): string[] => [])) queue.push(join(path, name))
  }
  return total
}

/** What a folder holds, as `footprint` answers it. */
interface Footprint {
  bytes: number
  largest: { path: string; bytes: number }[]
}

/**
 * A folder's allocated bytes and its `largest` biggest entries, each counted whole, skipping the top-level names in
 * `skip` (a checkout's `.git`). Links are not followed. Where the disk reports no blocks for a file that has bytes
 * (some network and Windows volumes), its size stands in.
 */
async function footprint(job: Extract<Job, { kind: "footprint" }>): Promise<Footprint> {
  const top = await lstat(job.path).catch(() => undefined)
  if (!top?.isDirectory()) return { bytes: 0, largest: [] }
  const entries: { path: string; bytes: number }[] = []
  let bytes = top.blocks * 512 || top.size
  for (const name of await readdir(job.path).catch((): string[] => [])) {
    if (job.skip.includes(name)) continue
    const path = join(job.path, name)
    let size = 0
    const queue = [path]
    while (queue.length) {
      const next = queue.pop()!
      const info = await lstat(next).catch(() => undefined)
      if (!info) continue
      size += info.blocks * 512 || info.size
      if (info.isDirectory()) for (const child of await readdir(next).catch((): string[] => [])) queue.push(join(next, child))
    }
    bytes += size
    entries.push({ path, bytes: size })
  }
  entries.sort((a, b) => b.bytes - a.bytes)
  return { bytes, largest: entries.slice(0, job.largest) }
}

/**
 * A checkout's files as worktree retention judges them (`CheckoutWalk`): its installed package folders, whether
 * anything lies outside its repositories but Mako's project file, and whether a file changed since `cutoff`. A walk
 * that stops (too many entries, a linked install, an unreadable folder) answers what it found before, with why.
 */
async function checkoutWalk(job: Extract<Job, { kind: "checkout" }>): Promise<Found> {
  const found: Found = { packages: [], outside: false, recent: false }
  let visited = 0
  const walk = async (folder: string): Promise<void> => {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (++visited > job.limit) throw new Error("The checkout is too large to inspect in one pass; it was kept.")
      if (entry.name === ".git") continue
      const file = join(folder, entry.name)
      const install = entry.name === "node_modules" || (entry.name === ".venv" && await lstat(join(file, "pyvenv.cfg")).then((info) => info.isFile(), () => false))
      if (install) {
        if (!entry.isDirectory() || await realpath(file) !== file) throw new Error("Installed packages use a shared or linked folder.")
        const info = await lstat(file)
        found.packages.push({ path: file, device: info.dev, inode: info.ino })
        continue
      }
      const inRepository = job.members.some((member) => strictlyInside(member, file) || (entry.isDirectory() && (member === file || strictlyInside(file, member))))
      if (!inRepository) {
        // Mako's own file is judged by the host, to the byte; anything else outside the repositories keeps the checkout.
        if (entry.isFile() && file === job.marker) found.markerText = (await lstat(file)).size <= job.markerMaxBytes ? await readFile(file, "utf8") : ""
        else found.outside = true
      }
      if (!entry.isSymbolicLink()) {
        if (entry.isDirectory()) await walk(file)
        else if ((await lstat(file)).mtimeMs > job.cutoff) found.recent = true
      }
    }
  }
  try { await walk(job.path) } catch (error) { found.stopped = error instanceof Error ? error.message : "Installed package folders could not be inspected." }
  return found
}

function answer(job: Job): Promise<number | Found | FolderFacts[] | Footprint> {
  if (job.kind === "folders") return folderFacts(job)
  if (job.kind === "allocated") return allocatedBytes(job.paths)
  if (job.kind === "footprint") return footprint(job)
  return checkoutWalk(job)
}

// Imported anywhere but its own thread, it does nothing.
if (parentPort) {
  const port = parentPort
  const reply = async ({ id, job }: Asked) => {
    try {
      port.postMessage({ id, ok: true, value: await answer(job) })
    } catch (error) {
      port.postMessage({ id, ok: false, error: errorMessage({ error }) })
    }
  }
  port.on("message", (message) => void reply(JobSchema.parse(message)))
}
