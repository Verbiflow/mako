import { createHash, randomUUID } from "node:crypto"
import { createReadStream } from "node:fs"
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { createInterface } from "node:readline"
import { setImmediate as nextTurn } from "node:timers/promises"
import { recordsOverHttp } from "@mako/protocol/records-http"
import type { ThreadRef } from "./format.js"
import { NativeStores } from "./read-only-sqlite.js"
import { inSlices, SLICE_MS } from "./slices.js"
import { RecordStore, type CaptureHeads } from "./record-store.js"
import { statRecord } from "./record-files.js"
import { copyIdentity, placeCopy, writeCopy, type WrittenCopy } from "./copy-writes.js"
import type { RecordRemote, RecordsLink } from "./record-sync.js"
import { namedWork, type WorkUnderWay } from "./loop-watch.js"
import { HistoryLane, HISTORY_PACE, ScopedUploads, uploadRemote, type SyncScope, type UploadsStatus } from "./scoped-uploads.js"
import type { SessionView } from "./view-cache.js"
import { ZstdFrames } from "./zstd-frames.js"
import { FolderCopyStore } from "./folder-copy-store.js"
import { isJournalRecords } from "./journal-records.js"
import { COPY_FORMAT, CopyHeaderSchema, CopyReader, type CopyHeader, type CopyPage, type CopyReaderOptions, type HeldCopy, type ReadCopy } from "./copy-reader.js"
import type { UploadBudget } from "./upload-budget.js"
import { LinkCredential } from "./link-credential.js"

/**
 * A device's reading copies: each Session its account lists, as Mako draws it (its view's entries, one JSON line
 * each), kept in the account's records for that device, so another device reads one while this one is off. Not the
 * Session's records: a Cursor chat's records hold its store's every checkpoint, and an editor chat's the editor's whole
 * database; a copy holds only what Mako shows, and reads on a device without the harness. The records go up beside
 * it, to the device's originals (`SessionCatalog.syncOriginals`), for continuing the Session anywhere.
 *
 * A copy is written where its Session changed and its turn came: one at work or worked in today within seconds of
 * its capture (`changed`; at most every second, a large one less often, its size permitting), an older one a minute
 * after it last went, in the scope's order (`SyncScope`), the ones at work first. Each is captured into a record
 * store of its own, so content-defined chunks carry only what changed, and pushed to the account in the same order
 * (`ScopedUploads`), which keeps in that store what the account holds. A copy at rest is written only once the
 * pushes of the copies at work before it have ended, so theirs reach the account first.
 */
export { COPY_FORMAT, CopyHeaderSchema, CopyPageSchema, parseCopy, type CopyHeader, type CopyPage, type ReadCopy } from "./copy-reader.js"
export { FolderCopyStore } from "./folder-copy-store.js"

/** How the catalog reads a Session as Mako draws it, decoding only when its view is out of date: what a copy reads of it. */
type CopySource = { view: Pick<SessionView, "total" | "translator" | "json" | "copyPrefix">; ref: ThreadRef; release?: (() => void) | undefined }
export type CopyViews = {
  view(path: string): Promise<CopySource | null>
  stamp(path: string): string | null
  /** Each harness's `translatorBuild`. */
  translator(harness: string): string
}

/** How often a Session at work is copied, at the most: a large one waits longer, by its size (`MS_PER_MIB`). */
const BUSY_EVERY_MS = 1_000
/** And one at rest since before today, after it last went. */
const REST_EVERY_MS = 60_000
/**
 * Pace the bytes a refresh read. An immutable prefix skipped on the last busy refresh costs no reads.
 * A cold write, a restart or a copy at rest pays for its full size.
 */
const MS_PER_MIB = 100
/**
 * The target share of a core for busy refreshes together. Each waits its previous refresh's CPU time,
 * times the Sessions at work, over this share. A copy of a Fin's transcript cost its whole decode, about 4.6 ms a
 * MiB, not the 0.7 ms its write does, while a decode started again only where a turn began (its harness writes one
 * long turn); paced by size alone, each Session at work took a twentieth of a core, and ten Fins at work kept the sync
 * daemon at 46% of a core and reading 11 MB/s. A decoder that marks points inside a turn makes the decode cost the
 * lines since the last copy, and the writer can skip entries in the first unchanged file. A copy is what another device reads while this one is off; one that's
 * online is read live, so a busy copy a few seconds further behind is never what a reader sees.
 */
const COPIES_SHARE = 0.05
/** The least a wake for a Session's turn waits, so turns due together are one look. */
const WAKE_LEAST_MS = 100
/**
 * A copy is written this many entries at a time, as bytes, the thread free between them for the requests it answers.
 * Few enough that a slice of large entries (a tool's whole output) stays a few MiB: written in one go, as strings, a
 * 150 MB copy took the sync daemon past 500 MB and its memory guard retired it.
 */
const COPY_SLICE_ENTRIES = 64
const NEWLINE = Buffer.from("\n")
/** How often copies are looked at; a look that finds nothing changed reads a stamp a Session. */
const LOOK_EVERY_MS = 5_000
/** Catching up on copies goes at no more than this, so a first upload of a week never fills the connection. */
const COPIES_BYTES_PER_SECOND = 1024 * 1024
/**
 * How often the copies' store drops the chunks only superseded versions named and compacts its packs (`#tidy`): each
 * rewrite leaves the chunks it changed behind, tens of KB, and a repack reads every version's chunk list to find them.
 */
const TIDY_EVERY_MS = 24 * 60 * 60_000
/** Where the last tidy's time is kept, in the copies' folder: a daemon restarted often still tidies daily. */
const TIDIED = "tidied-at"

/**
 * Where a Session's copy is written, under the copies' folder. Not `.jsonl`: the record store takes a `.jsonl` file
 * that grew as an append, checking only its old end (a harness's transcript is only ever appended to), while a copy's
 * header changes with every write and an entry can change in place, so each copy is taken as a whole version, and
 * content-defined chunks still carry only what changed. Its writer says what of it it kept (`writeCopy`), so the
 * capture cuts and hashes only the rest.
 */
export function copyFile(folder: string, harness: string, nativeId: string): string {
  return join(folder, "files", copyName(harness, nativeId))
}

/**
 * Beside a copy while it's written and until its capture lands: a copy whose header is newer than what the store holds
 * says so by it, and is written and captured again rather than taken as held (`ReadingCopies.#fromFile`).
 */
function uncapturedMark(file: string): string {
  return `${file}.uncaptured`
}

/** A copy's file within its root, the same where it's written and where another device restores it. */
function copyName(harness: string, nativeId: string): string {
  return join(harness, `${createHash("sha1").update(nativeId).digest("hex")}.copy`)
}

/** A copy's first line, read without reading the rest; null when there's none or it isn't one. */
export async function readCopyHeader(file: string): Promise<CopyHeader | null> {
  const input = createReadStream(file, { end: 64 * 1024 })
  const lines = createInterface({ input, crlfDelay: Infinity })
  try {
    for await (const line of lines) {
      const parsed = CopyHeaderSchema.safeParse(JSON.parse(line))
      return parsed.success ? parsed.data : null
    }
    return null
  } catch {
    return null
  } finally {
    // Closing the lines only pauses the file under them: a copy longer than its first line stayed open, one more each
    // look at it (413 in a day's sync daemon on one Mac).
    lines.close()
    input.destroy()
  }
}

// Count worker threads too. Other daemon work running alongside a refresh makes this conservative,
// while time descheduled or waiting on disk no longer counts as a busy core.
function processCpuMs(): number {
  const { user, system } = process.cpuUsage()
  return (user + system) / 1_000
}

function sizeInterval(bytes: number): number {
  return (bytes / (1024 * 1024)) * MS_PER_MIB
}

/** The busy interval is for one Session. The number sharing it can change between looks. */
type Copied = {
  display?: Wanted["display"]
  stamp: string
  at: number
  bytes: number
  busyIntervalMs?: number
  prefix?: { id: string; entries: number; bytes: number; identity: string }
  busyBytes?: number
}
type Wanted = SyncScope["sessions"][number]
const keyOf = (session: { harness: string; nativeId: string }) => `${session.harness}\n${session.nativeId}`

// A legacy file has no placement to contradict. Leave it until its records change.
function moved(copied: Copied, session: Pick<Wanted, "display">): boolean {
  return !!copied.display && !!session.display && (copied.display.tag !== session.display.tag || copied.display.session !== session.display.session)
}

export class ReadingCopies {
  readonly #folder: string
  readonly #views: CopyViews
  readonly #log: (level: "info" | "warn", message: string, fields: Record<string, string | number>) => void
  readonly #now: () => number
  readonly #cpuMs: () => number
  readonly #remote: (link: LinkCredential) => RecordRemote
  /** Asks the host for this link renewed (`LinkCredential`). */
  readonly #linkDue: (() => void) | undefined
  #store: RecordStore | null = null
  #uploads: ScopedUploads | null = null
  #link: LinkCredential | null = null
  #opening?: Promise<void>
  #scope: SyncScope | null = null
  /** What each Session's copy was last written from, by `<harness>\n<native id>`; read from the files after a restart. */
  readonly #copied = new Map<string, Copied>()
  /** The one look under way: every other waits for it, merged into the next. */
  #looking: Promise<void> | undefined
  /** A Session can move from history to the window during a draw. Both use the same file and capture. */
  readonly #drawing = new Map<string, Promise<void>>()
  /** A look over the whole scope is wanted next. */
  #all = false
  /** Sessions captured since the look under way began, looked at once it ends: a burst of captures is one look. */
  readonly #captured = new Map<string, Wanted>()
  #timer: ReturnType<typeof setInterval> | undefined
  /** Sessions changed before their turn came, by `<harness>\n<native id>`, with when it comes (`#arm`). */
  readonly #waiting = new Map<string, number>()
  #wake: { timer: ReturnType<typeof setTimeout> } | undefined
  /** Names each copy while it's written, for the watch on the process's loop. */
  readonly #work: WorkUnderWay | undefined
  /** The zstd context a copy reads its view's compressed entries through (`ZstdFrames`). */
  readonly #frames = new ZstdFrames()
  /** The bytes this process's uploads share, the originals' included (`UploadBudget`). */
  readonly #budget: UploadBudget | undefined
  readonly #history: HistoryLane
  #windowReady = false
  #stopped = false
  /** The open store `#tidy` last tried its backlog in: once an open (`RecordStore.supersedeBacklog`). */
  #backlogTried: RecordStore | null = null
  /** The repack under way (`#tidy`). */
  #tidying: Promise<void> | undefined

  constructor(
    folder: string,
    views: CopyViews,
    log: (level: "info" | "warn", message: string, fields: Record<string, string | number>) => void,
    options: { now?: () => number; cpuMs?: () => number; remote?: (link: LinkCredential) => RecordRemote; work?: WorkUnderWay; budget?: UploadBudget; history?: HistoryLane; linkDue?: () => void } = {}
  ) {
    this.#work = options.work
    this.#linkDue = options.linkDue
    this.#budget = options.budget
    this.#history = options.history ?? new HistoryLane(HISTORY_PACE)
    this.#folder = folder
    this.#views = views
    this.#log = log
    this.#now = options.now ?? Date.now
    this.#cpuMs = options.cpuMs ?? processCpuMs
    this.#remote = options.remote ?? uploadRemote
  }

  /** The Sessions to keep copies of, most wanted first; said again as the list changes. */
  scope(given: SyncScope): void {
    // A journal's backup is a record, not a Session: it never has a copy, whatever a scope lists.
    const session = (key: string) => !isJournalRecords(key.slice(0, key.indexOf("\n")))
    const scope: SyncScope = {
      ...given, sessions: given.sessions.filter(each => !isJournalRecords(each.harness)),
      ...given.inventory && { inventory: { ...given.inventory, readings: given.inventory.readings?.filter(each => session(each.key)) } },
    }
    this.#scope = scope
    this.#windowReady = false
    this.#uploads?.scope(scope)
    this.#look()
  }

  /** Where copies go (this device's records in the account); null stops. A renewed credential goes on where it was. */
  link(link: RecordsLink | null): void {
    const held = this.#link
    if (link && held && held.current.id === link.id && held.current.base === link.base) {
      held.current = link
      return
    }
    this.#uploads?.stop()
    this.#uploads = null
    this.#link = null
    this.#opening = undefined
    if (this.#timer) clearInterval(this.#timer)
    this.#timer = undefined
    if (this.#wake) clearTimeout(this.#wake.timer)
    this.#wake = undefined
    if (!link || this.#stopped) return
    this.#link = new LinkCredential(link, this.#linkDue)
    this.#windowReady = false
    this.#timer = setInterval(() => {
      if (!this.#uploads) this.#connect()
      else {
        this.#uploads.look()
        this.#look()
      }
    }, LOOK_EVERY_MS)
    this.#timer.unref?.()
    this.#connect()
  }

  /** A missing head makes a matching display file look uncaptured. Keep
   * drawing and sending paused until the whole snapshot is ready. */
  #connect(): void {
    const remote = this.#link
    if (!remote || this.#opening) return
    const connect = async () => {
      const store = this.#open()
      if (store.capturesFound()) return this.#start(store, remote)
      await nextTurn()
      if (this.#link !== remote) return
      const heads = await inSlices(store.initialCopyHeads(), SLICE_MS, () => this.#link !== remote)
      if (this.#link === remote) this.#start(store, remote, heads)
    }
    this.#opening = connect()
      .catch((error: Error) => {
        if (this.#link === remote) this.#log("warn", "copies couldn't read the store", { error: error.message })
      })
      .finally(() => {
        if (this.#link === remote) this.#opening = undefined
      })
  }

  #start(store: RecordStore, remote: LinkCredential, initialHeads?: CaptureHeads): void {
    this.#uploads = new ScopedUploads(store, this.#remote(remote), this.#log, {
      initialHeads, bytesPerSecond: COPIES_BYTES_PER_SECOND, pushName: "push copy", work: this.#work, budget: this.#budget,
      now: this.#now, history: this.#history, windowReady: () => this.#windowReady,
      prepare: async (session, path, signal) => {
        const key = keyOf(session)
        const file = copyFile(this.#folder, session.harness, session.nativeId)
        const records = this.#views.stamp(path)
        if (!records) throw new Error("The Session is not available to read.")
        const stamp = `${records}\n${this.#views.translator(session.harness)}`
        const copied = this.#copied.get(key) ?? await this.#fromFile(session, file)
        if (copied?.stamp !== stamp) await this.#copy({ ...session, path }, key, file, stamp, signal)
        if (this.#copied.get(key)?.stamp !== stamp) throw new Error("The Session changed while it was being read.")
      },
    })
    if (this.#scope) this.#uploads.scope(this.#scope)
    this.#look()
  }

  /** Pin the exact destination for the duration of a cold check. A renewal keeps its identity. */
  verification(harness: string, nativeId: string) {
    const link = this.#link
    if (!link || !this.#uploads) return null
    const current = () => link === this.#link && !this.#drawing.has(keyOf({ harness, nativeId })) && !this.#uploads?.pushing(harness, nativeId)
    return { remote: this.#remote(link), base: link.current.base, current }
  }

  /** How the copies' uploads go; null without a link. */
  status(): UploadsStatus | null {
    return this.#uploads?.status() ?? null
  }

  /**
   * Whether another device can read the Session as it is now: its copy in the account, and drawn from the Session's
   * records as they are (a newer copy waits for its turn otherwise: `current`).
   */
  readable(session: Wanted): boolean {
    return (this.#uploads?.inCloud(session.harness, session.nativeId) ?? false) && this.current(session)
  }

  /** Whether the Session's copy was written from its records as they are now; true when its records can't be read. */
  current(session: Wanted): boolean {
    const records = this.#views.stamp(session.path)
    const copied = this.#copied.get(keyOf(session))
    return !records || !copied || !moved(copied, session) && copied.stamp === `${records}\n${this.#views.translator(session.harness)}`
  }

  /**
   * The Session's copy goes from this Mac, its records gone cold (`SessionCatalog.evictCold`): the file it was drawn
   * into and the store's records of it. Another device reads it from the account; drawn again here once it's in scope.
   */
  async drop(harness: string, nativeId: string): Promise<void> {
    if (this.#stopped) return
    // Keep the display file if the store changed under cleanup. A leftover
    // file after a successful commit cannot count as held without its head.
    await this.#open().forget(harness, nativeId)
    this.#uploads?.droppedCopy(harness, nativeId)
    this.#copied.delete(keyOf({ harness, nativeId }))
    const file = copyFile(this.#folder, harness, nativeId)
    await Promise.all([rm(file, { force: true }), rm(uncapturedMark(file), { force: true })])
  }

  /** Once the look under way and the pushes it started have settled. */
  async settled(): Promise<void> {
    while (this.#opening) await this.#opening
    while (this.#looking) await this.#looking
    await this.#uploads?.settled()
    await this.#tidying
  }

  stop(): void {
    this.#stopped = true
    this.link(null)
    this.#store?.close()
    this.#store = null
    this.#frames.close()
  }

  #open(): RecordStore {
    // Each copy's newest version only, and the one the account holds: every write supersedes the one before.
    this.#store ??= new RecordStore(join(this.#folder, "store"), new NativeStores(true, join(this.#folder, "restored")), { newestOnly: true, fileDigests: false, copyLayout: true })
    return this.#store
  }

  /**
   * The versions a build before kept in the store, dropped once (`RecordStore.supersedeBacklog`): a turn of the store
   * at a time with the loop turning between, after the first look, never on the way to it. Done in a store, it reads
   * one row: what a capture or push supersedes goes as it does. Tried once each time the store opens, whatever its
   * outcome: one that fails is said once and tried again at the next open, and never keeps the repack from its turn.
   * A store this can't write to (another build's newer format) is left as it is.
   *
   * At most daily, the store's repack (`RecordStore.repack`): the chunks only superseded versions named dropped, and
   * packs mostly dead rewritten. Not laid out by session, which a copy read whole never needs; no sweep of every chunk.
   */
  #tidy(): void {
    if (this.#tidying || this.#stopped) return
    const marker = join(this.#folder, TIDIED)
    this.#tidying = (async () => {
      const store = this.#open()
      if (store.access === "read") return
      if (this.#backlogTried !== store) {
        this.#backlogTried = store
        const swept = await store.supersedeBacklog().catch((error: Error) => {
          this.#log("warn", "copies' superseded versions couldn't be dropped", { error: error.message })
          return null
        })
        if (swept?.versions) this.#log("info", "copies' superseded versions dropped", { versions: swept.versions, units: swept.units, ms: swept.ms })
      }
      const last = Number((await readFile(marker, "utf8").catch(() => "")) || 0)
      if (this.#now() - last < TIDY_EVERY_MS || this.#stopped) return
      await writeFile(marker, String(this.#now()))
      const report = await store.repack({ group: false, sweep: false })
      if (report.ran && (report.dropped || report.packsRemoved || report.copied))
        this.#log("info", "copies' store tidied", { dropped: report.dropped, droppedBytes: report.droppedBytes, copied: report.copied, packsRemoved: report.packsRemoved, packBytesBefore: report.packBytesBefore, packBytesAfter: report.packBytesAfter, ms: report.ms })
    })()
      .catch((error: Error) => this.#log("warn", "copies' store couldn't be tidied", { error: error.message }))
      .finally(() => (this.#tidying = undefined))
  }

  /**
   * A Session's records were just captured: its copy is looked at now, alone, instead of at the next look over the
   * whole scope, so a turn that just ended is readable elsewhere within seconds. One not in scope is nothing to do;
   * captures that land while a look is under way are looked at together once it ends.
   */
  changed(harness: string, nativeId: string): void {
    const key = keyOf({ harness, nativeId })
    const session = this.#uploads?.wanted(key)
    if (!session) return
    this.#captured.set(key, session)
    this.#next()
  }

  /** Looks at every Session in scope, now or once the look under way ends. */
  #look(): void {
    this.#all = true
    this.#next()
  }

  /**
   * Starts the look wanted unless one is under way: one look at a time, whatever asks, so neither a scope said again
   * nor a run of captures stacks looks up behind it. A look over the whole scope takes in the captured ones.
   */
  #next(): void {
    if (this.#stopped || !this.#uploads || !this.#scope || this.#looking) return
    let only: Wanted[] | undefined
    if (this.#all) this.#captured.clear()
    else if (this.#captured.size) only = [...this.#captured.values()]
    else return
    this.#all = false
    this.#captured.clear()
    this.#looking = this.#lookOnce(only)
      .catch((error: Error) => {
        this.#log("warn", "copies stopped looking", { error: error.message })
        // A failed view must not hold the other store behind this pass indefinitely.
        if (!this.#all && !this.#windowReady) {
          this.#windowReady = true
          this.#uploads?.look()
        }
      })
      .finally(() => {
        this.#looking = undefined
        this.#next()
      })
  }

  async #lookOnce(only?: readonly Wanted[]): Promise<void> {
    const scope = this.#scope
    if (!scope) return
    // The pushes of the copies at work this look wrote. One at rest is written once they've ended: the uploads run two
    // pushes at once, and a small copy at rest pushed beside a large one at work reached the account first.
    const atWork: Promise<void>[] = []
    const busy = Math.max(1, scope.sessions.reduce((count, session) => count + (session.busy ? 1 : 0), 0))
    for (const session of only ?? scope.sessions) {
      if (this.#stopped || !this.#uploads || this.#scope !== scope) return
      const key = keyOf(session)
      if (this.#uploads.wanted(key)?.path !== session.path) continue
      const records = this.#views.stamp(session.path)
      if (!records) continue
      const stamp = `${records}\n${this.#views.translator(session.harness)}`
      const file = copyFile(this.#folder, session.harness, session.nativeId)
      const copied = this.#copied.get(key) ?? (await this.#fromFile(session, file))
      if (copied?.stamp === stamp && !moved(copied, session)) continue
      const now = this.#now()
      // One at work, or worked in today, goes again within seconds of a change: a turn that just ended is the one another
      // device opens next. Older ones changing again wait a minute. A large one, either way, as its size allows, and every
      // one at work as their copies' time allows together (`COPIES_SHARE`).
      const every = Math.max(
        session.busy || session.tier === "day" ? BUSY_EVERY_MS : REST_EVERY_MS,
        sizeInterval((session.busy ? copied?.busyBytes : undefined) ?? copied?.bytes ?? 0),
        session.busy ? (copied?.busyIntervalMs ?? 0) * busy : 0
      )
      if (copied && !moved(copied, session) && now - copied.at < every) {
        // Changed before its turn: it goes once its turn comes, not at the next look over the scope.
        this.#waiting.set(key, copied.at + every)
        continue
      }
      this.#waiting.delete(key)
      if (!session.busy && atWork.length) {
        await Promise.all(atWork.splice(0))
        if (this.#stopped || !this.#uploads || this.#scope !== scope) return
      }
      await namedWork(this.#work, `copy ${session.harness} ${session.nativeId.slice(0, 8)}`, () => this.#copy(session, key, file, stamp))
      const push = session.busy ? this.#uploads?.pushing(session.harness, session.nativeId) : undefined
      if (push) atWork.push(push)
    }
    if (!only && this.#scope === scope && this.#uploads) {
      await this.#uploads.checkCopies(async (session, path) => {
        const stamp = this.#views.stamp(path)
        if (!stamp) return true
        const key = keyOf(session)
        const copied = this.#copied.get(key) ?? await this.#fromFile(session, copyFile(this.#folder, session.harness, session.nativeId))
        return copied?.stamp === `${stamp}\n${this.#views.translator(session.harness)}`
      })
      if (this.#scope !== scope) return
      this.#windowReady = true
      this.#uploads?.look()
    }
    this.#arm()
    this.#tidy()
  }

  /** Wakes for the first of the Sessions waiting for their turn, and looks at every one whose turn came then. */
  #arm(): void {
    if (this.#wake) clearTimeout(this.#wake.timer)
    this.#wake = undefined
    if (!this.#waiting.size || this.#stopped) return
    const at = Math.min(...this.#waiting.values())
    const timer = setTimeout(() => {
      this.#wake = undefined
      const now = this.#now()
      for (const [key, due] of this.#waiting) {
        if (due > now) continue
        this.#waiting.delete(key)
        const session = this.#uploads?.wanted(key)
        if (session) this.#captured.set(key, session)
      }
      this.#next()
      this.#arm()
    }, Math.max(WAKE_LEAST_MS, at - this.#now()))
    timer.unref?.()
    this.#wake = { timer }
  }

  async #fromFile(session: Pick<Wanted, "harness" | "nativeId">, file: string): Promise<Copied | undefined> {
    // A display file can outlive its capture. A matching header alone would leave nothing for the uploader.
    if (!this.#uploads?.held(session.harness, session.nativeId)) return undefined
    // Written and not yet captured (the capture failed, or the host stopped between them): its header's stamp is the
    // Session's, but the store, and so the account, holds the copy before. Written and captured again at its turn.
    if (await stat(uncapturedMark(file)).then(() => true, () => false)) return undefined
    const header = await readCopyHeader(file)
    if (!header || header.harness !== session.harness || header.nativeId !== session.nativeId) return undefined
    const bytes = (await stat(file).catch(() => null))?.size ?? 0
    const copied = { display: header.display, stamp: header.stamp, at: header.at, bytes }
    this.#copied.set(keyOf(session), copied)
    return copied
  }

  async #copy(session: Pick<Wanted, "harness" | "nativeId" | "path" | "display">, key: string, file: string, stamp: string, signal?: AbortSignal): Promise<void> {
    const uploads = this.#uploads
    const stopped = () => {
      if (this.#stopped || !uploads || this.#uploads !== uploads) return true
      if (signal) return signal.aborted
      const wanted = uploads.wanted(key)
      return wanted?.path !== session.path || wanted.display?.tag !== session.display?.tag || wanted.display?.session !== session.display?.session
    }
    while (this.#drawing.has(key)) await this.#drawing.get(key)
    const copied = this.#copied.get(key)
    if (stopped() || copied?.stamp === stamp && !moved(copied, session)) return
    const cpuBefore = this.#cpuMs()
    const draw = async () => {
      await mkdir(dirname(file), { recursive: true })
      if (stopped()) return
      const served = await this.#views.view(session.path)
      if (!served) return
      try {
        if (!stopped()) await this.#write(session, key, file, stamp, served, stopped, cpuBefore)
      } finally {
        served.release?.()
      }
    }
    const drawing = draw().finally(() => this.#drawing.delete(key))
    this.#drawing.set(key, drawing)
    await drawing
    if (!signal && !stopped() && this.#copied.get(key)?.stamp === stamp) uploads?.look()
  }

  async #write(session: Pick<Wanted, "harness" | "nativeId" | "display">, key: string, file: string, stamp: string, { view, ref }: CopySource, stopped: () => boolean, cpuBefore: number): Promise<void> {
    if (ref.harness !== session.harness || ref.nativeId !== session.nativeId || ref.archived || ref.nativeArchived || ref.copyOnly) return
    const header: CopyHeader = { display: session.display, copy: COPY_FORMAT, harness: session.harness, nativeId: session.nativeId, translator: view.translator, total: view.total, stamp, at: this.#now() }
    if (ref.title) header.title = ref.title
    if (ref.cwd) header.cwd = ref.cwd
    if (ref.model) header.model = ref.model
    // Its own name, streamed into and then placed (`writeCopy`, `placeCopy`): two copies at once shared `<file>.<pid>.tmp`.
    const temporary = `${file}.${randomUUID()}.${process.pid}.tmp`
    // A slice of entries at a time, as the view keeps them, the thread free between slices: a 146 MB copy written in
    // one go held it 1 to 7 s. The source stays open through the last slice even if a newer view replaces it.
    const frames = this.#frames
    const prefix = view.copyPrefix
    // An interrupted write mustn't leave an offset for a later attempt, even on a coarse file clock.
    const copied = this.#copied.get(key)
    const prior = copied?.prefix
    if (copied) delete copied.prefix
    const same = prior && prefix?.id === prior.id && prefix.entries >= prior.entries ? prior : undefined
    let skipped = 0
    let prefixBytes = 0
    const slices = async function* (offset = 0) {
      for (let start = offset; start < header.total; start += COPY_SLICE_ENTRIES) {
        const end = Math.min(header.total, start + COPY_SLICE_ENTRIES)
        const lines = await view.json(start, end, frames)
        if (lines.length !== end - start) throw new Error("A page of the Session was incomplete.")
        // Stopping ends the write before its head goes: one written in place keeps the head before, out of date.
        if (stopped()) throw new Error("stopped")
        if (prefix) {
          for (let i = start; i < Math.min(end, prefix.entries); i++) prefixBytes += lines[i - start]!.byteLength + NEWLINE.length
        }
        yield lines.flatMap((line) => [line, NEWLINE])
      }
      if (stopped()) throw new Error("stopped")
    }
    let written: WrittenCopy
    const uncaptured = uncapturedMark(file)
    await writeFile(uncaptured, "")
    try {
      written = await writeCopy(file, temporary, JSON.stringify(header), slices(), same && {
        identity: same.identity, bytes: same.bytes,
        tail: () => {
          skipped = same.bytes
          prefixBytes = same.bytes
          return slices(same.entries)
        },
      })
    } catch (error) {
      await rm(temporary, { force: true })
      if (stopped()) return
      this.#log("info", "a copy was left for the next look", { harness: session.harness, nativeId: session.nativeId, error: error instanceof Error ? error.message : String(error) })
      return
    }
    if (stopped()) {
      await rm(temporary, { force: true })
      return
    }
    await placeCopy(file, temporary, written)
    const identity = prefix && copyIdentity(await stat(file, { bigint: true }))
    const root = join(this.#folder, "files")
    const is = written.kept ? await statRecord(file) : null
    const rewritten = written.kept && is ? { path: file, ...written.kept, is } : undefined
    if (stopped()) return
    await this.#open().capture({ display: session.display, harness: session.harness, nativeId: session.nativeId, home: root, records: { roots: [{ name: "copy", path: root }], files: [file], databases: [] }, ...rewritten && { rewritten } })
    await rm(uncaptured, { force: true })
    // Creating the view and capturing every chunk can take tens of seconds. Charging that as a recurring
    // cost left changes arriving during creation waiting many minutes. For the first refresh only, cap the
    // interval per busy Session by size. Every refresh then pays its full measured cost, even a slow one.
    const measured = Math.max(0, this.#cpuMs() - cpuBefore) / COPIES_SHARE
    const busyIntervalMs = this.#copied.has(key) ? measured : Math.min(measured, Math.max(BUSY_EVERY_MS, sizeInterval(written.bytes)))
    this.#copied.set(key, {
      display: header.display, stamp, at: header.at, bytes: written.bytes, busyIntervalMs, busyBytes: written.bytes - skipped,
      ...prefix && identity && { prefix: { ...prefix, identity, bytes: prefixBytes } },
    })
  }
}

/**
 * Copies other devices keep (`ReadingCopies`), read here by the reader every device runs (`CopyReader`): what it
 * reads kept in a folder of this device's (`FolderCopyStore`), so a copy read again fetches only its new chunks, and
 * one whose device and account are both out of reach still reads as it was last read.
 */
export class ReceivedCopies {
  readonly #reader: CopyReader
  /** Each device's records as read from: the link renewed in place, and its remote. */
  readonly #links = new Map<string, { holder: { current: RecordsLink }; remote: RecordRemote }>()
  /** The zstd context the chunks read here are decoded through (`ZstdFrames`). */
  readonly #frames = new ZstdFrames()
  readonly #remote: (link: { current: RecordsLink }) => RecordRemote

  constructor(folder: string, options: { now?: () => number; remote?: (link: { current: RecordsLink }) => RecordRemote; log?: CopyReaderOptions["log"] } = {}) {
    const remote = options.remote ?? ((link) => recordsOverHttp({ id: link.current.id, base: link.current.base, authorization: () => link.current.authorization }))
    this.#remote = remote
    this.#reader = new CopyReader({
      remote: (device) => {
        const held = this.#links.get(device)
        if (!held) throw new Error(`No link to the records of ${device}`)
        return held.remote
      },
      store: new FolderCopyStore(folder),
      decode: (frame) => this.#frames.decompress(frame),
      ...options.now && { now: options.now },
      ...options.log && { log: options.log },
    })
  }

  /** The copy of a Session another device keeps at `link`, as of now; null when it keeps none. */
  async read(link: RecordsLink, harness: string, nativeId: string): Promise<ReadCopy | null> {
    return (await (await this.#copy(link, harness, nativeId))?.read()) ?? null
  }

  /** A page of it, newest first (`ThreadPage`'s paging): entries ending before `before`. */
  async page(link: RecordsLink, harness: string, nativeId: string, before: number | undefined, limit: number, minimum?: number): Promise<CopyPage | null> {
    const copy = await this.#copy(link, harness, nativeId, before === undefined ? minimum : undefined)
    if (!copy) return null
    const page = await copy.page(before, limit)
    void copy.fill()
    return { ...page, through: copy.manifest.through }
  }

  close(): void {
    this.#frames.close()
  }

  #copy(link: RecordsLink, harness: string, nativeId: string, minimum?: number): Promise<HeldCopy | null> {
    const held = this.#links.get(link.id)
    if (held) held.holder.current = link
    else {
      const holder = { current: link }
      this.#links.set(link.id, { holder, remote: this.#remote(holder) })
    }
    return this.#reader.open(link.id, harness, nativeId, { minimum })
  }
}
