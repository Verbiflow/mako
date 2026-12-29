import { z } from "zod"
import { ThreadIdSchema } from "./ids.js"
import { ContinueRepositorySchema, ListedContinueSchema } from "./continue-rows.js"
import { TIDY_VERSION, APEX_DESCRIPTION_VERSION, APEX_LISTED_VERSION, ASKING_VERSION, CONTINUE_VERSION, DISPLAY_REVISION_VERSION, FINS_VERSION, FIN_STATES_VERSION, FORKS_VERSION, MOVES_VERSION, NATIVE_SESSIONS_VERSION, NUMBERED_LIVE_VERSION, PROJECT_IDENTITY_VERSION, PROMPTED_VERSION, RAIL_VERSION, SESSION_ORDER_VERSION, THREAD_MARKS_VERSION, WAITING_FOR_VERSION } from "./version.js"
import { WaitingMessageSchema } from "./waiting.js"
import { WaitingForSchema } from "./attention.js"

/** Only a fixed explanation travels. No transcript excerpt, model output or local path leaves the owner. */
export const TIDY_REASONS = [
  "The requested answer was delivered.",
  "The requested change was verified.",
  "The person confirmed the work is complete.",
] as const
export const TidyProposalSchema = z.lazy(() => z.object({
  thread: ThreadIdSchema,
  id: z.string().uuid(),
  activity: z.number().int().nonnegative(),
  createdAt: z.number().int().nonnegative(),
  reason: z.enum(TIDY_REASONS),
  notificationDelivery: z.enum(["inbox", "desktop", "silent"]).optional(),
}).strict())

/**
 * An account's Threads as every device lists them: one row per Session, keyed by Mako's own Session and Thread IDs,
 * which every store shares and a move keeps, and nothing that takes waking a machine or a Mac to read.
 *
 * Each Session has one owner (a device, or a cloud machine) and a generation that rises with every change of owner.
 * The owner reports its Sessions over the link it already has to the cloud (its runtime's `sessions` frame, link
 * version 5 on); the cloud adds where it runs from who sent it, and the account's object keeps one row per Session,
 * taking a report only at a generation at least the row's (one from another owner at the same generation is refused).
 * So a Session that moves is listed where it is, in transit while it's moving, and never twice. `GET /v1/sessions`
 * lists them with the account stream's number, and the stream says each change (`sessions-listed`,
 * `sessions-unlisted`), so a Session one device starts shows on every other at once. A device the cloud can't hear
 * from is said once, not on each of its rows (`QuietDeviceSchema`, `device-quiet`).
 */

/**
 * Where a Session stands, as a list shows it. `working`: a turn, queued work or work it left running in the background.
 * `waiting`: on a person, an approval or a question (`waitingOn` says which). `idle`: ready for the next message.
 * `failed`: its last turn failed. `moving`: released by its owner, not yet claimed where it's going.
 */
export const ListedStateSchema = z.enum(["working", "waiting", "idle", "failed", "moving"])
export type ListedState = z.infer<typeof ListedStateSchema>

const HarnessSchema = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/)

/**
 * A Session's Thread on its way between a device and the cloud, as its owner says it while it goes (link version 11 on):
 * `to`, where it's going; `step`, how far, in the owner's own word for its step (`packing`, `handing-over`, …); `since`,
 * when that step began, on the owner's clock. Said from the move's first step, while the row's `state` is still what it
 * was, until its new owner lists it, so every device sees a move from where it starts, not only once it's in transit.
 */
export const ListedMoveSchema = z.lazy(() => z
  .object({
    to: z.enum(["cloud", "device"]),
    step: z.string().regex(/^[a-z][a-z-]{0,31}$/),
    since: z.iso.datetime(),
  })
  .strict())
export type ListedMove = z.infer<typeof ListedMoveSchema>

const BranchSchema = z.string().min(1).max(256)

/**
 * What a checkout has checked out, as a rail shows it beside its project: a branch, the branch a rebase is replaying
 * onto, or a commit while detached (link version 12 on).
 */
export const ListedHeadSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("branch"), name: BranchSchema }).strict(),
  z.object({ kind: z.literal("rebasing"), name: BranchSchema }).strict(),
  z.object({ kind: z.literal("detached"), commit: z.string().regex(/^[0-9a-f]{7,64}$/) }).strict(),
]))
export type ListedHead = z.infer<typeof ListedHeadSchema>

/**
 * The project a Session is filed under on its owner's rail (link version 12 on): the project folder itself, which is
 * the Session's own folder or, for one working in a Thread's worktree, the folder that worktree was made from; and what
 * the project's own checkout has checked out, once its owner has read it.
 */
export const ListedProjectSchema = z.lazy(() => z
  .object({
    folder: z.string().min(1).max(1024),
    head: ListedHeadSchema.optional(),
    /**
     * The project's identity on every device (`@mako/host/contracts/project-identity`, link version 43 on): its
     * repository's remote, or a project folder's first repository with `/..` after it. Another device files the row
     * under its own folder of the same project by it; absent while its owner hasn't read it, and for a folder with none.
     */
    identity: z.string().min(1).max(300).optional(),
  })
  .strict())
export type ListedProject = z.infer<typeof ListedProjectSchema>

/** The most options an asking row carries, each a tap on the person's phone; the rest are answered in the Thread. */
export const LISTED_ASK_OPTIONS = 6

/**
 * What one of a Session's Fins asks the person, which its row waits on (link version 18 on): an Apex's Fins have no rows
 * of their own, so their asks are the Apex's. `under` is where the Session itself stands, and what its row says once
 * the ask is answered, so an answer is never heard as its turn finishing.
 */
export const ListedAskingSchema = z.lazy(() => z
  .object({
    /** The Fin, by Thread ID, and by the name its Apex gave it. */
    fin: ThreadIdSchema,
    name: z.string().min(1).max(200),
    /** The ask, by its owner's ID: an answer names it, so one given after the ask moved on answers nothing. */
    ask: z.string().min(1).max(600),
    options: z.array(z.string().min(1).max(80)).min(1).max(LISTED_ASK_OPTIONS).optional(),
    /** The option it recommends, by its place in `options`. */
    recommended: z.number().int().nonnegative().optional(),
    under: z.enum(["working", "idle", "failed"]),
    /** How many more of its Fins ask behind this one. */
    more: z.number().int().positive().max(10_000).optional(),
  })
  .strict())
export type ListedAsking = z.infer<typeof ListedAskingSchema>

/** The most Fins a row says: a tree's started budget. */
export const LISTED_FINS = 100
const finNote = z.string().max(200)
const finRef = finNote.min(1)

/** The Fins a queued one starts after, as a row says them, and the most it says of what an idle one waits on. */
export const LISTED_AFTER = 20
export const LISTED_WAITING_ON = 8

/** One thing an idle Fin waits on (`WaitingOn` in the host's contracts), its words cut to a row's length. */
const ListedWaitingOnSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("pull-request"),
      ref: finRef,
      repository: z.string().min(1).max(200).optional(),
      number: z.number().int().positive().optional(),
      until: z.enum(["checks", "review", "merge"]).optional(),
    })
    .strict(),
  z.object({ kind: z.literal("person"), what: finRef }).strict(),
  z.object({ kind: z.literal("other"), text: finRef }).strict(),
]))

/**
 * Where one of a Session's Fins stands, as its owner's roster says it (`ChildState` in the host's contracts): all that
 * the selectors every device draws it with read, without the ask a blocked one or a done one's decision carries, which
 * the row's `asking` says, or what a blocked or ended one still waits on, which none of them reads. A link of version
 * 19 says less of it (`FIN_STATES_VERSION`).
 */
export const ListedFinStateSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("queued"),
      reason: z.enum(["tree-running", "place-full", "device-offline"]),
      ahead: z.number().int().nonnegative(),
      /** The Fins it starts after that haven't finished, by name. */
      after: z.array(finNote).min(1).max(LISTED_AFTER).optional(),
      /** The one of them that failed or was stopped: it won't start, and its Apex decides. */
      held: finNote.optional(),
      /** Why it couldn't start once released. */
      refused: finNote.optional(),
      /** Its Apex is a Fin that was stopped: it waits until that Fin resumes. */
      apexStopped: z.literal(true).optional(),
    })
    .strict(),
  z.object({ kind: z.literal("starting"), step: z.enum(["placing", "preparing", "booting", "launching"]) }).strict(),
  z
    .object({
      kind: z.literal("working"),
      step: finNote.optional(),
      phase: finNote.optional(),
      /** Who answered its question, while it works on the answer. */
      answered: z.object({ by: z.enum(["lead", "person"]), answer: finNote }).strict().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("idle"),
      /** What its last report said it waits on, and when, on its owner's clock. */
      waitingOn: z.array(ListedWaitingOnSchema).max(LISTED_WAITING_ON).optional(),
      since: z.number().optional(),
    })
    .strict(),
  z.object({ kind: z.literal("blocked"), question: finNote, on: z.enum(["lead", "person", "approval"]) }).strict(),
  z
    .object({
      kind: z.literal("ended"),
      outcome: z.enum(["done", "failed", "stopped"]),
      reason: finNote.optional(),
      /** It was stopped with its work unfinished: it counts as failed. */
      unfinished: z.literal(true).optional(),
      /** What its finished work leaves to decide, and whose it is: the person's counts it as needing them. */
      decision: z.object({ question: finNote, on: z.enum(["lead", "person"]) }).strict().optional(),
    })
    .strict(),
]))
export type ListedFinState = z.infer<typeof ListedFinStateSchema>

/**
 * One of a Session's Fins as every device lists it (link version 19 on): an Apex's Fins have no rows of their own, so
 * its row says them, written by its owner alone and moving with it. Names and states only: a Fin's brief, reports and
 * transcript are read from the owner.
 */
export const ListedFinSchema = z.lazy(() => z
  .object({
    /** Its Thread, or for a start still held the Thread it will have. */
    thread: ThreadIdSchema,
    name: z.string().min(1).max(200),
    harness: HarnessSchema,
    title: z.string().max(200).optional(),
    state: ListedFinStateSchema,
    startedAt: z.iso.datetime(),
  })
  .strict())
export type ListedFin = z.infer<typeof ListedFinSchema>

/** The most of an Apex's plan a row carries; a longer one is cut at a line, and says so (`planCut`). */
export const LISTED_PLAN_CHARS = 8_000

/**
 * A deliberate Apex as its row says it (link version 31 on): its name, what it covers, when the person last read its
 * digest and its plan as it stands (its file, cut to `LISTED_PLAN_CHARS`), so every device draws its digest and
 * Overview while its owner is off, as last known. Said only on the row of the Apex's own conversation, by its owner
 * alone, whole each time anything of it changes. `at` is when it last changed, on the owner's clock: a list keeps the
 * newer of two it hears from the same owner at the same generation, so one that arrives late never takes the place of
 * what came after it. Its rules, memories and Fins' briefs stay with the owner.
 */
export const ListedApexSchema = z.lazy(() => z
  .object({
    name: z.string().min(1).max(60),
    /** Its description's first line: who it is and what it owns. */
    purpose: z.string().max(140).optional(),
    /**
     * Its whole description (link version 34 on), when it says more than its line: what it covers, what it doesn't,
     * whom to ask. Its first line is `purpose`'s.
     */
    description: z.string().max(741).optional(),
    /** When the person last read its digest, ms on the owner's clock: what came after is new. */
    seenAt: z.number().nonnegative().optional(),
    plan: z.string().max(LISTED_PLAN_CHARS).optional(),
    /** The plan was longer than a row carries: the rest is read from the owner. */
    planCut: z.literal(true).optional(),
    at: z.number().int().nonnegative(),
  })
  .strict())
export type ListedApex = z.infer<typeof ListedApexSchema>

/** Whether two rows say the same Apex. */
export function sameApex(left: ListedApex | undefined, right: ListedApex | undefined): boolean {
  return left === right || (left !== undefined && right !== undefined && left.at === right.at && JSON.stringify(left) === JSON.stringify(right))
}

/**
 * The Apex a row takes when its owner reports it again, at the same owner and generation: the one it holds while
 * that's newer (`at`) than what arrived, else what arrived. A report that says none takes it off (it's a Thread again).
 */
export function newerApex(held: ListedApex | undefined, arrived: ListedApex | undefined): ListedApex | undefined {
  if (!held || !arrived) return arrived
  return arrived.at < held.at ? held : arrived
}

/** The harnesses a Session ran in before its current one, oldest first, as its rail row wears them: at most this many. */
export const LISTED_LINEAGE = 8
const GenerationSchema = z.number().int().positive()

/** Where a Thread's work stands, as the person marks it: Linear's statuses, every device the same. */
export const ListedWorkStatusSchema = z.enum(["backlog", "in-progress", "in-review", "done"])
export type ListedWorkStatus = z.infer<typeof ListedWorkStatusSchema>

/** One Session as its owner says it: everything but where it runs, which the cloud knows from who said it. */
export const ReportedSessionSchema = z
  .object({
    /** Mako's Session and Thread IDs, the same in every store. */
    session: z.uuid(),
    thread: z.uuid(),
    threadTitle: z.string().max(200).optional(),
    /** The conversation every call to it names, on its owner. */
    conversation: z.string().min(1).max(128),
    harness: HarnessSchema,
    title: z.string().max(200).optional(),
    state: ListedStateSchema,
    /** What a `waiting` Session waits on, in a line: "Approve: npm test", "A question: which branch?". */
    waitingOn: z.string().max(200).optional(),
    /**
     * What a `waiting` Session waits on the person for (`attention.ts`): an approval, a question, or anything else. Said
     * by its owner, so no device reads it from `waitingOn`'s words (link version 10 on).
     */
    waitingFor: WaitingForSchema.optional(),
    /** The folder it works in, where it runs: a Thread moved from a device keeps the device's own path. */
    folder: z.string().max(1024).optional(),
    createdAt: z.iso.datetime(),
    /** When it last moved: a turn, a message, an answer. */
    activityAt: z.iso.datetime(),
    /** The owner's journal revision, for invalidating saved pages even when the activity clock is unchanged.
     * Compare for equality only within one placement. It never decides ownership, age or ordering. */
    displayRevision: z.number().int().nonnegative().optional(),
    /** Its owner's generation: the report counts only at one at least the listed row's. */
    generation: GenerationSchema,
    /**
     * The harness's own ID for its session, once it has one: what its records are kept by, so its history reads on any
     * device (link version 6 on).
     */
    nativeId: z.string().min(1).max(512).optional(),
    /**
     * A session Mako hasn't opened as a conversation, one a terminal or another app runs: how its owner opens it when
     * another device does, by the path its catalog reads it at (`mako:live-capture`), as `conversation` (link version 6 on).
     */
    capture: z.object({ path: z.string().min(1).max(4096) }).strict().optional(),
    /**
     * When what a list shows of it last changed, on its owner's clock (link version 9 on): a device that hears the row
     * knows how long the change took to reach it.
     */
    changedAt: z.iso.datetime().optional(),
    /** Its Thread on its way between a device and the cloud (`ListedMoveSchema`, link version 11 on). */
    move: ListedMoveSchema.optional(),
    /** The project its owner's rail files it under, and what that project has checked out (link version 12 on). */
    project: ListedProjectSchema.optional(),
    /** It works in a Thread's worktree, on this branch (link version 12 on). */
    worktree: z.object({ branch: BranchSchema }).strict().optional(),
    /** The harnesses it ran in before its current one, oldest first (link version 12 on). */
    lineage: z.array(HarnessSchema).min(1).max(LISTED_LINEAGE).optional(),
    /**
     * Its turn ended and it waits on work it left running, which wakes it when it settles: how many (link version 12
     * on). Said with `state: "working"`, which a list before it reads as at work.
     */
    background: z.number().int().positive().max(1_000).optional(),
    /**
     * When the person last sent it a message, on its owner's clock, from whichever device they sent it: its owner takes
     * every message in, so it's the one that knows (link version 14 on). Absent while they've sent none, and on a session
     * a terminal or another app runs. Every rail orders its projects by it (`promptedAt ?? createdAt`), so a project
     * moves when the person works there, never when an agent does, and in the same order on every device.
     */
    promptedAt: z.iso.datetime().optional(),
    /**
     * A session Mako hasn't opened (`capture`) that its harness's own app or terminal has open, with no turn running
     * there: said only with `state: "idle"`, as the hollow ring its owner's rail draws (link version 14 on).
     */
    openElsewhere: z.literal(true).optional(),
    /**
     * Its folder's origin on GitHub and the branch of it its worktree pushes to, once its owner has read them: what a
     * cloud Thread continuing it while its owner is off clones (`continues.ts`, link version 16 on).
     */
    repository: ContinueRepositorySchema.optional(),
    /**
     * The Session it was forked from, by Mako's Session ID (link version 17 on): every device names it a fork, so two
     * Sessions of a Thread with the same title, a fork and the one it came from, can be told apart at a glance.
     */
    forkOf: z.uuid().optional(),
    /** What one of its Fins asks the person, said with `state: "waiting"` (`ListedAskingSchema`, link version 18 on). */
    asking: ListedAskingSchema.optional(),
    /** Its Fins, as its owner's roster orders them (`ListedFinSchema`, link version 19 on); absent while it has none. */
    fins: z.array(ListedFinSchema).min(1).max(LISTED_FINS).optional(),
    /**
     * Its Session's place among its Thread's Sessions, as its owner's store keeps them: 0 the first, the newest the
     * highest (link version 22 on). Written only by the owner, which alone holds the Thread's group; a device showing
     * a Thread it doesn't hold ranks that Thread's rows by it, as it ranks a Thread it holds by its group. Absent from
     * a host before it, whose rows rank as they arrive.
     */
    order: z.number().int().min(0).max(100_000).optional(),
    /**
     * Where its Thread's work stands, as the person marked it on its owner (`backlog`, `in-progress`, `in-review`,
     * `done`; a merged pull request marks `done` too), and since when, ms (link version 29 on). Absent: no status.
     */
    tidy: TidyProposalSchema.optional(),
    doneRequest: z.uuidv4().optional(),
    workStatus: ListedWorkStatusSchema.optional(),
    workStatusAt: z.number().int().nonnegative().optional(),
    /** The person marked its Thread to read again (link version 29 on); opening it on any device reads it. */
    markedUnread: z.literal(true).optional(),
    /** Its deliberate Apex, on the row of the Apex's own conversation (`ListedApexSchema`, link version 31 on). */
    apex: ListedApexSchema.optional(),
  })
  .strict()
export type ReportedSession = z.infer<typeof ReportedSessionSchema>

/** Where a Session runs, as the cloud knows it from who reported it: a device's own runtime, or a cloud Thread's machine. */
export const RunsOnSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("device"), deviceId: z.uuid() }).strict(),
  z.object({ kind: z.literal("cloud"), threadId: ThreadIdSchema }).strict(),
]))
export type RunsOn = z.infer<typeof RunsOnSchema>

/**
 * One Session as every device lists it. Read leniently, unlike a report: a field a newer build adds is passed over by
 * an older one, which lists the rest.
 */
export const ListedSessionSchema = ReportedSessionSchema.extend({
  runsOn: RunsOnSchema,
  /** When the cloud last heard of it. */
  listedAt: z.iso.datetime(),
  /** Its Thread continuing in the cloud while its owner is off, as the account carries it (`continues.ts`); never reported. */
  continued: ListedContinueSchema.optional(),
  /**
   * Its Thread's newest cloud checkpoint, as the account keeps it (`device-checkpoints.ts`): when its device took it
   * (its clock) and when the account heard it (the account's); never reported. A continue goes on from it, so a Thread
   * at work, in the project folder or on a branch the remote lacks may continue all the same (`continueRefusal`).
   */
  checkpoint: z.object({ at: z.iso.datetime(), heardAt: z.iso.datetime() }).strip().optional().catch(undefined),
  /** Read leniently: Fins a newer build says in a way this one can't read are passed over, never the row. */
  fins: z.array(ListedFinSchema).min(1).max(LISTED_FINS).optional().catch(undefined),
  /** Read leniently too: an Apex a newer build says in a way this one can't read is passed over, never the row. */
  apex: ListedApexSchema.optional().catch(undefined),
  /**
   * A cloud Thread's Session whose machine runs on one of the person's own machines (its slots) rather than the cloud's:
   * that device's ID, as the account placed it. Absent for the cloud's, and from a cloud before it.
   */
  placedOn: z.uuid().optional().catch(undefined),
  /**
   * A Thread the public run API started: the name of the key that started it, as the account says it on every Session
   * of the run's Thread, its Fins' too ("via CI"). Never reported; absent from a cloud before it.
   */
  via: z.string().min(1).max(60).optional().catch(undefined),
}).strip()
export type ListedSession = z.infer<typeof ListedSessionSchema>

/**
 * A device the cloud hasn't heard from for longer than a reconnect takes (the cloud says when; two minutes): its
 * runtime's link closed, or its token ran out unrenewed (a Mac asleep or off the network), and it didn't come back.
 * `since` is when the cloud last heard from it. Its rows stand as it last reported them; a list doesn't show one of them
 * at work or waiting on a person, since nothing on a device that can't be reached runs or answers for anyone else. A
 * message to one waits in the account (`waiting.ts`).
 */
/**
 * Why a device went quiet, where it said so as it went (`going-quiet`): asleep, Mako quit, or signed out. A device that
 * said nothing (its link dropped: off, asleep without saying, or its network gone), or a reason this build doesn't know,
 * has none.
 */
export const QuietWhySchema = z.enum(["sleep", "quit", "sign-out"]).optional().catch(undefined)
export type QuietWhy = NonNullable<z.infer<typeof QuietWhySchema>>

export const QuietDeviceSchema = z.lazy(() => z.object({
  deviceId: z.uuid(),
  since: z.iso.datetime(),
  /** Why it went quiet, as it said going (`QuietWhySchema`). */
  why: QuietWhySchema,
  /** Its Mako takes a Thread continued in the cloud meanwhile as moved when it's back (link version 16 on): its Sessions may continue. */
  continues: z.literal(true).optional(),
}))
export type QuietDevice = z.infer<typeof QuietDeviceSchema>

/** A quiet device as the list says it, `continues` only when it takes a continue back, `why` only where it said. */
export function quietDevice(deviceId: string, since: string, continues: boolean, why?: QuietWhy): QuietDevice {
  const device: QuietDevice = { deviceId, since }
  if (continues) device.continues = true
  if (why) device.why = why
  return device
}

/** At most this many rows in one frame or event, well under a message's megabyte. */
export const LISTED_PER_FRAME = 200
/** An owner lists at most this many Sessions: its sync window's (a week's) and any older one at work. */
export const LISTED_PER_OWNER = 2_000

/**
 * One report of an owner's Sessions. `owned`, on the first report of each link (or a later one, when the owner couldn't
 * send it whole sooner), is every Session it lists, by ID and generation, and any row it listed before that it leaves
 * standing without listing it again: a row this owner listed before and doesn't name goes. `listed` are rows new or changed, at most
 * `LISTED_PER_FRAME`, the rest in the reports after it; `gone` are Sessions it no longer lists (closed, or older
 * than the list keeps).
 */
export const SessionsReportSchema = z.lazy(() => z
  .object({
    owned: z.array(z.object({ session: z.uuid(), generation: GenerationSchema }).strict()).max(LISTED_PER_OWNER).optional(),
    listed: z.array(ReportedSessionSchema).max(LISTED_PER_FRAME),
    gone: z.array(z.object({ session: z.uuid(), generation: GenerationSchema }).strict()).max(LISTED_PER_OWNER),
    /** When the owner sent it, on its clock (link version 9 on), for the gateway's log of how long a report took. */
    reportedAt: z.iso.datetime().optional(),
  })
  .strict())
export type SessionsReport = z.infer<typeof SessionsReportSchema>

/**
 * A cloud Thread its person archived (a return to the archive, `moves.ts`): ended in the cloud, its machine deleted, its
 * Sessions off the list, and kept, so every device shows it with the archived ones and a Mac can take it back. Written
 * by the Thread's own object, the one authority on whether it's archived; no device keeps an archive state of its own
 * for it.
 */
export const ArchivedThreadSchema = z.lazy(() => z
  .object({
    /** The cloud Thread, as `runsOn` names it. */
    thread: ThreadIdSchema,
    /** The archive's ID, the return to the archive that ended it (`moves.ts`): a Mac takes it back under the same. */
    move: z.uuid(),
    archivedAt: z.iso.datetime(),
    /** The device whose person archived it. */
    by: z.uuid().optional(),
    /** Its Sessions as the list showed them when it was archived. */
    sessions: z.array(ListedSessionSchema).max(LISTED_PER_FRAME),
  })
  .strip())
export type ArchivedThread = z.infer<typeof ArchivedThreadSchema>

/**
 * `GET /v1/sessions`: every listed Session of the account, and the account stream's number as they were read. A client
 * lists, then follows the stream after `seq`, and misses nothing between.
 */
export const SessionListingsSchema = z.lazy(() => z.object({
  sessions: z.array(ListedSessionSchema),
  seq: z.number().int().nonnegative(),
  /** Messages waiting for Sessions whose owner is off (`waiting.ts`), as they stood at `seq`. */
  waiting: z.array(WaitingMessageSchema).optional(),
  /** The account's devices that were quiet at `seq` (`QuietDeviceSchema`); the stream says each change after it (`device-quiet`). */
  quiet: z.array(QuietDeviceSchema).optional(),
  /** The account's archived cloud Threads, newest first, as they stood at `seq`. Absent from a gateway before archiving. */
  archived: z.array(ArchivedThreadSchema).optional(),
}))
export type SessionListings = z.infer<typeof SessionListingsSchema>

/** A Fin's state as link version 19 says it (`FIN_STATES_VERSION`): a stopped Fin's work reads as stopped, not unfinished. */
function finStateOf19(state: ListedFinState): ListedFinState {
  switch (state.kind) {
    case "queued":
      return { kind: "queued", reason: state.reason, ahead: state.ahead, ...(state.after && { after: state.after }), ...(state.held !== undefined && { held: state.held }) }
    case "working":
      return { kind: "working", ...(state.step !== undefined && { step: state.step }), ...(state.phase !== undefined && { phase: state.phase }) }
    case "idle":
      return { kind: "idle" }
    case "ended":
      return { kind: "ended", outcome: state.outcome, ...(state.reason !== undefined && { reason: state.reason }), ...(state.decision && { decision: state.decision }) }
    default:
      return state
  }
}

/**
 * The rows a link of `version` takes, each with only the fields that version knows: from link version 46, every one
 * whole; from 43, without proposals; from 42, without its project's identity; from 31, a listed Apex without the rest of its description; before 6 a gateway knows neither `capture` nor `nativeId`, so a Session Mako hasn't opened isn't listed there
 * and the rest go without their native IDs.
 */
export function rowsForLink(current: readonly ReportedSession[], version: number): ReportedSession[] {
  if (version >= TIDY_VERSION) return [...current]
  const given = current.map(({ tidy: _tidy, doneRequest: _request, ...older }) => older)
  if (version >= PROJECT_IDENTITY_VERSION) return given
  // Before version 43 a gateway knows no project identity: the row goes filed by its folder alone.
  const rows = given.map((row) => {
    if (row.project?.identity === undefined) return row
    const { identity: _identity, ...project } = row.project
    return { ...row, project }
  })
  if (version >= DISPLAY_REVISION_VERSION) return rows
  if (version >= APEX_LISTED_VERSION) {
    // Before version 34 a gateway knows a listed Apex's line alone: it goes without the rest of its description.
    return rows.map((row) => {
      const shorten = version < APEX_DESCRIPTION_VERSION && row.apex?.description !== undefined
      if (!shorten && row.displayRevision === undefined) return row
      const { displayRevision: _revision, ...older } = row
      if (shorten && row.apex) {
        const { description: _description, ...apex } = row.apex
        older.apex = apex
      }
      return older
    })
  }
  const kept: ReportedSession[] = []
  for (const row of rows) {
    if (row.capture && version < NATIVE_SESSIONS_VERSION) continue
    const older: ReportedSession = { ...row }
    delete older.displayRevision
    // Before version 31 a gateway knows no listed Apex: the row goes without it.
    delete older.apex
    if (version >= THREAD_MARKS_VERSION) {
      kept.push(older)
      continue
    }
    // Before version 29 a gateway knows no Thread marks: the row goes without them.
    delete older.workStatus
    delete older.workStatusAt
    delete older.markedUnread
    if (version >= SESSION_ORDER_VERSION) {
      kept.push(older)
      continue
    }
    // Before version 22 a gateway knows no `order`: the row goes without, and ranks where it arrives.
    delete older.order
    if (version >= FIN_STATES_VERSION) {
      kept.push(older)
      continue
    }
    // At version 19 a gateway knows each Fin's state as 19 said it, and refuses a row saying more.
    if (version >= FINS_VERSION) {
      if (older.fins) older.fins = older.fins.map((fin) => ({ ...fin, state: finStateOf19(fin.state) }))
      kept.push(older)
      continue
    }
    // Before version 19 a gateway knows no `fins`: the row says nothing of its Session's Fins but their asks.
    delete older.fins
    if (version >= ASKING_VERSION) {
      kept.push(older)
      continue
    }
    // Before version 18 a gateway knows no `asking`: the row stands where its Session does under its Fins' asks.
    if (older.asking) {
      older.state = older.asking.under
      delete older.waitingOn
      delete older.waitingFor
      delete older.asking
    }
    if (version >= FORKS_VERSION) {
      kept.push(older)
      continue
    }
    // Before version 17 a gateway knows no `forkOf` (a fork reads as any other Session).
    delete older.forkOf
    if (version >= CONTINUE_VERSION) {
      kept.push(older)
      continue
    }
    // Before version 16 a gateway knows no `repository` (nothing continues it while its owner is off).
    delete older.repository
    if (version >= PROMPTED_VERSION) {
      kept.push(older)
      continue
    }
    // Before version 14 a gateway knows no `promptedAt` (a rail ranks the row by its start) and no `openElsewhere` (the
    // row reads idle); before 12, none of what a rail shows (the row's `state` still says it's at work); before 11, no
    // `move` (the row says `moving` once the Thread is in transit); before 10, no `waitingFor` (it reads `waitingOn`'s
    // words); before 9, no `changedAt`; before 6, no native IDs either.
    delete older.promptedAt
    delete older.openElsewhere
    if (version < RAIL_VERSION) {
      delete older.project
      delete older.worktree
      delete older.lineage
      delete older.background
    }
    if (version < MOVES_VERSION) delete older.move
    if (version < WAITING_FOR_VERSION) delete older.waitingFor
    if (version < NUMBERED_LIVE_VERSION) delete older.changedAt
    if (version < NATIVE_SESSIONS_VERSION) delete older.nativeId
    kept.push(older)
  }
  return kept
}

/**
 * Whether a report about a Session may replace its row, by the one-owner rule: a higher generation always does (the
 * Session changed hands since), the same one only from the same owner, a lower one never. A row nobody listed yet takes
 * any report.
 */
export function mayReplace(row: Pick<ListedSession, "generation" | "runsOn"> | undefined, report: { generation: number; runsOn: RunsOn }): boolean {
  if (!row) return true
  if (report.generation !== row.generation) return report.generation > row.generation
  return sameRunsOn(row.runsOn, report.runsOn)
}

/** Whether two checkouts have the same checked out. */
export function sameHead(left: ListedHead | undefined, right: ListedHead | undefined): boolean {
  if (!left || !right) return left === right
  if (left.kind === "detached") return right.kind === "detached" && left.commit === right.commit
  return right.kind !== "detached" && right.kind === left.kind && right.name === left.name
}

function sameAsking(left: ListedAsking | undefined, right: ListedAsking | undefined): boolean {
  return left === right || (left !== undefined && right !== undefined && JSON.stringify(left) === JSON.stringify(right))
}

/** Whether two rows say the same Fins, in the same order and standing. */
export function sameFins(left: readonly ListedFin[] | undefined, right: readonly ListedFin[] | undefined): boolean {
  return left === right || (left !== undefined && right !== undefined && JSON.stringify(left) === JSON.stringify(right))
}

export function sameRunsOn(left: RunsOn, right: RunsOn): boolean {
  return left.kind === "device" ? right.kind === "device" && left.deviceId === right.deviceId : right.kind === "cloud" && left.threadId === right.threadId
}

/**
 * Whether two rows would show the same, so a change a list wouldn't show tells nobody. When it was heard isn't compared.
 * `activityAt` is: an owner says it alone at most once a minute, and with any other change at once, so a row that
 * differs here moved something a list shows.
 */
export function sameListed(left: ListedSession | undefined, right: ListedSession): boolean {
  return (
    left !== undefined &&
    left.session === right.session &&
    left.thread === right.thread &&
    left.threadTitle === right.threadTitle &&
    left.conversation === right.conversation &&
    left.order === right.order &&
    left.harness === right.harness &&
    left.title === right.title &&
    left.state === right.state &&
    left.waitingOn === right.waitingOn &&
    left.waitingFor === right.waitingFor &&
    sameAsking(left.asking, right.asking) &&
    sameFins(left.fins, right.fins) &&
    left.folder === right.folder &&
    left.createdAt === right.createdAt &&
    left.activityAt === right.activityAt &&
    left.displayRevision === right.displayRevision &&
    left.generation === right.generation &&
    left.nativeId === right.nativeId &&
    left.capture?.path === right.capture?.path &&
    left.move?.to === right.move?.to &&
    left.move?.step === right.move?.step &&
    left.project?.folder === right.project?.folder &&
    left.project?.identity === right.project?.identity &&
    sameHead(left.project?.head, right.project?.head) &&
    left.worktree?.branch === right.worktree?.branch &&
    (left.lineage ?? []).join("\0") === (right.lineage ?? []).join("\0") &&
    left.background === right.background &&
    left.promptedAt === right.promptedAt &&
    left.openElsewhere === right.openElsewhere &&
    left.repository?.url === right.repository?.url &&
    left.repository?.branch === right.repository?.branch &&
    left.forkOf === right.forkOf &&
    left.tidy?.id === right.tidy?.id &&
    left.doneRequest === right.doneRequest &&
    left.workStatus === right.workStatus &&
    left.workStatusAt === right.workStatusAt &&
    left.markedUnread === right.markedUnread &&
    sameApex(left.apex, right.apex) &&
    left.continued?.op === right.continued?.op &&
    left.continued?.phase === right.continued?.phase &&
    left.continued?.reason === right.continued?.reason &&
    left.checkpoint?.at === right.checkpoint?.at &&
    sameRunsOn(left.runsOn, right.runsOn)
  )
}
