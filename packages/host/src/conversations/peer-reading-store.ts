import { createHash, randomUUID } from "node:crypto"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import type { CopyPage } from "@mako/sessions/copy-reader"
import { EntrySchema } from "@mako/sessions/entries"
import { PAGE_ITEMS } from "../contracts/history-pages.js"
import type { Earlier, PeerPage, PeerReadingKey, PeerReadingRow } from "./peer-reading-page.js"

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
    `)
  }

  close(): void {
    this.#db.close()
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
    const first = this.#db.prepare("SELECT id,activity FROM copies WHERE retired=0 ORDER BY activity LIMIT ?")
      .all(held.size + working.size + 1).find(({ id }) => !held.has(String(id)) && !working.has(String(id)))
    if (!first) return
    if (Number(first.activity) >= cutoff) return Number(first.activity)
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
