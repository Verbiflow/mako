import { createHash } from "node:crypto"
import { existsSync, renameSync, rmSync } from "node:fs"
import type { DatabaseSync, StatementSync } from "node:sqlite"
import { z } from "zod"
import type { Actor } from "../contracts/thread-identity.js"
import type { ExecutionOwner } from "../contracts/thread-execution.js"
import { FINISHED_CLOSE, ThreadParentSchema, type ThreadParent } from "../contracts/agents.js"
import { TurnWaitSchema } from "../contracts/turn-waits.js"

/**
 * A Thread is one conversation (`docs/one-conversation.md`). Builds before it let a Thread hold several Sessions as
 * tabs; the split gives each of those Sessions a Thread of its own in the same place, and records enough to undo it.
 *
 * `thread_places`: a Thread that works in another Thread's place (its worktree on each device, its project and
 * branch) names that Thread, the place's owner. A split, a fork and a second conversation opened beside one all share
 * their source's place; the owner keeps the `thread_worktrees` row. `from_thread` names the Thread a fork or `+` was
 * made from, which is the owner only when it was made from the owner itself (`keepPlaceSources`).
 *
 * `thread_splits`: each Thread a split made, the Thread and Session it came from, the Session's tab position and the
 * source's title then, so `undoThreadSplits` can put every Session back where it was.
 */
export const SPLIT_TABLES = `
CREATE TABLE IF NOT EXISTS thread_places (
  thread_id TEXT PRIMARY KEY REFERENCES threads(id), place_thread TEXT NOT NULL REFERENCES threads(id),
  why TEXT NOT NULL CHECK (why IN ('split', 'fork', 'new')), created_at INTEGER NOT NULL, from_thread TEXT);
CREATE INDEX IF NOT EXISTS thread_places_place ON thread_places(place_thread);
CREATE TABLE IF NOT EXISTS thread_splits (
  thread_id TEXT PRIMARY KEY REFERENCES threads(id), from_thread TEXT NOT NULL REFERENCES threads(id),
  session_id TEXT NOT NULL REFERENCES sessions(id), position INTEGER NOT NULL, from_title TEXT, split_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS thread_splits_from ON thread_splits(from_thread);
`

/**
 * `thread_places.from_thread`, added after migration 7 and so without a number: a store made before it gets the column
 * at its next open. Older builds name the columns they write and read, so they leave it alone. A row from before it has
 * none, and its Thread's header names the place's owner, as it did then.
 */
export function keepPlaceSources(db: DatabaseSync): void {
  const columns = db.prepare("PRAGMA table_info(thread_places)").all().map((row) => ColumnRowSchema.parse(row).name)
  if (!columns.includes("from_thread")) db.exec("ALTER TABLE thread_places ADD COLUMN from_thread TEXT")
}

/** The `store_meta` key the first split stamps, with when it ran and what it split. */
export const SPLIT_STAMP = "one-conversation"

/** The copy of the store kept beside it before the first split changes anything (`keepPreSplitCopy`). */
export function preSplitCopyPath(path: string): string {
  return `${path}.before-one-conversation`
}

export interface SplitCounts {
  /** Threads that held several Sessions and now hold one each. */
  threads: number
  /** Threads the split made, one for each Session after a Thread's first. */
  made: number
  /** Parent edges that followed their parent Session, or their child's run, into a Thread the split made. */
  edges: number
  /** Threads left whole until they're here again: a Session runs elsewhere or the Thread is moving. */
  deferred: number
  /** Apexes left whole: an Apex is one identity over its conversations, and its newest Session took its Fins. */
  apexes: number
  /**
   * Fins whose starting Session isn't one of their Thread's (`parentSession` names none of its members), so the
   * split couldn't tell which conversation started them: they stay with the Thread that kept its id.
   */
  unplaced: string[]
}

export interface SplitOptions {
  self: ExecutionOwner
  now: number
  actor: Actor
  /** Called after each Thread is split, inside the transaction; a test stops the process here to prove a crash loses nothing. */
  afterThread?: (done: number) => void
}

const IdRowSchema = z.lazy(() => z.object({ id: z.string() }))
const ColumnRowSchema = z.lazy(() => z.object({ name: z.string() }))
const MemberRowSchema = z.lazy(() => z.object({ session_id: z.string(), position: z.number(), created_at: z.number() }))
const ThreadRowSchema = z.lazy(() => z.object({ id: z.string(), owner_id: z.string(), title: z.string().nullable(), merged_into: z.string().nullable() }))
const ExecutionRowSchema = z.lazy(() => z.object({ owner_kind: z.string().nullable(), owner_id: z.string().nullable() }))
const EdgeRowSchema = z.lazy(() => z.object({ child_thread: z.string(), record: z.string(), run_harness: z.string().nullable(), run_native_id: z.string().nullable() }))
const ParentSessionSchema = z.lazy(() => z.object({ parentSession: z.string() }))
const SplitRowSchema = z.lazy(() => z.object({ thread_id: z.string(), from_thread: z.string(), session_id: z.string(), position: z.number() }))
const MergedSchema = z.lazy(() => z.object({ merged_into: z.string().nullable() }))
const CountSchema = z.lazy(() => z.object({ count: z.number() }))

/**
 * The Thread a split makes for `session` of `thread`: derived from the two, so every store that splits the same Thread
 * (this Mac's and the cloud machine's that holds it) names the result alike, and a split repeated after an undo makes
 * the same Thread again. Formatted as a version 8 UUID.
 */
export function splitThreadId(thread: string, session: string): string {
  const hex = createHash("sha256").update(`mako-thread-split\0${thread}\0${session}`).digest("hex")
  const variant = ((Number.parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

/** Threads still holding more than one Session, oldest first; an Apex keeps its conversations (`apexesWhole`). */
export function threadsToSplit(db: DatabaseSync): string[] {
  const apexes = hasApexes(db) ? "AND NOT EXISTS (SELECT 1 FROM apexes a WHERE a.thread_id = m.thread_id)" : ""
  return db.prepare(`SELECT m.thread_id AS id FROM memberships m JOIN threads t ON t.id = m.thread_id
    WHERE t.merged_into IS NULL ${apexes} GROUP BY m.thread_id HAVING count(*) > 1 ORDER BY min(t.created_at), m.thread_id`)
    .all().map((row) => IdRowSchema.parse(row).id)
}

/** Apexes holding more than one conversation, oldest first. */
function apexesWhole(db: DatabaseSync): string[] {
  if (!hasApexes(db)) return []
  return db.prepare(`SELECT m.thread_id AS id FROM memberships m JOIN threads t ON t.id = m.thread_id JOIN apexes a ON a.thread_id = m.thread_id
    WHERE t.merged_into IS NULL GROUP BY m.thread_id HAVING count(*) > 1 ORDER BY min(t.created_at), m.thread_id`)
    .all().map((row) => IdRowSchema.parse(row).id)
}

/** A store from before Apexes had a table of their own has none. */
function hasApexes(db: Statements): boolean {
  return db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'apexes'").get() !== undefined
}

/**
 * Before the first split: the whole store copied beside it (`preSplitCopyPath`), written under another name and
 * renamed into place, so a copy that exists is whole. Kept as it is once made; a later split keeps the first copy.
 * Outside any transaction (SQLite's `VACUUM INTO` can't run in one), and only when there is something to split.
 */
export function keepPreSplitCopy(db: DatabaseSync, path: string): string | undefined {
  const copy = preSplitCopyPath(path)
  if (existsSync(copy)) return undefined
  try {
    if (!threadsToSplit(db).length) return undefined
  } catch {
    // A store without its tables yet holds nothing to split.
    return undefined
  }
  const partial = `${copy}.partial`
  rmSync(partial, { force: true })
  db.prepare("VACUUM INTO ?").run(partial)
  renameSync(partial, copy)
  return copy
}

/**
 * Splits every Thread that holds several Sessions into one Thread per Session, in the caller's transaction. The
 * Session first in tab order keeps the Thread: its ID, title, purpose, worktree, move history and parent edge as a
 * child. Each other Session gets the Thread `splitThreadId` names, owned by the same person and created when the
 * Session was, sharing the source's place (`thread_places`). A parent edge whose parent Session went follows it, and
 * a child edge (with its reports) follows the Session its run is. A Thread with a Session that runs elsewhere, or that
 * is moving, is left whole and split once it's here again. Idempotent: a store with nothing left to split is unchanged.
 */
export function splitThreads(db: DatabaseSync, options: SplitOptions): SplitCounts {
  const counts: SplitCounts = { threads: 0, made: 0, edges: 0, deferred: 0, apexes: 0, unplaced: [] }
  const actor = JSON.stringify(options.actor)
  const members = db.prepare(`SELECT m.session_id, m.position, s.created_at FROM memberships m JOIN sessions s ON s.id = m.session_id
    WHERE m.thread_id = ? ORDER BY m.position, m.session_id`)
  const threadRow = db.prepare("SELECT id, owner_id, title, merged_into FROM threads WHERE id = ?")
  const execution = db.prepare("SELECT owner_kind, owner_id FROM executions WHERE session_id = ?")
  const moving = db.prepare("SELECT count(*) AS count FROM moves WHERE thread_id = ? AND phase IN ('leaving', 'released')")
  const existing = db.prepare("SELECT merged_into FROM threads WHERE id = ?")
  const insertThread = db.prepare("INSERT INTO threads (id, owner_id, created_at, created_by) VALUES (?, ?, ?, ?)")
  const unmerge = db.prepare("UPDATE threads SET merged_into = NULL, revision = revision + 1 WHERE id = ?")
  const move = db.prepare("UPDATE memberships SET thread_id = ?, position = 0 WHERE session_id = ?")
  const record = db.prepare(`INSERT INTO thread_splits (thread_id, from_thread, session_id, position, from_title, split_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (thread_id) DO UPDATE SET from_thread = excluded.from_thread, session_id = excluded.session_id, position = excluded.position,
      from_title = excluded.from_title, split_at = excluded.split_at`)
  const place = db.prepare(`INSERT INTO thread_places (thread_id, place_thread, why, created_at) VALUES (?, ?, 'split', ?)
    ON CONFLICT (thread_id) DO UPDATE SET place_thread = excluded.place_thread, why = excluded.why, created_at = excluded.created_at`)
  const bump = db.prepare("UPDATE threads SET revision = revision + 1 WHERE id = ?")
  const parentEdges = db.prepare("SELECT child_thread, record, run_harness, run_native_id FROM thread_parents WHERE parent_thread = ?")
  const childEdge = db.prepare("SELECT child_thread, record, run_harness, run_native_id FROM thread_parents WHERE child_thread = ?")
  const reparent = db.prepare("UPDATE thread_parents SET parent_thread = ?, record = json_set(record, '$.parent', ?) WHERE child_thread = ?")
  const rechild = db.prepare("UPDATE thread_parents SET child_thread = ?, record = json_set(record, '$.child', ?) WHERE child_thread = ?")
  const rereport = db.prepare("UPDATE thread_reports SET child_thread = ?, record = json_set(record, '$.child', ?) WHERE child_thread = ?")
  const runOf = db.prepare(`SELECT session_id AS id FROM sources WHERE harness = ? AND key = ?
    UNION SELECT session_id FROM native_claims WHERE harness = ? AND native_id = ?
    UNION SELECT session_id FROM locators WHERE harness = ? AND native_id = ?`)
  const canonical = canonicalSessions(db)
  const [selfKind, selfId] = options.self.kind === "device" ? ["device", options.self.device] : ["cloud", options.self.runtime]
  // An Apex is one identity: its conversations stay together, and the newest of them leads its whole tree.
  for (const id of apexesWhole(db)) {
    const live = liveSession(db, id)
    if (live) handTree(db, id, live)
    counts.apexes += 1
  }

  for (const id of threadsToSplit(db)) {
    const found = threadRow.get(id)
    if (!found) continue
    const thread = ThreadRowSchema.parse(found)
    const sessions = members.all(id).map((row) => MemberRowSchema.parse(row))
    const here = sessions.every((member) => {
      const row = execution.get(member.session_id)
      if (!row) return true
      const owner = ExecutionRowSchema.parse(row)
      return owner.owner_kind === selfKind && owner.owner_id === selfId
    })
    if (!here || CountSchema.parse(moving.get(id)).count > 0) {
      counts.deferred += 1
      continue
    }
    const made = new Map<string, string>()
    for (const member of sessions.slice(1)) {
      const next = splitThreadId(id, member.session_id)
      const prior = existing.get(next)
      if (!prior) insertThread.run(next, thread.owner_id, member.created_at, actor)
      else if (MergedSchema.parse(prior).merged_into !== null) unmerge.run(next)
      move.run(next, member.session_id)
      moveAccount(db, member.session_id, id, next)
      record.run(next, id, member.session_id, member.position, thread.title, options.now)
      place.run(next, id, options.now)
      made.set(member.session_id, next)
      counts.made += 1
    }
    const kept = sessions[0]?.session_id
    for (const row of parentEdges.all(id)) {
      const edge = EdgeRowSchema.parse(row)
      const parsed = ParentSessionSchema.safeParse(JSON.parse(edge.record))
      const started = parsed.success ? canonical(parsed.data.parentSession) : undefined
      const to = started ? made.get(started) : undefined
      if (!to) {
        if (started !== kept) counts.unplaced.push(edge.child_thread)
        continue
      }
      reparent.run(to, to, edge.child_thread)
      counts.edges += 1
    }
    const asChild = childEdge.get(id)
    if (asChild) {
      const edge = EdgeRowSchema.parse(asChild)
      const runs = edge.run_harness && edge.run_native_id
        ? runOf.all(edge.run_harness, edge.run_native_id, edge.run_harness, edge.run_native_id, edge.run_harness, edge.run_native_id).map((row) => canonical(IdRowSchema.parse(row).id))
        : []
      const to = runs.map((session) => made.get(session)).find((thread) => thread !== undefined)
      if (to) {
        rechild.run(to, to, id)
        rereport.run(to, to, id)
        counts.edges += 1
      }
    }
    bump.run(id)
    counts.threads += 1
    options.afterThread?.(counts.threads)
  }
  if (counts.threads)
    db.prepare("INSERT INTO store_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
      .run(SPLIT_STAMP, JSON.stringify({ at: options.now, threads: counts.threads, made: counts.made, edges: counts.edges, ...(counts.unplaced.length && { unplaced: counts.unplaced }) }))
  return counts
}

/**
 * What the helpers an open store calls need of its connection: statements prepared through the store's own `sql`, so
 * what it holds in memory forgets what they write, or the connection itself while the store opens.
 */
export interface Statements {
  prepare(text: string): StatementSync
}

// Only an exact existing receipt follows a membership. A split cannot supply an owner.
function moveAccount(db: Statements, session: string, from: string, to: string): void {
  db.prepare(`UPDATE journal_accounts SET thread=? WHERE session=? AND thread=? AND conversation IN
    (SELECT conversation_id FROM journals WHERE session_id=?)`).run(to, session, from, session)
  db.prepare("UPDATE session_reservations SET thread=? WHERE session=? AND thread=?").run(to, session, from)
}

const ApexRowSchema = z.lazy(() => z.object({ found: z.number() }))
const LiveRowSchema = z.lazy(() => z.object({ session_id: z.string() }))

/** Whether `thread` is a deliberate Apex (`apexes`): one identity over its conversations, never split. */
export function isApex(db: Statements, thread: string): boolean {
  return hasApexes(db) && ApexRowSchema.safeParse(db.prepare("SELECT 1 AS found FROM apexes WHERE thread_id = ?").get(thread)).success
}

/**
 * The conversation that speaks for a Thread: its newest Session. A plain Thread has one; an Apex gains one each time
 * the person starts it afresh, and only the newest is woken, hears reports and leads its Fins. Earlier ones are history.
 */
export function liveSession(db: Statements, thread: string): string | undefined {
  const row = db.prepare(`SELECT m.session_id FROM memberships m JOIN sessions s ON s.id = m.session_id WHERE m.thread_id = ?
    ORDER BY s.created_at DESC, m.position DESC, m.session_id DESC LIMIT 1`).get(thread)
  return row ? LiveRowSchema.parse(row).session_id : undefined
}

/**
 * Every Fin of `thread` names `session` as the conversation that started it (`record.parentSession`), so whatever
 * reads an edge's starting Session reaches the one that leads them now: an Apex's new conversation, or a conversation
 * that went on in another worktree. With `from`, only the Fins that Session started. Changes nothing when they already
 * do. The number of edges it changed.
 */
export function handTree(db: Statements, thread: string, session: string, from?: string): number {
  if (from !== undefined)
    return Number(db.prepare(`UPDATE thread_parents SET record = json_set(record, '$.parentSession', ?)
      WHERE parent_thread = ? AND json_extract(record, '$.parentSession') = ?`).run(session, thread, from).changes)
  return Number(db.prepare(`UPDATE thread_parents SET record = json_set(record, '$.parentSession', ?)
    WHERE parent_thread = ? AND coalesce(json_extract(record, '$.parentSession'), '') <> ?`).run(session, thread, session).changes)
}

/**
 * An Apex made a plain Thread again while it held several conversations: its newest keeps the Thread, its id and every
 * Fin, and each earlier one becomes a Thread of its own in the same place, as a split makes it (`thread_splits`, so
 * `undoThreadSplits` can put it back), with no Fins. In the caller's transaction. The Threads it made.
 */
export function splitApex(db: Statements, thread: string, now: number): string[] {
  const live = liveSession(db, thread)
  if (!live) return []
  handTree(db, thread, live)
  const found = db.prepare("SELECT id, owner_id, title, merged_into FROM threads WHERE id = ?").get(thread)
  if (!found) return []
  const source = ThreadRowSchema.parse(found)
  const actor = JSON.stringify({ kind: "service", name: "apex-ended" })
  const earlier = db.prepare(`SELECT m.session_id, m.position, s.created_at FROM memberships m JOIN sessions s ON s.id = m.session_id
    WHERE m.thread_id = ? AND m.session_id <> ? ORDER BY m.position, m.session_id`).all(thread, live).map((row) => MemberRowSchema.parse(row))
  const made: string[] = []
  for (const member of earlier) {
    const next = splitThreadId(thread, member.session_id)
    const prior = db.prepare("SELECT merged_into FROM threads WHERE id = ?").get(next)
    if (!prior) db.prepare("INSERT INTO threads (id, owner_id, created_at, created_by) VALUES (?, ?, ?, ?)").run(next, source.owner_id, member.created_at, actor)
    else if (MergedSchema.parse(prior).merged_into !== null) db.prepare("UPDATE threads SET merged_into = NULL, revision = revision + 1 WHERE id = ?").run(next)
    db.prepare("UPDATE memberships SET thread_id = ?, position = 0 WHERE session_id = ?").run(next, member.session_id)
    moveAccount(db, member.session_id, thread, next)
    db.prepare(`INSERT INTO thread_splits (thread_id, from_thread, session_id, position, from_title, split_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (thread_id) DO UPDATE SET from_thread = excluded.from_thread, session_id = excluded.session_id, position = excluded.position,
        from_title = excluded.from_title, split_at = excluded.split_at`).run(next, thread, member.session_id, member.position, source.title, now)
    db.prepare(`INSERT INTO thread_places (thread_id, place_thread, why, created_at) VALUES (?, ?, 'split', ?)
      ON CONFLICT (thread_id) DO UPDATE SET place_thread = excluded.place_thread, why = excluded.why, created_at = excluded.created_at`).run(next, thread, now)
    made.push(next)
  }
  if (made.length) db.prepare("UPDATE threads SET revision = revision + 1 WHERE id = ?").run(thread)
  return made
}

const BesideRowSchema = z.lazy(() => z.object({ thread: z.string(), source: z.string().nullable() }))
const EdgeRecordSchema = z.lazy(() => z.object({ record: z.string() }))
const NameRowSchema = z.lazy(() => z.object({ found: z.number() }))
const ArmedRowSchema = z.lazy(() => z.object({ id: z.string(), record: z.string(), session_id: z.string(), thread_id: z.string() }))

/**
 * The Fin edge a Thread made beside `source` takes after: `source`'s own, or, for a Thread a split made, the edge of
 * whichever Thread of the same split holds it (the edge follows its run). Only an edge on this device: one whose Apex
 * runs elsewhere, or a placed Fin's, isn't this store's to copy.
 */
function edgeBeside(db: Statements, source: string): ThreadParent | undefined {
  const rows = db.prepare(`SELECT record FROM thread_parents WHERE child_thread = ?
    UNION ALL SELECT p.record FROM thread_parents p JOIN thread_splits s ON s.thread_id = p.child_thread WHERE s.from_thread = ?`).all(source, source)
  for (const row of rows) {
    const edge = ThreadParentSchema.safeParse(JSON.parse(EdgeRecordSchema.parse(row).record))
    if (edge.success && edge.data.remote === undefined && edge.data.placed === undefined) return edge.data
  }
  return undefined
}

/** `name`, or the first `name-2`, `name-3`… none of `parent`'s Fins has. */
function freeName(db: Statements, parent: string, name: string): string {
  const base = name.slice(0, 70)
  const taken = (candidate: string) => NameRowSchema.safeParse(db.prepare("SELECT 1 AS found FROM thread_parents WHERE parent_thread = ? AND name = ?").get(parent, candidate)).success
  if (!taken(base)) return base
  for (let index = 2; ; index += 1) if (!taken(`${base}-${index}`)) return `${base}-${index}`
}

/**
 * A Thread opened beside a Fin (a `+`, a fork, or a Session a split took out of a Fin's Thread) is a sibling of that
 * Fin: it gets an edge under the same parent and starting Session, so it sits where its source does and never at the
 * top of the rail. `closed`: written by the startup repair, for a Thread nobody is at work in, it reads as finished,
 * and a message opens it as it opens any Fin closed so. Writes nothing when `thread` has an edge already, or `source`
 * is no Fin here. The edge written.
 */
export function placeBesideFin(db: Statements, thread: string, source: string, actor: Actor, now: number, closed = false): ThreadParent | undefined {
  if (thread === source || db.prepare("SELECT 1 FROM thread_parents WHERE child_thread = ?").get(thread)) return undefined
  const beside = edgeBeside(db, source)
  if (!beside || beside.parent === thread) return undefined
  const edge = ThreadParentSchema.parse({
    child: thread,
    parent: beside.parent,
    parentSession: beside.parentSession,
    name: freeName(db, beside.parent, beside.name),
    role: "worker",
    origin: "attached",
    asked: { brief: { objective: `Opened beside ${beside.name}.` } },
    op: `beside:${thread}`,
    startedBy: actor,
    createdAt: now,
    ...(closed && { closedAt: now, closedReason: FINISHED_CLOSE }),
  })
  db.prepare(`INSERT INTO thread_parents (child_thread, parent_thread, name, op, run_harness, run_native_id, record, created_at, closed_at)
    VALUES (?, ?, ?, ?, NULL, NULL, ?, ?, ?) ON CONFLICT DO NOTHING`)
    .run(edge.child, edge.parent, edge.name, edge.op, JSON.stringify(edge), edge.createdAt, edge.closedAt ?? null)
  db.prepare("UPDATE threads SET revision = revision + 1 WHERE id IN (?, ?)").run(edge.child, edge.parent)
  return edge
}

/**
 * The startup repair for Threads the split, a fork or a `+` made beside a Fin before they took its edge
 * (`placeBesideFin`): each gets its sibling edge, closed as finished. Idempotent: a Thread with an edge is skipped. The
 * number of edges written.
 */
export function placeBesideFins(db: Statements, actor: Actor, now: number): number {
  const rows = db.prepare(`SELECT thread, source FROM (
      SELECT s.thread_id AS thread, s.from_thread AS source, s.split_at AS at FROM thread_splits s
      UNION ALL SELECT p.thread_id, (SELECT src.thread_id FROM memberships m JOIN sessions se ON se.id = m.session_id
        JOIN memberships src ON src.session_id = se.parent_session WHERE m.thread_id = p.thread_id LIMIT 1), p.created_at
        FROM thread_places p WHERE p.why = 'fork'
      UNION ALL SELECT p.thread_id, coalesce(p.from_thread, p.place_thread), p.created_at FROM thread_places p WHERE p.why = 'new')
    WHERE NOT EXISTS (SELECT 1 FROM thread_parents e WHERE e.child_thread = thread)
      AND EXISTS (SELECT 1 FROM threads t WHERE t.id = thread AND t.merged_into IS NULL)
    ORDER BY at, thread`).all().map((row) => BesideRowSchema.parse(row))
  let written = 0
  for (const row of rows) if (row.source && placeBesideFin(db, row.thread, row.source, actor, now, true)) written += 1
  return written
}

/**
 * Mako's own check-in (`armedBy: mako`, "Waiting for the Shiver") belongs to the conversation that leads Fins: a
 * Thread's newest Session, while the Thread has Fins or was started as a lead. One armed on a conversation that no
 * longer does (an Apex's earlier conversation once `+` handed its tree on, or a Session a split took away from the
 * Fins it showed) would wake history, so it ends (`replaced`). Any armed wait names the Thread its conversation is in
 * now. Idempotent. The waits it ended.
 */
export function retireStaleCheckIns(db: Statements, now: number): string[] {
  const rows = db.prepare(`SELECT w.id, w.record, j.session_id, m.thread_id FROM turn_waits w
    JOIN journals j ON j.conversation_id = w.conversation JOIN memberships m ON m.session_id = j.session_id
    WHERE w.state = 'armed'`).all().map((row) => ArmedRowSchema.parse(row))
  const ended: string[] = []
  for (const row of rows) {
    const wait = TurnWaitSchema.safeParse(JSON.parse(row.record))
    if (!wait.success) continue
    const leads = Boolean(db.prepare("SELECT 1 FROM thread_parents WHERE parent_thread = ? LIMIT 1").get(row.thread_id))
      || Boolean(db.prepare("SELECT 1 FROM thread_parents WHERE child_thread = ? AND json_extract(record, '$.role') = 'lead'").get(row.thread_id))
    if (wait.data.armedBy === "mako" && (!leads || liveSession(db, row.thread_id) !== row.session_id)) {
      const cancelled = TurnWaitSchema.parse({ ...wait.data, thread: row.thread_id, state: "cancelled", cancelled: { at: now, by: "replaced" } })
      db.prepare("UPDATE turn_waits SET state = 'cancelled', record = ? WHERE id = ?").run(JSON.stringify(cancelled), row.id)
      ended.push(row.id)
    } else if (wait.data.thread !== row.thread_id)
      db.prepare("UPDATE turn_waits SET record = ? WHERE id = ?").run(JSON.stringify({ ...wait.data, thread: row.thread_id }), row.id)
  }
  return ended
}

export interface UndoCounts {
  /** Sessions back in the Thread they were split from. */
  rejoined: number
  /** Threads a split made that hold something since (a Session added later), left as they are. */
  kept: number
}

/**
 * The way back, for a build that groups Sessions again or a person who wants a split Thread whole: each Thread a split
 * made gives its Session back to the Thread it came from, at its old tab position, with the parent and child edges
 * that followed it, and is merged into that Thread so anything that still names it finds the Thread it joined. One that
 * holds anything else now is left alone. In the caller's transaction; a store with nothing split is unchanged.
 */
export function undoThreadSplits(db: DatabaseSync): UndoCounts {
  const counts: UndoCounts = { rejoined: 0, kept: 0 }
  const rows = db.prepare("SELECT thread_id, from_thread, session_id, position FROM thread_splits ORDER BY from_thread, position").all()
    .map((row) => SplitRowSchema.parse(row))
  const membersOf = db.prepare("SELECT session_id AS id FROM memberships WHERE thread_id = ?")
  const fromRow = db.prepare("SELECT merged_into FROM threads WHERE id = ?")
  const move = db.prepare("UPDATE memberships SET thread_id = ?, position = ? WHERE session_id = ?")
  const reparent = db.prepare("UPDATE thread_parents SET parent_thread = ?, record = json_set(record, '$.parent', ?) WHERE parent_thread = ?")
  const rechild = db.prepare("UPDATE thread_parents SET child_thread = ?, record = json_set(record, '$.child', ?) WHERE child_thread = ?")
  const rereport = db.prepare("UPDATE thread_reports SET child_thread = ?, record = json_set(record, '$.child', ?) WHERE child_thread = ?")
  const merge = db.prepare("UPDATE threads SET merged_into = ?, revision = revision + 1 WHERE id = ?")
  // A sibling's edge (`placeBesideFin`) means nothing once its Thread is whole again: the Fin's own edge comes back.
  const unbeside = db.prepare("DELETE FROM thread_parents WHERE child_thread IN (?, ?) AND op = 'beside:' || child_thread")
  const unplace = db.prepare("DELETE FROM thread_places WHERE thread_id = ?")
  const replace = db.prepare("UPDATE thread_places SET place_thread = ? WHERE place_thread = ?")
  const forget = db.prepare("DELETE FROM thread_splits WHERE thread_id = ?")
  const bump = db.prepare("UPDATE threads SET revision = revision + 1 WHERE id = ?")
  for (const row of rows) {
    const held = membersOf.all(row.thread_id).map((member) => IdRowSchema.parse(member).id)
    const from = fromRow.get(row.from_thread)
    if (held.length !== 1 || held[0] !== row.session_id || !from || MergedSchema.parse(from).merged_into !== null) {
      counts.kept += 1
      continue
    }
    // A Fin started under the split Thread can share a name with one of the source's; that Thread stays split.
    db.exec("SAVEPOINT rejoin")
    try {
      move.run(row.from_thread, row.position, row.session_id)
      moveAccount(db, row.session_id, row.thread_id, row.from_thread)
      unbeside.run(row.thread_id, row.from_thread)
      reparent.run(row.from_thread, row.from_thread, row.thread_id)
      rechild.run(row.from_thread, row.from_thread, row.thread_id)
      rereport.run(row.from_thread, row.from_thread, row.thread_id)
      unplace.run(row.thread_id)
      replace.run(row.from_thread, row.thread_id)
      merge.run(row.from_thread, row.thread_id)
      forget.run(row.thread_id)
      bump.run(row.from_thread)
      db.exec("RELEASE rejoin")
      counts.rejoined += 1
    } catch {
      db.exec("ROLLBACK TO rejoin")
      db.exec("RELEASE rejoin")
      counts.kept += 1
    }
  }
  if (!CountSchema.parse(db.prepare("SELECT count(*) AS count FROM thread_splits").get()).count)
    db.prepare("DELETE FROM store_meta WHERE key = ?").run(SPLIT_STAMP)
  return counts
}

/** A Session as it is now, following merges. */
function canonicalSessions(db: DatabaseSync): (session: string) => string {
  const row = db.prepare("SELECT merged_into FROM sessions WHERE id = ?")
  return (session) => {
    let current = session
    for (let hops = 0; hops < 64; hops += 1) {
      const found = row.get(current)
      const merged = found ? MergedSchema.parse(found).merged_into : null
      if (!merged) return current
      current = merged
    }
    return current
  }
}
