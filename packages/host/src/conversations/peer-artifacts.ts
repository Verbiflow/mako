import { createHash } from "node:crypto"
import { realpath } from "node:fs/promises"
import { extname, resolve, sep } from "node:path"
import { scrubSecrets } from "@mako/sessions/process-log"
import { sensitivePath } from "@mako/git"
import { heavy } from "../base/heavy-packages.js"
import { hostClient, personalDevice } from "../base/host-client.js"
import { onWindows } from "../base/platform.js"
import { INLINE_OUTPUT_BYTES, LINKED_EVIDENCE, MISSING_FILE, withheldFile, type FileContents, type FileReadPurpose } from "../contracts/git-workspace-search.js"
import { PAGE_OUTPUT_BYTES, PageOutputMime, type PageOutput } from "../contracts/live-history.js"
import { SYNC_WINDOW_MS } from "./sync-window.js"
import type { LiveSnapshot } from "../contracts/live-conversations.js"
import { assetDigest } from "../contracts/retained-image.js"
import { fileMimeTypeForPath } from "../contracts/file-mime.js"
import type { KeptMedia } from "../contracts/turn-media.js"
import { ThreadIdSchema, type ThreadId } from "../contracts/thread-identity.js"
import { evidenceStat, localEvidencePath, type TurnMedia } from "../media/index.js"
import { fileIdentity, filePreviewUrl, imageThumbnail, openConfined } from "../workspaces/index.js"
import type { finLocation } from "./fin-location.js"
import { RASTER } from "./tool-images.js"
import { readPeerHistory, type PeerHistoryAccess } from "./peer-history-access.js"

interface Sources {
  access?: () => PeerHistoryAccess | undefined
  toolImage(id: string, path: string): string | undefined
  shown?: TurnMedia["shownFile"]
  fin(parent: string, thread: string): ReturnType<typeof finLocation>
  snapshot(id: string): Promise<LiveSnapshot | null | undefined>
  data(thread: ThreadId): string | undefined
  /** A Thread's scratch folder on this host. */
  scratch?(thread: ThreadId): string | undefined
  /** The Thread that started `thread`, when it's a Fin. */
  parent?(thread: ThreadId): ThreadId | undefined
  hide(text: string): string
}

const LIVE = Symbol("signed evidence read")
const VIDEO = /^video\/(?:mp4|webm|quicktime)$/
const LIVE_MEDIA = /\.(?:png|jpe?g|gif|webp|pdf|mp4|m4v|webm|mov)$/i
const DOCUMENT = /^\.(?:md|markdown|txt|csv|tsv|html?|json)$/i

function document(path: string, contents: string, hide: Sources["hide"]): FileContents | undefined {
  if (contents.length > INLINE_OUTPUT_BYTES || contents.includes("\0")) return
  const bytes = Buffer.from(contents)
  const size = bytes.length
  if (size > INLINE_OUTPUT_BYTES || bytes.toString("utf8") !== contents || hide(contents) !== contents || scrubSecrets(contents) !== contents ||
      /-----BEGIN .*PRIVATE KEY-----|\b(?:secret|password|api[_-]?key|token|authorization)["']?\s*[:=]/i.test(contents)) return
  return { path, contents, size, truncated: false, binary: false, generatedSha256: createHash("sha256").update(bytes).digest("hex") }
}

/** Hash a single descriptor. Even a retained movie uses only one bounded buffer. The caller
 * supplies a digest for every retained file. Only a signed live read of this Thread’s own
 * linked evidence can read current bytes without an earlier digest. */
async function verified(path: string, digest: string | typeof LIVE, hide: Sources["hide"], media?: KeptMedia, imageMime?: string): Promise<FileContents | undefined> {
  const file = media?.file ?? path
  const info = await evidenceStat(file)
  if (!info && digest === LIVE) return withheldFile(path, MISSING_FILE)
  if (!info?.isFile() || info.nlink !== 1 || media && info.size !== media.bytes) return
  const size = info.size
  const mimeType = imageMime ?? media?.mimeType ?? fileMimeTypeForPath(path)
  const text = !imageMime && (media ? media.kind === "html" : DOCUMENT.test(extname(path)))
  const inline = mimeType && (RASTER.test(mimeType) || mimeType === "application/pdf")
  // A Thread's own file, read as it is now, is served by its own URL as a kept copy is: a picture, PDF or recording.
  const own = digest === LIVE && !imageMime && !text && mimeType && (inline || VIDEO.test(mimeType))
  if (size > (text || !media && !own ? INLINE_OUTPUT_BYTES : 500 * 1024 * 1024) || !media && !text && !inline && !own) return
  const expected = await realpath(file).catch(() => undefined)
  const copy = await openConfined(file, [], async real => real === expected)
  if (!copy) return
  try {
    const before = await copy.handle.stat()
    if (before.dev !== info.dev || before.ino !== info.ino || before.size !== size || before.nlink !== 1) return
    const hash = createHash("sha256")
    const buffer = Buffer.alloc(Math.min(size, INLINE_OUTPUT_BYTES))
    for (let at = 0; at < size;) {
      const length = Math.min(buffer.length, size - at)
      const read = await copy.handle.read(buffer, 0, length, at)
      if (read.bytesRead !== length) return
      if (at === 0 && !text) {
        const { fileTypeFromBuffer } = await heavy.fileType.load("file type")
        const type = await fileTypeFromBuffer(buffer.subarray(0, 4096)).catch(() => undefined)
        if (!type || type.mime !== mimeType) return
      }
      hash.update(buffer.subarray(0, length))
      at += length
      // Nothing to compare a live read with: its type is checked, and its bytes go by their own URL.
      if (own) break
    }
    const after = await copy.handle.stat()
    const actual = hash.digest("hex")
    if (digest !== LIVE && actual !== digest || before.ctimeMs !== after.ctimeMs || before.mtimeMs !== after.mtimeMs || after.nlink !== 1 || after.size !== size) return
    if (text) {
      const page = document(path, buffer.toString("utf8"), hide)
      if (!page || page.generatedSha256 !== actual) return
      if (digest === LIVE) delete page.generatedSha256
      return page
    }
    if (!size || !mimeType || media?.kind === "html") return
    const kind = media?.kind ?? (mimeType === "application/pdf" ? "pdf" : VIDEO.test(mimeType) ? "video" : "image")
    // Only a verified retained binary, or a Thread's own file read live, gets a single-file URL. No source page can
    // grant its siblings.
    const previewUrl = size <= INLINE_OUTPUT_BYTES && inline ? `data:${mimeType};base64,${buffer.toString("base64")}`
      : (media || own) && filePreviewUrl(copy.real, fileIdentity(after))
    if (!previewUrl) return
    return { path, contents: "", size, binary: true, truncated: false, media: kind, mimeType, previewUrl,
      ...(media?.kind === "image" && size > INLINE_OUTPUT_BYTES && RASTER.test(mimeType) && imageThumbnail(previewUrl, mimeType, media)),
      width: media?.width, height: media?.height, generatedSha256: digest === LIVE ? undefined : digest }
  } finally {
    await copy.handle.close()
  }
}

/** A partial or conflicting effect rules out the whole path. */
function wholeWrite(pages: (LiveSnapshot["blocks"] | undefined)[], path: string) {
  let text: string | undefined
  for (const entries of pages) for (const entry of entries ?? []) {
    if (entry.type !== "tool" || entry.status === "refused") continue
    for (const effect of entry.effects ?? []) {
      if (effect.kind === "rename") {
        if (effect.from === path || effect.to === path) return null
        continue
      }
      if (effect.kind === "command" || effect.kind === "read" || effect.path !== path) continue
      if (entry.status !== "completed" || entry.unfinished || entry.contentOmitted || entry.historyRest ||
          effect.kind === "modify" || effect.kind === "delete" || effect.kind === "create" && effect.seen) return null
      if (effect.content === undefined || text !== undefined && text !== effect.content) return null
      text = effect.content
    }
  }
  return text
}

function eligible(path: string): boolean {
  return path.length <= 4096 && localEvidencePath(path) && path === resolve(path) &&
    !sensitivePath(path.toLowerCase().replaceAll("\\", "/")) &&
    !path.split(sep).some(part => part.startsWith(".") && part !== ".mako" || part.toLowerCase() === "keychains")
}

/** Whether a conversation's records name `path`: in its prose, a call's input or output, or an effect. */
function named(pages: (LiveSnapshot["blocks"] | undefined)[], path: string): boolean {
  const spelled = [path, path.replaceAll("\\", "/")].map(each => JSON.stringify(each).slice(1, -1))
  return pages.some(page => page?.some(entry => {
    const text = JSON.stringify(entry)
    return spelled.some(each => text.includes(each))
  }))
}

/**
 * A link alone never grants a read of its target. A conversation's output comes from its records (a show, a whole
 * write, a Fin's report of its bytes), or from the folders its Thread and its Fins keep their work in.
 */
export class PeerArtifacts {
  readonly #sources: Sources
  #running = 0
  readonly #opens: Array<() => void> = []
  readonly #previews: Array<() => void> = []

  constructor(sources: Sources) { this.#sources = sources }

  /** Offer only completed facts from the newest bounded page. A write already carries its bytes.
   * A show needs the owner's retained copy. No lookup of a name in prose or a command. */
  async offer(id: string, view: LiveSnapshot, known: readonly string[]): Promise<PageOutput[] | undefined> {
    if (!hostClient().startsWith("gateway:desktop:") || this.#running ||
        view.session.id !== id || !view.history) return
    const now = Date.now()
    const offers: PageOutput[] = []
    let room = PAGE_OUTPUT_BYTES
    const pages = [view.base?.entries, view.blocks]
    // A preview can hide a later edit to any name. Only whole pages can prove a write.
    const complete = !view.history.before && !view.history.blockStart && !view.base?.start && !view.base?.hasEarlier &&
      !view.baseCoveredBlocks && !pages.some(page => page?.some(entry => entry.type === "tool" && (entry.historyRest || entry.contentOmitted)))
    const candidates = new Map<string, { digest?: string; write?: true }>()
    for (const page of pages) for (const entry of page ?? []) {
      if (entry.type !== "tool" || entry.status !== "completed" || entry.unfinished) continue
      const at = entry.endedAt ?? entry.at
      if (!at || at < now - SYNC_WINDOW_MS || at > now) continue
      for (const detail of entry.details ?? []) if (detail.type === "media" && detail.via === "show") {
        for (const file of detail.files) if (file.digest) candidates.set(file.path, { ...candidates.get(file.path), digest: file.digest })
      }
      if (!complete) continue
      for (const effect of entry.effects ?? []) {
        if ((effect.kind === "write" || effect.kind === "create" && !effect.seen) && effect.content &&
            effect.content.length <= room && /\.(?:md|markdown|txt|html?)$/i.test(effect.path))
          candidates.set(effect.path, { ...candidates.get(effect.path), write: true })
      }
    }
    if (!candidates.size) return
    if (!this.#sources.access?.()?.enrollment) return
    for (const [path, { digest, write }] of [...candidates].slice(-2).reverse()) {
      if (!eligible(path)) continue
      const kept = digest || /\.html?$/i.test(path) ? this.#sources.shown?.(id, path) : undefined
      if (kept === null || kept?.digest !== digest) continue
      // A report can be both written and shown. The page already paid for the complete write.
      if (write) {
        const contents = wholeWrite(pages, path)
        const doc = contents && document(path, contents, this.#sources.hide)
        if (doc && doc.generatedSha256 && doc.size <= room && (!digest || digest === doc.generatedSha256)) {
          offers.push({ kind: "write", path, size: doc.size, sha256: doc.generatedSha256 })
          room -= doc.size
          continue
        }
      }
      if (!kept || !digest || !kept.bytes || kept.bytes > room || this.#running) continue
      const mime = PageOutputMime.safeParse(kept.mimeType).data
      if (!mime && kept.kind !== "html") continue
      const item: PageOutput = { kind: "show", path, size: kept.bytes, sha256: digest, mime }
      if (!known.includes(digest) && !offers.some(item => item.sha256 === digest)) {
        // Take only an idle slot. A foreground open still has a second one.
        this.#running++
        let file
        try { file = await verified(path, digest, this.#sources.hide, kept) }
        finally { this.#release() }
        if (!file) continue
        item.data = file.binary ? file.previewUrl?.split(",")[1] : Buffer.from(file.contents).toString("base64")
        if (!item.data) continue
      }
      offers.push(item)
      room -= item.size
    }
    return offers
  }

  #release() {
    const next = this.#opens.shift() ?? this.#previews.shift()
    if (next) next()
    else this.#running--
  }

  lookup(id: string, path: string, purpose?: FileReadPurpose, signedThread?: string) {
    const { access } = this.#sources
    // A link written with `/` on Windows names the same file as with `\`.
    const native = onWindows() && !assetDigest(path) && localEvidencePath(path) ? path.replaceAll("/", "\\") : path
    if (!assetDigest(native) && !eligible(native)) return
    const read = () => this.#read(id, native, purpose, signedThread).then(file => file && native !== path ? { ...file, path } : file)
    // The person's browser or phone, signed in through the account, reads only a tool's picture a page it read named,
    // checked against the conversation's records and its bytes as a desktop's read is. It has no pairing, so nothing
    // else of a desktop's grant (a show, a Fin's report, a Thread's own folders) reaches it this way.
    if (!hostClient().startsWith("gateway:desktop:"))
      return personalDevice() && assetDigest(native) && !signedThread ? () => this.#slot(purpose, read, (again) => again()) : undefined
    if (!access) return
    // The reader joins duplicates only until its next batch. A later open needs a fresh owner decision.
    return () => readPeerHistory(access, id, () => this.#slot(purpose, read, (again) => readPeerHistory(access, id, again)))
  }

  /** `read` in one of the two read slots, or queued for one, `recheck`ed when it waited: what it was allowed may have changed. */
  async #slot<T>(purpose: FileReadPurpose | undefined, read: () => Promise<T | undefined>,
    recheck: (read: () => Promise<T | undefined>) => Promise<T | undefined>): Promise<T | undefined> {
    const queued = this.#running >= 2
    if (queued) {
      const waiting = purpose ? this.#previews : this.#opens
      if (waiting.length >= (purpose ? 4 : 16)) throw new Error("The other computer is reading several files. Try again.")
      await new Promise<void>(start => waiting.push(start))
    } else this.#running++
    try {
      return await (queued ? recheck(read) : read())
    } finally {
      this.#release()
    }
  }

  async #read(id: string, path: string, purpose?: FileReadPurpose, signedThread?: string): Promise<FileContents | undefined> {
    const digest = assetDigest(path)
    if (digest) {
      if (signedThread) return
      const mime = this.#sources.toolImage(id, path)
      return mime ? verified(path, digest, this.#sources.hide, undefined, mime) : undefined
    }
    const shown = this.#sources.shown?.(id, path)
    if (shown === null) return // An ambiguous show must not fall through to a different recorded write.
    if (shown?.digest) {
      // A retained raster can go by the same single-file URL as an open. The inline limit
      // bounds the message carrying bytes, not the image a visible row can draw.
      if (signedThread || purpose && shown.bytes > INLINE_OUTPUT_BYTES &&
          !(shown.kind === "image" && RASTER.test(shown.mimeType))) return
      return verified(path, shown.digest, this.#sources.hide, shown)
    }
    // Inline loads never inspect a full snapshot or ask for live evidence.
    if (purpose) return
    const textFile = DOCUMENT.test(extname(path))
    if (!textFile && !LIVE_MEDIA.test(path)) return
    const snapshot = await this.#sources.snapshot(id)
    if (!snapshot || snapshot.session.id !== id || signedThread && signedThread !== snapshot.threadId) return
    const pages = [snapshot.base?.entries, snapshot.blocks]
    const text = textFile ? wholeWrite(pages, path) : undefined
    if (text === null) return
    if (text !== undefined) return signedThread ? undefined : document(path, text, this.#sources.hide)
    // Only the owner knows where its Threads keep their files. A file in the data or scratch folder of this Thread or
    // one of its Fins, that this Thread's records name, is its own work: read as it is now, under the same signed
    // request and grant as a file of its checkout. A file anywhere else still needs a Fin's report of its bytes.
    const thread = ThreadIdSchema.safeParse(snapshot.threadId).data
    if (thread && this.#family(id, thread, path) && named(pages, path)) {
      if (!signedThread) return withheldFile(path, LINKED_EVIDENCE)
      return verified(path, LIVE, this.#sources.hide)
    }
    if (!signedThread) return this.#reported(id, path, snapshot)
  }

  /**
   * Whether `path` is in the data or scratch folder of `thread` or of a Fin it started, at any depth: each step from
   * `thread` down to the folder's own Thread a Fin of this host's roster, its journal shared as a Fin report's is.
   */
  #family(id: string, thread: ThreadId, path: string): boolean {
    const { data, scratch, parent, fin } = this.#sources
    const owner = path.split(sep).flatMap(part => {
      const each = ThreadIdSchema.safeParse(part).data
      return each && [data(each), scratch?.(each)].some(root => root && path.startsWith(root + sep)) ? [each] : []
    })[0]
    if (!owner) return false
    const chain: ThreadId[] = []
    for (let at: ThreadId | undefined = owner; at !== thread; at = parent?.(at)) {
      if (!at || chain.includes(at) || chain.length > 32) return false
      chain.unshift(at)
    }
    let conversation = id
    for (const child of chain) {
      const next = fin(conversation, child)?.agent.child?.conversation
      if (!next) return false
      conversation = next
    }
    return true
  }

  /** A Fin's digest alone grants nothing. Both journals must still be shared and the report must
   * name a regular file in that Fin's own evidence folder. Its parent's cache cannot renew either grant. */
  async #reported(id: string, path: string, snapshot: LiveSnapshot): Promise<FileContents | undefined> {
    const { access, data, hide, fin } = this.#sources
    if (!access) return
    let found: { conversation: string; digest: string; thread: string; session: string } | undefined
    for (const request of snapshot.requests) for (const { report, from } of request.digest?.notices ?? []) {
      for (const artifact of report.artifacts ?? []) {
        if (artifact.ref !== path || !artifact.sha256 || artifact.kind !== "file" && artifact.kind !== "test-run" && artifact.kind !== "screenshot") continue
        const root = data(report.child)
        if (!root || !path.startsWith(root + sep)) return
        const child = fin(id, report.child)?.agent.child
        if (!child?.conversation || child.session !== from || found && found.digest !== artifact.sha256) return
        found = { conversation: child.conversation, digest: artifact.sha256, thread: report.child, session: from }
      }
    }
    if (!found) return
    const { conversation, digest, thread, session } = found
    return readPeerHistory(access, conversation, async () => {
      const file = await verified(path, digest, hide)
      const current = fin(id, thread)?.agent.child
      if (!file || current?.conversation !== conversation || current.session !== session) return
      file.reportedBy = { thread, session, conversation }
      return file
    })
  }
}
