import { readFile, rename, writeFile } from "node:fs/promises"
import { availableParallelism } from "node:os"
import { deserialize, serialize } from "node:v8"
import { z } from "zod"
import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { StoppableWorker } from "../base/worker-stop.js"
import { journalIds, journalStamp } from "./journal-files.js"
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
  z.object({ id: z.string(), listed: z.union([z.object({ found: z.unknown() }), z.object({ error: z.string() })]), stamp: z.string().optional() }),
  z.object({ done: z.literal(true) }),
]))

/**
 * The listings kept from the last start (`KeptListings`): the build that read them, and each journal's listing with
 * its files' stamp then. Kept with V8's serializer, as a lister posts them, so a summary's keys whose value is
 * undefined stay as they were read; JSON would drop them.
 */
const KeptSchema = z.lazy(() => z.object({
  build: z.string(),
  journals: z.array(z.tuple([z.string(), z.string(), z.object({ found: z.unknown() })])),
}))

/** Where the listings are kept between starts, and the build reading them: another build's are never taken. */
export interface KeptListings {
  file: string
  build: string
}

type Listed = [id: string, listed: ListedJournal, stamp: string | undefined]

/**
 * Every saved journal's listing under `root` (`listJournal`), read on a few worker threads while the host's own
 * thread loads the core's modules, which the conversations then take (`listJournals`'s answer, already read). Read on
 * the host's thread as the core opened, 358 journals took 460 ms of it, and the person's 369 (4.6 GB) more. A journal
 * a lister didn't answer for (it failed, or the host is stopping) is left out: the conversations read it themselves.
 *
 * With `kept`, a journal whose files are as they were when the last start listed it is taken from that listing
 * without being opened, and what this start read is kept for the next one. Opening each journal is what the listing
 * costs, 7 to 15 ms each: on 2026-12-23 a person-sized profile's 363 journals took 10.9 s on two listers, and the
 * core's conversations waited on them. Only the journals a host opened since are read again.
 */
export async function listJournalsAhead(root: string, kept?: KeptListings): Promise<Map<string, ListedJournal>> {
  const began = performance.now()
  const ids = journalIds(root)
  const saved = kept ? await readKept(kept) : new Map<string, { stamp: string; listed: ListedJournal }>()
  const reused: Listed[] = []
  const unread: string[] = []
  for (const id of ids) {
    const last = saved.get(id)
    const stamp = last && journalStamp(root, id)
    if (last && stamp === last.stamp) reused.push([id, last.listed, stamp])
    else unread.push(id)
  }
  const count = Math.max(1, Math.min(LISTERS, Math.ceil(unread.length / PER_LISTER)))
  const parts = Array.from({ length: count }, (_, part) => unread.filter((_, index) => index % count === part))
  const read = new Map([...reused, ...(await Promise.all(parts.map((part) => listOn(root, part)))).flat()].map((entry) => [entry[0], entry]))
  const listed = new Map(ids.flatMap((id) => { const found = read.get(id); return found ? [[id, found[1]] as const] : [] }))
  hostLog("journal", "journals listed ahead", { journals: ids.length, listed: listed.size, kept: reused.length, listers: unread.length ? count : 0, ms: Math.round(performance.now() - began) })
  if (kept) void keep(kept, [...read.values()]).catch((error: Error) => hostWarn("journal", "the journals' listings weren't kept for the next start", { error: error.message }))
  return listed
}

/** The last start's listings, when this build kept them; none when there are none, or they can't be read. */
async function readKept(kept: KeptListings): Promise<Map<string, { stamp: string; listed: ListedJournal }>> {
  const bytes = await readFile(kept.file).catch(() => undefined)
  if (!bytes) return new Map()
  let parsed: ReturnType<typeof KeptSchema.safeParse>
  try {
    parsed = KeptSchema.safeParse(deserialize(bytes))
  } catch {
    return new Map()
  }
  if (!parsed.success || parsed.data.build !== kept.build) return new Map()
  // SAFETY: kept by `keep` from what this same build's listers posted, as their own posts are taken.
  return new Map(parsed.data.journals.map(([id, stamp, listed]) => [id, { stamp, listed: listed as ListedJournal }]))
}

/** Keeps what was listed, with each journal's stamp: a journal that couldn't be read is read again next time. */
async function keep(kept: KeptListings, read: readonly Listed[]): Promise<void> {
  const journals = read.flatMap(([id, listed, stamp]) => (stamp && "found" in listed ? [[id, stamp, listed] as const] : []))
  const staged = `${kept.file}.${process.pid}`
  await writeFile(staged, serialize({ build: kept.build, journals }))
  await rename(staged, kept.file)
}

function listOn(root: string, ids: readonly string[]): Promise<Listed[]> {
  if (!ids.length) return Promise.resolve([])
  return new Promise((resolve) => {
    const read: Listed[] = []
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
      read.push([post.data.id, post.data.listed as ListedJournal, post.data.stamp])
    })
    worker.once("error", (error) => {
      hostWarn("journal", "a journal lister failed; the rest are listed on the host's thread", { error: errorMessage({ error }) })
      finish()
    })
    worker.once("exit", finish)
  })
}
