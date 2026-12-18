import { createHash } from "node:crypto"
import { lstatSync } from "node:fs"
import { basename, dirname, isAbsolute, join } from "node:path"
import type { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import type { RecordRow } from "../harness-records.js"
import { openReadOnly } from "../read-only-sqlite.js"
import { encodeRow, quoted, rowIdentity } from "../record-rows.js"
import { SqliteBusy } from "./sqlite-busy.js"

// Devin 3000.17.20, scripts/fixtures/native-decoding/devin/pairs. Include triggers, the contentless
// FTS5 index and its shadow tables. A migration number alone doesn't identify their behavior.
const SCHEMA = "9a303e0ac6a2c03ffc2736ed20c4a53bd71c0c04962562f5bc2561bdcfd01bc7"
const MIGRATIONS = "2482be7d603f22c401f7e79a0975c8b1f3bd3928e74de713c85071ece8650938"

// Every table DevinCliProvider.records captures apart from the store's own migrations.
const TABLES = [
  "sessions", "message_nodes", "prompt_history", "rendered_commits", "tool_call_state",
  "subagent_heads", "live_row_times", "session_window_tools",
]

/** The digest covers the whole forest. The checkpoint is the one Devin's resume policy checks. */
export interface DevinRecovery {
  digest: string
  checkpoint: string
}

type Verification =
  | ({ kind: "verified"; nativeCleanup: "unsupported" } & DevinRecovery)
  | { kind: "kept"; why: string }

class Unverified extends Error {}

function requireEvidence(present: boolean, why: string): asserts present {
  if (!present) throw new Unverified(why)
}

function hash(value: RecordRow[] | [string, RecordRow]): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex")
}

const Head = z.lazy(() => z.object({
  main_chain_id: z.int().nonnegative(),
  model: z.string(),
  working_directory: z.string(),
}))
const Seconds = z.lazy(() => z.bigint().positive())
const Started = z.lazy(() => z.iso.datetime({ offset: true }))

// A tool or child may have written more recently than the head. Treat unfamiliar clocks as hot.
function beforeCutoff(row: RecordRow, beforeMs: number): boolean {
  if ("started_at" in row) {
    const started = Started.safeParse(row.started_at).data
    if (!started || !(Date.parse(started) < beforeMs)) return false
  }
  for (const column of ["created_at", "last_activity_at", "updated_at", "timestamp"]) {
    if (!(column in row)) continue
    const seconds = Seconds.safeParse(row[column]).data
    if (!seconds || seconds * 1000n >= BigInt(beforeMs)) return false
  }
  return true
}

function checkSchema(db: DatabaseSync, isolated: boolean): void {
  requireEvidence(db.prepare("PRAGMA user_version").get()?.user_version === 0 &&
    db.prepare("PRAGMA application_id").get()?.application_id === 0 &&
    hash(db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name").all()) === SCHEMA,
    "Devin's store schema changed.")
  // applied_on belongs to this installation. A newly initialized store has its own stamps.
  requireEvidence(hash(db.prepare("SELECT version,name,checksum FROM refinery_schema_history ORDER BY version").all()) === MIGRATIONS,
    "Devin's migration history changed.")
  // RecordStore leaves app_state to the destination. An empty table is expected in a private read-back.
  const state = db.prepare("SELECT key, value FROM app_state LIMIT 2").all()
  requireEvidence((isolated && !state.length) ||
    (state.length === 1 && state[0]?.key === "schema_compat_version" && state[0]?.value === "0"),
    "Devin has application state outside the recovered records.")
}

function checkForest(db: DatabaseSync, id: string): void {
  const missing = db.prepare(`
    WITH links(node) AS (
      SELECT main_chain_id FROM sessions WHERE id = $id
      UNION ALL SELECT chain_node_id FROM subagent_heads WHERE session_id = $id
      UNION ALL SELECT parent_node_id FROM message_nodes WHERE session_id = $id AND parent_node_id IS NOT NULL
      UNION ALL SELECT json_extract(metadata, '$.summarized_from') FROM message_nodes
        WHERE session_id = $id AND json_extract(metadata, '$.summarized_from') IS NOT NULL
      UNION ALL SELECT part.value FROM tool_call_state, json_each(source_node_ids) part WHERE session_id = $id
    )
    SELECT 1 FROM links WHERE typeof(node) <> 'integer' OR NOT EXISTS (
      SELECT 1 FROM message_nodes WHERE session_id = $id AND node_id = node
    ) LIMIT 1`).get({ $id: id })
  requireEvidence(!missing, "Devin's checkpoint or a branch refers to a missing node.")
  // Devin appends parents before their children. A cycle would never finish in the recursive reader.
  requireEvidence(!db.prepare(`SELECT 1 FROM message_nodes WHERE session_id = ? AND
    (node_id < 0 OR parent_node_id >= node_id OR json_extract(metadata, '$.summarized_from') >= node_id
     OR NOT json_valid(chat_message)) LIMIT 1`).get(id), "Devin's message forest is incomplete.")
  requireEvidence(!db.prepare(`SELECT 1 FROM message_nodes WHERE session_id = ? AND
    replace(chat_message, char(92), '/') GLOB '*/summaries/*history_*.md*' LIMIT 1`).get(id),
    "Devin's compaction links to a history file outside its database.")
}

// FTS5 stores no content to compare. Rebuild just the isolated session's search terms and
// positions in a temporary index. Walking the shared store's vocabulary would read other sessions.
function checkSearch(db: DatabaseSync): void {
  db.exec(`
    CREATE VIRTUAL TABLE temp.expected USING fts5(content, content = '', contentless_delete = 1, tokenize = 'unicode61');
    INSERT INTO temp.expected(rowid, content)
    SELECT row_id, json_extract(chat_message, '$.content') FROM message_nodes
    WHERE (json_extract(chat_message, '$.role') = 'assistant' OR
      (json_extract(chat_message, '$.role') = 'user' AND json_extract(chat_message, '$.metadata.is_user_input') = 1))
      AND typeof(json_extract(chat_message, '$.content')) = 'text' AND json_extract(chat_message, '$.content') <> '';
    CREATE VIRTUAL TABLE temp.wanted USING fts5vocab(expected, instance);
    CREATE VIRTUAL TABLE temp.found USING fts5vocab(main, message_search, instance);
  `)
  const mismatch = db.prepare(`
    SELECT EXISTS(SELECT rowid FROM expected EXCEPT SELECT rowid FROM message_search)
        OR EXISTS(SELECT rowid FROM message_search EXCEPT SELECT rowid FROM expected)
        OR EXISTS(SELECT * FROM wanted EXCEPT SELECT * FROM found)
        OR EXISTS(SELECT * FROM found EXCEPT SELECT * FROM wanted) AS differs`).get()
  requireEvidence(mismatch?.differs === 0, "Devin's restored search index differs from its messages.")
}

// Compare only this session, in logical key order. The CLI assigns row_id and rendered_commits.id
// afresh. prompt_history.id has no alternative unique key and remains part of the record.
function digestRows(db: DatabaseSync, id: string, beforeMs?: number): string {
  const digest = createHash("sha256")
  for (const table of TABLES) {
    const owner = table === "sessions" ? "id" : "session_id"
    if (beforeMs === undefined) requireEvidence(!db.prepare(`SELECT 1 FROM ${quoted(table)} WHERE ${owner} IS NOT ? LIMIT 1`).get(id),
      "The recovered database includes another session.")
    const { alias, columns } = rowIdentity(db, table)
    const rows = db.prepare(`SELECT * FROM ${quoted(table)} WHERE ${owner} = ? ORDER BY ${columns.map(quoted).join(",")}`)
    rows.setReadBigInts(true)
    digest.update(table)
    for (const row of rows.iterate(id)) {
      if (beforeMs !== undefined) requireEvidence(beforeCutoff(row, beforeMs),
        "Devin's session is still active or has no known activity time.")
      if (alias) delete row[alias]
      digest.update(encodeRow(row))
    }
  }
  return digest.digest("hex")
}

function identity(file: string, id: string): string {
  requireEvidence(isAbsolute(file) && basename(file) === "sessions.db", "Expected Devin's CLI database.")
  const lock = join(dirname(file), "session_locks", `${id}.lock`)
  requireEvidence(!lstatSync(lock, { throwIfNoEntry: false }), "Devin has a session lock.")
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    requireEvidence(!lstatSync(file + suffix, { throwIfNoEntry: false }), "Devin's database still has a journal or WAL.")
  }
  const stat = lstatSync(file, { bigint: true })
  requireEvidence(stat.isFile() && stat.nlink === 1n, "Devin's database is linked or missing.")
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.ctimeNs}`
}

function inspect(file: string, id: string, beforeMs?: number): DevinRecovery {
  const isolated = beforeMs === undefined
  const before = identity(file, id)
  // Even mode=ro creates an empty WAL in a closed WAL store. Inspect a standalone snapshot
  // only. This cannot detect an idle connection's lock, so it never authorizes a mutation.
  const { database: db, access } = openReadOnly(file, { timeout: 0 })
  try {
    requireEvidence(access === "snapshot", "Devin's database requires a checkpoint.")
    checkSchema(db, isolated)
    const head = Head.safeParse(db.prepare("SELECT main_chain_id, model, working_directory FROM sessions WHERE id = ? AND hidden = 0").get(id)).data
    requireEvidence(head !== undefined, "Devin has no visible checkpoint.")
    checkForest(db, id)
    const digest = digestRows(db, id, beforeMs)
    if (isolated) checkSearch(db)
    requireEvidence(identity(file, id) === before, "Devin's database changed during verification.")
    return { digest, checkpoint: hash([id, head]) }
  } finally {
    db.close()
  }
}

/**
 * Check a private, one-session sessions.db restored from independently verified records. Compare
 * it with the source at the cold boundary, then with the retained digest on later reads.
 * This proves only a database round trip. It conveys no cloud receipt, writer exclusion or
 * permission to prune Devin's shared store. Its lock files are observations, not leases.
 * Leave the original in place until Devin supports exclusive removal and reimport. A SQL
 * delete alone leaves free pages inside this store and cannot reclaim its disk space.
 */
export function verifyDevinRecovery(input: { nativeId: string; recoveredPath: string } & (
  | { path: string; beforeMs: number }
  | { expected: DevinRecovery }
)): Verification {
  try {
    const { nativeId, recoveredPath } = input
    requireEvidence(/^[\w-]+$/.test(nativeId), "Expected a Devin session id.")
    const start = identity(recoveredPath, nativeId)
    let source: { file: string; beforeMs: number } | { expected: DevinRecovery }
    if ("path" in input) {
      requireEvidence(input.path.endsWith(`#${nativeId}`) && Number.isSafeInteger(input.beforeMs), "Missing Devin session identity or cutoff.")
      const file = input.path.slice(0, -nativeId.length - 1)
      requireEvidence(identity(file, nativeId) !== start, "Devin needs an independent recovery.")
      source = { file, beforeMs: input.beforeMs }
    } else source = { expected: input.expected }
    const recovered = inspect(recoveredPath, nativeId)
    const expected = "file" in source ? inspect(source.file, nativeId, source.beforeMs) : source.expected
    requireEvidence(start === identity(recoveredPath, nativeId) &&
      recovered.checkpoint === expected.checkpoint && recovered.digest === expected.digest,
      "The recovered Devin session differs from its records.")
    return { kind: "verified", nativeCleanup: "unsupported", ...recovered }
  } catch (error) {
    if (error instanceof Unverified) return { kind: "kept", why: error.message }
    return { kind: "kept", why: SqliteBusy.safeParse(error).success ? "Devin's store is busy." : "Devin's database could not be verified." }
  }
}
