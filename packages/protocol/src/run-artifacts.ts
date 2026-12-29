import { z } from "zod"
import { ThreadIdSchema } from "./ids.js"

/**
 * What a turn produced, copied out of the place it ran into the account's durable storage, so a run's images and
 * files can be fetched after its machine pauses, is replaced or is gone, or its device sleeps. A machine's save keeps
 * only the files Git sees, each at most 8 MiB; what an agent leaves in `/tmp`, an ignored folder or a recording is
 * lost with its machine unless it's copied out here.
 *
 * At a turn's end its host collects, by one path for every harness, any file the turn produced, of any type: the media
 * the turn's records name (screenshots a browser or computer-use call returned, files a call showed, made or wrote,
 * images the agent attached or embedded in its answer), the files its Fin report names, the files its calls stated
 * they wrote, or its commands named, that the Thread's save won't carry (outside its repository, ignored, or untracked
 * and larger than a save takes), a folder of them as one artifact, and, for a Thread on a branch with commits of its
 * own, a summary of the branch's diff. Only for a Thread that keeps its artifacts: one an API run started, by default,
 * or any Thread its person turned it on for (`ArtifactKeep`). Each file's type is read from its first bytes and its
 * name (`kind`, `mime`), never taken from the agent's word.
 *
 * Each file goes up once by its SHA-256, the account keeping one copy however many Threads name it: whole (`HEAD`
 * then `PUT`) up to `ARTIFACT_PART_BYTES`, else in parts of that size (`ArtifactUpload`), which a host restarted or a
 * machine resumed carries on from the parts the account holds. Then the turn's manifest (`ArtifactManifest`), which
 * the account takes for what it holds and answers with what it still lacks. Past the caps (`ARTIFACT_FILE_MAX_BYTES`,
 * `ARTIFACT_RUN_MAX_BYTES`, `ARTIFACT_RUN_MAX_FILES`, `ARTIFACT_ACCOUNT_MAX_BYTES`) a file isn't copied; it's named in
 * the manifest's `skipped` with its size and why, never dropped unsaid.
 *
 * - A Fin's are kept by the host that runs it, as its own turns end, so a Fin whose machine pauses or is replaced keeps
 *   them; the account ties them to its lead's run (`ArtifactKeep.lead`).
 * - A cloud machine posts on its own credential, for its Thread alone: `machineArtifactsPath`, `machineArtifactBlobPath`.
 * - A device posts on its connection token, for a Thread it runs: `threadArtifactsPath`, `artifactBlobPath`.
 * - Any of the person's devices reads a Thread's artifacts (`ArtifactList`) and turns keeping on or off for it.
 *
 * Artifacts live as long as their Thread, deleted with it. They're read through grants on the user-content origin
 * that end `ARTIFACT_GRANT_MS` after they're made: reading the run or the list again gives fresh ones.
 */

/**
 * A file larger than this isn't copied: it's named as skipped. 4 GiB holds an hour's 1080p screen recording or a
 * large render, and goes up in 128 parts; past it, a file is a build or a dataset the run should publish elsewhere.
 */
export const ARTIFACT_FILE_MAX_BYTES = 4 * 1024 ** 3
/** A Thread's artifacts, its own files counted once each, at most this many bytes; past it, a turn's are skipped. */
export const ARTIFACT_RUN_MAX_BYTES = 10 * 1024 ** 3
/** And at most this many files, a folder's each counted. */
export const ARTIFACT_RUN_MAX_FILES = 1000
/** An account's artifacts, every object counted once, at most this many bytes: the plan's quota. */
export const ARTIFACT_ACCOUNT_MAX_BYTES = 100 * 1024 ** 3
/** A folder is at most this many files; past it, the rest are named as skipped. */
export const ARTIFACT_FOLDER_MAX_FILES = 500
/**
 * A file up to this size goes up whole; a larger one in parts of this size (the last smaller), each its own request,
 * well under a Worker's request limit, so no part is ever held whole in memory anywhere but in flight.
 */
export const ARTIFACT_PART_BYTES = 32 * 1024 * 1024
/** One turn's manifest names at most this many files, and at most this many skipped. */
export const ARTIFACT_MANIFEST_MAX = 64
/** A diff summary is at most this long: the stat whole, the patch cut where it passes. */
export const ARTIFACT_DIFF_MAX_BYTES = 1024 * 1024
/** How long a grant to read a Thread's artifacts lasts; one with less than half of it left is made again on a read. */
export const ARTIFACT_GRANT_MS = 60 * 60_000
/** The most skipped files the account keeps named per Thread: the newest. */
export const ARTIFACT_SKIPPED_KEPT = 64

/**
 * What a copied file is, broadly, read from its `mime`: a picture, a recording or render, sound, a document (PDF, page,
 * office file, text), an archive, data (tables, datasets, databases, a test run's output), a 3D model, code (source, a
 * notebook, a diff), or anything else (a binary). A folder is the kind its files share, else `other`.
 */
export const ARTIFACT_KINDS = ["image", "video", "audio", "document", "archive", "data", "model", "code", "other"] as const
export const ArtifactKindSchema = z.enum(ARTIFACT_KINDS)
export type ArtifactKind = z.infer<typeof ArtifactKindSchema>

/** Kinds hosts before 2026-12-08 sent, read as the broad ones. */
const LEGACY_KINDS = { screenshot: "image", page: "document", pdf: "document", file: "other", "test-run": "data", diff: "code" } as const satisfies Record<string, ArtifactKind>
const SentKindSchema = z.lazy(() => z.union([ArtifactKindSchema, z.enum(["screenshot", "page", "pdf", "file", "test-run", "diff"]).transform((kind): ArtifactKind => LEGACY_KINDS[kind])]))

/** A folder's type: its files are listed (`ArtifactEntry.files`), each its own object. */
export const FOLDER_MIME = "inode/directory"

export const Sha256Schema = z.string().regex(/^[0-9a-f]{64}$/)
const MimeSchema = z.string().regex(/^[\w.+-]+\/[\w.+-]+$/).max(127)
const LabelSchema = z.string().min(1).max(200)
/** A turn, by the request it answered: what a run's events call its turn. */
const TurnSchema = z.string().min(1).max(200)

const Crc32Schema = z.number().int().nonnegative().max(0xffffffff)
/** A folder's file's path in it: relative, `/`-separated, never climbing out. */
const FolderPathSchema = z.string().min(1).max(500).refine((path) => !path.startsWith("/") && !path.split("/").some((part) => part === ".." || part === "." || part === ""), "a relative path inside the folder")

/** One file of a folder, its bytes sent by `sha256` as any file's are. */
export const ArtifactFolderFileSchema = z.lazy(() => z.object({
  path: FolderPathSchema,
  sha256: Sha256Schema,
  bytes: z.number().int().nonnegative().max(ARTIFACT_FILE_MAX_BYTES),
  mime: MimeSchema,
  /** Its CRC-32, as a zip of the folder names it, so the zip streams without reading any file twice. */
  crc32: Crc32Schema,
}).strict())
export type ArtifactFolderFile = z.infer<typeof ArtifactFolderFileSchema>

/**
 * A folder's listing as its SHA-256 is taken: its files by path, each its path, hash, length, type and CRC-32, as
 * compact JSON. The same files are the same folder, wherever and whenever they were made.
 */
export function folderListing(files: readonly ArtifactFolderFile[]): string {
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return JSON.stringify(sorted.map((file) => [file.path, file.sha256, file.bytes, file.mime, file.crc32]))
}

/** A small picture of a file: a video's poster frame, a PDF's first page. Its bytes are sent as any file's are. */
export const ArtifactPreviewSchema = z.lazy(() => z.object({ sha256: Sha256Schema, bytes: z.number().int().positive().max(ARTIFACT_PART_BYTES), mime: z.enum(["image/jpeg", "image/png", "image/webp"]) }).strict())
export type ArtifactPreview = z.infer<typeof ArtifactPreviewSchema>

/**
 * One artifact of a turn, as its host sends it: its bytes are sent first, by `sha256`. A folder (`mime` is
 * `FOLDER_MIME`) lists its files, whose bytes are each sent; its `sha256` is its listing's, its `bytes` its files'.
 */
export const ArtifactEntrySchema = z.lazy(() => z.object({
  sha256: Sha256Schema,
  bytes: z.number().int().nonnegative().max(ARTIFACT_RUN_MAX_BYTES),
  mime: MimeSchema,
  kind: SentKindSchema,
  /** What it shows, in the agent's words (a `show` caption, a report's label), or its file's or folder's name. */
  label: LabelSchema,
  crc32: Crc32Schema.optional(),
  files: z.array(ArtifactFolderFileSchema).min(1).max(ARTIFACT_FOLDER_MAX_FILES).optional(),
  preview: ArtifactPreviewSchema.optional(),
}).strict().refine((entry) => (entry.mime === FOLDER_MIME) === (entry.files !== undefined), "a folder lists its files, and only a folder does")
  .refine((entry) => entry.files !== undefined || entry.bytes <= ARTIFACT_FILE_MAX_BYTES, "a file is at most ARTIFACT_FILE_MAX_BYTES"))
export type ArtifactEntry = z.infer<typeof ArtifactEntrySchema>

/**
 * Why a file the turn made wasn't copied: past a cap, gone or unreadable by the time it was read, or its bytes refused
 * by the account.
 */
export const ArtifactSkipReasonSchema = z.enum(["file-cap", "run-cap", "count-cap", "account-cap", "folder-cap", "unreadable", "refused"])
export type ArtifactSkipReason = z.infer<typeof ArtifactSkipReasonSchema>

const skipFields = {
  label: LabelSchema,
  bytes: z.number().int().nonnegative().optional(),
  why: ArtifactSkipReasonSchema,
}

/** A file the turn made that wasn't copied, by its label, with its size when known. */
export const ArtifactSkipSchema = z.lazy(() => z.object(skipFields).strict())
export type ArtifactSkip = z.infer<typeof ArtifactSkipSchema>

/** A turn's manifest: what it produced and what it couldn't copy. Sent again, it's the same. */
export const ArtifactManifestSchema = z.lazy(() => z.object({
  version: z.literal(1),
  thread: ThreadIdSchema,
  conversation: z.string().min(1).max(200),
  turn: TurnSchema,
  entries: z.array(ArtifactEntrySchema).max(ARTIFACT_MANIFEST_MAX),
  skipped: z.array(ArtifactSkipSchema).max(ARTIFACT_MANIFEST_MAX),
}).strict())
export type ArtifactManifest = z.infer<typeof ArtifactManifestSchema>

/** How much of the caps a Thread's artifacts use. */
export const ArtifactUseSchema = z.lazy(() => z.object({ bytes: z.number().int().nonnegative(), files: z.number().int().nonnegative() }).strict())
export type ArtifactUse = z.infer<typeof ArtifactUseSchema>

/**
 * Whether a Thread keeps its artifacts, and what it holds so far: `GET` of its path. `by`: who turned it on, an API
 * run's start, its person, or its lead (`lead`: a Fin of a Thread that keeps them, which its host names as it asks,
 * `?parent=`); absent when off. A Fin's artifacts are its own, kept as its turns end on the host that runs it,
 * wherever that is, and its lead's run lists them marked with the Fin's Thread (`RunArtifact.fin`).
 */
export const ArtifactKeepSchema = z.lazy(() => z.object({
  /**
   * The Thread as the account names it, which its manifests name. A cloud machine's own Thread is the account's, whose
   * ID its host doesn't know, so it asks without one and learns it here. Absent from an account before it said so.
   */
  thread: ThreadIdSchema.optional(),
  keep: z.boolean(),
  by: z.enum(["api", "person", "lead"]).optional(),
  /** The Thread whose run this Fin's artifacts belong to: the top of its tree. */
  lead: ThreadIdSchema.optional(),
  used: ArtifactUseSchema,
  /** Bytes the account has room for, past what it holds (`ARTIFACT_ACCOUNT_MAX_BYTES` or its plan's): more is skipped. */
  left: z.number().int().nonnegative().optional(),
}).strict())
export type ArtifactKeep = z.infer<typeof ArtifactKeepSchema>

/**
 * The account's answer to a manifest: the files it now keeps for the Thread, by their IDs; those whose bytes it doesn't
 * hold (`missing`: sent again after them); and those past the caps, named as skipped. A Thread that doesn't keep its
 * artifacts answers `keep: false` and takes nothing.
 */
export const ArtifactRecordAnswerSchema = z.lazy(() => z.object({
  keep: z.boolean(),
  kept: z.array(z.object({ id: z.string(), sha256: Sha256Schema }).strict()).max(ARTIFACT_MANIFEST_MAX),
  /** Bytes it lacks, a folder's files' among them. */
  missing: z.array(Sha256Schema).max(ARTIFACT_MANIFEST_MAX + ARTIFACT_FOLDER_MAX_FILES * 4),
  skipped: z.array(ArtifactSkipSchema).max(ARTIFACT_MANIFEST_MAX * 2),
  used: ArtifactUseSchema,
}).strict())
export type ArtifactRecordAnswer = z.infer<typeof ArtifactRecordAnswerSchema>

/** An artifact's ID in its Thread: its content's, so the same file made twice is one artifact. */
export function artifactId(sha256: string): string {
  return `art_${sha256.slice(0, 24)}`
}

/**
 * An artifact as a run's result and its readers see it: `url` reads its durable copy until `expires_at` (ISO 8601).
 * `turn`: the turn that first made it, in its own Thread (a Fin's turn for a Fin's).
 */
const artifactFields = {
  id: z.string(),
  kind: ArtifactKindSchema,
  label: LabelSchema,
  mime: MimeSchema,
  bytes: z.number().int().nonnegative(),
  sha256: Sha256Schema,
  turn: TurnSchema,
  /** The Fin that made it, by its Thread: absent for the run's own. */
  fin: ThreadIdSchema.optional(),
}
/**
 * `url`: the file itself, or for a folder a zip of it, streamed as it's read. `preview_url`: its poster or first page,
 * when its host made one. A folder's `files` are each read alone at their own `url`.
 */
export const RunArtifactSchema = z.lazy(() => z.object({
  ...artifactFields,
  url: z.url(),
  expires_at: z.iso.datetime(),
  preview_url: z.url().optional(),
  files: z.array(z.object({ path: FolderPathSchema, mime: MimeSchema, bytes: z.number().int().nonnegative(), sha256: Sha256Schema, url: z.url() }).strict()).max(ARTIFACT_FOLDER_MAX_FILES).optional(),
}).strict())
export type RunArtifact = z.infer<typeof RunArtifactSchema>

/** A file named as skipped, with the turn that made it. */
export const SkippedArtifactSchema = z.lazy(() => z.object({ ...skipFields, turn: TurnSchema }).strict())
export type SkippedArtifact = z.infer<typeof SkippedArtifactSchema>

/** `GET` of a Thread's artifacts by its person: each with a fresh URL, what was skipped, and whether it keeps them. */
export const ArtifactListSchema = z.lazy(() => z.object({
  keep: ArtifactKeepSchema,
  artifacts: z.array(RunArtifactSchema).max(ARTIFACT_RUN_MAX_FILES),
  skipped: z.array(SkippedArtifactSchema).max(ARTIFACT_SKIPPED_KEPT),
}).strict())
export type ArtifactList = z.infer<typeof ArtifactListSchema>

/** `PUT` of whether a Thread keeps its artifacts, by its person. */
export const ArtifactKeepRequestSchema = z.lazy(() => z.object({ keep: z.boolean() }).strict())

/** A cloud machine's: `GET` whether its Thread keeps artifacts (`ArtifactKeep`), `POST` a turn's manifest. */
export function machineArtifactsPath(machine: string): string {
  return `/v1/machines/${encodeURIComponent(machine)}/artifacts`
}

/**
 * Whether a Thread keeps its artifacts, asked by the host that runs it, naming the Thread that started it if it's a Fin.
 * A cloud machine names neither for its own Thread, nor a Fin's lead when that's its own Thread: the account reads
 * that one from the machine's credential.
 */
export function artifactKeepQuery(thread: string | undefined, parent: string | undefined): string {
  const query = new URLSearchParams()
  if (thread) query.set("thread", thread)
  if (parent) query.set("parent", parent)
  const text = query.toString()
  return text ? `?${text}` : ""
}

/** A cloud machine's `HEAD` and `PUT` of one file's bytes, by their SHA-256. */
export function machineArtifactBlobPath(machine: string, sha256: string): string {
  return `${machineArtifactsPath(machine)}/blobs/${sha256}`
}

/**
 * A Thread's artifacts, on a connection token: `GET` the list (`ArtifactList`), `POST` a turn's manifest (by the device
 * that runs it), and, at `/keep`, `GET` or `PUT` whether it keeps them.
 */
export function threadArtifactsPath(thread: string): string {
  return `/v1/threads/${encodeURIComponent(thread)}/artifacts`
}

/** A device's `HEAD` and `PUT` of one file's bytes, by their SHA-256. */
export function artifactBlobPath(sha256: string): string {
  return `/v1/artifacts/blobs/${sha256}`
}

/**
 * A file's upload in parts, under its blob's path (a machine's or a device's): `POST` starts it, or finds the one under
 * way, and says which parts the account holds (`ArtifactUpload`); `PUT /<upload>/<part>` sends one part (numbered from
 * 1, `ARTIFACT_PART_BYTES` each, the last smaller) with its SHA-256 in `ARTIFACT_PART_SHA256_HEADER`; `POST /<upload>`
 * completes it once every part is held.
 */
export function artifactUploadPath(blobPath: string): string {
  return `${blobPath}/uploads`
}

export function artifactPartPath(blobPath: string, upload: string, part: number): string {
  return `${artifactUploadPath(blobPath)}/${encodeURIComponent(upload)}/${part}`
}

/** The header a part's SHA-256 travels in: the account keeps a part only if its bytes are the ones it names. */
export const ARTIFACT_PART_SHA256_HEADER = "x-mako-part-sha256"

/** `POST` starting an upload in parts: the whole file's length. */
export const ArtifactUploadStartSchema = z.lazy(() => z.object({ bytes: z.number().int().positive().max(ARTIFACT_FILE_MAX_BYTES) }).strict())
export type ArtifactUploadStart = z.infer<typeof ArtifactUploadStartSchema>

/** An upload in parts as the account holds it: the parts it has, by number. */
export const ArtifactUploadSchema = z.lazy(() => z.object({
  upload: z.string().min(1).max(1024),
  part_bytes: z.number().int().positive(),
  parts: z.array(z.number().int().positive()).max(10_000),
}).strict())
export type ArtifactUpload = z.infer<typeof ArtifactUploadSchema>

/** How many parts a file of `bytes` goes up in. */
export function artifactParts(bytes: number): number {
  return Math.max(1, Math.ceil(bytes / ARTIFACT_PART_BYTES))
}

/** Whether `bytes` more in `files` more fit a Thread that uses `used` already. */
export function artifactsFit(used: ArtifactUse, bytes: number, files: number): boolean {
  return used.bytes + bytes <= ARTIFACT_RUN_MAX_BYTES && used.files + files <= ARTIFACT_RUN_MAX_FILES
}

/** Private, device-authenticated revisions. Only the blob pool is shared with Thread artifacts. */
export const OUTPUTS_PATH = "/v1/artifacts/outputs"
export const OUTPUT_MAX_BYTES = 4 * 1024 ** 2
export const OUTPUT_HISTORY = 100
export const OutputSeriesSchema = z.string().regex(/^[a-f0-9]{64}$/)
export const OutputSelectionSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  file: z.string().max(120).regex(/^[a-z0-9](?:[a-z0-9._-]*[a-z0-9_-])?$/i)
    .refine(file => !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(file)),
})
export const OutputWriteSchema = OutputSelectionSchema.extend({
  series: OutputSeriesSchema,
  occurrence: z.string().min(1).max(200),
  at: z.number().int().nonnegative(),
  sha256: OutputSeriesSchema,
  bytes: z.number().int().positive().max(OUTPUT_MAX_BYTES),
})
export const OutputRevisionSchema = OutputWriteSchema.extend({ revision: z.number().int().positive() })
export const OutputReceiptSchema = z.lazy(() => z.discriminatedUnion("state", [
  OutputRevisionSchema.extend({ state: z.literal("kept") }),
  z.strictObject({ state: z.literal("error"), why: z.enum(["account-cap", "conflict", "expired", "missing"]) }),
]))
export type OutputWrite = z.infer<typeof OutputWriteSchema>
export type OutputRevision = z.infer<typeof OutputRevisionSchema>
export type OutputReceipt = z.infer<typeof OutputReceiptSchema>
