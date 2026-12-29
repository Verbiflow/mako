import { z } from "zod"
import { ContinueRepositorySchema, type ContinueCheckpoint } from "./continue-rows.js"
import { QuietProjectFromSchema, QuietProjectSchema, QuietRepositorySchema, QuietSessionSchema, QUIET_OTHERS_MAX } from "./handoff.js"
import { ThreadIdSchema } from "./ids.js"
import { MoveCheckpointSchema, MoveLeftSchema } from "./moves.js"

/**
 * A device's cloud checkpoint of one of its Threads: the Thread's checkout as a move checkpoint (`MoveCheckpoint`, a
 * Git bundle of what isn't pushed: unpushed commits, the index, the files, untracked ones included and ignored ones
 * never), kept by the account so Continue in the cloud goes on from it while the device is off, rather than from the
 * branch as pushed.
 *
 * A device keeps one for each of its Threads whose checkout holds work the remote lacks (uncommitted changes, untracked
 * files Git doesn't ignore, unpushed commits), idle ones included, and drops it once that work is pushed or gone. The
 * bundle goes first, by its hash, to the device's own checkpoints (`deviceCheckpointBundlePath`), which the account
 * seals at rest and keeps apart from a move's; then this record (`deviceCheckpointPath`), which the account takes only
 * once it holds every bundle it names. The account keeps each Thread's newest `DEVICE_CHECKPOINTS_KEPT`, a newer one
 * replacing the oldest, and collects a bundle no record names a day after it went.
 *
 * A continue reads the newest. Its arrival lays the bundle over a clone of `repository` (the remote at the branch it
 * has; the remote's default when the Thread's branch isn't pushed, the unpushed commits riding in the bundle), and a
 * Thread in a project folder goes on on its own branch, made from its own changes (`project`, `others`). A turn that ran
 * as it was taken (`running`) goes on as a lost machine's does, uncertain.
 */

/** At most this many records kept per Thread: the newest, and the one before it. */
export const DEVICE_CHECKPOINTS_KEPT = 2
/** The largest bundle a device sends as a cloud checkpoint: past it, the Thread keeps its older one, said `too-large`. */
export const DEVICE_CHECKPOINT_MAX_BYTES = 64 * 1024 * 1024
/** An untracked file larger than this stays on the device, named in `left`. */
export const DEVICE_CHECKPOINT_FILE_MAX_BYTES = 8 * 1024 * 1024
/** A record no newer one replaced ends this long after it was taken. */
export const DEVICE_CHECKPOINT_KEPT_MS = 30 * 24 * 60 * 60_000
/** An account's cloud checkpoints, every bundle a record names counted once: past this, the longest idle Threads' go first. */
export const DEVICE_CHECKPOINT_ACCOUNT_BYTES = 2 * 1024 ** 3
/** A Thread worked in this recently never loses its checkpoint to the account's limit. */
export const DEVICE_CHECKPOINT_PROTECTED_MS = 7 * 24 * 60 * 60_000
/** At most this many paths named as left behind. */
export const DEVICE_CHECKPOINT_LEFT_MAX = 64

/** A turn that ran as the checkpoint was taken: its conversation and the request it answers. */
export const CheckpointTurnSchema = z.lazy(() => z.object({ conversation: z.uuid(), request: z.uuid() }).strict())
export type CheckpointTurn = z.infer<typeof CheckpointTurnSchema>

export const DeviceCheckpointSchema = z.lazy(() => z.object({
  version: z.literal(1),
  thread: ThreadIdSchema,
  /** When the checkout was read, by the device's clock: only ever shown, against when the device went quiet. */
  at: z.number().int().nonnegative(),
  /** The folder a machine makes the checkout at: the device's own, or where its `project` puts it when no machine can make that. */
  folder: z.string().min(1).max(4_096),
  /** The remote a machine clones and the branch, only one the remote has: absent, the remote's default branch. */
  repository: ContinueRepositorySchema,
  /** The first repository's checkout: the Thread's worktree whole, or a project-folder Thread's own changes. */
  checkpoint: MoveCheckpointSchema,
  /** A project folder's other repositories, each with its own changes (`QuietRepository`). */
  others: z.array(QuietRepositorySchema).max(QUIET_OTHERS_MAX).optional(),
  /**
   * A project-folder Thread: the worktree its own branch is made at on the machine, and the device folder it mirrors. Said
   * of any Thread whose folder no machine can make, too (`CLOUD_PLACE_LINK_VERSION`).
   */
  project: QuietProjectSchema.optional(),
  projectFrom: QuietProjectFromSchema.optional(),
  /** Each of its Sessions at the generation it held as the checkout was read, and where it opens on a machine that can't make its folder. */
  sessions: z.array(QuietSessionSchema).min(1).max(256),
  /** Turns running as it was taken, which a continue goes on with, uncertain. */
  running: z.array(CheckpointTurnSchema).max(64).optional(),
  /** How many files it changed and commits the remote lacks, for the words a continue says. */
  changed: z.number().int().nonnegative(),
  unpushed: z.number().int().nonnegative(),
  /** What stayed on the device, and why. */
  left: z.array(MoveLeftSchema).max(DEVICE_CHECKPOINT_LEFT_MAX).optional(),
}).strict())
export type DeviceCheckpoint = z.infer<typeof DeviceCheckpointSchema>

/** A record as the account keeps it: the device's, and when the account heard it, by its own clock. */
export const KeptDeviceCheckpointSchema = z.lazy(() => z.object({
  device: z.uuid(),
  heardAt: z.number().int().nonnegative(),
  record: DeviceCheckpointSchema,
}).strict())
export type KeptDeviceCheckpoint = z.infer<typeof KeptDeviceCheckpointSchema>

/** `GET /v1/checkpoints/policy`: whether this account keeps cloud checkpoints of idle Threads unless its person said. */
export const CheckpointPolicySchema = z.lazy(() => z.object({ default: z.boolean() }).strict())
export type CheckpointPolicy = z.infer<typeof CheckpointPolicySchema>

/**
 * The safeguards a device's checkpoints keep, which it names as it asks the policy (`?safeguards=`): 1 is a secret's
 * text read per blob, dependency folders and folders of many untracked files skipped, and a Thread whose unpushed
 * commits add a secret keeping none. The account answers its default on only to a device that names at least this, so
 * a desktop from before them keeps checkpoints only where its person turned them on.
 */
export const CHECKPOINT_SAFEGUARDS = 1

/** The policy's path as a device with `safeguards` asks it. */
export function checkpointPolicyPath(safeguards: number = CHECKPOINT_SAFEGUARDS): string {
  return `/v1/checkpoints/policy?safeguards=${safeguards}`
}

/** `PUT`, `HEAD` and `GET` of one bundle a device keeps as a cloud checkpoint, on its own token. */
export function deviceCheckpointBundlePath(device: string, sha256: string): string {
  return `/v1/devices/${encodeURIComponent(device)}/cloud-checkpoints/bundles/${sha256}`
}

/** `PUT` (keep this record) and `DELETE` (the Thread keeps none: its work is pushed, gone or opted out) of one Thread's. */
export function deviceCheckpointPath(device: string, thread: string): string {
  return `/v1/devices/${encodeURIComponent(device)}/cloud-checkpoints/threads/${encodeURIComponent(thread)}`
}

/**
 * `GET` of every Thread the device keeps a cloud checkpoint of, its newest record each (`deviceCheckpointsPath`), as the
 * person reads them in Settings: when it was taken and heard, its bundles' bytes counted once, what it holds and what
 * stayed on the device.
 */
export function deviceCheckpointsPath(device: string): string {
  return `/v1/devices/${encodeURIComponent(device)}/cloud-checkpoints/threads`
}

export const ListedDeviceCheckpointSchema = z.lazy(() => z.object({
  thread: ThreadIdSchema,
  at: z.number().int().nonnegative(),
  heardAt: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
  changed: z.number().int().nonnegative(),
  unpushed: z.number().int().nonnegative(),
  left: z.array(MoveLeftSchema).max(DEVICE_CHECKPOINT_LEFT_MAX),
}).strip())
export type ListedDeviceCheckpoint = z.infer<typeof ListedDeviceCheckpointSchema>

export const DeviceCheckpointListSchema = z.lazy(() => z.object({ threads: z.array(ListedDeviceCheckpointSchema).max(10_000) }).strip())
export type DeviceCheckpointList = z.infer<typeof DeviceCheckpointListSchema>

/** A kept record as the list says it. */
export function listedCheckpointOf(kept: KeptDeviceCheckpoint): ListedDeviceCheckpoint {
  const { record } = kept
  return { thread: record.thread, at: record.at, heardAt: kept.heardAt, bytes: checkpointBytes(record), changed: record.changed, unpushed: record.unpushed, left: record.left ?? [] }
}

/** The answer to a record's `PUT`: kept, or refused because the account doesn't hold a bundle it names. */
export const DeviceCheckpointAnswerSchema = z.lazy(() => z.discriminatedUnion("kept", [
  z.object({ kept: z.literal(true) }).strict(),
  z.object({ kept: z.literal(false), missing: z.array(z.string().regex(/^[0-9a-f]{64}$/)).max(64) }).strict(),
]))
export type DeviceCheckpointAnswer = z.infer<typeof DeviceCheckpointAnswerSchema>

/** Every bundle a record names, by its SHA-256: the first repository's and each other one's. */
export function checkpointBundles(record: Pick<DeviceCheckpoint, "checkpoint" | "others">): string[] {
  return [record.checkpoint.sha256, ...(record.others ?? []).map((other) => other.checkpoint.sha256)]
}

/** Every bundle's bytes a record names, each counted once. */
export function checkpointBytes(record: Pick<DeviceCheckpoint, "checkpoint" | "others">): number {
  const seen = new Map<string, number>([[record.checkpoint.sha256, record.checkpoint.bytes]])
  for (const other of record.others ?? []) seen.set(other.checkpoint.sha256, other.checkpoint.bytes)
  return [...seen.values()].reduce((total, bytes) => total + bytes, 0)
}

/**
 * Whether a path is named like a secret, so it never leaves the device in a checkpoint even when Git doesn't ignore it:
 * environment files, keys and certificates, credential stores. Matched on the file's own name.
 */
export function namedLikeSecret(path: string): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase()
  if (name === ".env" || (name.startsWith(".env.") && !/\.(example|sample|template|dist)$/.test(name))) return true
  if (/\.(pem|key|p12|pfx|keystore|jks|ppk|kdbx)$/.test(name)) return true
  if (/^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/.test(name)) return !name.endsWith(".pub")
  if (name === ".npmrc" || name === ".netrc" || name === ".pypirc" || name === ".git-credentials") return true
  if (/^credentials(\..*)?\.json$/.test(name) || /^service[-_]account.*\.json$/.test(name)) return true
  return false
}

/**
 * Folders a cloud checkpoint never carries, even where Git doesn't ignore them: installed dependencies and build output,
 * made again on the machine by the project's setup. Matched on any folder of a path; the folder stays on the device
 * whole, named once in `left` (why `folder`).
 */
export const CHECKPOINT_HEAVY_FOLDERS: ReadonlySet<string> = new Set(["node_modules", ".venv", "venv", "__pycache__", "dist", "build", "target", ".next", ".gradle", "Pods"])
/** A folder holding more untracked files than this stays on the device whole, as a heavy folder does. */
export const CHECKPOINT_UNTRACKED_FOLDER_MAX = 2_000

/** A record as an offer says it. */
export function continueCheckpointOf(kept: KeptDeviceCheckpoint): ContinueCheckpoint {
  const left = kept.record.left ?? []
  const why = [...new Set(left.map((each) => each.why))].slice(0, 8)
  return {
    at: new Date(kept.record.at).toISOString(),
    heardAt: new Date(kept.heardAt).toISOString(),
    changed: kept.record.changed,
    unpushed: kept.record.unpushed,
    left: left.length,
    ...why.length > 0 && { leftWhy: why },
    running: (kept.record.running?.length ?? 0) > 0,
  }
}
