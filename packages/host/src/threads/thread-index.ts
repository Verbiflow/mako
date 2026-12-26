import { contextFreeTitle, type ThreadRef } from "@mako/sessions"
import { threadReferenceId, threadToken } from "@mako/sessions/thread-references"
import type { ThreadIndexItem } from "@mako/protocol/thread-index"
import type { ListedSession } from "@mako/protocol/thread-listing"
import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import type { MethodTable } from "../base/methods.js"
import { StoppableWorker } from "../base/worker-stop.js"
import { maskWritten } from "../base/written-mask.js"
import { internalReviewSession, listedAsThread } from "../contracts/thread-list.js"
import { threadArchiveKey } from "../contracts/thread-lifecycle.js"
import type { ThreadTitleEntry } from "../contracts/thread-titles.js"
import type { HostEvent } from "../contracts/host-events-boot.js"
import {
  THREAD_INDEX_HITS,
  type ThreadIndexAnswer,
  type ThreadIndexHit,
  type ThreadIndexOlder,
  type ThreadIndexOpen,
  type ThreadIndexOrigin,
  type ThreadIndexPage,
  type ThreadIndexQuery,
  type ThreadIndexRemoteRow,
} from "../contracts/thread-index.js"
import type { ReaderAsk, ReaderPost } from "./thread-index-reader-worker.js"
import type { ThreadIndexPatch } from "./thread-index-store.js"
import type { IndexAnswers, IndexAsk, IndexReply, IndexValue } from "./thread-index-worker.js"

/**
 * The Thread index on the host's side (`docs/thread-index.md`). Two workers do its work: the index's own
 * (`thread-index-worker.ts`), the only connection to its file, which writes and searches; and its reader
 * (`thread-index-reader-worker.ts`), which reads the Thread store and the journals. The host only passes along what
 * they say, masks what was written before it's kept (`maskWritten`, as the history index masks), and tells the index
 * what the catalog and the account change, a slice of rows at a turn of its loop. Each batch it writes is one log line.
 */
export interface ThreadIndexDeps {
  /** The index's file. */
  path: string
  /** The Thread store's file; none for a host without one. */
  store?: string
  /** Where this host's journals are. */
  journals: string
  device(): string | undefined
  /** Every native session the catalog holds, past the rail's cap, unannotated. */
  catalogRows(): Iterable<ThreadRef>
  /** A catalogued row by path, annotated as a window lists it: what a hit opens by. */
  catalogRef(path: string): ThreadRef | undefined
  /** The archive's keys (`threadArchiveKey`). */
  archived(): ReadonlySet<string>
  /** The Thread a journal's conversation is in, as the Thread store places it now. */
  placement(conversation: string): string | undefined
  /** The account's list of the person's Sessions, every device's: another device's recent Threads. */
  listed?(): Iterable<ListedSession>
  /** The account's Thread index searched for `text` (every device's Threads, any age); none where there's no account. */
  cloudSearch?(text: string): Promise<CloudThreadIndexItem[]>
  /**
   * Hears each commit to the Thread store that changes what this index reads of a Fin's edge (`ThreadStore.onEdges`):
   * a new one, one released, or one whose Fin moved to another place. Answers how to stop hearing.
   */
  edges(listener: () => void): () => void
}

/** Rows of the catalog compared in one turn of the host's loop: about a millisecond of it. */
const CATALOG_SLICE = 1_000
/** Rows a message to the index carries: about 25 ms of its thread, the longest a search waits behind a write. */
const PATCHES_PER_POST = 200
/** How long after a change the index looks again, so a burst of changes is one look. */
const SETTLE_MS = 1_500
/** How often the Thread store is read again when nothing said it changed: a deletion says nothing to this host. */
const RESYNC_MS = 10 * 60 * 1000
/** How long a search waits for the index before it answers with nothing: it never holds a surface up. */
const ASK_MS = 5_000

interface Pending {
  resolve(value: IndexValue): void
  reject(error: Error): void
  timer: ReturnType<typeof setTimeout>
}

function masked(text: string | null | undefined): string | null | undefined {
  return text ? maskWritten(text) : text
}

function time(iso: string | undefined): number | undefined {
  if (!iso) return undefined
  const at = Date.parse(iso)
  return Number.isNaN(at) ? undefined : at
}

/** What the index keeps of an unplaced native session, which has no Thread ID yet. */
export function sessionKey(ref: Pick<ThreadRef, "harness" | "nativeId" | "path">): string {
  return `session:${ref.harness}:${ref.nativeId ?? ref.path}`
}

/** A listed row of another device's Thread, as the index keeps it. */
export function listedRow(row: ListedSession): ThreadIndexRemoteRow | undefined {
  if (row.runsOn.kind !== "device") return undefined
  const activityAt = time(row.activityAt)
  if (activityAt === undefined) return undefined
  const title = row.threadTitle ?? row.title
  return {
    thread: row.thread, session: row.session, device: row.runsOn.deviceId, harness: row.harness, activityAt,
    ...title && { title }, ...row.project?.folder && { project: row.project.folder }, ...time(row.createdAt) !== undefined && { createdAt: time(row.createdAt) },
  }
}

/** A row of the account's Thread index as a reader gets it, from another device: its words come as the snippet. */
export type CloudThreadIndexItem = ThreadIndexItem

/** A cloud index row as the index keeps another device's Thread: its words come as the search's snippet. */
export function cloudRow(item: CloudThreadIndexItem): ThreadIndexRemoteRow {
  return {
    thread: item.thread, device: item.device, harness: item.harness, createdAt: item.created, activityAt: item.activity,
    ...item.title && { title: item.title }, ...item.project && { project: item.project }, ...item.parent && { parent: item.parent },
    ...item.snippet && { text: item.snippet },
  }
}

export class ThreadIndex {
  readonly #deps: ThreadIndexDeps
  #index: StoppableWorker | undefined
  #reader: StoppableWorker | undefined
  #asked = 0
  readonly #pending = new Map<number, Pending>()
  #opened: Promise<boolean> | undefined
  /** Each journal's and each native file's Thread, as the reader last read the Thread store. */
  #journals = new Map<string, string>()
  #paths = new Map<string, string>()
  /** Each catalog row as the index was last told it, by path. */
  readonly #catalog = new Map<string, string>()
  /** Each journal's archive state as the index was last told it. */
  readonly #journalArchived = new Map<string, boolean>()
  #catalogTimer: ReturnType<typeof setTimeout> | undefined
  #localTimer: ReturnType<typeof setTimeout> | undefined
  #resync: ReturnType<typeof setInterval> | undefined
  #unheard: (() => void) | undefined
  #journalTimer: ReturnType<typeof setTimeout> | undefined
  #listingTimer: ReturnType<typeof setTimeout> | undefined
  readonly #journalsAsked = new Set<string>()
  #backfill: { batch: number; began: number; read: number } | undefined
  #batches = 0
  /** False until the first backfill of the journals finished: a search says so (`ThreadIndexAnswer.complete`). */
  #complete = false
  #stopped = false
  #heard = Promise.resolve()
  #catalogRunning = false
  /** Words the account's index was asked lately: one ask each, however many surfaces search them. */
  readonly #cloudAsked = new Set<string>()
  #catalogAgain = false
  /** Whether a pass has compared the catalog with every unplaced session's row the index holds. */
  #catalogCompared = false

  constructor(deps: ThreadIndexDeps) {
    this.#deps = deps
  }

  /** Opens the index and starts its first look at every source: the Thread store, then the journals and the catalog. */
  start(): void {
    if (this.#opened || this.#stopped) return
    // An index a backfill finished before is whole from its first search: a restart reads only what changed since.
    this.#opened = this.#open().then(async (open) => {
      if (open) this.#complete = (await this.#ask({ type: "meta", key: "backfill" }).catch(() => null)) === "done"
      return open
    })
    void this.#opened.then(async (open) => {
      if (!open) return
      await this.#local()
      this.#journalsNow()
      this.catalogChanged()
      this.listingChanged()
    })
    this.#resync = setInterval(() => this.#localSoon(), RESYNC_MS)
    this.#resync.unref()
    // An edge names a Fin's parent and where it runs: only the Thread store is read again for it, never the catalog or
    // the archive, which no edge changes.
    this.#unheard = this.#deps.edges(() => {
      if (!this.#stopped) this.#localSoon()
    })
  }

  async stop(): Promise<void> {
    this.#stopped = true
    for (const timer of [this.#catalogTimer, this.#localTimer, this.#journalTimer, this.#listingTimer]) clearTimeout(timer)
    clearInterval(this.#resync)
    this.#unheard?.()
    for (const [, pending] of this.#pending) {
      clearTimeout(pending.timer)
      pending.reject(new Error("The Thread index stopped"))
    }
    this.#pending.clear()
    await Promise.all([this.#index?.stop(), this.#reader?.stop()].map((stop) => stop?.catch(() => undefined)))
  }

  async #open(): Promise<boolean> {
    const index = new StoppableWorker(new URL("./thread-index-worker.js", import.meta.url), { workerData: { path: this.#deps.path } })
    this.#index = index
    index.unref()
    const opened = new Promise<boolean>((resolve) => {
      index.on("message", (message: IndexReply) => {
        if (message.id === 0) {
          if (!message.ok) hostWarn("thread-index", "the index couldn't be opened; search reads only what windows list", { error: message.error })
          resolve(message.ok)
          return
        }
        const pending = this.#pending.get(message.id)
        if (!pending) return
        this.#pending.delete(message.id)
        clearTimeout(pending.timer)
        if (message.ok) pending.resolve(message.value)
        else pending.reject(new Error(message.error))
      })
    })
    index.once("error", (error) => hostWarn("thread-index", "the index's worker failed", { error: errorMessage({ error }) }))
    index.once("exit", () => {
      this.#index = undefined
      for (const [, pending] of this.#pending) {
        clearTimeout(pending.timer)
        pending.reject(new Error("The Thread index stopped"))
      }
      this.#pending.clear()
    })
    const reader = new StoppableWorker(new URL("./thread-index-reader-worker.js", import.meta.url))
    this.#reader = reader
    reader.unref()
    // One post at a time, in order: a backfill's end is heard after its last excerpts are written, and a journal's
    // Thread after the store reading that placed it.
    reader.on("message", (message: ReaderPost) => {
      this.#heard = this.#heard.then(() => this.#heardReader(message))
        .catch((error: Error) => hostWarn("thread-index", "a reader post wasn't taken", { type: message.type, error: error.message }))
    })
    reader.once("error", (error) => hostWarn("thread-index", "the index's reader failed", { error: errorMessage({ error }) }))
    return opened
  }

  #ask<K extends IndexAsk["type"]>(ask: Extract<IndexAsk, { type: K }>): Promise<IndexAnswers[K]> {
    const index = this.#index
    if (!index) return Promise.reject(new Error("The Thread index isn't open"))
    const id = ++this.#asked
    return new Promise<IndexAnswers[K]>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        reject(new Error("The Thread index didn't answer in time"))
      }, ASK_MS)
      // SAFETY: the worker answers each ask with what `answer` returns for its type, which `IndexAnswers` names.
      this.#pending.set(id, { resolve: (value) => resolve(value as IndexAnswers[K]), reject, timer })
      index.postMessage({ id, ask })
    })
  }

  /** Writes rows a post at a time, each made ready (`ready`) just before it goes; each post one line of the log. */
  async #write(source: string, patches: readonly ThreadIndexPatch[], ready = (patch: ThreadIndexPatch) => patch): Promise<void> {
    for (let at = 0; at < patches.length; at += PATCHES_PER_POST) {
      const batch = patches.slice(at, at + PATCHES_PER_POST).map(ready)
      const began = performance.now()
      const changed = await this.#ask({ type: "upsert", patches: batch }).catch((error: Error) => {
        hostWarn("thread-index", "rows weren't written", { source, rows: batch.length, error: error.message })
        return 0
      })
      if (changed) hostLog("thread-index", "rows written", { source, rows: batch.length, changed, ms: Math.round(performance.now() - began) })
    }
  }

  // ── The Thread store and journals, through the reader ──────────────────────────────────────────────────────────

  #localWaiting: (() => void) | undefined

  #local(): Promise<void> {
    const store = this.#deps.store
    if (!store || !this.#reader) return Promise.resolve()
    return new Promise((resolve) => {
      this.#localWaiting = resolve
      this.#reader?.postMessage({ type: "local", store, ...this.#deps.device() && { device: this.#deps.device() } } satisfies ReaderAsk)
    })
  }

  #localSoon(): void {
    clearTimeout(this.#localTimer)
    this.#localTimer = setTimeout(() => void this.#local(), SETTLE_MS)
    this.#localTimer.unref()
  }

  async #heardReader(message: ReaderPost): Promise<void> {
    if (this.#stopped) return
    if (message.type === "local-failed") {
      hostWarn("thread-index", "the Thread store wasn't read", { error: message.error })
      this.#settleLocal()
      return
    }
    if (message.type === "local") {
      this.#journals = new Map(message.journals)
      this.#paths = new Map(message.paths)
      // Masked a post at a time: a first read's thousands of titles never hold the loop at once.
      await this.#write("threads", message.patches, (patch) => ({ ...patch, title: masked(patch.title) }))
      // The first reading after a start names every Thread: one deleted while no host ran is gone from it.
      const forget: IndexAsk | undefined = message.first ? { type: "forget-origin", origin: "local", keep: message.patches.map((patch) => patch.thread) }
        : message.gone.length ? { type: "forget", threads: message.gone } : undefined
      if (forget) {
        const gone = await this.#ask(forget).catch(() => 0)
        if (gone) hostLog("thread-index", "Threads gone from the Thread store forgotten", { gone })
      }
      hostLog("thread-index", "Thread store read", { changed: message.patches.length, gone: message.gone.length, journals: message.journals.length, ms: Math.round(message.ms) })
      this.#settleLocal()
      return
    }
    if (message.type === "journals") {
      const archived = this.#deps.archived()
      const patches: ThreadIndexPatch[] = []
      const texts: { key: string; thread: string; version: string; text: string }[] = []
      for (const { conversation, version, excerpt } of message.items) {
        const thread = this.#journals.get(conversation) ?? this.#deps.placement(conversation) ?? `conversation:${conversation}`
        const gone = archived.has(threadArchiveKey({ kind: "live", id: conversation }))
        this.#journalArchived.set(conversation, gone)
        patches.push({
          thread, origin: "local", state: "hot", conversation, archived: gone,
          ...excerpt.title !== undefined && { label: maskWritten(excerpt.title) },
          ...excerpt.folder !== undefined && { folder: excerpt.folder },
          ...excerpt.harness !== undefined && { harness: excerpt.harness },
          ...excerpt.createdAt !== undefined && { createdAt: excerpt.createdAt },
          ...excerpt.activityAt !== undefined && { activityAt: excerpt.activityAt },
        })
        texts.push({ key: `journal:${conversation}`, thread, version, text: maskWritten(excerpt.text) })
      }
      const began = performance.now()
      await this.#write("journals", patches)
      await this.#ask({ type: "texts", texts }).catch((error: Error) => hostWarn("thread-index", "journal excerpts weren't written", { journals: texts.length, error: error.message }))
      if (this.#backfill?.batch === message.batch) {
        this.#backfill.read += message.items.length
        hostLog("thread-index", "backfill progress", { read: this.#backfill.read, ms: Math.round(performance.now() - this.#backfill.began) })
      } else hostLog("thread-index", "journals indexed", { journals: message.items.length, ms: Math.round(performance.now() - began) })
      return
    }
    // A backfill's end: the index says it's whole from now on, across restarts.
    if (this.#backfill?.batch === message.batch) {
      hostLog("thread-index", "backfill finished", { journals: message.asked, read: message.read, unchanged: message.skipped, failed: message.failed, slowestMs: message.slowest, ms: message.ms })
      this.#backfill = undefined
      if (!this.#complete) {
        this.#complete = true
        await this.#ask({ type: "meta", key: "backfill", value: "done" }).catch(() => undefined)
      }
    }
  }

  #settleLocal(): void {
    const waiting = this.#localWaiting
    this.#localWaiting = undefined
    waiting?.()
  }

  /** Every journal read again whose file changed since the index read it: the backfill, resumable by construction. */
  #journalsNow(): void {
    void this.#ask({ type: "versions", prefix: "journal:" }).then((held) => {
      const versions = Object.fromEntries(Object.entries(held).map(([key, version]) => [key.slice("journal:".length), version]))
      const batch = ++this.#batches
      this.#backfill = { batch, began: performance.now(), read: 0 }
      hostLog("thread-index", "backfill started", { indexed: Object.keys(versions).length, complete: this.#complete })
      this.#reader?.postMessage({ type: "journals", batch, root: this.#deps.journals, versions } satisfies ReaderAsk)
    }).catch((error: Error) => hostWarn("thread-index", "the backfill didn't start", { error: error.message }))
  }

  /** A conversation's journal changed (a prompt, a turn's end, a rename): it's read again once the changes settle. */
  journalChanged(conversation: string): void {
    if (!this.#opened || this.#stopped) return
    this.#journalsAsked.add(conversation)
    clearTimeout(this.#journalTimer)
    this.#journalTimer = setTimeout(() => {
      const ids = [...this.#journalsAsked]
      this.#journalsAsked.clear()
      // The reader skips a journal whose version is the one asked with; none is, so each is read.
      this.#reader?.postMessage({ type: "journals", batch: ++this.#batches, root: this.#deps.journals, ids, versions: {} } satisfies ReaderAsk)
    }, SETTLE_MS)
    this.#journalTimer.unref()
  }

  // ── The catalog and the account ───────────────────────────────────────────────────────────────────────────────

  /** The catalog changed: its rows are compared with what the index was told, a slice a turn, once the changes settle. */
  catalogChanged(): void {
    if (!this.#opened || this.#stopped) return
    clearTimeout(this.#catalogTimer)
    this.#catalogTimer = setTimeout(() => void this.#catalogPass(), SETTLE_MS)
    this.#catalogTimer.unref()
  }

  async #catalogPass(): Promise<void> {
    if (this.#catalogRunning) {
      this.#catalogAgain = true
      return
    }
    this.#catalogRunning = true
    try {
      const rows = [...this.#deps.catalogRows()]
      const archived = this.#deps.archived()
      const patches: ThreadIndexPatch[] = []
      const present = new Set<string>()
      for (let at = 0; at < rows.length; at += CATALOG_SLICE) {
        for (const ref of rows.slice(at, at + CATALOG_SLICE)) {
          if (!listedAsThread(ref) || internalReviewSession(ref)) continue
          present.add(ref.path)
          const gone = Boolean(ref.archived) || archived.has(threadArchiveKey({ kind: "file", path: ref.path })) ||
            (ref.nativeId !== undefined && archived.has(threadArchiveKey({ kind: "native", provider: ref.harness, nativeId: ref.nativeId })))
          const thread = this.#paths.get(ref.path) ?? ref.threadId ?? sessionKey(ref)
          const title = contextFreeTitle(ref.title)
          const sign = JSON.stringify([thread, ref.updatedAt, title, ref.cwd, ref.cold, gone])
          if (this.#catalog.get(ref.path) === sign) continue
          this.#catalog.set(ref.path, sign)
          patches.push({
            thread, origin: "local", path: ref.path, harness: ref.harness, state: ref.cold ? "cold" : "hot", archived: gone,
            ...title && { label: maskWritten(title) }, ...ref.cwd && { folder: ref.cwd },
            ...time(ref.updatedAt) !== undefined && { activityAt: time(ref.updatedAt) },
          })
        }
        // What else the host has to do goes between slices.
        await new Promise((next) => setImmediate(next))
        if (this.#stopped) return
      }
      // A native session gone from every store leaves the index too, if it was a Thread of its own.
      const removed = [...this.#catalog.keys()].filter((path) => !present.has(path))
      for (const path of removed) this.#catalog.delete(path)
      if (patches.length) await this.#write("catalog", patches)
      // The first pass after a start compares with the index's own rows: a session removed while no host ran, or before
      // this pass, is in no map here. A catalog that lists nothing yet isn't taken as one that lost everything.
      const threads = !this.#catalogCompared && rows.length
        ? (await this.#ask({ type: "unplaced" }).catch(() => [])).flatMap(([thread, path]) => present.has(path) ? [] : [thread])
        : (await Promise.all(removed.flatMap((path) => this.#paths.has(path) ? [] : [this.#ask({ type: "at-path", path }).catch(() => null)])))
          .filter((thread): thread is string => thread?.startsWith("session:") ?? false)
      if (rows.length) this.#catalogCompared = true
      if (threads.length) await this.#ask({ type: "forget", threads }).catch(() => undefined)
    } finally {
      this.#catalogRunning = false
      if (this.#catalogAgain) {
        this.#catalogAgain = false
        this.catalogChanged()
      }
    }
  }

  /** Names changed (`thread-titles`): written as they are, and the Thread store read again for anything else that did. */
  titlesChanged(titles: readonly ThreadTitleEntry[]): void {
    if (!this.#opened || this.#stopped || !titles.length) return
    void this.#write("titles", titles.map((entry) => ({ thread: entry.thread, origin: "local", title: masked(entry.title) ?? null })))
  }

  /** Something about the Thread store's Threads changed (a group, an archive, a merge): read again once it settles. */
  threadsChanged(): void {
    if (!this.#opened || this.#stopped) return
    this.#localSoon()
    this.catalogChanged()
    // A journal archived or restored changes no file of its own.
    const archived = this.#deps.archived()
    const flipped = [...this.#journalArchived].filter(([conversation, was]) => archived.has(threadArchiveKey({ kind: "live", id: conversation })) !== was)
    if (flipped.length) {
      const patches = flipped.flatMap(([conversation, was]) => {
        this.#journalArchived.set(conversation, !was)
        const thread = this.#journals.get(conversation) ?? this.#deps.placement(conversation)
        return thread ? [{ thread, origin: "local" as const, archived: !was }] : []
      })
      void this.#write("archives", patches)
    }
  }

  /**
   * What the account says it holds of other devices' Threads (`origin`): their listing, the history inventory, or the
   * cloud history index's rows. They replace that source's rows, so a Thread it no longer names leaves the index; a
   * Thread this device holds keeps its own row.
   */
  async ingestRemote(origin: Exclude<ThreadIndexOrigin, "local">, rows: Iterable<ThreadIndexRemoteRow>, replace = true): Promise<void> {
    if (!this.#opened || this.#stopped || !(await this.#opened)) return
    const own = this.#deps.device()
    const patches: ThreadIndexPatch[] = []
    const texts: { key: string; thread: string; version: string; text: string }[] = []
    for (const row of rows) {
      if (own && row.device === own) continue
      patches.push({
        thread: row.thread, origin, state: "remote", device: row.device, activityAt: row.activityAt,
        ...row.title && { label: maskWritten(row.title) }, ...row.harness && { harness: row.harness },
        ...row.project && { project: row.project }, ...row.parent && { parent: row.parent },
        ...row.createdAt !== undefined && { createdAt: row.createdAt },
      })
      if (row.text) texts.push({ key: `${origin}:${row.thread}`, thread: row.thread, version: String(row.activityAt), text: maskWritten(row.text) })
    }
    await this.#write(origin, patches)
    if (texts.length) await this.#ask({ type: "texts", texts }).catch(() => undefined)
    if (replace) await this.#ask({ type: "forget-origin", origin, keep: patches.map((patch) => patch.thread) }).catch(() => undefined)
  }

  /**
   * The account's list changed: another device's Threads go in as the list says them. A row the list withdraws (a
   * Thread quiet for a week) stays: the index is never pruned, and the cloud history's rows say the rest of it.
   */
  listingChanged(): void {
    const listed = this.#deps.listed
    if (!listed || !this.#opened || this.#stopped) return
    clearTimeout(this.#listingTimer)
    this.#listingTimer = setTimeout(() => {
      const rows = [...listed()].flatMap((row) => listedRow(row) ?? [])
      void this.ingestRemote("listing", rows, false)
    }, SETTLE_MS)
    this.#listingTimer.unref()
  }

  /** What the host says (`emit`), for what it changes of the index's sources. */
  heard(event: HostEvent): void {
    if (event.type === "threads" || event.type === "thread-ref" || event.type === "thread-removed") this.catalogChanged()
    else if (event.type === "thread-titles") this.titlesChanged(event.titles)
    // A Thread filed or taken out: its parent is read again.
    else if (event.type === "thread-group" || event.type === "thread-archives" || event.type === "thread-parents") this.threadsChanged()
  }

  // ── Asking ────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Threads matching `query`, best first. A host whose index isn't open answers with none, never an error. */
  async search(query: ThreadIndexQuery): Promise<ThreadIndexAnswer> {
    const empty: ThreadIndexAnswer = { hits: [], total: 0, ms: 0, complete: false }
    if (!this.#opened || !(await this.#opened) || !query.query.trim()) return empty
    const answer = await this.#ask({ type: "search", query: { ...query, limit: Math.min(query.limit ?? 50, THREAD_INDEX_HITS) } })
      .catch((error: Error) => {
        hostWarn("thread-index", "a search didn't finish", { error: error.message })
        return empty
      })
    this.#askCloud(query.query.trim())
    return { ...answer, hits: answer.hits.map((hit) => this.#mentionable(hit)), complete: this.#complete && answer.complete }
  }

  /** A hit with the token an @-mention writes for it, from the session the catalog lists at its path. */
  #mentionable(hit: ThreadIndexHit): ThreadIndexHit {
    const ref = hit.path ? this.#deps.catalogRef(hit.path) : undefined
    return ref ? { ...hit, mention: threadToken(ref.harness, threadReferenceId(ref)).slice(1) } : hit
  }

  /**
   * The account's index asked the same words, behind the local answer, which never waits for it: what it finds of
   * other devices' Threads goes into this index, so the next keystroke's search has it, and stays.
   */
  #askCloud(text: string): void {
    const cloudSearch = this.#deps.cloudSearch
    if (!cloudSearch || text.length < 2 || this.#cloudAsked.has(text)) return
    this.#cloudAsked.add(text)
    if (this.#cloudAsked.size > 256) this.#cloudAsked.delete(this.#cloudAsked.values().next().value ?? text)
    void cloudSearch(text)
      .then((items) => items.length ? this.ingestRemote("cloud", items.map(cloudRow), false) : undefined)
      .catch((error: Error) => hostWarn("thread-index", "the account's index wasn't searched", { error: error.message }))
  }

  async older(query: ThreadIndexOlder): Promise<ThreadIndexPage> {
    if (!this.#opened || !(await this.#opened)) return { hits: [], total: 0 }
    return this.#ask({ type: "older", query }).catch(() => ({ hits: [], total: 0 }))
  }

  /**
   * How a window opens a hit it doesn't list: by its newest native session's row, which the catalog reads back just in
   * time (`ensureLocal`, then `pullCold`) when its records went cold; else its journal's conversation; else, for
   * another device's Thread, that device's (its reading copy, or a live read of its owner).
   */
  async open(thread: string): Promise<ThreadIndexOpen> {
    if (!this.#opened || !(await this.#opened)) return { kind: "missing" }
    const hit = await this.#ask({ type: "hit", thread }).catch(() => null)
    if (!hit) return { kind: "missing" }
    const ref = hit.path ? this.#deps.catalogRef(hit.path) : undefined
    if (ref) return { kind: "ref", ref }
    // Another device's Thread, a Fin placed there from here among them, says its conversation there for a window that
    // lists it, and falls back to how it's found when the window no longer does.
    if (hit.state === "remote") return { kind: "remote", thread, ...hit.device && { device: hit.device }, ...hit.title && { title: hit.title },
      ...hit.conversation && { conversation: hit.conversation } }
    if (hit.conversation) return { kind: "conversation", conversation: hit.conversation, thread }
    return { kind: "missing" }
  }

  declare(methods: MethodTable): void {
    methods.handle("mako:thread-index-search", (query: ThreadIndexQuery) => this.search(query))
    methods.handle("mako:thread-index-older", (query: ThreadIndexOlder) => this.older(query))
    methods.handle("mako:thread-index-open", (thread: string) => this.open(thread))
  }
}
