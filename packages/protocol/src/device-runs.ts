import { z } from "zod"

/**
 * A public API run on one of the person's own devices (`mako:api-run-start`), as the account asks that device's host
 * for it, and the binding every Thread of its tree carries there.
 *
 * The account checks first that the key may name the device and that the device's person turned on "Accept API
 * runs" for it; the host checks its own record again before it starts anything. The run works in a worktree of the
 * device's checkout of the repository, never in the person's own checkout, at the access the key allows.
 */

/**
 * What binds an API run's tree, wherever its Threads run: the key that started it, its name (what the rail says the
 * run came "via"), and the places that key allows, by ID: `cloud` and `device:<device id>`. A Fin of the tree goes only
 * to one of those places, and to a device only while that device accepts API runs. Set by Mako from the run's start,
 * never from a model's input.
 */
export const ApiRunBoundSchema = z.lazy(() => z.object({
  key: z.string().min(1).max(200),
  name: z.string().min(1).max(60),
  places: z.array(z.string().min(1).max(200)).max(64),
  /**
   * Work the run's tree handed to a Thread outside it (the person's Apex), by the ID of the message it came in: the turn
   * of that Thread answering it, and the Fins that turn starts, are held to the run's key. A device asked to start one of
   * those Fins asks the account by the key and this message (`ApiRunBoundAsk.handed`).
   */
  handed: z.string().min(1).max(200).optional(),
}).strict())
export type ApiRunBound = z.infer<typeof ApiRunBoundSchema>

/**
 * A device's own check of the binding a Fin's start brought (`ApiRunBoundAsk`, on its connection): what the account's
 * runs say binds its lead's tree, by where the lead runs (`device`: a device's ID, or a cloud Thread's) and its Thread
 * there. A Fin of an API run's tree runs at the run's own access, at most its lead's, and goes only where the run's key
 * names: never at what its caller claims. `handed`: for a start whose binding was `handed`, by a lead outside every
 * run's tree whose turn answers work a run handed it (the person's Apex): the key and the message it came in. The
 * account answers with the run whose tree sent that message to that lead, as the account admitted it (mail between
 * devices) or as the lead's host registered it (`API_RUN_HANDED_PATH`, mail that never left its device); anything else
 * is no run's. `bound` null: no run of the account's has that lead, which a start that claimed one is refused for; a
 * revoked key's runs have none.
 */
export const API_RUN_BOUND_PATH = "/v1/api-runs/bound"
export const ApiRunBoundAskSchema = z.lazy(() => z.object({
  device: z.string().min(1).max(200),
  thread: z.string().min(1).max(200),
  handed: z.object({ key: z.string().min(1).max(200), mail: z.string().min(1).max(200) }).strict().optional(),
}).strict())
export type ApiRunBoundAsk = z.infer<typeof ApiRunBoundAskSchema>
export const ApiRunBoundAnswerSchema = z.lazy(() => z.union([
  z.object({
    bound: ApiRunBoundSchema,
    /** The run's own access: what it asked, at most its key's maximum. */
    access: z.enum(["plan", "chat", "ask", "edits", "auto", "full"]),
  }).strict(),
  z.object({ bound: z.null() }).strict(),
]))
export type ApiRunBoundAnswer = z.infer<typeof ApiRunBoundAnswerSchema>

/**
 * A host's word that a Thread of an API run's tree sent work to a Thread outside it on the same device (the person's
 * Apex), mail the account never carried (`POST`, on the device's connection): so a Fin that work's answering turn places
 * on another device is held to the run's key there (`ApiRunBoundAsk.handed`). The account takes it only when `sender` is
 * in a run's tree on `device`, or answers (or descends from a turn answering) the run's message `via`, that run's key
 * is `key` and still live, and `apex` is in no run's tree; it covers that
 * message's answering turn alone, never the Thread's other turns.
 */
export const API_RUN_HANDED_PATH = "/v1/api-runs/handed"
export const ApiRunHandedSchema = z.lazy(() => z.object({
  device: z.string().min(1).max(200),
  sender: z.string().min(1).max(200),
  apex: z.string().min(1).max(200),
  mail: z.string().min(1).max(200),
  key: z.string().min(1).max(200),
  /** The message the sender's own turn answers, where it's bound by one (`ApiRunBound.handed`), not by a tree. */
  via: z.string().min(1).max(200).optional(),
}).strict())
export type ApiRunHanded = z.infer<typeof ApiRunHandedSchema>
export const ApiRunHandedAnswerSchema = z.lazy(() => z.union([
  z.object({ held: z.literal(true) }).strict(),
  z.object({ held: z.literal(false), why: z.string().max(500) }).strict(),
]))
export type ApiRunHandedAnswer = z.infer<typeof ApiRunHandedAnswerSchema>

/** The account's start of an API run on a device. A repeat under the same `conversationId` answers the same run. */
export const ApiRunStartSchema = z.lazy(() => z.object({
  /** The repository's Git remote, as the run names it: `https://github.com/<owner>/<repo>`. */
  remote: z.string().min(1).max(500),
  /** The branch or commit its worktree starts from; absent, the newest of the checkout's default. */
  ref: z.string().min(1).max(250).optional(),
  harness: z.string().min(1).max(40).optional(),
  model: z.string().min(1).max(200).optional(),
  reasoning: z.string().min(1).max(40).optional(),
  /** One of the host's access tiers: the key's maximum, or less where the run asked for less. */
  access: z.enum(["plan", "chat", "ask", "edits", "auto", "full"]),
  conversationId: z.uuid(),
  requestId: z.uuid(),
  text: z.string().min(1).max(400_000),
  title: z.string().min(1).max(200),
  bound: ApiRunBoundSchema,
}).strict())
export type ApiRunStart = z.infer<typeof ApiRunStartSchema>

/**
 * One turn a key with `threads:any` asks of the person's own Thread on this device (`mako:api-run-continue`): that turn
 * alone, and what it starts, is held to `bound` (marked `handed` with `requestId`, which the account ties to the run).
 */
export const ApiRunContinueSchema = z.lazy(() => z.object({
  conversationId: z.uuid(),
  requestId: z.uuid(),
  text: z.string().min(1).max(400_000),
  bound: ApiRunBoundSchema,
}).strict())
export type ApiRunContinue = z.infer<typeof ApiRunContinueSchema>
/** What the device answers to a continuation: the Thread, its harness, and the run's log it writes that turn into. */
export const ApiRunContinuedSchema = z.lazy(() => z.object({
  thread: z.string(),
  harness: z.string(),
  log: z.string().optional(),
}))
export type ApiRunContinued = z.infer<typeof ApiRunContinuedSchema>

/** What the device answers: the harness and mode it started, the access that mode grants, its Thread and its folder. */
export const ApiRunStartedSchema = z.lazy(() => z.object({
  harness: z.string(),
  modeId: z.string(),
  access: z.enum(["plan", "chat", "ask", "edits", "auto", "full", "deny"]),
  /** The device's Thread ID for the run, which its rows, artifacts and links name. */
  thread: z.string(),
  folder: z.string(),
  /**
   * The run's event log this host writes its tree's events into (`apiRunLog`): said by a host that does, so the account
   * reads the run's events and replies from it. A host from before says none, and its runs' events aren't read.
   */
  log: z.string().optional(),
}))
export type ApiRunStarted = z.infer<typeof ApiRunStartedSchema>

/**
 * A device run's event log: a Thread the account makes before it sends the run's start, which the device's runtime
 * (`d-<device>`) runs from then on under `API_RUN_LOG_GENERATION` and nothing ever moves. The device's host writes the
 * live batches of the run's tree into it, as a cloud machine writes its Thread's, so the run's events, its replies and
 * its Fins' reports are read from it exactly as a cloud run's are. Only those Threads' batches leave the device this way.
 *
 * Named from the run's conversation, so the account and the device name it alike with nothing said between them.
 */
export function apiRunLog(conversationId: string): string {
  return `${API_RUN_LOG_PREFIX}${conversationId.replaceAll("-", "").toLowerCase()}`
}

/** What every device run's log is named with; a gateway tells none of them of its runtime's link coming and going. */
export const API_RUN_LOG_PREFIX = "rl-"

/** The generation a device run's log is run under: the first, which the account's making of it assigns. */
export const API_RUN_LOG_GENERATION = 1

/** Whether a Thread is a device run's event log (`apiRunLog`). */
export function isApiRunLog(threadId: string): boolean {
  return threadId.startsWith(API_RUN_LOG_PREFIX)
}

/** A place a bound tree's Fin may go to, as the host knows it: the cloud, or one of the account's devices. */
export type ApiRunPlace = { kind: "cloud" } | { kind: "device"; id: string; name: string; apiRuns?: boolean }

/**
 * Why an API run's tree may not reach `place`, in words a refusal says with the way out; undefined when it may. A
 * device must be one its key names and one whose person turned on "Accept API runs"; the cloud, one its key names.
 */
export function apiRunUnreachable(bound: ApiRunBound, place: ApiRunPlace): string | undefined {
  const lead = `This Thread is an API run (key "${bound.name}"): it reaches only places its key names that accept API runs`
  if (place.kind === "cloud") return bound.places.includes("cloud") ? undefined : `${lead}, and its key doesn't name the cloud.`
  if (!bound.places.includes(`device:${place.id}`)) return `${lead}, and its key doesn't name ${place.name}.`
  if (place.apiRuns !== true) return `${lead}, and ${place.name} doesn't accept API runs (the person turns that on for it in Settings › Devices).`
  return undefined
}
