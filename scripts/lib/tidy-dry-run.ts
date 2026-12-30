import { lstatSync, realpathSync } from "node:fs"
import { join, resolve } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { pathToFileURL } from "node:url"
import { z } from "zod"
import { localVerdict, quietEnough, quietHours, TIDY_EVIDENCE_BYTES as LIMIT, tidyEvidence } from "@mako/host/workspaces/tidy-evidence"

// Immutable SQLite skips WAL and its shared memory. Check the file on both sides
// of the read so a checkpoint in progress cannot supply evidence.
export function checkpoint<T>(path: string, read: (db: DatabaseSync) => T): T {
  const version = () => {
    const stat = lstatSync(path, { bigint: true })
    if (!stat.isFile() || !stat.size || realpathSync(path) !== resolve(path)) throw new Error("Missing checkpoint")
    return [stat.dev, stat.ino, stat.size, stat.mtimeNs].join("/")
  }
  const before = version()
  const db = new DatabaseSync(new URL("?mode=ro&immutable=1", pathToFileURL(path)), { readOnly: true })
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY")
    const result = read(db)
    if (before !== version()) throw new Error("Changed checkpoint")
    return result
  } finally { db.close() }
}

const Text = z.string()
const Activity = z.number().int().positive()
const BlockId = z.number().int()
const Metadata = z.object({ thread: Text, conversation: Text.nullable(), hold: Text.nullable() })
const Listing = z.object({ thread: z.string().uuid(), conversation: z.string().uuid(), activity: z.number().int() })

type Entry = z.infer<typeof Listing>

function selection(db: DatabaseSync) {
  const decisions = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='thread_tidy'").get()
  // A single local journal can be checked without guessing which Session moved last.
  const rows = db.prepare(`SELECT t.id AS thread, min(j.conversation_id) AS conversation, CASE
    WHEN k.status IS NOT NULL OR k.unread_at IS NOT NULL THEN 'marked'
    WHEN p.child_thread IS NOT NULL THEN 'fin'
    WHEN EXISTS(SELECT 1 FROM apexes WHERE thread_id=t.id)
      OR EXISTS(SELECT 1 FROM agent_spawns WHERE tree=t.id)
      OR EXISTS(SELECT 1 FROM thread_parents WHERE parent_thread=t.id AND closed_at IS NULL)
      OR EXISTS(SELECT 1 FROM agent_report_actions WHERE parent_thread=t.id AND pending=1)
      OR EXISTS(SELECT 1 FROM fin_launches WHERE parent=t.id) THEN 'family'
    WHEN EXISTS(SELECT 1 FROM thread_api_runs WHERE thread_id=t.id) THEN 'api'
    ${decisions ? "WHEN EXISTS(SELECT 1 FROM thread_tidy WHERE thread_id=t.id) THEN 'decision'" : ""}
    WHEN count(j.conversation_id)=0 THEN 'unmapped'
    WHEN count(*)<>1 THEN 'multiple'
    WHEN e.owner_kind IS NOT 'device' OR e.move_id IS NOT NULL
      OR e.owner_id IS NULL OR e.owner_id IS NOT (SELECT json_extract(value,'$.device') FROM store_meta
        WHERE key='self' AND json_extract(value,'$.kind')='device') THEN 'ownership'
    WHEN EXISTS(SELECT 1 FROM turn_waits WHERE conversation=j.conversation_id
      AND (state='armed' OR (state='fired' AND delivered_at IS NULL))) THEN 'waiting'
    END AS hold
    FROM threads t LEFT JOIN thread_marks k ON k.thread_id=t.id
    LEFT JOIN thread_parents p ON p.child_thread=t.id
    LEFT JOIN memberships m ON m.thread_id=t.id
    LEFT JOIN journals j ON j.session_id=m.session_id
    LEFT JOIN executions e ON e.session_id=m.session_id
    WHERE t.merged_into IS NULL GROUP BY t.id ORDER BY t.id`).all().map(row => Metadata.parse(row))
  return { rows, decisions }
}

const Request = z.object({ id: z.string(), status: z.string(), attachments: z.number(), actor: z.string().nullable() })

function evaluate(db: DatabaseSync, id: string, cutoff: number) {
  const facts = db.prepare(`SELECT json_extract(value,'$.session.id') AS id, json_extract(value,'$.session.status') AS status,
    json_type(value,'$.goal') AS goal, json_type(value,'$.parent') AS parent, json_type(value,'$.copy') AS copy,
    (SELECT at FROM activity WHERE id=1) AS moved FROM metadata WHERE id=1`).get()
  if (!facts || facts.id !== id) return "unavailable"
  if (!quietEnough(Activity.parse(facts.moved), cutoff)) return "recent"
  if (facts.goal || facts.parent || facts.copy || (facts.status !== "ready" && facts.status !== "closed")) return "held"
  if (db.prepare("SELECT 1 FROM request_order LIMIT 1").get()) return "ordered"
  const requests: string[] = []
  let last: string | undefined
  let bytes = 0
  const prompt = db.prepare(`SELECT substr(coalesce(json_extract(value,'$.displayText'),json_extract(value,'$.text')),1,${LIMIT + 1}) AS ask
    FROM requests WHERE id=?`)
  for (const row of db.prepare(`SELECT id, json_extract(value,'$.status') AS status,
    json_extract(value,'$.actor.kind') AS actor, CASE WHEN json_type(value,'$.attachments')='array' THEN json_array_length(value,'$.attachments') END AS attachments
    FROM requests ORDER BY rowid LIMIT 33`).iterate()) {
    const request = Request.parse(row)
    if (request.status !== "completed") return "unresolved"
    if (request.actor !== "person") return "otherActor"
    if (request.attachments) return "attachments"
    if (requests.length === 32) return "oversize"
    const ask = Text.parse(prompt.get(request.id)?.ask)
    bytes += Buffer.byteLength(ask)
    if (bytes > LIMIT) return "oversize"
    requests.push(ask.trim())
    last = request.id
  }
  if (!last) return "incomplete"
  // Older journals lack the turn index watermark. Check the actual boundary
  // and stop fetching text at the last tool even as we seek the user block.
  const text = db.prepare(`SELECT substr(json_extract(value,'$.text'),1,${LIMIT + 1}) AS answer FROM blocks WHERE id=?`)
  let reply = ""
  let afterTool = true
  for (const block of db.prepare(`SELECT id, json_extract(value,'$.type') AS type,
    json_extract(value,'$.requestId') AS request, json_type(value,'$.steeringFor') AS steering,
    EXISTS(SELECT 1 FROM block_appends WHERE block_id=blocks.id) AS appended
    FROM blocks ORDER BY id DESC LIMIT 64`).iterate()) {
    if (block.type === "user") {
      if (block.steering || block.request !== last) return "unavailable"
      return localVerdict(tidyEvidence(requests, reply))
    }
    if (block.type === "tool") afterTool = false
    if (!afterTool || block.type !== "text") continue
    if (block.appended) return "unavailable"
    const answer = Text.parse(text.get(BlockId.parse(block.id))?.answer)
    reply = answer + reply
    if (Buffer.byteLength(reply) > LIMIT) return "oversize"
  }
  return "unavailable"
}

function selectJournal(row: z.infer<typeof Metadata>, entry: Entry | undefined, cutoff: number, reads: number): { skip: string } | { entry: Entry } {
  if (row.hold) return { skip: row.hold }
  if (!entry || entry.conversation !== row.conversation) return { skip: "unlisted" }
  if (!quietEnough(entry.activity, cutoff)) return { skip: "recent" }
  if (reads >= 256) return { skip: "deferred" }
  return { entry }
}

export function dryRun(user: string, data: string, now: number) {
  const { rows, decisions } = checkpoint(join(user, "threads.sqlite"), selection)
  const index = checkpoint(join(data, "thread-index.sqlite"), db => {
    const entries = new Map<string, Entry>()
    for (const row of db.prepare(`SELECT thread, conversation, activity FROM threads
      WHERE archived=0 AND state='hot' AND origin='local' AND parent IS NULL`).iterate()) {
      const entry = Listing.safeParse(row).data
      if (entry) entries.set(entry.thread, entry)
    }
    return entries
  })

  const hours = quietHours(7)
  const cutoff = now - hours * 3_600_000
  const counts: Record<string, number> = {}
  counts.confirmed = counts.uncertain = counts.unavailable = 0
  const review: { thread: string; reason: string }[] = []
  let reads = 0
  for (const row of rows) {
    const selected = selectJournal(row, index.get(row.thread), cutoff, reads)
    let reason: string
    if ("skip" in selected) reason = selected.skip
    else {
      const entry = selected.entry
      reads++
      try {
        const file = join(data, "conversations", entry.conversation + ".sqlite")
        const pending = () => lstatSync(file + "-wal", { throwIfNoEntry: false })?.size
        reason = pending() ? "unavailable" : checkpoint(file, db => evaluate(db, entry.conversation, cutoff))
        if (pending()) reason = "unavailable"
      } catch { reason = "unavailable" }
      if (reason === "confirmed" || reason === "uncertain") review.push({ thread: entry.thread, reason })
    }
    counts[reason] = (counts[reason] ?? 0) + 1
  }
  return { checkpointOnly: true, decisions, hours, total: rows.length, reads, counts, review }
}
