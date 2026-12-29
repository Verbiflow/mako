import { mkdirSync } from "node:fs"
import { open, realpath } from "node:fs/promises"
import { homedir } from "node:os"
import { extname, join } from "node:path"
import { DatabaseSync, type StatementSync } from "node:sqlite"
import mimeTypes from "mime"
import { z } from "zod"
import { keepFileCopy } from "@mako/sessions/attachment-storage"
import { mediaKind, type MediaKind } from "@mako/sessions/turn-media"
import { fileSha256 } from "../base/file-hash.js"
import { evidenceStat, localEvidencePath } from "./evidence-file.js"
import { otherAppsData } from "../base/other-apps-data.js"
import type { KeptMedia, MediaCheck, MediaConfirmation } from "../contracts/turn-media.js"
import { intactPage, keepPage, keptPage } from "./page-copy.js"
import { mapLimit } from "@mako/protocol/map-limit"

/** A file changed this long before its call started still counts as the call's: clocks and file systems round. */
const BEFORE_MS = 2_000
/** And this long after it ended: a recording's last write lands as the call returns. */
const AFTER_MS = 5_000
/** Copied whole: images, pages, PDFs and audio up to this. */
const MAX_COPY = 25 * 1024 * 1024
/** A video up to this is copied too (a clone on APFS); a larger one is shown where it is. */
const MAX_VIDEO_COPY = 500 * 1024 * 1024
/** Files checked at once. */
const PARALLEL = 8
/** What an image's header is read from for its size. */
const HEADER_BYTES = 512 * 1024
/** The answers' database in the media's root, beside the copies (its `-wal` and `-shm` too). */
export const MEDIA_DATABASE = "media.db"

const PageDigest = z.lazy(() => z.string().regex(/^[a-f0-9]{64}$/))
const KeptSchema = z.lazy(() => z.object({
  path: z.string(),
  file: z.string(),
  digest: z.string().optional(),
  pageDigest: PageDigest.optional(),
  kind: z.enum(["image", "video", "audio", "html", "pdf"]),
  mimeType: z.string(),
  bytes: z.number(),
  width: z.number().optional(),
  height: z.number().optional(),
}))
const VersionRow = z.lazy(() => z.object({ version: z.number(), files: z.string() }))
const PageRow = z.lazy(() => z.object({ at: z.number(), media: z.string() }))
const ShowRow = z.lazy(() => z.object({ caption: z.string().nullable(), media: z.string() }))
const AnswerSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("kept"), media: KeptSchema }),
  z.object({ kind: z.literal("dropped"), reason: z.string() }),
]))

/**
 * The media turns made, confirmed against the disk and kept: each file a
 * turn's records name (`MediaCheck`) is checked once, copied into a
 * content-addressed folder, and the answer kept by the call and path. A
 * turn then points at its own bytes: a file the agent overwrites in a later
 * turn, or one `/tmp` loses, still shows what this turn made, and a
 * reopened conversation checks the retained bytes against that answer.
 *
 * A file a command line only named is the turn's when it changed while the
 * command ran; any file that changed after its call ended is no longer the
 * turn's to show, unless it was kept before that.
 */
export class TurnMedia {
  private readonly db: DatabaseSync
  private readonly readAnswer: StatementSync
  private readonly root: string
  private readonly now: () => number

  constructor(root: string, now: () => number = Date.now) {
    this.root = root
    this.now = now
    mkdirSync(root, { recursive: true })
    this.db = new DatabaseSync(join(root, MEDIA_DATABASE))
    this.db.exec([
      "PRAGMA journal_mode=WAL",
      "CREATE TABLE IF NOT EXISTS answers (call TEXT NOT NULL, path TEXT NOT NULL, answer TEXT NOT NULL, PRIMARY KEY (call, path))",
      "CREATE TABLE IF NOT EXISTS shown (path TEXT NOT NULL, at INTEGER NOT NULL, media TEXT NOT NULL, PRIMARY KEY (path, at))",
      // A table of its own, not columns on `shown`: an older build sharing this file writes `shown` three values a row.
      "CREATE TABLE IF NOT EXISTS versions (scope TEXT NOT NULL, name TEXT NOT NULL, version INTEGER NOT NULL, files TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (scope, name, version))",
      // Which conversation showed what: `show` runs on the host whatever the harness wraps its call in (OpenCode's code
      // mode calls it from `execute`, whose result keeps no `_meta`), so a turn's copy finds what it showed here.
      "CREATE TABLE IF NOT EXISTS shows (conversation TEXT NOT NULL, path TEXT NOT NULL, at INTEGER NOT NULL, caption TEXT, media TEXT NOT NULL, PRIMARY KEY (conversation, path, at))",
    ].join(";"))
    this.readAnswer = this.db.prepare("SELECT answer FROM answers WHERE call = ? AND path = ?")
  }

  close(): void {
    this.db.close()
  }

  /** Each check's answer, in order. */
  async confirm(checks: readonly MediaCheck[]): Promise<MediaConfirmation[]> {
    return mapLimit(checks, PARALLEL, (check) => this.check(check).catch((error: Error): MediaConfirmation => ({ kind: "dropped", reason: error.message })))
  }

  /**
   * Keeps a file `show` is putting in front of the person now, and notes
   * that it did, so a harness that keeps no `_meta` still finds this copy by
   * the call's path and time.
   */
  async show(path: string, by?: { conversation: string; caption?: string }): Promise<KeptMedia> {
    const kind = mediaKind(path)
    if (!kind) throw new Error(`${path} isn't an image, video, audio file, HTML page or PDF.`)
    const found = await evidenceStat(path)
    if (!found?.isFile()) throw new Error(`No file at ${path}.`)
    const media = await this.keep(path, kind, found.size)
    const at = this.now()
    this.db.prepare("INSERT OR REPLACE INTO shown VALUES (?, ?, ?)").run(path, at, JSON.stringify(media))
    if (by) this.db.prepare("INSERT OR REPLACE INTO shows VALUES (?, ?, ?, ?, ?)").run(by.conversation, path, at, by.caption ?? null, JSON.stringify(media))
    return media
  }

  /** Only the conversation that showed this version may export it. Never resolve or recapture its source. */
  shownPage(conversation: string, version: string) {
    const record = this.db.prepare("SELECT at, media FROM shows WHERE conversation = ? AND json_valid(media) AND json_extract(media, '$.pageDigest') = ? ORDER BY at DESC LIMIT 1").get(conversation, version)
    const row = PageRow.safeParse(record).data
    if (!row) return undefined
    const media = KeptSchema.safeParse(JSON.parse(row.media)).data
    if (media?.kind !== "html" || !media.digest || media.pageDigest !== version ||
        media.file !== keptPage(media.path, media.digest, this.root, version) || media.file === media.path) return undefined
    return { file: media.file, digest: media.digest, bytes: media.bytes, at: row.at }
  }

  /** An original link has no version. Do not choose between different outputs at the same name. */
  shownFile(conversation: string, path: string): KeptMedia | null | undefined {
    const rows = this.db.prepare("SELECT caption, media FROM shows WHERE conversation=? AND path=? LIMIT 33").all(conversation, path)
    if (rows.length > 32) return null
    let found: KeptMedia | undefined
    for (const row of rows) {
      const media = KeptSchema.parse(JSON.parse(ShowRow.parse(row).media))
      if (media.path !== path || !media.digest || media.file === path || found && (found.digest !== media.digest || found.pageDigest !== media.pageDigest)) return null
      found = media
    }
    return found
  }

  /** What `conversation` showed from `from` on, each path's latest, with its caption: the files and copies `show` kept. */
  shownBy(conversation: string, from: number): Array<{ media: KeptMedia; caption?: string }> {
    const rows = this.db.prepare("SELECT path, caption, media, MAX(at) AS at FROM shows WHERE conversation = ? AND at >= ? GROUP BY path ORDER BY at").all(conversation, from)
    return rows.flatMap((row) => {
      const read = ShowRow.parse(row)
      const media = KeptSchema.safeParse(JSON.parse(read.media))
      return media.success ? [{ media: media.data, ...(read.caption && { caption: read.caption }) }] : []
    })
  }

  /**
   * Which version of `name` in `scope` (a Thread) a `show` of `files` (each kept copy's digest, or its path when it was
   * too large to copy) is: the newest again when it shows the same files, so a retried call is the same version, and
   * otherwise one past it.
   */
  version(scope: string, name: string, files: readonly string[]): number {
    const said = JSON.stringify(files)
    const row = this.db.prepare("SELECT version, files FROM versions WHERE scope = ? AND name = ? ORDER BY version DESC LIMIT 1").get(scope, name)
    const newest = row ? VersionRow.parse(row) : undefined
    if (newest?.files === said) return newest.version
    const version = (newest?.version ?? 0) + 1
    this.db.prepare("INSERT OR IGNORE INTO versions VALUES (?, ?, ?, ?, ?)").run(scope, name, version, said, this.now())
    return version
  }

  private answer(check: Pick<MediaCheck, "callId" | "path">) {
    const row = this.readAnswer.get(check.callId, check.path)
    if (!row) return undefined
    const { answer } = z.object({ answer: z.string() }).parse(row)
    return AnswerSchema.safeParse(JSON.parse(answer)).data
  }

  /** Grant only the requested, intact copy. Never re-create a missing copy while authorizing another device. */
  async hasCopy(checks: Iterable<MediaCheck>, real: string): Promise<boolean> {
    for (const check of checks) {
      if (!localEvidencePath(check.path)) continue
      const answer = this.answer(check)
      if (answer?.kind !== "kept" || !answer.media.digest || mismatch(check, answer.media)) continue
      const resolved = await realpath(answer.media.file).catch(() => undefined)
      if (resolved === real && await this.present(answer.media)) return true
    }
    return false
  }

  private async check(check: MediaCheck): Promise<MediaConfirmation> {
    const kind = mediaKind(check.path)
    if (!kind || !localEvidencePath(check.path)) return { kind: "dropped", reason: "Not a local media file" }
    const prior = this.answer(check)
    if (prior?.kind === "dropped") return prior
    if (prior?.kind === "kept" && prior.media.digest) {
      if (mismatch(check, prior.media)) return changed()
      if (await this.present(prior.media)) return prior
      // Cleanup can remove the copy. Its digest still identifies the only bytes that can restore it.
      return this.decide({ ...check, digest: prior.media.digest, pageDigest: prior.media.pageDigest }, kind)
    }
    const answer = await this.decide(check, kind)
    // A call still running may yet write the file; only a finished call's answer stands.
    if (answer.kind === "pending" || check.endedAt === undefined) return answer
    // Concurrent confirmations may finish out of order. Never replace the first saved identity.
    const result = this.db.prepare("INSERT OR IGNORE INTO answers VALUES (?, ?, ?)").run(check.callId, check.path, JSON.stringify(answer))
    if (!result.changes && !prior && this.answer(check)) return this.check(check)
    return answer
  }

  private async decide(check: MediaCheck, kind: MediaKind): Promise<MediaConfirmation> {
    if (check.digest !== undefined && !/^[a-f0-9]{64}$/.test(check.digest)) return changed()
    if (check.pageDigest !== undefined && (kind !== "html" || !check.digest || !/^[a-f0-9]{64}$/.test(check.pageDigest))) return changed()
    const until = check.endedAt ?? this.now()
    const end = until + AFTER_MS
    if (check.evidence === "shown" || check.pageDigest || (check.digest && kind !== "html")) {
      const kept = check.digest ? await this.kept(check.path, check.digest, kind, check.pageDigest) : this.shownBetween(check.path, check.startedAt ?? 0, until)
      if (kept && (check.digest || await this.present(kept))) return { kind: "kept", media: kept }
      if (kept?.digest) check = { ...check, digest: kept.digest, pageDigest: kept.pageDigest }
    }
    // A file in another app's container is that app's, and a stat there makes macOS ask the person to let Mako read it.
    if (otherAppsData(check.path, homedir())) return { kind: "dropped", reason: `${check.path} is another app's data` }
    const found = await evidenceStat(check.path)
    if (!found) return check.endedAt === undefined ? { kind: "pending" } : { kind: "dropped", reason: `No file at ${check.path}` }
    if (!found.isFile()) return { kind: "dropped", reason: `${check.path} isn't a file` }
    if (check.endedAt !== undefined && found.mtimeMs > end) return changed()
    if (check.evidence === "named") {
      if (check.startedAt === undefined) return { kind: "dropped", reason: "The call's records don't say when it ran" }
      if (found.mtimeMs < check.startedAt - BEFORE_MS) return check.endedAt === undefined ? { kind: "pending" } : { kind: "dropped", reason: "The command named it but didn't change it" }
    }
    // Reject a stale source before retaining it or collecting any assets beside a page.
    if (check.digest && (found.size > copyLimit(kind) || await fileSha256(check.path) !== check.digest)) return changed()
    const media = await this.keep(check.path, kind, found.size, check.pageDigest)
    // The turn's record names the bytes it left: a file holding others since isn't what the turn made.
    if (mismatch(check, media)) return changed()
    return { kind: "kept", media }
  }

  /** Prefer a show within the call itself. The clock allowance could include another version. */
  private shownBetween(path: string, from: number, to: number): KeptMedia | undefined {
    const latest = this.db.prepare("SELECT media FROM shown WHERE path = ? AND at BETWEEN ? AND ? ORDER BY at DESC LIMIT 1")
    const row = latest.get(path, from, to) ?? latest.get(path, from - BEFORE_MS, to + AFTER_MS)
    if (!row) return undefined
    const media = KeptSchema.safeParse(JSON.parse(z.object({ media: z.string() }).parse(row).media))
    return media.success ? media.data : undefined
  }

  /** A digest in a filename or database row does not verify what the file holds now. */
  private async present(media: KeptMedia): Promise<boolean> {
    if (!media.digest || media.path === media.file) return false
    const info = await evidenceStat(media.file)
    if (!info?.isFile() || info.size !== media.bytes) return false
    return intact(media.file, media.digest, media.pageDigest)
  }

  /** The copy named by the record, when it is still here. */
  private async kept(path: string, digest: string, kind: MediaKind, pageDigest?: string): Promise<KeptMedia | undefined> {
    const file = kind === "html" ? keptPage(path, digest, this.root, pageDigest) : join(this.root, `${digest}${extname(path).toLowerCase()}`)
    const found = await evidenceStat(file)
    if (!found?.isFile() && kind === "html" && !pageDigest) {
      // Some readers kept only the entry hash. It can identify a single version, never choose among several.
      const rows = this.db.prepare("SELECT DISTINCT json_extract(media, '$.pageDigest') AS pageDigest FROM shown WHERE path = ? AND json_extract(media, '$.digest') = ? LIMIT 2").all(path, digest)
      if (rows.length > 1) throw new Error("The HTML alone identifies more than one page version.")
      const only = PageDigest.safeParse(rows[0]?.pageDigest)
      if (only.success) return this.kept(path, digest, kind, only.data)
    }
    if (!found?.isFile() || found.size > copyLimit(kind)) return undefined
    const media = { path, file, digest, kind, mimeType: mimeOf(path, kind), bytes: found.size, ...(pageDigest && { pageDigest }) }
    return await intact(file, digest, pageDigest) ? this.described(media) : undefined
  }

  private async keep(path: string, kind: MediaKind, bytes: number, pageDigest?: string): Promise<KeptMedia> {
    const media: KeptMedia = { path, file: path, kind, mimeType: mimeOf(path, kind), bytes }
    if (bytes <= copyLimit(kind)) {
      if (kind === "html") return { ...media, ...await keepPage(path, bytes, this.root, pageDigest) }
      const copy = await keepFileCopy(path, this.root, extname(path).toLowerCase())
      media.file = copy.path
      media.digest = copy.digest
    }
    return this.described(media)
  }

  /** `media` with an image's size in pixels, from its header. */
  private async described(media: KeptMedia): Promise<KeptMedia> {
    if (media.kind !== "image") return media
    // The header reader loads at the first image kept, not with every host's start.
    const { imageSize } = await import("image-size")
    const file = await open(media.file, "r")
    try {
      const head = Buffer.alloc(Math.min(HEADER_BYTES, media.bytes))
      const { bytesRead } = await file.read(head, 0, head.length, 0)
      const size = imageSize(head.subarray(0, bytesRead))
      if (size.width && size.height) {
        // Rotated JPEG and HEIC frames report their stored size; the picture is turned.
        const turned = size.orientation !== undefined && size.orientation >= 5
        media.width = turned ? size.height : size.width
        media.height = turned ? size.width : size.height
      }
    } catch {
      // A header image-size can't read leaves the size unsaid; the preview measures it.
    } finally {
      await file.close()
    }
    return media
  }
}

function copyLimit(kind: MediaKind): number {
  return kind === "video" ? MAX_VIDEO_COPY : MAX_COPY
}

async function intact(file: string, digest: string, pageDigest?: string): Promise<boolean> {
  if (pageDigest) return intactPage(file, digest, pageDigest).catch(() => false)
  return await fileSha256(file).catch(() => undefined) === digest
}

function mismatch(check: MediaCheck, media: KeptMedia): boolean {
  return !!(check.digest && check.digest !== media.digest || check.pageDigest && check.pageDigest !== media.pageDigest)
}

function changed(): MediaConfirmation {
  return { kind: "dropped", reason: "It changed after the turn made it" }
}

function mimeOf(path: string, kind: MediaKind): string {
  return mimeTypes.getType(path) ?? (kind === "html" ? "text/html" : kind === "pdf" ? "application/pdf" : `${kind}/*`)
}
