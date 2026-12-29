import type { ThreadStore } from "../threads/index.js"
import { isDeepStrictEqual } from "node:util"
import { GrantSchema, callDigest, type Grant, type CarriedAuth } from "@mako/protocol/device-trust"
import type { MoveFiles, TransferCapacity } from "../control/index.js"
import { moveBase, TransferScope, temporaryMove, moveAccount, moveProject } from "./move-bytes.js"
import { existsSync } from "node:fs"
import { mkdir, readdir, readFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { z } from "zod"
import { hostClient } from "../base/host-client.js"
import type { Git } from "@mako/git"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { decodeOperation } from "@mako/protocol"
import { MOVE_ANSWER_WAIT_MS, MOVE_ARRIVAL_OP, MOVE_HANDOVER_OPS, MOVE_REASON_MAX, MoveCheckpointSchema, MoveHandOverRequestSchema, type MoveCheckpoint, type MoveAnswer, type MoveHandOverRequest } from "@mako/protocol/moves"
import { selectionOf } from "../contracts/accounts.js"
import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { hostCallSchema } from "../contracts/host-call-inputs.js"
import { fromHostOperation } from "../contracts/host-operations.js"
import type { JsonValue } from "../contracts/json.js"
import { sameOwner, HandoffSchema, MoveIdSchema, type ClaimReceipt, type ExecutionOwner, type Handoff, type MoveId, type Refusal, type SessionExecution } from "../contracts/thread-execution.js"
import type { Actor, SessionId, ThreadId } from "../contracts/thread-identity.js"
import { checkName } from "../base/portable-names.js"
import { joined, nameOf } from "../base/path-style.js"
import { projectMembers, memberPath, type DesktopGitAccess } from "./placed-checkouts.js"
import { checkMarker, checkProjectFolder, checkProjectLayout, checkProjectSlots, checkProjectSource } from "./device-project.js"
import { worktreeCheckout } from "../contracts/thread-worktrees.js"
import { captureMoveCheckpoint, verifyMoveCheckpoint, verifyReturningWorktree, createMoveWorktree, CreatedCheckoutSchema, initialCheckout, type BeforeReplacement } from "../workspaces/index.js"
import { defaultSignIn, MovePlanSchema, namedUuid } from "./cloud-moves.js"
import { arriveMove, FollowingFinSchema, MoveArrivalInputSchema, readyForMove, stageMove, type MoveArrivalDeps, type MoveArrivalInput, type MoveReadyInput, type MoveStage, type MoveStageInput } from "./move-arrival.js"

/**
 * A Thread arriving from another of the account's devices (docs/device-network.md): this device takes it the way a
 * cloud machine does (`move-arrival.ts`), and keeps the move's one answer itself, in its own Thread store, where the
 * cloud keeps it in the Thread's object.
 *
 * 1. Ready (`mako:move-ready` with `from`): each Session's harness is installed and signed in here, else the move is
 *    refused before the device releases anything. The Thread's worktree here is found (one it had before it left) or
 *    made, in this device's checkout of the repository, cloned when it has none (`PlacedCheckouts`), fetched so the
 *    checkpoint's base is there. A project folder of several repositories (`from.project`) gets a folder of its own
 *    here mirroring it, each repository's worktree at its place inside, made in a checkout of the whole project here.
 *    The answer names the folder and the owner this store is, which the device's release targets.
 * 2. Staged (`mako:move-stage`): records are read ahead. The device’s checkouts wait for handover.
 * 3. Handed over (`mako:move-hand-over`): the device's `MoveHandOverRequest`, kept before it's answered, then run here
 *    in order, each operation once by its id, after a restart too: the arrival first, which writes each Session's
 *    records from the device's originals and claims the move in this store (`ThreadStore.claim`); a failure before the
 *    claim refuses it there. Then each start, continued turn and waiting message, through this host's own methods.
 * 4. Answered (`mako:move-answer`, `mako:move-refuse`): the store's claim or refusal, the first standing.
 *
 * The folder here isn't the device's: each call that names the device's folder is read as this one's, and each
 * Session resumes in a folder other than its own, as its harness declares it can.
 */

/** The hand-over as this device keeps it: the device's request, and how far it ran. */
const MoveCommand = z.lazy(() => z.record(z.string(), z.json()))

const HandOverSchema = z.lazy(() => z.object({
  request: MoveHandOverRequestSchema,
  client: z.string().optional(),
  pendingPrompt: z.string().optional(),
  phase: z.enum(["arriving", "running", "done", "refused", "failed"]),
  /** The operations run so far, by id. */
  done: z.array(z.string()).default([]),
  pending: z.string().optional(),
  /** Written before claiming, before touching local files and after every Session opened. */
  setup: z.enum(["pending", "started", "ready"]).optional(),
  recipe: z.string().optional(),
  lastError: z.string().optional(),
  since: z.number(),
}))

/** A move this device got ready for: `<data root>/moves/devices/<move>.json`, written before each step it says. */
const ArrivalRecordSchema = z.lazy(() => z.object({
  move: MoveIdSchema,
  from: z.uuid(),
  transfer: TransferScope.optional(),
  grant: GrantSchema.optional(),
  staged: z.literal(true).optional(),
  thread: z.uuid(),
  following: FollowingFinSchema.optional(),
  /** The device's folder for the Thread, which every call names: its project folder, for a project of several repositories. */
  asked: z.string(),
  /** A Thread that left this device can reuse only its own unchanged repositories. */
  departure: MoveIdSchema.optional(),
  /** A new worktree starts detached at the commit chosen before creation. Keep
   * that evidence through repeated staging calls, handover and recovery. */
  fresh: z.object({
    move: MoveIdSchema,
    members: z.array(z.object({ path: z.string(), url: z.string(), created: CreatedCheckoutSchema })).min(1),
  }).optional(),
  /** A crash during non-checkout placement must not repeat effects whose outcome cannot be read back. */
  placing: z.literal(true).optional(),
  /** This device's folder for it: the worktree the Thread runs in here, or the folder mirroring its project. */
  here: z.string(),
  repoRoot: z.string(),
  /**
   * A project of several repositories: the move's own folder here (its first repository's worktree), the checkout of the
   * whole project here, and each repository's worktree with the checkout it was made from.
   */
  project: z.object({
    folder: z.string(),
    root: z.string(),
    members: z.array(z.object({ path: z.string(), repoRoot: z.string() })).min(1),
  }).optional(),
  /** A refusal asked before any hand-over came: none that comes after runs. */
  refused: z.string().optional(),
  handOver: HandOverSchema.optional(),
}))
type ArrivalRecord = z.infer<typeof ArrivalRecordSchema>
type SavedCheckout = (z.infer<typeof MovePlanSchema>["others"][number] & { repoRoot: string }) | NonNullable<ArrivalRecord["fresh"]>["members"][number]

/** One intent per repository and departure. It proves what was attempted, never that the write completed. */
const ReplacementSchema = z.lazy(() => z.object({
  departure: MoveIdSchema, move: MoveIdSchema, path: z.string(), url: z.string(), checkpoint: MoveCheckpointSchema,
}).strict())
type ReturnStep = { move: MoveId; checkpoint: MoveCheckpoint; step: "inspect" | "begin" } | { move: MoveId; step: "finished" }

export const DeviceHandOverInputSchema = z.lazy(() => z.object({ from: z.uuid(), move: z.uuid(), request: MoveHandOverRequestSchema }).strict())
type DeviceHandOverInput = z.infer<typeof DeviceHandOverInputSchema>
/** As the wire takes it: the request read by `DeviceHandOverInputSchema` in the handler, its handoff being any JSON. */
export type DeviceHandOverWire = { from: string; move: string; request: JsonValue }
export const DeviceMoveAnswerInputSchema = z.lazy(() => z.object({ move: z.uuid(), waitMs: z.number().int().min(0).max(MOVE_ANSWER_WAIT_MS).optional() }).strict())
export type DeviceMoveAnswerInput = z.infer<typeof DeviceMoveAnswerInputSchema>
export const DeviceMoveRefuseInputSchema = z.lazy(() => z.object({ move: z.uuid(), from: z.uuid(), reason: z.string().min(1).max(MOVE_REASON_MAX), handoff: HandoffSchema.optional() }).strict())
type DeviceMoveRefuseInput = z.infer<typeof DeviceMoveRefuseInputSchema>
/** As the wire takes it: IDs plain strings, which `DeviceMoveRefuseInputSchema` parses into the branded ones. */
export type DeviceMoveRefuseWire = z.input<typeof DeviceMoveRefuseInputSchema>
type DeviceHandOverState = { move: string; phase: z.infer<typeof HandOverSchema>["phase"]; step: number; of: number; lastError?: string }

/** How long an answer's ask looks at the store between reads while it's held open. */
const ANSWER_LOOK_MS = 200
/** How many times an operation after the claim is tried before the hand-over says it failed. */
const OPERATION_TRIES = 4

type DeviceArrivalsDeps = {
  files?: {
    recordsRoot: string
    capacity?: TransferCapacity
    account(): { accountId?(): string | undefined; gateway(): URL | undefined; deviceId(): Promise<string | undefined> } | undefined
    authorize(from: string, thread: string, digest: string, proof?: CarriedAuth): Promise<Grant | undefined>
    allowed(grant?: Grant): Promise<boolean>
    explicit?(remotes: readonly string[], allowed: () => Promise<boolean>): DesktopGitAccess | undefined
  }
  /** The account this device is signed in to as it claims a Thread, which owns what was that account's where it came from. */
  owner?: () => string | undefined
  /** Loaded during preparation, checked again in the claim, including after restart. */
  finAccess?: { load(): Promise<void>; allowed(): boolean }
  /** Where each move's record is kept: `<data root>/moves/devices`. */
  folder: string
  departures: string
  projectFiles(root: string): Promise<{
    version: string
    keep(checkout: string): Promise<void>
    place(thread: string, checkout: string): Promise<void>
  }>
  repositoryOf(path: string): Promise<string>
  git: Git
  threads(): Pick<ThreadStore, "assertMovePlace" | "writeMovePlace"> & {
    readonly self: ExecutionOwner
    person(): Actor
    execution(session: SessionId): SessionExecution | undefined
    claim(input: { following?: { parent: string; op: string; from: string; groupMove: string }; operationId: string; handoff: Handoff; actor: Actor; adopt?: () => void; owner?: string | undefined }): ClaimReceipt
    refuse(input: { operationId: string; handoff: Handoff; reason: string; actor: Actor }): Refusal
    arrivalAnswer(move: MoveId): { kind: "claimed"; receipt: ClaimReceipt } | { kind: "refused"; refusal: Refusal } | undefined
    lastDeparture(thread: string): MoveId | undefined
    worktrees(): ReadonlyArray<{ path: string; thread: string; repoRoot: string; project: string }>
    attachWorktree(input: { path: string; thread: ThreadId; repoRoot: string; project: string; branch: string; base: string }, repositories?: ReadonlyArray<{ path: string; repoRoot: string; base: string }>): void
  } | undefined
  /**
   * What an arrival here needs (`MoveArrivalDeps`), for a move from `from`: its records read from that device's
   * originals, its folder the Thread's worktree here, its store's claim this one's (`take`).
   */
  arrival(input: { local?: ReturnType<typeof temporaryMove>; from: string; folder: string; take: MoveArrivalDeps["take"] }): Promise<MoveArrivalDeps>
  /** This device's checkout of a repository (`PlacedCheckouts.find`): one it has, else a clone. */
  checkout(remote: string, access?: DesktopGitAccess, peer?: boolean): Promise<{ folder: string } | { refused: string }>
  /**
   * This device's checkout of a project folder of several repositories, each at its path inside
   * (`PlacedCheckouts.findProject`): one it has, else one cloned whole.
   */
  projectCheckout(name: string, members: ReadonlyArray<{ path: string; remote: string }>, access?: DesktopGitAccess, peer?: boolean): Promise<{ folder: string } | { refused: string }>
  /** Where the Thread's worktree of `repoRoot` goes here (`ThreadWorktreeService.arrivalFolder`). */
  arrivalFolder(repoRoot: string, name: string): string
  /**
   * A harness as a move here needs it: installed, signed in (`ready`, as `mako:place-harnesses` says it to the device
   * that weighs the move), and whether it resumes a session in a folder other than its own.
   */
  harness(harness: string): Promise<{ label: string; installed: boolean; ready: boolean; defaultReady: boolean; resumesElsewhere: boolean }>
  /** Recheck only the pinned harnesses after records arrive, just before claiming. */
  defaultReady(harness: string): Promise<boolean>
  /** This host's own methods, as a client calls them: each operation after the arrival. */
  received?(conversation: string, request: string): boolean
  invoke(channel: string, args: unknown[], client?: string): Promise<void>
  /** The conversations that arrived are this device's now: nothing here routes them to the device they left. */
  arrived(conversationIds: readonly string[]): Promise<void>
  /** This device's name as people read it, for what's said: "build-box". */
  name(): Promise<string>
  now?(): number
}

type ArrivalStore = NonNullable<ReturnType<DeviceArrivalsDeps["threads"]>>

/** A returning project uses the registered checkout on this device in the order the sender named its members. */
export function returningProject(had: ReturnType<ArrivalStore["worktrees"]>, members: readonly { path: string }[]) {
  const first = had[0]
  const root = first && worktreeCheckout(first)
  const rows = new Map(had.map(row => [row.path, row]))
  const changed = "The original project layout changed. Restore its worktrees or choose another device."
  if (!first || !root || root === first.path || had.length !== members.length) throw new Error(changed)
  const ordered = members.map(member => {
    const row = rows.get(joined(root, member.path))
    if (!row || row.project !== first.project || worktreeCheckout(row) !== root) throw new Error(changed)
    return { path: row.path, repoRoot: row.repoRoot }
  })
  return { here: root, repoRoot: ordered[0].repoRoot, project: { folder: ordered[0].path, root: first.project, members: ordered } }
}

export class DeviceArrivals {
  readonly #deps: DeviceArrivalsDeps
  readonly #files = new Map<string, MoveFiles>()
  /** Hand-overs running in this host, by move. */
  readonly #running = new Map<string, Promise<void>>()
  /** One change to a move's record at a time. */
  readonly #writing = new Map<string, Promise<unknown>>()

  constructor(deps: DeviceArrivalsDeps) {
    this.#deps = deps
  }

  #local(record: ArrivalRecord) {
    if (!record.transfer) return
    if (!this.#deps.files) throw new Error("This device cannot receive move files.")
    return temporaryMove(this.#deps.files.recordsRoot, record.move, record.thread, record.transfer)
  }

  async #identity(scope: TransferScope, sender: string, internal = false) {
    const account = this.#deps.files?.account()
    if (!account || scope.sender !== sender || sender === scope.receiver ||
        (!internal && hostClient() !== "gateway:desktop:" + sender) ||
        await account.deviceId() !== scope.receiver || moveAccount(account) !== scope.account)
      throw new Error("The move belongs to another device or account.")
  }

  async #check(record: ArrivalRecord, internal = false) {
    if (!record.transfer) return
    await this.#identity(record.transfer, record.from, internal)
    if (!await this.#deps.files?.allowed(record.grant) || record.refused || this.#store().arrivalAnswer(record.move))
      throw new Error("Device access changed or this move already ended.")
    for (const { id, generation } of record.transfer.generations) {
      const owner = this.#store().execution(id)
      if (owner && (owner.state !== "elsewhere" || owner.generation > generation || (owner.generation === generation && !sameOwner(owner.owner, record.transfer.source))))
        throw new Error("The move's Session generation is stale.")
    }
  }

  get receiving() {
    return this.#files.size
  }

  async bytes(input: { move: string; scope: string; command: JsonValue }) {
    const move = MoveIdSchema.parse(input.move)
    return this.#change(move, async () => {
      const record = await this.#read(move)
      if (!record?.transfer || record.handOver) throw new Error("This device isn't accepting files for that move.")
      await this.#check(record)
      const local = this.#local(record)
      if (!local || input.scope !== local.link.id) throw new Error("The files belong to another move.")
      let files = this.#files.get(move)
      if (!files) {
        const { MoveFiles } = await import("../control/index.js")
        // An idle sender can reopen its manifest and verify the partial ranges. Never evict an active write.
        if (this.#files.size >= 8) {
          const idle = [...this.#files.keys()].find(id => !this.#writing.has(id))
          if (!idle) throw new Error("Finish a move before starting another.")
          this.#files.delete(idle)
        }
        files = new MoveFiles(local.folder, this.#deps.files?.capacity)
        this.#files.set(move, files)
      }
      try {
        const command = MoveCommand.parse(input.command)
        const result = await files.run(command, () => this.#check(record))
        // The next batch can reopen the manifest. A sibling's failure may prevent staging altogether.
        if (command.action === "xfer-commit") this.#files.delete(move)
        return result
      } catch (error) {
        this.#files.delete(move)
        throw error
      }
    })
  }

  async #clear(record: ArrivalRecord) {
    this.#files.delete(record.move)
    await this.#local(record)?.clear().catch(() => hostWarn("moves", "temporary move cleanup failed", { move: record.move }))
  }

  /** Whether this device got ready for `move`: its stage is this device's to answer. */
  async knows(move: string): Promise<boolean> {
    return (await this.#read(move)) !== undefined
  }

  /** Step 1: the Thread's worktree here, found or made, and what an arrival reads ahead; refuses with the fix. */
  async ready(input: MoveReadyInput): Promise<{ bases?: (string | null)[]; folder: string; carry?: true; promptActor: true; promptHold: true; account: true; owner: ExecutionOwner; following?: true }> {
    const from = input.from
    if (!from) throw new Error("A move to a device names the device it comes from.")
    return this.#change(from.move, () => this.#ready(input, from))
  }

  async #ready(input: MoveReadyInput, from: NonNullable<MoveReadyInput["from"]>) {
    let grant: Grant | undefined
    let access: DesktopGitAccess | undefined
    if (from.transfer) {
      await this.#identity(from.transfer, from.device)
      if (from.transfer.project !== moveProject(input.folder, from.repository.url, from.project?.folder, input.repositories ?? []))
        throw new Error("The project changed before this move.")
      const files = this.#deps.files
      if (!files) throw new Error("This device cannot receive move files.")
      const local = temporaryMove(files.recordsRoot, from.move, from.thread, from.transfer)
      grant = await files.authorize(from.device, from.thread, await callDigest(local.link.id), from.proof)
      if (!await files.allowed(grant)) throw new Error("Device access changed before this move.")
      const remotes = [from.repository.url, ...input.repositories?.map(repo => repo.url) ?? []]
      const scope = from.transfer
      if (scope.history.length !== remotes.length) throw new Error("This move does not name every repository.")
      if (scope.desktopRead && grant && from.proof && !from.following) {
        access = files.explicit?.(remotes, async () => {
          await this.#identity(scope, from.device)
          return files.allowed(grant)
        })
      }
    }
    if (from.following) {
      await this.#deps.finAccess?.load()
      if (!this.#deps.finAccess?.allowed()) throw new Error("This device is not accepting Fin worktrees. Choose another device.")
    }
    const threads = this.#store()
    const name = await this.#deps.name()
    const readings = new Map<string, Awaited<ReturnType<DeviceArrivalsDeps["harness"]>>>()
    // Weighed before anything is made here, so a refusal leaves both devices as they were: the device releases nothing.
    for (const harness of new Set([...input.harnesses ?? [], ...(input.launches ?? []).map((launch) => launch.harness)])) {
      const reading = await this.#deps.harness(harness)
      readings.set(harness, reading)
      if (!reading.installed) throw new Error(`${reading.label} isn't installed there. Install it on ${name}, then move the Thread again.`)
      if (!reading.ready) throw new Error(`${reading.label} isn't signed in on ${name}. Sign in to it there, or move the Thread on another harness.`)
    }
    checkName(nameOf(from.project?.folder ?? input.folder))
    if (input.repositories?.length && !from.project) throw new Error("A move of several repositories names its project folder, and this one didn't: update Mako on the device it comes from.")
    const slots = from.project && projectMembers(from.project.folder, [{ path: input.folder, url: from.repository.url }, ...input.repositories ?? []])
    if (slots && slots.length < 2) throw new Error("Choose a project with all its repositories before moving the Thread.")
    if (slots) checkProjectSlots(slots.map(member => member.path))
    const known = await this.#read(from.move)
    if (known && (!isDeepStrictEqual(known.transfer, from.transfer) || known.thread !== from.thread || known.from !== from.device || known.following?.op !== from.following?.op || known.following?.parent !== from.following?.parent || known.following?.groupMove !== from.following?.groupMove))
      throw new Error("This move was prepared for another Thread or delegation.")
    threads.assertMovePlace(from.thread)
    const record: ArrivalRecord = known ?? { ...await this.#prepare(from, input, threads, access), following: from.following, transfer: from.transfer, grant }
    await this.#check(record)
    if (!!record.project !== !!slots || record.project && (record.asked !== from.project?.folder ||
        record.project.members.length !== slots?.length || slots.some((member, i) => record.project?.members[i]?.path !== join(record.here, member.path))))
      throw new Error("This move was prepared for another project.")
    if (record.project) await checkProjectLayout(record.project, record.here)
    if (!record.departure) await this.#checkFresh(record, input)
    if (!known) await this.#write(record)
    if (record.here !== record.asked) {
      for (const harness of input.harnesses ?? []) {
        const reading = readings.get(harness) ?? await this.#deps.harness(harness)
        if (!reading.resumesElsewhere) throw new Error(`${reading.label} can't go on in another folder, and the Thread's folder on ${name} is ${record.here}. Move it on another harness first.`)
      }
    }
    const deps = await this.#arrivalDeps(record)
    // Its other repositories are made here already, each a worktree of this device's checkout: nothing more is cloned.
    const ready = await readyForMove({ ...deps, signedIn: (harness) => readings.get(harness)?.defaultReady }, { ...input, folder: workspaceOf(record), repositories: [] })
    hostLog("moves", "this device got ready for a Thread from another", { move: record.move, from: record.from, folder: record.here, reused: known !== undefined, ...record.project && { repositories: record.project.members.length } })
    const bases: (string | null)[] = []
    if (record.transfer) {
      const members = record.project?.members ?? [{ path: record.here }]
      for (const [at, member] of members.entries()) {
        await this.#check(record)
        bases.push(await moveBase(this.#deps.git, member.path, record.transfer.history[at]))
      }
      await this.#check(record)
    }
    return { ...ready, ...bases.length && { bases }, owner: threads.self, ...record.following && { following: true as const } }
  }

  /** Stage records and check every bundle without writing the checkout. */
  stage(input: MoveStageInput): Promise<MoveStage> {
    return this.#change(input.move, () => this.#stage(input))
  }

  async #stage(input: MoveStageInput): Promise<MoveStage> {
    const record = await this.#read(input.move)
    if (!record) throw new Error("This device didn't get ready for that move.")
    await this.#check(record)
    if (record.handOver || record.refused !== undefined) throw new Error("This move is no longer staging.")
    if (!record.departure) await this.#checkFresh(record)
    if (record.transfer && !isDeepStrictEqual(input.sessions.map(({ harness, nativeId }) => ({ harness, nativeId })), record.transfer.sessions.map(({ harness, nativeId }) => ({ harness, nativeId }))))
      throw new Error("The Sessions changed before staging.")
    const folder = mapFolder(record, input.folder)
    if (folder !== workspaceOf(record)) throw new Error("Stage the prepared checkout before moving the Thread.")
    const result = await stageMove(await this.#arrivalDeps(record), { ...input, folder })
    if (record.transfer && (result.staged.length !== input.sessions.length || input.sessions.some(session => !session.holdings || !Object.keys(session.holdings).length)))
      throw new Error("The receiving device is missing required Session records.")
    await this.#check(record)
    if (record.transfer) await this.#write({ ...record, staged: true })
    return result
  }

  /**
   * Step 3: the device's hand-over, kept, then run here in order; answered at once with how it stands. Posted again,
   * the first stands.
   */
  async handOver(input: DeviceHandOverInput): Promise<DeviceHandOverState> {
    return this.#change(input.move, async () => {
      const record = await this.#read(input.move)
      if (!record || record.from !== input.from) throw new Error("This device didn't get ready for that move.")
      if (record.transfer) {
        await this.#identity(record.transfer, input.from)
        if (!record.handOver && !record.refused) await this.#check(record)
        this.#operations(record, input.request)
        const handoff = handoffOf(input.request)
        const { generations, source } = record.transfer
        if (!record.staged || handoff.move !== record.move || handoff.thread.id !== record.thread || !sameOwner(handoff.target, this.#store().self) ||
            !sameOwner(handoff.source, source) || handoff.sessions.length !== generations.length ||
            generations.some(({ id, generation }) => !handoff.sessions.some(session => session.id === id && session.generation === generation + 1)))
          throw new Error("The handoff doesn't match the prepared move.")
      }
      if (record.refused !== undefined) return stateOf(record, { request: input.request, phase: "refused", done: [], lastError: record.refused, since: this.#now() })
      if (!record.handOver) {
        record.handOver = { client: hostClient(), request: input.request, phase: "arriving", done: [], since: this.#now() }
        await this.#write(record)
        this.#files.delete(record.move)
      }
      if (record.handOver.phase === "arriving" || record.handOver.phase === "running") void this.#run(record.move)
      return stateOf(record, record.handOver)
    })
  }

  /** Step 4: the store's answer to the move, held open `waitMs` at most; null while it has none. */
  async answer(input: DeviceMoveAnswerInput): Promise<MoveAnswer | null> {
    const move = MoveIdSchema.parse(input.move)
    const record = await this.#read(move)
    if (record?.transfer) await this.#identity(record.transfer, record.from)
    const until = this.#now() + (input.waitMs ?? 0)
    for (;;) {
      const answer = await this.#answerOf(move)
      if (answer || this.#now() >= until) return answer ?? null
      await new Promise((resolve) => setTimeout(resolve, ANSWER_LOOK_MS))
    }
  }

  /** The device asks that the move never be claimed: recorded unless it already was, and answered with whichever stands. */
  async refuse(input: DeviceMoveRefuseInput): Promise<MoveAnswer> {
    const move = MoveIdSchema.parse(input.move)
    return this.#change(move, async () => {
      const threads = this.#store()
      const record = await this.#read(move)
      if (record && record.from !== input.from) throw new Error("That move isn't from this device.")
      if (record?.transfer) await this.#identity(record.transfer, input.from)
      const known = await this.#answerOf(move)
      if (known) return known
      if (record?.transfer && record.handOver) throw new Error("Wait for the destination to confirm the handoff.")
      const handoff = input.handoff ?? (record?.handOver && handoffOf(record.handOver.request))
      if (handoff) threads.refuse({ operationId: namedUuid(`mako device move\0${move}\0refuse`), handoff, reason: input.reason, actor: threads.person() })
      if (record) {
        record.refused = input.reason
        await this.#write(record)
        if (record.transfer && record.fresh) await this.#rememberFresh(record)
        if (!this.#running.has(move)) await this.#clear(record)
      }
      hostLog("moves", "a move from another device was refused before it was claimed", { move, from: input.from })
      return (await this.#answerOf(move)) ?? { kind: "refused", move, at: this.#now(), reason: input.reason }
    })
  }

  /** Every hand-over a stopped host left under way, run on from where it stood. */
  async resume(): Promise<void> {
    const resumed: Promise<void>[] = []
    const names = await readdir(this.#deps.folder).catch(() => [])
    for (const name of names) {
      if (!name.endsWith(".json")) continue
      const record = await this.#read(name.slice(0, -".json".length)).catch(() => undefined)
      const active = record && this.#running.get(record.move)
      if (active) {
        resumed.push(active)
        continue
      }
      if (record?.transfer && (record.refused || this.#store().arrivalAnswer(record.move))) await this.#clear(record)
      if (record?.handOver && (record.handOver.phase === "arriving" || record.handOver.phase === "running")) resumed.push(this.#run(record.move))
    }
    await Promise.all(resumed)
  }

  async #rememberFresh(record: ArrivalRecord) {
    const folder = join(this.#deps.folder, "fresh")
    await mkdir(folder, { recursive: true })
    await writeFileAtomically(join(folder, record.thread + ".json"), JSON.stringify(record.move))
  }

  /** An earlier refusal can leave the incoming branch checked out. Only this
   * Thread's own proven worktrees can be used again, never a same-named folder. */
  async #retry(from: NonNullable<MoveReadyInput["from"]>): Promise<ArrivalRecord | undefined> {
    const pointer = join(this.#deps.folder, "fresh", from.thread + ".json")
    if (!existsSync(pointer)) return
    const move = MoveIdSchema.parse(JSON.parse(await readFile(pointer, "utf8")))
    const prior = await this.#read(move)
    if (!prior?.fresh || prior.move !== move || prior.thread !== from.thread || prior.from !== from.device ||
        (!prior.refused && (await this.#answerOf(move))?.kind !== "refused")) throw new Error("This device cannot verify the previous arrival. Choose another device.")
    const { asked, here, repoRoot, project, fresh } = prior
    return { move: MoveIdSchema.parse(from.move), thread: from.thread, from: from.device, asked, here, repoRoot, project, fresh }
  }

  async #checkFresh(record: ArrivalRecord, input?: MoveReadyInput): Promise<void> {
    const fresh = record.fresh
    const paths = record.project?.members.map(({ path }) => path) ?? [record.here]
    const from = input?.from
    const requested = from && input && [{ path: input.folder, url: from.repository.url }, ...input.repositories ?? []]
    if (!fresh || paths.length !== fresh.members.length || (requested && (requested.length !== paths.length ||
        (from?.project?.folder ?? input?.folder) !== record.asked)))
      throw new Error("The prepared checkout could not be verified. Start a new move.")
    for (const [at, member] of fresh.members.entries()) {
      const ask = requested?.[at]
      if (paths[at] !== member.path || ask && (mapFolder(record, ask.path) !== member.path || ask.url !== member.url))
        throw new Error("This move was prepared for another checkout. Choose the project again.")
      await this.#checkCheckout(fresh.move, member.path, member)
    }
  }

  /** The Thread's worktree here: the one this device had for it, or one made in its checkout of the repository. */
  async #prepare(from: NonNullable<MoveReadyInput["from"]>, input: MoveReadyInput, threads: ArrivalStore, access?: DesktopGitAccess): Promise<ArrivalRecord> {
    const rows = threads.worktrees().filter((worktree) => worktree.thread === from.thread)
    if (!rows.length) {
      const retry = await this.#retry(from)
      if (retry) return retry
    }
    if (from.project) return this.#prepareProject(from, from.project, input, rows, access)
    const asked = input.folder
    const base = { move: MoveIdSchema.parse(from.move), from: from.device, thread: from.thread, asked }
    const had = rows[0]
    if (had && !existsSync(join(had.path, ".git"))) throw new Error("The original worktree is missing. Restore it or choose another device.")
    if (had) {
      const departure = await this.#returning(from.thread, [{ path: had.path, remote: from.repository.url }])
      if (!from.transfer) await this.#fetch(had.repoRoot, "a returning Thread's repository couldn't be fetched; its checkpoint says what it lacks")
      return { ...base, departure, here: had.path, repoRoot: had.repoRoot }
    }
    const found = await this.#deps.checkout(from.repository.url, access, !!from.transfer)
    if ("refused" in found) throw new Error(`${await this.#deps.name()} couldn't clone ${from.repository.url.replace(/^https:\/\//, "")}: ${found.refused}`)
    const repoRoot = found.folder
    // The checkpoint builds on the remote's commits as the device last saw them: fetched, so they're here.
    if (!from.transfer) await this.#fetch(repoRoot, "a repository couldn't be fetched for an arriving Thread")
    const here = this.#deps.arrivalFolder(repoRoot, nameOf(asked))
    const created = await createMoveWorktree(this.#deps.git, repoRoot, here, { peer: !!from.transfer })
    return { ...base, here, repoRoot, fresh: { move: base.move, members: [{ path: here, url: from.repository.url, created }] } }
  }

  /**
   * A project folder of several repositories: a folder here mirroring the device's (`project`), each repository's
   * worktree at the place it has inside, made in this device's checkout of the whole project. One the Thread left here
   * is taken back whole.
   */
  async #prepareProject(from: NonNullable<MoveReadyInput["from"]>, { folder: project, name }: { folder: string; name: string }, input: MoveReadyInput, had: ReturnType<ArrivalStore["worktrees"]>, access?: DesktopGitAccess): Promise<ArrivalRecord> {
    const base = { move: MoveIdSchema.parse(from.move), from: from.device, thread: from.thread, asked: project }
    const members = projectMembers(project, [{ path: input.folder, url: from.repository.url }, ...input.repositories ?? []])
    const first = members[0].path
    if (had.length) {
      const returning = returningProject(had, members)
      const departure = await this.#returning(from.thread, members.map(({ remote }, i) => ({ path: returning.project.members[i].path, remote })))
      if (!from.transfer) for (const worktree of had) await this.#fetch(worktree.repoRoot, "a returning Thread's repository couldn't be fetched; its checkpoint says what it lacks")
      return { ...base, departure, ...returning }
    }
    const found = await this.#deps.projectCheckout(name, members, access, !!from.transfer)
    if ("refused" in found) throw new Error(`${await this.#deps.name()} couldn't clone ${name}'s repositories: ${found.refused}`)
    const here = this.#deps.arrivalFolder(found.folder, nameOf(project))
    const fresh: NonNullable<ArrivalRecord["fresh"]> = { move: base.move, members: [] }
    const made = members.map(member => ({ path: join(here, member.path), repoRoot: join(found.folder, member.path) }))
    await checkProjectSource({ root: found.folder, members: made }, here)
    await mkdir(dirname(here), { recursive: true })
    await mkdir(here, { mode: 0o700 })
    for (const [index, member] of members.entries()) {
      const { repoRoot, path } = made[index]
      await checkProjectFolder(here, path)
      if (!from.transfer) await this.#fetch(repoRoot, "a repository couldn't be fetched for an arriving Thread")
      fresh.members.push({ path, url: member.remote, created: await createMoveWorktree(this.#deps.git, repoRoot, path, { peer: !!from.transfer }) })
    }
    return { ...base, fresh, here, repoRoot: join(found.folder, first), project: { folder: join(here, first), root: found.folder, members: made } }
  }

  /** Check every slot before fetching or releasing anything. A matching folder name alone proves nothing. */
  async #returning(thread: string, members: { path: string; remote: string }[]): Promise<MoveId> {
    const departure = this.#store().lastDeparture(thread)
    if (!departure) throw new Error("This device cannot verify the previous checkout. Choose another device.")
    const previous = await this.#previous(thread, departure)
    if (previous.size !== members.length) throw new Error("The project’s repositories changed. Choose another device.")
    for (const member of members) await this.#checkCheckout(departure, member.path, previous.get(member.path), member.remote)
    return departure
  }

  async #previous(thread: string, departure: MoveId) {
    const plan = MovePlanSchema.parse(JSON.parse(await readFile(join(this.#deps.departures, `${departure}.json`), "utf8")))
    if (plan.thread !== thread || plan.move !== departure) throw new Error("The saved checkout belongs to another move.")
    const primary = { path: plan.folder, url: plan.repository.url, checkpoint: plan.checkpoint, trees: plan.trees }
    const roots = new Map(this.#store().worktrees().filter(row => row.thread === thread).map(row => [row.path, row.repoRoot]))
    return new Map([primary, ...plan.others].map(member => {
      const repoRoot = roots.get(member.path)
      if (!repoRoot) throw new Error("Restore the original worktree before returning the Thread.")
      return [member.path, { ...member, repoRoot }]
    }))
  }

  /** On restart an intent is complete only if this exact checkout reads as its target. A new move can
   * build on that verified state after the original attempt was definitively refused. */
  async #checkCheckout(departure: MoveId, path: string, previous: SavedCheckout | undefined, remote?: string, attempt?: ReturnStep): Promise<BeforeReplacement | "applied"> {
    const repoRoot = previous && "repoRoot" in previous ? previous.repoRoot : undefined
    if (repoRoot) await verifyReturningWorktree(this.#deps.git, path, repoRoot)
    const origin = await this.#deps.repositoryOf(path).catch(() => undefined)
    if (!previous || !origin || origin.toLowerCase() !== previous.url.toLowerCase() || (remote && origin.toLowerCase() !== remote.toLowerCase()))
      throw new Error(`The repository at ${path} doesn’t match the previous move. Restore its original checkout or choose another device.`)
    const created = "created" in previous ? previous.created : undefined
    const original = "created" in previous ? initialCheckout(previous.created)
      : previous.checkpoint && previous.trees ? { checkpoint: previous.checkpoint, trees: previous.trees } : undefined
    if (!original) throw new Error("The original checkout could not be verified. Choose another device.")
    const file = join(this.#deps.folder, "returns", departure, namedUuid(path) + ".json")
    const saved = existsSync(file) ? ReplacementSchema.parse(JSON.parse(await readFile(file, "utf8"))) : undefined
    const same = saved && attempt && saved.move === attempt.move
    if (saved) {
      const record = await this.#read(saved.move)
      if (saved.path !== path || saved.departure !== departure || saved.url !== previous.url || !record || (record.departure ?? record.fresh?.move) !== departure ||
          record.move !== saved.move || !record.handOver || handoffOf(record.handOver.request).move !== saved.move)
        throw new Error("An earlier checkout could not be verified. Keep the Thread on its current device.")
      if (same && attempt.step !== "finished" && JSON.stringify(attempt.checkpoint) !== JSON.stringify(saved.checkpoint))
        throw new Error("The checkpoint changed during recovery. Keep the Thread on its current device.")
      if (!same && (await this.#answerOf(saved.move))?.kind !== "refused")
        throw new Error("The previous return is unresolved. Wait for its device to answer before moving the Thread again.")
    }
    let atTarget = false
    try {
      const atDeparture = async () => {
        if ("created" in previous) return verifyMoveCheckpoint(this.#deps.git, path, original.checkpoint, previous.created)
        await captureMoveCheckpoint(this.#deps.git, path, this.#deps.departures, undefined, undefined,
          { checkpoint: previous.checkpoint!, trees: previous.trees!, verifyOnly: true })
      }
      if (!saved) await atDeparture()
      else {
        try {
          await verifyMoveCheckpoint(this.#deps.git, path, saved.checkpoint, created)
          atTarget = true
        } catch (error) {
          // Never repeat an interrupted attempt. After refusal a fresh move can use an explicitly restored original.
          if (same) throw error
          await atDeparture().catch(() => { throw error })
        }
      }
    } catch (error) {
      if (created) throw new Error(`The new checkout at ${path} changed. Save your local work before retrying.`, { cause: error })
      throw new Error(`Can’t replace ${path}. Save your local changes elsewhere and restore the worktree as it was when the Thread left, or choose another device. ${errorMessage({ error })}`, { cause: error })
    }
    if (same) return "applied"
    if (attempt?.step === "finished") throw new Error(`The return to ${path} couldn't be verified. Keep the Thread on its current device.`)
    const branch = attempt?.checkpoint.branch
    if (branch && branch !== (atTarget ? saved?.checkpoint.branch : original.checkpoint.branch)) {
      const ref = await this.#deps.git.run({ cwd: path, args: ["show-ref", "--verify", "--quiet", "refs/heads/" + branch], codes: [0, 1] })
      if (!ref.code) throw new Error(`The branch ${branch} already exists in ${path}. Choose a different branch before returning.`)
    }
    if (attempt?.step === "begin") {
      const intent = ReplacementSchema.parse({ move: attempt.move, departure, path, url: previous.url, checkpoint: attempt.checkpoint })
      await mkdir(join(this.#deps.folder, "returns", departure), { recursive: true })
      await writeFileAtomically(file, JSON.stringify(intent))
      if (atTarget && saved && JSON.stringify(attempt.checkpoint) === JSON.stringify(saved.checkpoint)) return "applied"
    }
    return atTarget && saved ? { checkpoint: saved.checkpoint, created, repoRoot } : { ...original, repoRoot }
  }

  async #fetch(repoRoot: string, failure: string): Promise<void> {
    await this.#deps.git.output(repoRoot, ["fetch", "--quiet", "--no-tags", "origin"]).catch((error: Error) => hostWarn("moves", failure, { error: error.message }))
  }

  async #projectAccess(record: ArrivalRecord, handoff: Handoff) {
    if (record.transfer) {
      await this.#identity(record.transfer, record.from, true)
      if (!await this.#deps.files?.allowed(record.grant)) throw new Error("Device access changed.")
    }
    if (record.following) {
      await this.#deps.finAccess?.load()
      if (!this.#deps.finAccess?.allowed()) throw new Error("Fin access changed.")
    }
    const threads = this.#store()
    if (threads.arrivalAnswer(record.move)?.kind !== "claimed" || !currentOwner(threads, handoff))
      throw new Error("The Thread moved on.")
    threads.assertMovePlace(record.thread, record.project?.members.map(row => row.path))
  }

  async #localFiles(record: ArrivalRecord, handoff: Handoff) {
    if (!record.project) throw new Error("This move has no project.")
    const files = await this.#deps.projectFiles(record.project.root)
    if (record.handOver?.setup !== "pending") {
      await files.keep(record.here)
      await checkMarker(record.project.root, record.here, "required")
    }
    if (files.version !== record.handOver?.recipe) throw new Error("Check the project recipe on this device before continuing.")
    await this.#projectAccess(record, handoff)
    return files
  }

  /** A claim is durable before setup begins. Only a pending setup is safe to start after a crash. */
  async #setup(record: ArrivalRecord, handoff: Handoff) {
    const { project, handOver } = record
    if (!project || !handOver || handOver.setup !== "pending") throw new Error("Check the project on this device before continuing.")
    const files = await this.#localFiles(record, handoff)
    handOver.setup = "started"
    await this.#write(record)
    await checkProjectLayout(project, record.here)
    await checkMarker(project.root, record.here, "publish")
    await files.place(record.thread, record.here)
    await this.#localFiles(record, handoff)
  }

  async #inventory(record: ArrivalRecord) {
    const { departure, fresh } = record
    const baseline = departure ?? fresh?.move
    if (!baseline || departure && fresh) throw new Error("The original checkout could not be verified. Start a new move.")
    const previous: Map<string, SavedCheckout> = departure ? await this.#previous(record.thread, departure)
      : new Map(fresh?.members.map((entry) => [entry.path, entry]))
    const paths = record.project?.members.map((member) => member.path) ?? [record.here]
    this.#store().assertMovePlace(record.thread, paths)
    if (previous.size !== paths.length || paths.some((path) => !previous.has(path))) throw new Error("The project’s repositories changed. Choose another device.")
    return { baseline, previous, paths }
  }

  async #resumeProject(record: ArrivalRecord, handoff: Handoff) {
    const { project, handOver, move } = record
    if (!project) return false
    const threads = this.#store()
    const { baseline, previous, paths } = await this.#inventory(record)
    return threads.writeMovePlace(record.thread, paths, async () => {
      await this.#projectAccess(record, handoff)
      if (!keptWorktrees(threads, record)) throw new Error("Restore this Thread's original worktrees.")
      await checkProjectLayout(project, record.here)
      await this.#verifyRoots(record)
      if (handOver?.setup === "pending") {
        for (const path of paths) await this.#checkCheckout(baseline, path, previous.get(path), undefined, { move, step: "finished" })
        await this.#setup(record, handoff)
        // The sender may already be offline and the received records released. Never replay opens or queued work.
        return false
      }
      await this.#localFiles(record, handoff)
      return handOver?.setup === "ready"
    })
  }

  async #verifyRoots(record: ArrivalRecord) {
    if (record.project) await Promise.all(record.project.members.map(row => verifyReturningWorktree(this.#deps.git, row.path, row.repoRoot)))
  }

  async #arrivalDeps(record: ArrivalRecord, sessions: MoveArrivalInput["sessions"] = [], folders: Iterable<string> = []): Promise<MoveArrivalDeps> {
    const threads = this.#store()
    if (record.following) await this.#deps.finAccess?.load()
    const { departure, move } = record
    const { baseline, previous, paths } = await this.#inventory(record)
    const local = this.#local(record)
    const deps = await this.#deps.arrival({
      local,
      from: record.from,
      folder: workspaceOf(record),
      take: async (handoff, adopt) => {
        if (record.thread !== handoff.thread.id) throw new Error("This handoff names another Thread.")
        const attach = await this.#prepareWorktree(record, handoff.thread.id, threads)
        if (departure && threads.lastDeparture(record.thread) !== departure) throw new Error("The Thread has moved on. Keep its current checkout.")
        // Even a completed move marker may predate a crash and an independent edit.
        for (const path of paths) await this.#checkCheckout(baseline, path, previous.get(path), undefined, { move, step: "finished" })
        for (const harness of new Set(sessions.filter((each) => each.open?.account === "default").map((each) => each.harness))) {
          if (!await this.#deps.defaultReady(harness)) throw new Error(defaultSignIn(deps.label(harness), await this.#deps.name()))
        }
        if (record.project && record.handOver) {
          await checkProjectLayout(record.project, record.here)
          await this.#verifyRoots(record)
          for (const path of folders) await checkProjectFolder(record.here, path)
          record.handOver.recipe = (await this.#deps.projectFiles(record.project.root)).version
          record.handOver.setup = "pending"
          await this.#write(record)
        }
        if (record.following && !this.#deps.finAccess?.allowed()) throw new Error("Device access changed before the Fin arrived.")
        await this.#check(record, true)
        threads.claim({
          ...record.following && { following: { ...record.following, from: record.from } },
          operationId: namedUuid(`mako device move\0${handoff.move}\0claim`), handoff, actor: threads.person(), owner: this.#deps.owner?.(),
          adopt: () => {
            threads.assertMovePlace(record.thread, paths)
            adopt?.()
            attach()
          },
        })
        if (record.project) await this.#setup(record, handoff)
      },
    })
    // What the carry names at the device's paths (its other repositories, its project folder's files) lands at this
    // device's: the same place inside the Thread's folder here.
    const receive: MoveArrivalDeps["receive"] = async (...args) => {
      const records = await deps.receive(...args)
      if (record.following && records.some((entry) => entry.restored.kind === "outdated"))
        throw new Error("The Fin needs a newer harness to resume its native Session on this device.")
      return records
    }
    return {
      ...deps, receive,
      open: async input => {
        if (record.project) {
          await checkProjectFolder(record.here, input.folder)
          await this.#projectAccess(record, handoffOf(record.handOver!.request))
        }
        await deps.open(input)
      },
      ...local && { bundle: local.bundle, records: () => local.link },
      here: (path) => {
        const folder = mapFolder(record, path)
        if (folder !== record.here && !record.project?.members.some((member) => member.path === folder))
          throw new Error("The move names a repository outside the prepared project.")
        return folder
      },
      deviceCheckouts: {
        root: record.here,
        localProject: !!record.project,
        paths,
        check: async ({ path, checkpoint, url }, step) => {
          await this.#check(record, true)
          if ((departure && threads.lastDeparture(record.thread) !== departure) || threads.arrivalAnswer(move))
            throw new Error("The Thread has moved on. Keep its current checkout.")
          return this.#checkCheckout(baseline, path, previous.get(path), url, { move, checkpoint, step })
        },
        placing: async () => {
          await this.#check(record, true)
          if (record.placing) throw new Error("Placement was interrupted. Check the project files before moving the Thread again.")
          record.placing = true
          await this.#write(record)
        },
      },
    }
  }

  /** Runs the move's hand-over, once at a time in this host. */
  #run(move: string): Promise<void> {
    const running = this.#running.get(move)
    if (running) return running
    const work = this.#carry(move)
      .finally(async () => {
        const record = await this.#read(move)
        if (record?.transfer && this.#store().arrivalAnswer(record.move)) await this.#clear(record)
      })
      .finally(() => this.#running.delete(move))
      .catch((error: Error) => hostWarn("moves", "a hand-over from another device stopped", { move, error: error.message }))
    this.#running.set(move, work)
    return work
  }

  #operations(record: ArrivalRecord, request: MoveHandOverRequest) {
    const calls = request.operations.map((text) => {
      const operation = decodeOperation(text)
      if (record.transfer && (operation.target.kind !== "runtime" || operation.target.runtimeId !== "d-" + record.transfer.receiver ||
          operation.actor.kind !== "client" || operation.actor.client !== "desktop" || operation.actor.deviceId !== record.from))
        throw new Error("This operation belongs to another device.")
      if (!MOVE_HANDOVER_OPS.includes(operation.op)) throw new Error(`A hand-over carries no ${operation.op}.`)
      const call = fromHostOperation(operation)
      if (call.kind !== "call") throw new Error(call.problem.detail ?? call.problem.title)
      const prompt = call.channel === "mako:live-prompt" ? hostCallSchema(call.channel).parse(call.args) : undefined
      return { id: operation.id, op: operation.op, channel: call.channel, args: call.args, prompt }
    })
    const [arrival] = calls
    if (!arrival || arrival.op !== MOVE_ARRIVAL_OP) throw new Error("A hand-over begins with its arrival.")
    return { arrival, rest: calls.slice(1), count: calls.length }
  }

  async #carry(move: string): Promise<void> {
    const record = await this.#read(move)
    const handOver = record?.handOver
    if (!record || !handOver || (handOver.phase !== "arriving" && handOver.phase !== "running")) return
    const threads = this.#store()
    const { arrival, rest, count } = this.#operations(record, handOver.request)
    const handoff = handoffOf(handOver.request)
    const conversations = handoff.sessions.flatMap((session) => session.journals)
    const said = async (change: Partial<z.infer<typeof HandOverSchema>>) => {
      Object.assign(handOver, change)
      await this.#write(record)
    }
    // A receipt proves who took this move, even after the Thread moved on or came back in a later generation.
    const current = () => currentOwner(threads, handoff)
    const stopped = async () => {
      const arriving = handOver.phase === "arriving"
      await said({ phase: "failed", lastError: "Check this device's project files and permissions before continuing the Thread here." })
      if (arriving && current()) await this.#deps.arrived(conversations)
    }
    const before = await this.#answerOf(handoff.move)
    if (record.project && (before?.kind === "claimed" || handOver.phase === "running")) {
      if (!await this.#resumeProject(record, handoff).catch(() => false)) return stopped()
    }
    const superseded = () => said({ phase: "failed", lastError: "This device no longer runs the Sessions from that move." })
    if (handOver.phase === "arriving") {
      if (before?.kind === "refused") return said({ phase: "refused", lastError: before.reason })
      if (!before) {
        try {
          const input = MoveArrivalInputSchema.parse(arrival.args[0])
          if (record.move !== handoff.move || record.thread !== handoff.thread.id || input.move !== handoff.move || (input.handoff && input.handoff.move !== handoff.move)) throw new Error("The arrival names another move than its hand-over.")
          if (record.transfer) {
            await this.#check(record, true)
            if (!input.checkpoint || !input.carry || input.others || !isDeepStrictEqual(input.sessions.map(({ harness, nativeId, open }) => ({ harness, nativeId, conversationId: open?.conversationId })), record.transfer.sessions) ||
                input.sessions.some(session => !session.holdings || !Object.keys(session.holdings).length)) throw new Error("Required move state is missing.")
          }
          const here = mapArrival(record, { ...input, handoff })
          const folders = new Set<string>()
          if (record.project) {
            if (here.folder !== workspaceOf(record)) throw new Error("The arrival names another checkout.")
            await checkProjectLayout(record.project, record.here)
            for (const call of rest) if (call.channel === "mako:live-start") folders.add(mapFolder(record, FolderArgSchema.parse(call.args[1])))
            for (const session of here.sessions) if (session.open?.cwd) folders.add(session.open.cwd)
            for (const path of folders) await checkProjectFolder(record.here, path)
          }
          const deps = await this.#arrivalDeps(record, here.sessions, folders)
          // An older sender can still send a local account name. Validate before taking ownership, while a
          // refusal can leave the Thread where it was. This joins the catalogue read started by readyForMove.
          for (const { harness, open } of here.sessions) {
            if (open?.account === "default" && !await this.#deps.defaultReady(harness))
              throw new Error(defaultSignIn(deps.label(harness), await this.#deps.name()))
            if (selectionOf(open?.account) !== null) throw new Error("Switch the Thread to its default account before moving it to another device.")
            if (open?.tuning?.model) await deps.warm(harness, open.cwd ?? here.folder, open.tuning)
          }
          if (record.fresh) await this.#rememberFresh(record)
          const paths = record.project?.members.map(member => member.path) ?? [record.here]
          await threads.writeMovePlace(record.thread, paths, () => arriveMove(deps, here))
          if (record.project) await said({ setup: "ready" })
        } catch (error) {
          const reason = errorMessage({ error }).slice(0, MOVE_REASON_MAX)
          // Claimed before it failed (a session that couldn't open after the store took it): the Thread is this device's.
          if (!(await this.#answerOf(handoff.move))) {
            threads.refuse({ operationId: namedUuid(`mako device move\0${handoff.move}\0refuse`), handoff, reason, actor: threads.person() })
            hostWarn("moves", "a Thread from another device couldn't arrive here; refused", { move, error: reason, ...error instanceof Error && causes(error) && { cause: causes(error) } })
            return said({ phase: "refused", lastError: reason })
          }
          if (record.project) return stopped()
        }
      }
      const answer = await this.#answerOf(handoff.move)
      if (answer?.kind !== "claimed") return said({ phase: "refused", lastError: answer?.reason ?? "It wasn't claimed." })
      if (!current()) return superseded()
      await this.#deps.arrived(conversations)
      await said({ phase: "running", done: [...handOver.done, arrival.id] })
      hostLog("moves", "a Thread from another device arrived and was claimed here", { move, from: record.from, sessions: handoff.sessions.length })
    }
    for (const call of rest) {
      if (handOver.done.includes(call.id)) continue
      if (record.project) {
        try {
          if (call.channel === "mako:live-start") await checkProjectFolder(record.here, mapFolder(record, FolderArgSchema.parse(call.args[1])))
          await this.#localFiles(record, handoff)
        } catch {
          return stopped()
        }
      } else if (record.transfer) {
        await this.#identity(record.transfer, record.from, true)
        if (!await this.#deps.files?.allowed(record.grant)) return said({ phase: "failed", lastError: "Device access changed before starting the Session." })
      }
      const args = call.channel === "mako:live-start" ? mapStart(record, call.args) : call.args
      const { prompt } = call
      const received = () => prompt && this.#deps.received?.(prompt[0], prompt[1])
      const uncertain = () => said({ phase: "failed", lastError: "Check the destination Thread before resending this waiting message." })
      if (prompt && handOver.pendingPrompt) {
        if (handOver.pendingPrompt !== call.id || !received()) return uncertain()
        await said({ done: [...handOver.done, call.id], pendingPrompt: undefined, pending: undefined })
        continue
      }
      if (prompt) await said({ pendingPrompt: call.id })
      else if (record.transfer || record.project) {
        if (handOver.pending) return said({ phase: "failed", lastError: "The previous operation has no confirmed result. Check the Thread before continuing." })
        await said({ pending: call.id })
      }
      let tried = 0
      for (;;) {
        if (!current()) return superseded()
        try {
          await this.#deps.invoke(call.channel, args, prompt ? handOver.client ?? "gateway:legacy-move" : undefined)
          break
        } catch (error) {
          if (prompt) {
            if (received()) break
            return uncertain()
          }
          tried += 1
          if (record.transfer || record.project || tried >= OPERATION_TRIES) {
            // Claimed: the Thread is this device's, and the next message starts it again.
            hostWarn("moves", "an operation of a hand-over from another device kept failing", { move, op: call.op, error: errorMessage({ error }) })
            return said({ phase: "failed", lastError: errorMessage({ error }) })
          }
          await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** tried))
        }
      }
      await said({ done: [...handOver.done, call.id], pendingPrompt: undefined, pending: undefined })
    }
    await said({ phase: "done" })
    hostLog("moves", "a Thread from another device runs here now", { move, from: record.from, operations: count })
  }

  /**
   * Read Git before claiming, then attach inside the claim transaction. The sender can see the receipt even
   * before the first session opens, and a move straight on from here needs every repository by then.
   */
  async #prepareWorktree(record: ArrivalRecord, thread: ThreadId, threads: ArrivalStore): Promise<() => void> {
    const root = record.project?.root ?? record.repoRoot
    const members = record.project?.members ?? [{ path: record.here, repoRoot: record.repoRoot }]
    const kept = () => keptWorktrees(threads, record)
    const git = this.#deps.git
    const read = async ({ path, repoRoot }: typeof members[number]) => {
      const [base, branch] = await Promise.all([
        git.output(path, ["rev-parse", "HEAD"]).then((text) => text.trim()),
        git.output(path, ["symbolic-ref", "-q", "--short", "HEAD"]).then((text) => text.trim(), () => ""),
      ])
      return { path, repoRoot, base, branch }
    }
    const rows = kept() ? [] : await Promise.all(members.map(read))
    return () => {
      const first = rows[0]
      if (first) {
        const repositories = record.project ? rows.map(({ path, repoRoot, base }) => ({ path, repoRoot, base })) : []
        threads.attachWorktree({ path: record.here, thread, repoRoot: root, project: root, branch: first.branch, base: first.base }, repositories)
      }
      // A returning Thread keeps its original checkout. An insert ignored for another owner isn't a return.
      if (!kept()) throw new Error("The arriving Thread could not keep its whole checkout on this device.")
    }
  }

  async #answerOf(move: MoveId): Promise<MoveAnswer | undefined> {
    const answer = this.#store().arrivalAnswer(move)
    if (!answer) return undefined
    if (answer.kind === "claimed") return { kind: "claimed", move, at: this.#now(), sessions: answer.receipt.sessions.map((session) => ({ id: session.id, generation: session.generation })) }
    return { kind: "refused", move, at: this.#now(), reason: answer.refusal.reason }
  }

  #store(): ArrivalStore {
    const threads = this.#deps.threads()
    if (!threads) throw new Error("This device's Thread store isn't open.")
    return threads
  }

  #now(): number {
    return this.#deps.now?.() ?? Date.now()
  }

  /** `work`, after every change to the move's record asked before it. */
  #change<Value>(move: string, work: () => Promise<Value>): Promise<Value> {
    const before = this.#writing.get(move) ?? Promise.resolve()
    const next = before.catch(() => undefined).then(work)
    this.#writing.set(move, next)
    return next.finally(() => {
      if (this.#writing.get(move) === next) this.#writing.delete(move)
    })
  }

  async #read(move: string): Promise<ArrivalRecord | undefined> {
    const id = MoveIdSchema.safeParse(move)
    if (!id.success) return undefined
    const text = await readFile(join(this.#deps.folder, `${id.data}.json`), "utf8").catch(() => undefined)
    return text === undefined ? undefined : ArrivalRecordSchema.parse(JSON.parse(text))
  }

  async #write(record: ArrivalRecord): Promise<void> {
    await mkdir(this.#deps.folder, { recursive: true })
    const durable = !!record.project && !!record.handOver
    await writeFileAtomically(join(this.#deps.folder, `${record.move}.json`), JSON.stringify(ArrivalRecordSchema.parse(record)), { durable })
  }
}

function currentOwner(threads: ArrivalStore, handoff: Handoff): boolean {
  return handoff.sessions.every(session => {
    const execution = threads.execution(session.id)
    return execution?.state === "here" && execution.generation === session.generation + 1
  })
}

function keptWorktrees(threads: ArrivalStore, record: ArrivalRecord): boolean {
  const members = record.project?.members ?? [{ path: record.here, repoRoot: record.repoRoot }]
  const rows = threads.worktrees().filter(row => row.thread === record.thread)
  return rows.length === members.length && members.every(member => rows.some(row =>
    row.path === member.path && row.repoRoot === member.repoRoot && (!record.project || row.project === record.project.root)))
}

function handoffOf(request: MoveHandOverRequest): Handoff {
  return HandoffSchema.parse(request.claim.handoff)
}

function stateOf(record: ArrivalRecord, handOver: z.infer<typeof HandOverSchema>): DeviceHandOverState {
  return { move: record.move, phase: handOver.phase, step: handOver.done.length, of: handOver.request.operations.length, ...handOver.lastError !== undefined && { lastError: handOver.lastError } }
}

/** The folder the move names as its own here: its worktree, or its first repository's in a project of several. */
function workspaceOf(record: ArrivalRecord): string {
  return record.project?.folder ?? record.here
}

/** A folder a call names, as this device has it: its worktree for the device's folder, and the same below it. */
export function mapFolder(record: Pick<ArrivalRecord, "asked" | "here">, path: string): string {
  return path === record.asked ? record.here : joined(record.here, memberPath(record.asked, path))
}

function mapArrival(record: ArrivalRecord, input: MoveArrivalInput): MoveArrivalInput {
  return {
    ...input,
    folder: mapFolder(record, input.folder),
    sessions: input.sessions.map((session) => (session.open?.cwd ? { ...session, open: { ...session.open, cwd: mapFolder(record, session.open.cwd) } } : session)),
  }
}

/** `mako:live-start`'s second argument, its folder. */
const FolderArgSchema = z.string()

/** `mako:live-start`'s folder, its second argument, as this device has it. */
function mapStart(record: ArrivalRecord, args: unknown[]): unknown[] {
  const [harness, cwd, ...rest] = args
  const folder = FolderArgSchema.safeParse(cwd)
  return folder.success ? [harness, mapFolder(record, folder.data), ...rest] : args
}

/** What lies beneath a failure, for the log: each cause's words in turn, the person's reason being the first's alone. */
function causes(error: Error): string | undefined {
  const words: string[] = []
  for (let cause = error.cause; cause !== undefined && words.length < 4; cause = cause instanceof Error ? cause.cause : undefined)
    words.push(errorMessage({ error: cause }))
  return words.length ? words.join(" ← ") : undefined
}
