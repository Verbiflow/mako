import { createHash } from "node:crypto"
import type { DatabaseSync, SQLOutputValue } from "node:sqlite"
import { z } from "zod"
import { COMPACTION_READINGS_KEY } from "./cursor-compactions.js"
import { isJsonObject, isNumberValue, isStringValue, parseJson } from "../json-value.js"
import { parseBlobDataRow } from "./cursor-records.js"
import { idsNamedBy, readsAsRoot } from "./cursor-sdk-collect.js"
import { CURSOR_SDK_IMPORT_METADATA_KEY } from "./cursor-sdk-index.js"

/**
 * The SDK's local SQLite layout. Only these tables and their keys have known ownership.
 * An added column might reference another store. A trigger might write a different agent.
 */
const index = {
  agents: "agent_id workspace_ref status active_run_id latest_checkpoint_ref_json name metadata_json created_at updated_at",
  runs: "run_id request_id agent_id turn_number status model model_params_json start_checkpoint_ref_json latest_checkpoint_ref_json error_code usage_ref usage_json result created_at updated_at started_at finished_at cancelled_at expired_at model_max_mode result_json resume",
  run_events: "run_id seq offset event_type payload_json payload_ref idempotency_key created_at",
}
const store = { blobs: "id data", meta: "key value" }

export class UnsafeCursorRecovery extends Error {}

export function requireCursor(condition: boolean, reason: string): asserts condition {
  if (!condition) throw new UnsafeCursorRecovery(reason)
}

type Schema = "main" | "recovered" | "proof" | "native"

export function checkCursorSchema(db: DatabaseSync, schema: Schema): void {
  const shared = schema === "main" || schema === "recovered"
  const tables = shared ? index : store
  const objects = db.prepare(`SELECT type, name FROM ${schema}.sqlite_schema WHERE type != 'index'`).all()
  const reason = "Unrecognized SDK schema"
  requireCursor(objects.length === Object.keys(tables).length && objects.every((o) => o["type"] === "table" && Object.hasOwn(tables, String(o["name"]))), reason)
  requireCursor(db.prepare(`PRAGMA ${schema}.user_version`).get()?.["user_version"] === (shared ? 0 : 1), reason)
  for (const [table, columns] of Object.entries(tables)) {
    const foreign = db.prepare(`PRAGMA ${schema}.foreign_key_list(${table})`).all()
    requireCursor(foreign.every((key) => table === "runs" && key["table"] === "agents" &&
      key["from"] === "agent_id" && key["to"] === "agent_id" && key["on_delete"] === "NO ACTION"), reason)
    const rows = db.prepare(`PRAGMA ${schema}.table_xinfo(${table})`).all()
    const keys = table === "run_events" ? 2 : 1
    const expected = columns.split(" ")
    requireCursor(rows.length === expected.length && rows.every((row) => {
      const at = expected.indexOf(String(row["name"]))
      return at >= 0 && row["hidden"] === 0 && row["pk"] === (at < keys ? at + 1 : 0)
    }), reason)
  }
}

/**
 * Compare in SQLite so a large event log never becomes a JS array. The recovered index must contain
 * just this agent. Matching counts and every unique key and value rule out both missing and extra rows.
 */
export function matchCursorRows(db: DatabaseSync, agentId: string, shared: boolean): void {
  const [live, copy] = shared ? ["main", "recovered"] : ["native", "proof"]
  for (const [table, columns] of Object.entries(shared ? index : store)) {
    const where = !shared ? "" : table === "run_events"
      ? "WHERE run_id IN (SELECT run_id FROM main.runs WHERE agent_id = ?)"
      : "WHERE agent_id = ?"
    const different = db.prepare(`SELECT (SELECT count(*) FROM ${live}.${table} ${where}) != (SELECT count(*) FROM ${copy}.${table}) AS changed`).get(...shared ? [agentId] : [])
    const same = columns.split(" ").map((c) => `l.${c} IS r.${c} COLLATE BINARY AND typeof(l.${c}) = typeof(r.${c})`).join(" AND ")
    requireCursor(different?.["changed"] === 0 && !db.prepare(`SELECT 1 FROM ${copy}.${table} r WHERE NOT EXISTS
      (SELECT 1 FROM ${live}.${table} l WHERE ${same}) LIMIT 1`).get(), "The recovered rows differ")
  }
}

/** Publish the index last, in a single transaction. A collision on any key aborts the entire insert. */
export function restoreCursorRows(db: DatabaseSync): void {
  for (const [table, columns] of Object.entries(index)) {
    const names = columns.replaceAll(" ", ", ")
    db.exec(`INSERT OR ABORT INTO main.${table} (${names}) SELECT ${names} FROM recovered.${table}`)
  }
}

const checkpoint = z.lazy(() => z.object({ blobId: z.string().regex(/^[a-f0-9]{64}$/), storeKind: z.literal("local-agent-store") }))
const child = /"(?:parentAgentId|rootParentAgentId|subagentInfo|childAgentId)"\s*:|"(?:name|toolName)"\s*:\s*"task"|Agent ID: [0-9a-f-]{36}/i

/** A local run with a missing checkpoint, a gap in its events or a separate child is not a complete recovery. */
export function checkCursorRecovery(db: DatabaseSync, agentId: string, beforeMs: number): void {
  checkCursorSchema(db, "recovered")
  checkCursorSchema(db, "proof")
  const agent = db.prepare("SELECT * FROM recovered.agents LIMIT 2").all()
  const row = agent[0]
  requireCursor(agent.length === 1 && row?.["agent_id"] === agentId && row["status"] === "IDLE" && row["active_run_id"] === null, "Missing or active agent")
  const metadata = parseJson(String(row["metadata_json"]))
  requireCursor(isJsonObject(metadata) && !(CURSOR_SDK_IMPORT_METADATA_KEY in metadata) && !child.test(String(row["metadata_json"])), "Imported or related agent")
  const quiet = (raw: SQLOutputValue | undefined) => {
    requireCursor(isStringValue(raw) && Date.parse(raw) < beforeMs && new Date(raw).toISOString() === raw, "Recent or undated activity")
  }
  quiet(row["created_at"])
  quiet(row["updated_at"])
  const root = (ref: SQLOutputValue | undefined) => {
    requireCursor(isStringValue(ref), "Missing checkpoint")
    return checkpoint.parse(parseJson(ref)).blobId
  }
  const head = root(row["latest_checkpoint_ref_json"])
  const roots = new Set<string>([head])
  let previous: string | undefined
  let turn = 0
  const events = db.prepare(`SELECT count(*) AS n, min(seq) AS first, max(seq) AS last, max(created_at) AS newest,
    sum(json_valid(payload_json)) AS valid, count(payload_ref) AS external, sum(created_at = strftime('%Y-%m-%dT%H:%M:%fZ', created_at)) AS dated
    FROM recovered.run_events WHERE run_id = ?`)
  for (const run of db.prepare("SELECT * FROM recovered.runs ORDER BY turn_number").iterate()) {
    turn++
    const runId = run["run_id"]
    requireCursor(isStringValue(runId) && runId.length > 0 && run["agent_id"] === agentId && run["turn_number"] === turn &&
      run["status"] === "FINISHED" && run["usage_ref"] === null, "Incomplete or active runs")
    for (const column of ["created_at", "updated_at", "started_at", "finished_at"]) quiet(run[column])
    requireCursor(run["cancelled_at"] === null && run["expired_at"] === null, "Conflicting run status")
    const start = run["start_checkpoint_ref_json"] === null ? undefined : root(run["start_checkpoint_ref_json"])
    if (start) roots.add(start)
    requireCursor(!previous || previous === start, "Broken checkpoint chain")
    previous = root(run["latest_checkpoint_ref_json"])
    roots.add(previous)
    const log = events.get(runId)
    requireCursor(log !== undefined && log["first"] === 1 && log["n"] === log["last"] && log["valid"] === log["n"] && !log["external"] && log["dated"] === log["n"], "Incomplete run events")
    quiet(log["newest"])
  }
  requireCursor(previous === head && !db.prepare("SELECT 1 FROM recovered.run_events WHERE run_id NOT IN (SELECT run_id FROM recovered.runs) LIMIT 1").get(), "Incomplete index")
  for (const event of db.prepare("SELECT payload_json FROM recovered.run_events").iterate())
    requireCursor(!child.test(String(event["payload_json"])), "Referenced child")
  checkStore(db, agentId, roots, beforeMs)
}

function checkStore(db: DatabaseSync, agentId: string, roots: Set<string>, beforeMs: number): void {
  const rows = db.prepare("SELECT key, value FROM proof.meta").all()
  const raw = rows.find((row) => row["key"] === "0")?.["value"]
  requireCursor(isStringValue(raw) && rows.every((row) => row["key"] === "0" || row["key"] === COMPACTION_READINGS_KEY), "Missing or unfamiliar store metadata")
  requireCursor(/^(?:[a-f0-9]{2})+$/i.test(raw), "Unreadable store metadata")
  const meta = parseJson(Buffer.from(raw, "hex").toString("utf8"))
  requireCursor(isJsonObject(meta) && meta["agentId"] === agentId && !("subagentInfo" in meta), "Different store owner")
  const created = meta["createdAt"]
  requireCursor(isNumberValue(created) && created > 0 && created < beforeMs, "Recent or undated store")
  const latest = meta["latestRootBlobId"]
  requireCursor(isStringValue(latest), "Missing store root")
  if (latest) roots.add(latest)
  const read = db.prepare("SELECT data FROM proof.blobs WHERE id = ?")
  // As in the checkpoint collector, follow binary references, including archived windows and nested states.
  const pending = new Set(roots)
  for (const id of pending) {
    const blob = parseBlobDataRow(read.get(id))
    requireCursor(blob !== null && blob.data.length > 0 && (!roots.has(id) || readsAsRoot(blob.data)), "Missing or unreadable checkpoint")
    requireCursor(createHash("sha256").update(blob.data).digest("hex") === id, "Corrupt checkpoint bytes")
    if (blob.data[0] === 123) {
      const bytes = Buffer.from(blob.data.buffer, blob.data.byteOffset, blob.data.byteLength)
      requireCursor(!child.test(bytes.toString("utf8")), "Referenced child")
    } else for (const ref of idsNamedBy(blob.data).fields) pending.add(ref)
  }
}
