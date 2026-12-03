import { readFileSync } from "node:fs"
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { z } from "zod"
import type { Git } from "@mako/git"
import {
  DEVICE_CHECKPOINT_FILE_MAX_BYTES,
  DEVICE_CHECKPOINT_LEFT_MAX,
  DEVICE_CHECKPOINT_MAX_BYTES,
  DeviceCheckpointSchema,
  namedLikeSecret,
  type CheckpointTurn,
  type DeviceCheckpoint,
  type DeviceCheckpointAnswer,
} from "@mako/protocol/device-checkpoints"
import type { QuietRepository } from "@mako/protocol/handoff"
import type { ReportedSession } from "@mako/protocol/thread-listing"
import type { MoveCheckpoint, MoveLeft } from "@mako/protocol/moves"
import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import type { NetworkCost } from "../base/network-cost.js"
import type { PowerReading } from "../base/power.js"
import { captureMoveCheckpoint, captureThreadCheckpoint, type CapturedBefore, type ThreadCheckpointInput } from "../workspaces/index.js"
import type { ReadinessLedger, ReadyPlan } from "./cloud-readiness.js"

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
 * What never leaves: anything Git ignores, files named like secrets (`namedLikeSecret`) and untracked files over
 * `DEVICE_CHECKPOINT_FILE_MAX_BYTES`, each named in the record's `left`; and a project the person opted out.
 */

/** A Thread's capture after a tool call of its that wrote: a burst of edits makes one. */
export const CHECKPOINT_AFTER_WRITE_MS = 5_000
/** At least this long between a Thread's uploads, but for its turn's end. */
export const SPACING_MS = 30_000
/** And at least as long as its last upload would take at this rate. */
export const SPACING_BYTES_PER_S = 32 * 1024
/** What this Mac uploads in an hour at most, but for turn ends and the flush. */
export const HOURLY_BYTES = 200 * 1024 * 1024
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
export type CheckpointCause = "write" | "start" | "end" | "sweep" | "flush"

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

/** What keeping cloud checkpoints asks of the account. */
export type CheckpointAccount = {
  sendCloudCheckpointBundle(checkpoint: Pick<MoveCheckpoint, "sha256" | "bytes">, file: string): Promise<{ sent: boolean }>
  keepCloudCheckpoint(record: DeviceCheckpoint): Promise<DeviceCheckpointAnswer>
  dropCloudCheckpoint(thread: string): Promise<void>
}

/** The account's checkpoint calls, from one whose build has them. */
export function checkpointAccount(cloud: Partial<CheckpointAccount> | undefined): CheckpointAccount | undefined {
  const { sendCloudCheckpointBundle, keepCloudCheckpoint, dropCloudCheckpoint } = cloud ?? {}
  return sendCloudCheckpointBundle && keepCloudCheckpoint && dropCloudCheckpoint ? { sendCloudCheckpointBundle, keepCloudCheckpoint, dropCloudCheckpoint } : undefined
}

export type CloudCheckpointsOptions = {
  /** What was last kept of each Thread: `<data root>/cloud/checkpoints.json`. */
  file: string
  git: Git
  /** A folder of this host's own for bundles while they go up. */
  scratch: string
  account(): CheckpointAccount | undefined
  /** Whether this Mac keeps cloud checkpoints now: the person's switch (or the account's default) and the cloud on. */
  enabled(): Promise<boolean>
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
  now?(): number
  /** `CHECKPOINT_AFTER_WRITE_MS`, shorter in a test. */
  afterWriteMs?: number
}

const KeptSchema = z.object({
  /** Each bundle the last record named, by hash, and its bytes: sent again only when it changed. */
  sha256: z.array(z.string()),
  bytes: z.number().int().nonnegative(),
  /** When its checkout was read, and when its bundle last went up. */
  at: z.number(),
  sentAt: z.number(),
  /** The last record as sent, but its time: a record with nothing new isn't sent again. */
  record: z.string(),
})
type Kept = z.infer<typeof KeptSchema>
const FileSchema = z.object({ version: z.literal(1), threads: z.record(z.string(), KeptSchema) })

export class CloudCheckpoints {
  readonly #options: CloudCheckpointsOptions
  #kept: Record<string, Kept> | undefined
  #saving: Promise<void> = Promise.resolve()
  /** Threads waiting their turn, by Thread: the strongest cause asked, and when it was asked (the newest go first). */
  readonly #queue = new Map<string, { cause: CheckpointCause; at: number; urgent: boolean }>()
  readonly #due = new Map<string, ReturnType<typeof setTimeout>>()
  #running: Promise<void> | undefined
  /** What went up in the last hour: when, and how much. */
  readonly #sent: Array<{ at: number; bytes: number }> = []
  /** By Thread: why it keeps none, said once until it changes. */
  readonly #said = new Map<string, string>()
  /** By Thread: its worktree's last capture, which an unchanged checkout reuses without a bundle (`CapturedBefore`). */
  readonly #captured = new Map<string, CapturedBefore>()

  constructor(options: CloudCheckpointsOptions) {
    this.#options = options
  }

  #now(): number {
    return (this.#options.now ?? Date.now)()
  }

  /** A tool call of a conversation's that may have written: its Thread's capture is due a moment from now, one burst one capture. */
  wrote(conversation: string): void {
    const thread = this.#options.threadOf(conversation)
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
    const thread = this.#options.threadOf(conversation)
    if (thread) this.#ask(thread, "start")
  }

  /** A conversation's turn ended: its Thread's capture goes now, whatever its spacing. */
  ended(conversation: string): void {
    const thread = this.#options.threadOf(conversation)
    if (!thread) return
    clearTimeout(this.#due.get(thread))
    this.#due.delete(thread)
    this.#ask(thread, "end")
  }

  /** Threads worked in this week, looked at for changes made outside a turn. */
  async sweep(): Promise<void> {
    if (!(await this.#options.enabled())) return
    const since = this.#now() - SWEEP_DAYS_MS
    const recent = this.#options.threads().filter((each) => each.activityAt >= since).sort((left, right) => right.activityAt - left.activityAt).slice(0, SWEEP_THREADS)
    for (const each of recent) this.#ask(each.thread, "sweep")
    await this.#drained()
  }

  /**
   * As this Mac goes off: every Thread worked in since its last capture taken and sent, newest change first, until `by`
   * at most. What doesn't make it, the account goes on without: it never waits.
   */
  async flush(by: number): Promise<void> {
    if (!(await this.#options.enabled())) return
    const kept = await this.#load()
    for (const timer of this.#due.values()) clearTimeout(timer)
    for (const thread of this.#due.keys()) this.#ask(thread, "flush")
    this.#due.clear()
    for (const each of this.#options.threads()) if (each.activityAt > (kept[each.thread]?.at ?? 0)) this.#ask(each.thread, "flush")
    await waitAtMost(this.#drained(), Math.max(0, by - this.#now()))
  }

  /** Cloud checkpoints were turned off: every record this Mac kept goes from the account. */
  async forgetAll(): Promise<void> {
    for (const thread of Object.keys(await this.#load())) await this.forget(thread)
  }

  /** The Thread keeps none any more (archived, opted out): its record goes from the account. */
  async forget(thread: string): Promise<void> {
    const kept = await this.#load()
    if (!kept[thread]) return
    await this.#options.account()?.dropCloudCheckpoint(thread)
    delete kept[thread]
    await this.#save()
  }

  #ask(thread: string, cause: CheckpointCause): void {
    const held = this.#queue.get(thread)
    // A start, an end and the flush go whatever the spacing, and a capture asked beside one goes with it.
    this.#queue.set(thread, { cause: stronger(held?.cause, cause), at: this.#now(), urgent: Boolean(held?.urgent) || URGENT.has(cause) })
    this.#running ??= this.#drain().finally(() => {
      this.#running = undefined
    })
  }

  async #drained(): Promise<void> {
    while (this.#running) await this.#running
  }

  /** One at a time, the newest asked first, until none waits. */
  async #drain(): Promise<void> {
    while (this.#queue.size) {
      const [thread, asked] = [...this.#queue.entries()].reduce((newest, each) => (each[1].at > newest[1].at ? each : newest))
      this.#queue.delete(thread)
      try {
        await this.#take(thread, asked.cause, asked.urgent)
      } catch (error) {
        this.#sayOnce(thread, errorMessage({ error }))
      }
    }
  }

  async #take(thread: string, cause: CheckpointCause, urgent: boolean): Promise<void> {
    const account = this.#options.account()
    if (!account || !(await this.#options.enabled())) return
    const found = this.#options.threads().find((each) => each.thread === thread)
    if (!found) return
    const kept = await this.#load()
    const last = kept[thread]
    const now = this.#now()
    if (cause === "start" && last) return this.#turnRuns(account, thread, found, last)
    if (!urgent && last && now < last.sentAt + spacing(last.bytes)) {
      // Too soon after its last: asked again once its spacing has passed.
      this.#later(thread, last.sentAt + spacing(last.bytes) - now)
      return
    }
    if (cause !== "flush") {
      const power = await this.#options.power?.()
      if (power && (power.lowPower || (power.onBattery && (power.percent ?? 100) < LOW_BATTERY_PERCENT))) return
    }
    if (!urgent && this.#hourly(now) >= HOURLY_BYTES) return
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
    if (await this.#options.optedOut?.(found.project)) {
      if (last) await this.forget(thread)
      return
    }
    await mkdir(this.#options.scratch, { recursive: true })
    const scratch = await mkdtemp(join(this.#options.scratch, "checkpoint-"))
    try {
      const taken = plan.planned ? await this.#projectFolder(plan, thread, scratch) : await this.#worktree(plan, thread, scratch)
      if (!taken) {
        // Nothing the remote lacks: the Thread keeps no checkpoint, and any it kept goes.
        if (last) await this.forget(thread)
        return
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
      if (plan.planned) {
        record.project = plan.project ?? plan.folder
        record.projectFrom = plan.projectFrom ?? plan.repositories?.[0]?.root ?? plan.folder
      }
      if (found.running.length) record.running = found.running
      if (taken.left.length) record.left = taken.left.slice(0, DEVICE_CHECKPOINT_LEFT_MAX)
      const same = JSON.stringify({ ...record, at: undefined })
      if (last?.record === same) return
      const hashes = [taken.checkpoint.sha256, ...taken.others.map((each) => each.checkpoint.sha256)]
      let bytes = 0
      for (const bundle of taken.bundles) {
        const { sent } = await account.sendCloudCheckpointBundle(bundle.checkpoint, bundle.file)
        if (sent) bytes += bundle.checkpoint.bytes
      }
      const answer = await account.keepCloudCheckpoint(record)
      if (!answer.kept) {
        // The account let a bundle go that this Mac took as kept: captured whole again next time.
        this.#captured.delete(thread)
        delete kept[thread]
        throw new Error(`the account lacks ${answer.missing.length} of its bundles`)
      }
      kept[thread] = { sha256: hashes, bytes: Math.max(bytes, last?.bytes ?? 0, taken.checkpoint.bytes), at: now, sentAt: this.#now(), record: same }
      if (bytes) this.#sent.push({ at: this.#now(), bytes })
      await this.#save()
      this.#said.delete(thread)
      hostLog("checkpoints", "a Thread's cloud checkpoint kept", { thread, cause, changed: taken.changed, unpushed: taken.unpushed, left: taken.left.length, bytes, running: found.running.length })
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  }

  /** The Thread's last record sent again with its Sessions and the turns running now: no capture, no bundle. */
  async #turnRuns(account: CheckpointAccount, thread: string, found: CheckpointThread, last: Kept): Promise<void> {
    const record: DeviceCheckpoint = { ...DeviceCheckpointSchema.parse({ ...JSON.parse(last.record), at: 0 }), at: this.#now(), sessions: found.sessions }
    if (found.running.length) record.running = found.running
    else delete record.running
    const same = JSON.stringify({ ...record, at: undefined })
    if (same === last.record) return
    const answer = await account.keepCloudCheckpoint(record)
    if (!answer.kept) {
      // The account let its bundle go: the next write or the turn's end captures it whole again.
      this.#captured.delete(thread)
      throw new Error(`the account lacks ${answer.missing.length} of its bundles`)
    }
    const kept = await this.#load()
    kept[thread] = { ...last, record: same, sentAt: this.#now() }
    await this.#save()
    hostLog("checkpoints", "a Thread's turn started: its cloud checkpoint says so", { thread, running: found.running.length })
  }

  /** A worktree's checkout whole, its secrets and large untracked files left here; none when the remote has it all. */
  async #worktree(plan: ReadyPlan, thread: string, scratch: string): Promise<Taken | undefined> {
    const work = await checkoutWork(this.#options.git, plan.folder)
    if (!work.changed && !work.unpushed) {
      this.#captured.delete(thread)
      return undefined
    }
    const previous = this.#captured.get(thread)
    const captured = await captureMoveCheckpoint(this.#options.git, plan.folder, scratch, DEVICE_CHECKPOINT_MAX_BYTES, undefined, previous, [], work.left.map((each) => each.relative))
    this.#captured.set(thread, { checkpoint: captured.checkpoint, trees: captured.trees })
    // Unchanged since its last capture: the account holds that bundle already, and nothing is made again.
    const bundles = captured.reused ? [] : [{ checkpoint: captured.checkpoint, file: captured.file }]
    return { checkpoint: captured.checkpoint, bundles, others: [], changed: work.changed, unpushed: work.unpushed, left: work.left.map(({ path, why }) => ({ path, why })) }
  }

  /**
   * A project-folder Thread's own changes, one bundle per repository (`captureThreadCheckpoint`), as its move would take
   * them onto its own branch; none when it changed nothing the remote lacks.
   */
  async #projectFolder(plan: ReadyPlan, thread: string, scratch: string): Promise<Taken | undefined> {
    const ledger = this.#options.ledger?.()
    if (!ledger || !plan.repositories?.length) return undefined
    const taken: Array<Awaited<ReturnType<typeof captureThreadCheckpoint>> & { folder: string | undefined; url: string | undefined }> = []
    for (const { root, branch, folder, url } of plan.repositories) {
      const input: ThreadCheckpointInput = { git: this.#options.git, ledger, thread, repoRoot: root, branch, folder: scratch, maxFileBytes: DEVICE_CHECKPOINT_FILE_MAX_BYTES, maxBytes: DEVICE_CHECKPOINT_MAX_BYTES }
      taken.push({ ...(await captureThreadCheckpoint(input)), folder, url })
    }
    const [first, ...rest] = taken
    if (!first || taken.every((each) => !each.took.length && !each.unpushed)) return undefined
    // Each other repository as the machine lays it out: where it sits in the Thread's folder, and its GitHub repository.
    const others: QuietRepository[] = rest.flatMap((each) => (each.folder && each.url && /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(each.url) ? [{ path: each.folder, url: each.url, checkpoint: each.checkpoint }] : []))
    const left = taken.flatMap((each) => each.left.flatMap(({ path, why }): MoveLeft[] => {
      const absolute = join(each.folder ?? plan.folder, path)
      return absolute.startsWith("/") && why !== "ignored" ? [{ path: absolute, why: why === "too-large" || why === "over-total" ? "too-large" : "unreadable" }] : []
    }))
    return {
      checkpoint: first.checkpoint,
      bundles: [first, ...rest.filter((each) => others.some((other) => other.checkpoint.sha256 === each.checkpoint.sha256))],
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
    while (this.#sent.length && this.#sent[0]!.at < now - 60 * 60_000) this.#sent.shift()
    return this.#sent.reduce((total, each) => total + each.bytes, 0)
  }

  #sayOnce(thread: string, reason: string): void {
    if (this.#said.get(thread) === reason) return
    this.#said.set(thread, reason)
    hostWarn("checkpoints", "a Thread's cloud checkpoint wasn't kept", { thread, reason })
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
      await writeFile(`${this.#options.file}.tmp`, JSON.stringify(FileSchema.parse({ version: 1, threads })), { mode: 0o600 })
      await rename(`${this.#options.file}.tmp`, this.#options.file)
    })
    this.#saving = write.catch(() => {})
    return write
  }
}

type Taken = {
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

/**
 * What a checkout holds that its remote lacks, read in two Git calls: how many paths changed (untracked ones Git doesn't
 * ignore included), how many commits on HEAD no remote-tracking branch has, and which changed paths stay here (named like
 * a secret, or an untracked file past `DEVICE_CHECKPOINT_FILE_MAX_BYTES`), by absolute and relative path.
 */
export async function checkoutWork(git: Git, checkout: string): Promise<{ changed: number; unpushed: number; left: Array<MoveLeft & { relative: string }> }> {
  const [status, ahead] = await Promise.all([
    git.run({ cwd: checkout, args: ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames"], timeoutMs: 60_000, maxBytes: 32 * 1024 * 1024, read: true, idle: true, background: true }),
    git.run({ cwd: checkout, args: ["rev-list", "--count", "HEAD", "--not", "--remotes"], timeoutMs: 60_000, codes: [0, 128], read: true, idle: true, background: true }),
  ])
  const entries = status.stdout.toString("utf8").split("\0").filter(Boolean)
  const left: Array<MoveLeft & { relative: string }> = []
  for (const entry of entries) {
    const relative = entry.slice(3)
    const path = join(checkout, relative)
    if (namedLikeSecret(relative)) left.push({ path, relative, why: "secret" })
    else if (entry.startsWith("??")) {
      const size = await stat(path).then((each) => each.size, () => 0)
      if (size > DEVICE_CHECKPOINT_FILE_MAX_BYTES) left.push({ path, relative, why: "too-large" })
    }
  }
  return { changed: entries.length, unpushed: ahead.code === 0 ? Number(ahead.stdout.toString("utf8").trim()) || 0 : 0, left }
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
    conversation: sessions[0]!.conversation,
    sessions: sessions.map((row) => ({ session: row.session, generation: row.generation })),
    running: sessions.flatMap((row) => {
      const request = activeRequest(row.conversation)
      return request && UuidSchema.safeParse(request).success && UuidSchema.safeParse(row.conversation).success ? [{ conversation: row.conversation, request }] : []
    }),
    activityAt: Math.max(...sessions.map((row) => Date.parse(row.activityAt) || 0)),
    project: sessions[0]!.project?.folder ?? sessions[0]!.folder!,
  }))
}

/**
 * The Sessions of every Thread this Mac last kept a cloud checkpoint of, read from its file as the host starts: the
 * account may have continued any of them while this Mac was off, whatever stopped it, so none runs here until the
 * account says whose it is (`AwayNotes.hold`).
 */
const KeptSessionsSchema = z.object({ sessions: z.array(z.object({ session: z.string(), generation: z.number().int().nonnegative() })) })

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
