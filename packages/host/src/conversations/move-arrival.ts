import { TransferScope } from "./move-bytes.js"
import { CarriedAuthSchema } from "@mako/protocol/device-trust"
import { ThreadParentSchema, type ThreadParent } from "../contracts/agents.js"
import { stoppingSignal } from "../base/host-stopping.js"
import { createWriteStream, existsSync } from "node:fs"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { createHash } from "node:crypto"
import { realPath } from "../base/real-folders.js"
import { nameKey } from "../base/portable-names.js"
import { commonFolder, within } from "../base/path-style.js"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { heavy } from "../base/heavy-packages.js"
import { z } from "zod"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import type { GlobalInstructionFile } from "../contracts/cloud-global-instructions.js"
import type { Git } from "@mako/git"
import { CORRELATION_HEADER, describeGatewayFailure } from "@mako/protocol/gateway-http"
import type { ThreadFileHistory } from "@mako/protocol"
import { QUIET_OTHERS_MAX, QuietRepositorySchema } from "@mako/protocol/handoff"
import { MoveCarryRefSchema, MoveCheckpointSchema, type MoveCarry, type MoveCarryRepository, type MoveCheckpoint, type MoveTree } from "@mako/protocol/moves"
import { RecordSessionSchema } from "@mako/protocol/records"
import type { InstalledReading } from "@mako/sessions/record-writers"
import { compareVersions } from "../contracts/runtime-version.js"
import { MOVE_RECORD_BASE, RecordHoldingsSchema, describeSync, withFreshLink, type ReceivedRecords, type ReceivingSession, type RecordsLink, type StagedRecords } from "@mako/sessions/record-sync"
import { SessionSettingsSchema, type SessionSettings } from "@mako/sessions/settings"
import { hostLog, hostWarn } from "../base/host-log.js"
import { HandoffSchema, type Handoff } from "../contracts/thread-execution.js"
import type { LiveStartOptions } from "../contracts/live-conversations.js"
import type { LiveSessionState } from "../contracts/providers-acp.js"
import { CloudRepositorySchema } from "../contracts/cloud-threads.js"
import { verifyReturningWorktree, type BeforeReplacement, applyMoveCheckpoint, checkMoveBundle, prepareMoveCheckpoint, captureMoveCheckpoint, type OpenedCarry, openCarry, placeOutside, checkProjectFiles, placeProjectFiles, verifyMoveCheckpoint, type CarriedNotes } from "../workspaces/index.js"
import { sendCheckpoint } from "./machine-saves.js"
import { checkoutFailure } from "../base/project-clone.js"
import { localWords } from "@mako/protocol/computer-words"

/**
 * A Thread arriving on a cloud machine from a device, before anything runs: its checkout applied to the machine's
 * clone, which its agent made at the device's own path, each Session's native records written into its harness's
 * store here, and each Session opened here as the same native session, answering only once its harness is ready.
 * No turn runs: the device asks the cloud to claim the move once this answers, so a harness that can't start here
 * (not signed in, refusing its folder) refuses the move while the device still has the Thread, never after the
 * cloud took it.
 *
 * Asked again for the same move, it answers what it did without doing it again: a mark in the clone's Git folder
 * says the move arrived, so a repeat can never write the checkout over what an agent has done here since.
 *
 * With no checkpoint, the Thread continues from the clone as the machine made it (a Session the account continued in
 * the cloud while its device was off, `@mako/protocol/continues`): the clone is taken as it stands, as the checkpoint
 * the Thread starts from (`start`), sent beside the Thread's records, so the device it came from weighs its worktree
 * against what the cloud began with, never against what it never had.
 */
export const MoveArrivalInputSchema = z.lazy(() => z.object({
  move: z.uuid(),
  folder: z.string().min(1),
  checkpoint: MoveCheckpointSchema.optional(),
  /** `holdings`: what the device pushed of each session, which the machine holds at least before it writes any of it. */
  sessions: z.array(z.object({
    harness: z.string().min(1),
    nativeId: z.string().min(1),
    holdings: RecordHoldingsSchema.optional(),
    /**
     * The conversation it's opened as here, under the mode and settings it ran with: its journal keeps the device's id.
     * `cwd`: the folder it works in, when it isn't the move's `folder` (a project of several repositories). `account`:
     * the account its binding is pinned to on the device, which it opens on here too; sent only to a machine whose
     * `mako:move-ready` said it takes one (`account`).
     */
    open: z.object({ conversationId: z.uuid(), cwd: z.string().min(1).optional(), modeId: z.string().min(1).optional(), tuning: SessionSettingsSchema.optional(), account: z.string().min(1).max(160).optional() }).strict().optional(),
    /**
     * The span of the harness's versions the device's Mako proved read each other's sessions
     * (`HarnessVersions.interchangeable`), which this machine joins to its own before weighing the records
     * (`RuntimeUpdates.learnSpan`). A device whose Mako moved the harness on writes with a build this machine's older
     * Mako never measured; without the sender's word, a session it wrote would be left to its transcript here, unopened.
     * Absent from a device before it.
     */
    interchangeable: z.object({ from: z.string().min(1).max(64), through: z.string().min(1).max(64) }).strict().optional(),
  })).min(1),
  /**
   * What the device released, which this machine's store takes before any session opens (`takeArrival`): the Thread
   * and its Sessions under the device's IDs, so both stores name them alike. Absent from a device before this.
   */
  handoff: HandoffSchema.optional(),
  nativeGroup: z.literal(true).optional(),
  fin: z.string().max(512_000).optional(),
  /**
   * What else the Thread carries (`MoveCarry`), applied before any session opens: its other repositories' checkouts,
   * its files outside its folder, its file history. Sent only to a machine whose `mako:move-ready` said it takes one.
   */
  carry: MoveCarryRefSchema.optional(),
  /**
   * A project folder's other repositories, each with its own checkpoint, as a Thread its device left as it went away
   * names them (handoff v2's `QuietRepository`): applied after the first, before the mark, as a carry's are, cloned
   * first where this machine lacks one. All or nothing with the first. Absent from a sender before it.
   */
  others: z.array(QuietRepositorySchema).max(QUIET_OTHERS_MAX).optional(),
}).strict())
export type MoveArrivalInput = z.infer<typeof MoveArrivalInputSchema>
/** What a device sends: its IDs plain strings, which `MoveArrivalInputSchema` parses into the branded ones. */
export type MoveArrivalWire = z.input<typeof MoveArrivalInputSchema>

export type MoveArrival = {
  /**
   * `applied` now, `staged` (applied ahead, proven unchanged), `copy` (none came: the clone as it stands), or `arrived`
   * before (the move's mark was there).
   */
  checkout: "applied" | "staged" | "copy" | "arrived"
  /** The checkout the Thread starts from here when none came with it: the clone, as the arrival took it. */
  start?: MoveCheckpoint
  /** What the carry brought, when there was one: its other repositories, the outside files placed and those that couldn't be. */
  carried?: { repositories: number; outside: number; failed: string[]; history: boolean }
  /**
   * `transcript`: the build here may not read what wrote it, so its records stay kept, and its conversation is taken
   * hibernated over them (`ArrivingSession.transcript`): its next message goes on from Mako's transcript.
   */
  sessions: Array<{ harness: string; nativeId: string; restored: "restored" | "present" | "transcript"; path: string; opened?: { ms: number } }>
  ms: number
  /** How long each part took, in ms: the checkout's read, apply or verify, and the records. */
  parts?: Record<string, number>
}

/**
 * A Session to open here, resumed from the records just written. `path` is where its harness lists the session here:
 * the start reads its history from there first, as a desktop's resume does, so the conversation's history is the
 * session's records, and what a harness replays as it loads one (ACP's `session/load`) is drawn over them, not in
 * their place.
 */
export type ArrivingSession = {
  harness: string; nativeId: string; path: string; folder: string; conversationId: string; modeId?: string; tuning?: SessionSettings; account?: string
  /**
   * The build here may not read what wrote it: `path` is the catalog's row of its kept records, and its conversation is
   * taken hibernated over them, no process opened (`LiveConversations.startHibernated`). Its next message wakes it, and
   * the wake's verdict (`restoringResume`) has it go on in a new session of its harness handed Mako's transcript. Opened
   * natively instead, its harness would look for a session its store doesn't hold, and the Thread's first start, then
   * every message, would fail there.
   */
  transcript?: true
}

/** What an arrival opens its sessions in: the host's live conversations (`LiveConversations`). */
type ArrivalConversations = {
  start(provider: string, cwd: string, options: LiveStartOptions): Promise<LiveSessionState>
  startHibernated(provider: string, cwd: string, options: LiveStartOptions & { resume: string; threadPath: string }): Promise<LiveSessionState>
  opened(id: string): Promise<LiveSessionState>
}

/**
 * How a host opens an arriving session (`MoveArrivalDeps.open`): its launch settings resolved as every start's are
 * (the harness's catalog fills what the device's settings leave out), then the conversation started on the session as
 * it ran on the device, or taken hibernated when the build here may not read it (`ArrivingSession.transcript`).
 */
export async function openArriving(
  live: ArrivalConversations,
  resolveLaunch: (harness: string, folder: string, tuning: SessionSettings | undefined) => Promise<SessionSettings | undefined>,
  session: ArrivingSession
): Promise<void> {
  const tuning = await resolveLaunch(session.harness, session.folder, session.tuning)
  const options = {
    conversationId: session.conversationId, resume: session.nativeId, threadPath: session.path,
    ...session.modeId !== undefined && { modeId: session.modeId },
    ...session.account !== undefined && { account: session.account },
    ...tuning !== undefined && { tuning },
  }
  if (session.transcript) await live.startHibernated(session.harness, session.folder, options)
  else await live.start(session.harness, session.folder, options)
  await live.opened(session.conversationId)
}

export type MoveArrivalDeps = {
  /** The complete set the machine agreed to prepare before a project checkpoint arrives. */
  preparedProject?: { folder: string; repositories: NonNullable<MoveReadyInput["repositories"]> }
  git: Git
  /** The account supplies definitions only. Credentials remain with the destination's own store. */
  refreshMcp?(): Promise<void>
  /** The machine's link to its Thread's records at the gateway, while it has one. */
  records(): RecordsLink | undefined
  bundle?(hash: string): string
  /** The folder this machine's agent made the clone at. */
  workspace(): string | undefined
  /**
   * On a slot of a person's own machine: a folder a lost machine's save names, as this slot has it. Each slot clones in
   * a folder of its own, so a save from the slot before names that one (`sameClone`). Absent: the save's folder as it is.
   */
  savedFolder?(folder: string): string
  /** Why the agent couldn't make it, when it said. */
  workspaceProblem(): string | undefined
  /** Once the agent made the folder (`path`) or said why it couldn't. */
  workspaceSettled(): Promise<{ path: string } | { problem: string }>
  receive(link: RecordsLink, sessions: ReceivingSession[], installed: Record<string, InstalledReading | null>): Promise<ReceivedRecords[]>
  /** Pulls records into this machine's record store ahead of the move, writing nothing into the harnesses' stores. */
  stage(link: RecordsLink, sessions: ReceivingSession[]): Promise<StagedRecords[]>
  installed(harness: string): InstalledReading | null
  /**
   * Takes a span of `harness`'s versions the sending device's Mako proved interchangeable (`RuntimeUpdates.learnSpan`),
   * so `installed`, and every resume after, weighs records with it. Absent: only this build's own span is weighed.
   */
  learnSpan?(harness: string, span: { from: string; through: string }): boolean
  /**
   * Opens the conversation, resuming its native session, and resolves once its harness is ready; rejects with why
   * it couldn't start. Asked again, it answers how the conversation stands.
   */
  open(session: ArrivingSession): Promise<void>
  /** This machine's store takes the Thread under the device's IDs (`ThreadStore.takeArrival`), once per move. */
  take(handoff: Handoff, adopt?: () => void): void | Promise<void>
  /** Reads ahead what a start of `harness` reads first (its catalog), so the sessions open quickly as the move arrives. */
  warm(harness: string, folder: string, tuning?: SessionSettings): Promise<void>
  /** Whether the account gave this machine a sign-in for the harness; undefined before it gave any set. */
  signedIn(harness: string): boolean | undefined
  /** The harnesses that go on here with a session recorded in a Windows folder (`resumesFromWindows`). */
  fromWindows?(): string[]
  /** The harness's name, as people read it. */
  label(harness: string): string
  /** Where the Thread arrives, as a failure says it: "in the cloud" when absent, "on build-box" on a device. */
  place?: string
  /**
   * Has the machine's agent place the project's carried files from the account's store again (`.env` and the like),
   * so what the person's Mac sent with this move is what the Thread's app reads. Never fails the move: a file that
   * didn't come is said when the app starts.
   */
  refreshCarried?(): Promise<void>
  /** A folder of this host's own for the checkpoint while it's applied. */
  scratch: string
  /** This machine's journal takes the Thread's file history carried with it (`Attribution.carryThreadHistory`); false while it isn't open. */
  carryHistory?(history: ThreadFileHistory): Promise<boolean>
  /** This machine takes the records of the Fins a moving Apex leads that report through the account (`Agents.adoptTree`): how many it kept. */
  takeFin?(edge: ThreadParent): void
  carryTree?(tree: MoveTree, parent: string): number
  /** This machine takes the Thread's notes files, and the profile of the Apex it is, that came with it (`Apexes.adoptNotes`). */
  carryNotes?(thread: string, notes: CarriedNotes): void
  /** This machine writes the person's own instruction files that came with it under its home (`placeGlobalInstructions`). */
  carryHome?(files: readonly GlobalInstructionFile[]): Promise<void>
  /** Clones a repository at `path` as the agent clones the Thread's: its blobs fetched as read, whole or not at all. */
  clone?(repository: { path: string; url: string; branch?: string }): Promise<void>
  /**
   * A path the carry names at the device it came from, as this host has it: on another of the person's devices the
   * Thread's folder isn't at the same path (`DeviceArrivals`), so its other repositories and its project folder's files
   * land at the same place inside the folder here. Absent: the same path, as on a cloud machine.
   */
  here?(path: string): string
  /** A device always binds its complete inventory and original state before any write. */
  deviceCheckouts?: {
    root: string
    paths: readonly string[]
    localProject?: boolean
    check(member: MoveCarryRepository, step: "inspect" | "begin"): Promise<BeforeReplacement | "applied">
    placing(): Promise<void>
  }
  /**
   * By folder, the records pulled ahead as the machine got ready for a move (`readyForMove`), which its stage and
   * arrival wait for rather than read again.
   */
  ahead?: Map<string, Promise<void>>
  /**
   * By folder, the launch settings read ahead as the machine got ready (`readyForMove`), which the arrival waits for
   * before it writes a session's records into its harness's store: a harness's first launch makes that store, and a
   * write beside it failed (OpenCode on a Linux machine that had never run it, 2026-12-06).
   */
  launching?: Map<string, Promise<void>>
}

export const FollowingFinSchema = z.lazy(() => z.object({ parent: z.uuid(), op: z.string().min(1).max(512), groupMove: z.uuid() }).strict())

export const MoveReadyInputSchema = z.lazy(() => z.object({
  folder: z.string().min(1),
  /** A project of several repositories: the others, cloned beside the first (the agent's) before this answers. */
  repositories: z.array(z.object({ path: z.string().min(1).max(4_096), url: z.string().regex(/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/), branch: z.string().min(1).max(250).optional() }).strict()).max(31).optional(),
  /** The harnesses the move's sessions run on: what each start reads first is read now, while the device still runs them. */
  harnesses: z.array(z.string().min(1).max(64)).max(32).optional(),
  /**
   * Each session's harness with the settings it runs with: the launch settings its start resolves (a harness's model
   * catalog, read by starting it once) are read now, in the folder, so the hand-over's start finds them ready.
   */
  launches: z.array(z.object({ harness: z.string().min(1).max(64), tuning: SessionSettingsSchema.optional() }).strict()).max(256).optional(),
  /**
   * The version of each harness the device runs: accepted from an older device, read by nothing. A machine runs Mako's
   * own pinned builds (`PinnedBuilds`), whatever the device runs.
   */
  runtimes: z.record(z.string().min(1).max(64), z.string().min(1).max(64).nullable()).optional(),
  /**
   * A move to a device rather than a cloud machine (`DeviceArrivals`, docs/device-network.md): the device it comes
   * from, which keeps its bytes in its originals, the move and the Thread, and the repository this device finds its
   * checkout of, or clones, for the Thread's worktree here. `project`: a project folder of several repositories: the
   * Thread's at the device's path (`folder`), inside which the move's `folder` and each of `repositories` are, and the
   * name of the project it mirrors, which a clone of the whole project here is named for (device moves version 2). A
   * cloud machine refuses it.
   */
  from: z.object({
    device: z.uuid(), move: z.uuid(), thread: z.uuid(), repository: CloudRepositorySchema,
    following: FollowingFinSchema.optional(),
    transfer: TransferScope.optional(),
    proof: CarriedAuthSchema.optional(),
    project: z.object({ folder: z.string().min(1).max(4_096), name: z.string().min(1).max(255) }).strict().optional(),
  }).strict().optional(),
}).strict())
export type MoveReadyInput = z.infer<typeof MoveReadyInputSchema>
export type MoveReadyWire = z.input<typeof MoveReadyInputSchema>

/**
 * Whether this machine can take a Thread at `folder`, asked before the device releases it: once its agent cloned the
 * folder, and this host the project's other repositories beside it, answered; one it couldn't clone refuses with why.
 * Waits for the clone, which the machine makes as it boots. `carry`: this machine takes a move's carry.
 */
export async function readyForMove(
  deps: Pick<MoveArrivalDeps, "workspaceSettled" | "warm" | "refreshMcp" | "preparedProject"> & Partial<Pick<MoveArrivalDeps, "carryTree" | "records" | "stage" | "ahead" | "clone" | "launching" | "signedIn" | "takeFin" | "installed" | "fromWindows">>,
  input: MoveReadyInput
): Promise<{ folder: string; carry?: true; tree?: true; promptActor: true; promptHold: true; account: true; nativeGroup?: Record<string, string>; missingSignIns?: string[]; foreignFolder?: string[] }> {
  // Fetch beside the checkout. Only a successful refresh may start a harness against the local definitions.
  const definitions = deps.refreshMcp?.().then(() => true, () => false)
  const settled = await deps.workspaceSettled()
  if ("problem" in settled) throw new Error(`The cloud machine couldn't make this Thread's folder: ${settled.problem}`)
  if (settled.path !== input.folder) throw new Error(`This machine's folder is ${settled.path}, not the move's ${input.folder}.`)
  delete deps.preparedProject
  const others = input.repositories ?? []
  if (others.length) {
    const slots: string[] = []
    for (const path of [input.folder, ...others.map(other => other.path)]) {
      const slot = nameKey(realPath(path))
      if (slots.some(other => within(other, slot) || within(slot, other))) throw new Error("Choose separate folders for each repository.")
      slots.push(slot)
    }
    const clone = deps.clone
    if (!clone) throw new Error("This machine can't clone a project's other repositories.")
    const began = performance.now()
    await Promise.all(others.map((repository) => clone(repository).catch((error: Error) => {
      throw new Error(`The cloud machine couldn't clone ${repository.url.replace(/^https:\/\//, "")} at ${repository.path}: ${error.message}`, { cause: error })
    })))
    hostLog("moves", "a project's other repositories were cloned for a move", { repositories: others.length, ms: Math.round(performance.now() - began) })
  }
  // Why the account didn't answer is in this host's log (`syncForMove`); the move stays where it was, to be asked again.
  if (await definitions === false) throw new Error("The destination couldn’t read the account’s MCP servers, so this Thread stays where it was.")
  // Read ahead, not judged: a harness that can't start here says so when its session opens, as the move arrives.
  // A session's own settings first, which is what its start reads; then each harness the move names without them.
  // Not waited for: the device goes on sending ahead meanwhile (OpenCode's catalog took 9.4 s on a cold machine,
  // 2026-10-23), and the arrival's session open joins a read still running rather than starting another.
  const launches: Array<{ harness: string; tuning?: SessionSettings }> = [...input.launches ?? [], ...[...new Set(input.harnesses ?? [])].filter((harness) => !input.launches?.some((launch) => launch.harness === harness)).map((harness) => ({ harness }))]
  // A default can be missing while a named account is available. Only the sender knows which sessions are pinned.
  const missingSignIns = [...new Set(launches.map(({ harness }) => harness))].filter((harness) => deps.signedIn?.(harness) === false)
  const began = performance.now()
  if (launches.length) {
    const reading = Promise.all(launches.map((launch) => deps.warm(launch.harness, settled.path, launch.tuning).catch((error: Error) => {
      hostWarn("moves", "a harness's launch settings weren't read ahead of a move", { harness: launch.harness, error: error.message })
    }))).then(() => hostLog("moves", "launch settings read ahead of a move", { harnesses: launches.map((launch) => launch.harness).join(","), ms: Math.round(performance.now() - began) }))
    deps.launching?.set(settled.path, reading)
  }
  pullAhead(deps, settled.path)
  // `promptActor`: `mako:live-prompt` here takes Mako's actor, so a move's own note arrives as Mako's. `account`: a
  // session's open here takes the account it's pinned to, so it runs on that account's sign-in, asked for by name.
  const nativeGroup = deps.takeFin && deps.installed && launches.every(({ harness }) => deps.signedIn?.(harness) === true)
    ? Object.fromEntries(launches.map(({ harness }) => [harness, deps.installed?.(harness)?.version ?? ""])) : undefined
  // `foreignFolder`: the harnesses that go on here with a session recorded in a Windows folder. A device sends none of
  // another's, nor any to a machine that doesn't say, so a session never arrives where it can't be opened.
  const foreignFolder = deps.fromWindows?.()
  if (others.length) deps.preparedProject = { folder: settled.path, repositories: structuredClone(others) }
  return { folder: settled.path, carry: true, ...nativeGroup && { nativeGroup }, promptActor: true, promptHold: true, account: true, ...missingSignIns.length && { missingSignIns }, ...foreignFolder?.length && { foreignFolder }, ...deps.carryTree && { tree: true as const } }
}

/**
 * The records the Thread holds so far pulled into this machine's record store as it gets ready, not waited for: the
 * device sends the newest meanwhile, and the stage after pulls only what came since. The first read of the Thread's
 * records in minutes may find the cloud's copy cold (1.7 s once, 2026-10-23); it's paid here, beside the machine's
 * own readying, rather than in the stage the release waits on.
 */
function pullAhead(deps: Partial<Pick<MoveArrivalDeps, "records" | "stage" | "ahead">>, folder: string): void {
  const link = deps.records?.()
  const { stage, ahead } = deps
  if (!link || link.base === MOVE_RECORD_BASE || !stage || !ahead || ahead.has(folder)) return
  const began = performance.now()
  ahead.set(folder, (async () => {
    const sessions = await remoteSessions(link)
    if (!sessions.length) return
    const pulled = await withFreshLink(() => deps.records?.() ?? link, (current) => stage(current, sessions))
    hostLog("moves", "records pulled ahead as the machine got ready", { ms: Math.round(performance.now() - began), sessions: pulled.map((each) => `${each.harness}: ${describeSync(each)}`).join("; ") })
  })().catch((error: Error) => {
    hostWarn("moves", "records weren't pulled ahead as the machine got ready; the stage pulls them", { error: describeGatewayFailure(error) })
  }))
}

/** The sessions the Thread's records hold in the cloud. */
async function remoteSessions(link: RecordsLink): Promise<ReceivingSession[]> {
  const { fetch: fetchWith } = await heavy.undici.load("a Thread handoff or checkpoint")
  const response = await fetchWith(`${link.base}/sessions`, { headers: { authorization: link.authorization }, signal: stoppingSignal(AbortSignal.timeout(30_000)) })
  if (!response.ok) throw new Error(`The Thread's sessions couldn't be listed (GET /sessions answered ${response.status})`)
  return z.object({ sessions: RecordSessionSchema.array() }).parse(await response.json()).sessions.map(({ harness, nativeId }) => ({ harness, nativeId }))
}

/** The longest an arrival waits for its harnesses' first launches before it writes into their stores anyway. */
const LAUNCH_WAIT_MS = 60_000

/** Once the launch settings read ahead for `folder` are read (`launching`), or `LAUNCH_WAIT_MS` passed. */
async function launchedAhead(deps: Pick<MoveArrivalDeps, "launching">, folder: string): Promise<void> {
  const reading = deps.launching?.get(folder)
  if (!reading) return
  const began = performance.now()
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([reading, new Promise<void>((done) => { timer = setTimeout(done, LAUNCH_WAIT_MS) })])
  clearTimeout(timer)
  deps.launching?.delete(folder)
  const ms = Math.round(performance.now() - began)
  if (ms >= 50) hostLog("moves", "an arrival waited for its harnesses' launch settings before writing their stores", { ms })
}

/** Once what was pulled ahead for `folder` has landed: what's read now is only what came since. */
async function pulledAhead(deps: Pick<MoveArrivalDeps, "ahead">, folder: string): Promise<void> {
  const pulling = deps.ahead?.get(folder)
  if (!pulling) return
  await pulling
  deps.ahead?.delete(folder)
}

export const ArrivedMarkSchema = z.lazy(() => z.object({ move: z.uuid(), sha256: z.string(), project: z.string().optional(), at: z.number(), tree: z.literal(true).optional(), start: MoveCheckpointSchema.optional() }))
/** The checkout staged ahead of a move's hand-over, by its checkpoint's hash. */
const StagedMarkSchema = z.lazy(() => z.object({ move: z.uuid(), sha256: z.string(), at: z.number() }))

export const MoveStageInputSchema = z.lazy(() => z.object({
  move: z.uuid(),
  folder: z.string().min(1),
  /**
   * The checkout and each session's records as the device sent them ahead, while the Thread still runs there. None for
   * a new cloud Thread that brings its folder's changes: its clone takes the checkout before any session starts.
   */
  checkpoint: MoveCheckpointSchema,
  carry: MoveCarryRefSchema.optional(),
  sessions: z.array(z.object({ harness: z.string().min(1), nativeId: z.string().min(1), holdings: RecordHoldingsSchema.optional() })).max(256),
}).strict())
export type MoveStageInput = z.infer<typeof MoveStageInputSchema>

export type MoveStage = { checkpointMs: number; recordsMs: number; staged: Array<{ harness: string; nativeId: string; versions: number; bytes: number }> }

/** Uses an immutable local bundle when available, otherwise downloads to `file`. */
async function readCheckpoint(deps: Pick<MoveArrivalDeps, "bundle">, link: RecordsLink, { sha256, bytes }: Pick<MoveCheckpoint, "sha256" | "bytes">, file: string): Promise<string> {
  if (deps.bundle) return deps.bundle(sha256)
  const sent = crypto.randomUUID()
  const { fetch: fetchWith } = await heavy.undici.load("a Thread handoff or checkpoint")
  const response = await fetchWith(`${link.base}/checkpoints/${sha256}`, { headers: { authorization: link.authorization, [CORRELATION_HEADER]: sent }, signal: stoppingSignal(AbortSignal.timeout(10 * 60_000)) })
  if (!response.ok || !response.body) {
    // The gateway's own words and correlation ID, so a refusal leads to its log line.
    const problem = z.object({ title: z.string(), correlationId: z.string() }).partial().safeParse(await response.json().catch(() => undefined)).data
    const correlationId = problem?.correlationId ?? response.headers.get(CORRELATION_HEADER) ?? sent
    throw new Error(`The move's checkout couldn't be read from the cloud: ${problem?.title ?? "no checkout"} (GET /checkpoints answered ${response.status}, correlation ${correlationId})`)
  }
  async function* bounded(source: AsyncIterable<Uint8Array>) {
    let remaining = bytes
    for await (const chunk of source) {
      remaining -= chunk.byteLength
      if (remaining < 0) throw new Error("The checkpoint exceeded its declared size.")
      yield chunk
    }
    if (remaining) throw new Error("The checkpoint ended before all its bytes arrived.")
  }
  await pipeline(Readable.fromWeb(response.body), bounded, createWriteStream(file))
  return file
}

/** Runs one part of a move on this machine, its failure saying which part and, for a gateway's refusal, which call. */
async function part<Value>(what: string, work: () => Promise<Value>): Promise<Value> {
  try {
    return await work()
  } catch (error) {
    const failure = error instanceof Error ? error : new Error(String(error))
    throw new Error(`${what}: ${describeGatewayFailure(failure)}`, { cause: error })
  }
}

/**
 * What a move's hand-over can do while the Thread still runs on its device, done ahead: the checkout sent ahead laid
 * over the machine's clone, and each session's records sent ahead pulled into its record store (not its harness's).
 * Nothing runs here until the move arrives, so the hand-over only verifies the checkout (or lays the newest over it)
 * and pulls the last seconds of records. Asked again, as the device sends newer, it stages the newer.
 */
export async function stageMove(deps: MoveArrivalDeps, input: MoveStageInput): Promise<MoveStage> {
  const link = deps.records()
  if (!link) throw new Error("This host isn't a cloud machine's: no Thread's records are linked here.")
  const workspace = deps.workspace()
  if (workspace !== input.folder) throw new Error(`This machine's folder is ${workspace ?? "not made"}, not the move's ${input.folder}.`)
  const gitDir = (await deps.git.output(input.folder, ["rev-parse", "--path-format=absolute", "--git-dir"])).trim()
  if (existsSync(join(gitDir, `mako-move-${input.move}.json`))) throw new Error("This move already arrived here.")
  const began = performance.now()
  const since = () => Math.round(performance.now() - began)
  const checkout = async (): Promise<number> => {
    await mkdir(deps.scratch, { recursive: true })
    const scratch = await mkdtemp(join(deps.scratch, "stage-"))
    try {
      await part("Its checkout couldn't be staged", async () => {
        if (deps.bundle) {
          if (!input.carry) throw new Error("A device move requires the whole project.")
          const opened = await openCarry(deps.git, deps.bundle(input.carry.sha256), input.carry, scratch)
          await checkCarry(deps, opened)
          const { carry } = opened
          if (carry.repositories[0]?.checkpoint.sha256 !== input.checkpoint.sha256) throw new Error("The project changed before staging.")
          for (const { path, checkpoint } of carry.repositories)
            await checkMoveBundle(deps.git, deps.here?.(path) ?? input.folder, deps.bundle(checkpoint.sha256), checkpoint)
          return
        }
        const file = await readCheckpoint(deps, link, input.checkpoint, join(scratch, "checkpoint.bundle"))
        await applyMoveCheckpoint(deps.git, input.folder, file, input.checkpoint, { replace: true })
      })
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
    if (!deps.bundle) await writeFile(join(gitDir, `mako-stage-${input.move}.json`), JSON.stringify(StagedMarkSchema.parse({ move: input.move, sha256: input.checkpoint.sha256, at: Date.now() })))
    return since()
  }
  const records = async (): Promise<{ ms: number; pulled: StagedRecords[] }> => {
    await pulledAhead(deps, input.folder)
    const pulled = await part("Its sessions' records couldn't be staged", () => withFreshLink(() => deps.records() ?? link, (current) => deps.stage(current, input.sessions)))
    return { ms: since(), pulled }
  }
  const [checkpointMs, staged] = await Promise.all([deps.deviceCheckouts && !deps.bundle ? 0 : checkout(), records()])
  const stage: MoveStage = {
    checkpointMs,
    recordsMs: staged.ms,
    staged: staged.pulled.map((each) => ({ harness: each.harness, nativeId: each.nativeId, versions: each.versions, bytes: each.bytes })),
  }
  hostLog("moves", "a move was staged ahead of its hand-over", { move: input.move, checkpointMs, recordsMs: staged.ms, sessions: staged.pulled.map((each) => `${each.harness}: ${describeSync(each)}`).join("; ") })
  return stage
}

export async function arriveMove(deps: MoveArrivalDeps, input: MoveArrivalInput): Promise<MoveArrival> {
  const began = performance.now()
  const link = deps.records()
  if (!link) throw new Error("This host isn't a cloud machine's: no Thread's records are linked here.")
  const workspace = deps.workspace()
  if (workspace !== input.folder) throw new Error(`This machine's folder is ${workspace ?? `not made${deps.workspaceProblem() ? ` (${deps.workspaceProblem()})` : ""}`}, not the move's ${input.folder}.`)
  // Each part timed, so a slow hand-over says where it waited.
  const parts: Record<string, number> = {}
  const timed = async <Value>(part: string, work: () => Promise<Value>): Promise<Value> => {
    const at = performance.now()
    try {
      return await work()
    } finally {
      parts[part] = Math.round(performance.now() - at)
    }
  }
  const { checkout, carried, start, tree } = await applyArrivalCheckout(deps, input, link, timed)
  const { sessions, received } = await openArrivedSessions(deps, { ...input, tree }, link, timed)
  const ms = Math.round(performance.now() - began)
  hostLog("moves", "a Thread arrived from a device", {
    move: input.move, folder: input.folder, checkout, sessions: sessions.length, ms, ...parts, ...start && { start: start.sha256 },
    ...carried && { repositories: carried.repositories, outside: carried.outside, outsideFailed: carried.failed.length, history: carried.history },
    openMs: sessions.map((session) => session.opened?.ms ?? "none").join(","),
    received: received.map((each) => `${each.harness}: pulled ${describeSync(each.pulled)}; ${each.restored.kind}${"ms" in each.restored ? ` in ${each.restored.ms} ms` : ""}`).join("; "),
  })
  return { checkout, sessions, ms, parts, ...carried && { carried }, ...start && { start } }
}

/**
 * What an arrival does once the checkout reads as it should: the carried files placed again, each session's records
 * written into its harness's store, the Thread taken into this machine's store under its IDs, and each session opened
 * as the same native session, one at a time. A machine restoring a lost one's save (`machine-restore.ts`) does the same.
 */
export async function openArrivedSessions(
  deps: MoveArrivalDeps,
  input: Pick<MoveArrivalInput, "folder" | "sessions" | "handoff" | "nativeGroup" | "fin"> & { tree?: MoveTree },
  link: RecordsLink,
  timed: <Value>(part: string, work: () => Promise<Value>) => Promise<Value> = (_part, work) => work()
): Promise<{ sessions: MoveArrival["sessions"]; received: ReceivedRecords[] }> {
  // The carried files placed once the checkout reads as the device's (its apply cleans what Git doesn't track), beside
  // the records, and before any session opens.
  const carrying = timed("carried", async () => deps.refreshCarried?.().catch((error: Error) => hostWarn("moves", "the carried files weren't placed again as a move arrived", { error: error.message })))
  // What the device's Mako measured first: a build it moved on to may write what this machine's older Mako never weighed.
  for (const session of input.sessions) {
    if (session.interchangeable && deps.learnSpan?.(session.harness, session.interchangeable))
      hostLog("moves", "an arriving session's device proved more of its harness's versions read each other", { harness: session.harness, from: session.interchangeable.from, through: session.interchangeable.through })
  }
  const installed: Record<string, InstalledReading | null> = {}
  for (const session of input.sessions) installed[session.harness] = deps.installed(session.harness)
  // The newest build the device's Mako measured is the one it pins: pinned builds are meant to be this machine's too, so
  // a difference is this image built from another Mako, said by name before any session is weighed across it.
  for (const harness of new Set(input.sessions.map((session) => session.harness))) {
    const sent = input.sessions.find((session) => session.harness === harness && session.interchangeable)?.interchangeable
    const here = installed[harness]?.version
    if (sent && here && compareVersions(sent.through, here) !== 0)
      hostWarn("moves", "the device's Mako pins another build of a harness than this machine's image, which pinned builds keep the same on both", { harness, device: sent.through, here })
  }
  // Under the machine's newest credential if the last one lapsed on the way, once each harness's first launch made its store.
  await pulledAhead(deps, input.folder)
  await launchedAhead(deps, input.folder)
  const received = await timed("records", () => part("Its sessions' records couldn't be pulled here", () => withFreshLink(() => deps.records() ?? link, (current) => deps.receive(current, input.sessions, installed))))
  const sessions: MoveArrival["sessions"] = []
  for (const each of received) {
    const restored = each.restored
    if (restored.kind === "restored" || restored.kind === "present") sessions.push({ harness: each.harness, nativeId: each.nativeId, restored: restored.kind, path: restored.path })
    else if (restored.kind === "outdated") {
      if (input.nativeGroup) throw new Error("A selected Session cannot resume natively on this machine.")
      // Never refused for its version: it goes on from Mako's transcript here, saying what moved without its detail.
      hostLog("moves", "an arriving session another build wrote goes on from Mako's transcript", { harness: each.harness, nativeId: each.nativeId, wrote: restored.wrote?.version ?? null, installed: restored.installed })
      sessions.push({ harness: each.harness, nativeId: each.nativeId, restored: "transcript", path: each.kept ?? "" })
    }
    else if (restored.kind === "forked") throw new Error(`${each.harness} here already held another copy of this session.`)
    else throw new Error(restored.reason)
  }
  if (link.base === MOVE_RECORD_BASE && input.sessions.some(required => !sessions.some(each => each.nativeId === required.nativeId && each.harness === required.harness && each.path)))
    throw new Error("A required Session could not be restored. Keep this Thread on its original device.")
  await carrying
  // Filed under the device's Thread and Sessions before any opens: a conversation's journal joins its own Session.
  const { handoff, tree } = input
  const fin = input.fin && ThreadParentSchema.parse(JSON.parse(input.fin))
  if (fin && (!handoff || !input.nativeGroup || tree || fin.child !== handoff.thread.id || fin.placed || fin.run || fin.closedAt !== undefined ||
      fin.origin !== "started" || !fin.remote?.account || fin.remote.source || !fin.remote.device.startsWith("t-") || !fin.op.startsWith("start:" + fin.parentSession + ":")))
    throw new Error("This Fin does not belong to the moving Thread.")
  if (handoff) await deps.take(handoff, fin ? () => {
    if (!deps.takeFin) throw new Error("This machine cannot take a moving Fin.")
    deps.takeFin(fin)
  } : tree ? () => {
    if (!deps.carryTree) throw new Error("This host cannot take the Thread’s Fins.")
    if (deps.carryTree(tree, handoff.thread.id) < tree.fins.length)
      throw new Error("This host could not keep all of the Thread’s Fins.")
  } : undefined)
  // Opened one at a time: a machine starts one harness much faster than several at once.
  for (const session of input.sessions) {
    if (!session.open) continue
    const at = sessions.find((each) => each.harness === session.harness && each.nativeId === session.nativeId)
    if (!at) throw new Error(`${session.harness}'s session ${session.nativeId} wasn't written here.`)
    // Refused while the device still has the Thread: with nothing here to read its history from, it couldn't go on.
    if (at.restored === "transcript" && !at.path) throw new Error(`${deps.label(session.harness)}'s session ${session.nativeId} couldn't be read back here from Mako's records.`)
    const opening = performance.now()
    try {
      const { cwd, ...open } = session.open
      await deps.open({ harness: session.harness, nativeId: session.nativeId, path: at.path, folder: cwd ?? input.folder, ...open, ...at.restored === "transcript" && { transcript: true } })
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error)
      const name = deps.label(session.harness)
      const signIn = deps.signedIn(session.harness) === false ? localWords(` Mako Cloud has no sign-in for ${name}: turn on "Use this Mac's sign-ins" in Settings › Devices & sync, then move the Thread again.`) : ""
      throw new Error(`${name} couldn't start ${deps.place ?? "in the cloud"}: ${why}${signIn}`, { cause: error })
    }
    at.opened = { ms: Math.round(performance.now() - opening) }
  }
  return { sessions, received }
}

/** What an arrival's checkout takes of its deps: Git, its scratch, and for a carry, the journal and cloning. */
type ArrivalCheckoutDeps = Pick<MoveArrivalDeps, "preparedProject" | "bundle" | "git" | "scratch" | "carryHistory" | "carryTree" | "carryNotes" | "carryHome" | "clone" | "here" | "deviceCheckouts">

/** An arrival with nothing to lay over the clone: the clone as it stands, captured and sent beside the Thread's records. */
async function startFromClone(deps: ArrivalCheckoutDeps, folder: string, link: RecordsLink): Promise<MoveCheckpoint> {
  await mkdir(deps.scratch, { recursive: true })
  const scratch = await mkdtemp(join(deps.scratch, "start-"))
  try {
    const { checkpoint, file } = await captureMoveCheckpoint(deps.git, folder, scratch)
    await sendCheckpoint(link, checkpoint, file)
    return checkpoint
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

/**
 * An arrival's checkout: the checkpoint laid over the machine's clone once, then proven, unless it was staged ahead
 * unchanged; then its carry, if it has one (`arriveCarry`). A mark in the clone's Git folder says the move arrived, so
 * a repeat never writes over work done since. A machine restoring a lost one's save does the same, under the restore's
 * own move.
 */
export async function applyArrivalCheckout(
  deps: ArrivalCheckoutDeps,
  input: Pick<MoveArrivalInput, "move" | "folder" | "checkpoint" | "carry" | "others" | "handoff"> & { restoring?: true },
  link: RecordsLink,
  timed: <Value>(part: string, work: () => Promise<Value>) => Promise<Value> = (_part, work) => work()
): Promise<{ checkout: MoveArrival["checkout"]; carried?: MoveArrival["carried"]; tree?: MoveTree; start?: MoveCheckpoint }> {
  const gitDir = (await deps.git.output(input.folder, ["rev-parse", "--path-format=absolute", "--git-dir"])).trim()
  const mark = join(gitDir, `mako-move-${input.move}.json`)
  const prepared = deps.preparedProject
  const others = input.others ?? []
  if (others.length || (prepared && !input.carry && !input.restoring)) {
    if (!prepared || input.carry || deps.deviceCheckouts || prepared.folder !== input.folder ||
        others.length !== prepared.repositories.length || prepared.repositories.some(({ path, url, branch }, at) =>
          others[at]?.path !== path || others[at].url !== url || others[at].branch !== branch))
      throw new Error("The checkpoint doesn't match the prepared project. Prepare every repository again.")
    await verifyReturningWorktree(deps.git, input.folder, input.folder)
    for (const { path, url } of others) await verifyReturningWorktree(deps.git, path, path, url)
  }
  if (!input.checkpoint) {
    if (deps.deviceCheckouts) throw new Error("A device move needs its checkpoint.")
    if (input.carry || input.others?.length) throw new Error("A carry, or another repository's checkout, comes with a checkout, and this arrival has none.")
    const arrived = existsSync(mark) ? ArrivedMarkSchema.parse(JSON.parse(await readFile(mark, "utf8"))).start : undefined
    if (arrived) return { checkout: "arrived", start: arrived }
    const start = await timed("startCaptured", () => part("Its clone couldn't be taken as the Thread's start", () => startFromClone(deps, input.folder, link)))
    await writeFile(mark, JSON.stringify(ArrivedMarkSchema.parse({ move: input.move, sha256: start.sha256, at: Date.now(), start })))
    return { checkout: "copy", start }
  }
  const checkpoint = input.checkpoint
  let checkout: MoveArrival["checkout"] = "arrived"
  let carried: MoveArrival["carried"]
  let tree: MoveTree | undefined
  const arrived = existsSync(mark) ? ArrivedMarkSchema.parse(JSON.parse(await readFile(mark, "utf8"))) : undefined
  // The primary can be identical while another repository has changed since a previous attempt.
  const project = others.length ? createHash("sha256").update(JSON.stringify([input.folder, checkpoint, others])).digest("hex") : undefined
  if (arrived && (arrived.move !== input.move || arrived.sha256 !== checkpoint.sha256 || arrived.project !== project)) throw new Error("The saved arrival names a different checkout.")
  if (!arrived) {
    const stagedMark = join(gitDir, `mako-stage-${input.move}.json`)
    const staged = !deps.deviceCheckouts && existsSync(stagedMark) ? StagedMarkSchema.safeParse(JSON.parse(await readFile(stagedMark, "utf8"))).data : undefined
    // Staged ahead and unchanged since: the clone already reads as the checkout, which is proven, not assumed. Else
    // the newest is laid over what was staged (nothing has run here, so nothing of the machine's own is lost).
    const unchanged = staged?.sha256 === checkpoint.sha256 && await timed("checkpointVerified", () => verifyMoveCheckpoint(deps.git, input.folder, checkpoint).then(() => true, () => false))
    await mkdir(deps.scratch, { recursive: true })
    const scratch = await mkdtemp(join(deps.scratch, "move-"))
    try {
      const file = join(scratch, "checkpoint.bundle")
      const carry = input.carry
      const opened = carry && await timed("carryRead", () => part("Its carry couldn't be read", async () => {
        const bundle = await readCheckpoint(deps, link, carry, file)
        const contents = await openCarry(deps.git, bundle, carry, scratch)
        await checkCarry(deps, contents)
        const first = contents.carry.repositories[0]
        if (!input.restoring && first.checkpoint.sha256 !== checkpoint.sha256) throw new Error("The carry names another checkout than the move's.")
        if (deps.deviceCheckouts && (deps.here?.(first.path) !== input.folder || deps.here?.(contents.carry.folder) !== deps.deviceCheckouts.root))
          throw new Error("The carry doesn't match the prepared project.")
        if (!deps.bundle) await rm(file)
        return contents
      }))
      const members: MoveCarryRepository[] = [
        { path: input.folder, checkpoint },
        ...others,
        ...(opened?.carry.repositories.slice(1) ?? []).map((other) => ({ ...other, path: deps.here?.(other.path) ?? other.path })),
      ]
      await applyRepositories(deps, link, members, file, { unchanged, staged: !!staged, quietProject: !!project }, timed)
      if (opened) {
        await deps.deviceCheckouts?.placing()
        const placed = await timed("carry", () => part("What it carries couldn't be placed here", () => placeCarry(deps, input, opened, gitDir)))
        carried = placed.carried
        tree = placed.tree
      } else if (others.length) {
        // What it brought besides the first repository is this list alone. Kept as a carry's is, since a follow, a save
        // and the way back read there which repositories are the Thread's.
        const project: MoveCarry = { version: 1, folder: commonFolder(members.map((member) => member.path)), repositories: members, outside: [], gone: [], left: [], history: false }
        await writeFile(join(gitDir, ARRIVED_CARRY), JSON.stringify(project))
      }
      await writeFileAtomically(mark, JSON.stringify(ArrivedMarkSchema.parse({ move: input.move, sha256: checkpoint.sha256, project, at: Date.now(), ...tree && { tree: true } })))
    } catch (error) {
      const failure = error instanceof Error && checkoutFailure(error.message)
      if (failure) throw new Error(failure, { cause: error })
      throw error
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
    if (staged) await rm(stagedMark, { force: true })
    checkout = unchanged ? "staged" : "applied"
  } else if (input.carry && input.handoff && arrived.tree) {
    // The checkout was applied before the store claimed the Thread. Recover only its tree from the verified
    // bundle. The worktree marker holds no private records and cannot supply a Fin or a question.
    await mkdir(deps.scratch, { recursive: true })
    const scratch = await mkdtemp(join(deps.scratch, "carry-"))
    try {
      const file = await readCheckpoint(deps, link, input.carry, join(scratch, "carry.bundle"))
      tree = (await openCarry(deps.git, file, input.carry, scratch)).tree
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  }
  return { checkout, ...carried && { carried }, ...tree && { tree } }
}

async function checkCarry(deps: ArrivalCheckoutDeps, { carry, project, home }: OpenedCarry) {
  const device = deps.deviceCheckouts
  if (device && project) await checkProjectFiles(device.root, project, device.paths)
  if (!deps.bundle) return
  if (!device || home || carry.outside.length || carry.gone.length || deps.here?.(carry.folder) !== device.root ||
      carry.repositories.length !== device.paths.length || carry.repositories.some((repo, i) => deps.here?.(repo.path) !== device.paths[i]))
    throw new Error("The move doesn't contain exactly the prepared project.")
}

/** Import each bundle into its own Git object store, reusing one scratch file. No checkout changes until
 * every member can be read, and a return proves every old checkout again after the downloads. */
async function applyRepositories(
  deps: ArrivalCheckoutDeps, link: RecordsLink, members: MoveCarryRepository[], file: string,
  { unchanged, staged, quietProject }: { unchanged: boolean; staged: boolean; quietProject: boolean },
  timed: <Value>(part: string, work: () => Promise<Value>) => Promise<Value>
): Promise<void> {
  const device = deps.deviceCheckouts
  if (device && (members.length !== device.paths.length || members.some(({ path }, at) => path !== device.paths[at])))
    throw new Error("The checkout list doesn't match the prepared project. Choose the device again.")
  if (new Set(members.map(({ path }) => path)).size !== members.length) throw new Error("A checkout was named twice. Choose separate repository folders.")
  const pending = new Map<string, Awaited<ReturnType<typeof prepareMoveCheckpoint>>>()
  for (const [at, member] of members.entries()) {
    const { path, checkpoint, url, branch } = member
    if (device && at && !url) throw new Error("The device project is missing a repository origin.")
    const before = await device?.check(member, "inspect")
    if (before === "applied" || at === 0 && unchanged) continue
    if (!existsSync(path)) {
      if (device || quietProject || !url || !deps.clone) throw new Error(`${path} isn't on this machine, and it can't be cloned here.`)
      await deps.clone({ path, url, ...branch && { branch } })
    }
    const prepare = async () => {
      const bundle = await timed("checkpointRead", () => readCheckpoint(deps, link, checkpoint, file))
      return prepareMoveCheckpoint(deps.git, path, bundle, checkpoint, { before, peer: !!deps.bundle, replace: !!before || (!quietProject && (at !== 0 || staged)) })
    }
    const apply = at === 0 ? await prepare() : await part("One of the project's other repositories couldn't be prepared (" + path + ")", prepare)
    pending.set(path, apply)
    if (!deps.bundle) await rm(file)
  }
  if (device) for (const member of members) await device.check(member, "inspect")
  if (quietProject) for (const { path, url } of members) await verifyReturningWorktree(deps.git, path, path, url)
  if (pending.size > 1) for (const apply of pending.values()) await apply.check()
  for (const member of members) {
    const apply = pending.get(member.path)
    if (!apply || await device?.check(member, "begin") === "applied") continue
    await timed("checkpointApplied", apply)
  }
}

/** Where a machine keeps the carry that arrived, in the first repository's Git folder: what its departure weighs against. */
export const ARRIVED_CARRY = "mako-carry.json"

/** Place the non-checkout contents only after all repositories have been verified. */
async function placeCarry(deps: ArrivalCheckoutDeps, input: Pick<MoveArrivalInput, "move" | "handoff">, opened: OpenedCarry, gitDir: string): Promise<{ carried: NonNullable<MoveArrival["carried"]>; tree?: MoveTree }> {
  const { carry } = opened
  // A mirrored desktop project gets the receiving device's own files under its grants after claim.
  const device = deps.deviceCheckouts
  const placed = device?.localProject ? { placed: [], failed: [] } : await placeOutside(opened)
  if (placed.failed.length) hostWarn("moves", "files outside the Thread's folder couldn't be placed here", { move: input.move, paths: placed.failed.map((each) => `${each.path}: ${each.error}`).join("; ") })
  // A project folder's own instruction files, beside its repositories, where the folder is.
  if (opened.project && device?.localProject) await checkProjectFiles(device.root, opened.project, device.paths)
  else if (opened.project) {
    const project = await placeProjectFiles(deps.here?.(carry.folder) ?? carry.folder, opened.project, deps.deviceCheckouts?.paths)
    if (deps.deviceCheckouts && project.failed.length) throw new Error("Project instructions changed during the move. Check the destination folder before retrying.")
    hostLog("moves", "a project folder's instruction files came with it", { move: input.move, placed: project.placed.length, ...project.failed.length && { failed: project.failed.join(", ") } })
  }
  // The person's own instruction files, which they said go to cloud machines: under this machine's home.
  if (opened.home && !device?.localProject) await deps.carryHome?.(opened.home)
  const history = opened.history ? (await deps.carryHistory?.(opened.history)) ?? false : false
  if (opened.history && !history) hostWarn("moves", "the Thread's file history came, and this machine's journal couldn't take it", { move: input.move })
  // Its plan and rules, under the device's Thread ID, which this machine's store names it by too.
  const thread = input.handoff?.thread.id
  if (opened.notes && thread) deps.carryNotes?.(thread, opened.notes)
  await writeFile(join(gitDir, ARRIVED_CARRY), JSON.stringify(carry))
  return { carried: { repositories: carry.repositories.length, outside: placed.placed.length, failed: placed.failed.map((each) => each.path), history }, tree: opened.tree }
}
