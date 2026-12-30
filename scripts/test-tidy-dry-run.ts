import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { LiveJournal } from "@mako/host/conversations/live-journal"
import { PrincipalIdSchema } from "@mako/host/contracts/thread-identity"
import { ThreadStore } from "@mako/host/threads/store"
import { auditSnapshot } from "./performance-audit-fixtures"
import { checkpoint, dryRun } from "./lib/tidy-dry-run"

const root = mkdtempSync(join(tmpdir(), "tidy-review-"))
const folder = join(root, "conversations")
const review = () => dryRun(root, root, Date.now() + 7 * 86_400_000)
try {
  assert.throws(review)
  assert.deepEqual(readdirSync(root), [])
  const path = join(realpathSync(root), "probe.sqlite")
  const writer = new DatabaseSync(path)
  try {
    writer.exec("PRAGMA journal_mode=WAL; CREATE TABLE probe(value); PRAGMA wal_checkpoint(TRUNCATE); INSERT INTO probe VALUES(1)")
    const contents = () => ["", "-wal", "-shm"].map(suffix => readFileSync(path + suffix))
    const initial = contents()
    assert.equal(checkpoint(path, db => db.prepare("SELECT * FROM probe").all().length), 0, "immutable URI skips the uncheckpointed row")
    assert.deepEqual(contents(), initial, "the main file, WAL and shared memory are unchanged")
  } finally {
    writer.close()
  }
  mkdirSync(folder)
  const id = randomUUID()
  const requestId = randomUUID()
  const store = new ThreadStore(join(root, "threads.sqlite"))
  const { thread } = store.registerJournal({ conversationId: id, createdAt: 1, harness: "fixture", bindings: [] }, { kind: "service", name: "migration" })
  store.close()
  const index = new DatabaseSync(join(root, "thread-index.sqlite"))
  index.exec("CREATE TABLE threads(thread, conversation, activity, archived, state, origin, parent)")
  index.prepare("INSERT INTO threads VALUES(?,?,?,0,'hot','local',NULL)").run(thread, id, Date.now())
  index.close()
  const file = join(folder, id + ".sqlite")
  assert.equal(review().counts.unavailable, 1)
  assert.deepEqual(readdirSync(folder), [])
  symlinkSync(join(root, "threads.sqlite"), file)
  assert.equal(review().counts.unavailable, 1)
  unlinkSync(file)
  const snapshot = auditSnapshot(0)
  snapshot.session.id = id
  snapshot.session.status = "ready"
  snapshot.requests.push({ id: requestId, actor: { kind: "person", principal: PrincipalIdSchema.parse(randomUUID()) }, text: "private prompt", status: "completed", attachments: [], createdAt: 2 })
  snapshot.blocks.push({ type: "user", requestId, text: "private prompt" }, { type: "text", text: "private reply" })
  const journal = new LiveJournal(folder, id)
  journal.commit(snapshot)
  await journal.close()
  const files = () => readdirSync(root, { recursive: true, encoding: "utf8" }).map(name => [name, statSync(join(root, name)).mtimeMs])
  const before = files()
  const report = review()
  assert.deepEqual(files(), before)
  assert.deepEqual(report.review, [{ thread, reason: "uncertain" }], JSON.stringify(report.counts))
  assert.doesNotMatch(JSON.stringify(report), /private|fixture|prompt|reply/)
  assert.equal(dryRun(root, root, Date.now()).counts.recent, 1)
  const db = new DatabaseSync(file)
  db.exec("PRAGMA journal_mode=WAL")
  db.exec("UPDATE blocks SET value=json_set(value,'$.text','tests failed') WHERE id=1")
  assert.equal(review().counts.unavailable, 1)
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)")
  assert.equal(review().counts.blocked, 1)
  db.exec("INSERT INTO blocks(id,value) VALUES(2,json_object('type','tool','text','private tool'))")
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)")
  assert.equal(review().counts.incomplete, 1)
  db.exec("INSERT INTO blocks(id,value) VALUES(3,json_object('type','text','text','final'))")
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)")
  assert.equal(review().counts.uncertain, 1)
  db.exec("UPDATE requests SET value=json_set(value,'$.status','uncertain')")
  db.close()
  assert.equal(review().counts.unresolved, 1)
  assert.deepEqual(review().review, [])
} finally { rmSync(root, { recursive: true, force: true }) }
