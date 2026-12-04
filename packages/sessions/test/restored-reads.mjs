import assert from "node:assert/strict"
import { cp, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { fileURLToPath } from "node:url"
import { SessionCatalog } from "../dist/catalog.js"
import { NativeStores } from "../dist/read-only-sqlite.js"
import { homePlace, SAVED_HISTORY_READERS } from "../dist/readers.js"
import { RecordStore } from "../dist/record-store.js"

/**
 * A session its harness deleted reads back from the record store a page at a time, and every page asks two things of
 * the store: whether it holds the session, and whether its restored home is still the newest capture's. Neither reads
 * the session's every unit (`units`: a Cursor agent's store is 450 thousand, 0.4 to 2 s and hundreds of MB of the sync
 * daemon's heap a page) nor walks every capture of every session (`captures`: 0.25 to 1.9 s a page on 1.4 million),
 * as they did on 2026-12-02 while a host started, until the daemon retired for its memory. The captures are indexed by
 * session once, in a backfill pass's process, and the newest capture of a session is read by that index.
 */
const stores = new NativeStores(false)
const fixture = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "child-transcripts", "claude")
const root = await mkdtemp(join(tmpdir(), "mako-restored-reads-"))
const asked = { units: 0, captures: 0, restore: 0 }
const spied = Object.fromEntries(Object.keys(asked).map((name) => [name, RecordStore.prototype[name]]))
for (const name of Object.keys(asked)) {
  RecordStore.prototype[name] = function (...args) {
    asked[name] += 1
    return spied[name].apply(this, args)
  }
}
try {
  await cp(fixture, root, { recursive: true })
  const home = join(root, "home")
  const recordsPath = join(root, "records")
  const place = homePlace(home)
  const catalogOver = () => new SessionCatalog(SAVED_HISTORY_READERS.map((reader) => reader(stores, place)), { recordsPath, recordsHome: home, readBack: { readers: SAVED_HISTORY_READERS, stores } })
  const catalog = catalogOver()
  const ref = (await catalog.scan()).find((each) => each.harness === "claude" && !each.childOf)
  assert.ok(ref, "the fixture has a Claude session")
  assert.equal(await catalog.hold(ref.path), true, "the store holds it")
  const whole = await catalog.open(ref.path, false)
  await catalog.stop()

  // Many sessions' captures since, as a store a few months old holds.
  const db = new DatabaseSync(join(recordsPath, "records.sqlite"))
  db.exec("BEGIN")
  const insert = db.prepare("INSERT INTO captures (session, at, versions, new_bytes, stored_bytes, ms, waited_ms, reads, longest_read_ms, rows_read, rows_matched) VALUES (?, ?, 1, 0, 0, 0, 0, 0, 0, 0, 0)")
  for (let at = 0; at < 50_000; at++) insert.run(1_000_000 + (at % 500), Date.now() + at)
  db.exec("COMMIT")
  db.close()
  // A connection plans by the schema it read: a new one each time, as a statement run after the index re-plans with it.
  const planOf = (sql, ...args) => {
    const look = new DatabaseSync(join(recordsPath, "records.sqlite"), { readOnly: true })
    try {
      return JSON.stringify(look.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args))
    } finally {
      look.close()
    }
  }
  const plan = () => planOf("SELECT at FROM captures WHERE session = ? ORDER BY id DESC LIMIT 1", 1)
  // `RecordStore.captureHead`, asked of every cold Thread's Sessions each hour.
  const headPlan = () => planOf("SELECT coalesce(max(c.id), 0) AS capture, coalesce(sum(c.stored_bytes), 0) AS bytes FROM captures c JOIN sessions s ON s.id = c.session WHERE s.harness = ? AND s.native_id = ?", "claude", "x")

  // Its harness deletes it; read back a page at a time.
  await rm(ref.path, { force: true })
  const pageAll = async (reader) => {
    const entries = []
    let before
    for (let pages = 1; ; pages++) {
      const page = await reader.page(ref.path, before, 1)
      assert.ok(page, "the deleted session reads back from its records")
      entries.unshift(...page.entries)
      if (!page.hasEarlier) return { entries, pages }
      before = page.start
    }
  }
  const later = catalogOver()
  await later.scan()
  for (const name of Object.keys(asked)) asked[name] = 0
  const first = await pageAll(later)
  assert.ok(first.pages > 2, `paged in several pages (${first.pages})`)
  assert.equal(first.entries.length, whole.entries.length, "every entry reads back")
  assert.equal(asked.restore, 1, "its home is restored once")
  assert.equal(asked.units, 0, "whether the store holds it is asked without reading its units")
  assert.equal(asked.captures, 0, "nor is every capture of every session read for its newest")
  await later.stop()

  // A backfill pass's process indexes the captures by session, once; a session's newest capture is read by the index.
  assert.doesNotMatch(plan(), /captures_by_session/, "no index before")
  const store = new RecordStore(recordsPath, stores)
  try {
    await store.indexCaptures()
    await store.indexCaptures()
  } finally {
    await store.close()
  }
  assert.match(plan(), /captures_by_session/, `a session's newest capture is read by the index: ${plan()}`)
  assert.match(headPlan(), /COVERING INDEX captures_by_session_bytes/, `and its bytes with it, from the index alone: ${headPlan()}`)
  const indexed = catalogOver()
  await indexed.scan()
  asked.restore = 0
  const again = await pageAll(indexed)
  assert.equal(again.entries.length, whole.entries.length)
  assert.equal(asked.restore, 0, "the home restored before is still the newest capture's")
  await indexed.stop()
  console.log(`Restored reads: ${first.pages} pages of a deleted Session, each asking the store by its keys; the captures indexed by session once`)
} finally {
  Object.assign(RecordStore.prototype, spied)
  await rm(root, { recursive: true, force: true })
}
