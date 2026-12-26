import { z } from "zod"
import { localWords } from "./computer-words.js"
import { TREE_FINS_OPEN } from "./tree-notices.js"

/**
 * A Thread moving from the place that owns it to another: the cloud, or another of the person's devices
 * (`MoveDestination`). The owner releases it first, in its own store; from then nobody runs it until the destination
 * answers. One keeper holds that answer: for each move it records a claim (the destination owns the Thread's Sessions
 * now, each one generation on) or a refusal (it never claimed and never will), whichever comes first, and answers
 * every later ask with the same. For the cloud the keeper is the gateway's Thread; for a device it's that device's own
 * Thread store. No timeout settles a move either way: an owner that lost the answer asks again by the move's id.
 *
 * What the move carries travels by its own contracts: the checkout as a checkpoint (`MoveCheckpointSchema`, kept by
 * its hash beside the records the destination reads) and each Session's native records through the records routes:
 * the cloud Thread's records for the cloud, temporary files or the owner's originals for a device (`DEVICE_MOVES_VERSION`).
 */

/**
 * Where a move goes: the cloud, or one of the account's devices by its ID (`name`, as the account lists it, only for
 * what's said). Every step of a move is the same either way; only the keeper and where the bytes wait differ.
 */
export const MoveDestinationSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("cloud") }).strict(),
  z.object({ kind: z.literal("device"), device: z.uuid(), name: z.string().min(1).max(200).optional() }).strict(),
]))
export type MoveDestination = z.infer<typeof MoveDestinationSchema>

/**
 * The version of moves between devices a host speaks, said in what it answers of itself (`moves` in
 * `mako:agents-capabilities`): 1 takes a Thread from another device of the account (`mako:move-ready` with its `from`,
 * `mako:move-hand-over`, `mako:move-answer`, `mako:move-refuse`), reading its bytes from that device's originals; 2
 * takes one of a project folder of several repositories too (`from.project`), and refuses a harness that isn't signed
 * in before anything is released. A device that says none takes no move until it's updated, and one that says 1 takes
 * a Thread of one repository only. Version 3 accepts required files on the device runtime link.
 */
export const DEVICE_MOVES_VERSION = 3
export const DEVICE_MOVES_TRANSFER = 3

/** The oldest version of device moves that takes a project folder of several repositories (`DEVICE_MOVES_VERSION`). */
export const DEVICE_MOVES_PROJECTS = 2

/**
 * A Thread's place in a tree of agents, as whoever weighs a move of it knows it: the Fins it leads, each as it stands
 * (`ChildState` on its device, `ListedFinState` on its row) and whether it reports through the account (`reports`: a
 * Fin on another device the account keeps a record of, or one in the cloud, whose reports reach its Apex wherever the
 * Apex runs), and the Apex that leads it, if one does (`away`: that Apex runs on another device).
 */
export type TreePlace = {
  fins?: ReadonlyArray<{ state: { kind: string }; reports?: "account" }>
  apex?: { title?: string; away?: true }
}

/**
 * Why a move would cut a tree (`treeCut`): the Thread leads `open` Fins that haven't ended and can't report to it where
 * it goes (`elsewhere` more that can), or it's a Fin of `apex`.
 */
export type TreeCut = { kind: "open-fins"; open: number; elsewhere?: number } | { kind: "fin"; apex?: string; away?: true }

/**
 * The one rule for moving a Thread that's part of a tree of agents: it moves only when the move wouldn't cut the tree.
 * A tree's record (who leads whom, each report, each answer that waits) is kept where its Apex runs. A move that
 * `carries` its tree takes the record of each Fin that reports through the account with it (`MoveCarry.tree`, link
 * version 36, `APEX_TREE_MOVE_LINK_VERSION`), and the account delivers those Fins' reports to wherever the Apex's
 * Session runs, so they don't keep it here: a Mac that sleeps no longer pins an Apex whose Fins work elsewhere. A Fin
 * on this device does, since its reports reach its Apex only here; so does every open Fin when the move can't carry
 * its tree. A Fin doesn't move apart from its Apex, since it would arrive as a Thread of nobody's and could never
 * report. Every way a Thread leaves its device asks this: the person's move, an agent's, a handoff as the device quits
 * or goes off, and a continue pressed while it's off. Undefined when the Thread may go.
 */
export function treeCut(place: TreePlace, carries = false): TreeCut | undefined {
  if (place.apex) return { kind: "fin", ...place.apex.title && { apex: place.apex.title }, ...place.apex.away && { away: true as const } }
  const open = (place.fins ?? []).filter((fin) => fin.state.kind !== "ended")
  const pinned = carries ? open.filter((fin) => fin.reports !== "account") : open
  const elsewhere = open.length - pinned.length
  return pinned.length ? { kind: "open-fins", open: pinned.length, ...(elsewhere && { elsewhere }) } : undefined
}

/**
 * A cut as a move is refused with it: what is so, and what clears it. Said by the device that holds the tree in its
 * own words for itself ("this Mac"); said of it from another device (a phone asking its Mac to move a Thread) with
 * `device`, its name.
 */
export function treeCutWords(cut: TreeCut, device?: string): string {
  // A device's name and a Thread's title are the person's own words: only Mako's sentence takes the computer's.
  const here = device ?? localWords("this Mac")
  if (cut.kind === "fin") {
    if (cut.away) return `This Thread is a Fin of a Thread on another device. Its reports reach that Thread from ${here}, so it stays ${device ? "there" : "here"}.`
    return `This Thread is ${cut.apex ? `one of "${cut.apex}"'s Fins` : "a Fin"}. It reports to the Thread that started it on ${here}, so it stays where that Thread is.`
  }
  // Fins that work elsewhere go with it; only those whose reports reach it here keep it.
  const others = cut.elsewhere ? ` Its ${cut.elsewhere === 1 ? "Fin" : `${cut.elsewhere} Fins`} elsewhere would go with it.` : ""
  return cut.open === 1
    ? `This Thread leads a Fin that hasn't ended, and its reports reach it only on ${here}. It can move once that Fin finishes or is stopped.${others}`
    : `This Thread leads ${cut.open} Fins that haven't ended, and their reports reach it only on ${here}. It can move once they finish or are stopped.${others}`
}

/** The largest checkpoint a move carries: under a request body's limit at the gateway. */
export const MOVE_CHECKPOINT_MAX_BYTES = 96 * 1024 * 1024

const CommitSchema = z.string().regex(/^[0-9a-f]{40,64}$/)

/**
 * A checkout as it stands, as one Git bundle: its commits the remote lacks, a commit whose tree is its index and one
 * whose tree is its files (untracked ones included, ignored ones never), each on HEAD. Named by the bundle's SHA-256.
 */
export const MoveCheckpointSchema = z.object({
  version: z.literal(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  bytes: z.number().int().positive().max(MOVE_CHECKPOINT_MAX_BYTES),
  head: CommitSchema,
  /** The branch checked out, or none for a detached HEAD. */
  branch: z.string().min(1).max(250).optional(),
  index: CommitSchema,
  work: CommitSchema,
}).strict()
export type MoveCheckpoint = z.infer<typeof MoveCheckpointSchema>

/**
 * A move's carry, named by its SHA-256 and kept beside the checkpoints: one Git bundle whose single commit
 * (`refs/mako/carry`) holds the manifest (`carry.json`, `MoveCarrySchema`), the Thread's file history
 * (`history.json`) and the bytes of each file outside its folder (`outside/<absolute path>`). Apart from the
 * checkout's bundle, which is staged ahead and proven unchanged at the hand-over.
 */
export const MoveCarryRefSchema = z.lazy(() => z.object({
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  bytes: z.number().int().positive().max(MOVE_CHECKPOINT_MAX_BYTES),
}).strict())
export type MoveCarryRef = z.infer<typeof MoveCarryRefSchema>

/** The most bytes a carry takes from outside the Thread's folder: one file, and every one. */
export const MOVE_OUTSIDE_FILE_BYTES = 8 * 1024 * 1024
export const MOVE_OUTSIDE_BYTES = 64 * 1024 * 1024

export const CarriedPathSchema = z.string().min(2).max(4_096).regex(/^\/(?!.*(^|\/)\.\.?(\/|$))[^\0]*[^/]$/, "an absolute path")

/** An incoming repository path is mapped below a local checkout before it can be used. */
const RepositoryPath = z.lazy(() => z.union([CarriedPathSchema, z.string().max(4096).regex(/^(?:[a-zA-Z]:[\\/]|\\\\[^\\/]+[\\/])(?!(?:.*[\\/])?\.{1,2}(?:[\\/]|$))[^\0:]*[^\0:\\/ ]$/)]))

/** A repository of the Thread's checkout: where it is, what its remote is, and its checkout as the move took it. */
export const MoveCarryRepositorySchema = z.lazy(() => z.object({
  path: RepositoryPath,
  /** Its GitHub repository, which a machine clones it from: absent for the first, which the cloud Thread names. */
  url: z.string().max(200).optional(),
  branch: z.string().min(1).max(250).optional(),
  checkpoint: MoveCheckpointSchema,
}).strict())
export type MoveCarryRepository = z.infer<typeof MoveCarryRepositorySchema>

/** A file outside the Thread's folder, as the carry holds it: its bytes are `outside/<path>` in the carry's tree. */
export const MoveOutsideFileSchema = z.lazy(() => z.object({
  path: CarriedPathSchema,
  kind: z.enum(["file", "executable", "symlink"]),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  bytes: z.number().int().nonnegative().max(MOVE_OUTSIDE_FILE_BYTES),
  /** How the Thread used it: wrote it, or only read it. */
  access: z.enum(["read", "write"]),
}).strict())
export type MoveOutsideFile = z.infer<typeof MoveOutsideFileSchema>

/**
 * Why a path the Thread used didn't come: a secret's; past the size a move carries; somewhere the other side can't hold
 * it at the same path; unreadable; or the cloud's machines are older than carries.
 */
/** Why a path stayed behind (`MoveLeftSchema`). */
export const MoveLeftWhySchema = z.enum(["secret", "too-large", "elsewhere", "unreadable", "folder", "older-cloud"])
export type MoveLeftWhy = z.infer<typeof MoveLeftWhySchema>

export const MoveLeftSchema = z.lazy(() => z.object({
  path: RepositoryPath,
  why: MoveLeftWhySchema,
}).strict())
export type MoveLeft = z.infer<typeof MoveLeftSchema>

/**
 * What a move carries, the one answer to it: the Thread's folder, every repository of its checkout (the first is the
 * one the move's own checkpoint names), every file outside its folder, what was left and why, and whether its file
 * history came. `gone`: files outside it the Thread had carried in and removed, which the way back removes too.
 */
export const MoveCarrySchema = z.lazy(() => z.object({
  version: z.literal(1),
  folder: RepositoryPath,
  repositories: z.array(MoveCarryRepositorySchema).min(1).max(32),
  outside: z.array(MoveOutsideFileSchema).max(10_000),
  gone: z.array(CarriedPathSchema).max(10_000).default([]),
  left: z.array(MoveLeftSchema).max(10_000).default([]),
  history: z.boolean(),
  /**
   * It carries its tree (`tree.json`, `MoveTreeSchema`): the records of the Fins it leads that report through the
   * account, as its Apex's device kept them. Said only when it does, so a carry without one reads on a build before.
   */
  tree: z.literal(true).optional(),
}).strict())
export type MoveCarry = z.infer<typeof MoveCarrySchema>

/** The most Fins' records one carry takes: as many as one tree has open. */
export const MOVE_TREE_FINS = TREE_FINS_OPEN

/**
 * A moving Apex's tree as its carry holds it (`tree.json`): the record of each Fin it leads that reports through the
 * account, as its Apex's host keeps it, read again by the host it arrives at before anything is kept. The protocol
 * reads none of it: what a Fin's record is, is the host's.
 */
export const MoveTreeSchema = z.lazy(() => z.object({
  fins: z.array(z.json()).max(MOVE_TREE_FINS),
}).strict())
export type MoveTree = z.infer<typeof MoveTreeSchema>

/** The most operations one hand-over carries: an arrival, and a start, a continued turn and a few waiting messages per Session. */
export const MOVE_HANDOVER_OPERATIONS = 1_024

/** How much of a device's own record of the move the gateway keeps for the way back: its handoff, as it wrote it. */
export const MOVE_HANDOFF_BYTES = 64 * 1024

/** A device's ask that the cloud take the Thread it released: the Sessions it carries, at the generations released. */
export const MoveClaimRequestSchema = z.lazy(() => z.object({
  /** The device's own Thread, by the id its store gave it. */
  thread: z.uuid(),
  sessions: z.array(z.object({ id: z.uuid(), generation: z.number().int().positive() }).strict()).min(1).max(256),
  /** The device's handoff whole, kept as it was sent and given back on the way home. */
  handoff: z.json(),
}).strict())
export type MoveClaimRequest = z.infer<typeof MoveClaimRequestSchema>

/**
 * A device's move handed to the cloud once the device has sent everything only it has (the checkout, each Session's
 * records) and released the Thread: from then the cloud carries the move through, as the Thread's one owner, and the
 * device needn't stay awake for it. The Thread's object runs `operations` in order, each through the Thread's own
 * queue to its machine: the first is the machine's arrival (`MOVE_ARRIVAL_OP`); once it's answered the object claims
 * the move with `claim` (or, if the machine can't take the Thread, refuses it); then each of the rest, each retried
 * until its machine answers. Every operation is the device's, encoded as it would have sent it (`encodeOperation`),
 * under an id of the move's, so a repeat reaches the same end. Posted again, the first stands.
 */
export const MoveHandOverRequestSchema = z.lazy(() => z.object({
  claim: MoveClaimRequestSchema,
  operations: z.array(z.string().min(1)).min(1).max(MOVE_HANDOVER_OPERATIONS),
}).strict())
export type MoveHandOverRequest = z.infer<typeof MoveHandOverRequestSchema>

/** What a hand-over's operations may be: the arrival first, then the starts, the turns continued and the messages that waited. */
export const MOVE_ARRIVAL_OP = "host.move-arrive"
export const MOVE_HANDOVER_OPS: readonly string[] = [MOVE_ARRIVAL_OP, "host.live-start", "host.live-continue-turn", "host.live-prompt"]

/**
 * How a hand-over stands in the cloud: `arriving` (its machine takes the checkout and the records; nothing's claimed),
 * `running` (claimed: the rest of its operations go), `done`, `refused` (the machine couldn't take the Thread, so the
 * move was refused and the device takes it back), or `failed` (claimed, but an operation after the arrival kept
 * failing: the Thread is the cloud's, and the person's next call starts it again). `step` is the operation now.
 */
export const MoveHandOverStateSchema = z.lazy(() => z.object({
  move: z.uuid(),
  phase: z.enum(["arriving", "running", "done", "refused", "failed"]),
  step: z.number().int().nonnegative(),
  of: z.number().int().positive(),
  since: z.number(),
  attempt: z.number().int().nonnegative(),
  lastError: z.string().optional(),
  endedAt: z.number().optional(),
}).strict())
export type MoveHandOverState = z.infer<typeof MoveHandOverStateSchema>

/** How long a device's ask for a move's answer is held open for it at most, in ms. */
export const MOVE_ANSWER_WAIT_MS = 25_000

/** The longest reason a refusal, a cancel or a give-back carries: a sentence, not a stack. */
export const MOVE_REASON_MAX = 2_000

export const MoveRefuseRequestSchema = z.lazy(() => z.object({ reason: z.string().min(1).max(MOVE_REASON_MAX) }).strict())

/** What the gateway recorded for a move: the claim, each Session one generation on, or the refusal. */
export const MoveAnswerSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("claimed"),
    move: z.uuid(),
    at: z.number(),
    sessions: z.array(z.object({ id: z.uuid(), generation: z.number().int().positive() }).strict()),
  }).strict(),
  z.object({ kind: z.literal("refused"), move: z.uuid(), at: z.number(), reason: z.string() }).strict(),
]))
export type MoveAnswer = z.infer<typeof MoveAnswerSchema>

/**
 * A cloud Thread going back to the device it came from: a move the other way, by the same rules. The device asks the
 * gateway to begin the return; from then the Thread takes no work but its machine's departure (`RETURN_DEPARTURE_OP`).
 * The machine packs up only once nothing in it works: its checkout as a checkpoint and each Session's records, beside
 * the Thread's records. The device then asks the gateway to record the Thread released, with what the machine packed:
 * from then nothing runs it in the cloud. The device takes it (`returned`; the machine goes) or, unable to, gives it
 * back (`given-back`; the machine runs it again). Before the release the device can cancel (`cancelled`).
 *
 * The gateway keeps one record per return, which only goes forward: `returning`, then `cancelled` or `released`, then
 * `given-back` or `returned`. A step asked again is answered with the record as it stands; a step the record has gone
 * past is refused with it. One return runs at a time per Thread.
 *
 * Archiving a cloud Thread is a return whose destination is the archive (`to: "archive"`), by the person's word from any
 * of the account's devices: begun only while nothing in it works and nothing moves it, packed the same way, released,
 * then `archived`: its machine is deleted, its Sessions leave the account's list, and what the machine packed is kept
 * with its records, so a Mac can take it back later (`done`, as any return ends: `returned`). One whose machine has
 * nothing to pack, or can't start, is archived from `returning`, keeping its records and the cloud's newest save of its
 * checkout, if it has one. An archived Thread takes no
 * work. Any Thread of the cloud's may be archived; only one that came from a device, packed, goes back to one.
 */

/** The operation a Thread takes while it's returning: its machine's departure, and nothing else. */
export const RETURN_DEPARTURE_OP = "host.move-depart"

/**
 * The titles of the gateway's `fenced` refusals of a cloud Thread that a return ended for good: it went back to a
 * device, or to the archive. Every call for it is refused so from then, and only an archive's restore lifts that one.
 * A refusal says no more than its title: neither which device took the Thread back, nor the return's phase as data.
 * A fence while a return is under way (`returning`, `released`) has other titles and isn't final, since that
 * return can still be cancelled or given back.
 */
export const RETURN_FENCE_TITLES = {
  returned: "This Thread went back to its device, which runs it now",
  archived: "This Thread is archived: restore it to work in it again",
} as const
export type ReturnFence = keyof typeof RETURN_FENCE_TITLES

/** Which return ended a cloud Thread for good, by a `fenced` refusal's title; undefined for any other fence. */
export function finalReturnFence(title: string): ReturnFence | undefined {
  if (title === RETURN_FENCE_TITLES.returned) return "returned"
  if (title === RETURN_FENCE_TITLES.archived) return "archived"
  return undefined
}

/** Each unit of a session's records by its key, at the version its sender holds: what the taker must hold at least. */
export const ReturnHoldingsSchema = z.lazy(() => z.record(z.string().min(1).max(4_096), z.number().int().min(-1)))

/** What a machine packed for the way back: its checkout and, per Session, what it sent of its records. */
export const ReturnDepartureSchema = z.lazy(() => z.object({
  checkpoint: MoveCheckpointSchema,
  sessions: z.array(z.object({ harness: z.string().min(1).max(64), nativeId: z.string().min(1).max(256), holdings: ReturnHoldingsSchema }).strict()).min(1).max(256),
  /** What else it packed (`MoveCarryRefSchema`): its other repositories, the files outside its folder, its file history. */
  carry: MoveCarryRefSchema.optional(),
}).strict())
export type ReturnDeparture = z.infer<typeof ReturnDepartureSchema>

/**
 * A return to the archive, and who asked: the device whose person archived the Thread. Absent from a return to the
 * device, whose record never had it.
 */
const ArchiveMarkSchema = { to: z.literal("archive").optional(), by: z.uuid().optional() }

export const ReturnStateSchema = z.lazy(() => z.discriminatedUnion("phase", [
  z.object({ phase: z.literal("returning"), move: z.uuid(), at: z.number(), ...ArchiveMarkSchema }).strict(),
  z.object({ phase: z.literal("cancelled"), move: z.uuid(), at: z.number(), reason: z.string(), ...ArchiveMarkSchema }).strict(),
  z.object({ phase: z.literal("released"), move: z.uuid(), at: z.number(), departure: ReturnDepartureSchema, ...ArchiveMarkSchema }).strict(),
  z.object({ phase: z.literal("given-back"), move: z.uuid(), at: z.number(), reason: z.string(), departure: ReturnDepartureSchema, ...ArchiveMarkSchema }).strict(),
  /**
   * Archived: its machine deleted, its Sessions off the account's list, what the machine packed kept for a Mac to take.
   * Without a departure when its machine had nothing to pack, or couldn't start and no save of it reached the cloud;
   * one that couldn't start keeps its newest save as its departure.
   */
  z.object({ phase: z.literal("archived"), move: z.uuid(), at: z.number(), departure: ReturnDepartureSchema.optional(), to: z.literal("archive"), by: z.uuid().optional() }).strict(),
  z.object({ phase: z.literal("returned"), move: z.uuid(), at: z.number(), departure: ReturnDepartureSchema, ...ArchiveMarkSchema }).strict(),
]))
export type ReturnState = z.infer<typeof ReturnStateSchema>

/** A return's beginning: to its device (the default), or to the archive. */
export const ReturnBeginRequestSchema = z.lazy(() => z.object({ to: z.literal("archive").optional() }).strict())
export type ReturnBeginRequest = z.infer<typeof ReturnBeginRequestSchema>

export const ReturnReleaseRequestSchema = z.lazy(() => z.object({ departure: ReturnDepartureSchema }).strict())
export const ReturnReasonRequestSchema = z.lazy(() => z.object({ reason: z.string().min(1).max(MOVE_REASON_MAX) }).strict())
