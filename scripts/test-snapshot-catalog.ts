import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { chmod, mkdtemp, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { SnapshotCatalog } from "@mako/host/workspaces/snapshot-catalog"
import { SnapshotCatalogWriter } from "@mako/host/workspaces/snapshot-catalog-writer"
import type { SnapshotRecord } from "@mako/host/workspaces/snapshot-retention"
import { LiveJournal, SnapshotSettlementReader, readSnapshotSettlement } from "@mako/host/conversations/live-journal"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { auditSnapshot } from "./performance-audit-fixtures"

/*
 * The rewind budget reads the checkpoint catalog and the conversations' settlement many times a pass. Both are kept
 * between reads now: the catalog in memory, updated by this connection's writes, and the settlement per journal,
 * read again only where a journal's files changed. Neither may ever answer with what's no longer so.
 */
const root = await realpath(await mkdtemp(join(tmpdir(), "mako-snapshot-catalog-")))
const path = join(root, "snapshots.sqlite")
const db = new DatabaseSync(path)
db.exec(`PRAGMA journal_mode=WAL;
  CREATE TABLE snapshots (id TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE groups (id TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE restores (id TEXT PRIMARY KEY, value TEXT NOT NULL);`)
const other = new DatabaseSync(path)
const record = (scope: string, createdAt: number, extra: Partial<SnapshotRecord> = {}): SnapshotRecord => ({
  id: randomUUID(), scope, gitDir: join(scope, ".git"), createdAt, files: 1, head: `refs/heads/main:${"a".repeat(40)}`,
  tree: "b".repeat(40), indexDigest: "absent", storage: { kind: "private", bytes: 100 }, ...extra,
})
const ids = (records: readonly SnapshotRecord[]) => records.map((row) => row.id)
const journals: LiveJournal[] = []
try {
  const catalog = new SnapshotCatalog(db)
  const a = record("/work/a", 1), b = record("/work/a", 3), c = record("/work/b", 2)
  for (const row of [a, b, c]) catalog.insert(row)
  assert.deepEqual(ids(catalog.scope("/work/a")), [b.id, a.id], "a workspace's records, newest first")
  const read = catalog.records()
  assert.equal(catalog.records(), read, "an unchanged catalog is not read again")

  // Its own writes change the copy in place, and a list a caller holds stays as it read it.
  const held = catalog.scope("/work/a")
  catalog.update({ ...a, createdAt: 5 })
  catalog.delete(c.id)
  assert.deepEqual(ids(held), [b.id, a.id])
  assert.deepEqual(ids(catalog.scope("/work/a")), [a.id, b.id])
  assert.deepEqual(ids(catalog.scope("/work/b")), [])
  assert.equal(catalog.record(c.id), undefined)
  assert.equal(catalog.record(a.id)?.createdAt, 5)

  // Another connection's write, and a write on this one that went around the catalog, are both read again.
  const d = record("/work/b", 4)
  other.prepare("INSERT INTO snapshots VALUES (?, ?)").run(d.id, JSON.stringify(d))
  assert.equal(catalog.record(d.id)?.scope, "/work/b", "another connection's insert")
  other.prepare("UPDATE snapshots SET value=json_set(value, '$.retiring', json('true')) WHERE id=?").run(b.id)
  assert.equal(catalog.record(b.id)?.retiring, true, "another connection's update")
  db.prepare("DELETE FROM snapshots WHERE id=?").run(d.id)
  assert.equal(catalog.record(d.id), undefined, "a write on this connection made around the catalog")
  // A write of this host's between another's and the next read still sees the other's.
  const e = record("/work/c", 6), f = record("/work/c", 7)
  other.prepare("INSERT INTO snapshots VALUES (?, ?)").run(e.id, JSON.stringify(e))
  catalog.insert(f)
  assert.deepEqual(ids(catalog.scope("/work/c")), [f.id, e.id])

  // Holds: a record's own fields, until its preview lease runs out; a group asked for with its parts.
  const now = Date.now()
  const leased = record("/work/d", 8, { retainUntil: now + 1_000 })
  catalog.insert(leased)
  assert.ok(catalog.held([], now).has(leased.id))
  assert.ok(!catalog.held([], now + 2_000).has(leased.id), "a lease that ran out no longer holds")
  assert.ok(catalog.held([], now).has(b.id), "a retiring record is held")
  const group = { id: randomUUID(), scope: "/work", createdAt: 9, files: 2, parts: [{ path: "a", id: a.id }, { path: "c", id: e.id }] }
  catalog.saveGroup(group)
  const whole = catalog.held([group.id])
  assert.ok(whole.has(a.id) && whole.has(e.id), "a held group holds its parts")
  assert.ok(!catalog.held([a.id]).has(e.id), "a part alone holds no other: another group of it is another point")
  assert.deepEqual([...catalog.expand([group.id])].sort(), [group.id, a.id, e.id].sort())
  // A group goes with the last of its parts, never before; one a store kept from before that is swept.
  const shared = { id: randomUUID(), scope: "/work", createdAt: 10, files: 2, parts: [{ path: "c", id: e.id }, { path: "d", id: leased.id }] }
  await catalog.saveGroup(shared)
  await catalog.delete(leased.id)
  assert.deepEqual(catalog.groupsOf(e.id).map((row) => row.id).sort(), [group.id, shared.id].sort(), "a group with a part left stays")
  const sole = { id: randomUUID(), scope: "/work", createdAt: 11, files: 1, parts: [{ path: "f", id: f.id }] }
  await catalog.saveGroup(sole)
  await catalog.delete(f.id)
  assert.equal(catalog.group(sole.id), undefined, "a group goes with its last part")
  assert.equal(db.prepare("SELECT 1 FROM groups WHERE id=?").get(sole.id), undefined, "from the disk too")
  const insertGroup = other.prepare("INSERT INTO groups VALUES (?, ?)")
  for (let index = 0; index < 5; index++) {
    const id = randomUUID()
    insertGroup.run(id, JSON.stringify({ id, scope: "/work", createdAt: 1, files: 1, parts: [{ path: "gone", id: randomUUID() }] }))
  }
  assert.deepEqual([await catalog.sweepGroups(3), await catalog.sweepGroups(3), await catalog.sweepGroups(3)], [3, 2, 0], "leftover groups are swept a few at a time")
  assert.deepEqual([...catalog.groups()].map((row) => row.id).sort(), [group.id, shared.id].sort(), "and only those with nothing left")
  await catalog.deleteGroup(shared.id)
  catalog.deleteGroup(group.id)
  assert.ok(!catalog.held([group.id]).has(e.id))
  console.log("PASS: the checkpoint catalog is read once, follows its own writes, and reads again after anyone else's")

  // With a writer: its writes are in the copy at once and on the disk once they settle, its own never drop the copy, and
  // anyone else's write, even one landing while its own are in flight, is read again.
  {
    const writerPath = join(root, "written.sqlite")
    const main = new DatabaseSync(writerPath)
    main.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; CREATE TABLE snapshots (id TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE groups (id TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE restores (id TEXT PRIMARY KEY, value TEXT NOT NULL);`)
    const writer = new SnapshotCatalogWriter(writerPath)
    const written = new SnapshotCatalog(main, writer)
    // Another host, opened as every connection to the store is: a write while the writer's transaction holds the lock
    // waits for its commit. Opened without the wait, its INSERT below failed "database is locked" on CI (#1757's gate).
    const elsewhere = new DatabaseSync(writerPath)
    elsewhere.exec("PRAGMA busy_timeout=5000")
    const onDisk = (id: string) => elsewhere.prepare("SELECT 1 FROM snapshots WHERE id=?").get(id) !== undefined
    try {
      const first = record("/w/a", 1), second = record("/w/a", 2)
      const going = written.insert(first)
      assert.equal(written.record(first.id)?.id, first.id, "in the copy at once")
      await going
      assert.ok(onDisk(first.id), "and on the disk once it settles")
      const kept = written.record(first.id)
      await written.insert(second)
      await written.update({ ...second, createdAt: 3 })
      assert.equal(written.record(first.id), kept, "its own writes leave the copy as it is, nothing parsed again")
      assert.equal(written.record(second.id)?.createdAt, 3)
      const third = record("/w/b", 4), theirs = record("/w/b", 5)
      const mine = written.insert(third)
      elsewhere.prepare("INSERT INTO snapshots VALUES (?, ?)").run(theirs.id, JSON.stringify(theirs))
      await mine
      assert.deepEqual(ids(written.scope("/w/b")), [theirs.id, third.id], "another's write while its own was in flight is read")
      assert.notEqual(written.record(first.id), kept, "the copy read again")
      await written.delete(first.id)
      assert.ok(!onDisk(first.id) && written.record(first.id) === undefined)
      await assert.rejects(written.other("INSERT INTO nowhere VALUES (1)"), /couldn't be written/, "a failed write is the caller's to see")
      assert.deepEqual(ids(written.scope("/w/a")), [second.id], "and the copy is read again from the disk")
      // Another host's transaction holding the lock: the writer waits it out rather than failing.
      const waited = record("/w/c", 6)
      elsewhere.exec("BEGIN IMMEDIATE")
      const waiting = written.insert(waited)
      await new Promise((resolve) => setTimeout(resolve, 300))
      elsewhere.exec("COMMIT")
      await waiting
      assert.ok(onDisk(waited.id), "a write while another connection holds the lock waits for it, and lands")
    } finally {
      await writer.close()
      elsewhere.close()
      main.close()
    }
    console.log("PASS: the catalog's writes go off the thread, in the copy at once, on the disk when they settle, tell their own from anyone else's, and wait out another's lock")
  }

  // Settlement: the reader answers as a whole read does, after each change, reading again only what changed.
  const conversations = join(root, "conversations")
  const settled = async () => {
    const reader = new SnapshotSettlementReader(conversations)
    return { reader, first: await reader.read() }
  }
  const sorted = (value: Awaited<ReturnType<typeof readSnapshotSettlement>>) => ({ ...value, named: [...value.named].sort(), held: [...value.held].sort(), read: [...value.read].sort() })
  const residents: { journal: LiveJournal; snapshot: LiveSnapshot }[] = []
  for (let index = 0; index < 3; index++) {
    const id = randomUUID(), base = auditSnapshot(0, "fixture", 0, 0), before = randomUUID(), after = randomUUID()
    const snapshot: LiveSnapshot = { ...base, session: { ...base.session, id, cwd: join(root, `repo-${index}`), status: "closed", connection: "disconnected" },
      requests: [{ id: randomUUID(), createdAt: Date.now(), status: "completed", text: "settled turn", attachments: [], snapshots: {
        before: { kind: "ready", snapshot: { id: before, scope: join(root, `repo-${index}`), createdAt: 1, files: 1 } },
        after: { kind: "ready", snapshot: { id: after, scope: join(root, `repo-${index}`), createdAt: 2, files: 1 } },
      } }] }
    const journal = new LiveJournal(conversations, id)
    journal.commit(snapshot)
    journals.push(journal)
    residents.push({ journal, snapshot })
  }
  const { reader, first } = await settled()
  assert.deepEqual(sorted(first), sorted(await readSnapshotSettlement(conversations)))
  assert.equal(first.named.size, 6)
  const busy = residents[1]!
  const pending = { ...busy.snapshot, revision: busy.snapshot.revision + 1,
    requests: [...busy.snapshot.requests, { id: randomUUID(), createdAt: Date.now(), status: "queued" as const, text: "pending turn", attachments: [] }] }
  busy.journal.commit(pending, busy.snapshot)
  const second = await reader.read()
  assert.deepEqual(sorted(second), sorted(await readSnapshotSettlement(conversations)), "a journal that changed is read again")
  assert.equal(second.named.size, 6, "a message waiting its turn takes nothing from what the settled turns name")
  const last = residents[2]!
  await rm(join(conversations, `${last.snapshot.session.id}.sqlite`))
  const third = await reader.read()
  assert.equal(third.named.size, 4, "a journal that's gone names nothing")
  assert.equal(third.read.has(last.snapshot.session.id), false, "and wasn't read")
  console.log("PASS: settlement read again only from changed journals answers as a whole read does")

  // A conversation this host holds in memory is asked there: its journal isn't opened, and what it hasn't written yet counts.
  const first0 = residents[0]!, memoryOnly = randomUUID(), settledIds = [...(await reader.read()).named.keys()]
  let resident: LiveSnapshot["requests"] | undefined = [...first0.snapshot.requests, { id: randomUUID(), createdAt: Date.now(), status: "dispatching", text: "a turn at work", attachments: [],
    snapshots: { before: { kind: "ready", snapshot: { id: memoryOnly, scope: join(root, "repo-0"), createdAt: 3, files: 1 } } } }]
  const atWork = new SnapshotSettlementReader(conversations, () => false, (id) => id === first0.snapshot.session.id ? resident : undefined)
  const workPath = join(conversations, `${first0.snapshot.session.id}.sqlite`)
  // Closed first: SQLite takes a file this process has open again without asking for leave to read it.
  await first0.journal.close()
  await chmod(workPath, 0o000)
  try {
    const held = await atWork.read()
    assert.deepEqual([...held.held], [memoryOnly], "its turn at work keeps its own checkpoint, and none of the settled ones")
    assert.deepEqual([...held.named.keys()].sort(), [...settledIds, memoryOnly].sort())
    assert.ok(held.complete, "its journal, unreadable now, isn't asked")
    // Let go, its journal is all there is to ask, and it can't be read: which checkpoints are its own isn't known.
    resident = undefined
    const unread = await atWork.read()
    assert.equal(unread.complete, false)
    assert.ok(!unread.read.has(first0.snapshot.session.id))
  } finally {
    await chmod(workPath, 0o600)
  }
  assert.deepEqual(sorted(await atWork.read()), sorted(await readSnapshotSettlement(conversations)), "readable again, it's read as a whole read does")
  // No journal at all beside a store of checkpoints is journals that went missing, never proof that nothing names them.
  const nowhere = await new SnapshotSettlementReader(join(root, "not-there")).read()
  assert.deepEqual([nowhere.valid, nowhere.complete], [true, false])
  console.log("PASS: a conversation in memory is asked there, and one that can't be read leaves the evidence incomplete")
} finally {
  for (const journal of journals) journal.close()
  other.close()
  db.close()
  await rm(root, { recursive: true, force: true })
}
