import { isDeepStrictEqual } from "node:util"
import { createHash } from "node:crypto"
import { mapLimit } from "@mako/protocol/map-limit"
import { dirname, join } from "node:path"
import { z } from "zod"
import type { Git } from "@mako/git"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import {
  CHECKPOINT_HEAVY_FOLDERS,
  CHECKPOINT_UNTRACKED_FOLDER_MAX,
  DEVICE_CHECKPOINT_FILE_MAX_BYTES,
  DEVICE_CHECKPOINT_LEFT_MAX,
  DEVICE_CHECKPOINT_MAX_BYTES,
  DeviceCheckpointSchema,
  namedLikeSecret,
  type CheckpointTurn,
  type DeviceCheckpoint,
  type DeviceCheckpointAnswer,
  type DeviceCheckpointList,
} from "@mako/protocol/device-checkpoints"
import type { QuietRepository } from "@mako/protocol/handoff"
import type { ReportedSession } from "@mako/protocol/thread-listing"
import type { MoveCheckpoint, MoveLeft } from "@mako/protocol/moves"
import { errorMessage } from "../base/error-message.js"
import { absolutePath, under, windowsStyle } from "../base/path-style.js"
import { namesCloudPlace, sessionsAt } from "../contracts/cloud-folder.js"
import { mirroredFolder, thereOf } from "./cloud-place.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import type { NetworkCost } from "../base/network-cost.js"
import type { PowerReading } from "../base/power.js"
import { checkProjectLinks, checkProjectSource } from "./device-project.js"
import { discoverRepositories } from "../git/index.js"
import { verifyReturningWorktree, captureMoveCheckpoint, captureThreadCheckpoint, readBlobs, type CapturedBefore, type CaptureScreen, type ScreenedBlob, type ThreadCheckpointInput } from "../workspaces/index.js"
import { looksSecret } from "../contracts/cloud-global-instructions.js"
import type { ReadinessLedger, ReadyPlan } from "./cloud-readiness.js"
import { disk, diskFiles } from "../base/physical-files.js"

// The disk as it is (`base/physical-files.ts`): under Electron's Node, `node:fs` opens an `.asar` it meets (every
// `node_modules/electron` holds one) as a folder, and keeps it open.
const { readFileSync } = disk
const { mkdir, mkdtemp, readFile, rm, stat } = diskFiles

/**
 * Cloud checkpoints of this Mac's Threads (`@mako/protocol/device-checkpoints`): every Thread whose checkout holds work
 * its remote lacks keeps its newest checkout in the account, so Continue in the cloud goes on from it while this Mac
 * is off (a dead battery, a crash, a lost network, the lid closed with nothing at work), rather than from the branch as
 * pushed. Idle Threads included; no machine stands by for them (`CloudReadiness` does that for Threads at work).
 *
 * When: `CHECKPOINT_AFTER_WRITE_MS` after a tool call that wrote, at a turn's end, at a sweep for changes made outside
 * a turn (the person's editor, a commit or a push in a terminal), and as this Mac goes off (`flush`).
 *
 * What it costs this Mac: one upload at a time, the newest change first, a Thread's queued capture replaced by its
 * newer one. A Thread's next upload waits `SPACING_MS` and at least as long as its last would take at
 * `SPACING_BYTES_PER_S`, and this Mac sends `HOURLY_BYTES` an hour at most; past either, only a turn's end and the
 * flush send. Nothing goes in Low Power Mode or on battery under `LOW_BATTERY_PERCENT` but the flush, and nothing at all
 * over an expensive or constrained network (a phone's hotspot, Low Data Mode) but a turn's start record. An unchanged
 * checkout costs one capture that finds its trees unchanged, and nothing is sent.
 *
 * What never leaves: anything Git ignores; files named like secrets (`namedLikeSecret`) or whose text looks like one
 * (`looksSecret`, read once per blob, `SecretScan`); installed dependencies and build output (`CHECKPOINT_HEAVY_FOLDERS`)
 * and any folder of more than `CHECKPOINT_UNTRACKED_FOLDER_MAX` untracked files, never read; untracked files over
 * `DEVICE_CHECKPOINT_FILE_MAX_BYTES`; each named in the record's `left`. A Thread whose unpushed commits hold a secret
 * keeps no checkpoint at all, since a commit goes whole (`held`); and a project the person opted out keeps none.
 */

/** A Thread's capture after a tool call of its that wrote: a burst of edits makes one. */
const CHECKPOINT_AFTER_WRITE_MS = 5_000
/** At least this long between a Thread's uploads, but for its turn's end. */
const SPACING_MS = 30_000
/** And at least as long as its last upload would take at this rate. */
const SPACING_BYTES_PER_S = 32 * 1024
/** What this Mac uploads in an hour at most, but for turn ends and the flush. */
const HOURLY_BYTES = 200 * 1024 * 1024
/** How often Threads are looked at for changes made outside a turn. */
export const SWEEP_EVERY_MS = 15 * 60_000
/** A sweep looks at Threads worked in this recently, newest first, this many at most. */
const SWEEP_DAYS_MS = 7 * 24 * 60 * 60_000
const SWEEP_THREADS = 50
const LOW_BATTERY_PERCENT = 20

/**
 * What started a capture: a write, its turn's start (its record sent again saying the turn runs, nothing captured), its
 * turn's end, a sweep for changes made outside a turn, or this Mac going off.
 */
type CheckpointCause = "write" | "start" | "end" | "sweep" | "flush"

/** One of this Mac's Threads that may keep a cloud checkpoint, as its rows say it. */
export type CheckpointThread = {
  thread: string
  /** A conversation of it, for its move's plan. */
  conversation: string
  sessions: Array<{ session: string; generation: number }>
  /** The turns running now. */
  running: CheckpointTurn[]
  /** When it last moved, ms. */
  activityAt: number
  /** The project its rail files it under, by folder: what the person opts out of cloud checkpoints. */
  project: string
}

/**
 * What keeping cloud checkpoints asks of the account: sending a bundle, keeping and dropping a Thread's record, which
 * every checkpoint needs; and listing them for Settings, which nothing kept waits on.
 */
export type CheckpointAccount = {
  sendCloudCheckpointBundle(checkpoint: Pick<MoveCheckpoint, "sha256" | "bytes">, file: string): Promise<{ sent: boolean }>
  keepCloudCheckpoint(record: DeviceCheckpoint): Promise<DeviceCheckpointAnswer>
  dropCloudCheckpoint(thread: string): Promise<void>
  listCloudCheckpoints?(): Promise<DeviceCheckpointList>
  /** Whether the account continues a Thread at the folders its device names on the machine (`enrolled`'s `cloudPlace`); absent, no. */
  takesCloudPlace?(): boolean
}

/**
 * The account's checkpoint calls, from one whose build has the three a checkpoint needs. The list is passed on where
 * there is one: a relay missing it once made every checkpoint silently impossible (2026-12-04, pin 6).
 */
export function checkpointAccount(cloud: Partial<CheckpointAccount> | undefined): CheckpointAccount | undefined {
  const { sendCloudCheckpointBundle, keepCloudCheckpoint, dropCloudCheckpoint, listCloudCheckpoints, takesCloudPlace } = cloud ?? {}
  if (!sendCloudCheckpointBundle || !keepCloudCheckpoint || !dropCloudCheckpoint) return undefined
  return { sendCloudCheckpointBundle, keepCloudCheckpoint, dropCloudCheckpoint, ...listCloudCheckpoints && { listCloudCheckpoints }, ...takesCloudPlace && { takesCloudPlace } }
}

/**
 * A Thread kept out of cloud checkpoints because an unpushed commit holds a secret (`path`, relative to its checkout):
 * a commit goes whole or not at all, so nothing of the Thread goes until the commit drops it or the project is opted
 * out. Said to the person once, with the fix.
 */
type CheckpointHeld = { thread: string; project: string; path: string }

/**
 * Whether a blob's text looks like it holds a secret (`looksSecret`), read once per blob: a file nobody changed since is
 * never read again, however many captures it's in. Bounded; the oldest answers go first.
 */
export class SecretScan {
  static readonly KEPT = 20_000
  readonly #seen = new Map<string, boolean>()
  /** How many blobs were read and checked, for tests. */
  read = 0

  /** The blobs of `blobs` that look like secrets, reading only those never checked. */
  async secrets(blobs: readonly string[], read: (blobs: readonly string[], maxBytes: number) => AsyncIterable<[string, Buffer]>): Promise<Set<string>> {
    // A large scan can evict even its own first answer. Keep this capture's decisions independently.
    const secrets = new Set<string>(), unknown = new Set<string>()
    for (const blob of blobs) {
      const known = this.#seen.get(blob)
      if (known === undefined) unknown.add(blob)
      else if (known) secrets.add(blob)
    }
    if (unknown.size) {
      for await (const [blob, bytes] of read([...unknown], DEVICE_CHECKPOINT_FILE_MAX_BYTES)) {
        if (this.#remember(blob, looksSecret(bytes.toString("utf8")))) secrets.add(blob)
        unknown.delete(blob)
        this.read++
      }
      if (unknown.size) throw new Error("Git did not return all checkpoint files for screening")
    }
    return secrets
  }

  /** The same, for bytes already in hand: keyed by their blob ID as Git would name them. */
  holds(bytes: Buffer): boolean {
    const blob = blobId(bytes)
    const known = this.#seen.get(blob)
    if (known !== undefined) return known
    this.read++
    return this.#remember(blob, looksSecret(bytes.toString("utf8")))
  }

  #remember(blob: string, secret: boolean): boolean {
    this.#seen.delete(blob)
    this.#seen.set(blob, secret)
    if (this.#seen.size > SecretScan.KEPT) this.#seen.delete(this.#seen.keys().next().value!)
    return secret
  }
}

/** The object ID Git gives `bytes` as a blob. */
export function blobId(bytes: Buffer): string {
  return createHash("sha1").update(`blob ${bytes.byteLength}\0`).update(bytes).digest("hex")
}

type CloudCheckpointsOptions = {
  /** What was last kept of each Thread: `<data root>/cloud/checkpoints.json`. */
  file: string
  git: Git
  /** A folder of this host's own for bundles while they go up. */
  scratch: string
  account(): CheckpointAccount | undefined
  /** Why this Mac keeps no cloud checkpoints now (the cloud off, the person's switch or the account's default off), or undefined. */
  off(): Promise<string | undefined>
  /** This Mac's Threads that may keep one: in a repository with a remote a machine clones, owned here. */
  threads(): CheckpointThread[]
  /** The Thread a conversation of this Mac's is in. */
  threadOf(conversation: string): string | undefined
  /** What a move of the Thread of `conversation` would carry (`CloudMoves.readyPlan`); throws when it couldn't move. */
  plan(conversation: string): Promise<ReadyPlan>
  /** The record of changes, which a project-folder Thread's own changes are read from. */
  ledger?(): ReadinessLedger | undefined
  /** Whether the person keeps this folder's project out of the cloud. */
  optedOut?(folder: string): boolean | Promise<boolean>
  power?(): Promise<PowerReading>
  /** How this Mac reaches the network (`readNetworkCost`): nothing of a Thread's work goes over an expensive or constrained one. */
  network?(): Promise<NetworkCost | undefined>
  /** What the person is told changed: a Thread held or let go (`held`), or this Mac's first checkpoint kept. */
  changed?(): void
  now?(): number
  /** `CHECKPOINT_AFTER_WRITE_MS`, shorter in a test. */
  afterWriteMs?: number
  /** A lower background upload allowance, in bytes per hour. */
  hourlyBytes?: number
}

const KeptSchema = z.lazy(() => z.object({
  /** Each bundle the last record named, by hash, and its bytes: sent again only when it changed. */
  sha256: z.array(z.string()),
  bytes: z.number().int().nonnegative(),
  /** When its checkout was read, and when its bundle last went up. */
  at: z.number(),
  sentAt: z.number(),
  /** Opt-outs to recheck before repeating a multi-repository record at turn start. */
  projects: z.array(z.string()).optional(),
  /** The last record as sent, but its time: a record with nothing new isn't sent again. */
  record: z.string(),
}))
type Kept = z.infer<typeof KeptSchema>
const FileSchema = z.lazy(() => z.object({ version: z.literal(1), threads: z.record(z.string(), KeptSchema) }))

export class CloudCheckpoints {
  readonly #options: CloudCheckpointsOptions
  #kept: Record<string, Kept> | undefined
  #saving: Promise<void> = Promise.resolve()
  /** Threads waiting their turn, by Thread: the strongest cause and the time of the activity that prompted it. */
  readonly #queue = new Map<string, { cause: CheckpointCause; at: number; urgent: boolean }>()
  readonly #due = new Map<string, ReturnType<typeof setTimeout>>()
  #running: Promise<void> | undefined
  /** What went up in the last hour: when, and how much. */
  readonly #sent: Array<{ at: number; bytes: number }> = []
  /** By Thread (or conversation, or `*` for this Mac): why it keeps none, said once until it changes. */
  readonly #said = new Map<string, string>()
  /** Only acknowledged trees, bounded to one sweep of Threads. A miss costs a fresh capture. */
  readonly #captured = new Map<string, CaptureGroup & { keep: CheckpointAccount["keepCloudCheckpoint"] }>()
  /** Threads an unpushed commit's secret keeps out, by Thread (`CheckpointHeld`). */
  readonly #held = new Map<string, CheckpointHeld>()
  readonly scan = new SecretScan()

  constructor(options: CloudCheckpointsOptions) {
    this.#options = options
  }

  #now(): number {
    return (this.#options.now ?? Date.now)()
  }

  /** A tool call of a conversation's that may have written: its Thread's capture is due a moment from now, one burst one capture. */
  wrote(conversation: string): void {
    const thread = this.#threadOf(conversation)
    if (!thread || this.#due.has(thread)) return
    const timer = setTimeout(() => {
      this.#due.delete(thread)
      this.#ask(thread, "write")
    }, this.#options.afterWriteMs ?? CHECKPOINT_AFTER_WRITE_MS)
    timer.unref?.()
    this.#due.set(thread, timer)
  }

  /**
   * A conversation's turn started: its Thread's record goes again now, whatever its spacing, saying the turn runs, so a
   * continue of it while this Mac is off goes on with that turn (`DeviceCheckpoint.running`) even if it writes nothing
   * before this Mac dies. Its checkout was captured at the last turn's end, so nothing is captured: the record alone, a
   * few hundred bytes. A Thread this Mac kept none of yet is captured as a write would.
   */
  started(conversation: string): void {
    const thread = this.#threadOf(conversation)
    if (thread) this.#ask(thread, "start")
  }

  /** A conversation's turn ended: its Thread's capture goes now, whatever its spacing. */
  ended(conversation: string): void {
    const thread = this.#threadOf(conversation)
    if (!thread) return
    clearTimeout(this.#due.get(thread))
    this.#due.delete(thread)
    this.#ask(thread, "end")
  }

  /** Threads worked in this week, looked at for changes made outside a turn. */
  async sweep(): Promise<void> {
    if (await this.#isOff("*")) return
    const now = this.#now()
    const since = now - SWEEP_DAYS_MS
    const recent = this.#options.threads().filter(each => each.activityAt >= since)
      .sort((left, right) => right.activityAt - left.activityAt).slice(0, SWEEP_THREADS)
    for (const each of recent) this.#ask(each.thread, "sweep", Math.min(now, each.activityAt))
    await this.#drained()
  }

  /**
   * As this Mac goes off: every Thread worked in since its last capture taken and sent, newest change first, until `by`
   * at most. What doesn't make it, the account goes on without: it never waits.
   */
  async flush(by: number): Promise<void> {
    if (await this.#isOff("*")) return
    const kept = await this.#load()
    for (const timer of this.#due.values()) clearTimeout(timer)
    for (const thread of this.#due.keys()) this.#ask(thread, "flush")
    this.#due.clear()
    for (const each of this.#options.threads()) if (each.activityAt > (kept[each.thread]?.at ?? 0)) this.#ask(each.thread, "flush")
    await waitAtMost(this.#drained(), Math.max(0, by - this.#now()))
  }

  /** Threads an unpushed commit's secret keeps out of cloud checkpoints now. */
  held(): CheckpointHeld[] {
    return [...this.#held.values()]
  }

  /** Whether this Mac kept any Thread's cloud checkpoint, from its own file. */
  async anyKept(): Promise<boolean> {
    return Object.keys(await this.#load()).length > 0
  }

  /** Every Thread this Mac keeps a cloud checkpoint of, as the account holds it. */
  async list(): Promise<DeviceCheckpointList> {
    return (await this.#options.account()?.listCloudCheckpoints?.()) ?? { threads: [] }
  }

  /**
   * Cloud checkpoints were turned off, or the person deleted them all: every record of this Mac's goes from the account,
   * those its own file names and any the account holds that it doesn't (kept before this file was).
   */
  async forgetAll(): Promise<void> {
    const listed = await this.list().catch(() => ({ threads: [] }))
    const threads = new Set([...Object.keys(await this.#load()), ...listed.threads.map((each) => each.thread)])
    for (const thread of threads) await this.forget(thread, true)
  }

  /**
   * The Thread keeps none any more (archived, opted out, deleted by the person): its record goes from the account.
   * `always`: asked of the account even when this Mac's file doesn't name it.
   */
  async forget(thread: string, always = false): Promise<void> {
    const kept = await this.#load()
    if (!kept[thread] && !always) return
    await this.#options.account()?.dropCloudCheckpoint(thread)
    delete kept[thread]
    this.#captured.delete(thread)
    await this.#save()
  }

  /** The Thread of a conversation of this Mac's; one with none is said once, since its Thread can keep no checkpoint. */
  #threadOf(conversation: string): string | undefined {
    const thread = this.#options.threadOf(conversation)
    if (!thread) this.#skip(conversation, "its conversation has no Thread in the Thread store")
    return thread
  }

  /** Whether this Mac keeps none now, said once for `key` (a Thread, or `*` for a sweep or the flush) until that changes. */
  async #isOff(key: string): Promise<boolean> {
    const off = await this.#options.off()
    if (off) this.#skip(key, off)
    else if (key === "*") this.#said.delete(key)
    return off !== undefined
  }

  #ask(thread: string, cause: CheckpointCause, at = this.#now()): void {
    const held = this.#queue.get(thread)
    // A start, an end and the flush go whatever the spacing, and a capture asked beside one goes with it.
    this.#queue.set(thread, { cause: stronger(held?.cause, cause), at: Math.max(at, held?.at ?? at), urgent: Boolean(held?.urgent) || URGENT.has(cause) })
    this.#running ??= this.#drain().finally(() => {
      this.#running = undefined
    })
  }

  async #drained(): Promise<void> {
    while (this.#running) await this.#running
  }

  /** Service urgent requests first. Equal activity times retain insertion order. */
  async #drain(): Promise<void> {
    while (this.#queue.size) {
      const [thread, asked] = [...this.#queue.entries()].reduce((next, each) => {
        const candidate = each[1], current = next[1]
        if (candidate.urgent !== current.urgent) return candidate.urgent ? each : next
        return candidate.at > current.at ? each : next
      })
      this.#queue.delete(thread)
      try {
        await this.#take(thread, asked.cause, asked.urgent)
      } catch (error) {
        this.#sayOnce(thread, errorMessage({ error }))
      }
    }
  }

  // Every way out says why, once per Thread until it changes (`#skip`, `#sayOnce`): a silent one hid that no checkpoint
  // was ever attempted (2026-12-04).
  async #take(thread: string, cause: CheckpointCause, urgent: boolean): Promise<void> {
    if (await this.#isOff(thread)) return
    const account = this.#options.account()
    if (!account) return this.#sayOnce(thread, "the link to the account lacks the calls a cloud checkpoint needs")
    const listed = this.#options.threads()
    const found = listed.find((each) => each.thread === thread)
    if (!found) return this.#skip(thread, `it isn't among the ${listed.length} Threads reported that may keep one: none of its Sessions is in a repository with a remote, not moving`)
    const kept = await this.#load()
    const last = kept[thread]
    const now = this.#now()
    const optedOut = async (projects: Iterable<string>) => {
      for (const path of projects) if (await this.#options.optedOut?.(path)) return true
      return false
    }
    if (await optedOut([found.project, ...last?.projects ?? []])) {
      this.#hold(thread, undefined)
      if (last) await this.forget(thread)
      return this.#skip(thread, "the person keeps its project out of cloud checkpoints")
    }
    if (cause === "start" && last) return this.#turnRuns(account, thread, found, last)
    if (!urgent && last && now < last.sentAt + spacing(last.bytes)) {
      // Too soon after its last: asked again once its spacing has passed.
      this.#later(thread, last.sentAt + spacing(last.bytes) - now)
      return this.#skip(thread, "too soon after its last: it waits its spacing")
    }
    if (cause !== "flush") {
      const power = await this.#options.power?.()
      if (power?.lowPower) return this.#skip(thread, "Low Power Mode is on")
      if (power?.onBattery && (power.percent ?? 100) < LOW_BATTERY_PERCENT) return this.#skip(thread, `on battery under ${LOW_BATTERY_PERCENT}%`)
    }
    const limit = Math.min(this.#options.hourlyBytes ?? HOURLY_BYTES, HOURLY_BYTES)
    if (!urgent && this.#hourly(now) >= limit) return this.#skip(thread, "the hour's budget of checkpoints is spent")
    // A phone's hotspot or Low Data Mode: no bundle goes, the flush's neither. A turn's start still says it runs: it's a
    // record, no bigger than a message.
    const network = await this.#options.network?.()
    if (network?.expensive || network?.constrained) {
      this.#sayOnce(thread, network.expensive ? "the network is expensive (a hotspot or a cellular link)" : "the network is in Low Data Mode")
      return
    }
    let plan: ReadyPlan
    try {
      plan = await this.#options.plan(found.conversation)
    } catch (error) {
      this.#sayOnce(thread, `it couldn't move: ${errorMessage({ error })}`)
      return
    }
    if (plan.thread !== thread) return
    // Where the machine holds a folder it can't make goes only to an account that takes it. Before that, a record that
    // names a Windows project folder can't be said at all, and any other is kept as it was and refused a continue.
    const there = plan.cloudRoot !== undefined && account.takesCloudPlace?.() === true
    if (!there && (plan.planned || plan.worktrees) && windowsStyle(plan.project ?? plan.folder)) return this.#skip(thread, "its account doesn't take the project folder's place on a machine yet")
    const projects = new Set([found.project])
    if (plan.worktrees) {
      projects.add(plan.project ?? plan.folder)
      for (const group of [plan.worktrees, ...plan.worktrees.parents ?? []]) {
        projects.add(group.root)
        for (const member of group.members) {
          projects.add(member.repoRoot)
          projects.add(member.path)
        }
      }
    } else if (plan.planned && plan.project) {
      if (plan.projectFrom) projects.add(plan.projectFrom)
      for (const member of plan.repositories ?? []) projects.add(member.root)
    }
    if (projects.size > 1 && await optedOut(projects)) {
      if (last) await this.forget(thread)
      return
    }
    await mkdir(this.#options.scratch, { recursive: true })
    const scratch = await mkdtemp(join(this.#options.scratch, "checkpoint-"))
    try {
      const previous = last && this.#captured.get(thread)
      const taken = plan.planned ? await this.#projectFolder(plan, thread, scratch)
        : await this.#worktree(plan, scratch, previous?.keep === account.keepCloudCheckpoint ? previous : undefined, Boolean(last))
      // A secret in an unpushed commit keeps the whole Thread here: the commit goes whole, or nothing does.
      this.#hold(thread, taken && "held" in taken ? { thread, project: found.project, path: taken.held } : undefined)
      if (taken && "held" in taken) {
        this.#sayOnce(thread, `an unpushed commit holds ${taken.held}, which looks like a secret`)
        if (last) await this.forget(thread)
        return
      }
      if (!taken) {
        // Nothing the remote lacks: the Thread keeps no checkpoint, and any it kept goes.
        if (last) await this.forget(thread)
        return this.#skip(thread, "its remote has all its work")
      }
      const record: DeviceCheckpoint = {
        version: 1,
        thread,
        at: now,
        folder: plan.folder,
        repository: plan.repository,
        checkpoint: taken.checkpoint,
        sessions: found.sessions,
        changed: taken.changed,
        unpushed: taken.unpushed,
      }
      if (taken.others.length) record.others = taken.others
      if (plan.planned || plan.worktrees || there) {
        record.project = plan.project ?? plan.folder
        record.projectFrom = mirroredFolder(plan)
      }
      if (there) {
        record.folder = thereOf(plan, plan.folder)
        record.project = plan.cloudRoot
        record.sessions = sessionsAt(found.sessions, plan.sessionFolders)
        if (record.others) record.others = record.others.map((other) => ({ ...other, path: thereOf(plan, other.path) }))
      }
      if (found.running.length) record.running = found.running
      if (taken.left.length) record.left = taken.left.slice(0, DEVICE_CHECKPOINT_LEFT_MAX)
      // Validate the complete manifest before sending even the first bundle.
      DeviceCheckpointSchema.parse(record)
      const same = JSON.stringify({ ...record, at: undefined })
      const scopes = projects.size > 1 ? [...projects] : undefined
      // The project can be opted out or checkpoints switched off while Git packs the checkout.
      const allowed = async () => {
        if (await this.#isOff(thread) || await optedOut(projects)) return false
        plan.checkPlace?.()
        if (kept[thread] !== last) return false
        if (taken.others.length) {
          const latest = this.#options.threads().find(row => row.thread === thread)
          if (!latest || latest.project !== found.project || !sameSessions(found.sessions, latest.sessions)) return false
        }
        const current = this.#options.account()
        return current?.sendCloudCheckpointBundle === account.sendCloudCheckpointBundle &&
          current.keepCloudCheckpoint === account.keepCloudCheckpoint
      }
      if (last?.record === same && last.sha256.length && isDeepStrictEqual(scopes, last.projects)) {
        // The first sweep after a restart can recover tree IDs from a byte-identical capture.
        if (!previous && taken.captured && await allowed()) this.#remember(thread, taken.captured, account)
        return this.#skip(thread, "nothing changed since its last")
      }
      const pending = new Map<string, Taken["bundles"][number]>()
      for (const bundle of taken.bundles) {
        const hash = bundle.checkpoint.sha256
        if (!last?.sha256.includes(hash)) pending.set(hash, bundle)
      }
      const needed = [...pending.values()].reduce((sum, bundle) => sum + bundle.checkpoint.bytes, 0)
      if (!urgent && needed + this.#hourly(this.#now()) > limit) return this.#skip(thread, "the group exceeds the remaining hourly budget")
      await taken.confirm?.()
      const hashes = [taken.checkpoint.sha256, ...taken.others.map((each) => each.checkpoint.sha256)]
      let bytes = 0
      for (const bundle of pending.values()) {
        if (!await allowed()) return
        const { sent } = await account.sendCloudCheckpointBundle(bundle.checkpoint, bundle.file)
        if (sent) {
          bytes += bundle.checkpoint.bytes
          // An opt-out or a failed later upload cannot give back bytes already sent.
          this.#sent.push({ at: this.#now(), bytes: bundle.checkpoint.bytes })
        }
      }
      if (!await allowed()) return
      const answer = await account.keepCloudCheckpoint(record)
      if (!answer.kept) return this.#missing(thread, last, answer.missing.length)
      this.#remember(thread, taken.captured, account)
      kept[thread] = { sha256: hashes, projects: scopes, bytes: Math.max(bytes, last?.bytes ?? 0, taken.checkpoint.bytes), at: now, sentAt: this.#now(), record: same }
      const first = Object.keys(kept).length === 1 && !last
      await this.#save()
      if (first) this.#options.changed?.()
      this.#said.delete(thread)
      hostLog("checkpoints", "a Thread's cloud checkpoint kept", { thread, cause, changed: taken.changed, unpushed: taken.unpushed, left: taken.left.length, bytes, running: found.running.length })
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  }

  #remember(thread: string, captured: CaptureGroup | undefined, account: CheckpointAccount): void {
    this.#captured.delete(thread)
    if (!captured) return
    if (this.#captured.size >= SWEEP_THREADS) this.#captured.delete(this.#captured.keys().next().value!)
    this.#captured.set(thread, { ...captured, keep: account.keepCloudCheckpoint })
  }

  /** Preserve the prior record and its Session holds, but require a fresh upload on the next capture. */
  async #missing(thread: string, last: Kept | undefined, count: number): Promise<never> {
    this.#captured.delete(thread)
    if (last) {
      last.sha256 = []
      await this.#save()
    }
    throw new Error(`the account lacks ${count} of its bundles`)
  }

  /** The Thread's last record sent again with its Sessions and the turns running now: no capture, no bundle. */
  async #turnRuns(account: CheckpointAccount, thread: string, found: CheckpointThread, last: Kept): Promise<void> {
    const previous = DeviceCheckpointSchema.parse({ ...JSON.parse(last.record), at: 0 })
    // An account rolled back since: its places can't be said to it, and the next capture says what can be.
    if (namesCloudPlace(previous) && !account.takesCloudPlace?.()) return
    if (!last.sha256.length || (previous.others?.length && !sameSessions(previous.sessions, found.sessions))) return
    // Each Session's folder on the machine goes on with it, to an account that opens it there.
    const folders = account.takesCloudPlace?.() ? Object.fromEntries(previous.sessions.map(({ session, folder }) => [session, folder])) : {}
    const record: DeviceCheckpoint = { ...previous, at: this.#now(), sessions: sessionsAt(found.sessions, folders) }
    if (found.running.length) record.running = found.running
    else delete record.running
    const same = JSON.stringify({ ...record, at: undefined })
    if (same === last.record) return this.#skip(thread, "nothing changed since its last")
    const answer = await account.keepCloudCheckpoint(record)
    if (!answer.kept) return this.#missing(thread, last, answer.missing.length)
    const kept = await this.#load()
    kept[thread] = { ...last, record: same, sentAt: this.#now() }
    await this.#save()
    this.#said.delete(thread)
    hostLog("checkpoints", "a Thread's turn started: its cloud checkpoint says so", { thread, running: found.running.length })
  }

  /**
   * A worktree's checkout whole, what never leaves left here; none when the remote has it all, and `held` when an
   * unpushed commit holds a secret.
   */
  async #worktree(plan: ReadyPlan, scratch: string, previous: CaptureGroup | undefined, kept: boolean): Promise<Taken | { held: string } | undefined> {
    const git = this.#options.git
    const members = plan.worktrees?.members ?? [{ path: plan.folder, ...plan.repository }]
    const verify = async () => {
      if (!plan.project && !plan.worktrees) return
      if (!plan.project || !plan.worktrees || members.length < 2 || members[0]?.path !== plan.folder ||
          members[0].url !== plan.repository.url) throw new Error("The project needs every checkout.")
      plan.checkPlace?.()
      const groups = [plan.worktrees, ...plan.worktrees.parents ?? []]
      const source = groups.at(-1)!
      await checkProjectSource(source, groups.at(-2)?.root ?? plan.project)
      let here = plan.project
      for (const group of groups) {
        // ThreadWorktreeService.homeOf follows a project through its direct children. With all
        // slots deeper, the marker names the registered immediate parent instead of the original.
        const root = group.members.some(row => dirname(row.path) === here) ? source.root : group.root
        await checkProjectLinks({ root, members: group.members }, here, groups.length > 1 ? "required" : "optional")
        const found = await discoverRepositories(here)
        if (found.limited || found.roots.length !== members.length ||
            group.members.some(member => !found.roots.includes(member.path))) throw new Error("The project worktrees changed during capture.")
        for (const member of group.members) await verifyReturningWorktree(git, member.path, member.repoRoot, member.url)
        here = group.root
      }
    }
    await verify()
    const checked: Array<{
      member: typeof members[number]
      work: Awaited<ReturnType<typeof checkoutWork>>
      refs?: Awaited<ReturnType<typeof projectRefs>>
    }> = []
    for (const member of members) {
      const refs = plan.worktrees && await projectRefs(git, member.path)
      const work = await checkoutWork(git, member.path)
      const held = work.unpushed ? await unpushedSecret(git, member.path, this.scan) : undefined
      if (held) return { held }
      checked.push({ member, work, refs })
    }
    // The second pass starts after the last member was packed. A status count alone misses a
    // same-size rewrite or an index edit. Compare the screened trees without making new bundles.
    const captured = new Map<string, CapturedBefore>()
    const confirm = async () => {
      if (!plan.worktrees) return
      await verify()
      for (const { member, work, refs } of checked) {
        const current = await checkoutWork(git, member.path)
        if (!isDeepStrictEqual(current, work) || !isDeepStrictEqual(await projectRefs(git, member.path), refs))
          throw new Error("The project changed during capture.")
        if (!work.changed) continue
        const before = captured.get(member.path)
        if (!before) throw new Error("The project capture is incomplete.")
        await captureLeaving(git, member.path, scratch, current, this.scan, DEVICE_CHECKPOINT_MAX_BYTES, { ...before, verifyOnly: true })
      }
    }
    if (!checked.some(({ work }) => work.changed || work.unpushed)) {
      if (kept) await confirm()
      return undefined
    }
    // Only an acknowledged capture from this Thread, account and exact set of slots can supply a bundle.
    const scope = createHash("sha256").update(JSON.stringify([plan.folder, plan.repository, plan.worktrees, checked.map(row => row.refs)])).digest("hex")
    const known = previous?.scope === scope ? previous.members : undefined
    const bundles: Taken["bundles"] = []
    const others: QuietRepository[] = []
    const left: MoveLeft[] = []
    let first: MoveCheckpoint | undefined
    let changed = 0
    let unpushed = 0
    for (const { member, work, refs } of checked) {
      const prior = known?.get(member.path)
      const clean = prior && refs && !work.changed && prior.trees.index === refs.tree && prior.trees.work === refs.tree
      const result = clean
        ? { ...prior, reused: true, file: "", left: work.left.map(({ path, why }) => ({ path, why })) }
        : await captureLeaving(git, member.path, plan.worktrees ? await mkdtemp(join(scratch, "member-")) : scratch, work, this.scan, DEVICE_CHECKPOINT_MAX_BYTES, prior)
      const { checkpoint, file, trees } = result
      if (refs && (checkpoint.head !== refs.head || checkpoint.branch !== refs.branch ||
          (!work.changed && (trees.index !== refs.tree || trees.work !== refs.tree))))
        throw new Error("A repository changed while checking its history.")
      captured.set(member.path, { checkpoint, trees })
      if (!result.reused) bundles.push({ checkpoint, file })
      if (!first) first = checkpoint
      else others.push({ path: member.path, url: member.url, branch: member.branch, checkpoint })
      changed += Math.max(0, work.changed - result.left.filter(each => each.why !== "folder").length)
      unpushed += work.unpushed
      left.push(...result.left)
    }
    if (!first) throw new Error("The project has no checkout.")
    return { checkpoint: first, captured: { scope, members: captured }, bundles, others, changed, unpushed, left, confirm }
  }

  /**
   * A project-folder Thread's own changes, one bundle per repository (`captureThreadCheckpoint`), as its move would take
   * them onto its own branch; none when it changed nothing the remote lacks.
   */
  async #projectFolder(plan: ReadyPlan, thread: string, scratch: string): Promise<Taken | { held: string } | undefined> {
    const ledger = this.#options.ledger?.()
    const repositories = plan.repositories
    if (!ledger || !repositories?.length) throw new Error("The project checkpoint needs its change journal and repositories.")
    const roots = repositories.map(row => row.root)
    const versions = async () => {
      if (await ledger.heard(roots) === false) throw new Error("The project journal is still catching up.")
      return mapLimit(roots, 2, async root => ({
        ...await projectRefs(this.#options.git, root), fingerprint: await ledger.fingerprint(root, thread),
      }))
    }
    if (roots.length > 1) for (const root of roots) await ledger.track(root)
    const before = roots.length > 1 ? await versions() : undefined
    const taken: Array<Awaited<ReturnType<typeof captureThreadCheckpoint>> & { folder: string | undefined; url: string | undefined }> = []
    for (const { root, branch, folder, url } of repositories) {
      const held = await unpushedSecret(this.#options.git, root, this.scan)
      if (held) return { held }
      const input: ThreadCheckpointInput = { git: this.#options.git, ledger, thread, repoRoot: root, branch, folder: await mkdtemp(join(scratch, "member-")), maxFileBytes: DEVICE_CHECKPOINT_FILE_MAX_BYTES, maxBytes: DEVICE_CHECKPOINT_MAX_BYTES, stays: (path, bytes) => (heavyFolderOf(path) ? "folder" : namedLikeSecret(path) || this.scan.holds(bytes) ? "secret" : undefined) }
      taken.push({ ...(await captureThreadCheckpoint(input)), folder, url })
    }
    if (before && (taken.some((member, i) => member.checkpoint.head !== before[i]?.head) || !isDeepStrictEqual(await versions(), before)))
      throw new Error("The Thread’s project changed during capture.")
    const [first, ...rest] = taken
    if (!first || taken.every((each) => !each.took.length && !each.unpushed)) return undefined
    // Each other repository as the machine lays it out: where it sits in the Thread's folder, and its GitHub repository.
    const others = rest.map(each => {
      if (!each.folder || !each.url) throw new Error("The checkpoint needs every repository’s location and origin.")
      return { path: each.folder, url: each.url, checkpoint: each.checkpoint }
    })
    const left = taken.flatMap((each) => each.left.flatMap(({ path, why }): MoveLeft[] => {
      const absolute = under(each.folder ?? plan.folder, path)
      return absolutePath(absolute) && why !== "ignored" ? [{ path: absolute, why: why === "too-large" || why === "over-total" ? "too-large" : why === "secret" || why === "folder" ? why : "unreadable" }] : []
    }))
    return {
      checkpoint: first.checkpoint,
      bundles: taken,
      others,
      changed: taken.reduce((total, each) => total + each.took.length, 0),
      unpushed: taken.reduce((total, each) => total + each.unpushed, 0),
      left,
    }
  }

  #later(thread: string, ms: number): void {
    if (this.#due.has(thread)) return
    const timer = setTimeout(() => {
      this.#due.delete(thread)
      this.#ask(thread, "write")
    }, ms)
    timer.unref?.()
    this.#due.set(thread, timer)
  }

  #hourly(now: number): number {
    while (this.#sent.length && this.#sent[0].at < now - 60 * 60_000) this.#sent.shift()
    return this.#sent.reduce((total, each) => total + each.bytes, 0)
  }

  #hold(thread: string, held: CheckpointHeld | undefined): void {
    const before = this.#held.get(thread)
    if (held ? before?.path === held.path : !before) return
    if (held) this.#held.set(thread, held)
    else this.#held.delete(thread)
    this.#options.changed?.()
  }

  /** Something went wrong: a warning, once per Thread until the reason changes. */
  #sayOnce(thread: string, reason: string): void {
    if (this.#said.get(thread) === reason) return
    this.#said.set(thread, reason)
    hostWarn("checkpoints", "a Thread's cloud checkpoint wasn't kept", { thread, reason })
  }

  /** Nothing went wrong, and none was taken: why, once per Thread (or conversation, or `*`) until the reason changes. */
  #skip(key: string, reason: string): void {
    if (this.#said.get(key) === reason) return
    this.#said.set(key, reason)
    hostLog("checkpoints", "no cloud checkpoint taken", { of: key, reason })
  }

  async #load(): Promise<Record<string, Kept>> {
    if (this.#kept) return this.#kept
    const saved = FileSchema.safeParse(JSON.parse(await readFile(this.#options.file, "utf8").catch(() => "null")))
    this.#kept = saved.success ? saved.data.threads : {}
    return this.#kept
  }

  #save(): Promise<void> {
    const write = this.#saving.then(async () => {
      const threads = await this.#load()
      await mkdir(dirname(this.#options.file), { recursive: true })
      await writeFileAtomically(this.#options.file, JSON.stringify(FileSchema.parse({ version: 1, threads })), { mode: 0o600 })
    })
    this.#saving = write.catch(() => {})
    return write
  }
}

function sameSessions(before: CheckpointThread["sessions"], after: CheckpointThread["sessions"]): boolean {
  return before.length === after.length && before.every(old => after.some(row => row.session === old.session && row.generation === old.generation))
}

/** Remote tips determine which history is screened and which objects a bundle excludes. */
async function projectRefs(git: Git, path: string) {
  const raw = await git.idleOutput(path, ["rev-parse", "HEAD", "HEAD^{tree}", "--remotes", "--abbrev-ref", "HEAD"])
  const lines = raw.split("\n")
  const branch = lines.pop()
  const [head, tree] = lines
  if (!head || !tree || !branch) throw new Error("Git could not identify the project checkout.")
  return { head, tree, branch: branch === "HEAD" ? undefined : branch, history: createHash("sha256").update(raw).digest("hex") }
}

type CaptureGroup = { scope: string; members: Map<string, CapturedBefore> }

type Taken = {
  captured?: CaptureGroup
  confirm?(): Promise<void>
  checkpoint: MoveCheckpoint
  bundles: Array<{ checkpoint: MoveCheckpoint; file: string }>
  others: QuietRepository[]
  changed: number
  unpushed: number
  left: MoveLeft[]
}

/** How long a Thread waits after an upload of `bytes` before its next, but for its turn's end. */
export function spacing(bytes: number): number {
  return Math.max(SPACING_MS, Math.ceil((bytes / SPACING_BYTES_PER_S) * 1000))
}

const URGENT: ReadonlySet<CheckpointCause> = new Set(["start", "end", "flush"])
// A start's record is the least: a capture asked beside it sends the turns running too.
const ORDER = { sweep: 0, start: 1, write: 2, end: 3, flush: 4 } as const satisfies Record<CheckpointCause, number>
function stronger(held: CheckpointCause | undefined, asked: CheckpointCause): CheckpointCause {
  return held && ORDER[held] > ORDER[asked] ? held : asked
}

/** Pathspecs a cloud checkpoint never stages: each heavy folder at any depth (`CHECKPOINT_HEAVY_FOLDERS`). */
const HEAVY_SKIP = [...CHECKPOINT_HEAVY_FOLDERS].map((name) => `:(exclude,glob)**/${name}/**`)

/** The heavy folder a path is in, as a path of its own (`node_modules` of `web/node_modules/x/y.js`), if any. */
export function heavyFolderOf(path: string): string | undefined {
  const parts = path.split("/")
  const at = parts.findIndex((part, index) => index < parts.length - 1 && CHECKPOINT_HEAVY_FOLDERS.has(part))
  return at < 0 ? undefined : parts.slice(0, at + 1).join("/")
}

/**
 * The shallowest folders holding more than `CHECKPOINT_UNTRACKED_FOLDER_MAX` of `untracked` (relative paths): one each,
 * never the checkout itself, and none inside another.
 */
export function crowdedFolders(untracked: readonly string[]): string[] {
  const counts = new Map<string, number>()
  for (const path of untracked) {
    const parts = path.split("/")
    for (let depth = 1; depth < parts.length; depth++) {
      const folder = parts.slice(0, depth).join("/")
      counts.set(folder, (counts.get(folder) ?? 0) + 1)
    }
  }
  const crowded = [...counts].filter(([, count]) => count > CHECKPOINT_UNTRACKED_FOLDER_MAX).map(([folder]) => folder).sort((a, b) => a.length - b.length)
  return crowded.filter((folder, index) => !crowded.slice(0, index).some((outer) => folder.startsWith(`${outer}/`)))
}

/**
 * What a checkout holds that its remote lacks, in three Git calls: how many paths changed (untracked ones Git doesn't
 * ignore included, heavy folders never read: Git prunes them as it walks), how many commits on HEAD no remote-tracking
 * branch has, and the heavy folders it holds untracked. What stays here: each heavy folder, each folder crowded with
 * untracked files (both skipped whole, `skip`), and each path named like a secret or untracked past
 * `DEVICE_CHECKPOINT_FILE_MAX_BYTES`, by absolute and relative path.
 */
export async function checkoutWork(git: Git, checkout: string, required = false): Promise<{ changed: number; unpushed: number; left: Array<MoveLeft & { relative: string }>; skip: string[] }> {
  const read = { cwd: checkout, timeoutMs: 60_000, read: true, idle: true, background: true } as const
  const [status, ahead, heavy] = await Promise.all([
    git.run({ ...read, args: ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames", "--", ".", ...HEAVY_SKIP], maxBytes: 32 * 1024 * 1024 }),
    git.run({ ...read, args: ["rev-list", "--count", "HEAD", "--not", "--remotes"], codes: [0, 128] }),
    git.run({ ...read, args: ["ls-files", "-z", "--others", "--exclude-standard", "--directory", "--", ...[...CHECKPOINT_HEAVY_FOLDERS].map((name) => `:(glob)**/${name}/`)] }),
  ])
  if (status.truncated || heavy.truncated) throw new Error("Git truncated the checkout file list")
  const entries = status.stdout.toString("utf8").split("\0").filter(Boolean)
  const left: Array<MoveLeft & { relative: string }> = []
  const folder = (relative: string): MoveLeft & { relative: string } => ({ path: join(checkout, relative), relative, why: "folder" })
  const heavyFolders = heavy.stdout.toString("utf8").split("\0").filter(Boolean).map((each) => each.replace(/\/$/, ""))
  left.push(...heavyFolders.map(folder))
  // A move cannot omit source files because a folder holds many of them.
  const crowded = required ? [] : crowdedFolders(entries.filter((entry) => entry.startsWith("??")).map((entry) => entry.slice(3)))
  left.push(...crowded.map(folder))
  const inCrowded = (relative: string) => crowded.some((each) => relative.startsWith(`${each}/`))
  let changed = 0
  const untracked: string[] = []
  for (const entry of entries) {
    const relative = entry.slice(3)
    if (inCrowded(relative)) continue
    changed++
    const path = join(checkout, relative)
    if (namedLikeSecret(relative)) left.push({ path, relative, why: "secret" })
    else if (entry.startsWith("??")) untracked.push(relative)
  }
  const sizes = await mapLimit(untracked, 32, (relative) => stat(join(checkout, relative)).then((each) => each.size, () => 0))
  for (const [i, relative] of untracked.entries()) {
    if (sizes[i] <= DEVICE_CHECKPOINT_FILE_MAX_BYTES) continue
    if (required) throw new Error(`${relative} exceeds the ${DEVICE_CHECKPOINT_FILE_MAX_BYTES / 1024 ** 2} MiB file limit. Move it separately or ignore it if the Thread can run without it.`)
    left.push({ path: join(checkout, relative), relative, why: "too-large" })
  }
  return {
    changed,
    unpushed: ahead.code === 0 ? Number(ahead.stdout.toString("utf8").trim()) || 0 : 0,
    left,
    skip: [...HEAVY_SKIP, ...crowded.map((each) => `:(exclude,literal)${each}/`)],
  }
}

/**
 * `checkout` captured into `scratch` (`captureMoveCheckpoint`) with what never leaves this device left here: what
 * `checkoutWork` found (`work`: heavy and crowded folders, files named like secrets, large untracked files) and each
 * file whose text looks like a secret (`scan`), all named in `left`. A cloud checkpoint and a cloud start that brings a
 * folder's changes both take a checkout this way.
 */
export async function captureLeaving(git: Git, checkout: string, scratch: string, work: Awaited<ReturnType<typeof checkoutWork>>, scan: SecretScan, maxBytes: number, previous?: CapturedBefore, base?: string | null): Promise<Awaited<ReturnType<typeof captureMoveCheckpoint>> & { left: MoveLeft[] }> {
  const screen: NonNullable<CaptureScreen["screen"]> = async (blobs, read) => {
    const secrets = await scan.secrets(blobs.map((each) => each.blob), read)
    return blobs.filter((each) => namedLikeSecret(each.path) || secrets.has(each.blob)).map((each) => each.path)
  }
  const captured = await captureMoveCheckpoint(git, checkout, scratch, maxBytes, undefined, previous, [], work.left.map((each) => each.relative), { skip: work.skip, screen, base })
  const left: MoveLeft[] = [...work.left.map(({ path, why }) => ({ path, why })), ...captured.screened.map((path) => ({ path: join(checkout, path), why: "secret" as const }))]
  return { ...captured, left }
}

/**
 * The first file an unpushed commit of `checkout` adds or changes that is named like a secret or whose text looks like
 * one (`scan`, once per blob), relative to the checkout; undefined when none does. One Git call lists them, a second reads
 * the blobs never checked.
 */
export async function unpushedSecret(git: Git, checkout: string, scan: SecretScan, peer?: { head: string; base: string | null }): Promise<string | undefined> {
  if (peer && peer.head === peer.base) return
  const range = peer ? ["-m", peer.head, ...peer.base ? ["^" + peer.base] : []] : ["HEAD", "--not", "--remotes"]
  const listed = await git.run({ cwd: checkout, args: ["log", "-z", "--raw", "--no-abbrev", "--no-renames", "--diff-filter=AMT", "--format=", ...range], timeoutMs: 60_000, maxBytes: 32 * 1024 * 1024, codes: [0, 128], read: true, idle: true, background: true })
  if (listed.truncated || listed.code !== 0) throw new Error("Git could not check the unpushed commits")
  const fields = listed.stdout.toString("utf8").split("\0").filter(Boolean)
  const added: ScreenedBlob[] = []
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [, mode, , blob] = fields[i].replace(/^\n+/, "").split(" ")
    if (mode?.startsWith("100") && blob) added.push({ path: fields[i + 1], blob })
  }
  const named = added.find((each) => namedLikeSecret(each.path))
  if (named) return named.path
  const secrets = await scan.secrets(added.map((each) => each.blob), (blobs, maxBytes) => readBlobs(git, checkout, undefined, blobs, maxBytes))
  return added.find((each) => secrets.has(each.blob))?.path
}

async function waitAtMost(work: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([work.catch(() => undefined), new Promise((resolve) => { timer = setTimeout(resolve, ms) })])
  clearTimeout(timer)
}

const UuidSchema = z.uuid()

/**
 * This Mac's Threads that may keep a cloud checkpoint, from the rows it reports to the account: Mako's own Sessions
 * whose folder has a remote a machine clones, none moving. A Thread's turns running now are each conversation's active
 * request.
 */
export function checkpointThreads(rows: readonly ReportedSession[], activeRequest: (conversation: string) => string | null): CheckpointThread[] {
  const byThread = new Map<string, ReportedSession[]>()
  for (const row of rows) {
    if (!row.repository?.url || !row.nativeId || row.capture || !row.folder || row.move || row.state === "moving") continue
    byThread.set(row.thread, [...(byThread.get(row.thread) ?? []), row])
  }
  return [...byThread].map(([thread, sessions]) => ({
    thread,
    conversation: sessions[0].conversation,
    sessions: sessions.map((row) => ({ session: row.session, generation: row.generation })),
    running: sessions.flatMap((row) => {
      const request = activeRequest(row.conversation)
      return request && UuidSchema.safeParse(request).success && UuidSchema.safeParse(row.conversation).success ? [{ conversation: row.conversation, request }] : []
    }),
    activityAt: Math.max(...sessions.map((row) => Date.parse(row.activityAt) || 0)),
    project: sessions[0].project?.folder ?? sessions[0].folder!,
  }))
}

/**
 * The Sessions of every Thread this Mac last kept a cloud checkpoint of, read from its file as the host starts: the
 * account may have continued any of them while this Mac was off, whatever stopped it, so none runs here until the
 * account says whose it is (`AwayNotes.hold`).
 */
const KeptSessionsSchema = z.lazy(() => z.object({ sessions: z.array(z.object({ session: z.string(), generation: z.number().int().nonnegative() })) }))

export function keptSessions(file: string): Array<{ session: string; generation: number }> {
  try {
    const read = FileSchema.safeParse(JSON.parse(readFileSync(file, "utf8")))
    if (!read.success) return []
    return Object.values(read.data.threads).flatMap((kept) => {
      const record = KeptSessionsSchema.safeParse(JSON.parse(kept.record))
      return record.success ? record.data.sessions : []
    })
  } catch {
    return []
  }
}
