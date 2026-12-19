import { parentPort, workerData } from "node:worker_threads"
import { z } from "zod"
import { errorMessage } from "../base/error-message.js"
import { exitWhenStopped } from "../base/worker-stop.js"
import type { ThreadIndexAnswer, ThreadIndexOlder, ThreadIndexOrigin, ThreadIndexPage, ThreadIndexQuery } from "../contracts/thread-index.js"
import { ThreadIndexStore, type IndexedThread, type ThreadIndexPatch } from "./thread-index-store.js"

/**
 * The Thread index's own thread (`ThreadIndex`): the only connection to its file, so every write and every search runs
 * here and none holds the host's loop. Writes come a batch to a message and commit as one transaction; a search waits
 * at most for the batch before it, which is a few milliseconds, since reading journals is the reader's
 * (`thread-index-reader-worker.ts`).
 */
export type IndexAsk =
  | { type: "upsert"; patches: ThreadIndexPatch[] }
  | { type: "texts"; texts: { key: string; thread: string; version: string; text: string }[] }
  | { type: "forget"; threads: string[] }
  | { type: "forget-origin"; origin: ThreadIndexOrigin; keep: string[] }
  | { type: "search"; query: ThreadIndexQuery }
  | { type: "older"; query: ThreadIndexOlder }
  | { type: "hit"; thread: string }
  | { type: "at-path"; path: string }
  | { type: "unplaced" }
  | { type: "versions"; prefix: string }
  | { type: "meta"; key: string; value?: string }
  | { type: "count" }

/** What the index answers each ask with, by the ask's type. */
export interface IndexAnswers {
  upsert: number
  texts: number
  forget: number
  "forget-origin": number
  search: ThreadIndexAnswer
  older: ThreadIndexPage
  hit: IndexedThread | null
  "at-path": string | null
  unplaced: [string, string][]
  versions: Record<string, string>
  meta: string | null
  count: number
}
export type IndexValue = IndexAnswers[keyof IndexAnswers] | "open"

export type IndexReply = { id: number; ok: true; value: IndexValue } | { id: number; ok: false; error: string }

const DataSchema = z.lazy(() => z.object({ path: z.string().min(1) }))
const EnvelopeSchema = z.lazy(() => z.object({ id: z.number().int(), ask: z.object({ type: z.string() }).loose() }))

/** Answers one ask against `store`: what the worker does for each message, and what a test calls in-process. */
export function answer(store: ThreadIndexStore, ask: IndexAsk): IndexValue {
  switch (ask.type) {
    case "upsert": return store.upsert(ask.patches)
    case "texts": return store.write(() => {
      for (const text of ask.texts) store.setText(text.key, text.thread, text.version, text.text)
      return ask.texts.length
    })
    case "forget": return store.forget(ask.threads)
    case "forget-origin": {
      // Only Threads by their IDs: an unplaced session's row (`session:`) is the catalog's to keep or let go.
      const keep = new Set(ask.keep)
      return store.forget([...store.threadsOf(ask.origin)].filter((thread) => !keep.has(thread) && !thread.includes(":")))
    }
    case "search": return store.search(ask.query)
    case "older": return store.older(ask.query)
    case "hit": return store.hit(ask.thread) ?? null
    case "at-path": return store.threadAt(ask.path) ?? null
    case "unplaced": return store.unplaced()
    case "versions": return Object.fromEntries(store.textVersions(ask.prefix))
    case "meta":
      if (ask.value !== undefined) store.setMeta(ask.key, ask.value)
      return store.meta(ask.key) ?? null
    case "count": return store.count()
  }
}

exitWhenStopped()
const data = DataSchema.safeParse(workerData)
// Imported anywhere but its own thread, it does nothing.
if (parentPort && data.success) {
  const port = parentPort
  let store: ThreadIndexStore | undefined
  try {
    store = new ThreadIndexStore(data.data.path)
    port.postMessage({ id: 0, ok: true, value: "open" } satisfies IndexReply)
  } catch (error) {
    port.postMessage({ id: 0, ok: false, error: errorMessage({ error }) } satisfies IndexReply)
  }
  port.on("message", (message) => {
    const envelope = EnvelopeSchema.safeParse(message)
    if (!envelope.success) return
    const { id } = envelope.data
    if (!store) {
      port.postMessage({ id, ok: false, error: "The Thread index couldn't be opened" } satisfies IndexReply)
      return
    }
    try {
      // SAFETY: the host's own build posts these asks (`ThreadIndex`), typed as `IndexAsk` there.
      port.postMessage({ id, ok: true, value: answer(store, envelope.data.ask as IndexAsk) } satisfies IndexReply)
    } catch (error) {
      port.postMessage({ id, ok: false, error: errorMessage({ error }) } satisfies IndexReply)
    }
  })
}
