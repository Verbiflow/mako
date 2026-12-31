import {
  cursorFailure,
  cursorPrompt,
  cursorSimulatedOpener,
  cursorTaskOpener,
} from "./cursor-presentation.js"
import { compactionEvent, event, turnFailedEvent, type TranscriptEvent } from "../events.js"
import { stat } from "node:fs/promises"
import { createHash } from "node:crypto"
import { basename, join } from "node:path"
import type { DatabaseSync, SQLOutputValue } from "node:sqlite"
import { z } from "zod"
import { titleFrom, type Thread, type DecodedEntry, type ThreadRef } from "../format.js"
import type { Entry, RecordRef } from "../entries.js"
import { type AttachmentContent, attachmentFromUrl } from "../content.js"
import { normalizeToolOutput } from "../tool-output.js"
import { todoDetails } from "../tool-plan.js"
import { CURSOR_TODO_WRITES } from "../harnesses/cursor.js"
import { READ_BUSY_TIMEOUT_MS } from "./sqlite-busy.js"
import type { NativeStores } from "../read-only-sqlite.js"
import type { KeptOutputs } from "../kept-outputs.js"
import type { NativeFile, SessionFollower, SessionUpdate } from "./types.js"
import type { SessionRecords } from "../harness-records.js"
import { onMac, onWindows } from "../platform.js"
import { EntrySink } from "../entry-sink.js"

const Header = z.lazy(() => z.object({
  composerId: z.string(),
  name: z.string().optional(),
  createdAt: z.number().optional(),
  lastUpdatedAt: z.number().optional(),
  workspaceIdentifier: z
    .object({ uri: z.object({ fsPath: z.string().optional() }).optional() })
    .optional(),
}))
const Stored = z.lazy(() => z.object({
  fullConversationHeadersOnly: z
    .array(z.object({ bubbleId: z.string() }))
    .optional(),
  modelConfig: z.object({ modelName: z.string().optional() }).optional(),
  activeCanvas: z.object({ path: z.string() }).optional(),
}))
const Image = z.lazy(() => z.object({
  filePath: z.string().optional(),
  path: z.string().optional(),
  imageUrl: z.string().optional(),
  mimeType: z.string().optional(),
}))
const Bubble = z.lazy(() => z.object({
  bubbleId: z.string(),
  type: z.number(),
  text: z.string().optional(),
  createdAt: z.string().optional(),
  thinking: z.object({ text: z.string() }).optional(),
  images: z.array(Image).optional(),
  toolFormerData: z
    .object({
      toolCallId: z.string().optional(),
      name: z.string(),
      params: z.string().optional(),
      rawArgs: z.string().optional(),
      result: z.string().optional(),
      status: z.string().optional(),
    })
    .optional()
    // A nameless record (`{ additionalData: { status } }`) sits on prompts
    // and replies alike and describes no call.
    .catch(undefined),
  // Read leniently: a field Cursor changes must not cost the whole message.
  /** Cursor wrote this user record for something the user clicked, or for a task notification. */
  isSimulatedMsg: z.boolean().optional().catch(undefined),
  /** Set on the reply Cursor produced right after it summarised everything before. */
  conversationSummary: z
    .object({ summary: z.string().optional() })
    .optional()
    .catch(undefined),
  errorDetails: z
    .object({ message: z.string().optional(), error: z.string().optional() })
    .optional()
    .catch(undefined),
}))

/** The JSON Cursor keeps in `errorDetails.error` for an error it explains. */
const ExplainedError = z.lazy(() => z.object({
  details: z.object({ title: z.string().optional(), detail: z.string().optional() }),
}))

/** A row's value as text: Cursor writes JSON, as text or as UTF-8 bytes. */
function rowText(raw: SQLOutputValue | undefined): string | undefined {
  if (raw instanceof Uint8Array) return Buffer.from(raw).toString("utf8")
  const text = z.string().safeParse(raw)
  return text.success ? text.data : undefined
}

function parseJson<T>(
  schema: z.ZodType<T>,
  raw: SQLOutputValue | undefined
): T | undefined {
  const text = rowText(raw)
  if (text === undefined) return undefined
  try {
    const result = schema.safeParse(JSON.parse(text))
    return result.success ? result.data : undefined
  } catch {
    return undefined
  }
}


/**
 * One aggregate over the header table stands in for the whole listing:
 * a header added, removed, updated or checkpointed changes it.
 */
function discoverFingerprint(db: DatabaseSync, archived: string): string | null {
  try {
    const row = db
      .prepare(
        // Archiving in Cursor moves no timestamp; the archived rows' own
        // ids are what change. A rename or a new folder rewrites the
        // header's value, which the lengths almost always show.
        `SELECT COUNT(*) AS count, MAX(lastUpdatedAt) AS updated, MAX(checkpointAt) AS checkpoint, TOTAL(CASE WHEN ${archived} THEN rowid END) AS archived, TOTAL(length(value) * rowid) AS headers FROM composerHeaders WHERE COALESCE(isSubagent,0) = 0`
      )
      .get()
    const parsed = z
      .object({
        count: z.number(),
        updated: z.number().nullable(),
        checkpoint: z.number().nullable(),
        archived: z.number(),
        headers: z.number(),
      })
      .safeParse(row)
    return parsed.success
      ? `${parsed.data.count}:${parsed.data.updated ?? 0}:${parsed.data.checkpoint ?? 0}:${parsed.data.archived}:${parsed.data.headers}`
      : null
  } catch {
    return null
  }
}

/** The header's archive flag, or a constant where this Cursor has none. */
function archiveColumn(db: DatabaseSync): string {
  try {
    return db.prepare("SELECT 1 FROM pragma_table_info('composerHeaders') WHERE name = 'isArchived'").get()
      ? "isArchived"
      : "0"
  } catch {
    return "0"
  }
}

const HeaderStamp = z.object({
  lastUpdatedAt: z.number().nullable(),
  checkpointAt: z.number().nullable(),
  isArchived: z.number().nullable(),
  name: z.string().nullable(),
  cwd: z.string().nullable(),
})

/** The header columns a row shows, read without parsing the whole value. */
const HEADER_SHOWN = "json_extract(value, '$.name') AS name, json_extract(value, '$.workspaceIdentifier.uri.fsPath') AS cwd"

const RowBytes = z.lazy(() => z.object({ bytes: z.number() }))

/** Cursor renames and re-homes a composer without moving its timestamps. */
function headerRevision(stamp: z.infer<typeof HeaderStamp>): string {
  return `${stamp.lastUpdatedAt ?? 0}:${stamp.checkpointAt ?? 0}${stamp.isArchived ? ":archived" : ""}:${JSON.stringify([stamp.name, stamp.cwd])}`
}

/**
 * How long an unchanged fingerprint answers discovery. The fingerprint
 * misses a rename that keeps the header's length; a full read this often
 * catches it.
 */
const FINGERPRINT_TRUST_MS = 30_000
/** How long the kinds of key found in the editor's database are trusted before they're listed again. */
const KEY_KINDS_TRUST_MS = 60_000
const KeyRow = z.lazy(() => z.object({ key: z.string() }))

function timestamp(value: number | undefined): string | undefined {
  return value && Number.isFinite(value) && value > 0 && value < 8.64e15
    ? new Date(value).toISOString()
    : undefined
}

/** Desktop composer IDs share one DB; the fragment is a provider-owned catalog identity. */
export class CursorDesktopStore {
  readonly root: string
  private readonly databasePath: string
  private readonly readRevisions = new Map<string, string>()
  private kinds: { at: number; list: string[] } | null = null
  private lastDiscover: { fingerprint: string; files: NativeFile[]; at: number } | null =
    null
  private lastRead: {
    path: string
    revision: string | undefined
    signatures: string[]
  } | null = null
  private readonly stores: NativeStores
  private readonly outputs: KeptOutputs | undefined

  constructor(stores: NativeStores, home: string, outputs?: KeptOutputs) {
    this.stores = stores
    this.outputs = outputs
    this.root = join(
      home,
      onMac()
        ? "Library/Application Support/Cursor/User/globalStorage"
        : onWindows()
          ? "AppData/Roaming/Cursor/User/globalStorage"
          : ".config/Cursor/User/globalStorage"
    )
    this.databasePath = join(this.root, "state.vscdb")
  }

  owns(path: string): boolean {
    return path.startsWith(`${this.databasePath}#composer:`)
  }

  /**
   * A chat's rows in the editor's database: every key of every kind that
   * names it (`composerData:<id>`, `bubbleId:<id>:…`, checkpoints, diffs).
   * Each kind is a key range the index reads directly; scanning the table
   * for the id instead takes seconds on a large database.
   */
  records(path: string): SessionRecords | null {
    const id = this.id(path)
    if (!id) return null
    const kinds = this.keyKinds()
    const where = kinds.map(() => "key = ? OR (key >= ? AND key < ?)").join(" OR ")
    const params = kinds.flatMap((kind) => [`${kind}${id}`, `${kind}${id}:`, `${kind}${id};`])
    return {
      roots: [{ name: "cursor-desktop", path: this.root }],
      files: [],
      databases: [{ path: this.databasePath, tables: [{ table: "cursorDiskKV", where: where || "0", params }] }],
    }
  }

  /**
   * Each kind of key in `cursorDiskKV`, as the text up to its first colon.
   * A skip-scan seeks once per kind, so a kind a newer Cursor adds is
   * found without Mako knowing its name.
   */
  private keyKinds(): string[] {
    if (this.kinds && Date.now() - this.kinds.at < KEY_KINDS_TRUST_MS) return this.kinds.list
    const db = this.stores.openIfReadable(this.databasePath, { timeout: READ_BUSY_TIMEOUT_MS })
    if (!db) return []
    try {
      const next = db.prepare("SELECT key FROM cursorDiskKV WHERE key > ? ORDER BY key LIMIT 1")
      const list: string[] = []
      let after = ""
      for (;;) {
        const row = KeyRow.safeParse(next.get(after))
        if (!row.success) break
        const key = row.data.key
        const colon = key.indexOf(":")
        if (colon < 0) {
          after = key
          continue
        }
        const kind = key.slice(0, colon + 1)
        list.push(kind)
        after = `${kind}\uffff`
      }
      this.kinds = { at: Date.now(), list }
      return list
    } finally {
      db.close()
    }
  }
  private id(path: string): string | undefined {
    if (!this.owns(path)) return undefined
    const id = path.slice(`${this.databasePath}#composer:`.length)
    return /^[\da-f-]{36}$/i.test(id) ? id : undefined
  }

  async discover(): Promise<NativeFile[]> {
    const storeBytes = (await stat(this.databasePath).catch(() => null))?.size
    const db = this.stores.openIfReadable(this.databasePath, { timeout: READ_BUSY_TIMEOUT_MS })
    if (!db) return []
    try {
      // A write anywhere in the database re-runs discovery; when no header
      // moved, the previous list is the answer and the aggregate is the
      // whole cost.
      const archived = archiveColumn(db)
      const fingerprint = discoverFingerprint(db, archived)
      if (
        fingerprint &&
        this.lastDiscover &&
        this.lastDiscover.fingerprint === fingerprint &&
        Date.now() - this.lastDiscover.at < FINGERPRINT_TRUST_MS
      )
        return this.lastDiscover.files
      // Headers are small, separately indexed records. Never hydrate composerData in a catalog scan.
      const files = db
        .prepare(
          `SELECT composerId, lastUpdatedAt, checkpointAt, ${archived} AS isArchived, ${HEADER_SHOWN} FROM composerHeaders WHERE COALESCE(isSubagent,0) = 0 ORDER BY lastUpdatedAt DESC LIMIT 20000`
        )
        .all()
        .flatMap((row) => {
          const parsed = HeaderStamp.extend({
            composerId: z.string().regex(/^[\da-f-]{36}$/i),
          }).safeParse(row)
          if (!parsed.success) return []
          const updated = parsed.data.lastUpdatedAt ?? 0
          const file: NativeFile = {
            path: `${this.databasePath}#composer:${parsed.data.composerId}`,
            bytes: 0,
            mtimeMs: updated,
            revision: headerRevision(parsed.data),
          }
          if (storeBytes !== undefined) file.storeBytes = storeBytes
          return [file]
        })
      if (fingerprint) this.lastDiscover = { fingerprint, files, at: Date.now() }
      return files
    } catch {
      return []
    } finally {
      db.close()
    }
  }

  /**
   * `stat` for several composers at once, in one query by the header table's key, so a write to one composer is told
   * only to the run watching it.
   */
  async statShared(paths: string[]): Promise<Map<string, NativeFile> | null> {
    const ids = new Map<string, string>()
    for (const path of paths) {
      const id = this.id(path)
      if (id) ids.set(id, path)
    }
    const info = await stat(this.databasePath).catch(() => null)
    const db = info && this.stores.openIfReadable(this.databasePath, { timeout: READ_BUSY_TIMEOUT_MS })
    if (!info || !db) return null
    try {
      const found = new Map<string, NativeFile>()
      const rows = db
        .prepare(`SELECT composerId, lastUpdatedAt, checkpointAt, ${archiveColumn(db)} AS isArchived, ${HEADER_SHOWN} FROM composerHeaders WHERE composerId IN (SELECT value FROM json_each(?)) AND COALESCE(isSubagent,0) = 0`)
        .all(JSON.stringify([...ids.keys()]))
      for (const row of rows) {
        const parsed = HeaderStamp.extend({ composerId: z.string() }).safeParse(row)
        const path = parsed.success ? ids.get(parsed.data.composerId) : undefined
        if (parsed.success && path) found.set(path, { path, bytes: 0, mtimeMs: parsed.data.lastUpdatedAt ?? 0, revision: headerRevision(parsed.data), storeBytes: info.size })
      }
      return found
    } catch {
      return null
    } finally {
      db.close()
    }
  }

  /** One composer's stamp, as `discover` lists it, so a view of it is kept until its header moves. */
  async stat(path: string): Promise<NativeFile | null> {
    const id = this.id(path)
    const info = id ? await stat(this.databasePath).catch(() => null) : null
    const db = info && this.stores.openIfReadable(this.databasePath, { timeout: READ_BUSY_TIMEOUT_MS })
    if (!id || !info || !db) return null
    try {
      const parsed = HeaderStamp.safeParse(
        db.prepare(`SELECT lastUpdatedAt, checkpointAt, ${archiveColumn(db)} AS isArchived, ${HEADER_SHOWN} FROM composerHeaders WHERE composerId = ? AND COALESCE(isSubagent,0) = 0`).get(id)
      )
      return parsed.success ? { path, bytes: 0, mtimeMs: parsed.data.lastUpdatedAt ?? 0, revision: headerRevision(parsed.data), storeBytes: info.size } : null
    } catch {
      return null
    } finally {
      db.close()
    }
  }

  /** The composer's record and its bubbles, as a read takes them: `octet_length` reads each row's size from its header, not its value. */
  async recordBytes(path: string): Promise<number | null> {
    const id = this.id(path)
    const db = id ? this.stores.openIfReadable(this.databasePath, { timeout: READ_BUSY_TIMEOUT_MS }) : null
    if (!id || !db) return null
    try {
      const row = db
        .prepare("SELECT COALESCE(SUM(octet_length(value)), 0) AS bytes FROM cursorDiskKV WHERE key = ? OR (key >= ? AND key < ?)")
        .get(`composerData:${id}`, `bubbleId:${id}:`, `bubbleId:${id};`)
      return RowBytes.safeParse(row).data?.bytes ?? null
    } catch {
      return null
    } finally {
      db.close()
    }
  }

  async peek(file: NativeFile): Promise<ThreadRef | null> {
    const id = this.id(file.path)
    if (!id) return null
    const db = this.stores.openIfReadable(this.databasePath, { timeout: READ_BUSY_TIMEOUT_MS })
    if (!db) return null
    try {
      const row = db
        .prepare(
          `SELECT value, lastUpdatedAt, checkpointAt, ${archiveColumn(db)} AS isArchived, ${HEADER_SHOWN} FROM composerHeaders WHERE composerId = ? AND COALESCE(isSubagent,0) = 0 AND length(value) <= 65536`
        )
        .get(id)
      const stamp = HeaderStamp.safeParse(row)
      const header = parseJson(Header, row?.value)
      if (!header) return null
      const ref: ThreadRef = {
        harness: "cursor",
        nativeId: id,
        path: file.path,
        title: titleFrom(header.name),
        cwd: header.workspaceIdentifier?.uri?.fsPath,
        startedAt: timestamp(header.createdAt),
        updatedAt: timestamp(header.lastUpdatedAt),
        bytes: file.bytes,
        revision: stamp.success ? headerRevision(stamp.data) : "0:0",
        // Cursor CLI cannot resume a desktop composer. It remains portable read-only history.
        resumeUnavailable:
          "Cursor desktop history continues here by copying the conversation into a new agent session.",
      }
      if (stamp.success && stamp.data.isArchived) ref.nativeArchived = true
      return ref
    } catch {
      return null
    } finally {
      db.close()
    }
  }

  createFollower(path: string): SessionFollower {
    let revision = this.readRevisions.get(path)
    let previous =
      this.lastRead?.path === path && this.lastRead.revision === revision
        ? this.lastRead.signatures
        : null
    return {
      offset: 0,
      next: async (wholeLimit?: number) => {
        const ref = await this.peek({ path, bytes: 0, mtimeMs: 0 })
        if (ref?.revision === revision)
          return { entries: [], nextByte: 0, replace: false }
        if (wholeLimit !== undefined && ((await this.recordBytes(path)) ?? 0) >= wholeLimit) return { entries: [], nextByte: 0, replace: false, reload: true }
        const thread = await this.read(path)
        if (!thread) return { entries: [], nextByte: 0, replace: false }
        revision = thread.ref.revision
        const signatures =
          this.lastRead?.path === path && this.lastRead.revision === revision
            ? this.lastRead.signatures
            : thread.entries.map(entrySignature)
        let shared = 0
        while (
          previous &&
          shared < previous.length &&
          shared < signatures.length &&
          previous[shared] === signatures[shared]
        )
          shared++
        const appended = previous !== null && shared === previous.length
        previous = signatures
        const update: SessionUpdate = {
          entries: thread.entries.slice(shared),
          nextByte: 0,
          replace: !appended,
        }
        if (!appended) update.replaceFrom = shared
        return update
      },
    }
  }

  async read(path: string): Promise<Thread | null> {
    const id = this.id(path)
    if (!id) return null
    const info = await stat(this.databasePath).catch(() => null)
    if (!info) return null
    const ref = await this.peek({ path, bytes: 0, mtimeMs: info.mtimeMs })
    if (!ref) return null
    const db = this.stores.openIfReadable(this.databasePath, { timeout: READ_BUSY_TIMEOUT_MS })
    if (!db) return null
    try {
      const composer: RecordRef = { rows: [{ table: "cursorDiskKV", key: { key: `composerData:${id}` } }] }
      const raw = db.prepare("SELECT value FROM cursorDiskKV WHERE key = ?").get(`composerData:${id}`)?.value
      const data = parseJson(Stored, raw)
      if (!data) {
        const text = rowText(raw)
        if (text === undefined)
          return { ref, entries: [{ type: "event", id: "mako:history-unavailable", record: composer, label: "History unavailable", detail: "The desktop store no longer has this conversation's record." }] }
        const unread = new EntrySink()
        unread.reading(composer)
        unread.unread("composerData", "unreadable", text)
        const thread: Thread = { ref, entries: unread.done() }
        const records = unread.unreadRecords
        if (records) thread.unread = records
        return thread
      }
      ref.model = data.modelConfig?.modelName
      const sink = new EntrySink()
      sink.reading(composer)
      let lastSummary: string | undefined
      const query = db.prepare("SELECT value FROM cursorDiskKV WHERE key = ?")
      for (const header of data.fullConversationHeadersOnly ?? []) {
        sink.reading({ rows: [{ table: "cursorDiskKV", key: { key: `bubbleId:${id}:${header.bubbleId}` } }] })
        const value = query.get(`bubbleId:${id}:${header.bubbleId}`)?.value
        const bubble = parseJson(Bubble, value)
        if (!bubble) {
          const text = rowText(value)
          if (text === undefined) sink.push({ kind: "event", label: "Message unavailable", detail: "The desktop store no longer has this message." })
          else sink.unread("bubble", "unreadable", text)
          continue
        }
        const summary = bubble.conversationSummary?.summary?.trim()
        if (summary && summary !== lastSummary)
          sink.push(desktopEvent(compactionEvent({ summary }), bubble.createdAt, bubble.bubbleId, "compaction"))
        if (summary) lastSummary = summary
        const entry = bubbleEntry(bubble, ref.model, this.outputs)
        if (entry) sink.push(entry)
        if (bubble.errorDetails)
          sink.push(desktopEvent(bubbleFailure(bubble.errorDetails), bubble.createdAt, bubble.bubbleId, "failure"))
      }
      sink.reading(composer)
      if (data.activeCanvas)
        sink.push({
          kind: "assistant",
          blocks: [
            {
              type: "attachment",
              name: basename(data.activeCanvas.path),
              mimeType: "text/x-cursor-canvas",
              source: { kind: "file", path: data.activeCanvas.path },
            },
          ],
        })
      this.readRevisions.set(path, ref.revision ?? "")
      if (this.readRevisions.size > 32)
        this.readRevisions.delete(this.readRevisions.keys().next().value!)
      const entries = sink.done()
      this.lastRead = {
        path,
        revision: ref.revision,
        signatures: entries.map(entrySignature),
      }
      return { ref, entries }
    } finally {
      db.close()
    }
  }
}

function entrySignature(entry: Entry): string {
  return createHash("sha256").update(JSON.stringify(entry)).digest("base64url")
}

function bubbleImages(images: z.infer<typeof Image>[]): AttachmentContent[] {
  return images.map((image) => {
    const path = image.filePath ?? image.path
    const name = path ? basename(path) : "Image"
    const mimeType = image.mimeType ?? "image/png"
    if (image.imageUrl) return attachmentFromUrl(name, mimeType, image.imageUrl)
    return {
      type: "attachment",
      name,
      mimeType,
      source: path
        ? { kind: "file", path }
        : {
            kind: "unavailable",
            reason: "The desktop record does not retain a readable image",
          },
    }
  })
}

function desktopEvent(marker: TranscriptEvent, at: string | undefined, record: string, fact: "compaction" | "failure"): DecodedEntry {
  return { kind: "event", id: `${record}:${fact}`, at, ...marker, source: { harness: "cursor", record } }
}

/** What an error bubble says, in the words of a failed turn; a cancelled request is a stop. */
function bubbleFailure(error: { message?: string; error?: string }): TranscriptEvent {
  const message = error.message?.trim() ?? ""
  if (/^cancel+ed$/i.test(message)) return event("Interrupted")
  const explained = explainedError(error.error)
  if (explained?.title || explained?.detail)
    return turnFailedEvent(explained.title ?? explained.detail, explained.title ? explained.detail : undefined)
  // Cursor's bare "Error" says nothing a failed turn does not.
  return message && message !== "Error" ? cursorFailure(message) : turnFailedEvent()
}

function explainedError(raw: string | undefined): { title?: string; detail?: string } | undefined {
  if (!raw) return undefined
  try {
    return ExplainedError.safeParse(JSON.parse(raw)).data?.details
  } catch {
    return undefined
  }
}

function bubbleEntry(
  bubble: z.infer<typeof Bubble>,
  model: string | undefined,
  outputs: KeptOutputs | undefined
): DecodedEntry | null {
  const attachments = bubbleImages(bubble.images ?? [])
  if (bubble.type === 1) {
    const text = bubble.text ?? ""
    const opener = cursorTaskOpener(text, bubble.bubbleId, bubble.createdAt, outputs)
    if (opener) return opener
    if (bubble.isSimulatedMsg && !attachments.length)
      return cursorSimulatedOpener(text, bubble.bubbleId, bubble.createdAt)
    return {
      kind: "user",
      id: bubble.bubbleId,
      at: bubble.createdAt,
      text: cursorPrompt(text),
      attachments,
    }
  }
  if (bubble.type !== 2) return null
  const entry: Extract<DecodedEntry, { kind: "assistant" }> = {
    kind: "assistant",
    id: bubble.bubbleId,
    at: bubble.createdAt,
    model,
    blocks: [],
  }
  if (bubble.thinking?.text)
    entry.blocks.push({ type: "thinking", text: bubble.thinking.text })
  if (bubble.text) entry.blocks.push({ type: "text", text: bubble.text })
  const tool = bubble.toolFormerData
  if (tool) {
    const input = tool.params ?? tool.rawArgs
    entry.blocks.push({
      type: "tool",
      id: tool.toolCallId ?? bubble.bubbleId,
      name: tool.name,
      input,
      output:
        tool.result !== undefined
          ? normalizeToolOutput(tool.result)
          : /complete|error|fail|cancel/i.test(tool.status ?? "")
            ? ""
            : undefined,
      error: /error|fail/i.test(tool.status ?? ""),
      canceled: /cancel/i.test(tool.status ?? ""),
      details: CURSOR_TODO_WRITES.has(tool.name)
        ? todoDetails(input)
        : undefined,
    })
  }
  entry.blocks.push(...attachments)
  return entry.blocks.length ? entry : null
}
