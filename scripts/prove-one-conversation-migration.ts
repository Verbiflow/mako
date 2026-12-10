import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import { openThreadStore } from "@mako/host/threads/store"
import { preSplitCopyPath, SPLIT_STAMP } from "@mako/host/threads/thread-split"

/**
 * The one-conversation migration on a copy of a real Thread store (`docs/one-conversation.md`), as a host opening it
 * after an update runs it: `openThreadStore` on `<home>/.mako/threads.sqlite`. Copies the store given into the
 * scratch home first and never opens the original, then reports Threads, Sessions and Fin edges before and after,
 * the copy kept beside it, that a second open changes nothing, where each named Thread's Sessions and Fins went, and
 * any Fin whose starting Session couldn't be read.
 *
 *   tsx scripts/prove-one-conversation-migration.ts <a copy of threads.sqlite> <scratch home> <report.md> [thread ...]
 *
 * Point it only at a copy (`sqlite3 'file:…?mode=ro' ".backup copy.sqlite"`), never at a store a Mako uses.
 */

const [source, home, reportPath, ...watched] = process.argv.slice(2)
if (!source || !home || !reportPath) throw new Error("usage: prove-one-conversation-migration.ts <copy> <scratch home> <report.md> [thread ...]")
const folder = join(home, ".mako")
mkdirSync(folder, { recursive: true })
const path = join(folder, "threads.sqlite")
assert.ok(!existsSync(path), `${path} already exists: start from an empty scratch home`)
copyFileSync(source, path)

interface Counts {
  threads: number
  sessions: number
  edges: number
  multiSession: number
  sessionsInMultiSession: number
  apexes: number
  multiSessionApexes: number
  edgesUnderMultiSession: number
  /** Fin Threads holding more than one Session: a fork or `+` made on a Fin by a build that grouped them. */
  multiSessionFins: number
  /** Edges a Thread beside a Fin took (`placeBesideFin`). */
  besideEdges: number
  /** Threads a split, fork or `+` made beside a Fin that sit at the top of the list: no edge of their own. */
  besideUnplaced: number
  /** Fin edges naming a Thread merged away, or no Thread at all. */
  edgesToGone: number
  /** Mako's check-ins armed, and those on a conversation that doesn't lead Fins (not its Thread's newest, or no Fins). */
  checkIns: number
  staleCheckIns: number
}

const CountRowSchema = z.object({ n: z.number() })
const PlacedRowSchema = z.object({ thread_id: z.string(), origin: z.string() })
const SessionRowSchema = z.object({ session_id: z.string() })
const StampRowSchema = z.object({ value: z.string() })
const StampSchema = z.object({ threads: z.number(), made: z.number(), edges: z.number(), unplaced: z.array(z.string()).optional() })

function count(db: DatabaseSync, query: string, ...values: string[]): number {
  return CountRowSchema.parse(db.prepare(query).get(...values)).n
}

const has = (db: DatabaseSync, table: string) => count(db, "SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = ?", table) > 0

function counts(file: string): Counts {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const multi = "SELECT m.thread_id FROM memberships m JOIN threads t ON t.id = m.thread_id WHERE t.merged_into IS NULL GROUP BY m.thread_id HAVING count(*) > 1"
    return {
      threads: count(db, "SELECT count(*) AS n FROM threads WHERE merged_into IS NULL"),
      sessions: count(db, "SELECT count(*) AS n FROM memberships"),
      edges: count(db, "SELECT count(*) AS n FROM thread_parents"),
      multiSession: count(db, `SELECT count(*) AS n FROM (${multi})`),
      sessionsInMultiSession: count(db, `SELECT count(*) AS n FROM memberships WHERE thread_id IN (${multi})`),
      apexes: count(db, "SELECT count(*) AS n FROM apexes"),
      multiSessionApexes: count(db, `SELECT count(*) AS n FROM apexes WHERE thread_id IN (${multi})`),
      edgesUnderMultiSession: count(db, `SELECT count(*) AS n FROM thread_parents WHERE parent_thread IN (${multi})`),
      multiSessionFins: count(db, `SELECT count(*) AS n FROM thread_parents WHERE child_thread IN (${multi})`),
      besideEdges: count(db, "SELECT count(*) AS n FROM thread_parents WHERE op LIKE 'beside:%'"),
      besideUnplaced: has(db, "thread_splits") ? count(db, `SELECT count(*) AS n FROM thread_splits s WHERE NOT EXISTS (SELECT 1 FROM thread_parents e WHERE e.child_thread = s.thread_id)
        AND EXISTS (SELECT 1 FROM thread_parents f WHERE (f.child_thread = s.from_thread OR f.child_thread IN (SELECT thread_id FROM thread_splits WHERE from_thread = s.from_thread))
          AND json_extract(f.record, '$.remote') IS NULL AND json_extract(f.record, '$.placed') IS NULL)`) : 0,
      edgesToGone: count(db, `SELECT count(*) AS n FROM thread_parents e WHERE NOT EXISTS (SELECT 1 FROM threads t WHERE t.id = e.child_thread AND t.merged_into IS NULL)
        OR NOT EXISTS (SELECT 1 FROM threads t WHERE t.id = e.parent_thread AND t.merged_into IS NULL)`),
      checkIns: count(db, "SELECT count(*) AS n FROM turn_waits WHERE state = 'armed' AND json_extract(record, '$.armedBy') = 'mako'"),
      staleCheckIns: count(db, `SELECT count(*) AS n FROM turn_waits w JOIN journals j ON j.conversation_id = w.conversation JOIN memberships m ON m.session_id = j.session_id
        WHERE w.state = 'armed' AND json_extract(w.record, '$.armedBy') = 'mako' AND (
          (NOT EXISTS (SELECT 1 FROM thread_parents p WHERE p.parent_thread = m.thread_id)
            AND NOT EXISTS (SELECT 1 FROM thread_parents p WHERE p.child_thread = m.thread_id AND json_extract(p.record, '$.role') = 'lead'))
          OR m.session_id <> (SELECT m2.session_id FROM memberships m2 JOIN sessions s2 ON s2.id = m2.session_id WHERE m2.thread_id = m.thread_id
            ORDER BY s2.created_at DESC, m2.position DESC, m2.session_id DESC LIMIT 1))`),
    }
  } finally {
    db.close()
  }
}

/** Every row of the tables a split may touch, hashed: the same before and after a second open. */
function digest(file: string): string {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const tables = ["threads", "memberships", "thread_parents", "thread_reports", "thread_places", "thread_splits", "sessions", "journals"]
    const rows = tables.map((table) => JSON.stringify(db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()))
    return createHash("sha256").update(rows.join("\n")).digest("hex")
  } finally {
    db.close()
  }
}

interface Placed { session: string; origin: string; thread: string; fins: number; open: number }

/** Each Session of a Thread as it was before, and where it and the Fins it started are now. */
function follow(file: string, sessions: readonly string[]): Placed[] {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    return sessions.map((session) => {
      const row = PlacedRowSchema.parse(db.prepare("SELECT m.thread_id, s.origin FROM memberships m JOIN sessions s ON s.id = m.session_id WHERE m.session_id = ?").get(session))
      const fins = count(db, "SELECT count(*) AS n FROM thread_parents WHERE parent_thread = ? AND json_extract(record, '$.parentSession') = ?", row.thread_id, session)
      const open = count(db, "SELECT count(*) AS n FROM thread_parents WHERE parent_thread = ? AND json_extract(record, '$.parentSession') = ? AND closed_at IS NULL", row.thread_id, session)
      return { session, origin: row.origin, thread: row.thread_id, fins, open }
    })
  } finally {
    db.close()
  }
}

function sessionsOf(file: string, thread: string): string[] {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    return db.prepare("SELECT session_id FROM memberships WHERE thread_id = ? ORDER BY position, session_id").all(thread).map((row) => SessionRowSchema.parse(row).session_id)
  } finally {
    db.close()
  }
}

const before = counts(path)
const beforeDigest = digest(path)
const watchedSessions = new Map(watched.map((thread) => [thread, sessionsOf(path, thread)]))
const watchedBefore = new Map(watched.map((thread) => [thread, follow(path, watchedSessions.get(thread)!)]))

const started = performance.now()
const first = openThreadStore(path, { oneConversation: true })
const elapsed = performance.now() - started
assert.equal(first.problem, undefined, first.problem)
assert.ok(first.store, "the store opened")
first.store.close()
const stampDb = new DatabaseSync(path, { readOnly: true })
const stampRow = stampDb.prepare("SELECT value FROM store_meta WHERE key = ?").get(SPLIT_STAMP)
stampDb.close()

const after = counts(path)
const afterDigest = digest(path)
const copy = preSplitCopyPath(path)
assert.ok(existsSync(copy), "the store was copied beside itself before the split")
assert.equal(digest(copy), beforeDigest, "and the copy is the store as it was")

const second = openThreadStore(path, { oneConversation: true })
assert.equal(second.problem, undefined)
assert.ok(second.store, "the store opened again")
second.store.close()
assert.equal(digest(path), afterDigest, "a second open changes nothing")

assert.equal(after.sessions, before.sessions, "no Session was added or lost")
assert.equal(after.edges, before.edges + after.besideEdges - before.besideEdges, "no Fin edge was lost, and the only ones added are Threads beside a Fin")
assert.equal(after.besideUnplaced, 0, "no Thread beside a Fin is left at the top of the list")
assert.equal(after.edgesToGone, 0, "no Fin edge names a Thread that's gone")
assert.equal(after.staleCheckIns, 0, "no check-in is left on a conversation that doesn't lead Fins")

const stamped = stampRow ? StampSchema.parse(JSON.parse(StampRowSchema.parse(stampRow).value)) : undefined
const lines = [
  "# One-conversation migration on a store copy",
  "",
  `Opened with \`openThreadStore(…, { oneConversation: true })\` on a copy in a scratch home, as a host opens it after an update. The split took ${elapsed.toFixed(0)} ms of wall time.`,
  "",
  "| | Before | After |",
  "|---|---:|---:|",
  `| Threads (not merged) | ${before.threads} | ${after.threads} |`,
  `| Sessions (memberships) | ${before.sessions} | ${after.sessions} |`,
  `| Fin edges | ${before.edges} | ${after.edges} |`,
  `| Threads with more than one Session | ${before.multiSession} | ${after.multiSession} |`,
  `| Sessions in those Threads | ${before.sessionsInMultiSession} | ${after.sessionsInMultiSession} |`,
  `| Fin edges under those Threads | ${before.edgesUnderMultiSession} | ${after.edgesUnderMultiSession} |`,
  `| Apexes (with several conversations) | ${before.apexes} (${before.multiSessionApexes}) | ${after.apexes} (${after.multiSessionApexes}) |`,
  `| Fin Threads with more than one Session | ${before.multiSessionFins} | ${after.multiSessionFins} |`,
  `| Edges of Threads beside a Fin | ${before.besideEdges} | ${after.besideEdges} |`,
  `| Threads beside a Fin at the top of the list | ${before.besideUnplaced} | ${after.besideUnplaced} |`,
  `| Fin edges naming a Thread that's gone | ${before.edgesToGone} | ${after.edgesToGone} |`,
  `| Mako's check-ins armed (on a conversation that doesn't lead Fins) | ${before.checkIns} (${before.staleCheckIns}) | ${after.checkIns} (${after.staleCheckIns}) |`,
  "",
  `Stamp: Threads split ${stamped?.threads ?? 0}, Threads made ${stamped?.made ?? 0}, Fin edges moved ${stamped?.edges ?? 0}.`,
  `Fins whose starting Session couldn't be read (they stay with the Thread that kept its id): ${stamped?.unplaced?.length ? stamped.unplaced.join(", ") : "none"}.`,
  "",
  `Copy kept before the split: \`${copy}\` (its rows hash to the store as it was).`,
  `Second open: unchanged (${afterDigest.slice(0, 12)}).`,
  "",
]
for (const thread of watched) {
  lines.push(`## Thread ${thread}`, "", "| Session | Origin | Thread before | Thread after | Fins it started (open) |", "|---|---|---|---|---:|")
  const was = watchedBefore.get(thread)!
  const now = follow(path, watchedSessions.get(thread)!)
  for (const [index, placed] of now.entries()) lines.push(`| ${placed.session} | ${placed.origin} | ${was[index]!.thread} | ${placed.thread} | ${placed.fins} (${placed.open}) |`)
  lines.push("")
}
writeFileSync(reportPath, lines.join("\n"))
console.log(lines.join("\n"))
