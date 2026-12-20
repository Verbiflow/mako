import { lstat, readFile, readdir, realpath } from "node:fs/promises"
import { join } from "node:path"
import { parentPort } from "node:worker_threads"
import { z } from "zod"
import { errorMessage } from "../base/error-message.js"
import { strictlyInside } from "../base/real-folders.js"

/*
 * The retention passes' walks of whole trees (`TreeWalks`), each a stat of every entry: the hourly passes ran up to
 * 50,000 of them per checkout and one per entry of 3,700 folders on the host's main thread (2026-12-19 profiles). Here
 * they cost the worker's thread, and the host only reads the answer.
 */
const JobSchema = z.lazy(() => z.object({
  id: z.number(),
  job: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("allocated"), paths: z.array(z.string()) }),
    z.object({ kind: z.literal("checkout"), path: z.string(), members: z.array(z.string()), marker: z.string(), markerMaxBytes: z.number(), cutoff: z.number(), limit: z.number() }),
  ]),
}))
type Asked = z.infer<typeof JobSchema>
type Job = Asked["job"]

/** What a checkout's walk found; `stopped` says why it ended early, and what it found before stays. */
interface Found {
  packages: { path: string; device: number; inode: number }[]
  outside: boolean
  recent: boolean
  markerText?: string
  stopped?: string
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

function answer(job: Job): Promise<number | Found> {
  if (job.kind === "allocated") return allocatedBytes(job.paths)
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
