import { HostFailureError } from "../contracts/provider-failure.js"
import { processIdentityMatches, START_READING_TOLERANCE_MS } from "../base/process-liveness.js"
import { existsSync, mkdirSync } from "node:fs"
import { dirname, join } from "node:path"
import { makoUserRoot } from "@mako/sessions/mako-root"
import { DatabaseSync, type StatementSync } from "node:sqlite"
import { z } from "zod"
import type { ThreadRef } from "@mako/sessions"
import { ReadOnlyConnection, ReadOnlyStoreError } from "@mako/sessions/read-only-sqlite"
import {
  declareStoreFormat,
  inspectStoreFormat,
  NewerStoreError,
  NewerStoreReadOnlyError,
  readStoreFormat,
  storeAccess,
  writeStoreFormat,
  type SharedWrites,
  type StoreFormat,
  type StoreStanding,
} from "@mako/sessions/store-format"
import {
  SessionSettingsSchema,
  type SessionSettings,
} from "@mako/sessions/settings"
import { heldReason } from "../contracts/session-hold.js"
import { hostWarn } from "../base/host-log.js"
import type { HostJobs, JobDemand } from "../base/host-jobs.js"
import { enableSharedWal } from "../base/sqlite-wal.js"
import { localWords } from "@mako/protocol/computer-words"

/**
 * What Mako knows about a native session that its provider's store does not
 * record, kept once per user so every Mako host on this Mac reads the same
 * facts.
 *
 * A live session reports its model, options and access mode to the host that
 * runs it, and that host journals them under its own data root. The installed
 * app and a development host each have such a root while both catalogue the
 * same provider stores, so a thread started in one read "Model not recorded"
 * with no access level in the other; Cursor's ACP store writes neither fact,
 * so its rows read that way after any restart that lost the journal too. The
 * same two hosts could each open a `cursor-agent` on one `store.db`, because
 * nothing outside a host knew the session was already live.
 *
 * This ledger is the one place both facts live: the settings and access mode
 * last observed for each (provider, native session), and which host currently
 * holds the session live. Every provider is treated the same way; the store's
 * own record still wins whenever it names a model, and the ledger fills what
 * the store left out (`rememberedSettings`).
 *
 * Holds name a process generation. A missed heartbeat never authorizes a
 * second writer: a live host may be suspended. Dead processes release immediately;
 * stale generations are checked asynchronously against the OS. Writers serialize
 * through SQLite's write lock, so two hosts racing
 * to open one session see one winner.
 */
const MemoryRowSchema = z.lazy(() => z.object({
  settings: z.string().nullable(),
  mode_id: z.string().nullable(),
  updated_at: z.number(),
}))
const HoldRowSchema = z.object({
  host_pid: z.number().int(),
  host_started_at: z.number(),
  host_label: z.string(),
  conversation_id: z.string(),
  since: z.number(),
  heartbeat_at: z.number(),
})
const StaleHoldsSchema = z.lazy(() => z.array(HoldRowSchema.extend({ provider: z.string(), native_id: z.string() })))
const ConversationEndpointSchema = z.lazy(() => z.object({ conversationId: z.string(), socket: z.string() }))

interface SessionMemoryEntry {
  settings?: SessionSettings
  modeId?: string
  updatedAt: number
}

interface SessionHold {
  hostLabel: string
  hostPid: number
  conversationId: string
  since: number
}

export interface ConversationEndpoint {
  conversationId: string
  socket: string
}

export interface ConversationRoute extends ConversationEndpoint {
  provider: string
  nativeId: string
}

const RouteSchema = z.lazy(() => z.object({
  conversationId: z.string(), provider: z.string(), nativeId: z.string(), socket: z.string(),
}))

const RuntimeLaunchSchema = z.lazy(() => z.object({
  dataRoot: z.string(), executable: z.string(), args: z.array(z.string()), cwd: z.string(), profile: z.string(),
  /**
   * This host's `LiveAssets` restarts a file's times when a prompt reuses it
   * by its hash, which the attachments' sweep relies on to sweep the
   * profile's folder while the host runs. Builds before it write no such
   * field, and their profile's folder waits (`attachment-readers.ts`).
   */
  liveAssetsTouch: z.literal(true).optional(),
}))
export type RuntimeLaunch = z.infer<typeof RuntimeLaunchSchema>

export interface SessionMemoryHost {
  pid: number
  startedAt: number
  socket?: string
  launch?: RuntimeLaunch
  /** How another host names this one in a refusal: "the installed Mako app". */
  label: string
}

interface SessionMemoryOptions {
  now?: () => number
  /** The host's own ledger: another host's commits are looked for once in a turn of the loop (`owns`). */
  versionPerTurn?: boolean
  alive?: (pid: number) => boolean
  /** Whether a host's runtime socket is there to connect to, without connecting. */
  listening?: (socket: string) => boolean
  identityCurrent?: (pid: number, startedAt: number, signal: AbortSignal) => Promise<boolean>
  /**
   * Only read the ledger other hosts keep: nothing is created or migrated,
   * this host registers no runtime and keeps no heartbeat, stale holds stay
   * for their owners to clear, and every write throws `ReadOnlyStoreError`.
   */
  readOnly?: boolean
  /** How this build stamps a format it raises (`storeWriter`), so an older build can name it. */
  writer?: string
  /** The format this build writes; the constants unless a test plays a newer build. */
  format?: { writableBy: number; readableBy: number }
}

/**
 * The ledger's format (`store_meta`, `@mako/sessions/store-format`): the
 * format a build must know to write it, and the oldest that can read it.
 * Additive changes are `session_memory_migrations` rows and raise neither.
 */
export const SESSION_MEMORY_SCHEMA = 1
export const SESSION_MEMORY_READS = 1
/**
 * What every later format of the ledger keeps for older builds: `holds` as
 * it is, and a host's refresh (`heartbeat_at`) and release of its own hold
 * rows. A session an older host already runs stays held while it runs,
 * whatever a newer Mako changed meanwhile; a build that raises the format
 * passes this to `guardStoreWrites`.
 */
export const SESSION_MEMORY_SHARED: SharedWrites = { update: { holds: ["heartbeat_at"] }, delete: ["holds"] }

export const HOLD_STALE_MS = 3 * 60_000
/** How long no build may write `conversation_routes` before a current one retires it. */
export const LEGACY_ROUTES_RETIRE_MS = 14 * 24 * 60 * 60_000
export const LEGACY_ROUTES_RETIRED = localWords("This copy of Mako is older than the conversation ledger on this Mac. Update Mako to keep working in conversations.")
const HOLD_HEARTBEAT_MS = 30_000
const ANNOTATION_CACHE_MS = 2_000
/** How long `hostDataRoots` trusts what it found on disk: a pass that retires Threads asks it of every conversation. */
const ROOTS_LOOK_MS = 30_000

/** Why a host that only reads a newer Mako's ledger doesn't continue a session it would have to hold. */
function declinedHold(format: StoreFormat): NewerStoreReadOnlyError {
  return new NewerStoreReadOnlyError("how Mako keeps track of sessions", format, "can show this session but can't resume it")
}

export class SessionHeldError extends HostFailureError {
  readonly hold: SessionHold
  constructor(hold: SessionHold) {
    super("resume-failed", heldReason(hold.hostLabel))
    this.name = "SessionHeldError"
    this.hold = hold
  }
}

/** What a session reported and a journal or ledger keeps: each fact is optional and independent. */
export interface SessionFacts {
  settings?: SessionSettings
  modeId?: string
}

/** The ledger in a user root (`HostEnvironment.userRoot`): the person's `~/.mako` unless a host hands its own. */
export function sessionMemoryPath(userRoot = makoUserRoot()): string {
  return join(userRoot, "session-memory.sqlite")
}

function parseSettings(text: string): SessionSettings | null {
  try {
    const parsed = SessionSettingsSchema.safeParse(JSON.parse(text))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return !(error instanceof Error && "code" in error && error.code === "ESRCH")
  }
}

const DataVersionSchema = z.lazy(() => z.object({ data_version: z.number() }))
const LegacyRoutesSchema = z.lazy(() => z.object({ watched_since: z.number(), last_write: z.number().nullable(), retired_at: z.number().nullable() }))

/** What an older build's write to `conversation_routes` becomes, and when it came. */
const LEGACY_ROUTE_FORWARDING = (["INSERT", "UPDATE"] as const).map((event) => `
  CREATE TRIGGER conversation_route_${event.toLowerCase()} AFTER ${event} ON conversation_routes BEGIN
    INSERT INTO conversation_bindings VALUES (NEW.provider, NEW.native_id, NEW.conversation_id, CASE WHEN NEW.updated_at = 0 THEN CAST(unixepoch('subsec') * 1000 AS INTEGER) ELSE NEW.updated_at END)
      ON CONFLICT(provider,native_id,conversation_id) DO UPDATE SET updated_at=excluded.updated_at;
    INSERT INTO conversation_journals VALUES (NEW.conversation_id, NEW.socket)
      ON CONFLICT(conversation_id) DO UPDATE SET socket=excluded.socket;
    UPDATE legacy_routes SET last_write = CAST(unixepoch('subsec') * 1000 AS INTEGER);
  END;`).join("\n")

export class SessionMemory {
  readonly path: string
  /** Null when the ledger is only read. */
  private readonly writable: DatabaseSync | null
  private readonly reader: ReadOnlyConnection | null
  private readonly host: SessionMemoryHost
  private readonly now: () => number
  private readonly alive: (pid: number) => boolean
  private readonly listening: (socket: string) => boolean
  private readonly identityCurrent: NonNullable<SessionMemoryOptions["identityCurrent"]>
  private readonly lifecycle = new AbortController()
  private verifying = false
  private holdCheckOffset = 0
  private holdRead: { db: DatabaseSync; statement: StatementSync } | undefined
  /** What `owns` last answered of each session and conversation, and what those answers were read at. */
  private readonly ownsSeen = new Map<string, Map<string, boolean>>()
  private ownsAt: { db: DatabaseSync; version: number; epoch: number } | undefined
  private versionRead: { db: DatabaseSync; statement: StatementSync } | undefined
  /** The ledger's hosts' data roots (`hostDataRoots`): those listed at `version`, and those of them on disk at `at`. */
  private rootsRead: { db: DatabaseSync; version: number; at: number; listed: string[]; present: string[] } | undefined
  /**
   * Moves at each write this host makes to every one of its `holds` at once: its own commits don't move its
   * connection's `data_version`. A write to one session's hold drops that session's answers alone (`holdMoved`).
   */
  private holdsEpoch = 0
  /** Whether another host's commits are looked for once in a turn of the loop, not at every asking (`owns`). */
  private readonly versionPerTurn: boolean
  private versionLooked = false
  private stopHeartbeat: (() => void) | null = null
  /** On while this host holds a session: the heartbeat runs only then (`startHeartbeat`). */
  private holding: JobDemand | undefined
  private readonly annotations = new Map<string, { at: number; entry: SessionMemoryEntry | null; hold: SessionHold | null; elsewhere: boolean }>()
  /**
   * The ledger's own numbers. In a newer Mako's format this host reads what
   * sessions ran under and who holds them, and writes nothing: what it would
   * remember stays in its journals, which every host offers the ledger at
   * start (`backfill`), and continuing a session it would have to hold is
   * declined with the reason.
   */
  private format: StoreFormat | undefined
  /** `PRAGMA data_version` when the format was last read: another host's commit changes it, and a newer Mako may have raised the format with it. */
  private formatVersion = -1
  /** The format this build writes (`SESSION_MEMORY_SCHEMA`, `SESSION_MEMORY_READS`). */
  private readonly build: { writableBy: number; readableBy: number }

  constructor(path: string, host: SessionMemoryHost, options: SessionMemoryOptions = {}) {
    this.path = path
    this.host = host
    this.now = options.now ?? Date.now
    this.alive = options.alive ?? processAlive
    this.listening = options.listening ?? existsSync
    this.identityCurrent = options.identityCurrent ?? ((pid, startedAt, signal) => processIdentityMatches({ pid, startedAt, signal, toleranceMs: START_READING_TOLERANCE_MS }))
    this.build = options.format ?? { writableBy: SESSION_MEMORY_SCHEMA, readableBy: SESSION_MEMORY_READS }
    this.versionPerTurn = options.versionPerTurn ?? false
    // Read before anything is created, so a newer Mako's layout gets none of this build's tables.
    const found = inspectStoreFormat(path, "store_meta")
    const access = storeAccess(found, this.build.writableBy)
    if (found && access === "refused") throw new NewerStoreError("Mako's session ledger", found, this.build.writableBy)
    this.format = found
    if (options.readOnly || access === "read") {
      this.writable = null
      this.reader = new ReadOnlyConnection(path, { timeout: 1000 })
      try {
        if (!this.reader.database.prepare("SELECT version FROM session_memory_migrations WHERE version = 2").get())
          throw new Error("Mako's session ledger predates this build; it is read once a current host has opened it")
      } catch (error) {
        this.reader.close()
        throw error
      }
      return
    }
    this.reader = null
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    this.writable = new DatabaseSync(path)
    try {
      declareStoreFormat(this.db, this.build.writableBy)
      this.db.exec("PRAGMA busy_timeout=5000")
      enableSharedWal(this.db, 5000)
      this.db.exec(`PRAGMA synchronous=NORMAL;
      CREATE TABLE IF NOT EXISTS runtime_hosts (socket TEXT PRIMARY KEY, launch TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS conversation_journals (conversation_id TEXT PRIMARY KEY, socket TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS conversation_routes (
        conversation_id TEXT PRIMARY KEY, provider TEXT NOT NULL, native_id TEXT NOT NULL, socket TEXT NOT NULL, updated_at INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX IF NOT EXISTS conversation_routes_native ON conversation_routes(provider, native_id);
      CREATE TABLE IF NOT EXISTS memory (
        provider TEXT NOT NULL, native_id TEXT NOT NULL,
        settings TEXT, mode_id TEXT, updated_at INTEGER NOT NULL,
        PRIMARY KEY (provider, native_id));
      CREATE TABLE IF NOT EXISTS holds (
        provider TEXT NOT NULL, native_id TEXT NOT NULL,
        host_pid INTEGER NOT NULL, host_started_at INTEGER NOT NULL, host_label TEXT NOT NULL,
        conversation_id TEXT NOT NULL, since INTEGER NOT NULL, heartbeat_at INTEGER NOT NULL,
        PRIMARY KEY (provider, native_id));`)
      // Hosts share this ledger across builds. Lock before inspecting so two
      // hosts cannot both try to add the column during an upgrade.
      this.db.exec("BEGIN IMMEDIATE")
      this.db.exec("CREATE TABLE IF NOT EXISTS store_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
      if (storeAccess(readStoreFormat(this.db, "store_meta"), this.build.writableBy) !== "write")
        throw new Error("A newer Mako changed the session ledger's format while this host opened it; it reads the ledger once it starts again")
      writeStoreFormat(this.db, "store_meta", this.build, options.writer)
      this.format = readStoreFormat(this.db, "store_meta")
      if (!this.db.prepare("PRAGMA table_info(conversation_routes)").all().some((column) => column.name === "updated_at"))
        this.db.exec("ALTER TABLE conversation_routes ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0")
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS session_memory_migrations (version INTEGER PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS conversation_bindings (
          provider TEXT NOT NULL, native_id TEXT NOT NULL, conversation_id TEXT NOT NULL,
          updated_at INTEGER NOT NULL, PRIMARY KEY(provider, native_id, conversation_id));
        CREATE INDEX IF NOT EXISTS conversation_bindings_lookup
          ON conversation_bindings(provider, native_id, updated_at DESC);
      `)
      if (!this.db.prepare("SELECT version FROM session_memory_migrations WHERE version = 1").get()) {
        this.db.exec(`INSERT OR IGNORE INTO conversation_bindings
          SELECT provider,native_id,conversation_id,updated_at FROM conversation_routes;
          INSERT OR IGNORE INTO conversation_journals SELECT conversation_id,socket FROM conversation_routes;
          INSERT INTO session_memory_migrations (version) VALUES (1);`)
      }
      if (!this.db.prepare("SELECT version FROM session_memory_migrations WHERE version = 3").get()) {
        this.db.prepare("CREATE TABLE legacy_routes (watched_since INTEGER NOT NULL, last_write INTEGER, retired_at INTEGER)").run()
        this.db.prepare("INSERT INTO legacy_routes (watched_since, last_write, retired_at) VALUES (?, NULL, NULL)").run(this.now())
        this.db.exec(`DROP TRIGGER IF EXISTS conversation_route_insert;
          DROP TRIGGER IF EXISTS conversation_route_update;
          ${LEGACY_ROUTE_FORWARDING}
          INSERT OR IGNORE INTO session_memory_migrations (version) VALUES (2), (3);`)
      }
      this.retireLegacyRoutes()
      this.db.exec("COMMIT")
      if (host.socket && host.launch)
        this.db.prepare("INSERT INTO runtime_hosts (socket, launch) VALUES (?, ?) ON CONFLICT(socket) DO UPDATE SET launch=excluded.launch")
          .run(host.socket, JSON.stringify(host.launch))
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  /**
   * Builds before this one write `conversation_routes`, whose triggers
   * forward each write into the bindings and journals and note when it came.
   * Once no build has written it for `LEGACY_ROUTES_RETIRE_MS`, the table goes;
   * an empty one of the same name takes its place, so an older build that
   * opens the ledger again creates nothing and fails its first write with
   * `LEGACY_ROUTES_RETIRED` instead of routing where no current host looks.
   */
  private retireLegacyRoutes(): void {
    const watch = LegacyRoutesSchema.parse(this.db.prepare("SELECT watched_since, last_write, retired_at FROM legacy_routes").get())
    if (watch.retired_at !== null) return
    const quietSince = Math.max(watch.watched_since, watch.last_write ?? 0)
    if (watch.last_write !== null)
      hostWarn("memory", "an older Mako build wrote conversation_routes", {
        lastWrite: new Date(watch.last_write).toISOString(),
        retiresAfter: new Date(quietSince + LEGACY_ROUTES_RETIRE_MS).toISOString(),
      })
    if (this.now() - quietSince < LEGACY_ROUTES_RETIRE_MS) return
    this.db.exec(`DROP TABLE conversation_routes;
      CREATE TABLE conversation_routes (
        conversation_id TEXT PRIMARY KEY, provider TEXT NOT NULL, native_id TEXT NOT NULL, socket TEXT NOT NULL, updated_at INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX conversation_routes_native ON conversation_routes(provider, native_id);
      CREATE TRIGGER conversation_routes_retired_insert BEFORE INSERT ON conversation_routes BEGIN SELECT RAISE(ABORT, '${LEGACY_ROUTES_RETIRED}'); END;
      CREATE TRIGGER conversation_routes_retired_update BEFORE UPDATE ON conversation_routes BEGIN SELECT RAISE(ABORT, '${LEGACY_ROUTES_RETIRED}'); END;`)
    this.db.prepare("UPDATE legacy_routes SET retired_at = ?").run(this.now())
    hostWarn("memory", "retired conversation_routes", { quietSince: new Date(quietSince).toISOString() })
  }

  /** Reads; a reader's snapshot is reopened first once another host has written. */
  private get db(): DatabaseSync {
    if (!this.reader) return this.writer
    this.reader.refresh()
    return this.reader.database
  }

  private get writer(): DatabaseSync {
    if (!this.writable) throw new ReadOnlyStoreError("Mako's session ledger")
    return this.writable
  }

  /**
   * The format of a newer Mako, when this host only reads the ledger
   * because of it: from its open, or since another host raised it, read
   * again after any other host's commit (a look at shared memory).
   */
  private get newer(): StoreFormat | undefined {
    if (this.writable) {
      const version = DataVersionSchema.parse(this.writable.prepare("PRAGMA data_version").get()).data_version
      if (version !== this.formatVersion) {
        this.formatVersion = version
        this.format = readStoreFormat(this.writable, "store_meta") ?? this.format
      }
    }
    return this.format && storeAccess(this.format, this.build.writableBy) !== "write" ? this.format : undefined
  }

  /** The ledger's format for this build, as Settings › Maintenance shows it. */
  standing(): StoreStanding {
    const format = this.newer ?? this.format
    const standing: StoreStanding = { access: storeAccess(format, this.build.writableBy), build: this.build.writableBy }
    if (format) standing.format = format
    return standing
  }

  /**
   * Keep this host's holds fresh while it has any: a host holding no session has nothing for another host to see
   * going stale, so an idle one beats nothing. Clearing other hosts' stale holds rides on the same beat; a hold is
   * weighed as live or not wherever it's read, so a stale one left meanwhile refuses nothing.
   */
  startHeartbeat(jobs: HostJobs, intervalMs = HOLD_HEARTBEAT_MS): void {
    if (this.stopHeartbeat || !this.writable) return
    this.holding = jobs.demand("this host holds sessions")
    this.recountHolds()
    this.stopHeartbeat = jobs.every("keep this host's session holds fresh", intervalMs, () => {
      this.heartbeat()
      // Its holds can go another way too (another host taking a session over): the beat counts them again.
      this.recountHolds()
      return this.reconcileHolds()
    }, { needs: [this.holding] })
  }

  /** Whether this host holds any session now, for the heartbeat's demand. */
  private recountHolds(): void {
    if (!this.holding) return
    try {
      const held = this.db.prepare("SELECT 1 FROM holds WHERE host_pid = ? AND host_started_at = ? LIMIT 1").get(this.host.pid, this.host.startedAt)
      this.holding.set(held !== undefined)
    } catch {
      // A ledger that can't be read holds on: a beat too many costs nothing, a hold gone stale lets another host in.
      this.holding.set(true)
    }
  }

  /** Check stale process generations off the send path; probe failure keeps ownership. */
  async reconcileHolds(): Promise<void> {
    if (this.verifying || this.lifecycle.signal.aborted || !this.writable || this.newer) return
    this.verifying = true
    try {
      const rows = StaleHoldsSchema.parse(
        this.db.prepare("SELECT * FROM holds WHERE heartbeat_at < ? ORDER BY provider, native_id LIMIT 8 OFFSET ?").all(this.now() - HOLD_STALE_MS, this.holdCheckOffset))
      this.holdCheckOffset = rows.length < 8 ? 0 : this.holdCheckOffset + rows.length
      await Promise.all(rows.map(async (row) => {
        const current = await this.identityCurrent(row.host_pid, row.host_started_at, this.lifecycle.signal).catch(() => undefined)
        if (current !== false || this.lifecycle.signal.aborted) return
        this.holdMoved(row.provider, row.native_id)
        this.writer.prepare("DELETE FROM holds WHERE provider = ? AND native_id = ? AND host_pid = ? AND host_started_at = ? AND heartbeat_at = ?")
          .run(row.provider, row.native_id, row.host_pid, row.host_started_at, row.heartbeat_at)
        this.annotations.delete(`${row.provider}\n${row.native_id}`)
      }))
    } catch (error) {
      hostWarn("memory", "owner identity check failed", { error: error instanceof Error ? error.message : String(error) })
    } finally { this.verifying = false }
  }

  recall(provider: string, nativeId: string): SessionMemoryEntry | null {
    const row = this.db
      .prepare("SELECT settings, mode_id, updated_at FROM memory WHERE provider = ? AND native_id = ?")
      .get(provider, nativeId)
    if (!row) return null
    const parsed = MemoryRowSchema.safeParse(row)
    if (!parsed.success) return null
    const entry: SessionMemoryEntry = { updatedAt: parsed.data.updated_at }
    if (parsed.data.settings) {
      const settings = parseSettings(parsed.data.settings)
      if (settings) entry.settings = settings
    }
    if (parsed.data.mode_id) entry.modeId = parsed.data.mode_id
    return entry
  }

  /**
   * Record what a session reported. Each fact replaces the previous value of
   * the same fact; a fact not given is left as it was, so a mode change does
   * not erase the settings and a settings report does not erase the mode.
   */
  remember(
    provider: string,
    nativeId: string,
    facts: { settings?: SessionSettings; modeId?: string | null },
    at = this.now()
  ): void {
    if (facts.settings === undefined && facts.modeId === undefined) return
    // The journal keeps it; a build that can write the ledger takes it from there at its next start.
    if (this.newer) return
    const previous = this.recall(provider, nativeId)
    const settings = facts.settings ?? previous?.settings
    const modeId = facts.modeId === undefined ? previous?.modeId : facts.modeId
    if (
      previous &&
      JSON.stringify(previous.settings ?? null) === JSON.stringify(settings ?? null) &&
      (previous.modeId ?? null) === (modeId ?? null)
    )
      return
    // A fact not given keeps its stored text, so what a newer Mako added to the settings it wrote stays.
    this.writer
      .prepare(
        `INSERT INTO memory (provider, native_id, settings, mode_id, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (provider, native_id) DO UPDATE SET
           settings = CASE WHEN ? THEN excluded.settings ELSE memory.settings END,
           mode_id = CASE WHEN ? THEN excluded.mode_id ELSE memory.mode_id END,
           updated_at = excluded.updated_at`
      )
      .run(provider, nativeId, settings ? JSON.stringify(settings) : null, modeId ?? null, at, facts.settings === undefined ? 0 : 1, facts.modeId === undefined ? 0 : 1)
    this.annotations.delete(`${provider}\n${nativeId}`)
  }

  /**
   * Record what a host's own journal remembers from before the ledger
   * existed, stamped with the journal's write time. It fills a session the
   * ledger has never heard of and never overrides an observation newer than
   * the journal, so a host started later cannot roll another's facts back.
   */
  backfill(provider: string, nativeId: string, facts: SessionFacts, at: number): boolean {
    if (this.newer || (facts.settings === undefined && facts.modeId === undefined)) return false
    const previous = this.recall(provider, nativeId)
    if (previous && previous.updatedAt >= at) return false
    this.remember(provider, nativeId, facts, at)
    return true
  }

  /** Another host's live hold on this session, or null when none, ours, or stale. */
  owns(provider: string, nativeId: string, conversationId: string): boolean {
    // Asked at every flush of every conversation at work. The answer stands until the session's hold is written: by
    // this host (`holdMoved`, at each of its writes of that hold) or by another (`PRAGMA data_version`). Read from its
    // row each time, the read waited on the disk: 777 ms once in a five-minute run. Dropped whole at each of this
    // host's writes, thirty Fins' holds taken and let go sent every conversation back to its row, and one of those
    // reads waited 485 ms; the pragma is a call into SQLite too, so with `versionPerTurn` it is asked once in a turn
    // of the loop, in which no answer acted on can have changed (nothing here waits on another host within a turn).
    const db = this.db
    if (!this.versionPerTurn || !this.versionLooked || db !== this.ownsAt?.db) {
      if (this.versionPerTurn && !this.versionLooked) {
        this.versionLooked = true
        setImmediate(() => { this.versionLooked = false }).unref()
      }
      if (this.versionRead?.db !== db) this.versionRead = { db, statement: db.prepare("PRAGMA data_version") }
      const version = DataVersionSchema.parse(this.versionRead.statement.get()).data_version
      if (version !== this.ownsAt?.version || db !== this.ownsAt.db) this.ownsSeen.clear()
      this.ownsAt = { db, version, epoch: this.ownsAt?.epoch ?? this.holdsEpoch }
    }
    if (this.holdsEpoch !== this.ownsAt.epoch) {
      this.ownsSeen.clear()
      this.ownsAt.epoch = this.holdsEpoch
    }
    const session = `${provider}\n${nativeId}`
    const seen = this.ownsSeen.get(session)?.get(conversationId)
    if (seen !== undefined) return seen
    const row = this.readHold(provider, nativeId)
    const owns = row !== null && this.ownHold(row) && row.conversation_id === conversationId
    const answers = this.ownsSeen.get(session)
    if (answers) answers.set(conversationId, owns)
    else this.ownsSeen.set(session, new Map([[conversationId, owns]]))
    return owns
  }

  /** This host is writing the hold of one session: what `owns` answered of it is asked of its row again. */
  private holdMoved(provider: string, nativeId: string): void {
    this.ownsSeen.delete(`${provider}\n${nativeId}`)
  }

  /** Whether this host holds the session: one it runs, whose harness process is Mako's own and not another app's. */
  heldHere(provider: string, nativeId: string): boolean {
    const row = this.readHold(provider, nativeId)
    return row !== null && this.ownHold(row)
  }

  /**
   * The owner list only needs to distinguish another host's hold from an open terminal.
   * For one synchronous pass, look up only sessions with a hold. Keep liveness checks and
   * stale hold cleanup in heldBy, and leave settings and conversation routes to the desk.
   */
  reportHolds(): (ref: ThreadRef) => ThreadRef {
    const keys = new Set(this.db.prepare("SELECT provider, native_id FROM holds").all().map(row => `${row.provider}\n${row.native_id}`))
    return ref => {
      if (!keys.has(`${ref.harness}\n${ref.nativeId}`)) return ref
      const hold = this.heldBy(ref.harness, ref.nativeId)
      return hold ? { ...ref, heldBy: hold.hostLabel } : ref
    }
  }

  heldBy(provider: string, nativeId: string): SessionHold | null {
    const row = this.readHold(provider, nativeId)
    if (!row) return null
    if (this.ownHold(row)) return null
    if (this.holdLive(row)) return this.describe(row)
    // Another host's row is a newer Mako's to clear on its ledger.
    this.holdMoved(provider, nativeId)
    if (!this.newer) this.writable?.prepare("DELETE FROM holds WHERE provider = ? AND native_id = ? AND host_pid = ? AND host_started_at = ?").run(provider, nativeId, row.host_pid, row.host_started_at)
    return null
  }

  /**
   * Take the session for `conversationId` on this host. Throws
   * `SessionHeldError` while another running host holds it; a hold from a
   * host that is gone is taken over.
   */
  hold(provider: string, nativeId: string, conversationId: string): void {
    const refusal = this.resumeRefusal()
    if (refusal) {
      // Another host's hold still refuses by name; without one this host can't announce its own, so it doesn't run the session.
      const row = this.readHold(provider, nativeId)
      if (row && !this.ownHold(row) && this.holdLive(row)) throw new SessionHeldError(this.describe(row))
      throw refusal
    }
    const at = this.now()
    this.writer.exec("BEGIN IMMEDIATE")
    try {
      // Asked again under the write lock: a newer Mako that raised the format just now has committed.
      const raised = this.resumeRefusal()
      if (raised) throw raised
      const row = this.readHold(provider, nativeId)
      if (
        row &&
        (!this.ownHold(row) || row.conversation_id !== conversationId) &&
        this.holdLive(row)
      )
        throw new SessionHeldError(this.describe(row))
      const since = row && this.ownHold(row) ? row.since : at
      this.holdMoved(provider, nativeId)
      this.writer
        .prepare(
          `INSERT INTO holds (provider, native_id, host_pid, host_started_at, host_label, conversation_id, since, heartbeat_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (provider, native_id) DO UPDATE SET host_pid = excluded.host_pid, host_started_at = excluded.host_started_at, host_label = excluded.host_label, conversation_id = excluded.conversation_id, since = excluded.since, heartbeat_at = excluded.heartbeat_at`
        )
        .run(provider, nativeId, this.host.pid, this.host.startedAt, this.host.label, conversationId, since, at)
      if (this.host.socket) this.bind({ conversationId, provider, nativeId, socket: this.host.socket }, at)
      this.db.exec("COMMIT")
    } catch (error) {
      this.db.exec("ROLLBACK")
      throw error
    }
    this.annotations.delete(`${provider}\n${nativeId}`)
    this.holding?.set(true)
  }

  /**
   * Why this host may not continue an existing session natively, or null
   * when it may. Resuming one takes the ledger's hold first, and a host on a
   * newer Mako's ledger can't take it, so it doesn't run the session. The
   * one rule: the continuation plan asks it before a reply
   * (`ContinuationDependencies.resumeRefusal`), and `hold` throws it at send.
   */
  resumeRefusal(): NewerStoreReadOnlyError | null {
    const newer = this.newer
    return newer ? declinedHold(newer) : null
  }

  /**
   * Hold a session this host runs, once it has its native id. One it
   * resumed was held before it spawned; one it started is known to no other
   * host and needs nothing ahead (a new conversation never held one before
   * its first report), so on a newer Mako's ledger it runs unheld rather
   * than failing after the spawn.
   */
  holdRunning(provider: string, nativeId: string, conversationId: string): void {
    if (this.resumeRefusal()) return
    this.hold(provider, nativeId, conversationId)
  }

  /**
   * Let go of this host's hold, or only the one `conversationId` took, so a
   * conversation closing late cannot drop a hold a newer one owns. Another
   * host's hold is never touched.
   */
  release(provider: string, nativeId: string, conversationId?: string): void {
    this.annotations.delete(`${provider}\n${nativeId}`)
    // A host that opened a newer ledger read-only never took a hold; one raised under it releases its own (`SESSION_MEMORY_SHARED`).
    if (!this.writable) return
    this.holdMoved(provider, nativeId)
    if (conversationId === undefined)
      this.writer
        .prepare("DELETE FROM holds WHERE provider = ? AND native_id = ? AND host_pid = ? AND host_started_at = ?")
        .run(provider, nativeId, this.host.pid, this.host.startedAt)
    else
      this.writer
        .prepare("DELETE FROM holds WHERE provider = ? AND native_id = ? AND host_pid = ? AND host_started_at = ? AND conversation_id = ?")
        .run(provider, nativeId, this.host.pid, this.host.startedAt, conversationId)
    this.recountHolds()
  }

  runtimeLaunch(socket: string): RuntimeLaunch | null {
    const row = z.object({ launch: z.string() }).safeParse(this.db.prepare("SELECT launch FROM runtime_hosts WHERE socket = ?").get(socket))
    if (!row.success) return null
    try { return RuntimeLaunchSchema.parse(JSON.parse(row.data.launch)) }
    catch { return null }
  }

  /** An older host can be reached through its existing private runtime socket. */
  rememberRoute(route: ConversationRoute, expected: SessionHold): boolean {
    if (this.newer) return false
    this.writer.exec("BEGIN IMMEDIATE")
    try {
      const hold = this.heldBy(route.provider, route.nativeId)
      if (!hold || hold.conversationId !== route.conversationId || hold.hostPid !== expected.hostPid || hold.since !== expected.since) {
        this.db.exec("ROLLBACK")
        return false
      }
      this.bind(route, this.now())
      this.db.exec("COMMIT")
      return true
    } catch (error) {
      this.db.exec("ROLLBACK")
      throw error
    }
  }

  /**
   * Where a conversation's journal is, and that it is bound to this native
   * session. Builds before this one wrote `conversation_routes` instead
   * (`retireLegacyRoutes`).
   */
  private bind(route: ConversationRoute, at: number): void {
    this.writer.prepare(`INSERT INTO conversation_bindings (provider, native_id, conversation_id, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(provider,native_id,conversation_id) DO UPDATE SET updated_at=excluded.updated_at`)
      .run(route.provider, route.nativeId, route.conversationId, at)
    this.rememberJournal(route.conversationId, route.socket)
  }

  /** Journal location survives hibernation and host restart; a route grants no write ownership. */
  rememberJournal(conversationId: string, socket = this.host.socket): void {
    if (!socket || this.newer) return
    this.writer.prepare(`INSERT INTO conversation_journals (conversation_id, socket) VALUES (?, ?)
      ON CONFLICT(conversation_id) DO UPDATE SET socket=excluded.socket`).run(conversationId, socket)
  }

  routeForConversation(conversationId: string): ConversationEndpoint | null {
    const journal = ConversationEndpointSchema.safeParse(
      this.db.prepare("SELECT conversation_id AS conversationId, socket FROM conversation_journals WHERE conversation_id = ?").get(conversationId))
    return journal.success && journal.data.socket !== this.host.socket ? journal.data : null
  }

  routeForSession(provider: string, nativeId: string): ConversationRoute | null {
    const hold = this.readHold(provider, nativeId)
    if (hold && this.holdLive(hold)) {
      const row = this.db.prepare(`SELECT conversation_id AS conversationId, socket
        FROM conversation_journals WHERE conversation_id = ?`).get(hold.conversation_id)
      const parsed = ConversationEndpointSchema.safeParse(row)
      return parsed.success ? { ...parsed.data, provider, nativeId } : null
    }
    const row = this.db.prepare(`SELECT b.conversation_id AS conversationId, b.provider,
      b.native_id AS nativeId, j.socket FROM conversation_bindings b
      JOIN conversation_journals j ON j.conversation_id = b.conversation_id
      WHERE b.provider = ? AND b.native_id = ? ORDER BY b.updated_at DESC, b.conversation_id LIMIT 1`).get(provider, nativeId)
    const parsed = RouteSchema.safeParse(row)
    return parsed.success ? parsed.data : null
  }

  isLocal(socket: string): boolean { return socket === this.host.socket }

  /**
   * The data root of every host the ledger lists that is still on disk, this one's included: where each records the
   * agents it starts. The ledger keeps a row for every host that ever started here, so a person's Mac listed 651 data
   * roots, 648 of them deleted test and fixture hosts, and what asked of each conversation's journal looked under every
   * one: a pass over 650 Threads took 23 s of the host's thread (`bench:thread-quiet`). The rows are read again only
   * when another host's commit moves the ledger (`data_version`), and the folders are looked for every `ROOTS_LOOK_MS`;
   * a host whose root is gone is taken out of the ledger (`forgetHosts`).
   */
  hostDataRoots(): string[] {
    const db = this.db
    if (this.versionRead?.db !== db) this.versionRead = { db, statement: db.prepare("PRAGMA data_version") }
    const version = DataVersionSchema.parse(this.versionRead.statement.get()).data_version
    const now = this.now()
    const read = this.rootsRead
    if (read?.db === db && read.version === version && now - read.at < ROOTS_LOOK_MS) return [...read.present]
    const listed = read?.db === db && read.version === version ? read.listed : this.listedDataRoots(db)
    const present = listed.filter((root) => existsSync(root))
    this.rootsRead = { db, version, at: now, listed: this.forgetHosts(listed.filter((root) => !present.includes(root))) ? present : listed, present }
    return [...present]
  }

  /**
   * Takes out of the ledger the hosts whose data roots are gone: a host's root holds its journals and its agents'
   * records, so one deleted (a test or fixture host's) has nothing left to find, and its row only grew every look.
   * Never this host's own row, nor in a ledger it only reads. Whether it wrote.
   */
  private forgetHosts(gone: string[]): boolean {
    if (!gone.length || !this.writable || this.newer) return false
    try {
      this.writer.prepare("DELETE FROM runtime_hosts WHERE json_extract(launch, '$.dataRoot') IN (SELECT value FROM json_each(?)) AND socket <> ?")
        .run(JSON.stringify(gone), this.host.socket ?? "")
      return true
    } catch (error) {
      hostWarn("session-memory", "couldn't take hosts whose data roots are gone out of the ledger", { error: error instanceof Error ? error.message : String(error) })
      return false
    }
  }

  private listedDataRoots(db: DatabaseSync): string[] {
    const rows = z.array(z.object({ launch: z.string() })).parse(db.prepare("SELECT launch FROM runtime_hosts").all())
    const roots = new Set<string>()
    for (const { launch } of rows) {
      try {
        const parsed = z.object({ dataRoot: z.string().min(1) }).safeParse(JSON.parse(launch))
        if (parsed.success) roots.add(parsed.data.dataRoot)
      } catch {
        continue
      }
    }
    return [...roots]
  }

  hostSockets(): string[] {
    return z.array(z.object({ socket: z.string() })).parse(
      this.db.prepare("SELECT socket FROM runtime_hosts WHERE socket <> ?").all(this.host.socket ?? ""))
      .map((row) => row.socket)
  }

  /** Reconstruct aliases from journal metadata without reading transcript blocks. */
  rememberBindings(conversationId: string, bindings: ReadonlyArray<{ provider: string; nativeId?: string }>, at: number): void {
    if (this.newer) return
    this.writer.exec("BEGIN IMMEDIATE")
    try {
      this.rememberJournal(conversationId)
      const insert = this.writer.prepare(`INSERT INTO conversation_bindings (provider, native_id, conversation_id, updated_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(provider,native_id,conversation_id) DO UPDATE SET updated_at=MAX(updated_at,excluded.updated_at)`)
      for (const binding of bindings) {
        if (binding.nativeId) insert.run(binding.provider, binding.nativeId, conversationId, at)
      }
      this.db.exec("COMMIT")
    } catch (error) { this.db.exec("ROLLBACK"); throw error }
  }

  /** Every hold this host has: what `stop()` lets go of. */
  releaseAll(): void {
    this.annotations.clear()
    // Its own rows only, which every format lets it release (`SESSION_MEMORY_SHARED`); a host that opened a newer ledger read-only holds none.
    if (!this.writable) return
    this.holdsEpoch += 1
    this.writer.prepare("DELETE FROM holds WHERE host_pid = ? AND host_started_at = ?").run(this.host.pid, this.host.startedAt)
  }

  heartbeat(at = this.now()): void {
    // A newer Mako's ledger still takes this (`SESSION_MEMORY_SHARED`): a session this host runs stays held.
    if (!this.writable) return
    try {
      this.writer.prepare("UPDATE holds SET heartbeat_at = ? WHERE host_pid = ? AND host_started_at = ?").run(at, this.host.pid, this.host.startedAt)
    } catch (error) {
      hostWarn("memory", "heartbeat failed", { error: error instanceof Error ? error.message : String(error) })
    }
  }

  /**
   * Overlay what the ledger knows onto a catalogued ref. The catalog is
   * served hundreds of refs at a time, so answers are held briefly; another
   * host's write becomes visible within `ANNOTATION_CACHE_MS`, this host's
   * own writes at once.
   */
  annotate(ref: ThreadRef): ThreadRef {
    const key = `${ref.harness}\n${ref.nativeId}`
    const now = this.now()
    let known = this.annotations.get(key)
    if (!known || now - known.at > ANNOTATION_CACHE_MS) {
      known = {
        at: now,
        entry: this.recall(ref.harness, ref.nativeId),
        hold: this.heldBy(ref.harness, ref.nativeId),
        elsewhere: this.ownedElsewhere(ref.harness, ref.nativeId),
      }
      this.annotations.set(key, known)
    }
    const { entry, hold, elsewhere } = known
    if (!entry && !hold && !elsewhere) return ref
    let next = ref
    if (entry?.settings) {
      const settings = rememberedSettings(ref, entry)
      if (settings !== ref.settings) next = { ...next, settings, model: settings.model ?? next.model }
    }
    if (entry?.modeId) next = { ...next, accessMode: entry.modeId }
    if (hold) next = { ...next, heldBy: hold.hostLabel }
    if (elsewhere) next = { ...next, ownedElsewhere: true }
    return next
  }

  /**
   * Whether the conversation this session routes to lives on another host
   * that is running now. A route to a host that exited stays in the ledger
   * and could only be followed by relaunching that host, so it says nothing
   * about what opening the row will show.
   */
  private ownedElsewhere(provider: string, nativeId: string): boolean {
    const route = this.routeForSession(provider, nativeId)
    return route !== null && !this.isLocal(route.socket) && this.listening(route.socket)
  }

  close(): void {
    this.lifecycle.abort()
    this.stopHeartbeat?.()
    this.stopHeartbeat = null
    if (this.reader) this.reader.close()
    else this.writer.close()
  }

  private readHold(provider: string, nativeId: string): z.infer<typeof HoldRowSchema> | null {
    const db = this.db
    // Read on every flush of every conversation at work, so prepared once. A reader's connection can reopen, and this goes with it.
    if (this.holdRead?.db !== db)
      this.holdRead = { db, statement: db.prepare("SELECT host_pid, host_started_at, host_label, conversation_id, since, heartbeat_at FROM holds WHERE provider = ? AND native_id = ?") }
    const row = this.holdRead.statement.get(provider, nativeId)
    if (!row) return null
    const parsed = HoldRowSchema.safeParse(row)
    return parsed.success ? parsed.data : null
  }

  private ownHold(row: z.infer<typeof HoldRowSchema>): boolean {
    return row.host_pid === this.host.pid && row.host_started_at === this.host.startedAt
  }

  private holdLive(row: z.infer<typeof HoldRowSchema>): boolean {
    return row.host_pid === this.host.pid ? this.ownHold(row) : this.alive(row.host_pid)
  }

  private describe(row: z.infer<typeof HoldRowSchema>): SessionHold {
    return { hostLabel: row.host_label, hostPid: row.host_pid, conversationId: row.conversation_id, since: row.since }
  }
}

/**
 * The settings a catalogued ref should show given what its store recorded and
 * what Mako remembered. The store wins whenever it names a model, because it
 * is written by the provider on every turn, including turns run outside Mako;
 * the ledger fills a store that records nothing (Cursor) and the options a
 * store records without (Devin's model-only row), and overrides the store
 * only when Mako's observation is newer than the store's last write.
 */
export function rememberedSettings(
  ref: Pick<ThreadRef, "model" | "settings" | "updatedAt">,
  remembered: SessionMemoryEntry
): SessionSettings {
  const native: SessionSettings = ref.settings ?? (ref.model ? { model: ref.model } : {})
  const recalled = remembered.settings
  if (!recalled) return native
  if (!native.model) return recalled
  if (native.model === recalled.model) {
    const merged: SessionSettings = { model: native.model }
    if (recalled.options || native.options) merged.options = { ...recalled.options, ...native.options }
    return merged
  }
  const storeWrote = ref.updatedAt ? Date.parse(ref.updatedAt) : Number.NaN
  return Number.isFinite(storeWrote) && remembered.updatedAt > storeWrote ? recalled : native
}
