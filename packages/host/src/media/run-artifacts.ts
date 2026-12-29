import { createHash } from "node:crypto"
import { z } from "zod"
import { basename, extname, join, normalize } from "node:path"
import type { Entry } from "@mako/sessions/entries"
import type { AttachmentContent } from "@mako/sessions/content"
import { mediaKind, turnMedia, type MediaCandidate } from "@mako/sessions/turn-media"
import {
  ARTIFACT_DIFF_MAX_BYTES, ARTIFACT_FILE_MAX_BYTES, ARTIFACT_MANIFEST_MAX, FOLDER_MIME, artifactsFit, folderListing,
  type ArtifactEntry, type ArtifactFolderFile, type ArtifactKeep, type ArtifactKind, type ArtifactManifest, type ArtifactRecordAnswer, type ArtifactSkip, type ArtifactSkipReason,
} from "@mako/protocol/run-artifacts"
import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import type { LifecycleWork } from "../contracts/app-lifecycle.js"
import { pageManifest } from "./page-copy.js"
import type { MediaCheck, PageBundleAction, PageBundleResult } from "../contracts/turn-media.js"
import { folderFiles, measure, previewOf, turnWrites, type Measured } from "./artifact-files.js"
import { EMBEDDED, recordCheck } from "./conversation-media.js"
import { evidenceStat, localEvidencePath, snapshot } from "./evidence-file.js"
import { onMac, onWindows } from "../base/platform.js"
import type { TurnMedia } from "./turn-media.js"
import { diskFiles } from "../base/physical-files.js"

// The disk as it is (`base/physical-files.ts`): under Electron's Node, `node:fs` opens an `.asar` it meets (every
// `node_modules/electron` holds one) as a folder, and keeps it open.
const { lstat, mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } = diskFiles

/**
 * What a turn produced, copied to the account's durable storage as the turn ends (`@mako/protocol/run-artifacts`), for
 * a Thread that keeps its artifacts: an API run's, by default, or one its person turned it on for. The same path for
 * every harness, read from the turn's records as the transcript reads them (`turnMedia`), never from a harness's own
 * shape: the images a call returned (a browser's or computer use's screenshots), the files a call showed, made or
 * wrote, confirmed against the disk and kept by `TurnMedia` as the transcript keeps them; the images the agent
 * attached to its answer or embedded in it (`![…](/path)`); what it showed, as `show` kept it on the host, whatever
 * the harness wrapped the call in; the files and folders its Fin reports name; the files its calls stated they wrote,
 * and the files and folders its commands named, that the Thread's save won't carry (`RunArtifactSources.unsaved`); the
 * files it left that no call named, read from the disk (`RunArtifactSources.changed`: what Git doesn't track and, on a
 * cloud machine, `/tmp`); and, for a Thread on a branch with commits of its own, its diff against the default
 * branch. Any type: each file's is read from its bytes and name (`fileType`, loaded at the first file kept), never from what the agent called it. A Fin's are copied by the host that runs it, as
 * its own turns end, so they outlast its machine too; the account lists them in its lead's run (`ArtifactKeep.lead`).
 *
 * It runs in the background, one turn at a time, every read a stream, a large file sent in parts: nothing here holds
 * the host's loop or a file whole. While a turn's copies go up, a cloud machine lists them as its work (`work`), so it
 * isn't paused before they're kept, and says it's idle only once they are. The turns still to copy are kept on disk,
 * so a host restarted carries on, the account keeping the parts it has. A file past a cap is named in the manifest as
 * skipped, with its size and why; one that couldn't be sent after its tries is named in the host's log.
 */

/** Where a turn's copies go: the account, as this host reaches it, on its machine's credential or its device's token. */
export interface ArtifactAccount {
  /** Whether the Thread keeps its artifacts, and what it holds so far; `parent`, the Thread that started it if it's a Fin. */
  keep(thread: string, parent: string | undefined): Promise<ArtifactKeep>
  /** One file's bytes, unless the account holds them already: whole, or past one part in parts, the held ones skipped. */
  send(file: ArtifactFile): Promise<void>
  /** A turn's manifest, once its files are sent. */
  record(manifest: ArtifactManifest): Promise<ArtifactRecordAnswer>
}

/** A file to send: its bytes at `path`, named by `sha256`; `parts`, each part's SHA-256 when it goes up in parts. */
export type ArtifactFile = { sha256: string; bytes: number; mime: string; path: string; parts?: string[] }

/**
 * The turns a copy covers, as its host holds them: their entries alone, from the first prompt not yet copied to the end
 * of the turn that ended (`turn`, named by its prompt's request). Usually one; more when turns ended before the last
 * one's copy ran, as a Fin's turn and the report Mako asks of it do.
 */
type EndedTurn = { thread: string; conversation: string; turn: string; harness: string; entries: readonly Entry[]; startedAt: number; cwd?: string }

/** A file or folder a Fin's report names (`Report.artifacts`), when its `ref` is a path. */
export type ReportedFile = { path: string; sha256?: string; label?: string; kind: "file" | "screenshot" | "test-run" }

export interface RunArtifactSources {
  /** The account, while this host can reach it; undefined signed out, or with no cloud. */
  account(): ArtifactAccount | undefined
  /** The Thread a conversation belongs to, read without its history. */
  thread(conversation: string): string | undefined
  /** The Thread that started this one, when it's a Fin (here or another place's): its artifacts belong to that run too. */
  parent(thread: string): string | undefined
  /** The conversation's turns in `window` (`TurnWindow`); undefined when it has none. */
  turn(conversation: string, window: TurnWindow): Promise<EndedTurn | undefined>
  /** Whether the conversation has a turn under way: a copy of its earlier turns stops before it. */
  atWork?(conversation: string): boolean
  /** Files the Thread's reports since `since` name. */
  reported(thread: string, since: number): ReportedFile[]
  /** The branch's diff from its default branch, when it has commits of its own. */
  diff(cwd: string): Promise<{ label: string; text: string } | undefined>
  /** Which of `paths` the Thread's save won't carry (`unsavedPaths`); without it, written files aren't looked at. */
  unsaved?(cwd: string | undefined, paths: readonly string[]): Promise<Set<string>>
  /** The files the turn left in its repository and scratch folders that Git doesn't track (`turnChanges`). */
  changed?(cwd: string | undefined, startedAt: number): Promise<string[]>
  /** The Thread's Fins whose turns this host runs, with the folders their turn-end reads of the disk cover. */
  finsHere?(thread: string): FinHere[]
  /** The paths a Thread's turns since `since` named or stated they wrote (its tool effects), as its record has them now. */
  namedBy?(thread: string, since: number): Promise<string[]>
}

/**
 * A Fin whose turns run on this host: since when (`createdAt`), until its delegation closed (`closedAt`), and the
 * folders its own turns' reads of the disk cover (`reads`: its folder, and the scratch folders `changed` reads).
 */
type FinHere = { thread: string; createdAt: number; closedAt?: number; reads: readonly string[] }

/** A cloud machine's work while a turn's copies go up: never stopped by a person, and never a wait on one. */
export const ARTIFACTS_WORK: LifecycleWork = { id: "artifacts:copy", token: "artifacts:copy", title: "Keeping what the turn made", provider: "", cwd: "", status: "finishing", stoppable: false }

/** A Thread's answer to whether it keeps its artifacts is asked again after this. */
const KEEP_MS = 5 * 60_000
/** A turn's upload is tried this many times, these apart, before it's given up and said in the log. */
const TRIES = 3
const RETRY_MS = [2_000, 10_000]

/**
 * Which turns a copy covers: those after the last copied (`after`, its request), to the one that ended at `endedAt`.
 * `fromStart`: with none copied yet, every turn from the first, not the last alone. `beforeLast`: the newest turn left
 * out, as it's under way: its own end copies it.
 */
export type TurnWindow = { after?: string; endedAt: number; fromStart?: boolean; beforeLast?: boolean }

/** A file or folder the turn made, by what named it. */
type Found = { path: string; label: string; digest?: string; reported?: true }

function evidenceKey(path: string): string {
  const key = normalize(path)
  if (onWindows()) return key.toLowerCase()
  return onMac() ? key.replace(/^\/private(?=\/(?:tmp|var)\/)/, "") : key
}

/** The most files a host remembers having listed for a tree of Threads (`#claims`), the newest kept. */
const CLAIMS_KEPT = 5_000

/** One artifact ready to record, and the files whose bytes it needs sent first. */
type Ready = { entry: ArtifactEntry; files: ArtifactFile[] }

/** A turn to copy, or with `fromStart` every turn before it too (`TurnWindow`). */
type Queued = { conversation: string; endedAt: number; fromStart?: true; beforeLast?: true }

/** The turns still to copy, as kept on disk. */
const SavedSchema = z.lazy(() => z.object({ queue: z.array(z.object({ conversation: z.string(), endedAt: z.number(), fromStart: z.literal(true).optional(), beforeLast: z.literal(true).optional() })), copied: z.record(z.string(), z.string()), claims: z.array(z.tuple([z.string(), z.string()])).optional() }))
type Saved = z.infer<typeof SavedSchema>

export class RunArtifacts {
  readonly #sources: RunArtifactSources
  readonly #media: Pick<TurnMedia, "confirm" | "shownBy" | "shownPage">
  readonly #scratch: string
  readonly #keeps = new Map<string, { at: number; keep: ArtifactKeep }>()
  readonly #queue: Queued[] = []
  /** Each conversation's last copied turn, so a copy covers the turns since and not one twice. */
  readonly #copied = new Map<string, string>()
  /**
   * Which Thread listed each file of a tree (a lead and its Fins), by the tree's top Thread and the file's SHA-256: a
   * Fin here shares its lead's folder and /tmp, so both turns' reads find the same file, and a run lists it once.
   */
  readonly #claims = new Map<string, string>()
  readonly #now: () => number
  readonly #wait: (ms: number) => Promise<void>
  #draining: Promise<void> | undefined
  /** The turns a host before this one left to copy, read back once. */
  #restored: Promise<void> | undefined

  constructor(options: { sources: RunArtifactSources; media: Pick<TurnMedia, "confirm" | "shownBy" | "shownPage">; scratch: string; now?: () => number; wait?: (ms: number) => Promise<void> }) {
    this.#sources = options.sources
    this.#media = options.media
    this.#scratch = options.scratch
    this.#now = options.now ?? Date.now
    this.#wait = options.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms).unref()))
  }

  /**
   * The turns the host before this one left to copy, queued again; what their copies left in the scratch folder, gone.
   * Their files go up again by their hashes, the account answering with the parts it holds.
   */
  async restore(): Promise<void> {
    this.#restored ??= (async () => {
      const saved = await readFile(this.#savedPath(), "utf8").then((text) => SavedSchema.safeParse(JSON.parse(text)).data, () => undefined)
      for (const child of await readdir(this.#scratch).catch(() => [])) if (child !== "queue.json") await rm(join(this.#scratch, child), { recursive: true, force: true })
      if (!saved) return
      for (const [conversation, turn] of Object.entries(saved.copied)) if (!this.#copied.has(conversation)) this.#copied.set(conversation, turn)
      for (const [key, thread] of saved.claims ?? []) if (!this.#claims.has(key)) this.#claims.set(key, thread)
      const queued = saved.queue
      if (!queued.length) return
      hostLog("artifacts", "turns a restarted host hadn't copied, copied now", { turns: queued.length })
      this.#queue.unshift(...queued)
      this.#start()
    })()
    return this.#restored
  }

  /** A conversation's turn ended: its artifacts are copied in the background, after any turn's before it. */
  turnEnded(conversation: string): void {
    const thread = this.#sources.thread(conversation)
    if (!thread || !this.#sources.account()) return
    // A Thread the account said keeps nothing isn't asked again until the answer is old.
    if (this.#fresh(thread) && !this.#keeps.get(thread)!.keep.keep) return
    this.#queue.push({ conversation, endedAt: this.#now() })
    this.#start()
  }

  /**
   * A conversation shared or otherwise made to keep its artifacts now: the account asked again, and what its earlier
   * turns made copied from its first turn, while their files are still where they left them. A turn under way is left
   * to its own end, which copies it as any turn's.
   */
  keepEarlier(conversation: string): void {
    const thread = this.#sources.thread(conversation)
    if (!thread || !this.#sources.account()) return
    this.forget(thread)
    if (this.#copied.has(conversation)) return this.turnEnded(conversation)
    this.#queue.push({ conversation, endedAt: this.#now(), fromStart: true, ...(this.#sources.atWork?.(conversation) && { beforeLast: true as const }) })
    this.#start()
  }

  #start(): void {
    this.#draining ??= this.#drain().finally(() => (this.#draining = undefined))
  }

  #savedPath(): string {
    return join(this.#scratch, "queue.json")
  }

  /** The queue and what's copied, on disk, written whole and renamed into place. */
  async #save(current?: Queued): Promise<void> {
    const saved: Saved = { queue: [...(current ? [current] : []), ...this.#queue], copied: Object.fromEntries(this.#copied), claims: [...this.#claims].slice(-CLAIMS_KEPT) }
    await mkdir(this.#scratch, { recursive: true })
    const next = `${this.#savedPath()}.${process.pid}.next`
    await writeFile(next, JSON.stringify(saved))
    await rename(next, this.#savedPath())
  }

  /** Whether any turn's copies are still going up: a cloud machine's work until they're kept. */
  copying(): boolean {
    return this.#draining !== undefined
  }

  /** Every queued turn's copies, kept or given up. */
  async settled(): Promise<void> {
    while (this.#draining) await this.#draining
  }

  /** Whether `thread` keeps its artifacts, as the account last said; turned on or off, it's asked again. */
  forget(thread: string): void {
    this.#keeps.delete(thread)
  }

  async #drain(): Promise<void> {
    for (let ended = this.#queue.shift(); ended !== undefined; ended = this.#queue.shift()) {
      const { conversation } = ended
      await this.#save(ended).catch((error: Error) => hostWarn("artifacts", "the turns to copy weren't kept on disk", { error: errorMessage({ error }) }))
      for (let attempt = 1; ; attempt++) {
        try {
          await this.#copy(conversation, ended)
          break
        } catch (error) {
          if (attempt >= TRIES) {
            hostWarn("artifacts", "a turn's artifacts weren't kept; they stay where the turn left them", { conversation, tries: attempt, error: errorMessage({ error }) })
            break
          }
          await this.#wait(RETRY_MS[attempt - 1] ?? RETRY_MS.at(-1)!)
        }
      }
    }
    await this.#save().catch(() => undefined)
  }

  /** The top of a Thread's tree as this host knows it: its lead's lead, and so on. */
  #top(thread: string): string {
    let top = thread
    for (let parent = this.#sources.parent(top), hops = 0; parent && hops < 32; parent = this.#sources.parent(top), hops++) top = parent
    return top
  }

  #claim(key: string, thread: string): void {
    this.#claims.delete(key)
    this.#claims.set(key, thread)
    for (const oldest of this.#claims.keys()) {
      if (this.#claims.size <= CLAIMS_KEPT) break
      this.#claims.delete(oldest)
    }
  }

  #fresh(thread: string): boolean {
    const kept = this.#keeps.get(thread)
    return kept !== undefined && this.#now() - kept.at < KEEP_MS
  }

  async #keep(account: ArtifactAccount, thread: string): Promise<ArtifactKeep> {
    if (this.#fresh(thread)) return this.#keeps.get(thread)!.keep
    const parent = this.#sources.parent(thread)
    const keep = await account.keep(thread, parent)
    this.#keeps.set(thread, { at: this.#now(), keep })
    hostLog("artifacts", keep.keep ? "a Thread keeps what its turns make" : "a Thread keeps nothing of its turns", { thread, ...(parent && { parent }), ...(keep.by && { by: keep.by }) })
    return keep
  }

  async #copy(conversation: string, { endedAt, fromStart, beforeLast }: Queued): Promise<void> {
    const account = this.#sources.account()
    const thread = this.#sources.thread(conversation)
    if (!account || !thread) return
    const keep = await this.#keep(account, thread)
    if (!keep.keep) return
    const after = this.#copied.get(conversation)
    const turn = await this.#sources.turn(conversation, { ...(after !== undefined && { after }), endedAt, ...(fromStart && { fromStart: true }), ...(beforeLast && { beforeLast: true }) })
    if (!turn) return
    // Read once: a turn tried again after a failure is copied whole again, and none is read twice once it's kept.
    if (turn.turn === after) return
    const scratch = join(this.#scratch, crypto.randomUUID())
    try {
      const found = await this.#found(turn, scratch)
      // Each file once in the run: one another Thread of its tree here listed already stays that Thread's.
      const tree = this.#top(thread)
      const listedByAnother = (sha256: string) => {
        const by = this.#claims.get(`${tree}\0${sha256}`)
        return by !== undefined && by !== thread
      }
      const { ready, skipped } = await this.#measured(found, keep, scratch, listedByAnother)
      if (!ready.length && !skipped.length) {
        this.#copied.set(conversation, turn.turn)
        return
      }
      // Each file's bytes once, however many artifacts name them.
      const files = [...new Map(ready.flatMap((each) => each.files).map((file) => [file.sha256, file])).values()]
      const started = this.#now()
      const sentBytes = files.reduce((sum, file) => sum + file.bytes, 0)
      // A large turn's sends say the host's memory at its most as they went: it stays flat however large the files.
      const before = process.memoryUsage().rss
      let most = before
      const sampling = sentBytes > ARTIFACT_PART_LOG_BYTES ? setInterval(() => (most = Math.max(most, process.memoryUsage().rss)), 250).unref() : undefined
      try {
        for (const file of files) await account.send(file)
      } finally {
        clearInterval(sampling)
      }
      if (sampling) hostLog("artifacts", "a turn's files sent", { thread, files: files.length, MB: Math.round(sentBytes / 1_048_576), seconds: Math.round((this.#now() - started) / 1_000), rssBeforeMB: Math.round(before / 1_048_576), rssMostMB: Math.round(most / 1_048_576) })
      // The account's name for the Thread, which a cloud machine's own Thread has only from it.
      const manifest: ArtifactManifest = { version: 1, thread: keep.thread ?? thread, conversation, turn: turn.turn, entries: ready.map((each) => each.entry), skipped }
      let answer = await account.record(manifest)
      // Bytes the account lost or let go between the send and the record (collected as unnamed): sent once more.
      if (answer.missing.length) {
        for (const file of files.filter((each) => answer.missing.includes(each.sha256))) await account.send(file)
        answer = await account.record(manifest)
      }
      this.#keeps.set(thread, { at: this.#now(), keep: { ...keep, keep: answer.keep, used: answer.used } })
      if (answer.missing.length) throw new Error(`the account still lacks ${answer.missing.length} of the turn's files`)
      this.#copied.set(conversation, turn.turn)
      for (const each of ready) this.#claim(`${tree}\0${each.entry.sha256}`, thread)
      hostLog("artifacts", "a turn's artifacts kept", { thread, turn: turn.turn, kept: answer.kept.length, skipped: answer.skipped.length, usedMB: Math.round(answer.used.bytes / 1_048_576) })
      if (answer.skipped.length) hostWarn("artifacts", "some of a turn's files weren't kept", { thread, turn: turn.turn, skipped: answer.skipped.map((skip) => `${skip.label}: ${skip.why}`).join("; ").slice(0, 500) })
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  }

  /** A separate, explicit selection. Neither ordinary collection nor keeping earlier turns ever calls this. */
  async pageBundle(conversation: string, version: string, action: PageBundleAction): Promise<PageBundleResult> {
    const page = this.#media.shownPage(conversation, version)
    const thread = this.#sources.thread(conversation)
    if (!page || !thread) return { kind: "unavailable" }
    const info = await evidenceStat(page.file)
    if (!info?.isFile() || info.size !== page.bytes) return { kind: "unavailable" }
    const account = this.#sources.account()
    if (!account) return { kind: "off" }
    const keep = await account.keep(thread, undefined)
    if (!keep.keep) return { kind: "off" }
    const scratch = action === "save" ? join(this.#scratch, crypto.randomUUID()) : undefined
    try {
      const members = await pageManifest(page.file, page.digest, version, scratch).catch(() => undefined)
      if (!members || members.some(([path]) => path.length > 500)) return { kind: "unavailable" }
      const bytes = members.reduce((sum, member) => sum + member[2], 0)
      if (!scratch) return { kind: "review", files: members.map(([path]) => path), bytes }
      const turn = await this.#sources.turn(conversation, { endedAt: page.at })
      if (!turn || turn.thread !== thread) return { kind: "unavailable" }

      // Two pages may link each other and have the same members. Mark the entry in the listing's hash.
      // Both types are attachment-only, even if a reader asks for a single file.
      const files: ArtifactFolderFile[] = []
      const uploads = new Map<string, ArtifactFile>()
      for (const [path, sha256, size] of members) {
        const mime = path === basename(page.file) ? "text/html" : "application/octet-stream"
        const file = join(scratch, path)
        const measured = await measure(file)
        if (measured.sha256 !== sha256 || measured.bytes !== size) return { kind: "unavailable" }
        files.push({ path, sha256, bytes: size, mime, crc32: measured.crc32 })
        if (size) uploads.set(sha256, fileOf(file, mime, measured))
      }
      const label = basename(page.file).slice(0, 160) + " (" + version.slice(0, 12) + ")"
      const entry = folderEntry(files, label, "other")
      const manifest: ArtifactManifest = { version: 1, thread: keep.thread ?? thread, conversation, turn: turn.turn, entries: [entry], skipped: [] }
      // A duplicate needs no blob requests. A new version only sends the objects the account lacks.
      let answer = await account.record(manifest)
      if (answer.keep && answer.missing.length) {
        const missing = answer.missing.flatMap((hash) => uploads.get(hash) ?? [])
        const needed = missing.reduce((sum, file) => sum + file.bytes, 0)
        if (needed > (keep.left ?? Infinity) || !artifactsFit(answer.used, bytes, files.length)) return { kind: "full" }
        for (const file of missing) await account.send(file)
        answer = await account.record(manifest)
      }
      if (!answer.keep) return { kind: "off" }
      if (answer.kept.some((item) => item.sha256 === entry.sha256)) return { kind: "saved" }
      return { kind: answer.skipped.some((skip) => skip.why.endsWith("-cap")) ? "full" : "unavailable" }
    } finally {
      if (scratch) await rm(scratch, { recursive: true, force: true })
    }
  }

  /** Everything the turn made, each file or folder once, in the order its records name them. */
  async #found(turn: EndedTurn, scratch: string): Promise<Found[]> {
    const found: Found[] = []
    const checks: Array<{ check: MediaCheck; label: string }> = []
    const written = async (name: string, bytes: Buffer, label: string) => {
      await mkdir(scratch, { recursive: true, mode: 0o700 })
      const path = join(scratch, `${found.length}-${basename(name).replace(/[^\w.-]/g, "_").slice(-80) || "file"}`)
      await writeFile(path, bytes)
      found.push({ path, label })
    }
    const attached = async (attachment: AttachmentContent, label: string) => {
      if (attachment.source.kind === "inline") await written(attachment.name || "attachment", Buffer.from(attachment.source.data, "base64"), label)
      else if (attachment.source.kind === "file") found.push({ path: attachment.source.path, label })
    }
    for (const candidate of turnMedia(turn.entries, turn.harness)) {
      const label = labelOf(candidate)
      if (candidate.attachment && candidate.evidence === "attached") {
        await attached(candidate.attachment, label)
        continue
      }
      const check = recordCheck(candidate)
      if (check) checks.push({ check, label })
    }
    for (const entry of turn.entries) {
      if (entry.type === "attachment" && entry.attachment.mimeType.startsWith("image/")) await attached(entry.attachment, entry.attachment.name || "An image in the answer")
      if (entry.type !== "text") continue
      for (const [, alt, path] of entry.text.matchAll(EMBEDDED)) {
        if (!path || !mediaKind(path)) continue
        const check: MediaCheck = { callId: `embedded:${entry.id}`, path, evidence: "embedded", ...(entry.at !== undefined && { endedAt: Math.round(entry.at) }) }
        checks.push({ check, label: alt?.trim() || basename(path) })
      }
    }
    // An unverified mention of the same path cannot replace a file whose bytes the records identify.
    const reports = this.#sources.reported(turn.thread, turn.startedAt).filter(({ path }) => localEvidencePath(path))
    const shows = this.#media.shownBy(turn.conversation, turn.startedAt - 2_000)
    const pinned = new Set<string>()
    for (const report of reports) if (report.sha256) pinned.add(evidenceKey(report.path))
    for (const { check } of checks) if (check.digest) pinned.add(evidenceKey(check.path))
    for (const { media } of shows) if (media.digest) pinned.add(evidenceKey(media.path))
    const needed = checks.filter(({ check }) => check.digest || !pinned.has(evidenceKey(check.path)))
    // Confirmed as the transcript confirms them: made by the turn, kept as it left them.
    const answers = await this.#media.confirm(needed.map((each) => each.check))
    answers.forEach((answer, at) => {
      const { label, check } = needed[at]!
      if (answer.kind === "kept") {
        if (answer.media.digest) pinned.add(evidenceKey(check.path))
        found.push({ path: answer.media.file, label, ...(answer.media.digest && { digest: answer.media.digest }) })
      } else if (answer.kind === "dropped" && check.evidence !== "named") hostLog("artifacts", "a file the turn named isn't its to keep", { path: check.path, why: answer.reason })
    })
    // What the turn showed, as the host's `show` kept it: found whatever the harness wrapped the call in.
    const showed = new Set(found.flatMap((each) => (each.digest ? [each.digest] : [])))
    for (const { media, caption } of shows) {
      if (media.digest && showed.has(media.digest)) continue
      if (media.digest) showed.add(media.digest)
      found.push({ path: media.file, label: caption?.trim() || basename(media.path), ...(media.digest && { digest: media.digest }) })
    }
    for (const { path, label, sha256 } of reports)
      found.push({ path, label: label?.trim() || basename(path), reported: true, ...(sha256 && { digest: sha256 }) })
    // What the turn wrote that its Thread's save won't carry, which would go with its machine.
    const named = new Set(found.map((each) => each.path))
    if (this.#sources.unsaved) {
      const writes = (await turnWrites(turn.entries, turn.startedAt)).filter((path) => !named.has(path))
      const unsaved = await this.#sources.unsaved(turn.cwd, writes).catch((error: Error) => {
        hostWarn("artifacts", "which written files the save won't carry wasn't read", { cwd: turn.cwd, error: errorMessage({ error }) })
        return new Set<string>()
      })
      for (const path of writes) if (unsaved.has(path) && !named.has(path)) {
        named.add(path)
        found.push({ path, label: basename(path) })
      }
    }
    // What the turn left that no call named (a shell script's output, a program's own files), read from the disk.
    if (this.#sources.changed) {
      const changed = await this.#sources.changed(turn.cwd, turn.startedAt).catch((error: Error) => {
        hostWarn("artifacts", "what the turn left on disk wasn't read", { cwd: turn.cwd, error: errorMessage({ error }) })
        return []
      })
      const shownPaths = new Set(shows.map(({ media }) => media.path))
      const within = (path: string) => [...named].some((other) => path.startsWith(`${other}/`))
      // Read from the disk, a file says nothing of which turn wrote it, and a Fin here reads the same folders as its
      // lead. Its lead's tool effects name what the lead wrote, so the rest is the Fin's: a Fin leaves what its lead's
      // turns named to its lead, and a lead leaves to a Fin here what changed where the Fin's own read will look, while
      // the Fin worked.
      const lead = this.#sources.parent(turn.thread)
      const leadNamed = new Set(lead && this.#sources.namedBy ? await this.#sources.namedBy(lead, turn.startedAt - 2_000).catch(() => []) : [])
      const fins = (this.#sources.finsHere?.(turn.thread) ?? []).filter((fin) => fin.createdAt <= this.#now() && (fin.closedAt === undefined || fin.closedAt >= turn.startedAt - 2_000))
      // Compared with links resolved: Git names a repository's files so (macOS's /var is /private/var).
      const reads = await Promise.all(fins.map(async (fin) => ({ fin, folders: await Promise.all(fin.reads.map((folder) => realpath(folder).catch(() => folder))) })))
      const finsRead = async (path: string) => {
        const real = await realpath(path).catch(() => path)
        const covering = reads.filter(({ folders }) => folders.some((folder) => real === folder || real.startsWith(`${folder}/`))).map(({ fin }) => fin)
        if (!covering.length) return false
        const info = await lstat(path).catch(() => undefined)
        const changedAt = info ? Math.max(info.mtimeMs, info.ctimeMs) : 0
        return covering.some((fin) => changedAt >= fin.createdAt - 2_000)
      }
      for (const path of changed) {
        if (named.has(path) || shownPaths.has(path) || within(path) || leadNamed.has(path)) continue
        if (await finsRead(path)) continue
        named.add(path)
        found.push({ path, label: basename(path) })
      }
    }
    if (turn.cwd) {
      const diff = await this.#sources.diff(turn.cwd).catch((error: Error) => {
        hostWarn("artifacts", "a branch's diff wasn't read", { cwd: turn.cwd, error: errorMessage({ error }) })
        return undefined
      })
      if (diff) await written("changes.diff", diffText(diff.text), diff.label)
    }
    return found.filter((each) => each.digest || !pinned.has(evidenceKey(each.path)))
  }

  /**
   * Each file and folder measured, typed and hashed, the same bytes once; a video's or PDF's preview made where it's
   * cheap; past a cap, named as skipped with its size.
   */
  async #measured(found: readonly Found[], keep: ArtifactKeep, scratch: string, listedByAnother: (sha256: string) => boolean): Promise<{ ready: Ready[]; skipped: ArtifactSkip[] }> {
    const ready: Ready[] = []
    const skipped: ArtifactSkip[] = []
    const seen = new Set<string>()
    const skip = (label: string, why: ArtifactSkipReason, bytes?: number) => {
      if (skipped.length < ARTIFACT_MANIFEST_MAX) skipped.push({ label: label.slice(0, 200), why, ...(bytes !== undefined && { bytes }) })
    }
    let used = keep.used
    let left = keep.left ?? Number.POSITIVE_INFINITY
    // Within every cap: the Thread's bytes and files, and the account's room.
    const fits = (label: string, bytes: number, files: number): boolean => {
      if (ready.length >= ARTIFACT_MANIFEST_MAX) skip(label, "count-cap", bytes)
      else if (bytes > left) skip(label, "account-cap", bytes)
      else if (!artifactsFit(used, bytes, files)) skip(label, artifactsFit(used, bytes, 0) ? "count-cap" : "run-cap", bytes)
      else {
        used = { bytes: used.bytes + bytes, files: used.files + files }
        left -= bytes
        return true
      }
      return false
    }
    for (const each of found) {
      const label = each.label.slice(0, 200) || "file"
      const protect = each.reported || each.digest !== undefined
      const info = protect ? await evidenceStat(each.path) : await stat(each.path).catch(() => undefined)
      if (info?.isDirectory()) {
        // A pinned file cannot become a folder. Accepting drive paths adds no new folder walks.
        if (each.digest || (each.reported && onWindows())) {
          skip(label, "refused")
          continue
        }
        const folder = await this.#folder(each.path, label, skip)
        if (!folder || seen.has(folder.entry.sha256) || listedByAnother(folder.entry.sha256)) continue
        seen.add(folder.entry.sha256)
        if (fits(label, folder.entry.bytes, folder.files.length)) ready.push(folder)
        continue
      }
      if (!info?.isFile() || info.size === 0) {
        skip(label, "unreadable")
        continue
      }
      if (info.size > ARTIFACT_FILE_MAX_BYTES) {
        skip(label, "file-cap", info.size)
        continue
      }
      const path = protect ? join(scratch, crypto.randomUUID() + extname(each.path)) : each.path
      let accepted = false
      try {
        const reading = protect ? snapshot(each.path, info, path).then(() => measure(path)) : measure(path)
        const measured = await reading.catch(() => undefined)
        if (!measured || measured.bytes !== info.size) {
          skip(label, "unreadable", info.size)
          continue
        }
        if (each.digest && each.digest !== measured.sha256) {
          skip(label, "refused", info.size)
          continue
        }
        if (seen.has(measured.sha256) || listedByAnother(measured.sha256)) continue
        seen.add(measured.sha256)
        if (!fits(label, measured.bytes, 1)) continue
        const { mime, kind } = await (await import("./file-type.js")).fileType(path)
        const file = fileOf(path, mime, measured)
        const preview = await this.#preview(path, mime, scratch)
        ready.push({ entry: { sha256: measured.sha256, bytes: measured.bytes, mime, kind, label, ...(preview && { preview: preview.entry }) }, files: [file, ...(preview ? [preview.file] : [])] })
        accepted = true
      } finally {
        if (protect && !accepted) await rm(path, { force: true })
      }
    }
    return { ready, skipped }
  }

  /** A folder as one artifact: each of its files typed and hashed, the folder named by its listing's hash. */
  async #folder(path: string, label: string, skip: (label: string, why: ArtifactSkipReason, bytes?: number) => void): Promise<Ready | undefined> {
    const { files: listed, more } = await folderFiles(path)
    if (more) skip(`${label}/ (${more} more files)`, "folder-cap")
    const files: ArtifactFile[] = []
    const listing: ArtifactFolderFile[] = []
    const kinds = new Set<ArtifactKind>()
    for (const each of listed) {
      const size = await stat(each.file).then((info) => info.size, () => undefined)
      if (size === undefined) {
        skip(`${label}/${each.path}`, "unreadable")
        continue
      }
      if (size > ARTIFACT_FILE_MAX_BYTES) {
        skip(`${label}/${each.path}`, "file-cap", size)
        continue
      }
      const measured = await measure(each.file).catch(() => undefined)
      if (!measured) {
        skip(`${label}/${each.path}`, "unreadable", size)
        continue
      }
      const { mime, kind } = await (await import("./file-type.js")).fileType(each.file)
      kinds.add(kind)
      listing.push({ path: each.path, sha256: measured.sha256, bytes: measured.bytes, mime, crc32: measured.crc32 })
      // An empty file is listed, and the account needs no bytes for it.
      if (measured.bytes) files.push(fileOf(each.file, mime, measured))
    }
    if (!listing.length) {
      skip(label, "unreadable")
      return undefined
    }
    const kind: ArtifactKind = kinds.size === 1 ? [...kinds][0]! : "other"
    return { entry: folderEntry(listing, label, kind), files }
  }

  /** A video's poster or a PDF's first page, as a file to send, when one could be made. */
  async #preview(path: string, mime: string, scratch: string): Promise<{ entry: NonNullable<ArtifactEntry["preview"]>; file: ArtifactFile } | undefined> {
    const made = await previewOf(path, mime, scratch).catch(() => undefined)
    if (!made) return undefined
    const measured = await measure(made).catch(() => undefined)
    if (!measured || measured.parts) return undefined
    const type = made.endsWith(".jpg") ? "image/jpeg" : "image/png"
    return { entry: { sha256: measured.sha256, bytes: measured.bytes, mime: type }, file: fileOf(made, type, measured) }
  }
}

/**
 * A conversation's turns in `window`, from its live entries. A turn is its prompt and what followed, named by the
 * prompt's request. It ends at the first prompt sent after `endedAt` (a turn still running isn't this copy's), and
 * starts after the turn `after` names; with none copied yet, or `after` no longer in the entries, at the ended turn alone.
 */
export function turnOf(thread: string, conversation: string, harness: string, entries: readonly Entry[], cwd: string | undefined, window: TurnWindow = { endedAt: Number.POSITIVE_INFINITY }): EndedTurn | undefined {
  const prompts: number[] = []
  for (let at = 0; at < entries.length; at++) if (entries[at]!.type === "user") prompts.push(at)
  const nameOf = (index: number) => {
    const prompt = entries[index]!
    return prompt.type === "user" ? (prompt.requestId ?? prompt.id ?? `at-${prompt.at ?? 0}`) : ""
  }
  const atOf = (index: number) => entries[index]!.at ?? 0
  // The ended turn: the last prompt sent by `endedAt`.
  let last = -1
  for (let each = 0; each < prompts.length; each++) if (atOf(prompts[each]!) <= window.endedAt) last = each
  if (window.beforeLast) last--
  if (last < 0) return undefined
  const copied = window.after === undefined ? -1 : prompts.findIndex((index) => nameOf(index) === window.after)
  const first = copied >= 0 && copied < last ? copied + 1 : window.after === undefined && window.fromStart ? 0 : last
  const from = prompts[first]!
  const to = prompts[last + 1] ?? entries.length
  return { thread, conversation, turn: nameOf(prompts[last]!), harness, entries: entries.slice(from + 1, to).filter((entry) => entry.type !== "user"), startedAt: atOf(from), ...(cwd && { cwd }) }
}

function labelOf(candidate: MediaCandidate): string {
  const named = candidate.caption ?? candidate.title ?? (candidate.path ? basename(candidate.path) : candidate.attachment?.name)
  return named?.trim() || (candidate.kind === "image" ? "A screenshot" : `A ${candidate.kind} file`)
}

/** A diff summary, at most `ARTIFACT_DIFF_MAX_BYTES`, cut on a line where it passes. */
export function diffText(text: string): Buffer {
  const bytes = Buffer.from(text)
  if (bytes.length <= ARTIFACT_DIFF_MAX_BYTES) return bytes
  const note = Buffer.from("\n… the rest of the diff is past its limit; the branch holds it whole.\n")
  const cut = bytes.subarray(0, ARTIFACT_DIFF_MAX_BYTES - note.length)
  const line = cut.lastIndexOf(0x0a)
  return Buffer.concat([line > 0 ? cut.subarray(0, line) : cut, note])
}

function folderEntry(files: ArtifactFolderFile[], label: string, kind: ArtifactKind): ArtifactEntry {
  const sha256 = createHash("sha256").update(folderListing(files)).digest("hex")
  const bytes = files.reduce((sum, file) => sum + file.bytes, 0)
  return { sha256, bytes, mime: FOLDER_MIME, kind, label, files }
}

function fileOf(path: string, mime: string, measured: Measured): ArtifactFile {
  return { path, mime, sha256: measured.sha256, bytes: measured.bytes, ...(measured.parts && { parts: measured.parts }) }
}

/** A turn whose files sent past this many bytes says how long they took and the host's memory as they went. */
const ARTIFACT_PART_LOG_BYTES = 32 * 1024 * 1024
