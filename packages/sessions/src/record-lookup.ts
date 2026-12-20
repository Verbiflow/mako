import { existsSync } from "node:fs"
import { join } from "node:path"
import type { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import { plainRecordPath, recordFilePath } from "./record-files.js"
import type { RecordRoot } from "./harness-records.js"
import { qualify } from "./record-roots.js"
import { rowUnitKey } from "./record-rows.js"
import { openReadOnly } from "./read-only-sqlite.js"
import { writersOf, type RecordWriter, type SessionWriters, SessionWritersSchema, type WriterEvidence } from "./record-writers.js"
import type { RecordRef } from "./entries.js"
import { FingerprintSchema, SessionAtSchema, SessionLayoutSchema, VersionKindSchema, WRITERS, SessionRowSchema } from "./record-units.js"

/**
 * What other parts of Mako read of the record store without opening it as a `RecordStore`: on a read-only connection
 * of their own, so a reader never waits for the store's turn and never writes. Each finds the store at its folder and
 * reads nothing when there's none.
 */

const RecordedPathSchema = SessionAtSchema.extend({ path: z.string(), capturedAt: z.number().nullable() })
type RecordedPath = Omit<z.infer<typeof RecordedPathSchema>, "path">

/**
 * Each path a capture named, with its session and when that session was last
 * captured; read without writing, for diagnostics. A store an earlier build
 * made names none until this build's first capture adds the table.
 */
export function recordedPaths(folder: string): Map<string, RecordedPath> {
  const file = join(folder, "records.sqlite")
  if (!existsSync(file)) return new Map()
  const { database } = openReadOnly(file, { timeout: 5_000 })
  try {
    if (!database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'session_paths'").get()) return new Map()
    const rows = RecordedPathSchema.array().parse(database.prepare(`
      SELECT p.path, s.harness, s.native_id AS nativeId, (SELECT max(c.at) FROM captures c WHERE c.session = s.id) AS capturedAt
      FROM session_paths p JOIN sessions s ON s.id = p.session`).all())
    return new Map(rows.map(({ path, ...session }) => [path, session]))
  } finally {
    database.close()
  }
}

const SessionByPathSchema = z.lazy(() => z.object({ id: z.number(), harness: z.string(), nativeId: z.string() }).optional())
/**
 * Every harness version that wrote the session the catalog read at `path`
 * (`RecordStore.writers`), read without writing: what the host's continuation
 * plan weighs against the installed version before it offers a restore.
 * Null when the store holds no session at `path`; a store an older build
 * made, with no writers, names none.
 */
export function recordWritersAt(folder: string, path: string): { harness: string; nativeId: string; writers: SessionWriters } | null {
  const file = join(folder, "records.sqlite")
  if (!existsSync(file)) return null
  const { database } = openReadOnly(file, { timeout: 5_000 })
  try {
    const session = SessionByPathSchema.parse(database.prepare(`
      SELECT s.id, s.harness, s.native_id AS nativeId FROM session_paths p JOIN sessions s ON s.id = p.session WHERE p.path = ?`).get(path))
    if (!session) return null
    const kept = FingerprintSchema.optional().parse(database.prepare("SELECT fingerprint FROM marks WHERE session = ? AND name = ?").get(session.id, WRITERS))
    return { harness: session.harness, nativeId: session.nativeId, writers: kept ? SessionWritersSchema.parse(JSON.parse(kept.fingerprint)) : { record: [], observed: [] } }
  } finally {
    database.close()
  }
}

const WriterColumnsSchema = z.lazy(() => z.object({ writer: z.string().nullable(), writer_source: z.enum(["record", "observed"]).nullable() }).optional())
const FileUnitPathSchema = z.lazy(() => z.object({ id: z.number(), seen_path: z.string().nullable() }).array())
/**
 * Which harness version wrote the bytes an entry names (`Entry.record`),
 * read from a record store without writing: what counts an unread record
 * by version (`unread-index.ts`). A session one version wrote takes that
 * version whole; one several wrote (its harness was updated mid-session)
 * takes the version that captured the bytes at the record's first offset,
 * or a row's newest version. Null where the store doesn't hold the session
 * or nothing stated or observed a version: never a guess.
 */
export class RecordWriterLookup {
  private readonly db: DatabaseSync
  private readonly sessions = new Map<string, LookupSession | null>()

  constructor(folder: string) {
    this.db = openReadOnly(join(folder, "records.sqlite"), { timeout: 5_000 }).database
  }

  writerOf(harness: string, nativeId: string, sessionPath: string, record: RecordRef | null): RecordWriter | null {
    const session = this.session(harness, nativeId)
    if (!session) return null
    if (session.writers.length <= 1) return session.writers[0] ?? null
    const file = recordFilePath(sessionPath, record ?? {})
    let name: string
    try {
      name = qualify(session.roots, plainRecordPath(file))
    } catch {
      // Read back from a copy elsewhere, or a file under no root the capture named.
      return null
    }
    const row = record?.rows?.[0]
    if (row) {
      const unit = this.db.prepare("SELECT id FROM units WHERE harness = ? AND key = ?").get(harness, rowUnitKey(name, row.table, Object.keys(row.key), row.key))
      return unit ? this.newestWriter(Number(unit["id"])) : null
    }
    const unit = session.files.get(name)
    if (unit === undefined) return null
    const offset = record?.ranges?.[0]?.[0] ?? 0
    let owner: RecordWriter | null = null
    for (const version of WriterVersionSchema.array().parse(this.db.prepare("SELECT kind, at, size, writer, writer_source FROM versions WHERE unit = ? ORDER BY seq").all(unit))) {
      const covers = version.kind === "replace" ? offset < version.size : version.kind === "append" && version.at <= offset && offset < version.size
      if (covers) owner = version.writer && version.writer_source ? { version: version.writer.split(" ").at(-1)!, source: version.writer_source } : null
    }
    return owner
  }

  /** The newest version that could have written a session nothing names the writer of, where its harness's evidence bounds it (`WriterEvidence.upTo`). */
  upToOf(harness: string, nativeId: string): string | null {
    return this.session(harness, nativeId)?.upTo ?? null
  }

  /** What sets that bound (`WriterEvidence.bound`). */
  boundOf(harness: string, nativeId: string): WriterEvidence["bound"] | null {
    return this.session(harness, nativeId)?.bound ?? null
  }

  close(): void {
    if (this.db.isOpen) this.db.close()
  }

  private session(harness: string, nativeId: string): LookupSession | null {
    const key = `${harness}\n${nativeId}`
    if (this.sessions.has(key)) return this.sessions.get(key) ?? null
    const found = SessionRowSchema.parse(this.db.prepare("SELECT id, layout FROM sessions WHERE harness = ? AND native_id = ?").get(harness, nativeId))
    let session: LookupSession | null = null
    if (found) {
      const kept = FingerprintSchema.optional().parse(this.db.prepare("SELECT fingerprint FROM marks WHERE session = ? AND name = ?").get(found.id, WRITERS))
      const parsed = kept ? SessionWritersSchema.parse(JSON.parse(kept.fingerprint)) : null
      const writers = writersOf(parsed)
      const layout = found.layout ? SessionLayoutSchema.parse(JSON.parse(found.layout)) : null
      const files = new Map<string, number>()
      if (writers.length > 1)
        for (const unit of FileUnitPathSchema.parse(this.db.prepare("SELECT u.id, u.seen_path FROM session_units su JOIN units u ON u.id = su.unit WHERE su.session = ? AND u.role = 'file'").all(found.id)))
          if (unit.seen_path) files.set(plainRecordPath(unit.seen_path), unit.id)
      session = { writers, roots: Object.entries(layout?.roots ?? {}).map(([name, path]) => ({ name, path })), files, ...parsed?.evidence?.source === "range" && parsed.evidence.upTo && { upTo: parsed.evidence.upTo, ...parsed.evidence.bound && { bound: parsed.evidence.bound } } }
    }
    this.sessions.set(key, session)
    return session
  }

  private newestWriter(unit: number): RecordWriter | null {
    const row = WriterColumnsSchema.parse(this.db.prepare("SELECT writer, writer_source FROM versions WHERE unit = ? AND writer IS NOT NULL ORDER BY seq DESC LIMIT 1").get(unit))
    return row?.writer && row.writer_source ? { version: row.writer.split(" ").at(-1)!, source: row.writer_source } : null
  }
}

interface LookupSession {
  writers: RecordWriter[]
  roots: RecordRoot[]
  /** Each file unit by its plain path as the store names it, for a session several versions wrote. */
  files: Map<string, number>
  upTo?: string
  bound?: WriterEvidence["bound"]
}

const WriterVersionSchema = z.lazy(() => z.object({ kind: VersionKindSchema, at: z.number(), size: z.number(), writer: z.string().nullable(), writer_source: z.enum(["record", "observed"]).nullable() }))
