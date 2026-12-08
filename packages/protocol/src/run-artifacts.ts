import { z } from "zod"
import { ThreadIdSchema } from "./ids.js"

/**
 * What a turn produced, copied out of the place it ran into the account's durable storage, so a run's images and
 * files can be fetched after its machine pauses, is replaced or is gone, or its device sleeps. A machine's save keeps
 * only the files Git sees, each at most 8 MiB; what an agent leaves in `/tmp`, an ignored folder or a recording is
 * lost with its machine unless it's copied out here.
 *
 * At a turn's end its host collects, by one path for every harness: the media the turn's records name (screenshots a
 * browser or computer-use call returned, files a call showed, made or wrote, images the agent attached or embedded in
 * its answer), the files its Fin report names, and, for a Thread on a branch with commits of its own, a summary of
 * the branch's diff. Only for a Thread that keeps its artifacts: one an API run started, by default, or any Thread its
 * person turned it on for (`ArtifactKeep`).
 *
 * Each file goes up once by its SHA-256 (`HEAD` then `PUT`), the account keeping one copy however many Threads name
 * it, then the turn's manifest (`ArtifactManifest`), which the account takes for what it holds and answers with what
 * it still lacks. Past the caps (`ARTIFACT_FILE_MAX_BYTES`, `ARTIFACT_RUN_MAX_BYTES`, `ARTIFACT_RUN_MAX_FILES`) a file
 * isn't copied; it's named in the manifest's `skipped` with why, never dropped unsaid.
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

/** A file larger than this isn't copied: it's named as skipped. */
export const ARTIFACT_FILE_MAX_BYTES = 64 * 1024 * 1024
/** A Thread's artifacts, its own files counted once each, at most this many bytes; past it, a turn's are skipped. */
export const ARTIFACT_RUN_MAX_BYTES = 512 * 1024 * 1024
/** And at most this many files. */
export const ARTIFACT_RUN_MAX_FILES = 200
/** One turn's manifest names at most this many files, and at most this many skipped. */
export const ARTIFACT_MANIFEST_MAX = 64
/** A diff summary is at most this long: the stat whole, the patch cut where it passes. */
export const ARTIFACT_DIFF_MAX_BYTES = 1024 * 1024
/** How long a grant to read a Thread's artifacts lasts; one with less than half of it left is made again on a read. */
export const ARTIFACT_GRANT_MS = 60 * 60_000
/** The most skipped files the account keeps named per Thread: the newest. */
export const ARTIFACT_SKIPPED_KEPT = 64

/**
 * What a copied file is: an image a call returned or showed (`screenshot` when a browser or computer took it), a
 * recording or other video, audio, a page, a PDF, any other file a report names, a test run's output, and the summary
 * of a branch's diff.
 */
export const ArtifactKindSchema = z.enum(["screenshot", "image", "video", "audio", "page", "pdf", "file", "test-run", "diff"])
export type ArtifactKind = z.infer<typeof ArtifactKindSchema>

export const Sha256Schema = z.string().regex(/^[0-9a-f]{64}$/)
const MimeSchema = z.string().regex(/^[\w.+-]+\/[\w.+-]+$/).max(127)
const LabelSchema = z.string().min(1).max(200)
/** A turn, by the request it answered: what a run's events call its turn. */
const TurnSchema = z.string().min(1).max(200)

/** One file of a turn, as its host sends it: its bytes are sent first, by `sha256`. */
export const ArtifactEntrySchema = z.lazy(() => z.object({
  sha256: Sha256Schema,
  bytes: z.number().int().positive().max(ARTIFACT_FILE_MAX_BYTES),
  mime: MimeSchema,
  kind: ArtifactKindSchema,
  /** What it shows, in the agent's words (a `show` caption, a report's label), or its file's name. */
  label: LabelSchema,
}).strict())
export type ArtifactEntry = z.infer<typeof ArtifactEntrySchema>

/**
 * Why a file the turn made wasn't copied: past a cap, gone or unreadable by the time it was read, or its bytes refused
 * by the account.
 */
export const ArtifactSkipReasonSchema = z.enum(["file-cap", "run-cap", "count-cap", "unreadable", "refused"])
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
  missing: z.array(Sha256Schema).max(ARTIFACT_MANIFEST_MAX),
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
  bytes: z.number().int().positive(),
  sha256: Sha256Schema,
  turn: TurnSchema,
  /** The Fin that made it, by its Thread: absent for the run's own. */
  fin: ThreadIdSchema.optional(),
}
export const RunArtifactSchema = z.lazy(() => z.object({ ...artifactFields, url: z.url(), expires_at: z.iso.datetime() }).strict())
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

/**
 * What a run's event stream says as an artifact is kept (`artifact.added`): no URL, since an event is kept and read
 * again long after any grant ends; a reader asks the run (or the list) for a fresh one.
 */
export const ArtifactAddedSchema = z.lazy(() => z.object({
  type: z.literal("artifact.added"),
  artifact: z.object(artifactFields).strict(),
}).strict())
export type ArtifactAdded = z.infer<typeof ArtifactAddedSchema>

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

/** Whether `bytes` more in `files` more fit a Thread that uses `used` already. */
export function artifactsFit(used: ArtifactUse, bytes: number, files: number): boolean {
  return used.bytes + bytes <= ARTIFACT_RUN_MAX_BYTES && used.files + files <= ARTIFACT_RUN_MAX_FILES
}
