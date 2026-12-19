import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import { HistoryLane } from "../dist/scoped-uploads.js"
import { isJournalPath, JOURNAL_COPY_TRANSLATOR, journalCopySource, journalStamp } from "../dist/journal-copies.js"
import { ReadingCopies, ReceivedCopies } from "../dist/reading-copies.js"
import { MemoryRemote } from "./memory-remote.mjs"

/**
 * A Mako Thread whose harness file is gone keeps a reading copy drawn from its journal: its base, then its blocks past
 * what the base covers, each with what streamed into it, masked as every copy is, read by another device with the
 * owner off.
 */

const SECRET = "held-value-0123456789"

/** A journal as the host writes one: metadata naming its Session, a base kept an entry a row, and blocks after it. */
function journal(path, { whole = false } = {}) {
  const db = new DatabaseSync(path)
  db.exec(`CREATE TABLE metadata (id INTEGER PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE base (id INTEGER PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE base_entries (id INTEGER PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE blocks (id INTEGER PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE block_appends (block_id INTEGER NOT NULL, sequence INTEGER NOT NULL, value TEXT NOT NULL, PRIMARY KEY (block_id, sequence))`)
  db.prepare("INSERT INTO metadata VALUES (1, ?)").run(JSON.stringify({ session: { harness: "claude", nativeId: "gone-1", cwd: "/Users/someone/api" }, baseCoveredBlocks: 2 }))
  const based = [{ id: "b-0", type: "user", text: "the earliest ask" }, { id: "b-1", type: "text", text: "the earliest answer" }]
  if (whole) db.prepare("INSERT INTO base VALUES (1, ?)").run(JSON.stringify({ entries: based }))
  else {
    db.prepare("INSERT INTO base VALUES (1, ?)").run(JSON.stringify({ entryRows: based.length }))
    based.forEach((entry, id) => db.prepare("INSERT INTO base_entries VALUES (?, ?)").run(id, JSON.stringify(entry)))
  }
  // Blocks 0 and 1 are what the base covers; then a turn with a reply streamed in two parts, and one carrying a held value.
  const blocks = [
    { id: "covered-0", type: "user", text: "covered" },
    { id: "covered-1", type: "text", text: "covered" },
    { id: "u-2", type: "user", text: "a later ask" },
    { id: "a-3", type: "text", text: "a reply " },
    { id: "u-4", type: "user", text: `use ${SECRET} here` },
  ]
  blocks.forEach((entry, id) => db.prepare("INSERT INTO blocks VALUES (?, ?)").run(id, JSON.stringify(entry)))
  // As the journal keeps a text's growth: the streamed words as a JSON string, then a tool's growth, which a copy leaves out.
  db.prepare("INSERT INTO block_appends VALUES (3, 0, ?)").run(JSON.stringify("streamed in"))
  db.prepare("INSERT INTO block_appends VALUES (3, 1, ?)").run(JSON.stringify({ output: "not text" }))
  db.close()
}

const hide = (value) => JSON.parse(JSON.stringify(value).replaceAll(SECRET, "[held]"))

test("a journal reads as a copy a slice at a time: its base, then the blocks past what the base covers, with what streamed into each", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-journal-copies-"))
  try {
    for (const whole of [false, true]) {
      const path = join(folder, `${randomUUID()}.sqlite`)
      journal(path, { whole })
      assert.ok(isJournalPath(path) && !isJournalPath(join(folder, "session.jsonl")))
      const source = journalCopySource(path, hide)
      assert.ok(source)
      assert.deepEqual([source.ref.harness, source.ref.nativeId, source.ref.cwd, source.view.translator], ["claude", "gone-1", "/Users/someone/api", JOURNAL_COPY_TRANSLATOR])
      assert.equal(source.view.total, 5, "two base entries and three blocks past the base")
      const read = async (start, end) => (await source.view.json(start, end)).map((line) => JSON.parse(Buffer.from(line).toString()))
      const all = await read(0, 5)
      assert.deepEqual(all.map((entry) => entry.id), ["b-0", "b-1", "u-2", "a-3", "u-4"], whole ? "an earlier build's whole base" : "a base kept a row an entry")
      assert.equal(all[3].text, "a reply streamed in")
      assert.equal(all[4].text, "use [held] here", "the values this device holds are masked")
      assert.deepEqual([...await read(0, 1), ...await read(1, 3), ...await read(3, 5)], all, "slices across the base's end read the same")
      source.release()
      assert.match(journalStamp(path), /^journal:/)
    }
    assert.equal(journalCopySource(join(folder, "missing.sqlite")), null)
    const plain = join(folder, `${randomUUID()}.sqlite`)
    new DatabaseSync(plain).exec("CREATE TABLE other (id INTEGER)")
    assert.equal(journalCopySource(plain), null, "a file that isn't a journal has no copy")
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test("a journal-backed Thread's history copy goes to the account, and another device reads it newest first with the owner off", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-journal-copies-"))
  const path = join(folder, `${randomUUID()}.sqlite`)
  journal(path)
  const remote = new MemoryRemote("copies")
  const link = { id: remote.id, base: "https://example.com", authorization: "fixture" }
  // The catalog's own wiring for a journal path (`SessionCatalog.copies`).
  const views = { view: async (asked) => (isJournalPath(asked) ? journalCopySource(asked, hide) : null), stamp: (asked) => journalStamp(asked), translator: () => "t-1" }
  const key = "claude\ngone-1"
  const scope = { paused: false, sessions: [], inventory: { copies: remote.id, originals: "originals", history: "on", keys: [key], readings: [{ key, path }] } }
  const owner = new ReadingCopies(join(folder, "owner"), views, () => {}, { history: new HistoryLane({ sessions: 1, intervalMs: 60_000, bytesPerSecond: 1e9 }), remote: () => remote })
  const reader = new ReceivedCopies(join(folder, "reader"), { remote: () => remote })
  try {
    owner.scope(scope)
    owner.link(link)
    await owner.settled()
    assert.deepEqual(remote.pushed, ["gone-1"])
    owner.stop()
    const newest = await reader.page(link, "claude", "gone-1", undefined, 2)
    assert.deepEqual([newest.start, newest.total, newest.header.translator], [3, 5, JOURNAL_COPY_TRANSLATOR])
    assert.deepEqual(newest.entries.map((entry) => entry.text), ["a reply streamed in", "use [held] here"], "the newest page first, masked")
    const earlier = await reader.page(link, "claude", "gone-1", newest.start, 3)
    assert.deepEqual(earlier.entries.map((entry) => entry.id), ["b-0", "b-1", "u-2"])
    assert.ok(!JSON.stringify([newest, earlier]).includes(SECRET), "the held value never reaches the account")
  } finally {
    owner.stop()
    reader.close()
    await rm(folder, { recursive: true, force: true })
  }
})
