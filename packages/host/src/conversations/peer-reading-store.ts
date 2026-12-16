import { createHash, randomUUID } from "node:crypto"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import { INLINE_OUTPUT_BYTES } from "../contracts/git-workspace-search.js"
import { SYNC_WINDOW_MS } from "./sync-window.js"
import type { CopyPage } from "@mako/sessions/copy-reader"
import { EntrySchema } from "@mako/sessions/entries"
import { PAGE_ITEMS } from "../contracts/history-pages.js"
import type { Earlier, PeerPage, PeerReadingKey, PeerReadingRow } from "./peer-reading-page.js"

// No owner URL, tool payload or path is retained. Only the exact bytes a desktop opened.
const OUTPUTS = 64
const Output = z.lazy(() => z.object({
  path: z.string(), generatedSha256: z.string().regex(/^[a-f0-9]{64}$/), contents: z.string(),
  size: z.int().nonnegative().max(INLINE_OUTPUT_BYTES), binary: z.boolean(), truncated: z.literal(false),
  previewUrl: z.string().optional(), media: z.enum(["image", "pdf"]).optional(), mimeType: z.string().optional(),
  reportedBy: z.object({ thread: z.uuid(), session: z.uuid(), conversation: z.string().max(512) }).optional(),
  width: z.number().optional(), height: z.number().optional(),
}).strict())
const Mime = z.enum(["image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf"])

function outputBytes(file: z.infer<typeof Output>) {
  if (!file.binary) return !file.previewUrl && !file.mimeType && !file.media ? Buffer.from(file.contents) : undefined
  const mime = Mime.safeParse(file.mimeType).data
  if (!mime || file.contents || file.media !== (mime === "application/pdf" ? "pdf" : "image")) return
  const prefix = `data:${mime};base64,`
  if (file.previewUrl?.startsWith(prefix)) return Buffer.from(file.previewUrl.slice(prefix.length), "base64")
}

const MIB = 1024 * 1024
const PAGE_BYTES = MIB / 2
const COPY_BYTES = 4 * MIB
const COPY_PAGES = 64
const FILE_BYTES = 512 * MIB
const Stored = z.lazy(() => z.object({ body: z.string(), tail: z.number() }))
const Entries = z.lazy(() => z.array(EntrySchema).max(PAGE_ITEMS))
const Head = z.lazy(() => z.object({
  stamp: z.string(), at: z.number(), total: z.number(), bytes: z.number(), pages: z.number(),
  first: z.string(), blocks: z.number(), base: z.number(),
  revision: z.string(), epoch: z.string().nullable(), version: z.number(), complete: z.number(),
}))
type Head = z.infer<typeof Head>

/** Hash the whole tuple. Neither native paths nor conversation identifiers go in filenames or index rows. */
function digest(value: string | (string | number | undefined)[]): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex")
}

export function readingId(key: PeerReadingKey): string {
  const { account, device, generation, thread, session, conversation, harness, nativeId, parent } = key
  return digest([account, device, generation, thread, session, conversation, harness, nativeId, parent?.thread, parent?.session, parent?.conversation])
}

export function readingRevision(row: PeerReadingRow): string {
  return digest([row.revision, row.live?.epoch, row.live?.revision])
}

/**
 * Just derived pages. A new newest page replaces a generation atomically. Coordinates count backwards
 * from its end so adding an older page never changes a cursor already handed to a window.
 */
export class PeerReadingStore {
  readonly #db: DatabaseSync

  constructor(folder: string) {
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    this.#db = new DatabaseSync(join(folder, "peer-reading.db"))
    this.#db.exec(`
      PRAGMA page_size=4096;
      PRAGMA max_page_count=${FILE_BYTES / 4096};
      PRAGMA auto_vacuum=FULL;
      PRAGMA secure_delete=ON;
      PRAGMA journal_mode=DELETE;
      PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS copies (
        id TEXT PRIMARY KEY, account TEXT NOT NULL, device TEXT NOT NULL, activity INTEGER NOT NULL,
        stamp TEXT NOT NULL, at INTEGER NOT NULL, total INTEGER NOT NULL, bytes INTEGER NOT NULL, pages INTEGER NOT NULL,
        first TEXT NOT NULL, blocks INTEGER NOT NULL, base INTEGER NOT NULL,
        revision TEXT NOT NULL, epoch TEXT, version INTEGER NOT NULL, complete INTEGER NOT NULL, retired INTEGER DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS expiry ON copies(retired,activity);
      CREATE TABLE IF NOT EXISTS pages (
        id TEXT REFERENCES copies(id) ON DELETE CASCADE, tail INTEGER NOT NULL, body TEXT NOT NULL,
        PRIMARY KEY(id,tail)
      );
      CREATE TABLE IF NOT EXISTS output_bytes (
        account TEXT NOT NULL, sha TEXT NOT NULL, content BLOB NOT NULL, PRIMARY KEY(account,sha)
      );
      CREATE TABLE IF NOT EXISTS outputs (
        id TEXT REFERENCES copies(id) ON DELETE CASCADE, name TEXT NOT NULL, account TEXT NOT NULL, sha TEXT NOT NULL,
        mime TEXT, at INTEGER NOT NULL, producer TEXT REFERENCES copies(id) ON DELETE CASCADE,
        PRIMARY KEY(id,name), FOREIGN KEY(account,sha) REFERENCES output_bytes(account,sha)
      );
      CREATE INDEX IF NOT EXISTS output_refs ON outputs(account,sha);
      CREATE TRIGGER IF NOT EXISTS release_output AFTER DELETE ON outputs BEGIN
        DELETE FROM output_bytes WHERE account=OLD.account AND sha=OLD.sha
          AND NOT EXISTS (SELECT 1 FROM outputs WHERE account=OLD.account AND sha=OLD.sha);
      END;
    `)
  }

  close(): void {
    this.#db.close()
  }

  /** A replaced page generation drops its outputs by cascade. A profile enrollment never inherits another's. */
  output(row: PeerReadingRow, enrollment: string, path: string, routes: {
    current(conversation: string): PeerReadingRow | undefined
    producer(id: string): PeerReadingRow | undefined
  }, value?: string) {
    const now = Date.now()
    const id = readingId(row)
    const valid = (source: PeerReadingRow | undefined) => source && source.activity >= now - SYNC_WINDOW_MS &&
      this.head(readingId(source))?.revision === readingRevision(source)
    if (!valid(row)) return
    const name = digest([enrollment, path])
    if (value !== undefined) {
      // An owner's newer refusal invalidates even an earlier successful read.
      const parsed = value.length <= 512 * 1024 ? Output.safeParse(JSON.parse(value)).data : undefined
      const file = parsed?.path === path ? parsed : undefined
      const by = file?.reportedBy
      const child = by && routes.current(by.conversation)
      const producer = child && by?.session === child.session && by.thread === child.thread ? readingId(child) : null
      const bytes = file && outputBytes(file)
      if (!file || (by && (!producer || !valid(routes.producer(producer)))) || !bytes || bytes.length !== file.size || createHash("sha256").update(bytes).digest("hex") !== file.generatedSha256) {
        this.#db.prepare("DELETE FROM outputs WHERE id=? AND name=?").run(id, name)
        return
      }
      const account = digest(row.account)
      const sha = file.generatedSha256
      const previous = this.#db.prepare("SELECT sha,producer,at FROM outputs WHERE id=? AND name=?").get(id, name)
      if (previous?.sha === sha && previous.producer === producer && Number(previous.at) >= now - SYNC_WINDOW_MS) return
      this.#write(() => {
        if (previous) this.#db.prepare("DELETE FROM outputs WHERE id=? AND name=?").run(id, name)
        if (!this.room(false)) return
        this.#db.prepare("INSERT OR IGNORE INTO output_bytes VALUES (?,?,?)").run(account, sha, bytes)
        this.#db.prepare("INSERT INTO outputs VALUES (?,?,?,?,?,?,?)").run(id, name, account, sha, file.mimeType ?? null, now, producer)
        this.#db.exec(`DELETE FROM outputs WHERE rowid IN (SELECT rowid FROM outputs ORDER BY at DESC,rowid DESC LIMIT -1 OFFSET ${OUTPUTS})`)
      })
      return
    }
    const saved = this.#db.prepare(`SELECT sha,mime,content,producer FROM outputs JOIN output_bytes USING(account,sha)
      WHERE id=? AND name=? AND account=? AND at>=?`).get(id, name, digest(row.account), now - SYNC_WINDOW_MS)
    if (!(saved?.content instanceof Uint8Array) || saved.content.length > INLINE_OUTPUT_BYTES) return
    if (saved.producer !== null && !valid(routes.producer(String(saved.producer)))) return
    const bytes = Buffer.from(saved.content)
    const sha = createHash("sha256").update(bytes).digest("hex")
    if (sha !== saved.sha) return
    const mime = saved.mime === null ? undefined : Mime.parse(saved.mime)
    return { path, generatedSha256: sha, size: bytes.length, binary: !!mime, truncated: false, contents: mime ? "" : bytes.toString("utf8"),
      ...mime && { mimeType: mime, media: mime === "application/pdf" ? "pdf" : "image", previewUrl: `data:${mime};base64,${bytes.toString("base64")}` } }
  }

  // Retire first. Even if the process exits before reclamation, these pages cannot be read again.
  account(account?: string): void {
    this.#db.prepare("UPDATE copies SET retired=1 WHERE account<>?").run(account ? digest(account) : "")
  }

  revoke(device: string): void {
    this.#db.prepare("UPDATE copies SET retired=1 WHERE device=?").run(digest(device))
  }

  remove(id: string): void {
    this.#db.prepare("UPDATE copies SET retired=1 WHERE id=?").run(id)
  }

  /** Bound the temporary index by the copies on disk, even for a much larger owner listing. */
  retain(ids: Iterable<string>): void {
    this.#write(() => {
      this.#db.exec(`
        CREATE TEMP TABLE missing (id TEXT PRIMARY KEY) WITHOUT ROWID;
        INSERT INTO missing SELECT id FROM copies WHERE retired=0;
      `)
      const keep = this.#db.prepare("DELETE FROM missing WHERE id=?")
      for (const id of ids) keep.run(id)
      this.#db.exec(`
        UPDATE copies SET retired=1 WHERE id IN (SELECT id FROM missing);
        DROP TABLE missing;
      `)
    })
  }

  /** Drain at most one copy per turn. Work and open readers delay expiry. Withdrawal never waits. */
  prune(cutoff: number, held: ReadonlySet<string>, working: ReadonlySet<string>): number | undefined {
    const retired = this.#db.prepare("SELECT id FROM copies WHERE retired=1 LIMIT 1").get()
    if (retired) {
      this.#db.prepare("DELETE FROM copies WHERE id=?").run(retired.id)
      return 0
    }
    const output = this.#db.prepare("SELECT rowid,at FROM outputs ORDER BY at LIMIT 1").get()
    if (output && Number(output.at) < cutoff) {
      this.#db.prepare("DELETE FROM outputs WHERE rowid=?").run(output.rowid)
      return 0
    }
    const first = this.#db.prepare("SELECT id,activity FROM copies WHERE retired=0 ORDER BY activity LIMIT ?")
      .all(held.size + working.size + 1).find(({ id }) => !held.has(String(id)) && !working.has(String(id)))
    if (!first) return output && Number(output.at)
    if (Number(first.activity) >= cutoff) return Math.min(Number(first.activity), output ? Number(output.at) : Infinity)
    this.#db.prepare("DELETE FROM copies WHERE id=?").run(first.id)
    return 0
  }

  /** Activity is the owner's clock, including while the network is down. */
  touch(rows: ReadonlyMap<string, number>): void {
    const update = this.#db.prepare("UPDATE copies SET activity=? WHERE id=? AND activity<>? AND retired=0")
    this.#write(() => {
      for (const [id, activity] of rows) update.run(activity, id, activity)
    })
  }

  head(id: string): Head | undefined {
    const row = this.#db.prepare("SELECT * FROM copies WHERE id=? AND retired=0").get(id)
    return row && Head.parse(row)
  }

  /** Leave half the file for newest pages when filling older history. Never evict another recent copy for space. */
  room(earlier: boolean): boolean {
    const used = Number(this.#db.prepare("PRAGMA page_count").get()?.page_count) * 4096
    return used < (earlier ? FILE_BYTES / 2 : FILE_BYTES - MIB)
  }

  save(id: string, row: PeerReadingRow, page: PeerPage, now: number, stamp?: string): { stamp: string; next?: Earlier } | undefined {
    const held = this.head(id)
    const { identity } = page
    if (identity?.epoch && held?.epoch === identity.epoch && identity.revision < held.version) return
    if (!identity && (!held || held.stamp !== stamp || held.complete)) return
    const body = JSON.stringify(page.entries)
    const bytes = Buffer.byteLength(body)
    const { blocks, base } = page.next?.before ?? { blocks: 0, base: 0 }
    const first = identity ? digest([body, blocks, base]) : undefined
    // A restart loses the owner's token. Only the same immutable head can resume at the saved boundary.
    if (identity?.epoch && held?.epoch === identity.epoch && held.version === identity.revision && held.first === first) {
      this.#db.prepare("UPDATE copies SET revision=?, activity=? WHERE id=?").run(readingRevision(row), row.activity, id)
      const next = page.next && !held.complete ? { ...page.next, before: { blocks: held.blocks, base: held.base } } : undefined
      return { stamp: held.stamp, next }
    }
    const previous = identity ? undefined : held
    const size = (previous?.bytes ?? 0) + bytes
    const pages = (previous?.pages ?? 0) + 1
    if (bytes > PAGE_BYTES || size > COPY_BYTES || pages > COPY_PAGES || !this.room(!!previous)) return
    const next = pages < COPY_PAGES && size < COPY_BYTES ? page.next : undefined
    const tail = previous?.total ?? 0
    const total = tail + page.entries.length
    const version = previous?.stamp ?? randomUUID()
    this.#write(() => {
      if (identity && first) {
        this.#db.prepare(`INSERT OR REPLACE INTO copies
          (id,account,device,activity,stamp,at,total,bytes,pages,first,blocks,base,revision,epoch,version,complete) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
          .run(id, digest(row.account), digest(row.device), row.activity, version, now, total, size, pages, first, blocks, base,
            readingRevision(row), identity.epoch ?? null, identity.revision, Number(!next))
      } else {
        this.#db.prepare("UPDATE copies SET total=?, bytes=?, pages=?, blocks=?, base=?, complete=? WHERE id=?")
          .run(total, size, pages, blocks, base, Number(!next), id)
      }
      this.#db.prepare("INSERT INTO pages VALUES (?,?,?)").run(id, tail, body)
    })
    return { stamp: version, next }
  }

  page(id: string, key: PeerReadingKey, head: Head, before: number, limit: number): CopyPage | null {
    if (before <= 0 || before > head.total || limit <= 0) return null
    const offset = head.total - before
    const row = this.#db.prepare(`SELECT body,tail FROM pages JOIN copies USING (id)
      WHERE id=? AND stamp=? AND retired=0 AND tail<=? ORDER BY tail DESC LIMIT 1`).get(id, head.stamp, offset)
    if (!row) return null
    const { body, tail } = Stored.parse(row)
    const all = Entries.parse(JSON.parse(body))
    const end = all.length - (offset - tail)
    if (end <= 0) return null
    const entries = all.slice(Math.max(0, end - limit), end)
    return {
      header: { copy: 1, harness: key.harness, nativeId: key.nativeId ?? key.conversation,
        translator: "peer", total: head.total, stamp: head.stamp, at: head.at },
      entries, start: before - entries.length, total: head.total,
    }
  }

  #write(action: () => void): void {
    this.#db.exec("BEGIN IMMEDIATE")
    try {
      action()
      this.#db.exec("COMMIT")
    } catch (error) {
      if (this.#db.isTransaction) this.#db.exec("ROLLBACK")
      throw error
    }
  }
}
