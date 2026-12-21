import { z } from "zod"

/** The folder under the temporary folder where the watcher child keeps the history marks it reads with. */
export const HISTORY_SCRATCH = "mako-history"

/**
 * A point in the file system's history (FSEvents on macOS), as parcel's
 * snapshot file holds it: the event id, and the time in nanoseconds. Both
 * are past what a double holds exactly, so they stay digits.
 */
export const HistoryMarkSchema = z.lazy(() => z.object({ id: z.string().regex(/^\d+$/), at: z.string().regex(/^\d+$/) }).strict())
export type HistoryMark = z.infer<typeof HistoryMarkSchema>

/**
 * The most events a read of history goes back over. FSEvents keeps its history as compressed logs of the whole disk,
 * and fseventsd unpacks every one since the mark for each read, however few of the paths are asked for: on a busy Mac
 * a core for 3 s per 20 million events, 15 s for four hours, more than ten minutes for a day. A checkout asleep for
 * days read them all as it woke, several at a time. Past this a rescan of what's asked for costs less.
 */
export const HISTORY_EVENTS_MAX = 20_000_000n

/** Whether the history since `mark` is too long to read, or not this history at all: its ids start over with its logs. */
export function tooFarBack(mark: HistoryMark, now: Pick<HistoryMark, "id">): boolean {
  const events = BigInt(now.id) - BigInt(mark.id)
  return events < 0n || events > HISTORY_EVENTS_MAX
}

/** Native handles whose synchronous creation and close must stay off the host thread. */
const NativeWatchSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("directory") }),
  /** Recursive app output, filtered to logs in the child before IPC. */
  z.object({ kind: z.literal("app-output") }),
  z.object({ kind: z.literal("git-markers"), markers: z.array(z.string()) }),
]))
export type NativeWatch = z.infer<typeof NativeWatchSchema>

/** Where the attribution writer listens for the child (`watcher-port.ts`), and what the child says first there. */
export const PortAddressSchema = z.lazy(() => z.object({ address: z.string(), token: z.string() }))
export type PortAddress = z.infer<typeof PortAddressSchema>

/** What the host knows of fseventsd as it hands a child the writer's port: a read of history from before it last started over may miss what it hadn't written. */
const DaemonSeenSchema = z.lazy(() => z.object({ pid: z.number().int().optional(), restarts: z.array(z.number()) }))
export type DaemonSeen = z.infer<typeof DaemonSeenSchema>

/** What the host asks of the watcher child. Ids are the host's and never reused. */
export const WatcherRequestSchema = z.lazy(() => z.discriminatedUnion("t", [
  z.object({ t: z.literal("sub"), id: z.number().int(), root: z.string(), ignore: z.array(z.string()), native: NativeWatchSchema.optional() }),
  z.object({ t: z.literal("unsub"), id: z.number().int() }),
  /** Where the history stands now. */
  z.object({ t: z.literal("mark"), id: z.number().int() }),
  /**
   * Every path under each root changed after `mark`, one root at a time.
   * Paths in or under an `ignore` folder are counted per folder and left
   * out, so a busy machine's churn stays in the child. `exclude` folders
   * inside a root are left out by fseventsd itself, before they're sent,
   * stat-ed or counted: at most `MAX_EXCLUDED` of them per root. With
   * `perFolder`, each folder one level into a root sends at most that many
   * paths, and one that had more is named in the reply's `capped`.
   */
  z.object({ t: z.literal("since"), id: z.number().int(), mark: HistoryMarkSchema, roots: z.array(z.string()), ignore: z.array(z.string()), exclude: z.array(z.string()).optional(), perFolder: z.number().int().positive().optional() }),
  /**
   * Every process on the machine as `ps` prints it (`pid ppid pgid rss lstart command`), read here so the spawn and
   * its wait leave the host's loop: the apps' marks and traces ask for it every few seconds while an app runs.
   */
  z.object({ t: z.literal("table"), id: z.number().int() }),
  /**
   * Only the processes of `runs` (each a group's leader and when it started), read, parsed and matched here: a look at
   * running apps needs a few dozen rows of a busy Mac's thousands, and parsing and matching all of them held the host's
   * loop. `self` is the host, never one of a run's processes.
   */
  z.object({ t: z.literal("members"), id: z.number().int(), self: z.number().int(), runs: z.array(z.object({ pid: z.number().int(), startedMs: z.number() })) }),
  /**
   * A probe that only reads the machine (`ps`, `lsof`, `sysctl`; the child refuses any other), run here so its spawn
   * never holds the host's loop (`HostProbes`). `cancel` ends one under way.
   */
  z.object({
    t: z.literal("run"),
    id: z.number().int(),
    file: z.string(),
    args: z.array(z.string()),
    env: z.record(z.string(), z.string()).optional(),
    cwd: z.string().optional(),
    timeout: z.number().int().nonnegative().optional(),
    maxBuffer: z.number().int().positive().optional(),
  }),
  z.object({ t: z.literal("cancel"), id: z.number().int() }),
  /** How late a folder of the child's own hears `beats` writes, one after another: delivery measured now, not over the last minute. */
  z.object({ t: z.literal("probe"), id: z.number().int(), beats: z.number().int().positive().max(20) }),
  /** Connect to the attribution writer and answer it there, until `unserve` of the same id. */
  z.object({ t: z.literal("serve"), id: z.number().int(), at: PortAddressSchema, daemon: DaemonSeenSchema }),
  z.object({ t: z.literal("unserve"), id: z.number().int() }),
]))

/** FSEventStreamSetExclusionPaths ignores the whole list when it holds more than eight. */
export const MAX_EXCLUDED = 8
export type WatcherRequest = z.infer<typeof WatcherRequestSchema>

const WatchEventSchema = z.lazy(() => z.object({ path: z.string(), type: z.enum(["create", "update", "delete"]) }))
export type WatchEvent = z.infer<typeof WatchEventSchema>

/**
 * Who dropped events, as FSEvents says when it asks for a rescan: this
 * process didn't read them in time (`client`), the kernel's queue to
 * fseventsd overflowed (`kernel`), or fseventsd coalesced a burst
 * (`coalesced`).
 */
export const DropReasonSchema = z.enum(["client", "kernel", "coalesced"])
export type DropReason = z.infer<typeof DropReasonSchema>

/**
 * A read of history. `lost` roots had events dropped by the system, so their
 * paths may be incomplete. `ignored` counts paths per `ignore` folder, in its
 * order. `caughtUpMs` is the wait for the history to hold the read's own
 * sentinel, `readMs` the replays themselves.
 */
export const HistoryReadSchema = z.object({
  paths: z.array(z.string()), lost: z.array(z.string()), ignored: z.array(z.number().int()),
  /** Folders past `perFolder`, and how many paths they left unsent. */
  capped: z.array(z.string()).optional(), unsent: z.number().int().nonnegative().optional(),
  caughtUpMs: z.number().nonnegative().optional(), readMs: z.number().nonnegative().optional(),
})
export type HistoryRead = z.infer<typeof HistoryReadSchema>

/** A process as `ps` gives it: what a run's look reads of it. */
const ProcessRowSchema = z.lazy(() => z.object({ pid: z.number().int(), ppid: z.number().int(), pgid: z.number().int(), rssKb: z.number(), startedMs: z.number(), command: z.string() }))

/** What the child tells the host of the trees it hears for the writer, so whoever follows files without a watch of their own still can (`WatchedTrees`), and the readings count them. */
const ServedSchema = z.lazy(() => z.discriminatedUnion("what", [
  z.object({ t: z.literal("served"), what: z.literal("opened"), tree: z.number().int(), root: z.string(), ignore: z.array(z.string()) }),
  z.object({ t: z.literal("served"), what: z.literal("closed"), tree: z.number().int() }),
  /** `paths`, absolute, left out when there were too many to name. */
  z.object({ t: z.literal("served"), what: z.literal("heard"), tree: z.number().int(), count: z.number().int(), paths: z.array(z.string()).optional() }),
  z.object({ t: z.literal("served"), what: z.literal("dropped"), tree: z.number().int(), reason: DropReasonSchema.optional() }),
  /** A poll that stands in for a tree's watch, and its pace; without one it stopped. */
  z.object({ t: z.literal("served"), what: z.literal("paced"), poll: z.number().int(), spacingMs: z.number().optional() }),
  z.object({ t: z.literal("served"), what: z.literal("history"), ms: z.number(), paths: z.number().int(), caughtUpMs: z.number().optional(), readMs: z.number().optional() }),
]))
export type Served = z.infer<typeof ServedSchema>

export const WatcherReplySchema = z.lazy(() => z.union([ServedSchema, z.discriminatedUnion("t", [
  z.object({ t: z.literal("table"), id: z.number().int(), text: z.string() }),
  z.object({ t: z.literal("members"), id: z.number().int(), rows: z.array(ProcessRowSchema) }),
  /** A probe's answer: its exit `code` (or `signal`), its output, and `failure` when it couldn't run or was cut short. */
  z.object({
    t: z.literal("ran"),
    id: z.number().int(),
    stdout: z.string(),
    stderr: z.string(),
    code: z.number().int().nullable(),
    signal: z.string().nullable(),
    failure: z.object({ message: z.string(), code: z.string().optional() }).optional(),
    killed: z.boolean(),
  }),
  z.object({ t: z.literal("ready"), id: z.number().int() }),
  z.object({ t: z.literal("failed"), id: z.number().int(), message: z.string() }),
  z.object({ t: z.literal("events"), id: z.number().int(), events: z.array(WatchEventSchema) }),
  z.object({ t: z.literal("dropped"), id: z.number().int(), reason: DropReasonSchema.optional() }),
  /**
   * Whether the child's own canary is heard: false once it goes unheard
   * twice running, true when it's heard again. `lagMs` is how late the
   * slowest of its recent beats arrived, sent again whenever it moves a
   * second either way.
   */
  z.object({ t: z.literal("delivery"), ok: z.boolean(), lagMs: z.number().nonnegative().optional() }),
  /** Each beat the canary hears, with how late: the host's read of fseventsd's health is taken over these. */
  z.object({ t: z.literal("beat"), lagMs: z.number().nonnegative() }),
  /** A probe's beats, how late each was heard; one never heard within the probe's wait is left out. */
  z.object({ t: z.literal("probed"), id: z.number().int(), lagsMs: z.array(z.number().nonnegative()) }),
  z.object({ t: z.literal("marked"), id: z.number().int(), mark: HistoryMarkSchema }),
  HistoryReadSchema.extend({ t: z.literal("history"), id: z.number().int() }),
])]))
export type WatcherReply = z.infer<typeof WatcherReplySchema>

/**
 * Delivery later than this makes every watch poll as well. Far later than a
 * degraded fseventsd is said to be (`DEGRADED_LAG_MS` in
 * `file-events-service.ts`): this is when the watches stop trusting it.
 */
export const SLOW_DELIVERY_MS = 5_000
/**
 * While delivery is slow, each watch also looks for changes itself this
 * often. A degraded fseventsd was seen holding back one stream's events for
 * minutes while its canary's still came.
 */
export const CALM_POLL_MS = 15_000

/**
 * `MAKO_WATCHER_CANARY_TEST`, for tests only: a shorter beat, a canary that
 * hears nothing while `deafWhile` exists, and one that hears each beat (and
 * each probe's) `lagMs` late, as a degraded fseventsd delivers.
 */
export const CanaryTestSchema = z.lazy(() => z.object({
  everyMs: z.number().int().positive().optional(),
  withinMs: z.number().int().positive().optional(),
  deafWhile: z.string().optional(),
  lagMs: z.number().int().positive().optional(),
}))
export type CanaryTest = z.infer<typeof CanaryTestSchema>
