import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { DevinCliProvider } from "../dist/providers/devin-cli.js"
import { verifyDevinRecovery } from "../dist/providers/devin-cold.js"
import { NativeStores } from "../dist/read-only-sqlite.js"
import { RecordStore } from "../dist/record-store.js"

const root = mkdtempSync(join(tmpdir(), "mako-devin-cold-"))
const stores = new NativeStores(true, root)
const database = (home) => join(home, ".local", "share", "devin", "cli", "sessions.db")
const recorded = (name) => database(join(import.meta.dirname, "../../../scripts/fixtures/native-decoding/devin/pairs", name, "home"))
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex")
const home = join(root, "device")
const target = join(root, "private")
const source = database(home)
const recoveredPath = database(target)

function copy(from, to) {
  mkdirSync(dirname(to), { recursive: true })
  copyFileSync(from, to)
}

function databaseAt(file, work) {
  const db = new DatabaseSync(file)
  try {
    return work(db)
  } finally {
    db.close()
  }
}

function kept(input, why) {
  const result = verifyDevinRecovery(input)
  assert.equal(result.kind, "kept")
  assert.match(result.why, why)
}

try {
  // A real 3000.17.20 forest with a child, plus the two empty session tables populated
  // and a second session with overlapping node numbers and search terms of its own.
  copy(recorded("subagent"), source)
  const { id: nativeId, last_activity_at: at } = databaseAt(source, (db) => {
    const session = db.prepare("SELECT id, last_activity_at FROM sessions").get()
    db.prepare("INSERT INTO prompt_history(content,timestamp,session_id) VALUES ('prompt',?,?)").run(session.last_activity_at, session.id)
    db.prepare("INSERT INTO rendered_commits(id,session_id,sequence_number,rendered_html,created_at) VALUES (100,?,1,'body',?)").run(session.id, session.last_activity_at)
    db.exec(`INSERT INTO sessions(id,working_directory,backend_type,model,agent_mode,created_at,last_activity_at,main_chain_id)
      VALUES ('other','/work','windsurf','model','normal',1,2,0);
      INSERT INTO message_nodes(session_id,node_id,chat_message,created_at)
      VALUES ('other',0,'{"role":"assistant","content":"unrelatedword"}',2)`)
    return session
  })
  const path = `${source}#${nativeId}`
  const input = { path, nativeId, recoveredPath, beforeMs: (at + 1) * 1000 }
  const original = hash(readFileSync(source))
  const provider = new DevinCliProvider(stores, home)
  const store = new RecordStore(join(root, "records"), stores)
  try {
    const records = await provider.records(path)
    assert.deepEqual(records.databases[0].tables.map((each) => each.table), [
      "live_row_times", "message_nodes", "prompt_history", "refinery_schema_history", "rendered_commits",
      "session_window_tools", "sessions", "subagent_heads", "tool_call_state",
    ])
    assert.equal(records.children.length, 1)
    await store.capture({ home, nativeId, harness: "devin", records, observed: "3000.17.20" })
    const restore = { home: target, nativeId, harness: "devin" }
    assert.ok((await store.restore({ ...restore, installed: "3000.10.23" })).outdated)
    assert.equal(existsSync(recoveredPath), false)
    kept(input, /could not be verified/)
    assert.equal(existsSync(recoveredPath), false)
    assert.equal((await store.restore({ ...restore, installed: "3000.17.20" })).written, true)
  } finally {
    provider.close()
    await store.close()
  }

  const expected = verifyDevinRecovery(input)
  assert.equal(expected.kind, "verified", JSON.stringify(expected))
  assert.equal(expected.nativeCleanup, "unsupported")
  databaseAt(recoveredPath, (db) => {
    const head = db.prepare("SELECT main_chain_id, model, working_directory FROM sessions").get()
    assert.equal(expected.checkpoint, hash(JSON.stringify([nativeId, head])))
    assert.equal(db.prepare("SELECT count(*) AS n FROM sessions").get().n, 1)
    // A new installation may number these differently and stamp its own migrations.
    db.exec("UPDATE rendered_commits SET id = 101; UPDATE refinery_schema_history SET applied_on = '2026-12-17'")
    assert.equal(db.prepare("SELECT 1 FROM message_search WHERE message_search MATCH 'unrelatedword'").get(), undefined)
    assert.equal(db.prepare("SELECT 1 FROM app_state").get(), undefined)
  })
  const reader = new DevinCliProvider(stores, target)
  try {
    const recovered = `${recoveredPath}#${nativeId}`
    assert.ok((await reader.read(recovered)).entries.length)
    const [child] = await reader.children(recovered)
    assert.ok((await reader.read(child.path)).entries.length)
  } finally {
    reader.close()
  }

  kept({ ...input, beforeMs: at * 1000 }, /active/)
  kept({ ...input, beforeMs: undefined }, /cutoff/)
  kept({ ...input, nativeId: "other" }, /identity/)
  kept({ ...input, path: path + "/subagents/child" }, /identity/)
  const sibling = join(root, "second", "sessions.db")
  copy(source, sibling)
  databaseAt(sibling, (db) => db.prepare("UPDATE subagent_heads SET updated_at = ?").run(at + 1))
  kept({ ...input, path: `${sibling}#${nativeId}` }, /active/)
  kept({ ...input, recoveredPath: source }, /independent/)
  const lock = join(dirname(source), "session_locks", nativeId + ".lock")
  mkdirSync(dirname(lock))
  writeFileSync(lock, "unreadable")
  kept(input, /lock/)
  rmSync(lock)
  databaseAt(source, (db) => {
    db.exec("BEGIN EXCLUSIVE; UPDATE sessions SET title = 'in progress'")
    kept(input, /journal/)
    db.exec("ROLLBACK")
  })
  assert.equal(hash(readFileSync(source)), original)

  // An interrupted restore or an intact-looking head over incomplete rows cannot satisfy a later read.
  const partial = join(root, "partial", "sessions.db")
  const reopen = { expected, nativeId, recoveredPath: partial }
  for (const [change, why] of [
    ["DELETE FROM refinery_schema_history WHERE version = 8", /migration/],
    ["UPDATE refinery_schema_history SET checksum = 'changed' WHERE version = 18", /migration/],
    ["DROP TRIGGER message_search_after_delete", /schema/],
    ["CREATE TABLE links (parent_session_id TEXT)", /schema/],
    ["INSERT INTO app_state VALUES ('other-session', 'linked')", /application state/],
    ["INSERT INTO live_row_times VALUES ('other', 'x', 'y')", /another session/],
    ["UPDATE sessions SET hidden = 1", /visible/],
    ["UPDATE sessions SET main_chain_id = 99999", /missing node/],
    ["UPDATE message_nodes SET parent_node_id = node_id", /incomplete/],
    ["UPDATE subagent_heads SET chain_node_id = 99999", /missing node/],
    ["UPDATE tool_call_state SET source_node_ids = '[99999]'", /missing node/],
    ["DELETE FROM prompt_history", /differs/],
    ["DELETE FROM rendered_commits", /differs/],
    ["DELETE FROM session_window_tools", /differs/],
    ["DELETE FROM subagent_heads", /differs/],
    ["DELETE FROM live_row_times", /differs/],
    ["UPDATE sessions SET title = 'changed'", /differs/],
    ["DELETE FROM message_search", /search index/],
    ["INSERT OR REPLACE INTO message_search(rowid,content) SELECT min(rowid),'wrongword' FROM message_search", /search index/],
  ]) {
    copy(recoveredPath, partial)
    databaseAt(partial, (db) => db.exec(change))
    const untouched = hash(readFileSync(partial))
    kept(reopen, why)
    assert.equal(hash(readFileSync(partial)), untouched)
  }
  copy(recoveredPath, partial)
  databaseAt(partial, (db) => {
    db.exec("PRAGMA journal_mode=WAL; UPDATE sessions SET title = 'newer'")
    kept(reopen, /WAL/)
    assert.ok(existsSync(partial + "-wal"))
  })
  kept(reopen, /differs/)
  assert.equal(existsSync(partial + "-shm"), false)
  assert.equal(existsSync(partial + "-wal"), false)
  copy(recorded("compaction"), partial)
  kept({ ...reopen, nativeId: databaseAt(partial, (db) => db.prepare("SELECT id FROM sessions").get().id) }, /history file/)
  copy(database(join(import.meta.dirname, "fixtures/child-transcripts/devin/home")), partial)
  kept(reopen, /schema/)
  kept({ ...input, path: `${recoveredPath}#${nativeId}` }, /independent/)
  rmSync(home, { recursive: true })
  assert.deepEqual(verifyDevinRecovery({ nativeId, recoveredPath, expected }), expected)
  console.log("PASS: Devin's private recovery preserves the session and its child, checkpoint and search index, and refuses incomplete or busy stores")
} finally {
  rmSync(root, { recursive: true, force: true })
}
