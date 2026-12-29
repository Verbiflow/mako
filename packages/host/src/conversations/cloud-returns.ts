import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readdir, readFile, rename, rm, rmdir } from "node:fs/promises"
import { dirname, join, normalize } from "node:path"
import { commonFolder, nameOf } from "../base/path-style.js"
import { projectMembers } from "./placed-checkouts.js"
import { z } from "zod"
import type { Git } from "@mako/git"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { MoveTreeSchema, MoveCheckpointSchema, ReturnDepartureSchema, type MoveTree, type MoveCheckpoint, type MoveCarryRepository, type ReturnState } from "@mako/protocol/moves"
import type { ArchivedThread, ListedSession } from "@mako/protocol/thread-listing"
import { describeGatewayFailure } from "@mako/protocol/gateway-http"
import { describeSync, withFreshLink, type ReceivedRecords, type ReceivingSession, type RecordsLink, type StagedRecords } from "@mako/sessions/record-sync"
import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { ReturnFixSchema, ReturnProjectMissingSchema, type ReturnLanded, type ReturnWaitsOn, type ThreadReturnOptions, type ThreadReturnOutcome, type ThreadReturnStep } from "../contracts/cloud-threads.js"
import { OutdatedRestoreSchema } from "../contracts/restore-plan.js"
import { decodeRuntimeValue, type EncodedValue } from "../contracts/runtime-value.js"
import { HandoffSchema, MoveIdSchema, RuntimeIdSchema, type ClaimReceipt, type ExecutionOwner, type Handoff, type MoveId, type SessionExecution } from "../contracts/thread-execution.js"
import { SessionIdSchema, ThreadIdSchema, type Actor, type SessionId, type ThreadId } from "../contracts/thread-identity.js"
import type { CloudAccount } from "../usage/index.js"
import type { PathMap, ThreadFileHistory } from "@mako/protocol"
import { discardWorktree, createMoveWorktree, CreatedCheckoutSchema, initialCheckout, type CreatedCheckout, verifyReturningWorktree, verifyMoveCheckpoint, prepareProjectCheckpoints, type ProjectCheckpoint, captureMoveCheckpoint, openCarry, planOutsideReturn, MoveCheckpointError, ProjectMissingError, returnOutside, sameCheckout, type CarriedNotes, type OpenedCarry, type OutsideReturned, type ReadyForReturn, type RemadeWorktree } from "../workspaces/index.js"
import { cloudRuntimeOf, MovePlanSchema, namedUuid, onBranchHere, repositoriesHere, unplaced } from "./cloud-moves.js"
import { bundled, heldThere, onlyFirst, projectBefore, UNSENT, withoutOne } from "./continued-checkout.js"
import type { cloudRootOf } from "../contracts/cloud-folder.js"
import { mapHere, placedInCloud, placesHere, thereOf } from "./cloud-place.js"
import type { CloudWorktrees } from "./cloud-worktrees.js"
import { localWords } from "@mako/protocol/computer-words"

/**
 * A Thread of this Mac's that moved to the cloud, coming back: a move the other way, by the same rules. One owner
 * throughout: the cloud Thread stops taking work before its machine packs, and records itself released before this
 * Mac changes anything; this Mac claims the Thread in its own store only once the checkout and every Session's records
 * are here. Step by step:
 *
 * 1. The cloud begins the return: its Thread takes no work but its machine's departure from now.
 * 2. The machine packs (`mako:move-depart`): only once nothing in the Thread works, it releases the Thread in its own
 *    store toward this Mac, so nothing there runs it from then, and sends the checkout as a checkpoint and each
 *    Session's records with what went of them.
 * 3. The cloud records the Thread released, with what the machine packed: nothing runs it in the cloud from now.
 * 4. This Mac keeps its worktree again as it is right then, computes each merge, checks the saved state before
 *    replacing any files and writes each Session's records into
 *    its harness's store, holding at least what went. Only what this Mac sent forward comes back to its place.
 * 5. This Mac claims the Thread in its own store, each Session one generation on, and its conversations stop being
 *    the cloud's. The cloud is told the return is done, and ends the machine.
 *
 * What this Mac must have to take the Thread is made sure of before the cloud lets go: its worktree is a checkout Git
 * reads (made ready again from its project if the project moved or the folder went, `ThreadWorktreeService.
 * readyForReturn`), and kept as it is (4's copy) while the machine packs. A Thread whose project isn't on this Mac is
 * refused before the cloud is asked anything, and one whose worktree can't be kept cancels at 3: it goes on in the cloud.
 *
 * A failure before 3 cancels the return. One after 3 and before 5 restores only a proven checkout, retaining
 * the saved copies on ambiguity, and gives the Thread back to the cloud. Either way the machine, which released
 * the Thread as it packed, is told to take it back (`mako:move-stay`) before the return counts as stayed. An answer the
 * cloud didn't give is asked for again, never guessed: until it's heard, the Thread runs nowhere (`unsettled`, waiting
 * on the cloud). So is work of this Mac's after the cloud let go that isn't a refusal (recording the claim), waiting on
 * this Mac. One Thread has one return open at a time: asked back again under another id, the open one goes on. Each
 * step's plan is written first (`<data root>/cloud/returns/<move>.json`), so a host that stops mid-way settles the
 * return at its next start, and the person's "Ask again" settles it now. Every write of the worktree (making it ready,
 * keeping it, laying and merging, putting it back) is one of `CloudWorktrees`', so none overlaps the follow's.
 */

const ReturnSessionSchema = z.lazy(() => z.object({
  session: z.string(),
  conversationId: z.string(),
  harness: z.string(),
  nativeId: z.string(),
  /** Its generation in this Mac's store as the return began. */
  generation: z.number().int().positive(),
  /** Begun in the cloud (a `+` tab, a fork): no journal here until the return makes one from its records, at `path`. */
  begun: z.boolean().optional(),
  /** Where its harness keeps its records here, once they came. */
  path: z.string().optional(),
  /**
   * The build here may not read what wrote its records in the cloud: they stay kept in Mako's record store, and it goes
   * on from Mako's transcript at its next message (`restoringResume`), as an arrival does. One begun there is captured
   * from the catalog's kept row of those records; one that moved there stays bound to its session, whose kept records
   * name the newer writer, so the stale native copy this Mac's harness still holds is never resumed.
   */
  transcript: z.literal(true).optional(),
  /** The access mode it ran in there as the return began: it goes on in it here. */
  modeId: z.string().optional(),
}))

/** `staying`: the cloud has the Thread again, and its machine is still to be told to take it back. */
const TreesSchema = z.lazy(() => z.object({ index: z.string(), work: z.string() }))
const PhaseSchema = z.enum(["preparing", "released", "applied", "claimed", "done", "staying", "stayed"])

const KeptCheckoutSchema = z.object({ checkpoint: MoveCheckpointSchema, file: z.string(), repoRoot: z.string().optional(), origin: z.string().optional(), trees: TreesSchema.optional(), like: MoveCheckpointSchema.optional() })
const ReplacementSchema = z.lazy(() => z.object({
  path: z.string(),
  checkpoint: MoveCheckpointSchema.optional(),
  merge: z.object({ tree: z.string().regex(/^[0-9a-f]{40,64}$/), merged: z.array(z.string()), conflicts: z.array(z.string()), mine: z.string().optional(), guessed: z.literal(true).optional() }).optional(),
}))

/** The checkout the write must yield, including the exact tree Git computed for a merge. */
function expectedCheckout(entry: z.infer<typeof ReplacementSchema>): MoveCheckpoint {
  if (!entry.checkpoint) throw new Error("The interrupted checkout has no recorded result.")
  return entry.merge ? { ...entry.checkpoint, work: entry.merge.tree } : entry.checkpoint
}

const ReturnPlanSchema = z.lazy(() => z.object({
  move: MoveIdSchema,
  thread: ThreadIdSchema,
  asked: z.string(),
  cloudThread: z.string(),
  folder: z.string(),
  /** Where the machine holds `folder`, when it has another path there (the forward move's `cloudRoot`). */
  folderThere: z.string().optional(),
  /**
   * A continue this Mac joined (`MovePlanSchema`'s `continued`): the repositories here the cloud never had, which stay as
   * they are, and, for a Thread that was in the main checkout, the folder its conversations go on in, from the one it left.
   */
  continued: z.object({ apart: z.array(z.string()), home: z.object({ from: z.string(), to: z.string() }).optional() }).optional(),
  /** The forward move's handoff: the Thread and its Sessions as this Mac released them, which the way back mirrors. */
  forward: HandoffSchema,
  sessions: z.array(ReturnSessionSchema).min(1),
  /** Conversations begun in the cloud whose harness never started there: nothing of theirs to bring. */
  left: z.array(z.string()).default([]),
  phase: PhaseSchema,
  /** This Mac's device, the owner the machine releases the Thread toward. */
  device: z.uuid(),
  /** Set before the machine is asked to pack: from then it may hold the Thread released, until told to stay. */
  departing: z.boolean().optional(),
  departure: ReturnDepartureSchema.optional(),
  /**
   * This Mac's worktree as it was before the return laid the machine's over it, kept until the return is done; `others`,
   * each other repository's in a project of several.
   */
  kept: KeptCheckoutSchema.extend({ others: z.array(KeptCheckoutSchema.extend({ path: z.string() })).optional() }).optional(),
  // Write the intended result before checkout. An older plan with only paths cannot prove a completed write.
  laying: z.array(z.union([ReplacementSchema, z.string().transform((path): z.infer<typeof ReplacementSchema> => ({ path }))])).optional(),
  /** How the Thread's work landed where it wasn't simply laid down (`ReturnLanded`), once it was taken here. */
  landed: z.object({
    merged: z.array(z.string()),
    conflicts: z.array(z.string()),
    mine: z.string().optional(),
    guessed: z.literal(true).optional(),
    apart: z.object({ folder: z.string(), conversations: z.array(z.string()) }).optional(),
    outside: z.object({
      placed: z.array(z.string()),
      removed: z.array(z.string()),
      waiting: z.array(z.string()),
      unsent: z.array(z.string()).optional(),
      failed: z.array(z.object({ path: z.string(), why: z.string() })).optional(),
      kept: z.string().optional(),
    }),
  }).optional(),
  tree: MoveTreeSchema.optional(),
  /** What the agents hear on their next turn here about how its work landed (`notices`), and which have heard it. */
  note: z.string().optional(),
  told: z.array(z.string()).optional(),
  reason: z.string().optional(),
  /**
   * Why it stayed, as a build before 2026-12-10 refused a return a harness here was older than the one that wrote its
   * sessions there: still read from a plan it left, so the plan parses, and said by nothing. No return stays for a
   * version now: such a session goes on here from Mako's transcript.
   */
  outdated: OutdatedRestoreSchema.optional(),
  /** Why it stayed, when its project wasn't on this Mac: where its worktree is, and the project it was made from. */
  missing: ReturnProjectMissingSchema.optional(),
  /** What its agent does there so it can come (`ThreadReturnStep`'s `fix`), when that's why it stayed. */
  fix: ReturnFixSchema.optional(),
  began: z.number(),
  timings: z.record(z.string(), z.number()).default({}),
  /**
   * Taken back from the archive, under the archive's ID: its machine is gone, so it starts released, from what the
   * archive kept, and one that can't be taken here stays archived rather than going back to a machine.
   */
  from: z.literal("archive").optional(),
  /**
   * A take: this device didn't move the Thread to the cloud (another of the account's did, or it began there), so it
   * comes here as a new arrival does, into a worktree made before the cloud was asked: `here`, in this device's
   * checkout `repoRoot` of `repository`. `forward` is then the handoff this device claims, built from the account's
   * list and the moving device's own handoff the cloud kept (`ThreadTaking`); `folder` the machine's, which it packs.
   */
  take: z.object({
    repository: z.object({ url: z.string(), branch: z.string().optional() }),
    here: z.string(),
    created: CreatedCheckoutSchema.optional(),
    retained: z.array(z.string()).optional(),
    repoRoot: z.string(),
    /**
     * A project folder of several repositories, as its carry says once it's released: `folder`, the folder here
     * mirroring the machine's project folder, made in this device's checkout of the whole project (`root`); each
     * repository's worktree at its place inside (`members`, the first the Thread's own, `here`), `from` the machine's.
     */
    project: z.object({ folder: z.string(), root: z.string(), members: z.array(z.object({ path: z.string(), repoRoot: z.string(), from: z.string(), origin: z.string().optional(), created: CreatedCheckoutSchema.optional() })).min(2) }).optional(),
  }).optional(),
}))
type ReturnPlan = z.infer<typeof ReturnPlanSchema>
/** A conversation's ID as a Session's journals name it in a handoff. */
const JournalIdSchema = z.uuid()
type Kept = NonNullable<ReturnPlan["kept"]>
/** A return still under way, one a later ask for the same Thread goes on with rather than beginning another. */
const OPEN_PHASES: readonly ReturnPlan["phase"][] = ["preparing", "released", "applied", "claimed"]

/** What the way back needs of the host. */
export type CloudReturnsOptions = {
  /** Where returns' plans and kept worktrees are: `<data root>/cloud/returns`. */
  folder: string
  /** Where moves' plans are: the way back reads the forward move's. */
  moves: string
  git: Git
  account(): CloudAccount | undefined
  threads(): {
    journalPlacement(conversationId: string): { thread: ThreadId; session: SessionId } | undefined
    threadSessions(thread: ThreadId): Array<{ session: SessionId; journals: string[] }>
    execution(session: SessionId): SessionExecution | undefined
    /** The Thread and its Sessions as they stand here, for the claim: those it gained in the cloud too. */
    threadHandoff(thread: ThreadId): Pick<Handoff, "thread" | "sessions">
    worktrees(): ReadonlyArray<{ thread: ThreadId; path: string; project: string }>
    readonly self: ExecutionOwner
    person(): Actor
  } | undefined
  /** The Thread store's claim, through the live conversations so their residents follow (`LiveMoves.claim`). */
  claim(input: { operationId: string; handoff: Handoff; actor: Actor }): ClaimReceipt
  /** Each session's records into its harness's store here; one the build here may not read stays kept (`keepOutdated`). */
  receiveRecords(link: RecordsLink, sessions: ReceivingSession[]): Promise<ReceivedRecords[]>
  /**
   * Makes the Thread's worktrees here ready to take it back, before the cloud is asked (`ThreadWorktreeService.
   * readyForReturn`), every repository of it at once. Throws `ProjectMissingError` when its project isn't here.
   */
  ready(input: ReadyForReturn): Promise<void>
  /** Pulls each session's records into this Mac's record store, writing none into its harness (`SessionCatalog.stageRecords`). */
  stageRecords(link: RecordsLink, sessions: ReceivingSession[]): Promise<StagedRecords[]>
  cloud: {
    callThread(threadId: string, channel: string, args: readonly unknown[], conversationId?: string): Promise<EncodedValue>
    releaseThread(threadId: string): Promise<string[]>
    threadConversations(threadId: string): Array<{ conversationId: string; harness: string; nativeId: string | undefined; mode?: string }>
  }
  /** The mode a session ran in, remembered here as the session's (`SessionMemory.remember`), so it resumes in it. */
  rememberMode?(harness: string, nativeId: string, modeId: string): void
  /**
   * A journal here for a conversation begun in the cloud, from its records written back at `path`.
   * `within`: the Thread's folder here. A conversation begun on a machine whose folder isn't this Mac's (a slot on one
   * of the person's own machines) names that machine's folder in its records: it goes on here in the Thread's.
   */
  capture(conversationId: string, path: string, within: string): Promise<void>
  /**
   * Files a session's records, which came back at `path`, under the folder its conversation goes on in here, `within` for
   * one with none yet (`NativeResume.refile`); returns where they are then.
   */
  refile?(session: { conversationId: string; harness: string; nativeId: string; path: string }, within: string): Promise<string>
  /**
   * The plan of a continue joined here with its folder and what the cloud began from known (`CloudMoves.placed`), its
   * project being in `project` now; throws while they can't be.
   */
  placed?(move: string, project?: string): Promise<z.infer<typeof MovePlanSchema>>
  /**
   * The worktree of a joined continue that was in the main checkout, made if it isn't (`CloudMoves.home`), its project
   * being in `project` now; its plan then.
   */
  home?(move: string, project?: string): Promise<z.infer<typeof MovePlanSchema>>
  /**
   * A conversation that worked in `from`, or inside it, goes on at the same place in `to`. Answers false when it can't at
   * all, so it stays where it was; throws while it only can't yet.
   */
  goOn?(conversationId: string, from: string, to: string): Promise<boolean>
  step(conversationId: string, move: string, step: ThreadReturnStep): void
  /** Where a Thread's files outside its worktree wait, when the person changed them here meanwhile: `<data root>/cloud/outside`. */
  outside?: string
  /**
   * The worktree here following the Thread in the cloud (`CloudFollow`): the checkout last laid in each repository, which
   * a way back merges the person's changes from in place of what the move sent; forgotten once the Thread is back.
   */
  followed?: { laid(cloudThread: string, path: string): Promise<MoveCheckpoint | undefined>; relaid(cloudThread: string, path: string, now: MoveCheckpoint): Promise<void>; forget(cloudThread: string): Promise<void> }
  /** This Mac's journal takes the Thread's file history from the cloud, its paths put where `map` says (`Attribution.carryThreadHistory`); false while it isn't open. */
  carryHistory?(history: ThreadFileHistory, map?: PathMap): Promise<boolean>
  carryTree?(thread: ThreadId, tree: MoveTree): void
  /** This Mac takes the Thread's notes files as the cloud kept them (`Apexes.adoptNotes`): its plan and rules came back with it. */
  carryNotes?(thread: string, notes: CarriedNotes): void
  /** Where a cloud machine holds a Thread's folder: `cloudRootOf`, which a test whose checkouts are temporary ones replaces. */
  cloudRoot?: typeof cloudRootOf
  /** The owner of the Thread's worktree writes, which the follow writes through too: every write here is one of its. */
  worktrees: CloudWorktrees
  /**
   * What taking a cloud Thread this device didn't move there needs (docs/device-network.md): the cloud Thread a
   * conversation runs in and the account's rows of it, this device's checkout of a repository (`PlacedCheckouts.find`),
   * where its worktree goes (`ThreadWorktreeService.arrivalFolder`), the worktree kept as the Thread's, and its
   * conversations answered here once it's taken. Absent, only a Thread this device moved there comes here.
   */
  take?: {
    cloudThreadOf(conversationId: string): Promise<string | undefined>
    rows(cloudThread: string): ListedSession[]
    checkout(remote: string): Promise<{ folder: string } | { refused: string }>
    arrivalFolder(repoRoot: string, name: string): string
    attachWorktree(input: { path: string; thread: ThreadId; repoRoot: string; project: string; branch: string; base: string }, repositories?: ReadonlyArray<{ path: string; repoRoot: string; base: string }>): void
    arrived(conversationIds: readonly string[]): Promise<void>
    /**
     * This device's checkout of a project folder of several repositories, each at its path inside
     * (`PlacedCheckouts.findProject`): one it has, else one cloned whole. Absent, such a Thread is given back.
     */
    projectCheckout?(name: string, members: ReadonlyArray<{ path: string; remote: string }>): Promise<{ folder: string } | { refused: string }>
  }
}

export class CloudReturns {
  readonly #options: CloudReturnsOptions
  readonly #running = new Map<string, Promise<ThreadReturnOutcome>>()
  /**
   * By cloud Thread, each return of this host's bringing it back now, settled once it's over: none begins a
   * conversation meanwhile, and a call for one of its conversations waits for it.
   */
  readonly #returning = new Map<string, Set<Promise<void>>>()
  /** By conversation, what its agent hasn't heard yet of how a return landed (`notices`). */
  readonly #untold = new Map<string, Array<{ move: MoveId; note: string }>>()
  /** Each record that an agent heard, written one after another: each reads the plan as the last one left it. */
  #noting: Promise<void> = Promise.resolve()

  constructor(options: CloudReturnsOptions) {
    this.#options = options
  }

  /**
   * Brings the Thread of `conversationId` back from the cloud under `move`, or answers how that return went. A return of
   * the Thread's still open under another id (unsettled) is the one that goes on. `options.project`: the folder its
   * project is in now, when the one its worktree was made from moved.
   */
  bringBack(conversationId: string, move: string, options: ThreadReturnOptions = {}): Promise<ThreadReturnOutcome> {
    const running = this.#running.get(move)
    if (running) return running
    const work = this.#bringBack(conversationId, MoveIdSchema.parse(move), options).finally(() => this.#running.delete(move))
    this.#running.set(move, work)
    return work
  }

  /**
   * The return of this host's bringing the cloud Thread `cloudThread` back now, which settles once it's over, however
   * it went; undefined when none is.
   */
  returning(cloudThread: string): Promise<void> | undefined {
    const running = this.#returning.get(cloudThread)
    return running ? Promise.all(running).then(() => undefined) : undefined
  }

  /**
   * Brings an archived cloud Thread back to this Mac, the one it came from, from what its archive kept: its last
   * checkout and its records, as the second half of a return. Refused, saying why, for one this Mac's store doesn't
   * hold (it came from another Mac, or began in the cloud) or whose archive kept nothing.
   */
  restore(archived: ArchivedThread): Promise<ThreadReturnOutcome> {
    const running = this.#running.get(archived.move)
    if (running) return running
    const work = this.#restore(archived).finally(() => this.#running.delete(archived.move))
    this.#running.set(archived.move, work)
    return work
  }

  async #restore(archived: ArchivedThread): Promise<ThreadReturnOutcome> {
    const move = MoveIdSchema.parse(archived.move)
    const known = await this.#read(move).catch(() => undefined)
    if (known?.phase === "done") return { kind: "back" }
    if (known && OPEN_PHASES.includes(known.phase)) return this.#resume(known)
    const threads = this.#options.threads()
    const asked = archived.sessions.find((row) => threads?.journalPlacement(row.conversation))?.conversation
    const refused = (reason: string): ThreadReturnOutcome => {
      hostLog("returns", "an archived Thread wasn't restored here", { move, cloudThread: archived.thread, reason })
      return { kind: "stayed", reason }
    }
    if (!asked) return refused(localWords("This Thread came to the cloud from another Mac, or began there: restore it on the Mac it came from."))
    const record = await heard(this.#account().returnState(archived.thread, move)).catch((error: Error) => error)
    if (record instanceof Error) return { kind: "unsettled", reason: `Mako couldn't hear the cloud: ${record.message}. It stays archived; restore it again.`, waitsOn: "cloud" }
    if (record?.phase === "returned") return { kind: "back" }
    if (record?.phase !== "archived") return refused("The cloud doesn't read this Thread as archived.")
    if (!record.departure) return refused("Its machine kept nothing to bring back when it was archived: it ran nothing, or couldn't start.")
    let plan: ReturnPlan
    try {
      plan = await this.#plan(asked, move, {}, archived)
    } catch (error) {
      const reason = errorMessage({ error })
      const missing = error instanceof ProjectMissingError ? error.missing : undefined
      hostLog("returns", "an archived Thread wasn't restored here", { move, reason })
      return { kind: "stayed", reason, ...missing && { missing } }
    }
    plan.from = "archive"
    plan.departure = record.departure
    plan.phase = "released"
    await this.#write(plan)
    return this.#resume(plan)
  }

  /** Settles every return a stopped host left unsettled, as its plan stands. */
  async settle(): Promise<void> {
    for (const name of await readdir(this.#options.folder).catch(() => [])) {
      if (!name.endsWith(".json")) continue
      const plan = await this.#read(MoveIdSchema.parse(name.slice(0, -".json".length))).catch(() => undefined)
      if (plan?.phase === "done") this.#tell(plan)
      if (!plan || plan.phase === "done" || plan.phase === "stayed" || this.#running.has(plan.move)) continue
      if (plan.phase === "staying") {
        await this.#tellStay(plan).catch((error: Error) => hostWarn("returns", "a machine still to be told its Thread stays couldn't be told yet", { move: plan.move, error: error.message }))
        continue
      }
      const work = this.#resume(plan).finally(() => this.#running.delete(plan.move))
      this.#running.set(plan.move, work)
      await work.catch((error: Error) => hostWarn("returns", "a return a stopped host left couldn't be settled yet", { move: plan.move, error: error.message }))
    }
  }

  async #bringBack(conversationId: string, move: MoveId, options: ThreadReturnOptions): Promise<ThreadReturnOutcome> {
    const known = await this.#read(move).catch(() => undefined)
    if (known) {
      if (known.phase === "done") return { kind: "back" }
      if (known.phase === "stayed" || known.phase === "staying") {
        if (known.phase === "staying") await this.#tellStay(known).catch(() => undefined)
        return stayedOutcome(known)
      }
      return this.#resume(known)
    }
    // The cloud takes one return of a Thread at a time: one left open goes on, under its own id, and its window hears it.
    const open = await this.#open(conversationId)
    if (open) {
      const running = this.#running.get(open.move)
      if (running) return running
      const work = this.#resume(open).finally(() => this.#running.delete(open.move))
      this.#running.set(open.move, work)
      return work
    }
    let plan: ReturnPlan
    try {
      plan = await this.#plan(conversationId, move, options)
    } catch (error) {
      // Refused before the cloud was asked anything: the Thread goes on there as it was.
      const reason = errorMessage({ error })
      const missing = error instanceof ProjectMissingError ? error.missing : undefined
      hostLog("returns", "a return was refused before the cloud was asked", { move, reason, ...missing?.project !== undefined && { project: missing.project } })
      this.#options.step(conversationId, move, { kind: "stayed", reason, ...missing && { missing } })
      return { kind: "stayed", reason, ...missing && { missing } }
    }
    await this.#write(plan)
    return this.#resume(plan)
  }

  /** The return of the Thread of `conversationId` still under way here, if one is: begun and neither done nor stayed. */
  async #open(conversationId: string): Promise<ReturnPlan | undefined> {
    const thread = this.#options.threads()?.journalPlacement(conversationId)?.thread
    // A take's Thread isn't in this device's store until it's claimed: its plan is found by its cloud Thread.
    const cloudThread = thread ? undefined : await this.#options.take?.cloudThreadOf(conversationId).catch(() => undefined)
    if (!thread && !cloudThread) return undefined
    let open: ReturnPlan | undefined
    for (const name of await readdir(this.#options.folder).catch(() => [])) {
      if (!name.endsWith(".json")) continue
      const plan = ReturnPlanSchema.safeParse(JSON.parse(await readFile(join(this.#options.folder, name), "utf8").catch(() => "null"))).data
      const same = plan && (thread ? plan.thread === thread : plan.take !== undefined && plan.cloudThread === cloudThread)
      if (plan && same && OPEN_PHASES.includes(plan.phase) && (!open || plan.began > open.began)) open = plan
    }
    return open
  }

  /** What the return carries, read before anything changes: refused, with the reason, when the Thread can't come back. */
  async #plan(conversationId: string, move: MoveId, options: ThreadReturnOptions, archived?: ArchivedThread): Promise<ReturnPlan> {
    const account = this.#options.account()
    if (!account || !(await account.id())) throw new Error(localWords("Bringing a Thread back needs this Mac signed in to Mako Cloud."))
    const threads = this.#options.threads()
    if (!threads) throw new Error("Returns need the Thread store, which didn't open.")
    if (!archived && !(await this.#cameFromHere(conversationId))) return this.#planTake(conversationId, move)
    const placed = threads.journalPlacement(conversationId)
    if (!placed) throw new Error("This conversation isn't in a Thread.")
    const owners = new Set<string>()
    const members = threads.threadSessions(placed.thread)
    for (const { session } of members) {
      const execution = threads.execution(session)
      if (execution?.state !== "elsewhere" || execution.owner.kind !== "cloud") throw new Error(localWords("This Thread runs on this Mac already."))
      owners.add(execution.owner.runtime)
    }
    if (owners.size !== 1) throw new Error("This Thread's Sessions run in more than one place, so it can't come back as one.")
    const [runtime] = owners
    const found = await this.#forward(placed.thread, RuntimeIdSchema.parse(runtime))
    const asked = unplaced(found) && this.#options.placed ? await this.#options.placed(found.move, options.project) : found
    const { handoff } = asked
    if (!handoff) throw new Error("The move that took this Thread to the cloud kept no record of what it released.")
    // Each Session's conversation in the cloud: the one that moved there, or one begun there (a `+` tab, a fork),
    // whose records come back to make its journal here. A tab that never sent there brings nothing but its Session.
    const begunThere = this.#options.cloud.threadConversations(asked.cloudThread)
    const sessions: z.infer<typeof ReturnSessionSchema>[] = []
    const left: string[] = []
    for (const { session, journals } of members) {
      const generation = threads.execution(session)?.generation ?? 1
      const moved = asked.sessions.find((each) => each.session === session)
      if (moved) {
        const modeId = begunThere.find((each) => each.conversationId === moved.conversationId)?.mode
        sessions.push({ session, conversationId: moved.conversationId, harness: moved.harness, nativeId: moved.nativeId, generation, ...modeId && { modeId } })
        continue
      }
      for (const begun of begunThere.filter((each) => journals.includes(each.conversationId))) {
        // What this Mac heard can trail the machine (a fork names its native session only once its first turn runs
        // there): the machine, which runs it, says.
        // An archived Thread's machine is gone: the archive says what each ran.
        const nativeId = begun.nativeId ?? (archived ? archived.sessions.find((row) => row.conversation === begun.conversationId)?.nativeId : await this.#nativeThere(asked.cloudThread, begun.conversationId))
        if (nativeId) sessions.push({ session, conversationId: begun.conversationId, harness: begun.harness, nativeId, generation, begun: true, ...begun.mode && { modeId: begun.mode } })
        else left.push(begun.conversationId)
      }
    }
    if (left.length) hostLog("returns", "conversations begun in the cloud whose harness never started there bring nothing back", { move, conversations: left.join(", ") })
    const device = await account.deviceId()
    if (!device) throw new Error(localWords("This Mac isn't one of the account's devices, so nothing can be sent back to it."))
    // Last, as it may change this Mac: its worktree made a checkout Git reads, of a project that's here. A write of the
    // worktree's, so a follow under way finishes first and none lays anything after.
    const forward = await this.#options.worktrees.returnWrite(asked.cloudThread, () => this.#ready(placed.thread, asked, options.project))
    // Neither the account nor this Mac's record says what the cloud began the others from, so its machine must say which
    // it has, before it's asked to let anything go.
    if (forward.continued && forward.others.some(({ checkpoint }) => !(checkpoint && bundled(checkpoint))))
      heldThere(await this.#options.cloud.callThread(asked.cloudThread, "mako:move-follow", [{ folder: thereOf(forward, forward.folder) }]), forward.others.length + 1)
    // Written over by an older Mako, the plan doesn't say the Thread left the main checkout. Its worktrees do: a
    // conversation still working in the project they're of goes on in them, or the person is told it doesn't.
    const from = forward.continued?.home?.from ?? this.#options.threads()?.worktrees().find(({ thread, path }) => thread === placed.thread && path === forward.folder)?.project
    const continued = forward.continued && { apart: forward.continued.apart ?? [], ...from !== undefined && { home: { from, to: forward.project ?? forward.folder } } }
    const folderThere = thereOf(forward, forward.folder)
    return { move, thread: placed.thread, asked: conversationId, cloudThread: forward.cloudThread, folder: forward.folder, ...folderThere !== forward.folder && { folderThere }, ...continued && { continued }, forward: handoff, sessions, left, phase: "preparing", device, began: Date.now(), timings: {} }
  }

  /**
   * Whether the Thread of `conversationId` is one this device moved to the cloud, which comes back by its forward move;
   * one that runs anywhere but the cloud says so on that way too. Otherwise this device takes it (`#planTake`).
   */
  async #cameFromHere(conversationId: string): Promise<boolean> {
    const threads = this.#options.threads()
    const placed = threads?.journalPlacement(conversationId)
    if (!threads || !placed) return !this.#options.take
    const owners = new Set<string>()
    for (const { session } of threads.threadSessions(placed.thread)) {
      const execution = threads.execution(session)
      if (execution?.state !== "elsewhere" || execution.owner.kind !== "cloud") return true
      owners.add(execution.owner.runtime)
    }
    const [runtime] = owners
    if (owners.size !== 1 || !runtime || !this.#options.take) return true
    return (await this.#forward(placed.thread, RuntimeIdSchema.parse(runtime)).catch(() => undefined)) !== undefined
  }

  /**
   * A take's plan: the cloud Thread and its Sessions as the account lists them, named as the device that moved it there
   * released them (its handoff, which the cloud kept), and this device's worktree for it, cloned if need be, made before
   * the cloud is asked anything. Refused, with why, before then.
   */
  async #planTake(conversationId: string, move: MoveId): Promise<ReturnPlan> {
    const take = this.#options.take
    const threads = this.#options.threads()
    if (!take || !threads) throw new Error(localWords("This Mac has no record of the move that took this Thread to the cloud."))
    const cloudThread = await take.cloudThreadOf(conversationId)
    if (!cloudThread) throw new Error(localWords("This Thread doesn't run in the cloud."))
    const account = this.#account()
    // From a cloud that doesn't say, the account's list stands in: its rows name the repository and the folder too.
    const taking = await account.threadTaking?.(cloudThread)
    const rows = take.rows(cloudThread)
    const repository = taking?.repository ?? rows.find((row) => row.repository)?.repository
    const folder = taking?.folder ?? rows.find((row) => row.folder)?.folder
    if (!repository || !folder) throw new Error(localWords("Mako can't tell which repository this Thread works in there, so it can't come to this device. Bring it back to the device it came from."))
    const sent = HandoffSchema.safeParse(taking?.moved?.handoff).data
    // Each conversation the cloud Thread has: the account's rows of it, and any of this device's own there not listed yet.
    const members: Array<{ conversationId: string; harness: string; nativeId?: string; session?: string; generation: number; forkOf?: string; order?: number; mode?: string }> = rows.map((row) => ({
      conversationId: row.conversation, harness: row.harness, generation: row.generation,
      ...row.nativeId && { nativeId: row.nativeId }, session: row.session, ...row.forkOf && { forkOf: row.forkOf }, ...row.order !== undefined && { order: row.order },
    }))
    for (const own of this.#options.cloud.threadConversations(cloudThread)) {
      const listed = members.find((member) => member.conversationId === own.conversationId)
      if (listed) {
        if (own.mode) listed.mode = own.mode
        continue
      }
      members.push({ conversationId: own.conversationId, harness: own.harness, generation: 1, ...own.nativeId && { nativeId: own.nativeId }, ...own.mode && { mode: own.mode } })
    }
    if (!members.length) throw new Error(localWords("The account lists nothing of this Thread in the cloud yet. Try again in a moment."))
    // Each by the Session this device's store already files it in, if it does; else the one the account lists.
    const left: string[] = []
    const bySession = new Map<string, { generation: number; journals: string[]; forkOf?: string; order?: number }>()
    const sessions: z.infer<typeof ReturnSessionSchema>[] = []
    let thread: ThreadId | undefined
    for (const member of members) {
      const local = threads.journalPlacement(member.conversationId)
      thread ??= local?.thread
      const session = local?.session ?? SessionIdSchema.safeParse(member.session).data
      const nativeId = member.nativeId ?? await this.#nativeThere(cloudThread, member.conversationId).catch(() => undefined)
      if (!session || !nativeId || !JournalIdSchema.safeParse(member.conversationId).success) {
        left.push(member.conversationId)
        continue
      }
      const known = threads.execution(session)?.generation ?? 0
      const entry = bySession.get(session) ?? { generation: 0, journals: [], ...member.forkOf && { forkOf: member.forkOf }, ...member.order !== undefined && { order: member.order } }
      entry.generation = Math.max(entry.generation, member.generation, known)
      entry.journals.push(member.conversationId)
      bySession.set(session, entry)
      sessions.push({ session, conversationId: member.conversationId, harness: member.harness, nativeId, generation: 1, begun: true, ...member.mode && { modeId: member.mode } })
    }
    if (!sessions.length) throw new Error(localWords("Nothing of this Thread has started in the cloud yet, so there's nothing to bring to this device."))
    if (left.length) hostLog("returns", "conversations of a cloud Thread that never started there aren't taken", { move, conversations: left.join(", ") })
    const ordered = [...bySession.entries()].sort(([, a], [, b]) => (a.order ?? 0) - (b.order ?? 0))
    const person = threads.person()
    const owner = sent?.thread.owner ?? (person.kind === "person" ? person.principal : undefined)
    const threadId = thread ?? sent?.thread.id ?? ThreadIdSchema.safeParse(rows[0]?.thread).data
    if (!owner || !threadId) throw new Error("Mako can't tell whose Thread this is, so it can't come to this device.")
    const handoff = HandoffSchema.parse({
      move,
      source: { kind: "cloud", runtime: cloudRuntimeOf(cloudThread) },
      target: threads.self,
      releasedAt: Date.now(),
      thread: {
        ...sent?.thread,
        id: threadId,
        owner,
        ...!sent?.thread.title && rows[0]?.threadTitle && { title: rows[0].threadTitle },
      },
      sessions: ordered.map(([id, entry], position) => {
        const was = sent?.sessions.find((each) => each.id === id)
        const parent = was?.parent ?? (entry.forkOf && entry.forkOf !== id ? SessionIdSchema.parse(entry.forkOf) : undefined)
        // One past every generation known of it: the cloud's, and this store's own.
        return { id, origin: was?.origin ?? (parent ? "fork" : "new"), ...parent && { parent }, position: was?.position ?? position, generation: entry.generation + 1, journals: entry.journals }
      }),
    })
    for (const session of sessions) session.generation = handoff.sessions.find((each) => each.id === session.session)?.generation ?? 1
    const device = await account.deviceId()
    if (!device) throw new Error(localWords("This Mac isn't one of the account's devices, so nothing can be sent to it."))
    // Last, as it changes this device: its checkout of the repository, cloned if it has none, and a worktree in it.
    const made = await this.#options.worktrees.returnWrite(cloudThread, () => this.#makeTakeWorktree(repository.url, folder))
    hostLog("returns", "this device takes a cloud Thread it didn't move there", { move, cloudThread, sessions: sessions.length, moved: taking?.moved?.move ?? null, told: taking !== undefined })
    return {
      move, thread: handoff.thread.id, asked: conversationId, cloudThread, folder, forward: handoff, sessions, left, phase: "preparing", device,
      take: { repository: { url: repository.url, ...repository.branch && { branch: repository.branch } }, ...made },
      began: Date.now(), timings: {},
    }
  }

  /** A worktree here for a Thread this device takes: in its checkout of `url`, cloned if it has none, fetched. */
  async #makeTakeWorktree(url: string, folder: string): Promise<{ here: string; repoRoot: string; created: CreatedCheckout }> {
    const take = this.#options.take
    if (!take) throw new Error("Taking a cloud Thread isn't wired here.")
    const found = await take.checkout(url)
    if ("refused" in found) throw new Error(localWords(`This device couldn't clone ${url.replace(/^https:\/\//, "")}: ${found.refused}`))
    const repoRoot = found.folder
    await verifyReturningWorktree(this.#options.git, repoRoot, repoRoot, url)
    // The machine's checkpoint builds on the remote's commits: fetched, so they're here.
    await this.#options.git.output(repoRoot, ["fetch", "--quiet", "--no-tags", "origin"]).catch((error: Error) => hostWarn("returns", "a repository couldn't be fetched for a Thread this device takes", { error: error.message }))
    const here = take.arrivalFolder(repoRoot, nameOf(folder))
    return { here, repoRoot, created: await createMoveWorktree(this.#options.git, repoRoot, here) }
  }

  /** A refused take may already have local work. Only discard a linked worktree
   * we made, with the exact checkout we expected, including any untracked files. */
  async #dropTakeWorktree(plan: ReturnPlan, project = plan.take?.project): Promise<void> {
    const take = plan.take
    if (!take) return
    const git = this.#options.git
    for (const { path, repoRoot, created, origin } of project?.members ?? [{ path: take.here, origin: take.repository.url, ...take }]) {
      if (!existsSync(path)) continue
      const entry = plan.laying?.find((each) => each.path === path)
      const kept = await discardWorktree(git, {
        path, repoRoot,
        check: async (folder) => {
          const repository = await git.openRepository(folder)
          if (!created || !repository || normalize(repository.gitDir) !== normalize(created.gitDir)) throw new Error("The worktree identity could not be verified.")
          await verifyReturningWorktree(git, folder, repoRoot, origin, created)
          await verifyMoveCheckpoint(git, folder, entry ? expectedCheckout(entry) : initialCheckout(created).checkpoint, created, { discard: true })
        },
        // Git considers the machine's own unstaged edits dirty. A restart never repeats a removal. Keep both possible
        // locations discoverable if the process stops between the move and its answer.
        moving: async (isolated) => {
          if (plan.phase === "staying") await this.#write({ ...plan, take: { ...take, retained: [...take.retained ?? [], path, isolated] } })
        },
      })
      if (!kept) continue
      hostWarn("returns", "a worktree was kept after a refused take", { move: plan.move, folder: kept.kept, error: errorMessage({ error: kept.error }) })
      take.retained = [...take.retained ?? [], kept.kept]
    }
    if (project) await rmdir(project.folder).catch(() => undefined)
  }

  /**
   * A take's project of several repositories, as the machine's carry names them: a folder here mirroring the machine's
   * project folder (the one holding them all), made in this device's checkout of the whole project, cloned whole if it
   * has none, each repository's worktree at its place inside. Replaces the one worktree the plan made, which then goes.
   */
  async #makeTakeProject(plan: ReturnPlan, folder: string, repositories: readonly MoveCarryRepository[]): Promise<NonNullable<NonNullable<ReturnPlan["take"]>["project"]>> {
    const take = plan.take
    const finder = this.#options.take
    if (!take || !finder?.projectCheckout) throw new Error(localWords("A project of several repositories doesn't move to this device yet. Bring it back to the device it came from."))
    // Early machines recorded the primary repository as the folder. Only those
    // carries need the common parent. A deeper common prefix is part of each slot.
    const project = folder === repositories[0].path ? commonFolder(repositories.map(row => row.path)) : folder
    const members = projectMembers(project, repositories.map(({ path, url }, at) => ({ path, url: at === 0 ? take.repository.url : url })))
    const found = await finder.projectCheckout(nameOf(project), members.map(({ path, remote }) => ({ path, remote })))
    if ("refused" in found) throw new Error(localWords(`This device couldn't clone ${nameOf(project)}'s repositories: ${found.refused}`))
    const here = finder.arrivalFolder(found.folder, nameOf(project))
    const made: Array<{ path: string; repoRoot: string; from: string; origin: string; created: CreatedCheckout }> = []
    const projectHere = { folder: here, root: found.folder, members: made }
    await mkdir(dirname(here), { recursive: true, mode: 0o700 })
    await mkdir(here, { mode: 0o700 })
    try {
      for (const member of members) {
        const repoRoot = join(found.folder, member.path)
        await verifyReturningWorktree(this.#options.git, repoRoot, repoRoot, member.remote)
        await this.#options.git.output(repoRoot, ["fetch", "--quiet", "--no-tags", "origin"]).catch((error: Error) => hostWarn("returns", "a repository couldn't be fetched for a Thread this device takes", { error: error.message }))
        const path = join(here, member.path)
        made.push({ path, repoRoot, from: member.from, origin: member.remote, created: await createMoveWorktree(this.#options.git, repoRoot, path) })
      }
      return projectHere
    } catch (error) {
      await this.#dropTakeWorktree(plan, projectHere)
      throw error
    }
  }

  /** The native session a conversation begun in the cloud runs there, as its machine says; undefined if it never started. */
  async #nativeThere(cloudThread: string, conversationId: string): Promise<string | undefined> {
    const value = await this.#options.cloud.callThread(cloudThread, "mako:live-snapshot", [conversationId], conversationId)
    return z.object({ session: z.object({ nativeId: z.string().nullish() }).loose() }).loose().nullable().parse(decodeRuntimeValue(value))?.session.nativeId || undefined
  }

  /** The Thread's worktree made ready to take it, by what the move that took it there recorded (`ready`); that move as it stands then. */
  async #ready(thread: ThreadId, before: z.infer<typeof MovePlanSchema>, project?: string): Promise<z.infer<typeof MovePlanSchema>> {
    const forward = before.continued?.home && this.#options.home ? await this.#options.home(before.move, project) : before
    this.#options.worktrees.roots(thread, repositoriesHere(forward))
    const primary = { path: forward.folder, url: forward.repository.url, branch: forward.branch, checkpoint: forward.checkpoint }
    const others = forward.others.map((other) => ({ ...other, branch: other.branch ?? (other.checkpoint && onBranchHere(other.checkpoint, forward, other).branch) }))
    const members = await Promise.all([primary, ...others].map(async ({ path, url, branch, checkpoint }) => {
      const last = await this.#options.followed?.laid(forward.cloudThread, path) ?? checkpoint
      return { folder: path, repository: url, last, head: last?.head, branch: (last === checkpoint ? branch : undefined) ?? last?.branch ?? branch }
    }))
    await this.#options.ready({
      thread, members, project, before: projectBefore(forward),
      remaking: (worktree) => this.#remaking(forward.cloudThread, worktree, members.find(({ folder }) => folder === worktree.folder)?.last),
    })
    return forward
  }

  /**
   * A worktree whose folder was deleted while the Thread was away, about to be made again: what it had in no commit went
   * with the folder, which is no choice of the person's to delete each of those files, so what's here is weighed from the
   * worktree as it's made. `last`: the checkpoint that was here, whose index may be the one the worktree gets back.
   */
  async #remaking(cloudThread: string, { folder, repoRoot, head, branch, index }: RemadeWorktree, last: MoveCheckpoint | undefined): Promise<void> {
    const indexed = last && await this.#options.git.run({ cwd: repoRoot, args: ["rev-parse", "--verify", "--quiet", `${last.index}^{tree}`], codes: [0, 1, 128] })
    const asIndexed = last && index !== undefined && indexed?.code === 0 && indexed.stdout.toString("utf8").trim() === index
    await this.#options.followed?.relaid(cloudThread, folder, asIndexed ? { ...last, branch, work: last.index } : { version: 1, sha256: UNSENT, bytes: 1, head, index: head, work: head, branch })
  }

  /** The move that took the Thread to the cloud runtime `runtime`, as its plan stands done. */
  async #forward(thread: ThreadId, runtime: string): Promise<z.infer<typeof MovePlanSchema>> {
    for (const name of await readdir(this.#options.moves).catch(() => [])) {
      if (!name.endsWith(".json")) continue
      const plan = MovePlanSchema.safeParse(JSON.parse(await readFile(join(this.#options.moves, name), "utf8").catch(() => "null"))).data
      if (plan?.phase === "started" && plan.thread === thread && cloudRuntimeOf(plan.cloudThread) === runtime) return placedInCloud(plan, this.#options.cloudRoot)
    }
    throw new Error(localWords("This Mac has no record of the move that took this Thread to the cloud."))
  }

  async #departurePlan(plan: ReturnPlan) {
    const forward = await this.#forward(plan.thread, cloudRuntimeOf(plan.cloudThread))
    if (forward.folder !== plan.folder || forward.move !== plan.forward.move) throw new Error("Restore the original move record before bringing this Thread back.")
    return forward
  }

  async #resume(plan: ReturnPlan): Promise<ThreadReturnOutcome> {
    let over = () => {}
    const settled = new Promise<void>((resolve) => (over = resolve))
    const running = this.#returning.get(plan.cloudThread) ?? new Set()
    running.add(settled)
    this.#returning.set(plan.cloudThread, running)
    try {
      return await this.#carry(plan)
    } finally {
      // Forgotten before it settles, so whatever waited on it finds the Thread where the return left it.
      running.delete(settled)
      if (!running.size) this.#returning.delete(plan.cloudThread)
      over()
    }
  }

  async #carry(plan: ReturnPlan): Promise<ThreadReturnOutcome> {
    const step = (next: ThreadReturnStep) => this.#options.step(plan.asked, plan.move, next)
    try {
      if (plan.phase === "preparing") {
        step({ kind: "packing" })
        const outcome = await this.#release(plan)
        if (outcome) return outcome
      }
      if (plan.phase === "released") {
        step({ kind: "bringing" })
        const outcome = await (plan.take ? this.#takeHere(plan) : this.#take(plan))
        if (outcome) return outcome
      }
      if (plan.phase === "applied") {
        await this.#verifyProject(plan)
        // Before its records are filed, and before anything can start here: its conversations work where its files are now.
        const home = plan.continued?.home
        if (home) {
          const stayed: string[] = []
          for (const { conversationId, begun } of plan.sessions) if (!begun && await this.#options.goOn?.(conversationId, home.from, home.to) === false) stayed.push(conversationId)
          if (stayed.length) this.#toldApart(plan, home.to, stayed)
        }
        await this.#refile(plan)
        // Each session goes on here in the mode it ran in there, which the person may have changed meanwhile.
        for (const session of plan.sessions) if (session.modeId) this.#options.rememberMode?.(session.harness, session.nativeId, session.modeId)
        this.#claim(plan)
        if (plan.tree) this.#options.carryTree?.(plan.thread, plan.tree)
        plan.phase = "claimed"
        plan.timings.claimed = Date.now() - plan.began
        await this.#write(plan)
      }
      if (plan.phase === "claimed") {
        // Every conversation of the cloud Thread is answered here from now, then each begun there gets its journal
        // here from its records, under its own id: the window's tab of it goes on here.
        await this.#options.cloud.releaseThread(plan.cloudThread)
        if (plan.take) await this.#options.take?.arrived(plan.sessions.map((session) => session.conversationId))
        for (const session of plan.sessions) {
          if (!session.begun) continue
          if (!session.path) throw new Error(`the records of ${session.harness}'s session ${session.nativeId} came back with no path`)
          await this.#options.capture(session.conversationId, session.path, plan.take?.here ?? plan.folder)
        }
        if (plan.take) await this.#keepTakeWorktree(plan)
        await heard(this.#account().finishReturn(plan.cloudThread, plan.move))
        await dropKept(plan.kept)
        await this.#options.followed?.forget(plan.cloudThread)
        plan.phase = "done"
        plan.timings.done = Date.now() - plan.began
        await this.#write(plan)
        this.#tell(plan)
        hostLog("returns", "a Thread came back from the cloud", { move: plan.move, cloudThread: plan.cloudThread, sessions: plan.sessions.length, ...plan.timings })
      }
    } catch (error) {
      // Only what can't be told yet: a refused step stayed (`#stay`) or was given back above. What's unsettled says who
      // it waits on: an answer the cloud didn't give, or this Mac's own work after the cloud let go.
      const waitsOn: ReturnWaitsOn = error instanceof UnheardError ? "cloud" : "here"
      const message = errorMessage({ error })
      const reason = unsettledReason(waitsOn, plan.phase, message)
      hostWarn("returns", "a return is unsettled", { move: plan.move, phase: plan.phase, waitsOn, error: message })
      step({ kind: "unsettled", reason, waitsOn })
      return { kind: "unsettled", reason, waitsOn }
    }
    step({ kind: "back", conversations: plan.sessions.map((session) => session.conversationId), ...plan.landed && { landed: plan.landed } })
    return { kind: "back", ...plan.landed && { landed: plan.landed } }
  }

  /** Its files came back to `folder`, where these conversations of it can't go on: the person and its agents are told. */
  #toldApart(plan: ReturnPlan, folder: string, conversations: string[]): void {
    const nothing: ReturnLanded = { merged: [], conflicts: [], outside: { placed: [], removed: [], waiting: [] } }
    plan.landed = { ...plan.landed ?? nothing, apart: { folder, conversations } }
    const note = `Your work from the cloud is in the worktree ${folder}, on its own branch. This conversation still works in the project's own folder, which doesn't have it: go on in the worktree.`
    if (!plan.note?.includes(note)) plan.note = plan.note ? `${plan.note} ${note}` : note
  }

  /**
   * Steps 1 to 3: the cloud stops taking work, the machine packs, the cloud records it released. This Mac keeps its
   * worktree meanwhile, so one it can't keep cancels the return before the release, as a machine that can't pack does:
   * either answers a stay. Throws only when the cloud can't be heard.
   */
  async #release(plan: ReturnPlan): Promise<ThreadReturnOutcome | undefined> {
    const account = this.#account()
    // A machine that took a carry gives one back; one from before carries is never asked for what it can't read.
    // A take asks for one always: what it holds of other repositories and outside files is said, never lost.
    const carry = plan.take !== undefined || (await this.#forward(plan.thread, cloudRuntimeOf(plan.cloudThread)).catch(() => undefined))?.takesCarry === true
    // Beside the cloud's steps, not after them: the copy is taken while the machine packs. A take's worktree was made
    // for it, so there's nothing of the person's to keep.
    const keeping = plan.take ? Promise.resolve({ kept: undefined }) : this.#options.worktrees.returnWrite(plan.cloudThread, () => this.#keep(plan)).then((kept) => {
      // Kept, it's the plan's: a return that stays removes it, one that comes puts it back on a failure.
      if ("kept" in kept) plan.kept = kept.kept
      return kept
    })
    const begun = await heard(account.beginReturn(plan.cloudThread, plan.move))
    if (begun.phase === "cancelled" || begun.phase === "given-back") {
      await keeping
      return this.#stay(plan, begun.reason)
    }
    if (begun.phase === "returning") {
      if (!plan.departing) {
        plan.departing = true
        await this.#write(plan)
      }
      // Both settled before the cloud is told anything: a stay must never reach a machine still packing.
      const [kept, packed] = await Promise.all([
        keeping,
        this.#options.cloud.callThread(plan.cloudThread, "mako:move-depart", [{ move: plan.move, folder: plan.folderThere ?? plan.folder, conversations: plan.sessions.map((session) => session.conversationId), device: plan.device, ...carry && { carry: true } }], plan.asked)
          .then((value) => ({ departure: ReturnDepartureSchema.parse(decodeRuntimeValue(value)) }), (error: Error) => ({ error })),
      ])
      if ("error" in packed) return this.#cancel(plan, errorMessage({ error: packed.error }))
      if ("error" in kept) return this.#cancel(plan, localWords(`This Mac couldn't keep its worktree as it is before taking the cloud's: ${errorMessage({ error: kept.error })}`))
      plan.timings.packed = Date.now() - plan.began
      return this.#landed(plan, await heard(account.releaseReturn(plan.cloudThread, plan.move, packed.departure)))
    }
    // Released already (a host that stopped after the cloud heard it): what was kept goes with it, if it could be.
    await keeping
    return this.#landed(plan, begun)
  }

  /** A return given up before its release: the Thread goes on in the cloud, unless the cloud had released it already. */
  async #cancel(plan: ReturnPlan, reason: string): Promise<ThreadReturnOutcome | undefined> {
    const answered = await heard(this.#account().cancelReturn(plan.cloudThread, plan.move, reason))
    if (answered.phase === "cancelled") return this.#stay(plan, answered.reason)
    return this.#landed(plan, answered)
  }

  /** This Mac's worktree as it is, kept beside the return's plan until the return is over; or why it couldn't be. */
  async #keep(plan: ReturnPlan): Promise<{ kept: Kept } | { error: unknown }> {
    if (plan.kept) return { kept: plan.kept }
    return this.#capture(plan)
  }

  /**
   * This Mac's worktree as it is now, each repository of it (the project's others too), copied beside the return's
   * plan; or why it couldn't be. Each copy is named by its hash, so one taken again never writes over a copy an earlier
   * plan names with other bytes, and nothing of a copy that couldn't be taken whole is left.
   */
  async #capture(plan: ReturnPlan): Promise<{ kept: Kept } | { error: unknown }> {
    const made: string[] = []
    let scratch: string | undefined
    try {
      await mkdir(this.#options.folder, { recursive: true })
      const into = await mkdtemp(join(this.#options.folder, `${plan.move}-kept-`))
      scratch = into
      const forward = await this.#departurePlan(plan)
      // Weighed against what was laid here last (or sent), so files laid here that this Mac ignores read as untouched.
      const roots = this.#options.worktrees.roots(plan.thread, repositoriesHere(forward))
      const copy = async (path: string, at: number): Promise<z.infer<typeof KeptCheckoutSchema>> => {
        // The copy kept as the return began, if nothing changed since: it stands, and no bundle is written again.
        const was = at === 0 ? plan.kept : plan.kept?.others?.find((other) => other.path === path)
        const repoRoot = roots.get(path)!
        const member = at === 0 ? undefined : forward.others[at - 1]
        const origin = member?.url ?? forward.repository.url
        if (was?.repoRoot && (was.repoRoot !== repoRoot || was.origin !== origin)) throw new Error("Restore the original project before bringing this Thread back.")
        await verifyReturningWorktree(this.#options.git, path, repoRoot, origin)
        const before = was?.trees && existsSync(was.file) ? { checkpoint: was.checkpoint, trees: was.trees } : undefined
        const base = await this.#options.followed?.laid(plan.cloudThread, path) ?? (member ? member.checkpoint : forward.checkpoint)
        const taken = await captureMoveCheckpoint(this.#options.git, path, await mkdtemp(join(into, "repository-")), undefined, base, before)
        if (!base && was && !taken.reused)
          throw new Error("The local checkout changed and the original move has no merge base. Save your changes before trying again.")
        if (taken.reused && was) return { repoRoot, origin, checkpoint: was.checkpoint, file: was.file, trees: taken.trees, like: base }
        const file = join(this.#options.folder, `${plan.move}.kept-${at}-${taken.checkpoint.sha256.slice(0, 16)}.bundle`)
        await rename(taken.file, file)
        made.push(file)
        return { repoRoot, origin, checkpoint: taken.checkpoint, file, trees: taken.trees, like: base }
      }
      const first = await copy(plan.folder, 0)
      const others: NonNullable<Kept["others"]> = []
      for (const [at, other] of forward.others.entries()) others.push({ path: other.path, ...(await copy(other.path, at + 1)) })
      return { kept: { ...first, ...others.length && { others } } }
    } catch (error) {
      const named = keptFiles(plan.kept)
      for (const file of made) if (!named.includes(file)) await rm(file, { force: true })
      return { error }
    } finally {
      if (scratch) await rm(scratch, { recursive: true, force: true })
    }
  }

  /**
   * The worktree kept again, as it is right before the machine's is laid over it: what the person changed while the
   * machine packed and its checkout came down (or while a host stopped mid-way) is what's merged in and what a failure
   * puts back. The plan names the new copy before the old one goes.
   */
  async #keepAgain(plan: ReturnPlan): Promise<Kept> {
    const fresh = await this.#capture(plan)
    if ("error" in fresh) throw fresh.error
    const before = keptFiles(plan.kept)
    plan.kept = fresh.kept
    await this.#write(plan)
    const now = keptFiles(plan.kept)
    for (const file of before) if (!now.includes(file)) await rm(file, { force: true })
    return fresh.kept
  }

  /**
   * The return as the cloud records it, past its start. Released, or already done (a Mac that stopped after telling
   * the cloud and before writing it down): either way this Mac takes it from its departure, so it never skips its own
   * claim; taking and claiming again find their work done.
   */
  async #landed(plan: ReturnPlan, state: ReturnState): Promise<ThreadReturnOutcome | undefined> {
    if (state.phase === "cancelled" || state.phase === "given-back") return this.#stay(plan, state.reason)
    if (state.phase === "returning") throw new Error("the cloud still reads the return as begun")
    plan.departure = state.departure
    plan.phase = "released"
    plan.timings.released = Date.now() - plan.began
    await this.#write(plan)
    return undefined
  }

  /**
   * Keep this Mac's worktree, replace it with the merged checkout and take each Session's records.
   * A failure restores only verified results and gives the Thread back to the cloud.
   *
   * Everything comes down first; then the worktree is kept again and the machine's laid and merged over it as one write
   * of the worktree's (`CloudWorktrees`). The carry is taken only as far as this Mac sent it forward, by this Mac's own
   * record of that move, never by what the machine says: a repository it didn't send isn't written, and a file outside
   * the worktree that never left here is kept apart, never put in place.
   */
  async #take(plan: ReturnPlan): Promise<ThreadReturnOutcome | undefined> {
    const departure = plan.departure
    if (!departure) throw new Error("the return was released with nothing packed")
    const account = this.#account()
    const worktrees = this.#options.worktrees
    // Once giving back has begun, a restart must never lay the checkout or retry a rollback.
    if (plan.reason !== undefined) return this.#giveBack(plan, failureReason(plan, plan.reason), true)
    let canRestore = !plan.laying?.length
    try {
      // Released before this Mac kept its worktree (an earlier version kept it only as it took it): made ready now, and
      // kept below, or the Thread is given back, as any failure to take it here is.
      if (!plan.kept && !plan.laying?.length) {
        const forward = await this.#forward(plan.thread, cloudRuntimeOf(plan.cloudThread))
        await worktrees.returnWrite(plan.cloudThread, () => this.#ready(plan.thread, forward))
      }
      // Each part timed, so a slow way back says where it waited.
      const parts: Record<string, number> = {}
      const timed = async <Value>(part: string, work: () => Promise<Value>): Promise<Value> => {
        const began = performance.now()
        try {
          return await work()
        } finally {
          parts[part] = Math.round(performance.now() - began)
        }
      }
      const forward = await this.#departurePlan(plan)
      const scratch = await mkdtemp(join(this.#options.folder, `${plan.move}-back-`))
      let ahead: StagedRecords[] = []
      // How the work landed, repository by repository, and what came back from outside the worktree, read while the
      // carry was open.
      const landed: Array<Pick<ReturnLanded, "merged" | "conflicts" | "mine" | "guessed">> = []
      let carried: OpenedCarry | undefined
      const outsideBytes = new Map<string, Buffer>()
      try {
        const file = join(scratch, "checkpoint.bundle")
        // The checkout and the records come down at once. The records go only into Mako's record store here, so the
        // checkout is still laid down before any session is written into its harness; the restore after pulls only
        // what this missed, all of it if this failed.
        await Promise.all([
          timed("checkpointRead", () => account.readCheckpoint(plan.cloudThread, departure.checkpoint.sha256, file)),
          timed("recordsAhead", () => withFreshLink(() => account.threadRecords(plan.cloudThread), (link) => this.#options.stageRecords(link, departure.sessions)))
            .then((staged) => { ahead = staged }, (error: Error) => hostWarn("returns", "a return's records couldn't come down ahead; the restore pulls them", { move: plan.move, error: describeGatewayFailure(error) })),
        ])
        // The project's other repositories, each by its own checkpoint: only those this Mac sent forward.
        const others: Array<{ repository: MoveCarryRepository; file: string }> = []
        if (departure.carry) {
          const carryFile = join(scratch, "carry.bundle")
          await timed("carryRead", () => account.readCheckpoint(plan.cloudThread, departure.carry?.sha256 ?? "", carryFile))
          carried = await openCarry(this.#options.git, carryFile, departure.carry, scratch)
          const sent = new Map(forward.others.map(other => [other.path, other.url]))
          // The machine names its own folders; each repository comes back to the one this device sent it from.
          const here = placesHere(forward, repositoriesHere(forward))
          const repositories = carried.carry.repositories.map(repository => ({ ...repository, path: here.get(repository.path) ?? repository.path }))
          if (repositories[0]?.path !== plan.folder) throw new Error("The returning checkout does not match the Thread’s original folder.")
          for (const repository of repositories.slice(1)) {
            // The account said the cloud began without it, so nothing here knows how to put the two together.
            if (forward.continued?.apart?.includes(repository.path)) throw new Error("The cloud has a repository of this project it wasn't given. Keep the Thread in the cloud.")
            if (!sent.has(repository.path)) {
              // Its work there is nowhere else, and the return ends the machine.
              if (forward.continued) throw withoutOne(repository.path, forward.project ?? forward.folder)
              hostWarn("returns", "the cloud's carry named a repository this Mac never sent; it isn't written", { move: plan.move, path: repository.path })
              continue
            }
            if (repository.url && repository.url.toLowerCase() !== sent.get(repository.path)?.toLowerCase())
              throw new Error("The returning repository does not match this project.")
            const bundle = join(scratch, `${repository.checkpoint.sha256}.bundle`)
            await timed("othersRead", () => account.readCheckpoint(plan.cloudThread, repository.checkpoint.sha256, bundle))
            others.push({ repository, file: bundle })
          }
          // What's outside the worktree is placed once nothing else can fail, as the files here are then: its bytes are
          // read now, while the carry is open.
          for (const entry of carried.carry.outside) outsideBytes.set(entry.path, await carried.bytes(entry.path))
        }
        // One the account couldn't say the cloud had, and it hadn't, stays as it is here.
        const brought = new Set(others.map(({ repository }) => repository.path))
        if (forward.others.some((other) => !brought.has(other.path) && !(forward.continued && !(other.checkpoint && bundled(other.checkpoint)))))
          throw forward.continued ? onlyFirst() : new Error("The return is missing part of the project. Keep the Thread in the cloud.")
        await worktrees.returnWrite(plan.cloudThread, async () => {
          const kept = plan.laying?.length ? plan.kept : await timed("kept", () => this.#keepAgain(plan))
          if (!kept) throw new Error("The original worktree copy is missing. Keep this Thread in the cloud.")
          const members = [
            { path: plan.folder, file, checkpoint: onBranchHere(departure.checkpoint, forward) },
            ...others.map(({ repository, file }) => ({ ...repository, file, checkpoint: onBranchHere(repository.checkpoint, forward, forward.others.find((other) => other.path === repository.path)) })),
          ]
          await timed("checkpointApplied", () => this.#replaceProject(plan, kept, members, scratch))
          canRestore = true
          for (const entry of plan.laying ?? []) {
            if (!entry.merge) continue
            const { merged, conflicts, mine, guessed } = entry.merge
            const prefix = entry.path === plan.folder ? "" : entry.path + ": "
            landed.push({ merged: merged.map((path) => prefix + path), conflicts: conflicts.map((path) => prefix + path), mine, guessed })
          }
        })
      } finally {
        await rm(scratch, { recursive: true, force: true })
      }
      const received = await timed("records", () => withFreshLink(() => account.threadRecords(plan.cloudThread), (link) => this.#options.receiveRecords(link, departure.sessions)))
      hostLog("returns", "a return's checkout and records were taken here", {
        move: plan.move, ...parts,
        ahead: ahead.map((each) => `${each.harness}: ${describeSync(each)}`).join("; "),
        sessions: received.map((each) => `${each.harness}: pulled ${describeSync(each.pulled)}; ${each.restored.kind}${"ms" in each.restored ? ` in ${each.restored.ms} ms` : ""}`).join("; "),
      })
      for (const each of received) {
        const restored = each.restored
        if (restored.kind === "outdated") {
          // Never refused for its version, as an arrival isn't: its records stay kept, and it goes on from Mako's transcript.
          hostLog("returns", "a returning session another build wrote goes on from Mako's transcript here", { move: plan.move, harness: each.harness, nativeId: each.nativeId, wrote: restored.wrote?.version ?? null, installed: restored.installed })
          for (const session of plan.sessions) {
            if (session.harness !== each.harness || session.nativeId !== each.nativeId) continue
            session.transcript = true
            if (session.begun && each.kept) session.path = each.kept
          }
          continue
        }
        if (restored.kind === "forked") throw new Error(`${each.harness} here holds a copy of this session that went on without the cloud's turns.`)
        if (restored.kind === "refused") throw new Error(restored.reason)
        for (const session of plan.sessions) if (session.harness === each.harness && session.nativeId === each.nativeId) session.path = restored.path
      }
      this.#everyConversationCarried(plan)
      // Nothing can refuse the return from here: what came back from outside the worktree goes in place, weighed against
      // the files as they are now, each file on its own; and the Thread's file history is taken.
      const waiting = join(this.#options.outside ?? join(this.#options.folder, "..", "outside"), plan.thread)
      const opened = carried
      const done: OutsideReturned = opened
        ? await timed("outside", async () => {
          // What left this Mac, by path and hash: the only files the way back may put in place or remove.
          const left = new Map((forward.carry?.manifest.outside ?? []).map((entry) => [entry.path, entry.sha256]))
          const steps = await planOutsideReturn(opened.carry, left)
          return returnOutside({
            ...opened,
            bytes: async (path) => {
              const bytes = outsideBytes.get(path)
              if (!bytes) throw new Error("its bytes didn't come with the carry")
              return bytes
            },
          }, steps, waiting)
        })
        : { placed: [], removed: [], waiting: [], unsent: [], failed: [] }
      if (done.failed.length) hostWarn("returns", "files outside the worktree didn't come back to their places", { move: plan.move, failed: done.failed.map((each) => `${each.path}: ${each.why}`).join("; ").slice(0, 2_000) })
      const history = carried?.history ? (await this.#options.carryHistory?.(carried.history, mapHere(forward))) ?? false : undefined
      // Its plan and rules as the cloud left them; a machine from before carries none, and those here stand.
      if (carried?.tree) plan.tree = carried.tree
      if (carried?.notes) this.#options.carryNotes?.(plan.thread, { files: carried.notes.files, ...(carried.notes.apiRun !== undefined && { apiRun: carried.notes.apiRun }) })
      const mine = landed.find((each) => each.mine)?.mine
      const apart = done.waiting.length + done.unsent.length > 0
      const outside: ReturnLanded["outside"] = {
        placed: done.placed, removed: done.removed, waiting: done.waiting,
        ...done.unsent.length && { unsent: done.unsent }, ...done.failed.length && { failed: done.failed }, ...apart && { kept: waiting },
      }
      const result: ReturnLanded = { merged: landed.flatMap((each) => each.merged), conflicts: landed.flatMap((each) => each.conflicts), ...mine && { mine }, ...landed.some((each) => each.guessed) && { guessed: true as const }, outside }
      // Said only when it wasn't simply laid down: the person's changes merged in, or anything from outside the worktree.
      if (result.merged.length || result.mine || done.placed.length || done.removed.length || done.waiting.length || done.unsent.length || done.failed.length) plan.landed = result
      const note = landedNote(result, waiting)
      if (note) plan.note = note
      if (carried || plan.landed) hostLog("returns", "a return's carry was taken here", { move: plan.move, merged: result.merged.length, conflicts: result.conflicts.length, placed: done.placed.length, removed: done.removed.length, waiting: done.waiting.length, unsent: done.unsent.length, failed: done.failed.length, ...history !== undefined && { history } })
    } catch (error) {
      const reason = errorMessage({ error })
      // What the person reads is the reason; what lay beneath it (a store's own error, the versions and columns a
      // refusal weighed) is for the log alone.
      const cause = error instanceof Error && error.cause !== undefined ? errorMessage({ error: error.cause }) : undefined
      hostWarn("returns", "a return could not be completed here", { move: plan.move, reason, ...cause !== undefined && { cause } })
      if (error instanceof ProjectMissingError) plan.missing = error.missing
      if (error instanceof MoveCheckpointError && error.fix) plan.fix = error.fix
      // This write also ends checkout recovery. A host interrupted during
      // rollback must already have warned about the copies it leaves behind.
      plan.reason = failureReason(plan, reason)
      await this.#write(plan)
      if (canRestore && plan.kept && plan.laying?.length) {
        try {
          await worktrees.returnWrite(plan.cloudThread, () => this.#restoreProject(plan))
        } catch (restore) {
          hostWarn("returns", "the checkout could not be safely restored and the original copies stay", { move: plan.move, error: errorMessage({ error: restore }) })
          return this.#giveBack(plan, plan.reason)
        }
        plan.laying = undefined
        plan.reason = reason
        await this.#write(plan)
      }
      return this.#giveBack(plan, plan.reason)
    }
    plan.phase = "applied"
    plan.timings.applied = Date.now() - plan.began
    await this.#write(plan)
    return undefined
  }

  /**
   * A take's step 4: the machine's checkout laid in the worktree made for it, each Session's records taken into its
   * harness's store here, and what it carried from outside its folder kept apart, since none of it left this device. A
   * failure gives the Thread back to the cloud. Only verified disposable worktrees go (`#stay`).
   */
  async #takeHere(plan: ReturnPlan): Promise<ThreadReturnOutcome | undefined> {
    const departure = plan.departure
    const take = plan.take
    if (!departure || !take) throw new Error("the return was released with nothing packed")
    if (plan.reason !== undefined) return this.#giveBack(plan, plan.reason, true)
    const account = this.#account()
    try {
      let carried: OpenedCarry | undefined
      const outsideBytes = new Map<string, Buffer>()
      /** The project's other repositories, each by its own checkpoint, laid at its place in the folder here. */
      const others: Array<{ path: string; file: string; checkpoint: MoveCheckpoint }> = []
      const scratch = await mkdtemp(join(this.#options.folder, `${plan.move}-take-`))
      try {
        const file = join(scratch, "checkpoint.bundle")
        await account.readCheckpoint(plan.cloudThread, departure.checkpoint.sha256, file)
        if (departure.carry) {
          const carryFile = join(scratch, "carry.bundle")
          await account.readCheckpoint(plan.cloudThread, departure.carry.sha256, carryFile)
          carried = await openCarry(this.#options.git, carryFile, departure.carry, scratch)
          // A project of several: its folder made here now, as the carry names it, and the one worktree planned goes.
          const repositories = carried.carry.repositories
          if (repositories[0]?.path !== plan.folder) throw new Error("The returning project names a different primary repository.")
          if (repositories.length > 1 && !take.project) {
            const folder = carried.carry.folder
            const project = await this.#options.worktrees.returnWrite(plan.cloudThread, () => this.#makeTakeProject(plan, folder, repositories))
            await this.#dropTakeWorktree(plan)
            const first = project.members[0]
            take.project = project
            take.created = first.created
            take.here = first.path
            take.repoRoot = first.repoRoot
            await this.#write(plan)
          }
          for (const repository of repositories.slice(1)) {
            const member = take.project?.members.find((each) => each.from === repository.path)
            if (!member || member.origin !== repository.url) throw new Error(`the cloud's carry named ${repository.path}, which this device's project doesn't hold`)
            const bundle = join(scratch, `${repository.checkpoint.sha256}.bundle`)
            await account.readCheckpoint(plan.cloudThread, repository.checkpoint.sha256, bundle)
            others.push({ path: member.path, file: bundle, checkpoint: repository.checkpoint })
          }
          for (const entry of carried.carry.outside) outsideBytes.set(entry.path, await carried.bytes(entry.path))
        }
        const members = [{ path: take.here, file, checkpoint: departure.checkpoint }, ...others]
        await this.#options.worktrees.returnWrite(plan.cloudThread, () => this.#replaceProject(plan, undefined, members, scratch))
      } finally {
        await rm(scratch, { recursive: true, force: true })
      }
      const received = await withFreshLink(() => account.threadRecords(plan.cloudThread), (link) => this.#options.receiveRecords(link, departure.sessions))
      hostLog("returns", "a taken Thread's checkout and records came here", { move: plan.move, sessions: received.map((each) => `${each.harness}: pulled ${describeSync(each.pulled)}; ${each.restored.kind}`).join("; ") })
      for (const each of received) {
        const restored = each.restored
        const mine = plan.sessions.filter((session) => session.harness === each.harness && session.nativeId === each.nativeId)
        if (restored.kind === "outdated") {
          for (const session of mine) {
            session.transcript = true
            if (each.kept) session.path = each.kept
          }
          continue
        }
        if (restored.kind === "forked") throw new Error(`${each.harness} here holds a copy of this session that went on without the cloud's turns.`)
        if (restored.kind === "refused") throw new Error(restored.reason)
        for (const session of mine) session.path = restored.path
      }
      // Before anything is claimed: a conversation begun there after the take was planned would be left on a machine
      // that ends, so it's given back instead.
      const carriedHere = new Set([...plan.sessions.map((session) => session.conversationId), ...plan.left])
      const missed = (this.#options.take?.rows(plan.cloudThread) ?? []).filter((row) => !carriedHere.has(row.conversation))
      if (missed.length) throw new Error("A conversation began in the cloud as the Thread set off; bring it here again to bring that one too.")
      const pathless = plan.sessions.find((session) => !session.path)
      if (pathless) throw new Error(`${pathless.harness}'s session ${pathless.nativeId} didn't come here.`)
      // Nothing outside the worktree left this device, so nothing from there is put in place: each waits, kept apart.
      const waiting = join(this.#options.outside ?? join(this.#options.folder, "..", "outside"), plan.thread)
      const opened = carried
      const done: OutsideReturned = opened
        ? await returnOutside({
          ...opened,
          bytes: async (path) => {
            const bytes = outsideBytes.get(path)
            if (!bytes) throw new Error("its bytes didn't come with the carry")
            return bytes
          },
        }, await planOutsideReturn(opened.carry, new Map()), waiting)
        : { placed: [], removed: [], waiting: [], unsent: [], failed: [] }
      // Its files named where they are here, not where the machine, or the device that moved it there, had them.
      if (carried?.history) await this.#options.carryHistory?.(carried.history, takenPlaces(plan.folder, carried.carry.folder, take))
      if (carried?.tree) plan.tree = carried.tree
      if (carried?.notes) this.#options.carryNotes?.(plan.thread, { files: carried.notes.files, ...(carried.notes.apiRun !== undefined && { apiRun: carried.notes.apiRun }) })
      if (done.unsent.length || done.waiting.length || done.failed.length) {
        const result: ReturnLanded = { merged: [], conflicts: [], outside: { placed: [], removed: [], waiting: done.waiting, ...done.unsent.length && { unsent: done.unsent }, ...done.failed.length && { failed: done.failed }, kept: waiting } }
        plan.landed = result
        const note = landedNote(result, waiting)
        if (note) plan.note = note
      }
    } catch (error) {
      const reason = errorMessage({ error })
      hostWarn("returns", "a Thread couldn't be taken here; it's given back to the cloud", { move: plan.move, reason })
      plan.reason = reason
      await this.#write(plan)
      return this.#giveBack(plan, reason)
    }
    plan.phase = "applied"
    plan.timings.applied = Date.now() - plan.began
    await this.#write(plan)
    return undefined
  }

  /** A taken Thread's worktree here kept as its own, as one Mako made for it is. */
  async #keepTakeWorktree(plan: ReturnPlan): Promise<void> {
    const take = plan.take
    if (!take || !this.#options.take) return
    await this.#verifyProject(plan)
    const git = this.#options.git
    const read = async (path: string) => {
      const [base, branch] = await Promise.all([
        git.output(path, ["rev-parse", "HEAD"]).then((text) => text.trim()),
        git.output(path, ["symbolic-ref", "-q", "--short", "HEAD"]).then((text) => text.trim(), () => ""),
      ])
      return { base, branch }
    }
    if (!take.project) {
      const { base, branch } = await read(take.here)
      this.#options.take.attachWorktree({ path: take.here, thread: plan.thread, repoRoot: take.repoRoot, project: take.repoRoot, branch, base })
      return
    }
    // A project of several, kept as a start in one keeps it: one row for the folder mirroring the project, and each
    // repository's worktree inside it.
    const members = await Promise.all(take.project.members.map(async (member) => ({ ...member, ...await read(member.path) })))
    const first = members[0]
    this.#options.take.attachWorktree({ path: take.project.folder, thread: plan.thread, repoRoot: take.project.root, project: take.project.root, branch: first.branch, base: first.base }, members.map(({ path, repoRoot, base }) => ({ path, repoRoot, base })))
  }

  /** Plan every merge from the copies the person can recover. An import cannot establish a new baseline. */
  async #replaceProject(plan: ReturnPlan, kept: Kept | undefined, members: Pick<ProjectCheckpoint, "path" | "checkpoint" | "file">[], scratch: string): Promise<void> {
    const git = this.#options.git
    const remaining: ProjectCheckpoint[] = []
    const earlier = plan.laying ?? []
    const take = plan.take
    const paths = members.map(member => member.path)
    const roots = this.#options.worktrees.roots(plan.thread, [...new Set([...paths, ...(kept?.others ?? []).map((other) => other.path), ...plan.continued?.apart ?? []])])
    if (take?.project && take.project.members.length !== paths.length) throw new Error("A repository is missing from the arriving project.")
    const fresh = (path: string) => take?.project ? take.project.members.find(each => each.path === path)
      : take && { created: take.created, repoRoot: take.repoRoot, origin: take.repository.url }
    for (const [at, member] of members.entries()) {
      const { path, checkpoint } = member
      const saved = earlier[at]
      if (saved !== undefined) {
        if (saved.path !== path || JSON.stringify(saved.checkpoint) !== JSON.stringify(checkpoint))
          throw new Error("The interrupted checkout could not be verified. Keep the Thread in the cloud.")
        continue
      }
      if (!kept) {
        const destination = fresh(path)
        if (!destination?.created || !destination.origin) throw new Error("The new worktree could not be verified. Keep the Thread in the cloud.")
        const { created, repoRoot, origin } = destination
        remaining.push({ ...member, before: { ...initialCheckout(created), repoRoot, origin } })
        continue
      }
      const copy = path === plan.folder ? kept : kept.others?.find((each) => each.path === path)
      if (!copy?.trees || !copy.origin || copy.repoRoot !== roots.get(path)) throw new Error("A repository has no verified local copy. Keep the Thread in the cloud.")
      const base = copy.like
      const item: ProjectCheckpoint = { ...member, before: copy }
      if (base && !await sameCheckout(git, path, base, copy)) {
        const file = bundled(base) ? join(scratch, base.sha256 + ".base.bundle") : undefined
        if (file) await this.#account().readCheckpoint(plan.cloudThread, base.sha256, file)
        item.merge = { base, mine: copy.checkpoint, bundles: { base: file, mine: copy.file } }
      } else if (!base && plan.continued) {
        // The account couldn't say what the cloud began from, and this checkout may hold the person's changes.
        item.merge = { mine: copy.checkpoint, bundles: { mine: copy.file } }
      }
      remaining.push(item)
    }
    if (earlier.length > members.length) throw new Error("A repository is missing from the interrupted return.")
    if (earlier.length) await this.#verifyProject(plan)
    const pending = await prepareProjectCheckpoints(git, remaining)
    for (const saved of earlier) {
      const created = fresh(saved.path)?.created
      if (take && !created) throw new Error("The interrupted worktree could not be verified.")
      await verifyMoveCheckpoint(git, saved.path, expectedCheckout(saved), created)
    }
    for (const { path, checkpoint } of remaining) {
      const apply = pending.get(path)!
      plan.laying = [...plan.laying ?? [], { path, checkpoint, merge: apply.merge }]
      await this.#write(plan)
      await apply()
    }
  }

  /** Recheck the local registration and the Git link, including after a restart
   * or a records write. A different clone can have exactly the expected trees. */
  async #verifyProject(plan: ReturnPlan): Promise<void> {
    const { take, kept } = plan
    const members = take ? take.project?.members ?? [{ path: take.here, repoRoot: take.repoRoot, origin: take.repository.url, created: take.created }]
      : kept && [{ path: plan.folder, ...kept }, ...kept.others ?? []]
    if (!members) throw new Error("The original checkout could not be verified.")
    const roots = this.#options.worktrees.roots(plan.thread, [...members.map(member => member.path), ...plan.continued?.apart ?? []])
    for (const member of members) {
      const { path, repoRoot, origin } = member
      // Older hosts recorded no roots in applied plans. Finishing their claim
      // writes no files. Never infer a root for a replacement or rollback.
      const root = repoRoot ?? (plan.phase === "applied" ? roots.get(path) : undefined)
      if (!root || (!take && roots.get(path) !== root))
        throw new Error("Restore the original project to finish bringing this Thread back.")
      await verifyReturningWorktree(this.#options.git, path, root, origin, "created" in member ? member.created : undefined)
    }
  }

  /** Only put a copy back over the exact result we intended. A late edit or a partial
   * checkout leaves the worktree and the kept bundles available for recovery. */
  async #restoreProject(plan: ReturnPlan): Promise<void> {
    await this.#verifyProject(plan)
    const members: ProjectCheckpoint[] = []
    for (const entry of plan.laying ?? []) {
      const copy = entry.path === plan.folder ? plan.kept : plan.kept?.others?.find((other) => other.path === entry.path)
      if (!copy) throw new Error("The original worktree copy is missing.")
      members.push({ path: entry.path, checkpoint: copy.checkpoint, file: copy.file, before: { repoRoot: copy.repoRoot, origin: copy.origin, checkpoint: expectedCheckout(entry) } })
    }
    const pending = await prepareProjectCheckpoints(this.#options.git, members)
    for (const apply of pending.values()) await apply()
  }

  async #giveBack(plan: ReturnPlan, reason: string, recovering = false): Promise<ThreadReturnOutcome> {
    if (plan.from === "archive") return this.#stayArchived(plan, reason)
    const account = this.#account()
    if (recovering) {
      const state = await heard(account.returnState(plan.cloudThread, plan.move))
      if (state?.phase === "given-back") return this.#stay(plan, state.reason)
      if (state?.phase !== "released") throw new Error("The cloud has not confirmed the return's state.")
    }
    const given = await heard(account.giveBackReturn(plan.cloudThread, plan.move, reason))
    if (given.phase === "given-back") return this.#stay(plan, given.reason)
    throw new Error(localWords(`the cloud reads the return as ${given.phase} after this Mac gave it back`))
  }

  /**
   * What the agents of a Thread that came back hear on their next turn about how its work landed, each once: the
   * person's changes merged in, conflicts to resolve, files outside the worktree waiting (`landedNote`). Recorded as
   * heard in the return's plan, so a restart doesn't say it again.
   */
  notices(conversationId: string, signal?: AbortSignal): Promise<string[]> {
    if (!this.#untold.has(conversationId)) return Promise.resolve([])
    // Persist before returning the note to its prompt, not in the background after the agent has heard it.
    // The same queue serializes two agents updating one return and duplicate calls for one conversation.
    const hearing = this.#noting.then(async () => {
      signal?.throwIfAborted()
      const untold = this.#untold.get(conversationId)
      if (!untold?.length) return []
      for (const { move } of untold) {
        const plan = await this.#read(move)
        signal?.throwIfAborted()
        await this.#write({ ...plan, told: [...new Set([...plan.told ?? [], conversationId])] })
      }
      // A prompt that stopped waiting sends no note. Keep it queued even if its write finished late.
      signal?.throwIfAborted()
      const remaining = (this.#untold.get(conversationId) ?? []).filter(each => !untold.some(told => told.move === each.move))
      if (remaining.length) this.#untold.set(conversationId, remaining)
      else this.#untold.delete(conversationId)
      return untold.map(({ note }) => note)
    })
    // Failed or cancelled persistence leaves the notice queued; the prompt can skip it and try on a later turn.
    this.#noting = hearing.then(() => undefined, error => hostWarn("returns", "couldn't record that an agent heard how its return landed", { conversation: conversationId, error: errorMessage({ error }) }))
    return hearing
  }

  /** A return's note, for each of its conversations that hasn't heard it. */
  #tell(plan: ReturnPlan): void {
    if (!plan.note || plan.phase !== "done") return
    for (const { conversationId } of plan.sessions) {
      if (plan.told?.includes(conversationId)) continue
      const untold = (this.#untold.get(conversationId) ?? []).filter((each) => each.move !== plan.move)
      this.#untold.set(conversationId, [...untold, { move: plan.move, note: plan.note }])
    }
  }

  /**
   * Before anything is claimed: every conversation the cloud Thread has, that this Mac's store places in it, comes back
   * with this return. One begun there after the return was planned (a tab opened as it began) would be left on a
   * machine that ends, so the Thread is given back instead, and the person brings it back again.
   */
  #everyConversationCarried(plan: ReturnPlan): void {
    const threads = this.#options.threads()
    if (!threads) throw new Error("The Thread store closed.")
    const carried = new Set([...plan.sessions.map((session) => session.conversationId), ...plan.left])
    const there = new Set(this.#options.cloud.threadConversations(plan.cloudThread).map((each) => each.conversationId))
    const missed = threads.threadSessions(plan.thread).flatMap((session) => session.journals).filter((journal) => there.has(journal) && !carried.has(journal))
    if (missed.length) throw new Error("A conversation began in the cloud as the Thread set off back; bring it back again to bring that one too.")
    const sessions = plan.sessions.filter((session) => session.begun)
    const pathless = sessions.find((session) => !session.path)
    if (pathless) throw new Error(`${pathless.harness}'s session ${pathless.nativeId}, begun in the cloud, didn't come back.`)
  }

  /**
   * Files each session under the folder it goes on in here, before this Mac runs it: one whose machine held the folder at
   * another path came back filed under that one. Its next open files it again, so a harness that can't now fails nothing.
   */
  async #refile(plan: ReturnPlan): Promise<void> {
    for (const session of plan.sessions) {
      if (!session.path || session.transcript) continue
      try {
        session.path = await this.#options.refile?.({ ...session, path: session.path }, plan.take?.here ?? plan.folder) ?? session.path
      } catch (error) {
        hostWarn("returns", "a returned session couldn't be filed under its folder here yet", { move: plan.move, harness: session.harness, nativeId: session.nativeId, error: errorMessage({ error }) })
      }
    }
  }

  /**
   * Step 5's claim: the Thread and every Session it has as this Mac's store records them now, each one past its
   * generation here, those it gained in the cloud included, so none is left owned by a machine that ends.
   */
  #claim(plan: ReturnPlan): void {
    const threads = this.#options.threads()
    if (!threads) throw new Error("The Thread store closed.")
    if (plan.take) {
      // A take claims the Thread as the account listed it, which this store may not hold at all yet.
      const releasedAt = plan.timings.released === undefined ? Date.now() : plan.began + plan.timings.released
      this.#options.claim({ operationId: namedUuid(`mako return\0${plan.move}\0claim`), handoff: { ...plan.forward, releasedAt }, actor: threads.person() })
      return
    }
    const here = threads.threadHandoff(plan.thread)
    const handoff = HandoffSchema.parse({
      move: plan.move,
      source: { kind: "cloud", runtime: cloudRuntimeOf(plan.cloudThread) },
      target: threads.self,
      releasedAt: plan.timings.released === undefined ? Date.now() : plan.began + plan.timings.released,
      thread: here.thread,
      sessions: here.sessions.map((session) => ({ ...session, generation: session.generation + 1 })),
    })
    this.#options.claim({ operationId: namedUuid(`mako return\0${plan.move}\0claim`), handoff, actor: threads.person() })
  }

  async #stay(plan: ReturnPlan, reason: string): Promise<ThreadReturnOutcome> {
    plan.phase = "staying"
    plan.reason = failureReason(plan, reason)
    await this.#write(plan)
    if (!plan.laying?.length) await dropKept(plan.kept)
    await this.#dropTakeWorktree(plan)
    // Its machine runs it again once told; until then it's still the cloud's, and a later start tells it.
    await this.#tellStay(plan).catch((error: Error) => hostWarn("returns", "a machine still to be told its Thread stays couldn't be told yet", { move: plan.move, error: error.message }))
    hostLog("returns", "a Thread stayed in the cloud", { move: plan.move, reason })
    const outcome = stayedOutcome(plan)
    this.#options.step(plan.asked, plan.move, outcome)
    return outcome
  }

  /** A restore that couldn't be taken here: its worktree was put back, and the Thread stays archived in the cloud. */
  async #stayArchived(plan: ReturnPlan, reason: string): Promise<ThreadReturnOutcome> {
    plan.phase = "stayed"
    plan.reason = `${reason.replace(/[.\s]*$/, "")}. It stays archived.`
    await this.#write(plan)
    if (!plan.laying?.length) await dropKept(plan.kept)
    hostLog("returns", "an archived Thread couldn't be restored here; it stays archived", { move: plan.move, reason })
    const outcome = stayedOutcome(plan)
    this.#options.step(plan.asked, plan.move, outcome)
    return outcome
  }

  /** The machine takes back the Thread it released as it packed; nothing to tell when it was never asked to pack. */
  async #tellStay(plan: ReturnPlan): Promise<void> {
    // An older journal or an already accepted receipt may still name just the records error.
    plan.reason = failureReason(plan, plan.reason ?? "It stays in the cloud.")
    if (plan.departing) await this.#options.cloud.callThread(plan.cloudThread, "mako:move-stay", [{ move: plan.move, device: plan.device, reason: plan.reason.slice(0, 2_000) }], plan.asked)
    plan.phase = "stayed"
    await this.#write(plan)
  }

  #account(): CloudAccount {
    const account = this.#options.account()
    if (!account) throw new Error(localWords("This Mac signed out of Mako Cloud."))
    return account
  }

  async #read(move: MoveId): Promise<ReturnPlan> {
    return ReturnPlanSchema.parse(JSON.parse(await readFile(join(this.#options.folder, `${move}.json`), "utf8")))
  }

  async #write(plan: ReturnPlan): Promise<void> {
    await mkdir(this.#options.folder, { recursive: true })
    // Beside it under a name of its own, so two writers never rename one half-written file.
    await writeFileAtomically(join(this.#options.folder, `${plan.move}.json`), JSON.stringify(ReturnPlanSchema.parse(plan)))
  }
}

/** Every copy of the worktree a plan keeps: its first repository's and each other's. */
function keptFiles(kept: Kept | undefined): string[] {
  return kept ? [kept.file, ...(kept.others ?? []).map((other) => other.file)] : []
}

/** A return over, or given up: every copy of the worktree it kept goes, each repository's. */
async function dropKept(kept: Kept | undefined): Promise<void> {
  for (const file of keptFiles(kept)) await rm(file, { force: true })
}

/** At most this many paths are named in a note; the rest are counted. */
const NOTE_PATHS = 5

/** Paths named in a sentence: the first few, then how many more. */
function named(paths: readonly string[]): string {
  const shown = paths.slice(0, NOTE_PATHS).join(", ")
  return paths.length > NOTE_PATHS ? `${shown} and ${paths.length - NOTE_PATHS} more` : shown
}

/**
 * What an agent back from the cloud hears about how its work landed, when it wasn't simply laid down: the person's
 * changes merged in, the files that hold conflict markers, the branch their commits are on, and files outside the
 * worktree the person had changed meanwhile, whose cloud copies wait. Undefined when there's nothing to say.
 */
export function landedNote(landed: ReturnLanded, waiting: string): string | undefined {
  const lines: string[] = []
  const conflicts = new Set(landed.conflicts)
  const clean = landed.merged.filter((path) => !conflicts.has(path))
  if (clean.length) lines.push(localWords(`While you worked in the cloud, the user changed ${clean.length === 1 ? "a file" : `${clean.length} files`} in this worktree on their Mac; Mako kept their changes beside yours: ${named(clean)}.`))
  if (conflicts.size) lines.push(`You and the user both changed ${named([...conflicts])}: ${conflicts.size === 1 ? "it holds" : "they hold"} Git's conflict markers, theirs as \`mako/merge/this-mac\` and yours as \`mako/merge/cloud\`. Resolve them before building on ${conflicts.size === 1 ? "it" : "them"}.`)
  if (landed.guessed && landed.mine) lines.push(`Mako couldn't tell what you began from in the cloud, so something you or the user had removed since may be back. The user's worktree as it was before is on \`${landed.mine}\`: compare it with this one, and put right what differs by mistake.`)
  else if (landed.mine) lines.push(`The user's own commits on this branch meanwhile are on \`${landed.mine}\`.`)
  if (landed.outside.waiting.length) lines.push(`Files outside the worktree that you changed in the cloud, and the user changed here meanwhile, kept the user's version; yours wait under ${waiting}: ${named(landed.outside.waiting)}.`)
  if (landed.outside.unsent?.length) lines.push(localWords(`Files you wrote outside the worktree in the cloud that never came from this Mac weren't put in place; they wait under ${waiting}: ${named(landed.outside.unsent)}.`))
  if (landed.outside.failed?.length) lines.push(`Files outside the worktree that couldn't be written back on the user's Mac: ${named(landed.outside.failed.map((each) => `${each.path} (${each.why})`))}.`)
  return lines.length ? lines.join(" ") : undefined
}

/** A cloud receipt can predate local recovery. Only the local journal can prove rollback finished. */
function failureReason(plan: ReturnPlan, reason: string): string {
  return plan.kept && plan.laying?.length
    ? "The return may have updated only part of the project. Mako kept the original worktree copies. Save your local changes before retrying."
    : reason
}

/** How a return that stayed answers, from its plan: why, and what lets it come (the project's folder). */
function stayedOutcome(plan: ReturnPlan): Extract<ThreadReturnOutcome, { kind: "stayed" }> {
  const { missing, fix } = plan
  const reason = plan.reason ?? "It stayed in the cloud."
  const retained = plan.take?.retained?.filter((path) => existsSync(path))
  return { kind: "stayed", reason: retained?.length ? reason + " Review the files kept in " + retained.join(", ") + "." : reason, ...missing && { missing }, ...fix && { fix } }
}

/** Where the folders of the machine's checkout are in a take's: `folder` the first repository's, `root` the one around them all. */
function takenPlaces(folder: string, root: string, take: NonNullable<ReturnPlan["take"]>): PathMap {
  if (!take.project) return [{ from: folder, to: take.here }]
  // An early machine's carry names its first repository as the root (`#makeTakeProject`).
  return [...root !== folder ? [{ from: root, to: take.project.folder }] : [], ...take.project.members.map(({ from, path }) => ({ from, to: path }))]
}

/** A cloud call whose answer this Mac didn't get: what's unsettled waits on the cloud, not on anything here. */
class UnheardError extends Error {
  constructor(cause: unknown) {
    super(errorMessage({ error: cause }), { cause })
    this.name = "UnheardError"
  }
}

/** A step the cloud answers, marked so a failure reads as the cloud unheard. */
async function heard<Value>(call: Promise<Value>): Promise<Value> {
  try {
    return await call
  } catch (error) {
    throw new UnheardError(error)
  }
}

/** What an unsettled return says: who it waits on, where the Thread is meanwhile, and what asks again. */
function unsettledReason(waitsOn: ReturnWaitsOn, phase: ReturnPlan["phase"], message: string): string {
  const again = "Ask again, or Mako asks when it next starts."
  if (phase === "claimed")
    return waitsOn === "cloud"
      ? localWords(`It runs on this Mac, and Mako couldn't tell the cloud it's done: ${message}. Its cloud machine stays until the cloud hears. ${again}`)
      : localWords(`It runs on this Mac, and Mako couldn't finish setting up its conversations here: ${message}. ${again}`)
  if (waitsOn === "here")
    return localWords(`This Mac couldn't finish taking the Thread: ${message}. The cloud let it go, so it runs nowhere until this Mac does. ${again}`)
  return phase === "preparing"
    ? `Mako couldn't hear the cloud: ${message}. Until it does, it can't tell whether the cloud let the Thread go, so it runs nowhere. ${again}`
    : localWords(`Mako couldn't hear the cloud: ${message}. The cloud let the Thread go and this Mac hasn't taken it, so it runs nowhere until Mako hears. ${again}`)
}
