import { createHash } from "node:crypto"
import { realpath } from "node:fs/promises"
import { extname, resolve, sep } from "node:path"
import { scrubSecrets } from "@mako/sessions/process-log"
import { sensitivePath } from "@mako/git"
import { heavy } from "../base/heavy-packages.js"
import { hostClient } from "../base/host-client.js"
import { INLINE_OUTPUT_BYTES, type FileContents, type FileReadPurpose } from "../contracts/git-workspace-search.js"
import type { LiveSnapshot } from "../contracts/live-conversations.js"
import { fileMimeTypeForPath } from "../contracts/file-mime.js"
import type { KeptMedia } from "../contracts/turn-media.js"
import type { ThreadId } from "../contracts/thread-identity.js"
import { evidenceStat, localEvidencePath, type TurnMedia } from "../media/index.js"
import { fileIdentity, filePreviewUrl, openConfined } from "../workspaces/index.js"
import type { finLocation } from "./fin-location.js"
import { readPeerHistory, type PeerHistoryAccess } from "./peer-history-access.js"

interface Sources {
  access?: () => PeerHistoryAccess | undefined
  shown?: TurnMedia["shownFile"]
  fin(parent: string, thread: string): ReturnType<typeof finLocation>
  snapshot(id: string): Promise<LiveSnapshot | null | undefined>
  data(thread: ThreadId): string | undefined
  hide(text: string): string
}

const DOCUMENT = /^\.(?:md|markdown|txt|csv|tsv|html?|json)$/i
const RASTER = /^image\/(?:png|jpeg|gif|webp)$/

function document(path: string, contents: string, hide: Sources["hide"]): FileContents | undefined {
  if (contents.length > INLINE_OUTPUT_BYTES || contents.includes("\0")) return
  const bytes = Buffer.from(contents)
  const size = bytes.length
  if (size > INLINE_OUTPUT_BYTES || bytes.toString("utf8") !== contents || hide(contents) !== contents || scrubSecrets(contents) !== contents ||
      /-----BEGIN .*PRIVATE KEY-----|\b(?:secret|password|api[_-]?key|token|authorization)["']?\s*[:=]/i.test(contents)) return
  return { path, contents, size, truncated: false, binary: false, generatedSha256: createHash("sha256").update(bytes).digest("hex") }
}

/** Hash a single descriptor. Even a retained movie uses only one bounded buffer. The caller
 * supplies either a kept copy or the exact path under the reporting Fin's evidence root. */
async function verified(path: string, digest: string, hide: Sources["hide"], media?: KeptMedia): Promise<FileContents | undefined> {
  const file = media?.file ?? path
  const info = await evidenceStat(file)
  if (!info?.isFile() || info.nlink !== 1 || media && info.size !== media.bytes) return
  const size = info.size
  const mimeType = media?.mimeType ?? fileMimeTypeForPath(path)
  const text = media ? media.kind === "html" : DOCUMENT.test(extname(path))
  const inline = mimeType && (RASTER.test(mimeType) || mimeType === "application/pdf")
  if (size > (!media || text ? INLINE_OUTPUT_BYTES : 500 * 1024 * 1024) || !media && !text && !inline) return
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
    }
    const after = await copy.handle.stat()
    if (hash.digest("hex") !== digest || before.ctimeMs !== after.ctimeMs || after.size !== size) return
    if (text) {
      const page = document(path, buffer.toString("utf8"), hide)
      return page?.generatedSha256 === digest ? page : undefined
    }
    if (!size || !mimeType || media?.kind === "html") return
    const kind = media?.kind ?? (mimeType === "application/pdf" ? "pdf" : "image")
    // Only a verified retained binary can get a single-file URL. No source page can grant its siblings.
    const previewUrl = size <= INLINE_OUTPUT_BYTES && inline ? `data:${mimeType};base64,${buffer.toString("base64")}`
      : media && filePreviewUrl(copy.real, fileIdentity(after))
    if (!previewUrl) return
    return { path, contents: "", size, binary: true, truncated: false, media: kind, mimeType, previewUrl,
      width: media?.width, height: media?.height, generatedSha256: digest }
  } finally {
    await copy.handle.close()
  }
}

/** A link never grants a read of its target. Recover a conversation's own output from its records instead. */
export class PeerArtifacts {
  readonly #sources: Sources
  #running = 0
  readonly #opens: Array<() => void> = []
  readonly #previews: Array<() => void> = []

  constructor(sources: Sources) { this.#sources = sources }

  lookup(id: string, path: string, purpose?: FileReadPurpose) {
    const { access } = this.#sources
    if (!access || !hostClient().startsWith("gateway:desktop:") || !localEvidencePath(path) || path.length > 4096 ||
        path !== resolve(path) || sensitivePath(path.toLowerCase().replaceAll("\\", "/")) ||
        path.split(sep).some(part => part.startsWith(".") && part !== ".mako" || part.toLowerCase() === "keychains")) return
    // The reader joins duplicates only until its next batch. A later open needs a fresh owner decision.
    return () => readPeerHistory(access, id, async () => {
      const queued = this.#running >= 2
      if (queued) {
        const waiting = purpose ? this.#previews : this.#opens
        if (waiting.length >= (purpose ? 4 : 16)) return
        await new Promise<void>(start => waiting.push(start))
      } else this.#running++
      try {
        const read = () => this.#read(id, path, purpose)
        return await (queued ? readPeerHistory(access, id, read) : read())
      } finally {
        const next = this.#opens.shift() ?? this.#previews.shift()
        if (next) next()
        else this.#running--
      }
    })
  }

  async #read(id: string, path: string, purpose?: FileReadPurpose): Promise<FileContents | undefined> {
    const shown = this.#sources.shown?.(id, path)
    if (shown === null) return // An ambiguous show must not fall through to a different recorded write.
    if (shown?.digest) {
      if (purpose && shown.bytes > INLINE_OUTPUT_BYTES) return
      return verified(path, shown.digest, this.#sources.hide, shown)
    }
    // Only an intentional open consults the journal. No tool inputs, commands or prose.
    if (purpose) return
    const textFile = DOCUMENT.test(extname(path))
    if (!textFile && !/\.(?:png|jpe?g|gif|webp|pdf)$/i.test(path)) return
    const snapshot = await this.#sources.snapshot(id)
    if (!snapshot) return
    if (!textFile) return this.#reported(id, path, snapshot)
    let text: string | undefined
    for (const entries of [snapshot.base?.entries, snapshot.blocks]) for (const entry of entries ?? []) {
      if (entry.type !== "tool" || entry.status === "refused") continue
      for (const effect of entry.effects ?? []) {
        if (effect.kind === "rename") {
          if (effect.from === path || effect.to === path) return
          continue
        }
        if (effect.kind === "command" || effect.kind === "read" || effect.path !== path) continue
        if (entry.status !== "completed" || entry.unfinished || entry.contentOmitted || entry.historyRest ||
            effect.kind === "modify" || effect.kind === "delete" || effect.kind === "create" && effect.seen) return
        if (effect.content === undefined || text !== undefined && text !== effect.content) return
        text = effect.content
      }
    }
    if (text !== undefined) return document(path, text, this.#sources.hide)
    return this.#reported(id, path, snapshot)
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
