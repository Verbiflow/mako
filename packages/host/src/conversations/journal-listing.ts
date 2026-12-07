import { availableParallelism } from "node:os"
import { z } from "zod"
import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { StoppableWorker } from "../base/worker-stop.js"
import { journalIds } from "./journal-files.js"
import type { ListedJournal } from "./live-journal.js"

/**
 * At most this many listers, fewer on a machine with fewer cores. Each lister's SQLite and V8 memory comes out of the
 * process's own allocator, which keeps it once the lister ends: on a Mac, listing 379 journals (796 MB) left the
 * Helper's footprint 117 MB up with four listers, 82 MB with two and 53 MB with one (5 trials each, ±1 MB), and two
 * listed fastest (median 308 ms, against 438 ms for four and 364 ms for one).
 */
const LISTERS = Math.max(1, Math.min(2, availableParallelism() - 1))
/** Journals a lister takes at least: fewer aren't worth a thread of their own. */
const PER_LISTER = 40
/** How long a lister has for its share: past it, what it hasn't listed is listed on the host's thread. */
const LISTER_MS = 15_000

const PostSchema = z.lazy(() => z.union([
  // A summary holds keys whose value is undefined, which `z.json()` refuses; its shape is the lister's own build's.
  z.object({ id: z.string(), listed: z.union([z.object({ found: z.unknown() }), z.object({ error: z.string() })]) }),
  z.object({ done: z.literal(true) }),
]))

/**
 * Every saved journal's listing under `root` (`listJournal`), read on a few worker threads while the host's own
 * thread loads the core's modules, which the conversations then take (`listJournals`'s answer, already read). Read on
 * the host's thread as the core opened, 358 journals took 460 ms of it, and the person's 369 (4.6 GB) more. A journal
 * a lister didn't answer for (it failed, or the host is stopping) is left out: the conversations read it themselves.
 */
export async function listJournalsAhead(root: string): Promise<Map<string, ListedJournal>> {
  const began = performance.now()
  const ids = journalIds(root)
  const count = Math.max(1, Math.min(LISTERS, Math.ceil(ids.length / PER_LISTER)))
  const parts = Array.from({ length: count }, (_, part) => ids.filter((_, index) => index % count === part))
  const read = new Map((await Promise.all(parts.map((part) => listOn(root, part)))).flat())
  const listed = new Map(ids.flatMap((id) => { const found = read.get(id); return found ? [[id, found] as const] : [] }))
  hostLog("journal", "journals listed ahead", { journals: ids.length, listed: listed.size, listers: count, ms: Math.round(performance.now() - began) })
  return listed
}

function listOn(root: string, ids: readonly string[]): Promise<[string, ListedJournal][]> {
  if (!ids.length) return Promise.resolve([])
  return new Promise((resolve) => {
    const read: [string, ListedJournal][] = []
    let settled = false
    const worker = new StoppableWorker(new URL("./journal-list-worker.js", import.meta.url), { workerData: { root, ids: [...ids] } })
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(late)
      void worker.stop().catch(() => undefined)
      resolve(read)
    }
    const late = setTimeout(() => {
      hostWarn("journal", "a journal lister took too long; the rest are listed on the host's thread", { listed: read.length, of: ids.length })
      finish()
    }, LISTER_MS)
    worker.on("message", (message) => {
      const post = PostSchema.safeParse(message)
      if (!post.success) return
      if ("done" in post.data) return finish()
      // SAFETY: the lister posts what `listJournal` returned, on this host's own build.
      read.push([post.data.id, post.data.listed as ListedJournal])
    })
    worker.once("error", (error) => {
      hostWarn("journal", "a journal lister failed; the rest are listed on the host's thread", { error: errorMessage({ error }) })
      finish()
    })
    worker.once("exit", finish)
  })
}
