import { createHash } from "node:crypto"
import { linkSync, mkdirSync, rmSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { zstdCompressSync, zstdDecompressSync } from "node:zlib"
import { CHUNK_MAX_BYTES, RECORD_ASK_HASHES, currentVersions, versionChunks, type PackedChunk, type RecordBundle, type RecordRemote, type RecordUnit, type RecordVersion } from "@mako/protocol/records"
import { EntrySchema, type Entry } from "@mako/sessions/entries"
import { openReadOnly } from "@mako/sessions/read-only-sqlite"
import { SessionSettingsSchema } from "@mako/sessions/settings"
import { ThreadRefSchema } from "@mako/sessions/thread-schema"
import { z } from "zod"
import type { LiveSnapshot } from "../contracts/live-conversations.js"
import { JournalBackupStateSchema, type JournalBackupState } from "./journal-backup-state.js"
import type { JournalBackupJob, JournalBackupOutcome } from "./journal-backups.js"
import { LiveJournal } from "./live-journal.js"

/**
 * A journal's backup in the account: a record kind of Mako's own beside this device's native originals, never a
 * harness. Its native ID is the conversation's ID.
 */
export const JOURNAL_RECORDS = "mako-journal"
/** The conversation's rows, ordered and length-framed: grows by appends while what was sent stays a prefix. */
const ROWS = "rows"
/** What a restore needs beyond the rows: which session they belong to and where its base sits. */
const HEADER = "header"
/** The most chunks one version names: a bundle stays small whatever the journal's size. */
const VERSION_CHUNKS = 1024
/** The most stored bytes one upload of chunks carries. */
const PACK_BYTES = 8 * 1024 * 1024

const SessionFields = z.object({
  harness: z.string().min(1),
  nativeId: z.string().optional(),
  cwd: z.string(),
  title: z.string().optional(),
  settings: SessionSettingsSchema.optional(),
})
const BaseSourceFields = z.lazy(() => z.object({ harness: z.string(), nativeId: z.string(), path: z.string() }))
const BasePageFields = z.object({
  ref: ThreadRefSchema, checkpoint: z.number().optional(), start: z.number(), total: z.number(), hasEarlier: z.boolean(), translator: z.string().optional(),
})
const Digest = z.string().regex(/^[0-9a-f]{64}$/)
const CountRow = z.lazy(() => z.object({ n: z.number() }))

/**
 * The header a backup carries. Only the conversation's content and the binding that resumes it: requests, approvals,
 * control state, launch and ownership proofs and Mako's log stay on the device (docs/cold-journal-safety.md).
 */
export const JournalBackupHeaderSchema = z.lazy(() => z.object({
  version: z.literal(1),
  conversation: z.uuid(),
  createdAt: z.number(),
  session: SessionFields,
  threadPath: z.string().optional(),
  binding: z.object({ provider: z.string(), nativeId: z.string(), path: z.string() }).optional(),
  base: BasePageFields.nullable(),
  baseSource: BaseSourceFields.optional(),
  baseCoveredBlocks: z.number().int().nonnegative().optional(),
  baseLiveStart: z.number().int().nonnegative().optional(),
  baseSupplied: z.number().int().nonnegative().optional(),
  rows: z.object({ base: z.number().int().nonnegative(), blocks: z.number().int().nonnegative(), bytes: z.number().int().nonnegative(), sha256: Digest }),
}))
export type JournalBackupHeader = z.infer<typeof JournalBackupHeaderSchema>

export { JournalBackupStateSchema, type JournalBackupState } from "./journal-backup-state.js"

/** A journal that can't be backed up as it stands: it stays local and is looked at again once it changes. */
export class JournalNotSettled extends Error {
  override name = "JournalNotSettled"
}

const MetadataFields = z.lazy(() => z.object({
  session: SessionFields.extend({ id: z.string() }),
  createdAt: z.number(),
  threadPath: z.string().optional(),
  baseSource: BaseSourceFields.optional(),
  baseCoveredBlocks: z.number().int().nonnegative().optional(),
  baseLiveStart: z.number().int().nonnegative().optional(),
  baseSupplied: z.number().int().nonnegative().optional(),
  control: z.object({
    activeBindingId: z.string().optional(),
    bindings: z.array(z.object({ id: z.string(), provider: z.string(), nativeId: z.string().optional(), path: z.string().optional() })),
  }).optional(),
}))
const BaseRow = BasePageFields.extend({ entryRows: z.number().int().nonnegative() })
const ValueRow = z.lazy(() => z.object({ value: z.string() }))
const ContentRow = z.lazy(() => z.object({ id: z.number().int(), value: z.string() }))

/** One row as the backup frames it: the table, its index and its UTF-8 length, the bytes, a newline. */
function frame(table: "base" | "block", index: number, value: string): Buffer {
  const data = Buffer.from(value, "utf8")
  return Buffer.concat([Buffer.from(`${table}:${index}:${data.byteLength}\n`), data, Buffer.from("\n")])
}

/** A closed journal's content, read in one read transaction: its header (but for the rows' totals) and its frames. */
export interface JournalContent {
  header: Omit<JournalBackupHeader, "rows">
  counts: { base: number; blocks: number }
  frames(): Generator<Buffer>
  close(): void
}

/**
 * Reads the journal at `path` without writing it. Refuses one whose last turn's appends aren't folded in yet or that
 * keeps its base in an older single-row layout: both settle on their own and are read at their next change.
 */
export function readJournalContent(path: string, conversation: string): JournalContent {
  const { database } = openReadOnly(path)
  try {
    database.exec("BEGIN")
    const metadata = database.prepare("SELECT value FROM metadata WHERE id=1").get()
    if (!metadata) throw new JournalNotSettled("The journal has nothing saved yet.")
    const saved = MetadataFields.parse(JSON.parse(ValueRow.parse(metadata).value))
    if (saved.session.id !== conversation) throw new Error("The journal names another conversation.")
    if (database.prepare("SELECT 1 FROM block_appends LIMIT 1").get()) throw new JournalNotSettled("Its last turn is still being saved.")
    const baseRow = database.prepare("SELECT value FROM base WHERE id=1").get()
    const baseValue: unknown = baseRow ? JSON.parse(ValueRow.parse(baseRow).value) : null
    const stored = baseValue === null ? null : BaseRow.safeParse(baseValue)
    if (stored && !stored.success) throw new JournalNotSettled("Its history is kept in an older layout.")
    const page = stored?.data ?? null
    const counted = (table: string) => Number(CountRow.parse(database.prepare(`SELECT count(*) AS n FROM ${table}`).get()).n)
    // The reader takes exactly the page's rows and nothing past them (`baseRowSteps`): rows written ahead for a page
    // that isn't the journal's, or past its count, are a close's to tidy and never part of the conversation.
    const base = page?.entryRows ?? 0
    const held = Number(CountRow.parse(database.prepare("SELECT count(*) AS n FROM base_entries WHERE id < ?").get(base)).n)
    if (held !== base) throw new JournalNotSettled("Its history is still being written.")
    const blocks = counted("blocks")
    const binding = saved.control?.bindings.find(each => each.id === saved.control?.activeBindingId)
    const { harness, nativeId, cwd, title, settings } = saved.session
    const session = { harness, cwd, ...nativeId !== undefined && { nativeId }, ...title !== undefined && { title }, ...settings !== undefined && { settings } }
    const header: Omit<JournalBackupHeader, "rows"> = {
      version: 1, conversation, createdAt: saved.createdAt, session,
      ...saved.threadPath !== undefined && { threadPath: saved.threadPath },
      ...binding?.nativeId && binding.path && { binding: { provider: binding.provider, nativeId: binding.nativeId, path: binding.path } },
      base: page && BasePageFields.parse(page),
      ...saved.baseSource && { baseSource: { harness: saved.baseSource.harness, nativeId: saved.baseSource.nativeId, path: saved.baseSource.path } },
      ...saved.baseCoveredBlocks !== undefined && { baseCoveredBlocks: saved.baseCoveredBlocks },
      ...saved.baseLiveStart !== undefined && { baseLiveStart: saved.baseLiveStart },
      ...saved.baseSupplied !== undefined && { baseSupplied: saved.baseSupplied },
    }
    function* frames(): Generator<Buffer> {
      for (const [table, name, limit] of [["base_entries", "base", base], ["blocks", "block", blocks]] as const) {
        let index = 0
        for (const row of database.prepare(`SELECT id, value FROM ${table} WHERE id < ? ORDER BY id`).iterate(limit)) {
          const { id, value } = ContentRow.parse(row)
          if (id !== index) throw new JournalNotSettled(`Its ${name} rows skip from ${index - 1} to ${id}.`)
          yield frame(name, index++, value)
        }
      }
    }
    return { header, counts: { base, blocks }, frames, close: () => database.close() }
  } catch (error) {
    database.close()
    throw error
  }
}

/** Cuts a byte stream into chunks no larger than a record store's, each hashed by its plain bytes. */
class Chunks {
  readonly chunks: { hash: string; body: Buffer; size: number; codec: 0 | 1 }[] = []
  #pending: Buffer[] = []
  #pendingBytes = 0

  add(bytes: Buffer): void {
    let at = 0
    while (at < bytes.length) {
      const take = Math.min(CHUNK_MAX_BYTES - this.#pendingBytes, bytes.length - at)
      this.#pending.push(bytes.subarray(at, at + take))
      this.#pendingBytes += take
      at += take
      if (this.#pendingBytes === CHUNK_MAX_BYTES) this.#cut()
    }
  }

  end(): this {
    if (this.#pendingBytes) this.#cut()
    return this
  }

  #cut(): void {
    const plain = Buffer.concat(this.#pending)
    this.#pending = []
    this.#pendingBytes = 0
    const packed = zstdCompressSync(plain)
    const smaller = packed.length < plain.length
    this.chunks.push({ hash: createHash("sha256").update(plain).digest("hex"), body: smaller ? packed : plain, size: plain.length, codec: smaller ? 1 : 0 })
  }
}

/** The rows' bytes past `from`, cut into chunks, with the whole stream's digest and the digest of its first `from` bytes. */
function rowsFrom(content: JournalContent, from: number) {
  const whole = createHash("sha256")
  const prefix = createHash("sha256")
  const tail = createHash("sha256")
  const chunks = new Chunks()
  let bytes = 0
  for (const piece of content.frames()) {
    whole.update(piece)
    const before = Math.max(0, Math.min(piece.length, from - bytes))
    if (before) prefix.update(piece.subarray(0, before))
    if (before < piece.length) {
      chunks.add(piece.subarray(before))
      tail.update(piece.subarray(before))
    }
    bytes += piece.length
  }
  return { bytes, sha256: whole.digest("hex"), prefix: from <= bytes ? prefix.digest("hex") : undefined, tail: tail.digest("hex"), chunks: chunks.end().chunks }
}

const version = (seq: number, kind: RecordVersion["kind"], size: number, digest: string | null, hashes: readonly string[], at: number): RecordVersion =>
  ({ seq, kind, at, size, digest, tail: null, chunks: hashes.join(""), detail: null, writer: null, writerSource: null })

const bundleOf = (conversation: string, units: RecordUnit[]): RecordBundle =>
  ({ harness: JOURNAL_RECORDS, nativeId: conversation, layout: { home: "", roots: {}, paths: {} }, marks: {}, units })

/** Sends the chunks the account lacks, a pack at a time. */
async function sendChunks(remote: RecordRemote, chunks: readonly PackedChunk[], cancelled: () => boolean): Promise<number> {
  const byHash = new Map(chunks.map(chunk => [chunk.hash, chunk]))
  let sent = 0
  const hashes = [...byHash.keys()]
  for (let at = 0; at < hashes.length; at += RECORD_ASK_HASHES) {
    if (cancelled()) throw new Error("The backup was stopped.")
    const lacking = await remote.missing(hashes.slice(at, at + RECORD_ASK_HASHES))
    let pack: PackedChunk[] = []
    let packBytes = 0
    for (const hash of lacking) {
      const chunk = byHash.get(hash)
      if (!chunk) throw new Error("The account asked for a chunk this backup doesn't name.")
      if (packBytes + chunk.body.length > PACK_BYTES && pack.length) {
        await remote.putChunks(pack)
        pack = []
        packBytes = 0
      }
      pack.push(chunk)
      packBytes += chunk.body.length
      sent += chunk.body.length
    }
    if (pack.length) await remote.putChunks(pack)
  }
  return sent
}

async function pushUnit(remote: RecordRemote, conversation: string, unit: Omit<RecordUnit, "versions">, versions: RecordVersion[]): Promise<void> {
  for (const each of versions) {
    const answer = await remote.push(bundleOf(conversation, [{ ...unit, versions: [each] }]))
    if (!answer.ok) throw new JournalBackupConflict(answer.key, answer.head)
  }
}

/** The account holds versions of this backup that this device didn't send or doesn't remember sending. */
export class JournalBackupConflict extends Error {
  readonly unit: string
  readonly head: number
  constructor(unit: string, head: number) {
    super(`The account's backup of ${unit} went on elsewhere, at version ${head}.`)
    this.unit = unit
    this.head = head
  }
}

/** What one backup pass did for a journal. */
export type JournalBackupResult =
  | { state: "unchanged" }
  | { state: "verified"; backup: JournalBackupState; sent: number; appended: boolean; bytes: number }

/**
 * Backs up the closed journal at `path` and reads it back: only what the account lacks goes, as appended rows while
 * what it holds stays a prefix, and the whole backup is downloaded and hashed before the result says verified. Any
 * failure leaves the previous state, which the next pass starts from.
 */
export async function backUpJournal(input: {
  path: string
  conversation: string
  signature: string
  previous: JournalBackupState | undefined
  remote: RecordRemote
  now: () => number
  cancelled?: () => boolean
}): Promise<JournalBackupResult> {
  const { path, conversation, signature, remote, now } = input
  const cancelled = input.cancelled ?? (() => false)
  const previous = input.previous
  if (previous?.signature === signature) return { state: "unchanged" }
  const held = await heldOf(remote, conversation)
  // What this device remembers must be what the account holds: otherwise the account's copy starts over whole.
  const known = previous && held.rows === previous.rows.seq && held.header === previous.header.seq ? previous : undefined
  const content = readJournalContent(path, conversation)
  try {
    let rows = rowsFrom(content, known?.rows.bytes ?? 0)
    const appended = !!known && rows.prefix === known.rows.sha256 && rows.bytes >= known.rows.bytes
    if (known && !appended) rows = rowsFrom(content, 0)
    const header: JournalBackupHeader = { ...content.header, rows: { ...content.counts, bytes: rows.bytes, sha256: rows.sha256 } }
    const headerBytes = Buffer.from(JSON.stringify(header), "utf8")
    const headerChunks = new Chunks()
    headerChunks.add(headerBytes)
    headerChunks.end()
    const headerSha = createHash("sha256").update(headerBytes).digest("hex")
    // Written again without new rows (compacted, or opened and closed): the account holds the versions verified last.
    if (known && appended && rows.bytes === known.rows.bytes && known.header.sha256 === headerSha)
      return { state: "verified", sent: 0, appended, bytes: rows.bytes, backup: { ...known, signature, verifiedAt: now() } }
    const sent = await sendChunks(remote, [...rows.chunks, ...headerChunks.chunks], cancelled)
    const at = now()
    let rowsSeq = held.rows
    const rowsVersions: RecordVersion[] = []
    if (!appended || rows.bytes > (known?.rows.bytes ?? 0)) {
      // Past `VERSION_CHUNKS`, the rest goes as appends; only the last version's digest is the whole stream's.
      const groups: (typeof rows.chunks)[] = []
      for (let from = 0; from < rows.chunks.length; from += VERSION_CHUNKS) groups.push(rows.chunks.slice(from, from + VERSION_CHUNKS))
      if (!groups.length) groups.push([])
      let size = appended && known ? known.rows.bytes : 0
      for (const [index, group] of groups.entries()) {
        for (const chunk of group) size += chunk.size
        rowsVersions.push(version(++rowsSeq, appended || index > 0 ? "append" : "replace", size, index === groups.length - 1 ? rows.sha256 : null, group.map(chunk => chunk.hash), at))
      }
    }
    let headerSeq = held.header
    const headerVersions = known?.header.sha256 === headerSha && held.header >= 0 ? [] :
      [version(++headerSeq, "replace", headerBytes.length, headerSha, headerChunks.chunks.map(chunk => chunk.hash), at)]
    if (cancelled()) throw new Error("The backup was stopped.")
    await pushUnit(remote, conversation, { key: ROWS, role: "lines", path: null, places: null }, rowsVersions)
    await pushUnit(remote, conversation, { key: HEADER, role: "file", path: null, places: null }, headerVersions)
    // Read back from the account. An append is read from the versions it added: what precedes them is the prefix the
    // account answered verified last time, at the same versions, which it never rewrites (`planRecordImport`).
    const back = await unitVersions(remote, conversation)
    const rowsHeld = back?.get(ROWS) ?? []
    const headerHeld = back?.get(HEADER) ?? []
    if (!rowsHeld.length || !headerHeld.length) throw new Error("The account holds no backup of this journal after sending it.")
    const headerBack = await unitBytes(remote, headerHeld)
    const added = appended && known ? rowsHeld.filter(each => each.seq > known.rows.seq) : undefined
    const rowsBack = added ? await chunkBytes(remote, added.flatMap(versionChunks)) : await unitBytes(remote, rowsHeld)
    const tailOk = added && rowsHeld.at(-1)?.seq === rowsSeq && added.every(each => each.kind === "append") &&
      createHash("sha256").update(rowsBack).digest("hex") === rows.tail && rowsBack.length === rows.bytes - (known?.rows.bytes ?? 0)
    const wholeOk = !added && createHash("sha256").update(rowsBack).digest("hex") === rows.sha256 && rowsBack.length === rows.bytes
    if (!(tailOk || wholeOk) || createHash("sha256").update(headerBack).digest("hex") !== headerSha)
      throw new Error("The account's backup doesn't match the journal it was sent from.")
    return {
      state: "verified", sent, appended, bytes: rows.bytes,
      backup: { signature, rows: { bytes: rows.bytes, sha256: rows.sha256, seq: rowsSeq }, header: { sha256: headerSha, seq: headerSeq }, verifiedAt: now() },
    }
  } finally {
    content.close()
  }
}

/** Each unit's newest version the account holds: -1 for none. */
async function heldOf(remote: RecordRemote, conversation: string): Promise<{ rows: number; header: number }> {
  const held = { rows: -1, header: -1 }
  let after = ""
  for (;;) {
    const page = await remote.holdings(JOURNAL_RECORDS, conversation, after)
    for (const [key, head] of Object.entries(page.holdings)) {
      if (key === ROWS) held.rows = head
      if (key === HEADER) held.header = head
    }
    if (!page.next || page.next === after) return held
    after = page.next
  }
}

/** Every version of each unit, by key: from the head the account answers, or pulled page by page from an older gateway. */
async function unitVersions(remote: RecordRemote, conversation: string): Promise<Map<string, RecordVersion[]> | null> {
  const head = await remote.head?.(JOURNAL_RECORDS, conversation)
  if (head === null) return null
  const units = new Map<string, RecordVersion[]>()
  if (head) {
    for (const unit of head.units) units.set(unit.key, unit.versions)
    return units
  }
  let after = 0
  let any = false
  for (;;) {
    const pulled = await remote.pull(JOURNAL_RECORDS, conversation, after)
    if (!pulled) return any ? units : null
    any = true
    for (const unit of pulled.bundle.units) units.set(unit.key, [...units.get(unit.key) ?? [], ...unit.versions])
    if (!pulled.more || pulled.through <= after) return units
    after = pulled.through
  }
}

/** A unit's current bytes, each chunk decoded and checked against its hash. */
function unitBytes(remote: RecordRemote, versions: readonly RecordVersion[]): Promise<Buffer> {
  return chunkBytes(remote, currentVersions(versions).flatMap(versionChunks))
}

/** The chunks named, downloaded in order, each decoded and checked against its hash. */
async function chunkBytes(remote: RecordRemote, hashes: readonly string[]): Promise<Buffer> {
  const pieces: Buffer[] = []
  for (let at = 0; at < hashes.length;) {
    const asked = hashes.slice(at, at + RECORD_ASK_HASHES)
    const pack = await remote.readChunks(asked)
    if (!pack.length) throw new Error("The account didn't send this backup's chunks.")
    for (const [index, chunk] of pack.entries()) {
      if (chunk.hash !== asked[index]) throw new Error("The account sent a chunk this backup doesn't name.")
      const plain = chunk.codec === 1 ? zstdDecompressSync(chunk.body) : Buffer.from(chunk.body)
      if (plain.length !== chunk.size || createHash("sha256").update(plain).digest("hex") !== chunk.hash)
        throw new Error("A chunk of this backup isn't what its hash names.")
      pieces.push(plain)
    }
    at += pack.length
  }
  return Buffer.concat(pieces)
}

/** The backup as the account holds it now, downloaded whole and checked chunk by chunk; null when it holds none. */
export async function downloadBackup(remote: RecordRemote, conversation: string) {
  const units = await unitVersions(remote, conversation)
  const rowVersions = units?.get(ROWS)
  const headerVersions = units?.get(HEADER)
  if (!rowVersions?.length || !headerVersions?.length) return null
  const rows = await unitBytes(remote, rowVersions)
  const headerBytes = await unitBytes(remote, headerVersions)
  return {
    rows, rowsBytes: rows.length, rowsSha256: createHash("sha256").update(rows).digest("hex"),
    header: JournalBackupHeaderSchema.parse(JSON.parse(headerBytes.toString("utf8"))),
    headerSha256: createHash("sha256").update(headerBytes).digest("hex"),
  }
}

/** The frames of a rows stream, checked to be whole and in order. */
export function parseFrames(rows: Buffer) {
  const base: string[] = []
  const blocks: string[] = []
  let at = 0
  while (at < rows.length) {
    const newline = rows.indexOf(0x0a, at)
    if (newline < 0) throw new Error("A backup frame has no header.")
    const match = /^(base|block):(\d+):(\d+)$/.exec(rows.subarray(at, newline).toString("utf8"))
    if (!match) throw new Error("A backup frame's header isn't one this build reads.")
    const [, table, index, length] = match
    const start = newline + 1
    const end = start + Number(length)
    if (end + 1 > rows.length || rows[end] !== 0x0a) throw new Error("A backup frame runs past its length.")
    const list = table === "base" ? base : blocks
    if (Number(index) !== list.length || (table === "base" && blocks.length)) throw new Error("The backup's rows are out of order.")
    list.push(rows.subarray(start, end).toString("utf8"))
    at = end + 1
  }
  return { base, blocks }
}

const entries = (rows: readonly string[]): Entry[] => rows.map(row => EntrySchema.parse(JSON.parse(row)))
/** The entries as a journal keeps them once read: what a restore compares, as a decoder keeps no unknown field. */
const canonical = (rows: readonly string[]) => createHash("sha256").update(JSON.stringify(entries(rows))).digest("hex")

/**
 * Restores a missing journal from the account's verified backup: written as a new journal in a folder of its own beside
 * `root`, read back and compared entry by entry with the backup, and only then linked into place, which fails rather
 * than replace a journal that appeared meanwhile. The restored journal binds the native session its header names, as
 * an imported one does; requests, approvals and ownership proofs never left the device and aren't restored.
 */
export async function restoreJournal(input: { root: string; conversation: string; remote: RecordRemote }): Promise<"restored" | "none" | "present"> {
  const { root, conversation, remote } = input
  const target = join(root, `${conversation}.sqlite`)
  const backup = await downloadBackup(remote, conversation)
  if (!backup) return "none"
  const { header } = backup
  if (header.conversation !== conversation) throw new Error("The backup names another conversation.")
  if (backup.rowsSha256 !== header.rows.sha256 || backup.rowsBytes !== header.rows.bytes) throw new Error("The backup's rows don't match its header.")
  const frames = parseFrames(backup.rows)
  if (frames.base.length !== header.rows.base || frames.blocks.length !== header.rows.blocks) throw new Error("The backup's rows don't match its header.")
  const staging = join(root, ".journal-restores", conversation)
  rmSync(staging, { recursive: true, force: true })
  mkdirSync(staging, { recursive: true })
  try {
    const snapshot = restoredSnapshot(header, entries(frames.base), entries(frames.blocks))
    const journal = new LiveJournal(staging, conversation)
    try {
      if (snapshot.base) await journal.writeAhead(snapshot.base)
      journal.commit(snapshot)
    } finally {
      await journal.close()
    }
    // One file with no write-ahead log of its own: the copy that's checked is the copy that lands.
    const whole = join(staging, "whole.sqlite")
    const db = new DatabaseSync(join(staging, `${conversation}.sqlite`))
    try {
      db.exec(`VACUUM INTO '${whole.replaceAll("'", "''")}'`)
    } finally {
      db.close()
    }
    const staged = readJournalContent(whole, conversation)
    try {
      const restored = parseFrames(Buffer.concat([...staged.frames()]))
      if (canonical(restored.base) !== canonical(frames.base) || canonical(restored.blocks) !== canonical(frames.blocks))
        throw new Error("The restored journal differs from its backup.")
    } finally {
      staged.close()
    }
    try {
      linkSync(whole, target)
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "EEXIST") return "present"
      throw error
    }
    return "restored"
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

/** A conversation as its backup has it: ready, disconnected, bound to the native session it ran in. */
function restoredSnapshot(header: JournalBackupHeader, base: Entry[], blocks: Entry[]): LiveSnapshot {
  const { conversation: id, session, binding } = header
  const nativeId = binding?.nativeId ?? session.nativeId
  const path = binding?.path ?? header.threadPath
  return {
    session: {
      id, harness: session.harness, ...nativeId && { nativeId }, ...session.settings && { settings: session.settings },
      cwd: session.cwd, ...session.title !== undefined && { title: session.title },
      status: "ready", connection: "disconnected", modes: [], currentMode: null, configOptions: [],
    },
    revision: 0,
    createdAt: header.createdAt,
    ...header.threadPath !== undefined && { threadPath: header.threadPath },
    base: header.base ? { ...header.base, entries: base } : null,
    ...header.baseSource && { baseSource: header.baseSource },
    ...header.baseCoveredBlocks !== undefined && { baseCoveredBlocks: header.baseCoveredBlocks },
    ...header.baseLiveStart !== undefined && { baseLiveStart: header.baseLiveStart },
    ...header.baseSupplied !== undefined && { baseSupplied: header.baseSupplied },
    blocks,
    permissions: [],
    requests: [],
    control: {
      merges: [], transfers: [], activeBindingId: id,
      bindings: nativeId && path ? [{ id, provider: binding?.provider ?? session.harness, nativeId, path, ...session.settings && { tuning: session.settings }, coveredBlocks: blocks.length, includesBase: true }] : [],
    },
  }
}

/** One job, wherever it runs: the worker runs it against the account's link, a test against its own account. */
export async function runJournalBackupJob(job: JournalBackupJob, remote: RecordRemote, cancelled: () => boolean): Promise<JournalBackupOutcome> {
  if (job.op === "restore") return { restored: await restoreJournal({ root: job.root, conversation: job.conversation, remote }) }
  return backUpJournal({ path: job.path, conversation: job.conversation, signature: job.signature, previous: job.previous, remote, now: Date.now, cancelled })
}
