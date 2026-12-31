import { assetDigest, PEER_IMAGE } from "@mako/host/contracts/retained-image"
import type { KeptMedia } from "@mako/host/contracts/turn-media"
import type { FileContents } from "@/lib/types"
import { INLINE_OUTPUT_BYTES, type FileReadPurpose } from "@mako/host/contracts/git-workspace-search"
import { getMako } from "@/lib/bridge"
import { peerFile, readAgainCount, readBegins, resolveBatches, transcriptOwner, type TranscriptFileSource, whenReadAgain } from "./transcript-owner"
import { cloudAccountStore } from "./cloud-account"
import { acpConversations, acpStore } from "@/state/acp-state"
import { hostConnectionStore } from "@/state/host-connection"

/** A file a transcript shows, as it's asked of the conversation that owns it. */
interface TranscriptFileRead {
  path: string
  threadPath?: string
  liveId?: string
  purpose?: FileReadPurpose
  /**
   * The file is Mako's own copy of an attachment (a staged file, a kept one), which nothing rewrites: its read is
   * kept whatever the conversation has done since.
   */
  settled?: boolean
}

/** A read with something to draw by URL: a picture, a video, a PDF. */
export type TranscriptMedia = FileContents & { previewUrl: string; mimeType: string }

/** What a read is kept by: where its live conversation's record stood (the host's count of its changes), and whether it's at work. */
interface Revision {
  at: string
  running: boolean
}

interface Kept {
  file: FileContents
  at: number
  revision?: Revision
  /** The text it holds, counted toward `KEPT_CHARS`. */
  chars: number
}

/**
 * How long a read is drawn from again without asking the host. A signed URL lasts an hour (`FILE_PREVIEW_TTL_MS`),
 * so one kept half that still has half its time when it's drawn; text has no URL to fail and says nothing when
 * its file changes outside the conversation, so it's kept a shorter while.
 */
const URL_KEPT_MS = 30 * 60_000
const TEXT_KEPT_MS = 5 * 60_000
/** While its conversation is at work a file may be written with no call saying so yet, so a read is kept only this long. */
const RUNNING_KEPT_MS = 5_000
const READS_KEPT = 400
const MAX_PENDING_READS = 128
/** Text longer than this is read again rather than held: a few previews of 2 MB files would hold the window's memory. */
const TEXT_KEPT_CHARS = INLINE_OUTPUT_BYTES
/**
 * All the text held at once. Counted only by reads, 400 previews of files just under `TEXT_KEPT_CHARS` were 100 million
 * characters, 200 MB of the window's heap; this is a few large files' worth, or a long session's small ones.
 */
export const KEPT_CHARS = 4_000_000

// A signed page carries its source as well as its URL. Only a confirmed snapshot can use
// more of the existing text budget. A live path can change without a conversation revision.
const SAVED_PAGE_CHARS = KEPT_CHARS / 4
const savedPages = new Map<string, number>()

export function noteSavedPage(source: TranscriptFileSource, media: KeptMedia): void {
  if (!source.liveId || !source.owner?.remote || media.kind !== "html" || !media.pageDigest ||
      media.bytes <= TEXT_KEPT_CHARS || media.file === media.path || source.owner !== transcriptOwner(source.liveId)) return
  savedPages.delete(media.file)
  savedPages.set(media.file, source.owner.generation)
  if (savedPages.size > READS_KEPT) savedPages.delete(savedPages.keys().next().value!)
}

const kept = new Map<string, Kept>()
let keptChars = 0
interface PendingRead {
  answer: Promise<FileContents>
  revision?: Revision
  readers: Set<AbortSignal | undefined>
}
const reading = new Map<string, PendingRead>()
interface ReadOptions {
  fresh?: boolean
  signal?: AbortSignal
}

function forget(key: string): void {
  const entry = kept.get(key)
  if (!entry) return
  kept.delete(key)
  keptChars -= entry.chars
}

/** Holds `entry` as the newest read, letting the oldest go past the count or the characters. */
function keep(key: string, entry: Kept): void {
  forget(key)
  kept.set(key, entry)
  keptChars += entry.chars
  while (kept.size > 1 && (kept.size > READS_KEPT || keptChars > KEPT_CHARS)) {
    const oldest = kept.keys().next().value
    if (oldest === undefined) break
    forget(oldest)
  }
}

// Each URL is signed by the host process that read it, so none outlives the link to that host.
hostConnectionStore.subscribe(() => {
  if (hostConnectionStore.get().kind === "disconnected") forgetTranscriptFiles()
})

function keyOf(read: TranscriptFileRead): string {
  const purpose = peerFile(read.liveId) ? "preview" : read.purpose
  return JSON.stringify([transcriptOwner(read.liveId).generation, read.liveId ?? null,
    read.liveId ? null : read.threadPath ?? null, read.path, purpose ?? null, !!read.settled])
}

function revisionOf(read: TranscriptFileRead): Revision | undefined {
  if (read.settled || !read.liveId) return undefined
  const conversation = acpStore.get().conversations[read.liveId]
  return conversation?.kind === "live"
    ? { at: `${conversation.epoch ?? ""}:${conversation.revision ?? 0}`, running: conversation.session.status === "running" }
    : undefined
}

/** A show may land while an earlier read is still in flight. Wait for a newly readable
 * owner or a finished revision, never for each streamed token. */
export function imageReadPoint(liveId: string) {
  const live = acpConversations.get(liveId)
  const account = cloudAccountStore.get().account?.state
  return {
    again: readAgainCount(liveId),
    revision: live?.revision,
    running: live?.kind === "live" && live.session.status === "running",
    placement: account?.status === "signed-in" && live?.rail?.source
      ? JSON.stringify([account.account.id, account.device.id, live.rail.source]) : undefined,
  }
}

export function whenImageAvailable(liveId: string, since: ReturnType<typeof imageReadPoint>, retry: () => void) {
  let done = false
  const once = () => {
    if (done) return
    done = true
    retry()
  }
  const check = () => {
    const live = acpConversations.get(liveId)
    if (live?.kind === "live" && live.session.status !== "running" && (since.running || live.revision !== since.revision)) once()
  }
  const owner = whenReadAgain(liveId, since.again, once)
  const change = acpConversations.subscribe(liveId, check)
  check()
  return () => {
    done = true
    owner()
    change()
  }
}

function current(read: TranscriptFileRead, entry: Kept, now: number): boolean {
  const age = now - entry.at
  if (age > (entry.file.previewUrl ? URL_KEPT_MS : TEXT_KEPT_MS)) return false
  // A verified image cannot change under its content address. The owner generation still fences every hit.
  if (entry.file.media === "image" && entry.file.generatedSha256 && entry.file.generatedSha256 === assetDigest(read.path)) return true
  const revision = revisionOf(read)
  if (!revision) return true
  // Kept from before the conversation last moved (a call, a turn), or while the agent works: what's on disk may have moved.
  if (entry.revision?.at !== revision.at) return false
  return !revision.running || age <= RUNNING_KEPT_MS
}

/**
 * A read this window already holds, for a preview to draw at once as it mounts: a row scrolled back into view, a
 * Thread opened again. Undefined when nothing is held, or what's held may be stale.
 */
export function heldTranscriptFile(read: TranscriptFileRead, now = Date.now()): FileContents | undefined {
  const key = keyOf(read)
  const entry = kept.get(key)
  if (!entry) return undefined
  if (current(read, entry, now)) return entry.file
  forget(key)
  return undefined
}

/** Forget every kept read: the host that signed their URLs went away, or a test starts over. */
export function forgetTranscriptFiles(): void {
  savedPages.clear()
  kept.clear()
  keptChars = 0
  reading.clear()
}

/**
 * Read through the owning conversation, without opening or changing a
 * workbench tab. Every URL the host signed comes back as this client
 * loads it. A read is kept by its conversation, path and purpose
 * (`heldTranscriptFile`), and two previews asking at once share one call;
 * `fresh` asks the host whatever is held: a Retry, a Refresh, a URL that
 * failed to load.
 */
export function readTranscriptFile(read: TranscriptFileRead, options: ReadOptions = {}): Promise<FileContents> {
  const key = keyOf(read)
  if (options.fresh) forget(key)
  else {
    const held = heldTranscriptFile(read)
    if (held) return Promise.resolve(held)
  }
  const revision = revisionOf(read)
  const pending = reading.get(key)
  if (pending && pending.revision?.at === revision?.at) {
    for (const reader of pending.readers) if (reader?.aborted) pending.readers.delete(reader)
    pending.readers.add(options.signal)
    return pending.answer
  }
  const peer = peerFile(read.liveId)
  if (peer && reading.size >= MAX_PENDING_READS) return Promise.reject(new Error("Several previews are still loading. Try again."))
  const readers = new Set([options.signal])
  const wanted = () => [...readers].some(signal => !signal?.aborted)
  const request = Promise.withResolvers<FileContents>()
  const asked = request.promise.then((file) => {
    if (reading.get(key)?.answer !== asked || key !== keyOf(read))
      throw new DOMException("Preview replaced", "AbortError")
    const error = peer && !file.thumbnailUrl && !file.contents && imagePreviewError(file)
    if (error) throw new Error(error)
    // Small peer images can travel inside a URL. Charge those bytes to the same budget as documents.
    const text = (file.contents?.length ?? 0) + (file.artifactPreview?.kind === "html" ? file.artifactPreview.html.length : 0)
    const chars = text + (file.previewUrl?.length ?? 0) + (file.thumbnailUrl?.length ?? 0) + (file.posterUrl?.length ?? 0)
    const savedPage = text > TEXT_KEPT_CHARS && read.liveId && !file.truncated && file.previewUrl && file.mimeType === "text/html" && file.path === read.path &&
      savedPages.get(read.path) === transcriptOwner(read.liveId).generation
    const limit = savedPage ? SAVED_PAGE_CHARS : TEXT_KEPT_CHARS
    if (!file.withheld && text <= limit && chars <= KEPT_CHARS)
      keep(key, { file, at: Date.now(), revision, chars })
    return file
  })
  reading.set(key, { answer: readBegins(read.liveId, asked), revision, readers })
  if (peer) {
    // Share the window's four slots with media and link checks. A virtual row may be gone by its turn.
    resolveBatches([{ source: { liveId: read.liveId }, items: [read] }], 1, async () => {
      if (!wanted() || reading.get(key)?.answer !== asked || key !== keyOf(read)) {
        request.reject(new DOMException("Preview closed", "AbortError"))
        return
      }
      await ask(read).then(request.resolve, request.reject)
    })
  } else request.resolve(ask(read))
  const done = () => {
    if (reading.get(key)?.answer === asked) reading.delete(key)
  }
  asked.then(done, done)
  return asked
}

async function ask({ path, threadPath, liveId, purpose }: TranscriptFileRead): Promise<FileContents> {
  if (liveId && transcriptOwner(liveId).unavailable) {
    const live = acpStore.get().conversations[liveId]
    if (live?.kind !== "live" || !live.copy || live.readRefusal || !path.startsWith(PEER_IMAGE) || hostConnectionStore.get().kind !== "connected")
      throw new Error("This preview needs the computer running the conversation.")
  }
  const bridge = getMako()
  const file = liveId
    ? await bridge.readLiveFile(liveId, path, peerFile(liveId) ? "preview" : purpose)
    : threadPath
      ? await bridge.readThreadFile(threadPath, path, purpose)
      : await bridge.readFile(path)
  const resolve = (url: string | undefined) => (url ? bridge.resolveFileUrl(url) : undefined)
  return {
    ...file,
    ...(file.previewUrl && { previewUrl: resolve(file.previewUrl) }),
    ...(file.posterUrl && { posterUrl: resolve(file.posterUrl) }),
    ...(file.thumbnailUrl && { thumbnailUrl: resolve(file.thumbnailUrl) }),
  }
}

/** A tile can draw a thumbnail alone, but opening the picture needs its original URL. */
export function imagePreviewError(file?: FileContents): string | undefined {
  if (file?.media === "image" && !file.previewUrl && !file.withheld) return "This file has no media preview"
}

const isMedia = (file: FileContents): file is TranscriptMedia => Boolean(file.previewUrl && file.mimeType)

/** A media attachment's file as its preview draws it; throws for a file with nothing to draw. */
export async function readTranscriptMedia(read: TranscriptFileRead, options: ReadOptions = {}): Promise<TranscriptMedia> {
  const file = await readTranscriptFile({ ...read, purpose: "preview" }, options)
  if (!isMedia(file)) throw new Error("This file has no media preview")
  return file
}

/** `heldTranscriptFile` for a media attachment: what `readTranscriptMedia` would answer, when it's held. */
export function heldTranscriptMedia(read: TranscriptFileRead): TranscriptMedia | undefined {
  const file = heldTranscriptFile({ ...read, purpose: "preview" })
  return file && isMedia(file) ? file : undefined
}
