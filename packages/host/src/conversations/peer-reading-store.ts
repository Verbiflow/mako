import { assetDigest, PEER_IMAGE } from "../contracts/retained-image.js"
import { imageReference } from "./tool-images.js"
import { journalId } from "../contracts/placed-view.js"
import { createHash, randomUUID } from "node:crypto"
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, renameSync, rmSync, statSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import { PageOutputMime as Mime } from "../contracts/live-history.js"
import { INLINE_OUTPUT_BYTES } from "../contracts/git-workspace-search.js"
import { SYNC_WINDOW_MS } from "./sync-window.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import type { CopyPage } from "@mako/sessions/copy-reader"
import { EntrySchema } from "@mako/sessions/entries"
import { PAGE_ITEMS } from "../contracts/history-pages.js"
import type { PeerRefusal } from "../contracts/host-connection.js"
import type { Earlier, PeerPage, PeerReadingKey, PeerReadingRow, PeerView } from "./peer-reading-page.js"

// No owner URL, tool payload or path is retained. Only exact verified output bytes.
const OUTPUTS = 64
const PASSIVE = 512
export const ReportedOutput = z.lazy(() => z.object({
  reportedBy: z.object({ thread: z.uuid(), session: z.uuid(), conversation: z.string().max(512) }).optional(),
}))
const Output = z.lazy(() => ReportedOutput.unwrap().extend({
  path: z.string(), generatedSha256: z.string().regex(/^[a-f0-9]{64}$/), contents: z.string(),
  size: z.int().nonnegative().max(INLINE_OUTPUT_BYTES), binary: z.boolean(), truncated: z.literal(false),
  previewUrl: z.string().optional(), media: z.enum(["image", "pdf"]).optional(), mimeType: z.string().optional(),
  width: z.number().optional(), height: z.number().optional(),
}).strict())

function outputBytes(file: z.infer<typeof Output>) {
  if (!file.binary) return !file.previewUrl && !file.mimeType && !file.media ? Buffer.from(file.contents) : undefined
  const mime = Mime.safeParse(file.mimeType).data
  if (!mime || file.contents || file.media !== (mime === "application/pdf" ? "pdf" : "image")) return
  const prefix = `data:${mime};base64,`
  if (file.previewUrl?.startsWith(prefix)) return Buffer.from(file.previewUrl.slice(prefix.length), "base64")
}

/** A file a page proves, resolved before the write that saves both. */
interface Incoming { account: string; sha: string; name: string; bytes: Uint8Array; mime: string | null; show: boolean }

/** Counts from the existing write transaction. No extra reads to measure depth. */
export interface SaveStats {
  nativeDecision?: "nativeRetained" | "nativeClipped"
  previousPages?: number
  sameHead?: boolean
  revisionChanged?: boolean
  pages?: number
  entries?: number
  complete?: boolean
  bounded?: boolean
  reused?: boolean
  skipped?: "pending" | "stamp" | "older" | "limit" | "disk"
}

const MIB = 1024 * 1024
const PAGE_BYTES = MIB / 2
const RECLAIM_PAGES = 8
const FILE_BYTES = 512 * MIB

class PinnedLog extends Error {}

// SQLite puts the primary result in the low byte of extended result codes.
export const ReadingBusy = z.lazy(() => z.union([
  z.instanceof(PinnedLog),
  z.object({ code: z.literal("ERR_SQLITE_ERROR"), errcode: z.int().refine(code => (code & 255) === 5) }),
]))

/**
 * What SQLite refuses with for the state of the file or the machine, not of the statement: busy or locked (5, 6, and
 * 15, a lock on the log it gave up on), refused access (3) or read-only (8), out of memory (7), an I/O error (10),
 * damaged (11, 26), full (13) or can't be opened (14). A statement's own error (1, a constraint, a mismatch) is a fault
 * in this code and is thrown where a test sees it.
 */
const STORE_STATES: readonly number[] = [3, 5, 6, 7, 8, 10, 11, 13, 14, 15, 26]
const StoreFailure = z.lazy(() => z.object({ code: z.literal("ERR_SQLITE_ERROR"), errcode: z.int().refine(code => STORE_STATES.includes(code & 255)) }))

/**
 * What kept the store from a read or write, for its log line: another connection holding the file (`busy`, or its log
 * pinned past what it may grow to), a file this desktop can't write to (`read-only`), a full disk, or a damaged page.
 * The first two wait for the file (`held`), the rest broke it (`failed`). Anything else, a statement's own error
 * included, is a fault in this code, and doesn't parse.
 */
export const StoreRefusal = z.lazy(() => z.union([
  z.instanceof(PinnedLog).transform(() => ({ why: "busy", outcome: "held", code: "pinned-log" }) as const),
  StoreFailure.transform(({ errcode: code }) => {
    const why = [5, 6, 15].includes(code & 255) ? "busy" : [3, 8].includes(code & 255) ? "read-only" : (code & 255) === 13 ? "full"
      : [11, 26].includes(code & 255) ? "damaged" : "unusable"
    return { why, outcome: why === "busy" || why === "read-only" ? "held" : "failed", code } as const
  }),
]))

/**
 * Owners' refusals neither of the store's files could take, kept in a database of their own beside them, which every
 * open reads before anything else: their copies are left out of every read (`readable`) whether or not the store can
 * record them yet. Like a pending withdrawal it holds digests only: no display data, plaintext identity or grant.
 * SQLite keeps each hold whole and durable (`synchronous=EXTRA`), and two hosts on one folder add theirs in turn. A
 * reason this build doesn't know (a later build's) retires its copy as any refusal does, but marks nothing, and stays
 * in the file for the build that knows it until the owner's head confirms access again, as it would lift it there.
 */
const HELD_REFUSALS = "peer-refusals-held.db"
/** At most 1 MiB, thousands of refusals: past it a refusal isn't kept, and that is logged (`holdRefusal` throws). */
const HELD_PAGES = 256
/**
 * How long a statement on the held file waits for another host's: theirs is one row, or one batch of rows, committed
 * in milliseconds, so this covers it, and a holder that's stuck stops the host's main thread for this long, not 5 s.
 */
const HELD_WAIT_MS = 100
const HELD_TABLE = "CREATE TABLE IF NOT EXISTS held (id TEXT PRIMARY KEY, account TEXT NOT NULL, device TEXT NOT NULL, reason TEXT NOT NULL) WITHOUT ROWID"
/** The reasons this build records. A hold under any other is a later build's. */
const KNOWN = "reason IN ('sharing','placement')"
/** The held file's rows as one JSON array, read and written by SQLite: no object per row on the host's heap. */
const HELD_ROWS = "json_group_array(json_array(id, account, device, reason))"
const FROM_ROWS = "SELECT value->>0, value->>1, value->>2, value->>3 FROM json_each(?)"
const HeldRows = z.lazy(() => z.object({ rows: z.string(), bad: z.int() }))
const HeldColumns = z.lazy(() => z.object({ columns: z.int(), known: z.int() }))
/** SQLite's result code on an error, the only part of one that's logged: its message might include conversation text. */
export const SqliteCode = z.lazy(() => z.object({ errcode: z.int() }).transform(({ errcode }) => errcode))
/** A file system error's code (`EBUSY`, `EPERM`): what's logged of one, never its message or path. */
const FileCode = z.lazy(() => z.object({ code: z.string() }).transform(({ code }) => code))

function openHeld(path: string, options: { readOnly?: true } = {}): DatabaseSync {
  const db = new DatabaseSync(path, options)
  try {
    db.exec(`PRAGMA busy_timeout=${HELD_WAIT_MS}; PRAGMA synchronous=EXTRA; PRAGMA max_page_count=${HELD_PAGES};`)
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

/** SQLite refusing a write because the file is read-only (8): a mode a restore or a sudo run can leave on it. */
const ReadOnlyFile = z.lazy(() => z.object({ code: z.literal("ERR_SQLITE_ERROR"), errcode: z.int().refine(code => (code & 255) === 8) }))

/**
 * Writes the held file at `path` again as one this desktop can, without the holds in `drop` (a JSON array of id and
 * reason pairs): for a file it can't write in a folder it can. The copy is made beside it and renamed over it, so a
 * crash leaves one whole file or the other. In a folder it can't write either, this throws.
 */
function remakeHeld(path: string, drop = "[]"): void {
  const next = `${path}-next`
  for (const each of [next, `${next}-journal`]) rmSync(each, { force: true })
  const old = openHeld(path, { readOnly: true })
  let rows = "[]"
  try {
    if (old.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='held'").get())
      rows = String(old.prepare(`SELECT ${HELD_ROWS} AS rows FROM held
        WHERE (id, reason) NOT IN (SELECT value->>0, value->>1 FROM json_each(?))`).get(drop)?.rows)
  } finally { old.close() }
  const db = openHeld(next)
  try {
    db.exec(HELD_TABLE)
    db.prepare(`INSERT OR REPLACE INTO held ${FROM_ROWS}`).run(rows)
  } finally { db.close() }
  renameSync(next, path)
}

/**
 * What the file system says of a held file at `path` SQLite couldn't read: `directory`, never a file; `denied`, one
 * this user may not open to read and write and whose mode it can't change (another user's); `changed`, one it couldn't
 * whose mode it has now changed (on Windows that clears the read-only attribute); nothing, when the file opens. It's
 * opened as SQLite opens it, so whatever refuses SQLite (its mode, an ACL, Windows' read-only attribute or a DACL)
 * refuses this too.
 */
function heldAccess(path: string): "directory" | "denied" | "changed" | undefined {
  try {
    if (statSync(path).isDirectory()) return "directory"
    closeSync(openSync(path, "r+"))
    return undefined
  } catch (error) {
    if (!["EACCES", "EPERM"].includes(FileCode.safeParse(error).data ?? "")) return undefined
  }
  try {
    chmodSync(path, 0o600)
    return "changed"
  } catch { return "denied" }
}

/**
 * Makes the held file at `path`, which SQLite found read-only, one this desktop can write, saying whether that took
 * the holds in `drop` from it too: its mode, where it's this user's (on Windows that clears the read-only attribute,
 * over which a rename is refused), else written again beside itself (`remakeHeld`), for another user's file in a
 * folder this one can write.
 */
function writableHeld(path: string, drop = "[]"): boolean {
  try {
    chmodSync(path, 0o600)
    return false
  } catch {
    remakeHeld(path, drop)
    return true
  }
}

function hold(path: string, id: string, account: string, device: string, reason: PeerRefusal): boolean {
  const db = openHeld(path)
  try {
    db.exec(HELD_TABLE)
    return db.prepare(`INSERT INTO held VALUES (?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET account=excluded.account, device=excluded.device, reason=excluded.reason
      WHERE reason IS NOT excluded.reason`).run(id, account, device, reason).changes !== 0
  } finally { db.close() }
}

/**
 * Keeps an owner's refusal of `key` beside the store in `folder` for its next open, saying whether it wasn't kept already.
 * For when neither of the store's files can take it, or the cache is closed: nothing reads the copy this launch, and
 * no later open reads it. A held file this desktop can't write is made writable first (`writableHeld`).
 */
export function holdRefusal(folder: string, key: PeerReadingKey, reason: PeerRefusal): boolean {
  const path = join(folder, HELD_REFUSALS)
  const row = [readingId(key), digest(key.account), digest(key.device), reason] as const
  try { return hold(path, ...row) }
  catch (error) {
    if (!ReadOnlyFile.safeParse(error).success) throw error
    writableHeld(path)
    return hold(path, ...row)
  }
}

const Stored = z.lazy(() => z.object({ body: z.string(), tail: z.number() }).optional())
const Entries = z.lazy(() => z.array(EntrySchema).max(PAGE_ITEMS))
const Head = z.lazy(() => z.object({
  reclaiming: z.number(), stamp: z.string(), at: z.number(), total: z.number(), bytes: z.number(), pages: z.number(),
  first: z.string(), blocks: z.number(), base: z.number(),
  revision: z.string(), listed: z.string().nullable(), epoch: z.string().nullable(), version: z.number(), complete: z.number(), bounded: z.number(),
}))
type Head = z.infer<typeof Head>

// Only the current authenticated run can account for the native end of
// this copy. Its first native row can also contain a suffix of live blocks.
interface NativeTail {
  floor: number
  mixed: number
  entries: number
  pages: number
  bytes: number
}

export interface SavedPrefix {
  native?: NativeTail
  resident?: [number, number]
  stamp: string
  pages: number
  headBytes: number
  displaced?: number
  /** Where the saved head itself ends below. Only the window that saved it knows. */
  cursor?: { blocks: number; base: number }
}

interface SavedPage {
  native?: NativeTail
  stamp: string
  pages: number
  next?: Earlier
  reclaim?: true
  headBytes?: number
}

interface Backfill { stamp: string; input: Earlier }

// Another window can have extended the same generation since dispatch.
export function sameBoundary(held: Head | undefined, earlier: Backfill): boolean {
  return held?.stamp === earlier.stamp && held.blocks === earlier.input.before.blocks && held.base === earlier.input.before.base
}

/** Hash the whole tuple. Neither native paths nor conversation identifiers go in filenames or index rows. */
function digest(value: string | (string | number | undefined)[]): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex")
}

export function readingId(key: PeerReadingKey): string {
  const { account, device, generation, thread, session, conversation, harness, nativeId, parent } = key
  return digest([account, device, generation, thread, session, journalId(conversation), harness, nativeId, parent?.thread, parent?.session, parent?.conversation,
    ...key.finPath ? [JSON.stringify(key.finPath)] : []])
}

/** Where the reading stands: what its owner last said changed, and a repair of the listing since, which a copy is checked again for. */
export function readingRevision(row: PeerReadingRow): string {
  return digest([row.revision, row.live?.epoch, row.live?.revision, ...row.repair ? [row.repair] : []])
}

/**
 * What the owner last said changed, without this desktop's own repairs: what a saved output and the images a saved page
 * shows depend on. A repair only means the copy is to be checked again; an owner that's off can't, and what it said
 * still holds.
 */
export function listedRevision(row: PeerReadingRow): string {
  return digest([row.revision, row.live?.epoch, row.live?.revision])
}

/**
 * Whether a saved copy still stands for what its owner last said (`listedRevision`), or is current outright
 * (`readingRevision`): an older build saves and updates copies without `listed`, so after a rollback and a later
 * upgrade a copy it updated holds a past one until its owner's conversation changes (one it saved with none is given
 * its own revision on open).
 */
export function copyListed(head: { revision: string; listed: string | null } | undefined, row: PeerReadingRow): boolean {
  return !!head && (head.listed === listedRevision(row) || head.revision === readingRevision(row))
}

/**
 * Just derived pages. A new newest page replaces a generation atomically. Coordinates count backwards
 * from its end so adding an older page never changes a cursor already handed to a window.
 */
export class PeerReadingStore {
  readonly #db: DatabaseSync
  readonly #wal: string | undefined
  readonly #held: string | undefined
  #floor = 0
  // Only a successful commit can acknowledge a show. A lost reply or a fresh installation
  // sends no hint. Limit this to two recent digests for the same personal device.
  readonly #receipts = new Map<string, { enrollment: string; account: string; known: string[]; until: number }>()

  #resetOffers() {
    this.#floor = 0
    this.#receipts.clear()
  }

  requestOutputs(row: PeerReadingRow, enrollment?: string): true | string[] | undefined {
    if (!enrollment || row.activity <= this.#floor) return
    const receipt = this.#receipts.get(row.device)
    return receipt && receipt.enrollment === enrollment && receipt.account === row.account &&
      receipt.until > Date.now() ? receipt.known : true
  }

  /** The store in `folder`; with none, an empty one in memory, for a cache that couldn't open its own and reads nothing. */
  constructor(folder?: string) {
    if (folder) mkdirSync(folder, { recursive: true, mode: 0o700 })
    const path = folder ? join(folder, "peer-reading.db") : ":memory:"
    this.#wal = folder && path + "-wal"
    this.#held = folder && join(folder, HELD_REFUSALS)
    this.#db = new DatabaseSync(path)
    try { this.#open(folder ? join(folder, "peer-withdrawals.db") : ":memory:") }
    catch (error) {
      this.#db.close()
      throw error
    }
  }

  #open(withdrawals: string): void {
    if (this.#db.prepare("PRAGMA page_count").get()?.page_count === 0)
      this.#db.exec("PRAGMA page_size=4096; PRAGMA auto_vacuum=FULL")
    // A query-only reader must not prevent a withdrawal. A reader already holding
    // the old rollback journal can prevent the mode switch until the next open.
    try { this.#db.exec("PRAGMA journal_mode=WAL") }
    catch (error) { if (!ReadingBusy.safeParse(error).success) throw error }
    this.#db.prepare("ATTACH ? AS access").run(withdrawals)
    this.#db.exec(`
      PRAGMA max_page_count=${FILE_BYTES / 4096};
      PRAGMA secure_delete=ON;
      PRAGMA main.journal_size_limit=${4 * MIB};
      CREATE TABLE IF NOT EXISTS access.pending (
        id TEXT PRIMARY KEY, account TEXT, device TEXT, reason TEXT
      ) WITHOUT ROWID;
      PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS refusals (
        id TEXT PRIMARY KEY, account TEXT NOT NULL, device TEXT NOT NULL, reason TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS copies (
        id TEXT PRIMARY KEY, account TEXT NOT NULL, device TEXT NOT NULL, activity INTEGER NOT NULL,
        stamp TEXT NOT NULL, at INTEGER NOT NULL, total INTEGER NOT NULL, bytes INTEGER NOT NULL, pages INTEGER NOT NULL,
        first TEXT NOT NULL, blocks INTEGER NOT NULL, base INTEGER NOT NULL,
        revision TEXT NOT NULL, epoch TEXT, version INTEGER NOT NULL, complete INTEGER NOT NULL, retired INTEGER DEFAULT 0, bounded INTEGER NOT NULL DEFAULT 0,
        listed TEXT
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
      CREATE TABLE IF NOT EXISTS passive (
        id TEXT NOT NULL, name TEXT NOT NULL, activity INTEGER NOT NULL, PRIMARY KEY(id,name),
        FOREIGN KEY(id,name) REFERENCES outputs(id,name) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS recent_passive ON passive(activity);
      CREATE INDEX IF NOT EXISTS output_refs ON outputs(account,sha);
      CREATE TRIGGER IF NOT EXISTS release_output AFTER DELETE ON outputs BEGIN
        DELETE FROM output_bytes WHERE account=OLD.account AND sha=OLD.sha
          AND NOT EXISTS (SELECT 1 FROM outputs WHERE account=OLD.account AND sha=OLD.sha);
      END;
    `)
    // Old copies stopped at 64 pages or 4 MiB, sometimes calling a suffix complete.
    // Keep the exact boundary. A fresh owner head must match before any continuation.
    const legacy = this.#db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='pages'").get()
    const bounded = this.#db.prepare("SELECT 1 FROM pragma_table_info('copies') WHERE name='bounded'").get()
    if (!bounded || legacy || !this.#db.prepare("PRAGMA user_version").get()?.user_version) {
      this.#write(() => {
        if (!bounded) this.#db.exec("ALTER TABLE copies ADD COLUMN bounded INTEGER NOT NULL DEFAULT 0")
        if (legacy) this.#db.exec("ALTER TABLE pages RENAME TO page_bodies")
        // Older builds address pages by distance from the newest page. Exclude any old
        // generation awaiting reclamation from that view too.
        this.#db.exec(`
          UPDATE copies SET complete=0, bounded=0 WHERE (complete=1 OR bounded=1) AND (blocks>0 OR base>0);
          CREATE TABLE IF NOT EXISTS discarded (
            id TEXT PRIMARY KEY REFERENCES copies(id) ON DELETE CASCADE, start INTEGER NOT NULL
          ) WITHOUT ROWID;
          DROP VIEW IF EXISTS pages;
          CREATE VIEW pages AS SELECT p.id, p.tail - (SELECT min(tail) FROM page_bodies WHERE id=p.id) AS tail, p.body
            FROM page_bodies p WHERE NOT EXISTS (SELECT 1 FROM discarded d WHERE d.id=p.id AND p.tail>=d.start);
          CREATE TRIGGER insert_page INSTEAD OF INSERT ON pages BEGIN
            INSERT INTO page_bodies VALUES(NEW.id, NEW.tail + coalesce((SELECT min(tail) FROM page_bodies WHERE id=NEW.id),0), NEW.body);
          END;
          CREATE TRIGGER update_page INSTEAD OF UPDATE OF body ON pages BEGIN
            UPDATE page_bodies SET body=NEW.body WHERE id=OLD.id AND tail=OLD.tail + (SELECT min(tail) FROM page_bodies WHERE id=OLD.id);
          END;
          PRAGMA user_version=1;
        `)
      })
    }
    if (!this.#db.prepare("SELECT 1 FROM pragma_table_info('copies') WHERE name='listed'").get())
      this.#write(() => this.#db.exec("ALTER TABLE copies ADD COLUMN listed TEXT"))
    this.#listOlderCopies()
    this.#db.exec("CREATE TEMP TABLE held (id TEXT PRIMARY KEY, account TEXT, device TEXT, reason TEXT) WITHOUT ROWID")
    const held = this.#readHeld()
    const noneRead = held === "unread" || (held === "damaged" && !this.#letGoOfAll())
    this.#db.exec(`CREATE TEMP VIEW readable AS SELECT * FROM copies
      WHERE retired=0 AND NOT EXISTS (SELECT 1 FROM access.pending p WHERE p.id=copies.id)
      AND NOT EXISTS (SELECT 1 FROM temp.held h WHERE h.id=copies.id)${noneRead ? " AND 0" : ""}`)
    if (held === "read") this.#recordHeld()
  }

  /**
   * Gives a copy saved before the owner's revision was kept apart from this desktop's repairs, here or by an older build
   * after a rollback, its own revision as the owner's: outside a repair the two were one, and a copy saved during one
   * will not match, so its outputs wait for the owner as they did. Looked for on every open, since an older build saves
   * copies without it, through an index of only those copies (`unlisted`, which every build keeps up), so an open reads
   * none of the others. What keeps it from finishing (another connection holding the file, a file it can't write to,
   * a full disk, a damaged page) is logged and left to the next open: meanwhile such a copy counts only by its own
   * revision (`copyListed`), and every other copy opens as it would.
   */
  /**
   * Reads the refusals kept beside the store (`holdRefusal`) into `temp.held`, which every read leaves out, saying
   * whether it could. One it couldn't read may have named any copy. A file no launch will read is damaged, and its
   * copies are let go of (`#letGoOfAll`), after which it goes; one whose failure may pass is kept, and this launch
   * reads no copy. Read: a row that isn't four strings, or a table without this build's four columns (a later
   * build's), is damage. Failed, in this order:
   * 1. SQLite's code: 11 or 26 is damage. Only a failure the file's mode or type can explain asks the file: SQLite
   *    couldn't open it (14), or found it read-only (8, as a hot journal it can't roll back is). Any other (another
   *    host holding it past `HELD_WAIT_MS`, an I/O error, no memory) passes, whatever the file's mode.
   * 2. The file (`heldAccess`): a directory at its path, or one this user can't open whose mode it can't change
   *    (another user's), is damage. One whose mode it could change is read again, once.
   * 3. That second read: still refused once the mode was changed, it's something the mode doesn't show (an ACL, a
   *    Windows DACL), so damage. Any other error (an I/O error, no memory) passes.
   */
  #readHeld(again = false): "read" | "damaged" | "unread" {
    if (!this.#held || !existsSync(this.#held)) return "read"
    try {
      const db = openHeld(this.#held)
      try {
        const { columns, known } = HeldColumns.parse(db.prepare(`SELECT count(*) AS columns,
          count(*) FILTER (WHERE name IN ('id', 'account', 'device', 'reason')) AS known FROM pragma_table_info('held')`).get())
        if (!columns) return "read"
        if (known < 4) {
          hostWarn("peer-reading", "Could not read the owners' refusals kept beside the local reading cache.", {
            correlationId: null, op: "peer-reading", stage: "held", outcome: "failed", why: "schema", code: null,
          })
          return "damaged"
        }
        // A row that isn't four strings is damage; JSON can't hold a blob, so only the others go into the array.
        const { rows, bad } = HeldRows.parse(db.prepare(`WITH rows AS (SELECT *,
            typeof(id)||typeof(account)||typeof(device)||typeof(reason) = 'texttexttexttext' AS text FROM held)
          SELECT ${HELD_ROWS} FILTER (WHERE text) AS rows, count(*) FILTER (WHERE NOT text) AS bad FROM rows`).get())
        if (!bad) {
          this.#db.prepare(`INSERT OR REPLACE INTO temp.held ${FROM_ROWS}`).run(rows)
          return "read"
        }
        hostWarn("peer-reading", "Could not read the owners' refusals kept beside the local reading cache.", {
          correlationId: null, op: "peer-reading", stage: "held", outcome: "failed", why: "damaged", code: null, count: bad,
        })
        return "damaged"
      } finally { db.close() }
    } catch (error) {
      const code = SqliteCode.safeParse(error).data ?? null
      // Only what a mode or a directory can cause asks the file: another host holding it, an I/O error that passes or
      // no memory says nothing of it, so another user's read-only file isn't taken as damage for one.
      const access = code !== null && [8, 14].includes(code & 255) ? heldAccess(this.#held) : undefined
      if (access === "changed" && !again) return this.#readHeld(true)
      const failure = StoreRefusal.safeParse(error).data
      // Refused again though its mode was changed: what refuses it isn't the mode, and won't pass.
      const unreadable = access === "directory" || access === "denied" || access === "changed"
      const damaged = unreadable || (code !== null && [11, 26].includes(code & 255))
      // Never log a database error that might include conversation text.
      ;(failure?.outcome === "held" && !unreadable ? hostLog : hostWarn)("peer-reading", "Could not read the owners' refusals kept beside the local reading cache.", {
        correlationId: null, op: "peer-reading", stage: "held", outcome: unreadable ? "failed" : failure?.outcome ?? "failed",
        why: unreadable ? access === "directory" ? "directory" : "denied" : failure?.why ?? "fault", code,
      })
      return damaged ? "damaged" : "unread"
    }
  }

  /**
   * Records the refusals held beside the store as any other, in one transaction, then takes them from the file. Ones
   * the store can't take yet stay held, their copies still left out of every read, for a later open to record. One
   * under a reason a later build added retires its copy alone, and stays.
   */
  #recordHeld(): void {
    if (!this.#db.prepare("SELECT 1 FROM temp.held LIMIT 1").get()) return
    const known = Number(this.#db.prepare(`SELECT count(*) AS n FROM temp.held WHERE ${KNOWN}`).get()?.n)
    try {
      // With nothing to record it writes nothing, so a store that can't be written still opens quietly.
      if (!known && !this.#db.prepare(`SELECT 1 FROM temp.held h
        WHERE EXISTS (SELECT 1 FROM copies c WHERE c.id=h.id AND c.retired=0) LIMIT 1`).get()) return
      this.#withdraw(() => this.#db.exec(`
        UPDATE copies SET retired=1 WHERE retired=0 AND id IN (SELECT id FROM temp.held);
        INSERT OR REPLACE INTO refusals SELECT id, account, device, reason FROM temp.held WHERE ${KNOWN};
      `), () => { if (known) this.#db.exec(`INSERT OR REPLACE INTO access.pending SELECT id, account, device, reason FROM temp.held WHERE ${KNOWN}`) })
    } catch (error) {
      const failure = StoreRefusal.safeParse(error).data
      // Never log a database error that might include conversation text.
      ;(failure?.outcome === "held" ? hostLog : hostWarn)("peer-reading", "Kept owners' refusals beside the local reading cache until its store can record them.", {
        correlationId: null, op: "peer-reading", stage: "held", outcome: failure?.outcome ?? "failed", why: failure?.why ?? "fault",
        code: failure?.code ?? SqliteCode.safeParse(error).data ?? null, count: known,
      })
      return
    }
    if (!known) return
    const recorded = String(this.#db.prepare(`SELECT json_group_array(json_array(id, reason)) AS pairs FROM temp.held WHERE ${KNOWN}`).get()?.pairs)
    this.#db.exec(`DELETE FROM temp.held WHERE ${KNOWN}`)
    this.#dropHeld(recorded)
  }

  /**
   * Takes the holds in `pairs` (a JSON array of id and reason pairs) from the file beside the store, once the store has
   * them: only those, since another host may have held one again since, for another reason. One it can't take is
   * recorded again by the next open, which changes nothing but a copy saved since, and is logged.
   */
  #dropHeld(pairs: string): void {
    if (!this.#held) return
    const held = this.#held
    const drop = () => {
      const db = openHeld(held)
      try { db.prepare("DELETE FROM held WHERE (id, reason) IN (SELECT value->>0, value->>1 FROM json_each(?))").run(pairs) }
      finally { db.close() }
    }
    try {
      try { drop() }
      catch (error) {
        if (!ReadOnlyFile.safeParse(error).success) throw error
        if (!writableHeld(held, pairs)) drop()
      }
    } catch (error) {
      hostLog("peer-reading", "Left recorded refusals beside the local reading cache for the next open.", {
        correlationId: null, op: "peer-reading", stage: "held", outcome: "held",
        code: SqliteCode.safeParse(error).data ?? FileCode.safeParse(error).data ?? null,
      })
    }
  }

  /**
   * The refusals kept beside the store are damaged, so any copy may be one an owner refused: none is read, and every
   * copy is let go of (it's only a cache), after which the file goes; saying whether they were. A store that can't let
   * them go yet reads none of them this launch, and tries again on the next open.
   */
  #letGoOfAll(): boolean {
    try {
      this.#write(() => this.#db.exec("UPDATE copies SET retired=1 WHERE retired=0"))
    } catch (error) {
      const failure = StoreRefusal.safeParse(error).data
      ;(failure?.outcome === "held" ? hostLog : hostWarn)("peer-reading", "The local reading cache reads no saved copy until it can let them go.", {
        correlationId: null, op: "peer-reading", stage: "held", outcome: failure?.outcome ?? "failed", why: failure?.why ?? "fault",
        code: failure?.code ?? SqliteCode.safeParse(error).data ?? null,
      })
      return false
    }
    // Every copy is let go of already, so a file that can't go yet (another program has it open, as Windows refuses)
    // names nothing this launch reads: the next open finds it again, and lets go of what was saved since. A directory
    // at its path goes with what's in it: the path is this store's own.
    try { if (this.#held) for (const each of [this.#held, `${this.#held}-journal`]) rmSync(each, { force: true, recursive: true }) }
    catch (error) {
      hostWarn("peer-reading", "Could not remove the damaged refusals beside the local reading cache.", {
        correlationId: null, op: "peer-reading", stage: "held", outcome: "failed", code: FileCode.safeParse(error).data ?? null,
      })
    }
    return true
  }

  #listOlderCopies(): void {
    try {
      if (!this.#db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='unlisted'").get())
        this.#write(() => this.#db.exec("CREATE INDEX unlisted ON copies(id) WHERE listed IS NULL"))
      if (this.#db.prepare("SELECT 1 FROM copies INDEXED BY unlisted WHERE listed IS NULL LIMIT 1").get())
        this.#write(() => this.#db.exec("UPDATE copies SET listed=revision WHERE listed IS NULL"))
    } catch (error) {
      const parsed = StoreRefusal.safeParse(error)
      if (!parsed.success) throw error
      const failure = parsed.data
      const log = failure.outcome === "held" ? hostLog : hostWarn
      log("peer-reading",
        `copies an older build saved keep their own revision until the reading store can be written: it is ${failure.why}`,
        { stage: "open", outcome: failure.outcome, code: failure.code, why: failure.why })
    }
  }

  /** Keep the newest passive references without displacing explicit opens. Charge one body per
   * account and digest. Only a full byte budget needs the grouped eviction pass. */
  #trim(explicit: boolean) {
    const evicted = this.#db.prepare(explicit
      ? `DELETE FROM outputs WHERE rowid IN (
        SELECT o.rowid FROM outputs o LEFT JOIN passive p USING(id,name)
        WHERE p.id IS NULL ORDER BY o.at DESC,o.rowid DESC LIMIT -1 OFFSET ${OUTPUTS})`
      : `DELETE FROM outputs WHERE (id,name) IN (
        SELECT id,name FROM passive ORDER BY activity DESC,rowid DESC LIMIT -1 OFFSET ${PASSIVE})`).run()
    if (evicted.changes) this.#receipts.clear()
    const used = Number(this.#db.prepare("SELECT sum(length(content)) AS n FROM output_bytes").get()?.n)
    if (used > OUTPUTS * INLINE_OUTPUT_BYTES) {
      // The 64 explicit files always fit. Evict whole unpinned digests in activity order.
      this.#db.exec(`WITH bodies AS (
        SELECT account,sha,length(content) AS size,max(p.id IS NULL) AS pinned,max(p.activity) AS newest
        FROM output_bytes JOIN outputs USING(account,sha) LEFT JOIN passive p USING(id,name)
        GROUP BY account,sha
      ), ranked AS (
        SELECT account,sha,sum(size) OVER (ORDER BY pinned DESC,newest DESC,account,sha) AS used FROM bodies
      )
      DELETE FROM outputs WHERE (account,sha) IN (SELECT account,sha FROM ranked WHERE used > ${OUTPUTS * INLINE_OUTPUT_BYTES})`)
      this.#receipts.clear()
    }
    this.#floor = Number(this.#db.prepare(`SELECT activity FROM passive ORDER BY activity DESC LIMIT 1 OFFSET ${PASSIVE - 1}`).get()?.activity ?? 0)
  }

  // A local hit may fill a free protected slot. It must never evict a different open file
  // or renew the original grant. When all slots are full the reference stays passive.
  /** Keeps an opened output past the passive ones' turnover. A file that can't be written now leaves it passive. */
  #promote(id: string, name: string) {
    try {
      this.#checkLog()
      const result = this.#db.prepare(`DELETE FROM passive WHERE id=? AND name=? AND
          (SELECT count(*) FROM outputs) - (SELECT count(*) FROM passive) < ${OUTPUTS}`).run(id, name)
      if (result.changes) this.#floor = 0
    } catch (error) { if (StoreRefusal.safeParse(error).data?.outcome !== "held") throw error }
  }

  close(): void {
    this.#db.close()
  }

  /** A replaced page generation drops its outputs by cascade. A profile enrollment never inherits another's. */
  output(row: PeerReadingRow, enrollment: string, path: string, routes: {
    current(conversation: string): PeerReadingRow | undefined
    producer(id: string): PeerReadingRow | undefined
  }, value?: string, preview = false) {
    const now = Date.now()
    const id = readingId(row)
    const valid = (source: PeerReadingRow | undefined) => source && source.activity >= now - SYNC_WINDOW_MS &&
      copyListed(this.head(readingId(source)), source)
    if (!valid(row)) return
    const image = assetDigest(path)
    const name = digest([enrollment, image ? imageReference(path) : path])
    if (value !== undefined) {
      // An owner's newer refusal invalidates even an earlier successful read.
      const parsed = value.length <= 512 * 1024 ? Output.safeParse(JSON.parse(value)).data : undefined
      const file = parsed?.path === path && (!image || parsed.media === "image" && parsed.generatedSha256 === image)
        ? parsed : undefined
      const by = file?.reportedBy
      const child = by && routes.current(by.conversation)
      const producer = child && by?.session === child.session && by.thread === child.thread ? readingId(child) : null
      const bytes = file && outputBytes(file)
      if (!file || (by && (!producer || !valid(routes.producer(producer)))) || !bytes || bytes.length !== file.size || createHash("sha256").update(bytes).digest("hex") !== file.generatedSha256) {
        this.#checkLog()
        if (this.#db.prepare("DELETE FROM outputs WHERE id=? AND name=?").run(id, name).changes) this.#resetOffers()
        return
      }
      const account = digest(row.account)
      const sha = file.generatedSha256
      const previous = this.#db.prepare("SELECT sha,producer,at,activity FROM outputs LEFT JOIN passive USING(id,name) WHERE id=? AND name=?").get(id, name)
      if (previous?.sha === sha && previous.producer === producer && Number(previous.at) >= now - SYNC_WINDOW_MS) {
        if (!preview && previous.activity !== null) this.#promote(id, name)
        return
      }
      this.#write(() => {
        if (previous) {
          this.#db.prepare("DELETE FROM outputs WHERE id=? AND name=?").run(id, name)
          this.#receipts.delete(row.device)
        }
        if (!this.room(false)) return
        this.#db.prepare("INSERT OR IGNORE INTO output_bytes VALUES (?,?,?)").run(account, sha, bytes)
        this.#db.prepare("INSERT INTO outputs VALUES (?,?,?,?,?,?,?)").run(id, name, account, sha, file.mimeType ?? null, now, producer)
        if (preview) this.#db.prepare("INSERT INTO passive VALUES (?,?,?)").run(id, name, row.activity)
        this.#trim(!preview)
      })
      return
    }
    const saved = this.#db.prepare(`SELECT sha,mime,content,producer,activity FROM outputs JOIN output_bytes USING(account,sha) LEFT JOIN passive USING(id,name)
      WHERE id=? AND name=? AND account=? AND at>=?`).get(id, name, digest(row.account), now - SYNC_WINDOW_MS)
    if (!(saved?.content instanceof Uint8Array) || saved.content.length > INLINE_OUTPUT_BYTES) return
    if (saved.producer !== null && !valid(routes.producer(String(saved.producer)))) return
    const bytes = Buffer.from(saved.content)
    const sha = createHash("sha256").update(bytes).digest("hex")
    if (sha !== saved.sha) return
    if (!preview && saved.activity !== null) this.#promote(id, name)
    const mime = saved.mime === null ? undefined : Mime.parse(saved.mime)
    return { path, generatedSha256: sha, size: bytes.length, binary: !!mime, truncated: false, contents: mime ? "" : bytes.toString("utf8"),
      ...mime && { mimeType: mime, media: mime === "application/pdf" ? "pdf" : "image", previewUrl: `data:${mime};base64,${bytes.toString("base64")}` } }
  }

  // Only withdrawals the body store refuses (busy, read-only, full or damaged) go to this separate file, which is
  // still written when only the body can't be. Each key has one final disposition. No display data, plaintext
  // identity or grant belongs here. A pending key cannot be read or overwritten, even after restart, until the
  // retirement commits in the body store. One this file refuses too is thrown: the window then closes the cache.
  #withdraw(apply: () => void, defer: () => void): void {
    this.#resetOffers()
    if (!this.#pending()) {
      try { return this.#write(apply) }
      catch (error) { if (!StoreRefusal.safeParse(error).success) throw error }
    }
    defer()
  }

  #pending(): boolean {
    return !!this.#db.prepare("SELECT 1 FROM access.pending LIMIT 1").get()
  }

  /** Finish a bounded batch. Clear the fence only after the main commit, so a crash
   * between the two commits can only repeat an idempotent retirement. */
  recover(): boolean {
    if (!this.#pending()) return false
    this.#db.exec("CREATE TEMP TABLE retiring AS SELECT * FROM access.pending ORDER BY id LIMIT 64")
    try {
      this.#write(() => this.#db.exec(`
        UPDATE copies SET retired=1 WHERE id IN (SELECT id FROM retiring);
        DELETE FROM refusals WHERE id IN (SELECT id FROM retiring);
        INSERT INTO refusals SELECT * FROM retiring WHERE reason IS NOT NULL;
      `))
      this.#db.exec(`DELETE FROM access.pending WHERE id IN (SELECT id FROM retiring)
        AND EXISTS (SELECT 1 FROM retiring r WHERE r.id=pending.id AND r.reason IS pending.reason)`)
    } finally { this.#db.exec("DROP TABLE retiring") }
    return this.#pending()
  }

  account(account?: string): void {
    this.#withdrawScope("account<>?", account ? digest(account) : "")
  }

  revoke(device: string): void {
    this.#withdrawScope("device=?", digest(device))
  }

  #withdrawScope(where: "account<>?" | "device=?", hash: string): void {
    // Each launch withdraws other accounts' copies: with none there, it writes nothing, so a store that can't be
    // written still opens.
    if (!this.#db.prepare(`SELECT 1 FROM copies WHERE retired=0 AND ${where} UNION ALL SELECT 1 FROM refusals WHERE ${where}
      UNION ALL SELECT 1 FROM access.pending WHERE ${where} LIMIT 1`).get(hash, hash, hash)) {
      this.#resetOffers()
      return
    }
    this.#withdraw(() => {
      this.#db.prepare(`DELETE FROM refusals WHERE ${where}`).run(hash)
      this.#db.prepare(`UPDATE copies SET retired=1 WHERE ${where}`).run(hash)
    }, () => {
      this.#db.prepare(`INSERT OR REPLACE INTO access.pending(id)
        SELECT id FROM copies WHERE retired=0 AND ${where}
        UNION SELECT id FROM refusals WHERE ${where}
        UNION SELECT id FROM access.pending WHERE ${where}`).run(hash, hash, hash)
    })
  }

  /** A stale listing can outlive a refusal and still offer a queue even without a single page. */
  refuse(key: PeerReadingKey, reason: PeerRefusal): boolean {
    if (this.refusal(key) === reason) return false
    const id = readingId(key)
    this.#refuse(id, digest(key.account), digest(key.device), reason)
    // Recorded now, a hold of an earlier refusal of the same copy is older and goes, or the next open would record it.
    this.#lift(id)
    return true
  }

  #refuse(id: string, account: string, device: string, reason: PeerRefusal): void {
    this.#withdraw(() => {
      this.#retire(id)
      this.#db.prepare("INSERT OR REPLACE INTO refusals VALUES (?,?,?,?)").run(id, account, device, reason)
    }, () => this.#db.prepare("INSERT OR REPLACE INTO access.pending VALUES (?,?,?,?)").run(id, account, device, reason))
  }

  refusal(key: PeerReadingKey): PeerRefusal | undefined {
    const id = readingId(key)
    const row = this.#db.prepare(`SELECT reason FROM access.pending WHERE id=?
      UNION ALL SELECT reason FROM temp.held WHERE id=? AND reason IN ('sharing','placement')
      UNION ALL SELECT reason FROM refusals WHERE id=? LIMIT 1`).get(id, id, id)
    if (row?.reason) return row.reason === "sharing" ? "sharing" : "placement"
  }

  /**
   * Read only listed identities. A pending withdrawal shadows the main row even when it clears the reason, and a
   * refusal held beside the store, newer than either, shadows the main row.
   */
  refusals(ids: readonly string[]): Map<string, PeerRefusal> {
    const found = new Map<string, PeerRefusal>()
    if (!ids.length) return found
    const query = this.#db.prepare(`SELECT keys.value AS id,
      CASE WHEN pending.id IS NOT NULL THEN pending.reason WHEN held.id IS NOT NULL THEN held.reason ELSE stored.reason END AS reason
      FROM json_each(?) AS keys
      LEFT JOIN access.pending AS pending ON pending.id = keys.value
      LEFT JOIN temp.held AS held ON held.id = keys.value AND held.reason IN ('sharing','placement')
      LEFT JOIN refusals AS stored ON stored.id = keys.value
      WHERE pending.reason IS NOT NULL OR (pending.id IS NULL AND (held.id IS NOT NULL OR stored.reason IS NOT NULL))`)
    for (let start = 0; start < ids.length; start += 512) {
      for (const row of query.all(JSON.stringify(ids.slice(start, start + 512))))
        if (row.reason) found.set(String(row.id), row.reason === "sharing" ? "sharing" : "placement")
    }
    return found
  }

  /** Takes a hold of `id` this open read from beside the store, under any reason, from it and from the file. */
  #lift(id: string): boolean {
    const lifted = this.#db.prepare("DELETE FROM temp.held WHERE id=? RETURNING reason").get(id)
    if (lifted) this.#dropHeld(JSON.stringify([[id, lifted.reason]]))
    return !!lifted
  }

  /**
   * The owner's head says this desktop may read `id` again, saying whether that lifted a refusal. It's newer than any
   * hold of it, so it lifts one this open couldn't record too, under a reason a later build added included.
   */
  confirmed(id: string): boolean {
    const lifted = this.#lift(id)
    if (this.#db.prepare("SELECT 1 FROM access.pending WHERE id=?").get(id))
      return this.#db.prepare("UPDATE access.pending SET reason=NULL WHERE id=? AND reason IS NOT NULL").run(id).changes !== 0 || lifted
    // Every head an owner sends confirms its access: with no refusal to clear it writes nothing, so a store that can't
    // be written keeps serving.
    if (!this.#db.prepare("SELECT 1 FROM refusals WHERE id=?").get(id)) return lifted
    try {
      if (!this.#db.isTransaction) this.#checkLog()
      return this.#db.prepare("DELETE FROM refusals WHERE id=?").run(id).changes !== 0
    } catch (error) {
      // A file another connection holds, or one this desktop can't write to, takes it in the withdrawals file.
      if (StoreRefusal.safeParse(error).data?.outcome !== "held" || this.#db.isTransaction) throw error
      return this.#db.prepare("INSERT INTO access.pending(id) SELECT id FROM refusals WHERE id=?").run(id).changes !== 0
    }
  }

  remove(id: string): void {
    this.#withdraw(() => {
      this.confirmed(id)
      this.#retire(id)
    }, () => this.#db.prepare("INSERT OR REPLACE INTO access.pending(id) VALUES (?)").run(id))
  }

  #retire(id: string): void {
    this.#db.prepare("UPDATE copies SET retired=1 WHERE id=?").run(id)
  }

  /** A narrower reading scope drops the body without lifting an owner's refusal. */
  retire(id: string): void {
    this.#withdraw(() => this.#retire(id), () => this.#db.prepare(`INSERT OR IGNORE INTO access.pending
      SELECT ?,account,device,reason FROM (SELECT 1) LEFT JOIN refusals ON id=?`).run(id, id))
  }

  /** Stage the complete restore once. An interrupted iterator must leave no withdrawals. */
  retain(ids: Iterable<string>): void {
    this.#db.exec("CREATE TEMP TABLE missing (id TEXT PRIMARY KEY) WITHOUT ROWID")
    try {
      this.#db.exec(`
        INSERT INTO missing SELECT id FROM copies WHERE retired=0;
        INSERT OR IGNORE INTO missing SELECT id FROM refusals;
        INSERT OR IGNORE INTO missing SELECT id FROM access.pending;
      `)
      const keep = this.#db.prepare("DELETE FROM missing WHERE id=?")
      for (const id of ids) keep.run(id)
      // With nothing to withdraw it writes nothing, so a store that can't be written keeps serving.
      if (!this.#db.prepare("SELECT 1 FROM missing LIMIT 1").get()) {
        this.#resetOffers()
        return
      }
      this.#withdraw(() => this.#db.exec(`
        UPDATE copies SET retired=1 WHERE id IN (SELECT id FROM missing);
        DELETE FROM refusals WHERE id IN (SELECT id FROM missing);
      `), () => this.#db.exec("INSERT OR REPLACE INTO access.pending(id) SELECT id FROM missing"))
    } finally { this.#db.exec("DROP TABLE missing") }
  }

  // A withdrawal closes every cursor immediately. Never cascade a long transcript
  // through one synchronous DELETE, even on expiry or replacement.
  #discard(id: string, start: number): boolean {
    const removed = this.#db.prepare(`DELETE FROM page_bodies WHERE rowid IN
      (SELECT rowid FROM page_bodies WHERE id=? AND tail>=? ORDER BY tail DESC LIMIT ?)`)
      .run(id, start, RECLAIM_PAGES)
    return removed.changes === RECLAIM_PAGES
  }

  #expire(id: string): void {
    this.#resetOffers()
    this.#write(() => {
      if (this.#discard(id, Number.MIN_SAFE_INTEGER)) this.#retire(id)
      else this.#db.prepare("DELETE FROM copies WHERE id=?").run(id)
    })
  }

  /** Drain at most one batch per turn. Work and open readers delay expiry. Withdrawal never waits. */
  prune(cutoff: number, held: ReadonlySet<string>, working: ReadonlySet<string>): number | undefined {
    this.#checkLog()
    const retired = this.#db.prepare("SELECT id FROM copies WHERE retired=1 LIMIT 1").get()
    if (retired) {
      this.#expire(String(retired.id))
      return 0
    }
    const old = this.#db.prepare("SELECT id,start FROM discarded LIMIT 1").get()
    if (old) {
      this.#write(() => {
        if (!this.#discard(String(old.id), Number(old.start)))
          this.#db.prepare("DELETE FROM discarded WHERE id=? AND start=?").run(old.id, old.start)
      })
      return 0
    }
    const output = this.#db.prepare("SELECT rowid,at FROM outputs ORDER BY at LIMIT 1").get()
    if (output && Number(output.at) < cutoff) {
      this.#resetOffers()
      this.#db.prepare("DELETE FROM outputs WHERE rowid=?").run(output.rowid)
      return 0
    }
    const first = this.#db.prepare("SELECT id,activity FROM copies WHERE retired=0 ORDER BY activity LIMIT ?")
      .all(held.size + working.size + 1).find(({ id }) => !held.has(String(id)) && !working.has(String(id)))
    if (!first) return output && Number(output.at)
    if (Number(first.activity) >= cutoff) return Math.min(Number(first.activity), output ? Number(output.at) : Infinity)
    this.#expire(String(first.id))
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
    const row = this.#db.prepare(`SELECT *, EXISTS (
      SELECT 1 FROM discarded d WHERE d.id=r.id AND d.start < r.total+r.blocks+r.base+
        (SELECT min(tail) FROM page_bodies WHERE id=r.id)
    ) AS reclaiming FROM readable r WHERE id=?`).get(id)
    return row && Head.parse(row)
  }

  /** Keep half the file for heads. A long copy also leaves room in the older half
   * for another copy its size, including an allowance for tiny indexed pages. */
  room(earlier: boolean, held?: Pick<Head, "bytes" | "pages" | "reclaiming">): boolean {
    const used = Number(this.#db.prepare("PRAGMA page_count").get()?.page_count) * 4096
    if (!earlier) return used < FILE_BYTES - MIB
    // After clipping an unproved suffix, wait for prune to free its keys.
    if (held?.reclaiming) return false
    const share = held ? held.bytes + held.pages * 512 : 0
    return used + share + 2 * PAGE_BYTES < FILE_BYTES / 2
  }

  // The held head and the new one both reach into the native base, so every
  // older saved row is a resident base row the owner has just proved unchanged.
  // Replace the head. Rows it gave up move below it, joining the next page when
  // they fit. Undefined starts a new generation; false lost a race to a writer.
  #overBase(id: string, row: PeerReadingRow, held: Head, cursor: { blocks: number; base: number }, version: number,
    size: number, first: string, body: string, moved: number, now: number, incoming: readonly Incoming[]) {
    const head = Stored.parse(this.#db.prepare("SELECT tail,body FROM page_bodies WHERE id=? ORDER BY tail LIMIT 1").get(id))
    if (!head) return
    const old = Entries.parse(JSON.parse(head.body))
    // The saved rows below the head must end exactly where the old head began.
    if (moved < 0 || moved > old.length || held.base + held.total - old.length !== cursor.base) return
    const origin = head.tail + old.length - moved - size
    const below = head.tail + old.length - moved
    let rows = moved ? JSON.stringify(old.slice(0, moved)) : undefined
    let joined: number | undefined
    let bytes = held.bytes - Buffer.byteLength(head.body) + Buffer.byteLength(body) + (rows ? Buffer.byteLength(rows) : 0)
    let pages = held.pages + Number(!!rows)
    if (rows) {
      const second = Stored.parse(this.#db.prepare("SELECT tail,body FROM page_bodies WHERE id=? AND tail=?").get(id, head.tail + old.length))
      const next = second && Entries.parse(JSON.parse(second.body))
      const combined = next && next.length + moved <= PAGE_ITEMS ? JSON.stringify([...next, ...old.slice(0, moved)]) : undefined
      if (second && combined && Buffer.byteLength(combined) <= PAGE_BYTES) {
        bytes += Buffer.byteLength(combined) - Buffer.byteLength(second.body) - Buffer.byteLength(rows)
        rows = combined
        joined = second.tail
        pages--
      }
    }
    if (!this.room(true, { ...held, bytes, pages, reclaiming: 0 })) return
    const total = held.total - old.length + size + moved
    const stamp = randomUUID()
    const ok = this.#write(() => {
      const updated = this.#db.prepare(`UPDATE copies SET stamp=?, at=?, activity=?, first=?, revision=?, listed=?, version=?, bytes=?, pages=?, total=?
        WHERE id=? AND stamp=? AND pages=? AND retired=0
        AND NOT EXISTS (SELECT 1 FROM access.pending WHERE id=?) AND NOT EXISTS (SELECT 1 FROM refusals WHERE id=?)`)
        .run(stamp, now, row.activity, first, readingRevision(row), listedRevision(row), version, bytes, pages, total, id, held.stamp, held.pages, id, id)
      if (!updated.changes) return false
      this.#db.prepare("DELETE FROM outputs WHERE id=? OR producer=?").run(id, id)
      this.#db.prepare("DELETE FROM page_bodies WHERE id=? AND tail IN (?,?)").run(id, head.tail, joined ?? head.tail)
      this.#db.prepare("INSERT INTO page_bodies VALUES(?,?,?)").run(id, origin, body)
      if (rows) this.#db.prepare("INSERT INTO page_bodies VALUES(?,?,?)").run(id, below, rows)
      this.#attach(id, row, incoming, now)
      return true
    })
    if (!ok) return false
    this.#receipts.delete(row.device)
    if (!incoming.length) this.#floor = 0
    return { stamp, pages, total }
  }

  // Read just the old head and, when it fits, the adjacent short page. The
  // owner has proved every displaced entry immutable at this new revision.
  // Positions count from the newest entry, so the old head's older end is the
  // fixed point: displaced entries end there and the new head ends where they begin.
  #shift(id: string, held: Head, first: NonNullable<z.infer<typeof Stored>>, size: number, count: number, bytes: number, clipping: boolean, native?: NativeTail) {
    const entries = Entries.parse(JSON.parse(first.body))
    const above = entries.length
    if (count > above) return
    const moved = entries.slice(0, count)
    const tail = first.tail + above - count
    const origin = tail - size
    let body = JSON.stringify(moved)
    let pages = held.pages + 1
    let total = held.total - above + size + count
    let blocks = held.blocks
    let base = held.base
    if (!clipping && held.pages > 1 + (native?.pages ?? 0)) {
      const third = held.pages > 2 ? this.#db.prepare("SELECT tail FROM page_bodies WHERE id=? ORDER BY tail LIMIT 1 OFFSET 2").get(id) : undefined
      const length = Number(third?.tail ?? first.tail + held.total) - first.tail - above
      if (length + count <= PAGE_ITEMS) {
        const second = Stored.parse(this.#db.prepare("SELECT tail,body FROM page_bodies WHERE id=? AND tail=?").get(id, first.tail + above))
        if (!second) return
        const previous = Entries.parse(JSON.parse(second.body))
        if (previous.length !== length) return
        const combined = JSON.stringify([...previous, ...moved])
        if (Buffer.byteLength(combined) <= PAGE_BYTES) {
          body = combined
          bytes -= Buffer.byteLength(second.body)
          pages--
        }
      }
    }
    const merge = pages === held.pages
    bytes += Buffer.byteLength(body)
    let drop: number | undefined
    if (!clipping && !this.room(true, { ...held, reclaiming: 0 })) {
      // Invert the oldest page using its actual split. Once a copy is
      // complete the stored cursor is zero even when the live floor isn't.
      const last = Stored.parse(this.#db.prepare("SELECT tail,body FROM page_bodies WHERE id=? AND tail<? ORDER BY tail DESC LIMIT 1").get(id, first.tail + held.total))
      if (!last || last.tail <= first.tail + (merge ? above : 0)) return
      const removed = Entries.parse(JSON.parse(last.body)).length
      if (last.tail + removed !== first.tail + held.total) return
      drop = last.tail
      total -= removed
      const size = Buffer.byteLength(last.body)
      const saved = Math.min(native?.entries ?? 0, removed)
      base += saved
      blocks += removed - saved
      if (native) native = native.pages === 1 ? undefined : {
        ...native, entries: native.entries - saved, pages: native.pages - 1, bytes: native.bytes - size,
      }
      bytes -= size
      pages--
    }
    if (Buffer.byteLength(body) > PAGE_BYTES) return
    return { origin, tail, body, pages, total, blocks, base, bytes, merge, drop, native, through: first.tail + (merge ? above : 0) }
  }

  // A live proof never vouches for catalog reads. Keep the live part of a
  // mixed row and fence the remaining bodies until bounded cleanup runs.
  #clip(id: string, held: Head, native: NativeTail) {
    const first = Number(this.#db.prepare("SELECT min(tail) AS start FROM page_bodies WHERE id=?").get(id)?.start)
    const end = first + held.total - native.entries
    let keep: string | undefined
    if (native.mixed) {
      const row = Stored.parse(this.#db.prepare("SELECT tail,body FROM page_bodies WHERE id=? AND tail=?").get(id, end - native.mixed))
      if (!row) return
      const entries = Entries.parse(JSON.parse(row.body))
      if (entries.length <= native.mixed) return
      keep = JSON.stringify(entries.slice(-native.mixed))
    }
    return { end, keep, tail: end - native.mixed }
  }

  /** The owner confirmed the saved head's own view is current. Take the new listing
   * revision without a body, and continue an unfinished copy at its saved cursor. */
  unchanged(id: string, row: PeerReadingRow, stamp: string, view: PeerView, stats?: SaveStats): SavedPage | undefined {
    const held = this.head(id)
    if (stats) stats.previousPages = held?.pages ?? 0
    if (!held || held.stamp !== stamp || held.epoch !== view.epoch || held.version !== view.revision) return
    const written = this.#write(() => this.#db.prepare(`UPDATE copies SET revision=?, listed=?, activity=? WHERE id=? AND stamp=? AND pages=? AND retired=0
      AND NOT EXISTS (SELECT 1 FROM access.pending WHERE id=?) AND NOT EXISTS (SELECT 1 FROM refusals WHERE id=?)`)
      .run(readingRevision(row), listedRevision(row), row.activity, id, stamp, held.pages, id, id).changes > 0)
    if (!written) return
    if (stats) Object.assign(stats, { sameHead: true, revisionChanged: false, reused: true, pages: held.pages, entries: held.total,
      complete: !!held.complete, bounded: !!held.bounded })
    return { stamp, pages: held.pages, next: held.complete || held.bounded ? undefined :
      { kind: "earlier", token: view.token, before: { blocks: held.blocks, base: held.base } } }
  }

  save(id: string, row: PeerReadingRow, page: PeerPage, now: number, earlier?: Backfill, enrollment?: string, stats?: SaveStats, prefix?: SavedPrefix): SavedPage | undefined {
    function skip(reason: SaveStats["skipped"]) {
      if (stats) stats.skipped = reason
      return undefined
    }
    if (page.rosterOnly || this.#db.prepare("SELECT 1 FROM access.pending WHERE id=?").get(id)) return skip("pending")
    const held = this.head(id)
    if (stats) stats.previousPages = held?.pages ?? 0
    const { identity } = page
    if (identity?.epoch && held?.epoch === identity.epoch && identity.revision < held.version) return skip("older")
    if (!identity && (!held || !earlier || !sameBoundary(held, earlier) || held.complete || held.bounded)) return skip("stamp")
    const body = JSON.stringify(page.entries)
    const bytes = Buffer.byteLength(body)
    const { blocks, base } = page.next?.before ?? { blocks: 0, base: 0 }
    const first = identity ? digest([body, blocks, base]) : undefined
    // A restart loses the owner's token. Only the same immutable head can resume at the saved boundary.
    const reuse = identity?.epoch && held?.epoch === identity.epoch && held.version === identity.revision && held.first === first
      ? held : undefined
    if (stats && identity && held) {
      stats.sameHead = held.first === first
      stats.revisionChanged = held.version !== identity.revision || held.epoch !== identity.epoch
    }
    // The owner certified every earlier live block below this exact boundary.
    // Replace the head and any displaced entries. A new stamp retires all open readers and
    // neither explicit nor passive file references can cross this change. Files this very
    // page proves are saved with it.
    const count = prefix?.displaced ?? 0
    const tailInfo = prefix?.native
    // Either head can hold fewer than PAGE_ITEMS entries when long messages fill
    // the owner's character budget first. Count the saved head's own entries.
    const top = prefix && first && identity?.epoch && held?.epoch === identity.epoch && identity.revision > held.version &&
      held.stamp === prefix.stamp && held.pages === prefix.pages && (held.pages > 1 || count > 0) && page.next
      ? Stored.parse(this.#db.prepare("SELECT tail,body FROM page_bodies WHERE id=? ORDER BY tail LIMIT 1").get(id)) : undefined
    const above = top ? Entries.parse(JSON.parse(top.body)).length : 0
    // Native rows replace the covered live prefix. The saved total counts
    // display entries, while blocks is an absolute journal coordinate.
    const boundary = above + blocks - count - (held?.total ?? 0) + (tailInfo?.entries ?? 0)
    if (top && prefix && first && identity?.epoch && held && page.next && held.base + (tailInfo?.entries ?? 0) === base &&
        boundary === (tailInfo?.floor ?? held.blocks) && (held.complete || held.blocks === boundary) &&
        boundary >= 0 && boundary < blocks && page.entries.length > 0 &&
        count >= 0 && count <= above && bytes <= PAGE_BYTES) {
      if (!this.room(false)) return skip("disk")
      const native = tailInfo && prefix.resident?.[0] === boundary && prefix.resident[1] <= held.base ? tailInfo : undefined
      const clip = tailInfo && !native ? this.#clip(id, held, tailInfo) : undefined
      const span = { ...held, blocks: boundary }
      if (clip && tailInfo) {
        span.base = base
        span.total -= tailInfo.entries
        span.pages -= tailInfo.pages - Number(!!clip.keep)
        span.bytes -= tailInfo.bytes - Buffer.byteLength(clip.keep ?? "")
      }
      const replaced = span.bytes - prefix.headBytes + bytes
      const shift = count ? this.#shift(id, span, top, page.entries.length, count, replaced, !!clip, native) : undefined
      if ((shift || !count) && (!tailInfo || native || clip)) {
        const stamp = randomUUID()
        const { pages, total } = shift ?? { pages: span.pages, total: span.total - above + page.entries.length }
        const size = shift?.bytes ?? replaced
        const complete = !clip && !!held.complete && shift?.drop === undefined
        const bounded = !clip && !!held.bounded && shift?.drop === undefined
        const cursor = complete ? { blocks: 0, base: 0 } : { blocks: shift?.blocks ?? boundary, base: shift?.base ?? span.base }
        const incoming = this.#offered(row, page, now, enrollment)
        const ok = this.#write(() => {
          const updated = this.#db.prepare(`UPDATE copies SET stamp=?, at=?, activity=?, first=?, revision=?, listed=?, version=?, bytes=?, bounded=?, complete=?,
            pages=?, total=?, blocks=?, base=? WHERE id=? AND stamp=? AND pages=? AND retired=0
            AND NOT EXISTS (SELECT 1 FROM access.pending WHERE id=?) AND NOT EXISTS (SELECT 1 FROM refusals WHERE id=?)`)
            .run(stamp, now, row.activity, first, readingRevision(row), listedRevision(row), identity.revision, size, Number(bounded), Number(complete), pages, total, cursor.blocks, cursor.base,
              id, held.stamp, held.pages, id, id)
          if (!updated.changes) return false
          this.#db.prepare("DELETE FROM outputs WHERE id=? OR producer=?").run(id, id)
          if (clip) {
            if (clip.keep) this.#db.prepare("UPDATE page_bodies SET body=? WHERE id=? AND tail=?").run(clip.keep, id, clip.tail)
            this.#db.prepare("INSERT OR REPLACE INTO discarded VALUES(?,?)").run(id, clip.end)
          }
          if (shift) {
            this.#db.prepare("DELETE FROM page_bodies WHERE id=? AND tail<=?").run(id, shift.through)
            if (shift.drop !== undefined) this.#db.prepare("DELETE FROM page_bodies WHERE id=? AND tail=?").run(id, shift.drop)
            this.#db.prepare("INSERT INTO page_bodies VALUES(?,?,?),(?,?,?)").run(id, shift.origin, body, id, shift.tail, shift.body)
          } else {
            // The new head starts where the old one did. Its older end stays put, so a
            // head of a different length moves its own position, never another page's.
            this.#db.prepare("UPDATE page_bodies SET tail=?, body=? WHERE id=? AND tail=?").run(top.tail + above - page.entries.length, body, id, top.tail)
          }
          this.#attach(id, row, incoming, now)
          return true
        })
        if (!ok) return skip("stamp")
        this.#receipts.delete(row.device)
        if (!incoming.length) this.#floor = 0
        this.#acknowledge(id, row, incoming, now, enrollment)
        if (stats) {
          stats.reused = true
          if (tailInfo) stats.nativeDecision = clip ? "nativeClipped" : "nativeRetained"
          stats.pages = pages
          stats.entries = total
          stats.complete = complete
          stats.bounded = bounded
        }
        return { stamp, pages, headBytes: bytes, native: shift ? shift.native : native, reclaim: clip ? true : undefined,
          next: bounded || complete ? undefined : { ...page.next, before: cursor } }
      }
    }
    if (prefix?.cursor && first && identity?.epoch && held?.epoch === identity.epoch && identity.revision > held.version &&
        held.stamp === prefix.stamp && held.pages === prefix.pages && held.pages > 1 && !held.reclaiming && !count &&
        page.next && prefix.resident?.[0] === blocks && prefix.resident[1] <= held.base &&
        blocks === prefix.cursor.blocks && (held.complete || held.blocks === blocks) && bytes <= PAGE_BYTES) {
      if (!this.room(false)) return skip("disk")
      const incoming = this.#offered(row, page, now, enrollment)
      const kept = this.#overBase(id, row, held, prefix.cursor, identity.revision, page.entries.length, first, body,
        base - prefix.cursor.base, now, incoming)
      if (kept === false) return skip("stamp")
      if (kept) {
        this.#acknowledge(id, row, incoming, now, enrollment)
        if (stats) {
          stats.reused = true
          stats.pages = kept.pages
          stats.entries = kept.total
          stats.complete = !!held.complete
          stats.bounded = !!held.bounded
        }
        return { stamp: kept.stamp, pages: kept.pages, headBytes: bytes,
          next: held.complete || held.bounded ? undefined : { ...page.next, before: { blocks: held.blocks, base: held.base } } }
      }
    }
    const previous = identity ? undefined : held
    const size = (previous?.bytes ?? 0) + bytes
    const pages = (previous?.pages ?? 0) + 1
    if (!reuse && bytes > PAGE_BYTES) {
      // An oversized page won't improve on reconnect. Disk pressure, by contrast, can clear.
      if (previous) {
        this.#checkLog()
        this.#db.prepare("UPDATE copies SET bounded=1 WHERE id=? AND stamp=? AND blocks=? AND base=? AND complete=0")
          .run(id, previous.stamp, previous.blocks, previous.base)
      }
      return skip("limit")
    }
    if (!reuse && !this.room(!!previous, previous)) return skip("disk")
    const next = reuse
      ? page.next && !reuse.complete && !reuse.bounded ? { ...page.next, before: { blocks: reuse.blocks, base: reuse.base } } : undefined
      : page.next
    const tail = previous?.total ?? 0
    const total = tail + page.entries.length
    const version = reuse?.stamp ?? previous?.stamp ?? randomUUID()
    // Resolve existing bytes before replacing a head cascades its final reference. A passive
    // copy can fill empty space, never evict a file someone opened.
    const incoming = identity && (!reuse || this.room(false)) ? this.#offered(row, page, now, enrollment, reuse && id) : []
    let reclaim = false
    const written = this.#write(() => {
      // A second window can replace or withdraw the copy while we prepare
      // the head, including when a shift falls back to a fresh first page.
      if (identity) {
        const current = this.#db.prepare("SELECT stamp,pages FROM readable WHERE id=?").get(id)
        if (current?.stamp !== held?.stamp || current?.pages !== held?.pages ||
            !held && this.#db.prepare("SELECT 1 FROM access.pending WHERE id=?").get(id)) return false
      }
      if (reuse) {
        this.#db.prepare("UPDATE copies SET revision=?, listed=?, activity=? WHERE id=?").run(readingRevision(row), listedRevision(row), row.activity, id)
      } else if (identity && first) {
        // Leave space below the old origin for the entire incoming generation.
        // Appends move the origin left, while backfill occupies the reserved span.
        // Replacing a long history updates only its header and the first page.
        const old = this.#db.prepare(`SELECT tail FROM page_bodies WHERE id=? AND EXISTS
          (SELECT 1 FROM page_bodies WHERE id=? LIMIT 1 OFFSET ?) ORDER BY tail LIMIT 1`).get(id, id, RECLAIM_PAGES)
        if (old) {
          const origin = Number(old.tail) - Math.max(1, total + blocks + base)
          if (!Number.isSafeInteger(origin)) return false
          this.#db.prepare("DELETE FROM outputs WHERE id=? OR producer=?").run(id, id)
          this.#db.prepare(`UPDATE copies SET activity=?,stamp=?,at=?,total=?,bytes=?,pages=1,first=?,blocks=?,base=?,
            revision=?,listed=?,epoch=?,version=?,complete=?,bounded=0,retired=0 WHERE id=?`)
            .run(row.activity, version, now, total, size, first, blocks, base, readingRevision(row), listedRevision(row), identity.epoch ?? null,
              identity.revision, Number(!page.next), id)
          this.#db.prepare("INSERT INTO page_bodies VALUES(?,?,?)").run(id, origin, body)
          this.#db.prepare("INSERT OR REPLACE INTO discarded VALUES(?,?)").run(id, old.tail)
          reclaim = true
        } else {
          this.#db.prepare(`INSERT OR REPLACE INTO copies
            (id,account,device,activity,stamp,at,total,bytes,pages,first,blocks,base,revision,listed,epoch,version,complete) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
            .run(id, digest(row.account), digest(row.device), row.activity, version, now, total, size, pages, first, blocks, base,
              readingRevision(row), listedRevision(row), identity.epoch ?? null, identity.revision, Number(!page.next))
        }
      } else if (previous) {
        // Compare again in the write transaction so a concurrent append or
        // withdrawal cannot land between validation and insertion of the body.
        const updated = this.#db.prepare(`UPDATE copies SET total=?, bytes=?, pages=?, blocks=?, base=?, complete=?
          WHERE id=? AND stamp=? AND blocks=? AND base=? AND retired=0 AND bounded=0 AND complete=0
          AND NOT EXISTS (SELECT 1 FROM access.pending WHERE id=?)`)
          .run(total, size, pages, blocks, base, Number(!page.next), id, previous.stamp, previous.blocks, previous.base, id)
        if (!updated.changes) return false
      } else return false
      if (!reuse && !reclaim) this.#db.prepare("INSERT INTO pages VALUES (?,?,?)").run(id, tail, body)
      this.#attach(id, row, incoming, now)
      return true
    })
    if (!written) return skip("stamp")
    if (held && identity && !reuse) {
      this.#receipts.delete(row.device)
      if (!incoming.length) this.#floor = 0
    }
    this.#acknowledge(id, row, incoming, now, enrollment)
    if (stats) {
      stats.reused = !!reuse
      stats.pages = reuse?.pages ?? pages
      stats.entries = reuse?.total ?? total
      stats.complete = reuse ? !!reuse.complete : !page.next
      stats.bounded = !!reuse?.bounded
    }
    // A page can cross into the base only once. Track the split with the
    // live proof in memory, never infer it from a reopened copy's counts.
    let native: NativeTail | undefined
    if (previous && prefix && previous.stamp === prefix.stamp && previous.pages === prefix.pages && previous.base > base) {
      const added = previous.base - base
      const mixed = page.entries.length - added
      if (mixed >= 0 && mixed <= previous.blocks && (!tailInfo || mixed === 0 && previous.blocks === tailInfo.floor))
        native = { floor: previous.blocks - mixed, mixed: tailInfo?.mixed ?? mixed, entries: (tailInfo?.entries ?? 0) + added,
          pages: (tailInfo?.pages ?? 0) + 1, bytes: (tailInfo?.bytes ?? 0) + bytes }
    }
    // Only a single fresh head can start tracking after restart.
    return { stamp: version, next, native, reclaim: reclaim || undefined, pages: reuse?.pages ?? pages, headBytes: identity && (!reuse || reuse.pages === 1) ? bytes : undefined }
  }

  #offered(row: PeerReadingRow, page: PeerPage, now: number, enrollment?: string, reuse?: string): Incoming[] {
    return enrollment && page.outputs && row.activity >= now - SYNC_WINDOW_MS && row.activity > this.#floor
      ? this.#incoming(row, enrollment, page.outputs, reuse) : []
  }

  /** Inside the write that saves the page these files were proven on. */
  #attach(id: string, row: PeerReadingRow, incoming: readonly Incoming[], now: number): void {
    for (const file of incoming) {
      this.#db.prepare("INSERT OR IGNORE INTO output_bytes VALUES (?,?,?)").run(file.account, file.sha, file.bytes)
      this.#db.prepare("INSERT INTO outputs VALUES (?,?,?,?,?,?,NULL)").run(id, file.name, file.account, file.sha, file.mime, now)
      this.#db.prepare("INSERT INTO passive VALUES (?,?,?)").run(id, file.name, row.activity)
    }
    if (incoming.length) this.#trim(false)
  }

  #acknowledge(id: string, row: PeerReadingRow, incoming: readonly Incoming[], now: number, enrollment?: string): void {
    if (!enrollment || !incoming.some(file => file.show)) return
    const known = incoming.filter(file => file.show && this.#db.prepare("SELECT 1 FROM outputs WHERE id=? AND name=?").get(id, file.name))
      .map(file => file.sha)
    this.#receipts.delete(row.device)
    if (known.length) this.#receipts.set(row.device, { account: row.account, enrollment, known, until: now + 60_000 })
    if (this.#receipts.size > 8) this.#receipts.delete(this.#receipts.keys().next().value!)
  }

  #incoming(row: PeerReadingRow, enrollment: string, outputs: NonNullable<PeerPage["outputs"]>, reuse?: string): Incoming[] {
    const account = digest(row.account)
    const files: Incoming[] = []
    for (const output of outputs) {
      const name = digest([enrollment, output.path])
      // A settled recheck can fill holes. It never replaces or renews a prior grant.
      if (files.some(file => file.name === name) ||
          reuse && this.#db.prepare("SELECT 1 FROM outputs WHERE id=? AND name=?").get(reuse, name)) continue
      const sha = output.sha256
      const bytes = output.bytes ?? files.find(file => file.sha === sha)?.bytes ?? this.#db.prepare(`SELECT content FROM output_bytes JOIN outputs USING(account,sha)
        JOIN readable ON readable.id=outputs.id WHERE outputs.account=? AND sha=? AND device=? AND outputs.at>=? LIMIT 1`)
        .get(account, sha, digest(row.device), Date.now() - SYNC_WINDOW_MS)?.content
      if (!(bytes instanceof Uint8Array) || bytes.length !== output.size || createHash("sha256").update(bytes).digest("hex") !== sha) continue
      files.push({ name, account, sha, bytes, mime: output.mime ?? null, show: output.kind === "show" })
    }
    return files
  }

  page(id: string, key: PeerReadingKey, head: Head, before: number, limit: number, enrollment?: string): CopyPage | null {
    if (before <= 0 || before > head.total || limit <= 0) return null
    const offset = head.total - before
    // Order by the physical key so a read seeks directly to the requested row.
    const row = this.#db.prepare(`SELECT body,tail-(SELECT min(tail) FROM page_bodies WHERE id=?) AS tail
      FROM page_bodies JOIN readable USING(id)
      WHERE id=? AND stamp=? AND tail<=?+(SELECT min(tail) FROM page_bodies WHERE id=?)
        AND NOT EXISTS (SELECT 1 FROM discarded d WHERE d.id=page_bodies.id AND page_bodies.tail>=d.start)
      ORDER BY page_bodies.tail DESC LIMIT 1`).get(id, id, head.stamp, offset, id)
    const stored = Stored.parse(row)
    if (!stored) return null
    const { body, tail } = stored
    const all = Entries.parse(JSON.parse(body))
    const end = all.length - (offset - tail)
    if (end <= 0) return null
    const entries = all.slice(Math.max(0, end - limit), end)
    // An unfilled or evicted image does not start a probe. The actual read checks the grant and hashes the bytes.
    let saved: ReturnType<DatabaseSync["prepare"]> | undefined
    for (const entry of entries) if (entry.type === "tool" && entry.attachments) {
      saved ??= this.#db.prepare("SELECT mime FROM outputs WHERE id=? AND name=? AND at>=?")
      const images = []
      if (enrollment) for (const attachment of entry.attachments) {
        const { source } = attachment
        if (source.kind === "file" && source.path.startsWith(PEER_IMAGE) &&
            saved.get(id, digest([enrollment, source.path]), Date.now() - SYNC_WINDOW_MS)?.mime === attachment.mimeType)
          images.push(attachment)
      }
      if (images.length) entry.attachments = images
      else delete entry.attachments
    }
    return {
      header: { copy: 1, harness: key.harness, nativeId: key.nativeId ?? key.conversation,
        translator: "peer", total: head.total, stamp: head.stamp, at: head.at },
      entries, start: before - entries.length, total: head.total,
    }
  }

  #checkLog(): void {
    // An old snapshot can pin WAL frames indefinitely. Stop admitting batches at
    // the high water mark until SQLite can recycle the log without waiting.
    if (this.#wal && (statSync(this.#wal, { throwIfNoEntry: false })?.size ?? 0) >= 16 * MIB &&
        this.#db.prepare("PRAGMA main.wal_checkpoint(TRUNCATE)").get()?.busy)
      throw new PinnedLog()
  }

  #write<Result>(action: () => Result): Result {
    this.#checkLog()
    // Reserve only the file we write. A body writer must leave withdrawals available.
    this.#db.exec("BEGIN")
    try {
      const result = action()
      this.#db.exec("COMMIT")
      return result
    } catch (error) {
      if (this.#db.isTransaction) this.#db.exec("ROLLBACK")
      throw error
    }
  }
}
