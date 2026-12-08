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
}).strict())
export type ApiRunBound = z.infer<typeof ApiRunBoundSchema>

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

/** What the device answers: the harness and mode it started, the access that mode grants, its Thread and its folder. */
export const ApiRunStartedSchema = z.lazy(() => z.object({
  harness: z.string(),
  modeId: z.string(),
  access: z.enum(["plan", "chat", "ask", "edits", "auto", "full", "deny"]),
  /** The device's Thread ID for the run, which its rows, artifacts and links name. */
  thread: z.string(),
  folder: z.string(),
}))
export type ApiRunStarted = z.infer<typeof ApiRunStartedSchema>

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
