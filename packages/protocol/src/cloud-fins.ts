import { z } from "zod"
import { ContinueRepositorySchema } from "./continue-rows.js"
import { namedUuid } from "./continues.js"
import type { Json } from "./ids.js"

/** Account admission for a Fin's cloud machine. A reading is an explanation, never a grant to allocate. */
export const CLOUD_FINS_PATH = "/v1/cloud/fins"
const Count = z.number().int().nonnegative().safe()
const Ms = Count
const Digest = z.string().regex(/^[0-9a-f]{64}$/)
/** A cloud Fin's Thread, as the account knows it: `t-` and 16 hex (`cloudFinThread`). */
const CloudThreadId = z.string().regex(/^t-[0-9a-f]{16}$/)

/**
 * Where a cloud Fin from a project folder of several repositories works on its machine: the folder its first repository
 * has on the placing device, which the machine makes at the same path, as a project folder's move does, with the
 * others beside it. One in a person's folder there, `/Users/<name>/…` or `/home/<name>/…`, never the machine's own
 * user's home, with no empty, `.` or `..` part: the machine makes no other.
 */
export const CloudFinFolderSchema = z.string().max(1024).regex(/^\/(Users|home)(\/(?!\.{1,2}(\/|$))[^/\0]+)(?<!^\/home\/node)(\/(?!\.{1,2}(\/|$))[^/\0]+)+$/, "expected a folder under /Users/<name>/ or /home/<name>/")

/** All devices use the same operation and immutable launch digest, including after a lost reply. */
export const CloudFinStartSchema = z.object({
  op: z.string().startsWith("start:").min(7).max(256),
  inputSha256: Digest,
  thread: CloudThreadId,
}).strict()
export type CloudFinStart = z.infer<typeof CloudFinStartSchema>

export const CloudFinReservationSchema = CloudFinStartSchema.extend({
  by: z.uuid(),
  at: Ms,
  phase: z.enum(["reserved", "allocating", "running", "retiring", "settled", "cancelled"]),
  cancel: z.boolean(),
  generation: Count,
  planRevision: Count,
  leaseUntil: Ms,
  retireUntil: Ms,
  reservedCents: Count,
})
export type CloudFinReservation = z.infer<typeof CloudFinReservationSchema>

export const CloudFinStatusSchema = z.lazy(() => z.object({
  at: Ms,
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  unavailable: z.enum(["no-cloud", "policy", "usage", "price", "unresolved"]).optional(),
  planSandboxes: Count.optional(),
  sandboxCentsPerHour: Count.optional(),
  runningSandboxes: Count,
  dailySpendCents: Count.optional(),
  spentTodayCents: Count.optional(),
  reservedTodayCents: Count,
  /**
   * The account's count of changes to this reading, which its stream says as `fins-changed`: a device holding a reading
   * at this revision reads it again only on a later one. Absent from a cloud that doesn't say them.
   */
  revision: Count.optional(),
  /** This cloud takes a placement's Apex (`CloudFinPlace.apex`); absent from one from before, which refuses it. */
  apexes: z.literal(true).optional(),
  /** This cloud takes a placement's folder (`CloudFinPlace.folder`); absent from one from before, which refuses it. */
  folders: z.literal(true).optional(),
  /** The device can bind a reserved machine to a moving Fin and its original start. */
  moves: z.literal(true).optional(),
}).refine((status) => status.unavailable !== undefined || (status.planSandboxes !== undefined && status.sandboxCentsPerHour !== undefined && status.dailySpendCents !== undefined && status.spentTodayCents !== undefined), "An available reading includes plan, price and usage"))
export type CloudFinStatus = z.infer<typeof CloudFinStatusSchema>

export const CloudFinAnswerSchema = z.lazy(() => z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), reservation: CloudFinReservationSchema, limits: CloudFinStatusSchema }),
  z.object({ ok: z.literal(false), reason: z.enum(["no-cloud", "policy", "usage", "price", "unresolved", "slots", "spend", "conflict", "cancelled", "missing", "generation"]), limits: CloudFinStatusSchema }),
]))
export type CloudFinAnswer = z.infer<typeof CloudFinAnswerSchema>

/** Where a device asks the account to make a reserved start into a Fin's cloud Thread on its own machine. */
export const CLOUD_FIN_START_PATH = "/v1/cloud/fins/start"

/**
 * Where a cloud machine's host does for its Apex's Fins in the cloud, on the machine's credential, what a device does
 * at `CLOUD_FINS_PATH`: `<path>` reads the account's limits, `<path>/harnesses` the machines' harnesses, and
 * `<path>/reserve`, `/start` and `/cancel` take the same bodies and give the same answers as a device's. A machine of
 * an API run's tree is held to its key there, and the Fin's machine joins that tree.
 */
export function machineCloudFinsPath(machine: string): string {
  return `/v1/machines/${encodeURIComponent(machine)}/cloud-fins`
}

const OriginalStart = z.string().startsWith("start:").max(512)

/** The source owns these generations. Release adds one and the destination claim adds another. */
export const CloudFinMoveSchema = z.lazy(() => z.object({
  op: OriginalStart,
  parent: z.uuid(), session: z.uuid(), generation: Count, cloud: CloudThreadId, group: z.uuid(),
  child: z.uuid(), move: z.uuid(),
  sessions: z.array(z.object({ id: z.uuid(), generation: Count }).strict()).min(1).max(256),
}).strict())
export type CloudFinMove = z.infer<typeof CloudFinMoveSchema>

/** A fresh reservation per attempt. Reports still belong to the original start. */
export function finMoveOp(moving: Pick<CloudFinMove, "session" | "move">): string {
  return `start:${moving.session}:move:${moving.move}`
}

export const CloudFinRouteSchema = z.lazy(() => z.object({ thread: CloudThreadId, move: z.uuid(), child: z.uuid(), op: OriginalStart }).strict())
export type CloudFinRoute = z.infer<typeof CloudFinRouteSchema>
export const CloudFinLocationSchema = z.enum(["source", "cloud", "pending"])
export type CloudFinLocation = z.infer<typeof CloudFinLocationSchema>

/**
 * A reserved start, made: the same start (its op, launch digest and Thread) with the repository its machine clones and
 * the harness it runs. Repeated after a lost reply, it reaches the same Thread and machine, never a second allocation.
 */
export const CloudFinPlaceSchema = CloudFinStartSchema.extend({
  moving: CloudFinMoveSchema.optional(),
  repository: ContinueRepositorySchema,
  harness: z.string().min(1).max(64),
  /**
   * The Apex the Fin is placed under, by its Thread: the account holds it to the placing device's own listed Apex and
   * keeps it for the Fin's machine, whose runner certificate names it (`device-trust.ts`), so a device's standing grant
   * for that Apex serves its Fin in the cloud too. A cloud from before takes no such field: a device sends it only to
   * one whose answer to its reservation said it does (`CloudFinStatus.apexes`).
   */
  apex: z.string().min(1).max(200).optional(),
  /**
   * A Fin from a project folder of several repositories: where its machine clones its first one
   * (`CloudFinFolderSchema`), the others then cloned beside it. Without it, the repository's usual folder there. Sent
   * only to a cloud whose answer to its reservation said it takes one (`CloudFinStatus.folders`).
   */
  folder: CloudFinFolderSchema.optional(),
}).strict()
export type CloudFinPlace = z.infer<typeof CloudFinPlaceSchema>

/**
 * How a start was made: its Thread on its machine, the folder there its repository is cloned into (where the Fin's
 * committed source is prepared and verified before its brief), with the reservation as it stands; or why not.
 */
export const CloudFinPlacedSchema = z.lazy(() => z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), thread: CloudThreadId, machine: z.string().regex(/^m-[0-9a-f]{16}$/), folder: z.string().startsWith("/").max(1_024), reservation: CloudFinReservationSchema }),
  z.object({ ok: z.literal(false), reason: z.enum(["no-cloud", "policy", "usage", "price", "unresolved", "slots", "spend", "conflict", "cancelled", "missing", "generation", "thread", "closed"]), detail: z.string().max(2_000) }),
]))
export type CloudFinPlaced = z.infer<typeof CloudFinPlacedSchema>

/** A cloud Fin's Thread: a fixed ID of its start's op, so every repeat of that start reaches the one Thread. */
export async function cloudFinThread(op: string): Promise<string> {
  return `t-${(await namedUuid(`mako cloud fin thread\0${op}`)).replaceAll("-", "").slice(0, 16)}`
}

/** What a start launches, as its digest covers it: everything a repeat must send the same. */
export type CloudFinLaunch = {
  version: number
  op: string
  parentThread: string
  brief: Json
  name?: string
  title?: string
  role?: string
  harness: string
  model?: string
  reasoning?: string
  fast?: boolean
  access: string
  mode?: string
  wake?: string
  /** The committed source's own digest. */
  source: string
  /** Where its machine clones its first repository (`CloudFinPlace.folder`), when it's a project folder's. */
  folder?: string
}

/**
 * A start's launch digest: SHA-256 of its launch as canonical JSON (keys sorted at every depth, nothing absent
 * written). Any change to what it launches is another digest, so a start can't be repeated with other work.
 */
export async function cloudFinInputSha256(launch: CloudFinLaunch): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical(launch)))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("")
}

function canonical(value: Json | CloudFinLaunch | undefined): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`
  if (value instanceof Object)
    return `{${Object.entries(value).filter(([, each]) => each !== undefined).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)).map(([key, each]) => `${JSON.stringify(key)}:${canonical(each)}`).join(",")}}`
  return JSON.stringify(value)
}

/** The owner generations and exact checkout are part of the reservation, even after a lost reply. */
export async function finMoveDigest({ moving, repository, folder, harness }: Pick<CloudFinPlace, "moving" | "repository" | "folder" | "harness">): Promise<string> {
  if (!moving || !folder) throw new Error("A Fin move needs a destination and its original start.")
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical({ moving, repository, folder, harness })))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("")
}
