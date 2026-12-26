import { readdirSync } from "node:fs"
import { parentPort } from "node:worker_threads"
import { z } from "zod"
import { errorMessage } from "../base/error-message.js"
import { exitWhenStopped } from "../base/worker-stop.js"
import type { ThreadIndexPatch } from "./thread-index-store.js"
import { journalVersion, readJournal, readLocalThreads } from "./thread-index-sources.js"
import type { JournalExcerpt } from "./thread-index-text.js"

/**
 * The Thread index's reader (`ThreadIndex`): reads this device's Thread store and journals on its own thread, so a
 * journal of a hundred megabytes delays neither the host nor a search, which the index's own worker answers. It keeps
 * the Thread store's last reading and answers each later one with what changed, so a rename sends one row, not six
 * thousand. A batch of journals goes back a few at a time, each with the version it was read at.
 */
export type ReaderAsk =
  | { type: "local"; store: string; device?: string }
  | { type: "journals"; batch: number; root: string; ids?: string[]; versions: Record<string, string> }

export type ReaderPost =
  | { type: "local"; first: boolean; patches: ThreadIndexPatch[]; gone: string[]; journals: [string, string][]; paths: [string, string][]; ms: number }
  | { type: "local-failed"; error: string }
  | { type: "journals"; batch: number; items: { conversation: string; version: string; excerpt: JournalExcerpt }[] }
  | { type: "journals-done"; batch: number; asked: number; read: number; skipped: number; failed: number; slowest: number; ms: number }

/** Journals a message carries: about 50 KB of excerpts, one short turn of the host's loop to mask and pass on. */
const JOURNALS_PER_POST = 16

const AskSchema = z.lazy(() => z.discriminatedUnion("type", [
  z.object({ type: z.literal("local"), store: z.string(), device: z.string().optional() }),
  z.object({ type: z.literal("journals"), batch: z.number().int(), root: z.string(), ids: z.array(z.string()).optional(), versions: z.record(z.string(), z.string()) }),
]))

const UuidSchema = z.uuid()

/** The signature of a Thread store row: what, changed, is worth a row to the index. */
function signature(patch: ThreadIndexPatch): string {
  return JSON.stringify([patch.title, patch.createdAt, patch.parent, patch.device, patch.conversation])
}

export function serveReader(post: (message: ReaderPost) => void): (ask: ReaderAsk) => void {
  const seen = new Map<string, string>()
  return (ask) => {
    if (ask.type === "local") {
      const began = performance.now()
      try {
        const read = readLocalThreads(ask.store, ask.device)
        const first = seen.size === 0
        const now = new Set<string>()
        const patches = read.patches.filter((patch) => {
          now.add(patch.thread)
          const sign = signature(patch)
          if (seen.get(patch.thread) === sign) return false
          seen.set(patch.thread, sign)
          return true
        })
        const gone = [...seen.keys()].filter((thread) => !now.has(thread))
        for (const thread of gone) seen.delete(thread)
        post({ type: "local", first, patches, gone, journals: [...read.journals], paths: [...read.paths], ms: performance.now() - began })
      } catch (error) {
        post({ type: "local-failed", error: errorMessage({ error }) })
      }
      return
    }
    const { root, versions, batch } = ask
    const began = performance.now()
    const ids = ask.ids ?? readdirSync(root).flatMap((name) => {
      const id = name.endsWith(".sqlite") ? name.slice(0, -7) : ""
      return UuidSchema.safeParse(id).success ? [id] : []
    })
    let read = 0
    let skipped = 0
    let failed = 0
    let slowest = 0
    let items: { conversation: string; version: string; excerpt: JournalExcerpt }[] = []
    for (const conversation of ids) {
      const version = journalVersion(root, conversation)
      if (!version || versions[conversation] === version) {
        skipped += 1
        continue
      }
      const one = performance.now()
      try {
        items.push({ conversation, version, excerpt: readJournal(root, conversation) })
        read += 1
      } catch {
        // A journal that can't be read now (damaged, or mid-replacement) keeps what the index had of it.
        failed += 1
      }
      slowest = Math.max(slowest, performance.now() - one)
      if (items.length >= JOURNALS_PER_POST) {
        post({ type: "journals", batch, items })
        items = []
      }
    }
    if (items.length) post({ type: "journals", batch, items })
    post({ type: "journals-done", batch, asked: ids.length, read, skipped, failed, slowest: Math.round(slowest), ms: Math.round(performance.now() - began) })
  }
}

exitWhenStopped()
// Imported anywhere but its own thread, it does nothing.
if (parentPort) {
  const port = parentPort
  const serve = serveReader((message) => port.postMessage(message))
  port.on("message", (message) => {
    const ask = AskSchema.safeParse(message)
    if (ask.success) serve(ask.data)
  })
}
