import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs"
import { isAbsolute, relative, resolve } from "node:path"
import type { DatabaseSync } from "node:sqlite"
import { pathToFileURL } from "node:url"
import { z } from "zod"

/**
 * How a connection that must never write opens a WAL database another
 * process may be writing.
 *
 * `readOnly` alone still maps `-shm` read-write, and a connection that is
 * first to attach truncates and rebuilds it, creating `-wal` and `-shm` when
 * they are missing. `readonly_shm=1` maps an existing `-shm` read-only and
 * follows the writer's index, so commits stay visible ("live"). It cannot
 * open at all without `-shm`; but then no process has the database open, and
 * the last one to close moved every commit into the main file, so that file
 * is read `immutable`, which locks and creates nothing ("snapshot"), and
 * reopened once it changes or a writer appears. A `-wal` a crashed writer
 * left without `-shm` is not read until its owner opens the database again.
 * SQLite opens an existing `-wal` read-write whenever it reads it
 * (`sqlite3WalOpen` asks for READWRITE|CREATE); a read-only connection never
 * writes to it.
 */
export type ReadOnlyAccess = "live" | "snapshot"

export class ReadOnlyStoreError extends Error {
  constructor(store: string) {
    super(`${store} is open read-only in this host; nothing was written`)
    this.name = "ReadOnlyStoreError"
  }
}

export interface ReadOnlyOpenOptions {
  /** SQLite's busy timeout, in milliseconds. */
  timeout?: number
}

interface OpenedReadOnly {
  database: DatabaseSync
  access: ReadOnlyAccess
  /** `readOnlyVersion` when it opened; a different one means a snapshot is stale. */
  version: string
}

const CantOpenSchema = z.lazy(() => z.object({ errcode: z.literal(14) }))

/** "live" while another connection keeps `-wal` and `-shm`; otherwise the main file's identity, size and time. */
export function readOnlyVersion(path: string): string {
  if (existsSync(`${path}-shm`) && existsSync(`${path}-wal`)) return "live"
  const info = statSync(path, { throwIfNoEntry: false })
  return info ? `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}` : "missing"
}

/** Open `path` without writing or creating any file; throws when it does not exist. */
export function openReadOnly(path: string, options: ReadOnlyOpenOptions = {}): OpenedReadOnly {
  const version = readOnlyVersion(path)
  if (version === "live") {
    try {
      return { database: connect(path, "live", options), access: "live", version }
    } catch (error) {
      // The last writer closed between the check and the open, taking `-shm` with it.
      if (!CantOpenSchema.safeParse(error).success) throw error
    }
  }
  return { database: connect(path, "snapshot", options), access: "snapshot", version: readOnlyVersion(path) }
}

function connect(path: string, access: ReadOnlyAccess, options: ReadOnlyOpenOptions): DatabaseSync {
  const location = pathToFileURL(path)
  location.searchParams.set("mode", "ro")
  location.searchParams.set(access === "live" ? "readonly_shm" : "immutable", "1")
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite")
  const database = new DatabaseSync(location, options.timeout === undefined ? { readOnly: true } : { readOnly: true, timeout: options.timeout })
  try {
    // SQLite maps `-wal` and `-shm` on the first read, not on open.
    database.prepare("PRAGMA schema_version").get()
    return database
  } catch (error) {
    database.close()
    throw error
  }
}

/** How far past the indexed frames a pending commit is looked for; a longer one still counts as pending. */
const PENDING_FRAMES = 4096

/**
 * A commit a writer has put in `-wal` that the wal-index in `-shm` doesn't hold yet, so no reader sees it yet. SQLite
 * writes a commit's frames, syncs them when `synchronous` asks (FULL, or each commit with `fullfsync`), and only then
 * indexes them; a look made on the write to `-wal` can come in between and read the store as it was. The index is
 * updated through a shared mapping, which raises no file event, so the look that missed it is the last one unless the
 * commit is followed until it's seen. Read here as SQLite reads it: the index header (two copies, equal unless being
 * written), its frame count and salts, then each frame header past that count that carries the same salts, until a
 * commit frame.
 *
 * A read of `-shm` with ReadFile isn't promised to agree with the mapping SQLite writes it through on Windows, so
 * nothing read here is taken as "nothing pending" unless it's consistent: both header copies equal and the index built,
 * its salts the WAL header's when it holds any frame, and no frame past it a commit with the WAL header's salts. A
 * header half written, an index not built, one older than the WAL it's of, or a file that can't be read for any reason
 * but its absence counts as pending, so a torn, stale or refused read costs checks, never a missed commit. A passing
 * state costs one check more; one that stays (a file that's never readable, or a writer stopped mid-restart, below)
 * is checked every `PENDING_CHECK_MAX_MS` (2 s, catalog.ts) until it reads otherwise or the store's watches end.
 *
 * Frames are matched to the WAL header's salts, not the index's. They are the same once the index holds a frame, but
 * not while it holds none: a WAL made again after its last writer closed starts from an index recovery left with
 * salts of zero, and its first writer picks new salts, writes them with the WAL header and the first commit's frames,
 * and indexes them last. The other way an empty index's salts differ from the WAL header's is the moment a restart
 * has set them and not yet written the header, when the old WAL's frames read as pending: one check more, or a
 * check every 2 s until the next write if the writer stopped there.
 *
 * `files`: a store's watched files; each `-wal` among them is checked against its `-shm`. Returns a key naming the
 * first pending commit found (where it is and its frame's checksum, so another commit in its place is another key),
 * or null when none is or the files are missing.
 */
export function pendingCommit(files: readonly string[]): string | null {
  for (const wal of files) {
    if (!wal.endsWith("-wal")) continue
    const pending = pendingCommitIn(wal.slice(0, -4))
    if (pending) return `${wal}:${pending}`
  }
  return null
}

const WAL_HEADER = 32
const FRAME_HEADER = 24

function pendingCommitIn(database: string): string | null {
  const read = (fd: number, length: number, position: number): Buffer => {
    const buffer = Buffer.alloc(length)
    return buffer.subarray(0, readSync(fd, buffer, 0, length, position))
  }
  let index: number | null = null
  let log: number | null = null
  try {
    index = openSync(`${database}-shm`, "r")
    log = openSync(`${database}-wal`, "r")
    const header = read(log, WAL_HEADER, 0)
    // An empty WAL holds nothing; one shorter than its header is being written.
    if (header.length === 0) return null
    if (header.length < WAL_HEADER) return "wal"
    if ((header.readUInt32BE(0) & ~1) !== 0x377f0682) return null
    const headers = read(index, 96, 0)
    // A header half written or not built yet: what's being indexed isn't seen yet.
    if (headers.length < 96 || headers[12] !== 1 || !headers.subarray(0, 48).equals(headers.subarray(48, 96))) return "index"
    // In the machine's byte order: little-endian on every platform Mako runs on.
    const indexed = headers.readUInt32LE(16)
    const salts = header.subarray(16, 24)
    // An index with frames indexed but salts other than its WAL's is older than it, a read of a stale view.
    if (indexed > 0 && !headers.subarray(32, 40).equals(salts)) return "stale"
    const frame = FRAME_HEADER + header.readUInt32BE(8)
    for (let next = indexed; next < indexed + PENDING_FRAMES; next++) {
      const at = read(log, FRAME_HEADER, WAL_HEADER + next * frame)
      if (at.length < FRAME_HEADER || !at.subarray(8, 16).equals(salts)) return null
      if (at.readUInt32BE(4) !== 0) return `${indexed}:${next}:${at.subarray(16, 24).toString("hex")}`
    }
    return `${indexed}:more`
  } catch (error) {
    // A missing file holds nothing; any other failure (a sharing violation on Windows, a busy file) leaves it unread.
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null
    return `unread:${error instanceof Error && "code" in error ? String(error.code) : "error"}`
  } finally {
    if (index !== null) closeSync(index)
    if (log !== null) closeSync(log)
  }
}

/**
 * A long-lived read-only connection. A live one follows every commit itself.
 * A snapshot sees nothing written after it opened, so `refresh` reopens it
 * once the file has changed or a writer has the database open.
 */
export class ReadOnlyConnection {
  readonly path: string
  private readonly options: ReadOnlyOpenOptions
  private opened: OpenedReadOnly

  constructor(path: string, options: ReadOnlyOpenOptions = {}) {
    this.path = path
    this.options = options
    this.opened = openReadOnly(path, options)
  }

  get database(): DatabaseSync {
    return this.opened.database
  }

  get access(): ReadOnlyAccess {
    return this.opened.access
  }

  /** Reopen a stale snapshot; true when `database` is a new connection. */
  refresh(): boolean {
    if (this.opened.access === "live" || readOnlyVersion(this.path) === this.opened.version) return false
    const next = openReadOnly(this.path, this.options)
    this.opened.database.close()
    this.opened = next
    return true
  }

  close(): void {
    this.opened.database.close()
  }
}

/**
 * How one host opens the harnesses' own databases. A strict host, one that
 * must not write (the fixture desk), opens each the way `openReadOnly` does
 * and refuses every write; otherwise a store opens with SQLite's `readOnly`,
 * which may map its `-shm` and make `-wal`, and may be written. Whoever reads
 * or writes a harness's store is handed its host's.
 */
export class NativeStores {
  readonly strict: boolean
  readonly ownFolder: string | undefined

  /** `ownFolder`: a folder of Mako's own, where strict stores still open databases to write. */
  constructor(strict: boolean, ownFolder?: string) {
    this.strict = strict
    this.ownFolder = ownFolder === undefined ? undefined : resolve(ownFolder)
  }

  /** A harness's database, read-only; when strict, read-only at the file level too. */
  open(path: string, options: ReadOnlyOpenOptions = {}): DatabaseSync {
    if (this.strict) return openReadOnly(path, options).database
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite")
    return new DatabaseSync(path, options.timeout === undefined ? { readOnly: true } : { readOnly: true, timeout: options.timeout })
  }

  /** `open`, or null when the database can't be opened (missing, locked past the timeout, not SQLite). */
  openIfReadable(path: string, options: ReadOnlyOpenOptions = {}): DatabaseSync | null {
    try {
      return this.open(path, options)
    } catch {
      return null
    }
  }

  /** Throws `ReadOnlyStoreError` for `store` when strict. */
  refuseWrite(store: string): void {
    if (this.strict) throw new ReadOnlyStoreError(store)
  }

  /** A harness's database opened to write it; refused when strict, unless it is in the stores' own folder. */
  openForWriting(path: string): DatabaseSync {
    const inside = this.ownFolder === undefined ? null : relative(this.ownFolder, resolve(path))
    if (inside === null || inside.startsWith("..") || isAbsolute(inside)) this.refuseWrite(`The harness store ${path}`)
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite")
    return new DatabaseSync(path)
  }

  /** What a held connection must be reopened for; it changes only for a strict snapshot. */
  version(path: string): string {
    if (!this.strict) return ""
    const version = readOnlyVersion(path)
    return version === "live" ? "" : version
  }
}
