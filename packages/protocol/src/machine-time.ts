import { z } from "zod"

/**
 * The account's cloud machine time, as its person reads it (`GET /v1/usage/machines`): each cloud Thread's machines'
 * running time over the last `MACHINE_TIME_DAYS` UTC days, from the meters the cloud keeps of what its machines ran
 * (a running machine's time since its last meter included), how many run now, the size they run at, and the most the
 * account may run at once, when its plan sets one. A Thread is the cloud's ID for it (`t-…`), as the account's rows
 * name it. Machines on the person's own devices cost nothing and aren't here.
 *
 * `GET /v1/threads/<cloud Thread>/machine` says how one Thread's machine stands (`ThreadMachineSchema`), and
 * `PUT …/machine/keep-awake` keeps it running until `until` (at most `KEEP_AWAKE_MS` from now) rather than pausing once
 * its work is done, or no longer (`until` null), answering the same; its time is running time. `…/machine/desktop` says
 * whether its agents may have a desktop (`ThreadDesktopSchema`): on by default, its machine starts one at their first
 * computer use; `PUT` it with `{ on }` to turn it off or on again, answering the same.
 */

export const MACHINE_TIME_PATH = "/v1/usage/machines"
/** The days machine time is read over: today, UTC, and the six before it. */
export const MACHINE_TIME_DAYS = 7
/** The longest one press keeps a machine awake: an hour, pressed again to go on. */
export const KEEP_AWAKE_MS = 60 * 60_000

export const threadMachinePath = (cloudThread: string): string => `/v1/threads/${encodeURIComponent(cloudThread)}/machine`
export const keepAwakePath = (cloudThread: string): string => `${threadMachinePath(cloudThread)}/keep-awake`
export const threadDesktopPath = (cloudThread: string): string => `${threadMachinePath(cloudThread)}/desktop`

const Ms = z.number().int().nonnegative().safe()

export const MachineTimeSchema = z.lazy(() => z.object({
  /** The first UTC day counted, `YYYY-MM-DD`. */
  since: z.iso.date(),
  /** Every Thread's machine time together. */
  ms: Ms,
  /** The account's cloud machines running now. */
  running: z.number().int().nonnegative(),
  /** The most it may run at once; absent while its plan sets none. */
  limit: z.number().int().positive().optional(),
  /** What a cloud machine is. */
  size: z.object({ vcpu: z.number().positive(), memoryGiB: z.number().positive() }).strict(),
  /** Each Thread with machine time, the most first. */
  threads: z.array(z.object({ thread: z.string().min(1).max(160), ms: Ms, running: z.boolean() }).strict()).max(1_000),
}).strict())
export type MachineTime = z.infer<typeof MachineTimeSchema>

export const KeepAwakeRequestSchema = z.lazy(() => z.object({ until: z.number().int().positive().nullable() }).strict())
export type KeepAwakeRequest = z.infer<typeof KeepAwakeRequestSchema>

/**
 * A cloud Thread's machine as the cloud knows it now: `asleep` (paused, or none made yet: a message or a press wakes it),
 * `waking`, or `awake` (running, its runtime linked); and until when its person keeps it awake, if they do.
 */
export const ThreadMachineSchema = z.lazy(() => z.object({
  state: z.enum(["asleep", "waking", "awake"]),
  keptAwakeUntil: z.number().int().positive().optional(),
}).strict())
export type ThreadMachine = z.infer<typeof ThreadMachineSchema>

/** Whether a cloud Thread's agents may have a desktop for computer use, which its machine starts at their first use. */
export const ThreadDesktopSchema = z.lazy(() => z.object({ on: z.boolean() }).strict())
export type ThreadDesktop = z.infer<typeof ThreadDesktopSchema>
