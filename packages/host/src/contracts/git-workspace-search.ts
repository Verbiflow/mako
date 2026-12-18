import type { ChatRole } from "./conversation-session.js"

/** A rename reads as a deletion and an addition. */
export type GitFileStatus =
  "added" | "modified" | "deleted" | "untracked" | "conflicted"

/** Cheap per-file entry. Contents are fetched on demand via `git:diff`. */
export interface GitFile {
  path: string
  status: GitFileStatus
  insertions: number | null
  deletions: number | null
  binary: boolean
  staged: boolean
}

export type GitCommitFile = Pick<GitFile, "path" | "status" | "insertions" | "deletions" | "binary">

export interface GitPushInput {
  cwd: string
  branch: string
}

export type GitRemoteAction = "fetch" | "pull" | "merge" | "merge_autostash" | "continue" | "abort"
export interface GitRemoteInput extends GitPushInput {
  head?: string
  action: GitRemoteAction
}
export interface GitRemoteResult {
  status: GitStatus
  problem?: { kind: "incoming" | "conflicts" | "dirty" | "untracked" | "failed"; message: string; detail?: string }
}

export interface GitRepositorySummary {
  label: string
  root: string
  branch?: string
  changes?: number
  unavailable?: boolean
}

export interface GitStatus {
  repositories?: GitRepositorySummary[]
  discoveryLimited?: boolean
  cwd: string
  root?: string
  branch?: string
  /** HEAD's commit, so a commit can be noticed without a watcher of its own. */
  head?: string
  upstream?: string
  ahead: number
  behind: number
  files: GitFile[]
  /** True when a merge, rebase, or cherry-pick is in progress. */
  operation?: string
}

export interface GitCommitEntry {
  hash: string
  shortHash: string
  subject: string
  author: string
  /** ISO timestamp. */
  date: string
  /** Files touched, for the summary line. */
  files: number | null
  insertions: number | null
  deletions: number | null
}

export type GitDiffPreview =
  /** `url`: a pull request's file on GitHub, which opens there rather than in an editor. */
  | { kind: "patch"; contents: string; limited: boolean; url?: string }
  | { kind: "unavailable"; reason: string }

/** One side of a binary file: its size, and an image as a data URL when it is small enough to show. */
export interface GitBinarySide {
  bytes: number
  image?: string
}

export type GitDiff = { path: string } & (
  /** For a binary file, `before` and `after` are null where it doesn't exist and absent where nothing was read. */
  | { binary: boolean; oldFile: { name: string; contents: string } | null; newFile: { name: string; contents: string } | null; preview?: never; before?: GitBinarySide | null; after?: GitBinarySide | null }
  | { binary: false; oldFile: null; newFile: null; preview: GitDiffPreview; before?: never; after?: never }
)

/** One workspace file, for the composer's `@` picker. */
export interface WorkspaceFile {
  /** Path relative to the git root (or cwd when not a repo). */
  path: string
  /** True when the file also appears in the working diff. */
  changed?: boolean
}

/* ------------------------------------------------------------------ */
/* github                                                              */
/* ------------------------------------------------------------------ */

/**
 * GitHub setup and any transient lookup refusal. A rate limit does not establish
 * that the login or repository is missing; callers say that reason first.
 */
export interface GitHubStatus {
  installed: boolean
  authenticated: boolean
  login?: string
  /** GitHub's numeric ID for `login`, which outlives a renamed login; a Mako account compares its own with it. */
  userId?: string
  /** `owner/name`, when this folder has a GitHub remote. */
  repo?: string
  defaultBranch?: string
  /** A failed lookup is not evidence that the remote or sign-in is missing. Epoch milliseconds, shared with the host's cooldown. */
  limited?: { until: number }
  /**
   * `gh` is signed in but couldn't read its token: it keeps it in the login Keychain, which is locked, and asked GitHub
   * with none. Not a missing sign-in, and not a rate limit: unlocking fixes it, and Mako asks again by `until`.
   */
  locked?: { until: number }
  /** Repository metadata is temporarily unavailable; the known login still works for unrelated integrations. */
  repoLookup?: { state: "failed"; until: number }
  /**
   * Read on a cloud machine, which reaches GitHub with the account's access (Mako's GitHub App, or the person's own
   * sign-in for cloud pull requests), never a `gh` login of its own: what's missing is fixed from the desk.
   */
  cloud?: true
}

export interface CheckSummary {
  name: string
  /**
   * A run GitHub cancelled because another run of the same check replaced it (a push twice, a retarget) is never read;
   * one cancelled that nothing replaced is `cancelled`, never `failed`.
   */
  state: "passed" | "failed" | "running" | "cancelled" | "unknown"
  /** A passed check GitHub skipped (its job's condition was false): it ran nothing. */
  skipped?: true
  url?: string
}

export interface ReviewSummary {
  login: string
  state: "approved" | "changes" | "commented"
}

export interface PullRequest {
  number: number
  title: string
  body: string
  state: "open" | "closed" | "merged"
  draft: boolean
  url: string
  head: string
  base: string
  additions: number
  deletions: number
  files: number
  mergeable: "clean" | "conflicting" | "unknown"
  reviewDecision: "approved" | "changes" | "required" | "none"
  author?: string
  updatedAt?: string
  checks: CheckSummary[]
  reviews: ReviewSummary[]
}

/* ------------------------------------------------------------------ */
/* search                                                              */
/* ------------------------------------------------------------------ */

export interface SearchOptions {
  /** Treat the query as a regular expression rather than literal text. */
  regex?: boolean
  caseSensitive?: boolean
  /** Whole-word matching, as `\bfoo\b` would. */
  wholeWord?: boolean
  /** Search past conversations too, not only the working tree. */
  threads?: boolean
  /** Reach every project, or only this one. Threads only; files are per-workspace. */
  scope?: "workspace" | "all"
}

export interface SearchLine {
  line: number
  text: string
}

export interface FileMatches {
  /** Workspace-relative. */
  path: string
  lines: SearchLine[]
  /** Matches beyond the ones listed, so the UI can say so rather than lie. */
  more: number
}

export interface ThreadMatches {
  /** The session file, which is what `openSession` takes. */
  path: string
  title: string
  cwd: string
  modified: string
  lines: Array<{ role: ChatRole; text: string }>
  more: number
}

export interface SearchResults {
  query: string
  files: FileMatches[]
  threads: ThreadMatches[]
  /** Total matching lines found, including any not returned. */
  total: number
  /** True when the sweep hit a ceiling — the result set is not the whole truth. */
  truncated: boolean
  /** How long it took, in milliseconds. */
  elapsed: number
  /** Set when the query itself was the problem, e.g. an invalid regex. */
  error?: string
}

export interface ExternalEditor {
  id: string
  label: string
  available: boolean
}

/**
 * Why a conversation reads a file. `preview`: for a preview the transcript
 * shows unasked; outside the Thread's folders only pictures, video, audio,
 * pages and PDFs are read, anything else comes back `withheld`.
 */
export type FileReadPurpose = "preview"

/** Small personal-device outputs fit in the existing file read. */
export const INLINE_OUTPUT_BYTES = 256 * 1024

export const NO_TRANSCRIPT_COPY = "This Thread has no saved copy of this file. Open the original on the computer running the Thread."
export const LINKED_EVIDENCE = "Open this linked file on the computer running the Thread."
export const MISSING_FILE = "This file was not found on the computer running the Thread."
export const OFFLINE_FILE = "This file isn’t saved here. Open it again when the other computer is online."

export function withheldFile(path: string, withheld: string): FileContents {
  return { path, contents: "", size: 0, binary: false, truncated: false, withheld }
}

/** One workspace file, opened for reading. */
export interface FileContents {
  /**
   * The file that was read, workspace-relative or absolute. Usually what was
   * asked for; when a request named a file without its directory
   * (`use-row-flip.ts`) it is the one tracked file that name resolves to, so
   * a reader, a refresh and an external editor all name the same thing.
   */
  path: string
  contents: string
  /** Exact output confirmed by the owner. A pathname alone never makes a file eligible for offline reading. */
  generatedSha256?: string
  /** A report in its parent needs both current journal grants, including when read from a copy. */
  reportedBy?: { thread: string; session: string; conversation: string }
  diagnostic?: import("./file-preview.js").DiagnosticFormat
  media?: "image" | "pdf" | "audio" | "video" | "spreadsheet"
  mimeType?: string
  /**
   * A signed URL the renderer loads the file by, for media, pages, PDFs and
   * other binaries. It names this version of the file and expires; a page's
   * also serves the styles, scripts and pictures beside it.
   */
  previewUrl?: string
  /** A smaller picture: a spreadsheet's first sheet, or a large image's grid-tile rendition. */
  thumbnailUrl?: string
  /** A video's poster frame, made on the host the first time it is asked for. */
  posterUrl?: string
  /** A picture's or video's size in pixels, as its header states it, so its box is reserved before it loads. */
  width?: number
  height?: number
  /** Why a preview read returned nothing: the file isn't one a transcript shows unasked. Open it to read it. */
  withheld?: string
  /** Sandboxed document from the harness's artifact preview, named as the harness names these files. */
  artifactPreview?:
    { kind: "html"; name: string; html: string } | { kind: "unavailable"; name: string; reason: string }
  /** Bytes on disk, not of `contents` — they differ when truncated. */
  size: number
  /** Not text. `contents` is empty; the viewer says so rather than rendering noise. */
  binary: boolean
  /** Only the head was read, because the whole file is too large to render. */
  truncated: boolean
}

/**
 * How much of a file with no path the window stages per call (`stageFilePart`), before base64. A multiple of three
 * bytes, so each piece's base64 ends without padding and the pieces' base64 joined is the file's.
 */
export const STAGED_PART_BYTES = 510 * 1024

/**
 * A file the agent cannot receive inline — a PDF, a video, an archive.
 * The host materializes it to disk and hands back a path, so engine-owned read
 * and shell tools can open it. That is what makes "attach anything" honest
 * rather than a silent drop.
 */
export interface StagedFile {
  path: string
  name: string
  size: number
}
