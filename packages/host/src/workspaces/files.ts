import { openStaged, REATTACH } from "../base/staged-attachments.js"
import type { Git } from "@mako/git"
import { confinedRoots, openConfined, type KeptFile } from "./confined-read.js"
import { diagnosticFormat, officeFormat } from "../contracts/file-preview.js"
import { fileContentType, mediaForContentType } from "./file-media.js"
import type { ArtifactPreviews } from "./artifact-previews.js"
import { fileIdentity, filePreviewUrl } from "./file-previews.js"
import { mediaDimensions } from "./media-dimensions.js"
import {
  open,
  readFile,
  realpath,
  stat,
  type FileHandle,
} from "node:fs/promises"
import { homedir } from "node:os"
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path"
import { NO_TRANSCRIPT_COPY, withheldFile, type FileContents, type FileReadPurpose, type WorkspaceFile } from "../contracts/git-workspace-search.js"
import { WorkspaceGit } from "../git/index.js"
import { workspaceWrites } from "../base/workspace-writes.js"
import { FolderIndex, type FolderIndexOptions } from "./file-index.js"
import { KeptGit, sharedWatches, type GitDirWatcher } from "./kept-git.js"
import { videoPosters } from "./media-renditions.js"
import { localWords } from "@mako/protocol/computer-words"

/**
 * The most of a file the viewer will render.
 *
 * Two megabytes is far past any source file and far short of what freezes a
 * renderer. Above it the head is shown and the viewer says the rest was cut.
 */
const FILE_VIEW_LIMIT = 2_000_000
export class MissingWorkspaceFile extends Error {}
type GeneratedFile = () => Promise<FileContents | undefined>
type ConversationDataDir = () => Promise<string | string[] | undefined>
/**
 * `preview`: the read is for a preview the transcript shows unasked (an
 * embed, a path an answer names). Outside the Thread's folders only what a
 * preview is for (pictures, video, audio, pages, PDFs) is read; anything
 * else comes back `withheld`, so an answer's `![](~/.ssh/id_rsa)` stays a
 * link rather than a key on screen.
 */
type FileReadOptions = { relativeTo?: "cwd"; dataDir?: ConversationDataDir; preview?: boolean; confined?: boolean | "transcript"; kept?: KeptFile; generated?: GeneratedFile }

/**
 * Said of a file another device asked for that resolves, after its symlinks, outside the Thread's folders (its folder,
 * its repository and its data folder). Only this Mac's own window reads a path anywhere on it; a device through the
 * gateway reads the Thread's files, and nothing else is read or signed for it.
 */
export const OUTSIDE_THREAD_WORDS = localWords("It's outside this Thread's folders, so it's only opened on the Mac it's on.")
/** Larger than this on its longer side, a picture gets a thumbnail for grid tiles; smaller, the tile draws it. */
const THUMBNAIL_ABOVE = 960

/** How long a conversation's folder index is kept, and its folder watched, after the last look at it. */
const INDEX_KEPT_MS = 3 * 60_000
/** Conversation folders whose indexes are kept at once. */
const INDEXES_KEPT = 6
/** How long a reader of a conversation's files is kept between reads. */
const READER_KEPT_MS = 5_000

export class WorkspaceFiles {
  private cwdValue: string
  private readonly git: WorkspaceGit
  private readonly previews: ArtifactPreviews
  private readonly watch: FolderIndexOptions["watch"]
  private indexValue: FolderIndex

  /** `watch`: how the index hears its folder when nobody passes it changes (a conversation's folder read from elsewhere). */
  constructor(cwd: string, git: WorkspaceGit, previews: ArtifactPreviews, watch?: FolderIndexOptions["watch"]) {
    this.cwdValue = cwd
    this.git = git
    this.previews = previews
    this.watch = watch
    this.indexValue = this.indexOf(cwd)
  }

  get cwd(): string {
    return this.cwdValue
  }

  /** The folder's files in memory: the Files view's tree and searches, and the `@` list. */
  get index(): FolderIndex {
    return this.indexValue
  }

  setCwd(cwd: string) {
    if (cwd === this.cwdValue) return
    this.cwdValue = cwd
    this.indexValue.close()
    this.indexValue = this.indexOf(cwd)
  }

  private indexOf(cwd: string): FolderIndex {
    return new FolderIndex({ folder: cwd, git: this.git.runner, changed: () => this.git.status(), watch: this.watch })
  }

  /**
   * The workspace file list backing the composer's `@` picker: Git's list, ignored files left out. One asked while
   * the workspace moves answers for where it moved.
   */
  async list(): Promise<WorkspaceFile[]> {
    for (;;) {
      const index = this.indexValue
      const files = await index.list()
      if (index === this.indexValue) return files
    }
  }

  /** Create a user-named text artifact without overwriting any existing path. */
  async createText(
    expectedCwd: string,
    path: string,
    text: string
  ): Promise<string> {
    const cwd = this.cwdValue
    if (expectedCwd !== cwd)
      throw new Error(
        "The active workspace changed. Open the plan's workspace and try again."
      )
    if (!path.trim() || isAbsolute(path))
      throw new Error("Use a path relative to this workspace.")
    if (Buffer.byteLength(text, "utf8") > 1_000_000)
      throw new Error("The text exceeds the 1 MB save limit.")
    const root = await realpath(cwd)
    const requested = resolve(root, path)
    const parent = await realpath(dirname(requested))
    const relativeParent = relative(root, parent)
    if (
      relativeParent === ".." ||
      relativeParent.startsWith(`..${sep}`) ||
      isAbsolute(relativeParent)
    )
      throw new Error("The file must stay inside this workspace.")
    if (this.cwdValue !== cwd)
      throw new Error(
        "The active workspace changed. Try again in the original workspace."
      )
    const target = join(parent, basename(requested))
    const startedAt = Date.now()
    try {
      const file = await open(target, "wx", 0o600)
      try {
        await file.writeFile(text, "utf8")
      } finally {
        await file.close()
        // The person wrote it, through Mako: never an agent's.
        workspaceWrites.publish({ kind: "editor", operation: "save from Mako", paths: [target], startedAt, endedAt: Date.now() })
      }
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "EEXIST")
        throw new Error(
          "A file already exists at this path. Choose another name.",
          { cause: error }
        )
      throw error
    }
    return target
  }

  /**
   * Read a workspace file for the viewer.
   *
   * Two guards, both about not hanging the window on something it cannot show
   * anyway: a byte ceiling, because a 40MB log renders as a frozen tab, and a
   * NUL check, because a binary opened as text is a screenful of noise that
   * takes longer to draw than to read. Both are reported rather than silently
   * applied — a truncated file that does not say so is a lie about the code.
   */
  async read(requested: string, options?: FileReadOptions): Promise<FileContents> {
    // Transcript readers get no workspace roots, suffix search, or clues about which names exist.
    const transcript = options?.confined === "transcript"
    const output = transcript && await options.generated?.()
    if (output) return output
    const { path, absolute } = transcript ? { path: requested, absolute: requested } : await this.locate(requested, options)
    // Check the retained name before resolving it. An arbitrary transcript link must not probe the disk.
    let kept = options?.kept
    if (transcript) {
      const allowed = isAbsolute(absolute) && await kept?.(absolute)
      if (!allowed) return withheldFile(path, NO_TRANSCRIPT_COPY)
      kept = async real => real === absolute && allowed
    }
    // Every remote read goes through the descriptor the owner verified.
    const roots = options?.confined && !transcript
      ? await confinedRoots([this.cwdValue, await this.git.root().catch(() => null), await options.dataDir?.()].flat()) : []
    const confined = options?.confined && isAbsolute(absolute) ? await openConfined(absolute, roots, kept) : undefined
    if (options?.confined && !confined)
      return withheldFile(path, transcript ? NO_TRANSCRIPT_COPY : OUTSIDE_THREAD_WORDS)
    try {
      return await this.readAt(path, confined?.real ?? absolute, options, confined?.handle, confined?.bytes)
    } finally {
      await confined?.handle.close()
    }
  }

  async readStaged(root: string, path: string): Promise<FileContents> {
    const file = await openStaged(root, path).catch(() => undefined)
    if (!file) throw new Error(REATTACH)
    try {
      return await this.readAt(path, path, undefined, file)
    } finally {
      await file.close()
    }
  }

  private async readAt(path: string, absolute: string, options: FileReadOptions | undefined, held: FileHandle | undefined, verified?: Buffer): Promise<FileContents> {
    const info = held ? await held.stat() : await stat(absolute)
    if (info.isDirectory()) throw new Error(`${path} is a directory`)
    const prefixFile = held ?? await open(absolute, "r")
    const prefix = verified?.subarray(0, 4096) ?? Buffer.alloc(Math.min(info.size, 4096))
    try {
      if (!verified) await prefixFile.read(prefix, 0, prefix.length, 0)
    } finally {
      if (!held) await prefixFile.close()
    }
    const mimeType = await fileContentType(options?.confined === "transcript" ? absolute : path, prefix)
    const media = mediaForContentType(mimeType)
    const page = mimeType === "text/html"
    if (options?.preview && !(media && media.media !== "spreadsheet") && !page && (options.confined === "transcript" || !(await this.inside(absolute, options.dataDir))))
      return { path, contents: "", size: info.size, binary: false, truncated: false, mimeType, withheld: "It's outside this Thread's folders, so it isn't previewed. Open it to read it." }
    const identity = fileIdentity(info)
    const diagnostic = diagnosticFormat(path)
    if (diagnostic)
      return {
        path,
        diagnostic,
        contents: prefix.toString("utf8"),
        size: info.size,
        binary: false,
        truncated: info.size > prefix.length,
        mimeType: "application/json",
        previewUrl: filePreviewUrl(absolute, identity),
      }
    if (media || officeFormat(path, mimeType) || prefix.includes(0)) {
      const previewUrl = filePreviewUrl(absolute, identity)
      const visual = media?.media === "image" || media?.media === "video"
      const size = visual ? await this.dimensions(absolute, prefix, info.size, mimeType, held) : undefined
      const large = size && Math.max(size.width, size.height) > THUMBNAIL_ABOVE && mimeType !== "image/svg+xml" && mimeType !== "image/gif"
      return {
        path,
        contents: "",
        size: info.size,
        binary: true,
        truncated: false,
        media: media?.media,
        mimeType,
        previewUrl,
        ...size,
        // Without a poster a viewer draws the video's own frame.
        ...(media?.media === "video" && (await videoPosters()) && { posterUrl: `${previewUrl}?rendition=poster` }),
        ...(media?.media === "image" && large && { thumbnailUrl: `${previewUrl}?rendition=thumbnail` }),
      }
    }

    const handle = held ?? await open(absolute, "r")
    try {
      const length = Math.min(info.size, FILE_VIEW_LIMIT)
      const buffer = verified?.subarray(0, length) ?? Buffer.alloc(length)
      if (!verified) await handle.read(buffer, 0, length, 0)
      // A NUL byte in the first few KB is the same heuristic git uses, and it
      // is right far more often than sniffing extensions.
      if (buffer.subarray(0, 8000).includes(0)) {
        return {
          path,
          contents: "",
          size: info.size,
          binary: true,
          truncated: false,
          mimeType,
          previewUrl: filePreviewUrl(absolute, identity),
        }
      }
      const contents = buffer.toString("utf8")
      const preview = this.previews.of(path)
      const artifactPreview: FileContents["artifactPreview"] = preview
        ? info.size > FILE_VIEW_LIMIT
          ? {
              kind: "unavailable",
              name: preview.name,
              reason: "This file exceeds the preview size limit",
            }
          : await this.previews.document(preview, contents).then(
              (html) => ({ kind: "html" as const, name: preview.name, html }),
              () => ({
                kind: "unavailable" as const,
                name: preview.name,
                reason:
                  "This artifact uses content or components the preview cannot render. Its source is available.",
              })
            )
        : undefined
      return {
        path,
        contents,
        size: info.size,
        binary: false,
        truncated: info.size > FILE_VIEW_LIMIT,
        artifactPreview,
        // A retained gallery page has a dedicated folder of assets. A verified prompt attachment shares
        // storage with other conversations and may grant only its own bytes.
        ...(page && { mimeType, previewUrl: filePreviewUrl(absolute, identity, options?.confined === "transcript"
          ? { folder: !verified } : { folder: true, root: await this.rootOf(absolute, options?.dataDir) }) }),
      }
    } finally {
      if (!held) await handle.close()
    }
  }

  /** Whether `absolute` sits in the folders this conversation works in: its checkout, its folder, or its Thread's data folder. */
  private async inside(absolute: string, dataDir?: ConversationDataDir): Promise<boolean> {
    return (await this.rootOf(absolute, dataDir)) !== undefined
  }

  /** Which of the folders this conversation works in holds `absolute`, as its real path: the widest, its checkout first. */
  private async rootOf(absolute: string, dataDir?: ConversationDataDir): Promise<string | undefined> {
    const roots = [await this.git.root().catch(() => null), this.cwdValue, await dataDir?.()].flat()
    const real = await realpath(absolute).catch(() => absolute)
    for (const root of roots) {
      if (!root) continue
      const folder = await realpath(resolve(root)).catch(() => resolve(root))
      if (real === folder || real.startsWith(folder + sep)) return folder
    }
    return undefined
  }

  private async dimensions(absolute: string, prefix: Buffer, size: number, mimeType: string | undefined, held?: FileHandle) {
    const file = held ?? await open(absolute, "r")
    try {
      return await mediaDimensions(file, prefix, size, mimeType)
    } finally {
      if (!held) await file.close()
    }
  }

  /**
   * The file a request names.
   *
   * The path is tried against the workspace root first. When that misses, a
   * relative request is treated as a *name* and matched by suffix against the
   * tracked file list, because that is what it usually is: an answer writes
   * `use-row-flip.ts` in prose, the transcript turns any inline code that
   * looks like a filename into a link (`inlineFileTarget`), and the file is
   * three directories down. Resolving the name against the root produced
   * `ENOENT … '/Users/you/project/use-row-flip.ts'` — a path the reader never
   * typed, about a file that does exist.
   *
   * One match is the answer. Several or none is a sentence naming what was
   * looked for, never a stat error. Absolute requests are taken literally:
   * `/tmp/report.md` means that file or nothing.
   */
  private async locate(
    requested: string,
    options?: FileReadOptions
  ): Promise<{ absolute: string; path: string }> {
    const relativeTo = options?.relativeTo
    const absolute = relativeTo === "cwd" && !isAbsolute(requested) && !requested.startsWith("~/")
      ? await realpath(resolve(this.cwdValue, requested)).catch(() => resolve(this.cwdValue, requested))
      : await this.resolvePath(requested)
    const found = await stat(absolute).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT" || error.code === "ENOTDIR") return false
        throw error
      }
    )
    if (found) return { absolute, path: requested }
    if (isAbsolute(requested) || requested.startsWith("~/") ||
      (relativeTo === "cwd" && (requested.startsWith("./") || requested.startsWith("../"))))
      throw new MissingWorkspaceFile(`No file at ${requested}`)
    // Agents also write into MAKO_THREAD_DATA_DIR and cite its relative path.
    // The owner's exact artifact root, then its unchanged app/legacy root, precede the project suffix index;
    // never walk data folders or let a relative traversal select another owner.
    const dataDirs = [await options?.dataDir?.()].flat()
    for (const dataDir of dataDirs) {
      if (!dataDir) continue
      const root = resolve(dataDir)
      const candidate = resolve(root, requested)
      if (candidate.startsWith(`${root}${sep}`)) {
        const present = await stat(candidate).then(() => true, (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT" || error.code === "ENOTDIR") return false
          throw error
        })
        if (present) return { absolute: candidate, path: candidate }
      }
    }
    const matches = await this.matchByName(requested)
    const only = matches[0]
    if (only && matches.length === 1)
      return { absolute: await this.resolvePath(only), path: only }
    if (matches.length === 0)
      throw new MissingWorkspaceFile(`No file named ${requested} in this project`)
    const shown = matches.slice(0, 4).join(", ")
    throw new Error(
      `${matches.length} files are named ${requested} — ${shown}${matches.length > 4 ? ", and more" : ""}. Open it by its full path.`
    )
  }

  /** Tracked files whose path is, or ends with, the requested name. */
  private async matchByName(requested: string): Promise<string[]> {
    const wanted = requested.replaceAll("\\", "/").replace(/^\.\//, "")
    if (!wanted || wanted.startsWith("../")) return []
    const files = await this.list().catch(() => [])
    const suffix = `/${wanted}`
    return files
      .map((file) => file.path)
      .filter((path) => path === wanted || path.endsWith(suffix))
  }

  /**
   * Absolute path for a workspace-relative or absolute one, for read/open.
   *
   * Relative paths resolve against the git root (or the cwd); absolute paths
   * are taken as given. There is deliberately no containment check: an agent
   * writes reports to `/tmp`, scripts to `~/bin` and screenshots to the
   * Desktop, then links them from its answer, and every caller here is the
   * user's own desk reading the user's own files. Refusing those opens once
   * meant a linked file the agent had just created could not be viewed.
   */
  async resolvePath(path: string): Promise<string> {
    if (isAbsolute(path) || path.startsWith("~/")) {
      const absolute = path.startsWith("~/") ? resolve(homedir(), path.slice(2)) : resolve(path)
      return realpath(absolute).catch(() => absolute)
    }
    const lexicalRoot = resolve((await this.git.root()) ?? this.cwdValue)
    const root = await realpath(lexicalRoot).catch(() => lexicalRoot)
    const lexical = path.startsWith("~/")
      ? resolve(homedir(), path.slice(2))
      : resolve(root, path)
    return realpath(lexical).catch(() => lexical)
  }
}

/**
 * Reads files a conversation names, sharing short-lived readers across reply cards without sharing mutable
 * active-workspace state, and keeps the indexes a window browses a conversation's folder through (another device's
 * Files view), each with a watch of its folder while it's looked at.
 */
export class ConversationFiles {
  private readonly git: Git
  private readonly previews: ArtifactPreviews
  private readonly watch: FolderIndexOptions["watch"]
  /** Readers by folder, each with its reads in flight and, once none is, the timer that lets it go. */
  private readonly held = new Map<string, { files: WorkspaceFiles; reading: number; idle?: ReturnType<typeof setTimeout> }>()
  private readonly indexes = new Map<string, { index: FolderIndex; idle: ReturnType<typeof setTimeout> }>()
  private readonly gits = new Map<string, { kept: KeptGit; idle: ReturnType<typeof setTimeout> }>()
  private readonly gitDirs: GitDirWatcher | undefined

  /** `gitDirs`: how a kept repository hears its index and HEAD when its Git folder is outside the folder (a linked worktree). */
  constructor(git: Git, previews: ArtifactPreviews, watch?: FolderIndexOptions["watch"], gitDirs?: GitDirWatcher) {
    this.git = git
    this.previews = previews
    // A folder's index and its kept Git hear it through one watch.
    this.watch = watch && sharedWatches(watch)
    this.gitDirs = gitDirs
  }

  /** How many folders' readers are held now. */
  get readers(): number {
    return this.held.size
  }

  /** A confined workspace read accepts the Thread's roots. A transcript read accepts only retained copies and verified outputs. */
  read(cwd: string, path: string, dataDir?: ConversationDataDir, purpose?: FileReadPurpose, confined: boolean | "transcript" = false, kept?: KeptFile, generated?: GeneratedFile): Promise<FileContents> {
    const key = resolve(cwd)
    const held = this.held.get(key) ?? { files: new WorkspaceFiles(key, new WorkspaceGit(this.git, key), this.previews), reading: 0 }
    clearTimeout(held.idle)
    held.reading += 1
    this.held.delete(key)
    this.held.set(key, held)
    if (this.held.size > 8) {
      const oldest = this.held.keys().next().value
      if (oldest !== undefined) this.dropReader(oldest)
    }
    return held.files.read(path, { relativeTo: "cwd", dataDir, preview: purpose === "preview", confined, kept, generated }).finally(() => {
      held.reading -= 1
      // Let go on a timer, not by the next read: a name found by its suffix lists the whole folder, and the last
      // readers held 2.6 MB each of a large repository's index for as long as no other read came.
      if (held.reading > 0 || this.held.get(key) !== held) return
      held.idle = setTimeout(() => this.dropReader(key), READER_KEPT_MS)
      held.idle.unref()
    })
  }

  /**
   * Keeps the repositories in a conversation's folder watched until nobody has read them for `INDEX_KEPT_MS`, so the
   * status another device's Changes and Files ask for again is reread only where something changed (`KeptGit`).
   * Call it only once the reader's access is checked: a watch is held for whoever asks.
   */
  keepGit(cwd: string): void {
    const watch = this.watch
    if (!watch) return
    const key = resolve(cwd)
    const held = this.gits.get(key)
    if (held) clearTimeout(held.idle)
    const kept = held && !held.kept.closed ? held.kept : KeptGit.start(this.git, key, watch, this.gitDirs)
    this.gits.delete(key)
    if (!kept) return
    void kept.refresh()
    const idle = setTimeout(() => this.dropGit(key), INDEX_KEPT_MS)
    idle.unref()
    this.gits.set(key, { kept, idle })
    if (this.gits.size > INDEXES_KEPT) {
      const oldest = this.gits.keys().next().value
      if (oldest !== undefined) this.dropGit(oldest)
    }
  }

  /** The roots kept current for a folder, empty when it isn't kept. */
  keptRoots(cwd: string): string[] {
    return this.gits.get(resolve(cwd))?.kept.roots() ?? []
  }

  /** The index of a conversation's folder, kept and watched until nobody has looked at it for `INDEX_KEPT_MS`. */
  index(cwd: string): FolderIndex {
    const key = resolve(cwd)
    // The index marks changed rows from Git's status of the folder, at most every 1.5 s while it's read.
    this.keepGit(key)
    const kept = this.indexes.get(key)
    if (kept) clearTimeout(kept.idle)
    const workspaceGit = new WorkspaceGit(this.git, key)
    const index = kept?.index ?? new FolderIndex({ folder: key, git: this.git, changed: () => workspaceGit.status(), watch: this.watch })
    const idle = setTimeout(() => this.dropIndex(key), INDEX_KEPT_MS)
    idle.unref()
    this.indexes.delete(key)
    this.indexes.set(key, { index, idle })
    if (this.indexes.size > INDEXES_KEPT) {
      const oldest = this.indexes.keys().next().value
      if (oldest !== undefined) this.dropIndex(oldest)
    }
    return index
  }

  /** Every kept index and its watch, for a host that is stopping. */
  close(): void {
    for (const key of this.indexes.keys()) this.dropIndex(key)
    for (const key of this.gits.keys()) this.dropGit(key)
    for (const key of this.held.keys()) this.dropReader(key)
  }

  private dropReader(key: string): void {
    const held = this.held.get(key)
    if (!held) return
    clearTimeout(held.idle)
    held.files.index.close()
    this.held.delete(key)
  }

  private dropGit(key: string): void {
    const held = this.gits.get(key)
    if (!held) return
    clearTimeout(held.idle)
    held.kept.close()
    this.gits.delete(key)
  }

  private dropIndex(key: string): void {
    const kept = this.indexes.get(key)
    if (!kept) return
    clearTimeout(kept.idle)
    kept.index.close()
    this.indexes.delete(key)
  }
}

export async function readText(path: string): Promise<string | null> {
  try {
    const contents = await readFile(path)
    if (contents.includes(0)) return null
    return contents.toString("utf8")
  } catch {
    return null
  }
}
