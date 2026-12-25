import assert from "node:assert/strict"
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readSync, writeFileSync, writeSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { pendingCommit } from "../dist/read-only-sqlite.js"

/**
 * `pendingCommit` against a real SQLite store whose index header (in `-shm`) is put back as it was before a commit, the
 * way a writer leaves it between writing a commit to `-wal` and indexing it, and against headers a torn or stale read of
 * `-shm` could show: each must count as pending, and only a consistent index with nothing past it as settled.
 */
const dir = await mkdtemp(join(tmpdir(), "mako-pending-commit-"))
try {
  const file = join(dir, "store.db")
  const files = [file, `${file}-wal`]
  const db = new DatabaseSync(file)
  db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE t (id INTEGER PRIMARY KEY, x INTEGER)")
  db.exec("INSERT INTO t VALUES (1, 0)")
  const fd = openSync(`${file}-shm`, "r+")
  const header = () => {
    const bytes = Buffer.alloc(96)
    readSync(fd, bytes, 0, 96, 0)
    return bytes
  }
  const put = (bytes) => writeSync(fd, bytes, 0, 96, 0)
  /** One commit of one page, one frame, its index header put back as before it; returns the header that holds it. */
  let writes = 0
  const hidden = () => {
    const before = header()
    db.prepare("UPDATE t SET x = ? WHERE id = 1").run(++writes)
    const after = header()
    put(before)
    return after
  }

  assert.equal(pendingCommit(files), null, "a store with every commit indexed has none pending")

  // A commit of a single frame, the first past the index.
  hidden()
  const first = pendingCommit(files)
  assert.ok(first, "a one-frame commit not yet indexed is pending")
  // Another commit at the same frames (a writer taking the index as it is, over one gone before indexing): another key.
  const second = hidden()
  const next = pendingCommit(files)
  assert.ok(next && next !== first, `another commit in the same place is another key (${first}, ${next})`)
  put(second)
  assert.equal(pendingCommit(files), null, "and none once it's indexed")

  // What a torn or stale read could show counts as pending.
  const settled = header()
  const torn = Buffer.from(settled)
  torn[48 + 16] ^= 1
  put(torn)
  assert.ok(pendingCommit(files), "a header whose two copies differ (being written) is pending")
  const unbuilt = Buffer.from(settled)
  unbuilt[12] = 0
  unbuilt[48 + 12] = 0
  put(unbuilt)
  assert.ok(pendingCommit(files), "an index not built yet is pending")
  const stale = Buffer.from(settled)
  stale[32] ^= 1
  stale[48 + 32] ^= 1
  put(stale)
  assert.ok(pendingCommit(files), "an index with frames but salts other than its WAL's (older than it) is pending")
  put(settled)
  assert.equal(pendingCommit(files), null, "the header put back is settled again")

  // After a checkpoint the WAL starts over with new salts; frames left past the new index, commits among them, are of
  // the old WAL and are nobody's pending commit.
  for (let n = 0; n < 5; n++) db.exec("UPDATE t SET x = x + 1 WHERE id = 1")
  db.exec("PRAGMA wal_checkpoint(PASSIVE)")
  db.exec("UPDATE t SET x = x + 1 WHERE id = 1")
  assert.equal(pendingCommit(files), null, "an older WAL's commits past a restarted index aren't pending")
  const restarted = hidden()
  assert.ok(pendingCommit(files), "a commit not yet indexed after a restart is pending")
  put(restarted)
  assert.equal(pendingCommit(files), null, "and none once it's indexed")
  closeSync(fd)
  db.close()

  // The first commit into a WAL made again after its last writer closed: recovery left the index with salts of zero
  // and nothing indexed, and the writer's frames carry the salts it picked for the WAL header, which the index gets last.
  const fresh = join(dir, "fresh.db")
  const freshFiles = [fresh, `${fresh}-wal`]
  {
    const made = new DatabaseSync(fresh)
    made.exec("PRAGMA journal_mode=WAL; CREATE TABLE t (x INTEGER)")
    made.close()
  }
  assert.equal(existsSync(`${fresh}-wal`), false, "the last writer's close took its WAL away")
  const reader = new DatabaseSync(fresh, { readOnly: true })
  reader.prepare("SELECT count(*) FROM t").get()
  const empty = readFileSync(`${fresh}-shm`).subarray(0, 96)
  assert.equal(empty.readUInt32LE(16), 0, "the index recovery left holds no frame")
  const writer = new DatabaseSync(fresh)
  writer.exec("INSERT INTO t VALUES (1)")
  const indexed = readFileSync(`${fresh}-shm`).subarray(0, 96)
  const freshFd = openSync(`${fresh}-shm`, "r+")
  writeSync(freshFd, empty, 0, 96, 0)
  assert.ok(pendingCommit(freshFiles), "the first commit into a WAL made again, not yet indexed, is pending")
  writeSync(freshFd, indexed, 0, 96, 0)
  closeSync(freshFd)
  assert.equal(pendingCommit(freshFiles), null, "and none once it's indexed")

  // A file there that can't be read leaves the store unread, not settled; only a missing one holds nothing.
  const refused = join(dir, "refused.db")
  copyFileSync(fresh, refused)
  copyFileSync(`${fresh}-wal`, `${refused}-wal`)
  mkdirSync(`${refused}-shm`)
  assert.ok(pendingCommit([refused, `${refused}-wal`]), "a -shm that can't be read counts as pending")
  writer.close()
  reader.close()

  // WAL files a reader can meet as they're made: empty holds nothing; shorter than its header is being written.
  const other = join(dir, "other.db")
  copyFileSync(file, other)
  writeFileSync(`${other}-shm`, Buffer.alloc(32768))
  writeFileSync(`${other}-wal`, "")
  assert.equal(pendingCommit([other, `${other}-wal`]), null, "an empty WAL has nothing pending")
  writeFileSync(`${other}-wal`, Buffer.alloc(10))
  assert.ok(pendingCommit([other, `${other}-wal`]), "a WAL shorter than its header is pending")
  assert.equal(pendingCommit([join(dir, "missing.db"), join(dir, "missing.db-wal")]), null, "a store with no WAL has nothing pending")
} finally {
  await rm(dir, { recursive: true, force: true })
}
console.log("pending commit: one not yet indexed is found by its own key, the first into a fresh WAL too; a torn, unbuilt, stale or unreadable index counts as pending; an older WAL's frames don't")
