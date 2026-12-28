import { ThreadIdSchema } from "@mako/protocol/ids"
import { createHash, randomUUID } from "node:crypto"
import { chmodSync, lstatSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs"
import { readFile, rm, writeFile } from "node:fs/promises"
import { connect, createServer, type Server, type Socket } from "node:net"
import { tmpdir, userInfo } from "node:os"
import { dirname, join, resolve, sep } from "node:path"
import { z } from "zod"
import {
  AbsolutePathSchema,
  ActivityMarkSchema,
  JournalIdSchema,
  MakoWriteSchema,
  PathMapSchema,
  ReportedCallSchema,
  SessionRefSchema,
  ThreadFileHistorySchema,
  type ActivityMark,
  type MakoWrite,
  type PathMap,
  type ReportedCall,
  type ThreadFileHistory,
} from "@mako/protocol/attribution"
import { acquireHostLock, type HostLock } from "../base/host-lock.js"
import { nodePlatform } from "../base/platform.js"
import { connectFamily, drawFamilyPipe, isPipeFamily, publishFamilyPipe, requireProof, retractFamilyPipe } from "@mako/sessions/private-pipe"
import type { LostVersion } from "../contracts/thread-changes.js"
import { TurnChangesSchema, type TurnChanges } from "../contracts/turn-changes.js"
import type { BackfillResult } from "./backfill.js"
import { JOURNAL_FORMAT, type FileChoice, type MoveRecord } from "./journal-store.js"
import type { CarryResult } from "./thread-history.js"

/*
 * One record of changes per device. Every Mako on this device (the installed
 * app, a dev profile) watches the same checkouts, so one of them, the owner,
 * keeps the journal and runs the watching; the others follow. A follower
 * sends the owner what only it knows (its agents' turns and calls, what they
 * reported, Mako's own writes) and reads the journal straight from the file.
 *
 * - Who owns it: whoever holds the kernel's lock in the journal's folder,
 *   which the kernel drops when the owner exits, however it exits.
 * - On handoff only confirmed open work and writes queued offline reach
 *   the next owner. A lost receipt cannot distinguish a commit from a loss.
 * - The folder identifies the database layout. Owners and followers with
 *   different receipts share only when the owner can report a safe prefix.
 */

// Keep the existing database and lock. Only the socket handshake changes with write receipts.
const WIRE_VERSION = 4

export const SHARED_FORMAT = createHash("sha256").update(`${JOURNAL_FORMAT}\nwire 3`).digest("hex").slice(0, 16)
export const WIRE_FORMAT = `${SHARED_FORMAT}/${WIRE_VERSION}`

/** The device's shared journal folder in a user root (`HostEnvironment.userRoot`). */
export function sharedJournalFolder(userRoot: string): string {
  return join(userRoot, "attribution", SHARED_FORMAT)
}

/** How long `SharedJournal.applied` waits on a connected owner that acknowledges nothing; each acknowledgement starts it over. */
const APPLIED_QUIET_MS = 15_000

/** A socket's path on macOS is at most 104 bytes with the byte that ends it: one longer can't be listened on (`EINVAL`). */
const SOCKET_PATH_MOST = 103

/** The folder for sockets whose path fits nowhere else: this user's own, in the system's shared temporary folder, the shortest path every Mac has. */
const shortSocketFolder = () => join(sep, "tmp", `mako-${userInfo().uid}`)

/**
 * Where the owner listens: a socket beside the lock; where that path is too long, one in the temporary folder; and
 * where that is too long as well (a host started with a temporary folder of its own, under a long one), one in this
 * user's short folder. The second was returned whatever its length, and an owner that couldn't listen there went on
 * without saying more than "followers can't reach this owner", while its own host, which reaches it only by that
 * socket, waited on it for good.
 */
export function ownerAddress(folder: string, platform: NodeJS.Platform = nodePlatform(), temporary = tmpdir()): string {
  const id = createHash("sha256").update(resolve(folder)).digest("hex").slice(0, 24)
  // Windows: the family whose owner publishes a fresh pipe each time it owns (`@mako/sessions/private-pipe`).
  if (platform === "win32") return `\\\\.\\pipe\\mako-attribution-${id}`
  if (platform !== "darwin") return `\0mako-attribution-${id}`
  const path = join(folder, "owner.sock")
  if (Buffer.byteLength(path) <= 100) return path
  const inTemporary = join(temporary, `mako-attribution-${id}.sock`)
  return Buffer.byteLength(inTemporary) <= SOCKET_PATH_MOST ? inTemporary : join(shortSocketFolder(), `${id}.sock`)
}

/**
 * Whether a socket's address may be used: any outside the shared temporary folder's short one, and one inside it
 * only when that folder is this user's alone. Anyone can make a folder there first, and a socket in another's folder
 * would be theirs to answer on. `make` creates it for the owner.
 */
function trustedAddress(address: string, make: boolean): boolean {
  const folder = shortSocketFolder()
  if (dirname(address) !== folder) return true
  if (make) mkdirSync(folder, { recursive: true, mode: 0o700 })
  const found = lstatSync(folder, { throwIfNoEntry: false })
  return found !== undefined && found.isDirectory() && found.uid === userInfo().uid && (found.mode & 0o077) === 0
}

/** Where a follower Thread's session runs, so the owner reads it as that Thread's. */
export const PlacedSessionSchema = z.lazy(() => z.object({ path: AbsolutePathSchema, thread: ThreadIdSchema, session: SessionRefSchema }).strict())
export type PlacedSession = z.infer<typeof PlacedSessionSchema>

export interface SettledOptions {
  rescans?: boolean
  /** With rescans off, wait only for roots intersecting these folders. */
  checkouts?: readonly string[]
}

export type LostTarget = { thread: string } | { path: string }

/** Every write a host makes into the journal, wherever the journal is. */
export interface JournalWrites {
  activity(mark: ActivityMark): void
  reported(call: ReportedCall): void
  makoStart(id: string, write: MakoWrite, at: number): void
  makoEnd(id: string, at: number): void
  makoWrote(write: MakoWrite, startedAt: number, endedAt: number): void
  moved(move: MoveRecord): void
  /** The person picked a file for a spelling in a Thread's answers. */
  chose(choice: FileChoice): void
  /** A turn's changes as counted, kept for "changes made" to sum. */
  counted(summary: TurnChanges, session: string): void
  /** A follower's Threads' sessions; the owner's own are in its catalog. */
  sessions(sessions: readonly PlacedSession[]): void
  track(root: string): Promise<void>
  /** What was heard journaled; false means incomplete. Older owners may omit that reading. `rescans: false` leaves lost-event rescans alone. */
  settled(options?: SettledOptions): Promise<void | boolean>
  readBack(checkout?: string, budgetMs?: number): Promise<BackfillResult | undefined>
  lost(target: LostTarget): Promise<LostVersion[]>
  restore(root: string, entry: number): Promise<{ path: string }>
  /** Take a Thread's file history carried from another journal. */
  carry(history: ThreadFileHistory, map: PathMap): Promise<CarryResult>
}

/** The journal open in this process: its writes, and closing it. */
export interface OwnedJournal {
  writes: JournalWrites
  close(): Promise<void>
}

const MoveRecordSchema = z.lazy(() => z.object({
  at: z.number().int().nonnegative(),
  thread: ThreadIdSchema,
  kind: z.enum(["move", "put-back", "bring"]),
  files: z.number().int().nonnegative(),
  guessed: z.number().int().nonnegative(),
  offered: z.number().int().nonnegative(),
}).strict())
const Instant = z.number().int().nonnegative()
const FileChoiceSchema = z.lazy(() => z.object({ thread: ThreadIdSchema, spelling: z.string().min(1).max(4_096), path: AbsolutePathSchema, at: Instant }).strict())
const WriteId = z.string().min(1).max(100)

const OneWaySchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("activity"), mark: ActivityMarkSchema }),
  z.object({ kind: z.literal("reported"), call: ReportedCallSchema }),
  z.object({ kind: z.literal("mako-start"), id: WriteId, write: MakoWriteSchema, at: Instant }),
  z.object({ kind: z.literal("mako-end"), id: WriteId, at: Instant }),
  z.object({ kind: z.literal("mako-wrote"), write: MakoWriteSchema, startedAt: Instant, endedAt: Instant }),
  z.object({ kind: z.literal("moved"), move: MoveRecordSchema }),
  z.object({ kind: z.literal("chose"), choice: FileChoiceSchema }),
  z.object({ kind: z.literal("counted"), summary: TurnChangesSchema, session: SessionRefSchema }),
  z.object({ kind: z.literal("sessions"), sessions: z.array(PlacedSessionSchema).max(50_000) }),
]))
type OneWay = z.infer<typeof OneWaySchema>

const LostTargetSchema = z.lazy(() => z.union([z.object({ thread: ThreadIdSchema }).strict(), z.object({ path: AbsolutePathSchema }).strict()]))
const RequestSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("track"), root: AbsolutePathSchema }),
  // `rescans` is new: an owner from before it reads every `settled` as a full one, and this one reads a follower's without it so.
  z.object({ kind: z.literal("settled"), rescans: z.boolean().optional(), checkouts: z.array(AbsolutePathSchema).max(100).optional() }),
  z.object({ kind: z.literal("read-back"), checkout: AbsolutePathSchema.optional(), budgetMs: z.number().int().positive().optional() }),
  z.object({ kind: z.literal("lost"), target: LostTargetSchema }),
  z.object({ kind: z.literal("restore"), root: z.string().min(1).max(200), entry: z.number().int().positive() }),
  // A history can be past a message's size, so it waits in a file of the journal's folder.
  z.object({ kind: z.literal("carry"), file: AbsolutePathSchema }),
]))
type Request = z.infer<typeof RequestSchema>

const CarryFileSchema = z.lazy(() => z.object({ history: ThreadFileHistorySchema, map: PathMapSchema }).strict())
const CarryResultSchema = z.lazy(() => z.object({
  thread: ThreadIdSchema,
  taken: z.array(JournalIdSchema),
  left: z.array(z.object({ journal: JournalIdSchema, why: z.enum(["own", "had"]) })),
  choices: z.number().int().nonnegative(),
}))

const BackfillResultSchema = z.lazy(() => z.object({ sessions: z.number(), calls: z.number(), entries: z.number(), lines: z.number(), ms: z.number(), partial: z.boolean() }))
const LostVersionSchema = z.lazy(() => z.object({
  root: z.string(), entry: z.number(), path: z.string(), at: z.number(), size: z.number().optional(), thread: z.string().optional(),
  by: z.enum(["thread", "person", "mako", "unknown"]),
}))
/** A request's answer, by the request's kind. */
const ReplySchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("track") }),
  z.object({ kind: z.literal("settled"), complete: z.boolean().optional() }),
  z.object({ kind: z.literal("read-back"), result: BackfillResultSchema.nullable() }),
  z.object({ kind: z.literal("lost"), versions: z.array(LostVersionSchema) }),
  z.object({ kind: z.literal("restore"), path: z.string() }),
  z.object({ kind: z.literal("carry"), result: CarryResultSchema }),
]))
type Reply = z.infer<typeof ReplySchema>

function answer<K extends Reply["kind"]>(reply: Reply, kind: K): Extract<Reply, { kind: K }> {
  if (!isReply(reply, kind)) throw new Error(`The record of changes answered ${kind} with ${reply.kind}.`)
  return reply
}
const isReply = <K extends Reply["kind"]>(reply: Reply, kind: K): reply is Extract<Reply, { kind: K }> => reply.kind === kind

const HostSchema = z.lazy(() => z.object({ pid: z.number().int().positive(), dataRoot: z.string().min(1), label: z.string().min(1).max(200) }).strict())
export type JournalHost = z.infer<typeof HostSchema>

const ToOwnerSchema = z.lazy(() => z.discriminatedUnion("t", [
  z.object({ t: z.literal("hello"), format: z.string(), host: HostSchema, incomplete: z.boolean().optional() }),
  z.object({ t: z.literal("send"), n: z.number().int().positive(), m: OneWaySchema }),
  z.object({ t: z.literal("call"), id: z.number().int().positive(), m: RequestSchema }),
]))
type ToOwner = z.infer<typeof ToOwnerSchema>

const ToFollowerSchema = z.lazy(() => z.union([
  z.object({ t: z.literal("welcome"), format: z.string(), host: HostSchema, incomplete: z.boolean().optional() }),
  z.object({ t: z.literal("refuse"), format: z.string(), why: z.string() }),
  z.object({ t: z.literal("incomplete") }),
  z.object({ t: z.literal("processed"), n: z.number().int().positive(), rejected: z.array(z.number().int().positive()) }),
  z.object({ t: z.literal("reply"), id: z.number().int().positive(), ok: z.literal(true), value: ReplySchema }),
  z.object({ t: z.literal("reply"), id: z.number().int().positive(), ok: z.literal(false), error: z.string() }),
]))
type ToFollower = z.infer<typeof ToFollowerSchema>
// Only for a previous build following this owner. A current follower never trusts a legacy receipt.
type LegacyReceipt = { t: "ack"; n: number }
type FollowResult = "following" | "lost" | { why: string; legacy?: boolean }

/** Where a host leaves a Thread's history for the owner to carry in, inside the journal's folder. */
const CARRY_FOLDER = "carry"
/** A history left in the folder longer than this outlived the host that left it. */
const CARRIED_STALE_MS = 60 * 60_000
/** A line longer than this is no message of ours: a reported call's text is capped at 2 MB. */
const MAX_LINE = 16 * 1024 * 1024
/** Turns and calls a host keeps open at most, to send to the next owner. */
const MAX_OPEN = 10_000
/** Messages a follower keeps for the owner at most while none answers; past them the oldest go. */
const MAX_UNSENT = 50_000
/** A follower's session counts as running in that follower this long after its last mark. */
const LIVE_MS = 10 * 60_000

/** How long each request waits for an owner, and what it settles for when none answers. */
const PATIENCE = {
  track: { ms: 60_000, retry: true },
  settled: { ms: 15_000, retry: true },
  "read-back": { ms: 60_000, retry: true },
  lost: { ms: 30_000, retry: true },
  // Writes a file: never sent twice.
  restore: { ms: 30_000, retry: false },
  // A second import cannot tell the caller what the first one took.
  carry: { ms: 60_000, retry: false },
} as const satisfies Record<Request["kind"], { ms: number; retry: boolean }>

/** Fast initial recovery, then fewer idle retries: 25ms through 1s, doubling thereafter to 30s. */
export function writerRetryDelay(attempt: number, retryMs = 25, maxRetryMs = 30_000): number {
  let ms = Math.min(retryMs, maxRetryMs)
  for (let i = 0; i < Math.min(attempt, 32) && ms < maxRetryMs; i++) ms = Math.min(maxRetryMs, ms < 1_000 ? Math.min(1_000, ms * 2) : ms * 2)
  return ms
}

export type JournalRole =
  | { kind: "starting" }
  | { kind: "failed"; why: string }
  | { kind: "owner" }
  | { kind: "follower"; owner: JournalHost }
  | { kind: "private"; why: string }

/** A host following this one, as the owner knows it. */
export interface Follower {
  host: JournalHost
  /** Its Threads' sessions, by record path. */
  placed: ReadonlyMap<string, { thread: string; session: string }>
  /** Records of sessions it runs, with when it last said so. */
  live: ReadonlyMap<string, number>
}

export interface SharingStatus {
  role: JournalRole["kind"]
  folder: string
  owner?: JournalHost
  followers: JournalHost[]
  /** Writes waiting for an owner or its receipt. */
  unsent: number
  failure?: string
}

export interface SharedJournalOptions {
  folder: string
  host: JournalHost
  /** Open the shared journal here: this host owns it now. */
  own(): Promise<OwnedJournal>
  /** Another host owns it: read it from the file. Called again after each change of owner. */
  follow(owner: JournalHost): void
  /** Keep a journal of this host's own instead, because sharing can't work (`why`). */
  alone(why: string): Promise<OwnedJournal>
  log(message: string, facts?: Readonly<Record<string, string | number | boolean>>): void
  /** Waits between attempts, and how long a held lock may go unanswered before this host keeps its own. */
  timing?: { retryMs?: number; maxRetryMs?: number; unansweredMs?: number; appliedQuietMs?: number }
  /** For tests: the format this host speaks. */
  format?: string
  /** Start or find a writing owner elsewhere. This client never takes the lock or opens a writer itself. */
  startOwner?(privateReason?: string): Promise<string>
  /** A private writing owner may still serve its own host, on an address other hosts never discover. */
  privateAddress?: string
  /** This journal's host reaches it only through its socket (the writer's worker): an owner that can't listen there fails to open. */
  socketOnly?: boolean
  /** An isolated owner for this host, after its sharing attempt was refused. */
  privateReason?: string
}

type HeldLock = Extract<HostLock, { kind: "held" }>

interface Call {
  id: number
  request: Request
  resolve(reply: Reply): void
  reject(error: Error): void
  timer: ReturnType<typeof setTimeout>
  /** The connection it was last sent on. */
  sentOn?: Socket
}

interface Connection {
  socket: Socket
  host?: JournalHost
  welcomed: boolean
  legacy: boolean
  legacyBlocked?: boolean
  placed: Map<string, { thread: string; session: string }>
  live: Map<string, number>
  /** Each receipt covers the next range. Only the numbers outside rejected succeeded. */
  processed: number
  rejected: number[]
  ackQueued: boolean
}

/** Newline-separated JSON from a socket, one parsed message per line; a line past `MAX_LINE` ends the connection. */
function readLines(socket: Socket, line: (text: string) => void): void {
  let buffered = ""
  socket.setEncoding("utf8")
  socket.on("data", (chunk: string) => {
    buffered += chunk
    let end = buffered.indexOf("\n")
    while (end >= 0) {
      const text = buffered.slice(0, end)
      buffered = buffered.slice(end + 1)
      if (text) line(text)
      end = buffered.indexOf("\n")
    }
    if (buffered.length > MAX_LINE) socket.destroy(new Error("a message past the size limit"))
  })
}

const send = (socket: Socket, message: ToOwner | ToFollower | LegacyReceipt) => {
  if (!socket.destroyed) socket.write(`${JSON.stringify(message)}\n`)
}

const openKey = (mark: ActivityMark) => `${mark.session}\u0000${mark.kind}\u0000${mark.id}`

function tryConnect(address: string): Promise<Socket | null> {
  // Windows: only the pipe the owner published, once it has proved itself; a program holding a name gets no write.
  if (isPipeFamily(address)) return connectFamily(address).then((socket) => socket, () => null)
  if (!trustedAddress(address, false)) return Promise.resolve(null)
  return new Promise((settle) => {
    const socket = connect(address)
    const failed = () => {
      socket.destroy()
      settle(null)
    }
    socket.once("error", failed)
    socket.once("connect", () => {
      socket.off("error", failed)
      settle(socket)
    })
  })
}

/**
 * This host's side of the device's one journal: it owns it, follows the
 * owner, or keeps its own; `writes` reaches the journal whichever it is.
 */
export class SharedJournal {
  private readonly options: SharedJournalOptions
  private readonly format: string
  private address: string
  private current: JournalRole = { kind: "starting" }
  private owned?: OwnedJournal
  private lock?: HeldLock
  private server?: Server
  private readonly connections = new Set<Connection>()
  /** The owner, while following. */
  private link?: Socket
  private following?: Socket
  private recoveryLog?: { why: string; at: number }
  private retrying?: { started: number; finish(): void }
  private earlyRetryAt?: number
  private privateReason?: string
  private sent = 0
  /** A drained queue alone cannot prove a successful prefix, even after a change of owner. */
  private incomplete = false
  private firstFailure?: { n: number; error: Error }
  /** Writes waiting for an owner or its receipt, oldest first. */
  private unsent: { n: number; m: OneWay }[] = []
  /** Turns, calls and background work started and not ended, to tell the next owner. */
  private readonly open = new Map<string, ActivityMark>()
  /** Writes of Mako's own begun and not ended. */
  private readonly writing = new Map<string, OneWay & { kind: "mako-start" }>()
  // Freeze the confirmed starts at disconnect. An end queued offline still needs its start on the next owner.
  private handoff: OneWay[] = []
  private lastSessions?: PlacedSession[]
  private readonly calls = new Map<number, Call>()
  private nextCall = 0
  private electing?: Promise<void>
  private closed = false
  private readonly listeners = new Set<(role: JournalRole) => void>()
  private readonly followerListeners = new Set<() => void>()
  private readonly acknowledgements = new Set<() => void>()

  readonly writes: JournalWrites

  private constructor(options: SharedJournalOptions) {
    this.options = options
    this.format = options.format ?? WIRE_FORMAT
    this.address = ownerAddress(options.folder)
    const oneWay = (message: OneWay) => this.oneWay(message)
    this.writes = {
      activity: (mark) => {
        if (mark.edge === "start") {
          this.open.set(openKey(mark), mark)
          if (this.open.size > MAX_OPEN) this.open.delete(this.open.keys().next().value!)
        } else this.open.delete(openKey(mark))
        oneWay({ kind: "activity", mark })
      },
      reported: (call) => oneWay({ kind: "reported", call }),
      makoStart: (id, write, at) => {
        const message = { kind: "mako-start" as const, id, write, at }
        this.writing.set(id, message)
        oneWay(message)
      },
      makoEnd: (id, at) => {
        this.writing.delete(id)
        oneWay({ kind: "mako-end", id, at })
      },
      makoWrote: (write, startedAt, endedAt) => oneWay({ kind: "mako-wrote", write, startedAt, endedAt }),
      moved: (move) => oneWay({ kind: "moved", move }),
      chose: (choice) => oneWay({ kind: "chose", choice }),
      counted: (summary, session) => oneWay({ kind: "counted", summary, session }),
      sessions: (sessions) => {
        this.lastSessions = [...sessions]
        oneWay({ kind: "sessions", sessions: [...sessions] })
      },
      track: async (root) => {
        answer(await this.request({ kind: "track", root }), "track")
      },
      settled: async (options) => {
        const reply = answer(await this.request({ kind: "settled", ...(options?.rescans === false && { rescans: false }), ...(options?.checkouts && { checkouts: [...options.checkouts] }) }), "settled")
        return this.incomplete ? false : reply.complete
      },
      readBack: async (checkout, budgetMs) => answer(await this.request({ kind: "read-back", checkout, budgetMs }), "read-back").result ?? undefined,
      lost: async (target) => answer(await this.request({ kind: "lost", target }), "lost").versions,
      restore: async (root, entry) => ({ path: answer(await this.request({ kind: "restore", root, entry }), "restore").path }),
      carry: async (history, map) => {
        const folder = join(this.options.folder, CARRY_FOLDER)
        mkdirSync(folder, { recursive: true, mode: 0o700 })
        const file = join(folder, `${randomUUID()}.json`)
        await writeFile(file, JSON.stringify({ history, map }), { mode: 0o600 })
        try {
          return answer(await this.request({ kind: "carry", file }), "carry").result
        } finally {
          await rm(file, { force: true })
        }
      },
    }
  }

  /** Find the owner or become it; resolves once this host owns, follows or keeps its own journal. */
  static async open(options: SharedJournalOptions): Promise<SharedJournal> {
    mkdirSync(options.folder, { recursive: true, mode: 0o700 })
    sweepCarried(join(options.folder, CARRY_FOLDER), Date.now() - CARRIED_STALE_MS)
    const shared = new SharedJournal(options)
    try {
      if (options.privateReason) await shared.keepOwn(options.privateReason)
      else if (options.startOwner) {
        // Return a visible failed client while recovery continues; accepting marks must not depend on startup succeeding.
        let failed!: () => void
        const unavailable = new Promise<void>(resolve => { failed = resolve })
        const off = shared.onRole(role => { if (role.kind === "failed") failed() })
        try { await Promise.race([shared.elect(), unavailable]) }
        finally { off() }
      } else await shared.elect()
      return shared
    } catch (error) {
      const [cleanup] = await Promise.allSettled([shared.close()])
      if (cleanup.status === "rejected") throw new AggregateError([error, cleanup.reason], "The record of changes failed to open and close", { cause: error })
      throw error
    }
  }

  role(): JournalRole {
    return this.current
  }

  onRole(listener: (role: JournalRole) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Explicit person actions only: never journal traffic or automatic polling. */
  retryFromPerson(): void {
    const wait = this.retrying
    const now = performance.now()
    if (this.closed || this.current.kind !== "failed" || !wait || now - wait.started < 1_000) return
    if (this.earlyRetryAt !== undefined && now - this.earlyRetryAt < 30_000) return
    this.earlyRetryAt = now
    wait.finish()
  }

  /** The metadata a writing child sends back to its host; never an acknowledgement of journal writes. */
  onFollowers(listener: () => void): () => void {
    this.followerListeners.add(listener)
    return () => { this.followerListeners.delete(listener) }
  }

  /** The hosts following this one, while it owns the journal. */
  followers(): Follower[] {
    const now = Date.now()
    return [...this.connections].flatMap((connection) => {
      if (!connection.host || !connection.welcomed) return []
      for (const [record, at] of connection.live) if (now - at > LIVE_MS) connection.live.delete(record)
      return [{ host: connection.host, placed: connection.placed, live: connection.live }]
    })
  }

  status(): SharingStatus {
    const role = this.current
    return {
      role: role.kind,
      folder: this.options.folder,
      ...(role.kind === "follower" && { owner: role.owner }),
      followers: this.followers().map((follower) => follower.host),
      unsent: this.unsent.length,
      ...(this.incomplete && { failure: this.firstFailure?.error.message ?? "The shared record of changes is incomplete." }),
      ...(role.kind === "failed" && { failure: role.why }),
    }
  }

  /**
   * The messages already sent have been applied. This does not wait for a root's watch or rescan. It waits on the
   * owner itself: resolved as its acknowledgement reaches what was sent, rejected at once when no owner is connected
   * or the one that was goes, and rejected when a connected owner acknowledges nothing for `APPLIED_QUIET_MS`, each
   * acknowledgement starting that wait over. A host stopping without an owner used to wait a fixed 15 s here for an
   * acknowledgement nobody could send.
   */
  applied(): Promise<void> {
    if (!this.unsent.length) return this.firstFailure ? Promise.reject(this.firstFailure.error) : Promise.resolve()
    if (!this.link) return Promise.reject(new Error("The record of changes has no owner connected to acknowledge this Mako's writes."))
    const through = this.sent
    return new Promise((resolve, reject) => {
      let oldest = this.unsent[0]!.n
      let timer: ReturnType<typeof setTimeout> | undefined
      const finish = (error?: Error) => {
        clearTimeout(timer)
        this.acknowledgements.delete(check)
        if (error) reject(error)
        else resolve()
      }
      const quiet = () => {
        clearTimeout(timer)
        timer = setTimeout(() => finish(new Error("The journal owner did not acknowledge its writes before closing.")), this.options.timing?.appliedQuietMs ?? APPLIED_QUIET_MS)
        timer.unref()
      }
      const check = () => {
        if (this.closed) finish(new Error("The journal closed before acknowledging its writes."))
        else if (!this.unsent.length || this.unsent[0]!.n > through)
          finish(this.firstFailure && this.firstFailure.n <= through ? this.firstFailure.error : undefined)
        else if (!this.link) finish(new Error("The record of changes' owner left before acknowledging this Mako's writes."))
        else if (this.unsent[0]!.n > oldest) {
          oldest = this.unsent[0]!.n
          quiet()
        }
      }
      quiet()
      this.acknowledgements.add(check)
      check()
    })
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.retrying?.finish()
    this.following?.destroy()
    for (const check of this.acknowledgements) check()
    for (const call of this.calls.values()) {
      clearTimeout(call.timer)
      call.reject(new Error("Mako is closing."))
    }
    this.calls.clear()
    this.link?.destroy()
    const server = this.server
    const closing = server && new Promise<void>((done) => server.close(() => done()))
    const owned = this.owned
    this.owned = undefined
    await owned?.close()
    for (const connection of this.connections) connection.socket.destroy()
    await closing
    // The journal is closed before the lock goes, so the next owner never opens it while this one still writes.
    await this.lock?.release()
    if (server && onFileSystem(this.address)) rmSync(this.address, { force: true })
  }

  private setRole(role: JournalRole): void {
    this.current = role
    for (const listener of this.listeners) listener(role)
  }

  private elect(): Promise<void> {
    this.electing ??= (async () => {
      do { await this.electOnce() }
      while (!this.closed && !this.link && !this.owned)
    })().finally(() => {
      this.electing = undefined
    })
    return this.electing
  }

  private async electOnce(): Promise<void> {
    if (this.options.startOwner) return this.electWriter(this.options.startOwner)
    const retry = this.options.timing?.retryMs ?? 25
    const maxRetry = this.options.timing?.maxRetryMs ?? 1_000
    const unanswered = this.options.timing?.unansweredMs ?? 30_000
    const began = Date.now()
    for (let attempt = 0; !this.closed; attempt++) {
      const socket = await tryConnect(this.address)
      if (socket) {
        const outcome = await this.follow(socket)
        if (outcome === "following" || this.closed) return
        if (outcome !== "lost" && outcome.legacy) throw new Error(outcome.why)
        if (outcome !== "lost") return this.keepOwn(outcome.why)
        continue
      }
      const lock = await acquireHostLock(this.options.folder, { purpose: "owner" }).catch((error: Error) => error)
      if (lock instanceof Error) return this.keepOwn(`the lock couldn't be taken: ${lock.message}`)
      if (lock.kind === "held") {
        // Closed while the lock was being taken: nothing is opened under it.
        if (this.closed) return lock.release()
        return this.own(lock)
      }
      if (Date.now() - began > unanswered) return this.keepOwn(`another Mako (pid ${lock.holder ?? "unknown"}) holds it but doesn't answer`)
      await new Promise((done) => setTimeout(done, Math.min(maxRetry, retry * 2 ** Math.min(attempt, 6))))
    }
  }

  /** An off-thread owner may fail repeatedly; keep the same numbered outbox through every bounded attempt. */
  private async electWriter(start: NonNullable<SharedJournalOptions["startOwner"]>): Promise<void> {
    const retry = this.options.timing?.retryMs ?? 25
    const maxRetry = this.options.timing?.maxRetryMs ?? 30_000
    let legacy = false
    for (let attempt = 0; !this.closed; attempt++) {
      try {
        // The first connection can follow an existing host without starting a local worker.
        let socket = (attempt === 0 || legacy) && !this.privateReason ? await tryConnect(this.address) : null
        if (!socket) {
          this.address = await start(this.privateReason)
          if (this.closed) return
          socket = await tryConnect(this.address)
        }
        if (this.closed) { socket?.destroy(); return }
        if (!socket) throw new Error("The record of changes' writing owner is not reachable.")
        const outcome = await this.follow(socket)
        if (outcome === "following" || this.closed) return
        // A private fork would hide these writes on the next shared open. Keep them offline until
        // the old owner leaves. No write was submitted on a refused connection.
        legacy = outcome !== "lost" && Boolean(outcome.legacy)
        if (legacy) throw new Error("The journal is waiting for an older writing owner to close.")
        if (outcome !== "lost" && !this.privateReason) {
          this.privateReason = outcome.why
          continue
        }
        throw new Error(outcome === "lost" ? "The record of changes' writing owner did not answer." : outcome.why)
      } catch (error) {
        if (this.closed) return
        const why = error instanceof Error ? error.message : String(error)
        this.setRole({ kind: "failed", why })
        const now = Date.now()
        if (!this.recoveryLog || this.recoveryLog.why !== why || now - this.recoveryLog.at >= 60_000) {
          this.options.log("the record of changes is unavailable; retrying its writing owner", { error: why })
          this.recoveryLog = { why, at: now }
        }
      }
      await new Promise<void>(resolve => {
        const done = () => { clearTimeout(timer); this.retrying = undefined; resolve() }
        const timer = setTimeout(done, writerRetryDelay(attempt, retry, maxRetry))
        this.retrying = { started: performance.now(), finish: done }
      })
    }
  }

  // The owner's side.

  private async own(lock: HeldLock): Promise<void> {
    this.lock = lock
    this.link = undefined
    // Listening first: followers wait for the welcome while the journal opens, rather than race for the lock.
    const deaf = await Promise.resolve().then(() => this.listen()).then(() => undefined, (error: Error) => error)
    if (deaf && this.options.socketOnly) {
      // Nothing could reach this owner, its own host included: it gives the journal up and says why, so the host that
      // started it hears the cause instead of finding nobody at the address.
      this.server = undefined
      this.lock = undefined
      await lock.release()
      throw new Error(`The record of changes' owner can't listen at ${this.address}: ${deaf.message}`)
    }
    if (deaf) this.options.log("followers can't reach this owner", { error: deaf.message })
    const owned = await this.options.own()
    if (this.closed) {
      // `close` ran while the journal opened and found neither it nor, perhaps, this socket and lock: they end here,
      // or the socket keeps the process alive and the lock keeps the journal from the next owner.
      await owned.close()
      const server = this.server
      this.server = undefined
      if (server?.listening) await new Promise<void>((done) => server.close(() => done()))
      if (server && onFileSystem(this.address)) rmSync(this.address, { force: true })
      if (this.lock === lock) this.lock = undefined
      await lock.release()
      return
    }
    this.owned = owned
    // The open work comes first, then messages queued without a connection.
    this.replay((message) => this.applyLocal(owned.writes, message))
    this.setRole({ kind: "owner" })
    this.options.log("owns the record of changes", { folder: this.options.folder })
    for (const connection of this.connections) if (connection.host && !connection.welcomed) this.welcome(connection)
    for (const call of this.calls.values()) this.run(call)
  }

  private listen(): Promise<void> {
    if (!trustedAddress(this.address, true)) return Promise.reject(new Error(`${dirname(this.address)} isn't this user's own folder, so no socket is made in it.`))
    if (onFileSystem(this.address)) rmSync(this.address, { force: true })
    const server = createServer((socket) => this.accept(socket))
    this.server = server
    const drawn = isPipeFamily(this.address) ? drawFamilyPipe(this.address) : undefined
    if (drawn) {
      const family = this.address
      requireProof(server, () => drawn.proof)
      server.once("close", () => retractFamilyPipe(family, drawn))
    }
    return new Promise((done, fail) => {
      server.once("error", fail)
      server.listen(drawn?.pipe ?? this.address, () => {
        server.off("error", fail)
        if (drawn) publishFamilyPipe(this.address, drawn)
        server.on("error", (error) => this.options.log("the owner's socket failed", { error: error.message }))
        if (onFileSystem(this.address)) chmodSync(this.address, 0o600)
        done()
      })
    })
  }

  private accept(socket: Socket): void {
    const connection: Connection = { socket, welcomed: false, legacy: false, placed: new Map(), live: new Map(), processed: 0, rejected: [], ackQueued: false }
    this.connections.add(connection)
    socket.on("error", () => undefined)
    socket.on("close", () => {
      this.connections.delete(connection)
      for (const listener of this.followerListeners) listener()
      if (connection.host) this.options.log("a follower left", { pid: connection.host.pid, label: connection.host.label })
    })
    readLines(socket, (text) => {
      const parsed = parseLine(ToOwnerSchema, text)
      if (!parsed.success) {
        this.options.log("a follower sent what isn't a message; dropping it", { error: parsed.error.issues[0]?.message ?? "" })
        socket.destroy()
        return
      }
      this.received(connection, parsed.data)
    })
  }

  private received(connection: Connection, message: ToOwner): void {
    if (message.t === "hello") {
      if (connection.host) {
        connection.socket.destroy()
        return
      }
      connection.legacy = this.format === WIRE_FORMAT && message.format === SHARED_FORMAT
      if (!connection.legacy && message.format !== this.format) {
        send(connection.socket, { t: "refuse", format: this.format, why: `it reads the journal as ${message.format}, this owner as ${this.format}` })
        connection.socket.end()
        return
      }
      if (message.incomplete) this.markIncomplete()
      connection.host = message.host
      for (const listener of this.followerListeners) listener()
      if (this.owned) this.welcome(connection)
      return
    }
    // A follower writes only once welcomed, so its messages reach an open journal.
    const owned = this.owned
    if (!connection.welcomed || !owned) return
    if (message.t === "send") {
      if (connection.legacyBlocked || message.n <= connection.processed) return
      if (message.m.kind === "sessions") connection.placed = new Map(message.m.sessions.map((session) => [session.path, { thread: session.thread, session: session.session }]))
      else if (!this.apply(owned.writes, message.m)) {
        if (connection.legacy) {
          // An older follower can resend its whole unacknowledged suffix. Stop before accepting
          // any later writes whose success we could never safely acknowledge.
          this.receipt(connection)
          connection.legacyBlocked = true
          return
        }
        connection.rejected.push(message.n)
      } else if (message.m.kind === "activity" && message.m.mark.record) connection.live.set(message.m.mark.record, Date.now())
      if (message.m.kind === "sessions" || message.m.kind === "activity") for (const listener of this.followerListeners) listener()
      connection.processed = message.n
      if (!connection.ackQueued) {
        connection.ackQueued = true
        setImmediate(() => this.receipt(connection))
      }
      return
    }
    // A settled read must see the outcome of every preceding write before it gets its answer.
    if (message.m.kind === "settled") this.receipt(connection)
    const id = message.id
    this.perform(owned.writes, message.m).then(
      (value) => send(connection.socket, { t: "reply", id, ok: true, value }),
      (error: Error) => send(connection.socket, { t: "reply", id, ok: false, error: error.message }),
    )
  }

  private receipt(connection: Connection): void {
    if (!connection.ackQueued) return
    connection.ackQueued = false
    if (connection.legacy) send(connection.socket, { t: "ack", n: connection.processed })
    else send(connection.socket, { t: "processed", n: connection.processed, rejected: connection.rejected })
    connection.rejected = []
  }

  // A receipt belongs to its sender. Missing evidence affects every reader of this owner.
  private markIncomplete(): void {
    if (this.incomplete) return
    this.incomplete = true
    for (const peer of this.connections) if (peer.welcomed && !peer.legacy) send(peer.socket, { t: "incomplete" })
  }

  private welcome(connection: Connection): void {
    connection.welcomed = true
    send(connection.socket, { t: "welcome", format: connection.legacy ? SHARED_FORMAT : this.format, host: this.options.host, incomplete: this.incomplete })
    this.options.log("a follower joined", { pid: connection.host!.pid, label: connection.host!.label })
  }

  /** Success means the synchronous handler returned. Some messages only update memory. */
  private apply(writes: JournalWrites, message: OneWay): boolean {
    try {
      this.applyOne(writes, message)
      return true
    } catch (error) {
      this.markIncomplete()
      this.options.log("the record of changes refused a message", { kind: message.kind, error: error instanceof Error ? error.message : String(error) })
      return false
    }
  }

  private applyOne(writes: JournalWrites, message: OneWay): void {
    switch (message.kind) {
      case "activity": return writes.activity(message.mark)
      case "reported": return writes.reported(message.call)
      case "mako-start": return writes.makoStart(message.id, message.write, message.at)
      case "mako-end": return writes.makoEnd(message.id, message.at)
      case "mako-wrote": return writes.makoWrote(message.write, message.startedAt, message.endedAt)
      case "moved": return writes.moved(message.move)
      case "chose": return writes.chose(message.choice)
      case "counted": return writes.counted(message.summary, message.session)
      case "sessions": return writes.sessions(message.sessions)
    }
  }

  private async perform(writes: JournalWrites, request: Request): Promise<Reply> {
    switch (request.kind) {
      case "track":
        await writes.track(request.root)
        return { kind: "track" }
      case "settled":
        return { kind: "settled", complete: (await writes.settled({ rescans: request.rescans, checkouts: request.checkouts })) !== false && !this.incomplete }
      case "read-back": return { kind: "read-back", result: (await writes.readBack(request.checkout, request.budgetMs)) ?? null }
      case "lost": return { kind: "lost", versions: await writes.lost(request.target) }
      case "restore": return { kind: "restore", path: (await writes.restore(request.root, request.entry)).path }
      case "carry": {
        // Only a file a host of this journal put in its folder: the request names a path, and nothing else is read.
        if (dirname(resolve(request.file)) !== resolve(this.options.folder, CARRY_FOLDER)) throw new Error("A carried history is read only from the record of changes' own folder.")
        const carried = CarryFileSchema.parse(JSON.parse(await readFile(request.file, "utf8")))
        return { kind: "carry", result: await writes.carry(carried.history, carried.map) }
      }
    }
  }

  // The follower's side.

  private follow(socket: Socket): Promise<FollowResult> {
    // A connection made while this journal closed is nobody's to close later: it ends here, or it keeps the process alive.
    if (this.closed) {
      socket.destroy()
      return Promise.resolve("lost")
    }
    this.following = socket
    return new Promise((settle) => {
      const finish = (outcome: FollowResult) => {
        clearTimeout(timer)
        if (this.following === socket) this.following = undefined
        settle(outcome)
      }
      const timer = setTimeout(() => { socket.destroy(); finish("lost") }, this.options.timing?.unansweredMs ?? 30_000)
      timer.unref()
      let welcomed = false
      socket.on("error", () => undefined)
      socket.on("close", () => {
        if (!welcomed) return finish("lost")
        if (this.link !== socket) return
        this.link = undefined
        // While connected every queued item went to this socket. It may have committed before the socket
        // closed. Keep the uncertainty visible and never send it again, including through the open-start maps.
        const pending = this.unsent
        this.unsent = []
        for (const { n, m } of pending) this.failed(n, m, "uncertain")
        for (const check of this.acknowledgements) check()
        if (this.closed) return
        this.handoff = [...this.open.values()].map(mark => ({ kind: "activity", mark }))
        for (const write of this.writing.values()) this.handoff.push(write)
        this.setRole({ kind: "starting" })
        this.options.log("the owner of the record of changes left; finding the next", { uncertain: pending.length })
        void this.elect().catch((error: Error) => this.options.log("the record of changes' writing owner could not be found", { error: error.message }))
      })
      readLines(socket, (text) => {
        const parsed = parseLine(ToFollowerSchema, text)
        if (!parsed.success) {
          this.options.log("the owner sent what isn't a message; leaving it", { error: parsed.error.issues[0]?.message ?? "" })
          socket.destroy()
          return
        }
        const message = parsed.data
        if (message.t === "refuse") {
          welcomed = true
          socket.destroy()
          finish({ why: `the owner refused this Mako: ${message.why}`, legacy: message.format === SHARED_FORMAT && this.format === WIRE_FORMAT })
        } else if (message.t === "welcome") {
          if (welcomed || message.format !== this.format) {
            socket.destroy()
            if (!welcomed) finish({ why: "the journal owner uses a different message format" })
            return
          }
          welcomed = true
          try {
            this.options.follow(message.host)
          } catch (error) {
            socket.destroy()
            finish({ why: `the shared journal couldn't be read: ${error instanceof Error ? error.message : String(error)}` })
            return
          }
          if (message.incomplete) this.markIncomplete()
          this.link = socket
          this.recoveryLog = undefined
          this.replay((oneWay) => this.transmit(socket, oneWay))
          this.setRole({ kind: "follower", owner: message.host })
          this.options.log("follows the owner of the record of changes", { pid: message.host.pid, label: message.host.label })
          for (const call of this.calls.values()) this.run(call)
          finish("following")
        } else if (message.t === "incomplete") {
          this.markIncomplete()
        } else if (message.t === "processed") {
          if (this.link !== socket || message.n > this.sent) {
            socket.destroy()
            return
          }
          const rejected = message.rejected.length ? new Set(message.rejected) : undefined
          let count = 0
          while (count < this.unsent.length && this.unsent[count]!.n <= message.n) {
            const item = this.unsent[count++]!
            if (rejected?.has(item.n)) this.failed(item.n, item.m, "rejected")
          }
          this.unsent.splice(0, count)
          for (const check of this.acknowledgements) check()
        } else this.replied(message)
      })
      send(socket, { t: "hello", format: this.format, host: this.options.host, incomplete: this.incomplete })
    })
  }

  /** A failed start must not come back as open work at handoff. */
  private failed(n: number, message: OneWay, outcome: "rejected" | "uncertain"): void {
    if (message.kind === "activity" && this.open.get(openKey(message.mark)) === message.mark) this.open.delete(openKey(message.mark))
    if (message.kind === "mako-start" && this.writing.get(message.id) === message) this.writing.delete(message.id)
    this.markIncomplete()
    if (this.firstFailure && n >= this.firstFailure.n) return
    const error = new Error(`Journal write ${n} (${message.kind}) was ${outcome}.`)
    this.firstFailure = { n, error }
    this.options.log(error.message)
  }

  private applyLocal(writes: JournalWrites, message: OneWay): void {
    const n = ++this.sent
    if (!this.apply(writes, message)) this.failed(n, message, "rejected")
  }

  private replay(deliver: (message: OneWay) => void): void {
    const starts = this.handoff
    const backlog = this.unsent
    this.handoff = []
    this.unsent = []
    if (this.lastSessions) deliver({ kind: "sessions", sessions: this.lastSessions })
    for (const start of starts) deliver(start)
    for (const { m } of backlog) if (m.kind !== "sessions") deliver(m)
  }

  private transmit(socket: Socket | undefined, message: OneWay): void {
    // A malformed message would cost the whole connection its outstanding receipts.
    const checked = OneWaySchema.safeParse(message)
    if (!checked.success) {
      this.failed(++this.sent, message, "rejected")
      this.options.log("a write isn't one the owner would take; dropping it", { kind: message.kind, error: checked.error.issues[0]?.message ?? "" })
      return
    }
    this.unsent.push({ n: ++this.sent, m: message })
    if (this.unsent.length > MAX_UNSENT) {
      const dropped = this.unsent.shift()!
      this.failed(dropped.n, dropped.m, socket ? "uncertain" : "rejected")
      this.options.log("no owner took the record of changes for a long while; the oldest unsent messages went", { kept: MAX_UNSENT })
    }
    if (socket) send(socket, { t: "send", n: this.sent, m: message })
  }

  private oneWay(message: OneWay): void {
    if (this.current.kind === "owner" || this.current.kind === "private") {
      if (this.owned) this.applyLocal(this.owned.writes, message)
      return
    }
    this.transmit(this.link, message)
  }

  private request(request: Request): Promise<Reply> {
    const patience = PATIENCE[request.kind]
    return new Promise((resolveCall, rejectCall) => {
      const id = ++this.nextCall
      const timer = setTimeout(() => {
        this.calls.delete(id)
        if (request.kind === "settled") {
          // The owner says what it waited on itself ("settled slowly"); this side says what it asked, and of whom.
          this.options.log("the record of changes didn't answer in time; going on with what it holds", {
            waitedMs: patience.ms, checkouts: request.checkouts?.length ?? "all", rescans: request.rescans !== false, owner: this.current.kind === "follower" ? this.current.owner.pid : this.current.kind,
          })
          resolveCall({ kind: "settled", complete: false })
        } else rejectCall(new Error("Mako's record of changes didn't answer in time. Try again in a moment."))
      }, patience.ms)
      timer.unref?.()
      const call: Call = { id, request, timer, resolve: resolveCall, reject: rejectCall }
      this.calls.set(id, call)
      if (request.kind === "restore" || request.kind === "lost") this.retryFromPerson()
      this.run(call)
    })
  }

  /** Send or perform a request as this host's role allows now; one in flight on a link that went is sent again only if that's safe. */
  private run(call: Call): void {
    const done = (outcome: () => void) => {
      if (!this.calls.delete(call.id)) return
      clearTimeout(call.timer)
      outcome()
    }
    if (call.sentOn && call.sentOn === this.link) return
    if (call.sentOn && !PATIENCE[call.request.kind].retry)
      return done(() => call.reject(new Error(call.request.kind === "carry"
        ? "The journal changed hands while importing file history. The result is uncertain."
        : "Mako's record of changes changed hands while this ran. Check the file, then try again.")))
    if (this.owned && (this.current.kind === "owner" || this.current.kind === "private")) {
      this.perform(this.owned.writes, call.request).then((reply) => done(() => call.resolve(reply)), (error: Error) => done(() => call.reject(error)))
      return
    }
    if (!this.link) return
    const checked = RequestSchema.safeParse(call.request)
    if (!checked.success) return done(() => call.reject(new Error(`Not a request the record of changes takes: ${checked.error.issues[0]?.message ?? ""}`)))
    call.sentOn = this.link
    send(this.link, { t: "call", id: call.id, m: call.request })
  }

  private replied(message: Extract<ToFollower, { t: "reply" }>): void {
    const call = this.calls.get(message.id)
    if (!call) return
    this.calls.delete(message.id)
    clearTimeout(call.timer)
    if (message.ok) call.resolve(message.value)
    else call.reject(new Error(message.error))
  }

  private async keepOwn(why: string): Promise<void> {
    this.link = undefined
    if (this.options.startOwner) {
      this.address = await this.options.startOwner(why)
      const socket = await tryConnect(this.address)
      if (!socket || (await this.follow(socket)) !== "following") throw new Error("The private record of changes' writing owner did not answer.")
      return
    }
    this.options.log("keeps a record of changes of its own", { why })
    const owned = await this.options.alone(why)
    if (this.closed) {
      await owned.close()
      return
    }
    this.owned = owned
    if (this.options.privateAddress) {
      this.address = this.options.privateAddress
      await this.listen()
    }
    this.replay((message) => this.applyLocal(owned.writes, message))
    this.setRole({ kind: "private", why })
    for (const call of this.calls.values()) this.run(call)
  }
}

/** Remove the histories hosts left behind before `before`: one that stopped between leaving a file and taking it back. */
function sweepCarried(folder: string, before: number): void {
  let names: string[]
  try {
    names = readdirSync(folder)
  } catch {
    return
  }
  for (const name of names) {
    const file = join(folder, name)
    if ((statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? before) < before) rmSync(file, { force: true })
  }
}

const onFileSystem = (address: string) => !address.startsWith("\0") && !address.startsWith("\\\\.\\pipe\\")

/** A line as one of `schema`'s messages; a line that isn't JSON fails like any other. */
function parseLine<T>(schema: z.ZodType<T>, text: string): z.ZodSafeParseResult<T> {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    json = undefined
  }
  return schema.safeParse(json)
}

