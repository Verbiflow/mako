import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { coldJournalManifest } from "@mako/host/conversations/cold-journal-manifest"
import { JournalWriter } from "@mako/host/conversations/journal-writer"
import { LiveJournal } from "@mako/host/conversations/live-journal"
import { auditSnapshot } from "./performance-audit-fixtures.ts"

/**
 * A journal this build makes keeps a turn's streamed suffixes in a table without a key (`BLOCK_APPENDS_TABLE`), and
 * writes its activity row once a second while it streams. An older build may own it next: each statement builds up to
 * December 2026 run on it, word for word, reads what they read of a journal of the keyed table, and what they write
 * this build reads back. The activity row is exact once the journal closes, and the cold manifest hashes it by rowid.
 */
const OLDER = {
  counts: "SELECT block_id, count(*) AS count FROM block_appends GROUP BY block_id",
  suffixes: "SELECT value FROM block_appends WHERE block_id = ? ORDER BY sequence",
  rows: "SELECT block_id, value, NULL AS patch FROM block_appends ORDER BY block_id, sequence",
  unsettled: "SELECT 1 FROM block_appends LIMIT 1",
  retained: "SELECT rowid AS position, * FROM block_appends ORDER BY rowid",
  activity: "SELECT at, through FROM activity WHERE id=1",
  append: "INSERT INTO block_appends VALUES (?, ?, ?)",
  clear: "DELETE FROM block_appends WHERE block_id=?",
  streamActivity: "UPDATE activity SET at=max(at, ?) WHERE id=1",
  keepActivity: "INSERT OR REPLACE INTO activity VALUES (1, ?, (SELECT coalesce(max(seq), 0) FROM log))",
}
const KEYED = "CREATE TABLE block_appends (block_id INTEGER NOT NULL, sequence INTEGER NOT NULL, value TEXT NOT NULL, PRIMARY KEY (block_id, sequence))"
const FLUSHES = 40

const root = mkdtempSync(join(tmpdir(), "mako-journal-older-"))
const writer = new JournalWriter()
assert.ok(await writer.started())

/** A turn streamed into a journal in `folder`, its answer growing a word a flush, 25 ms apart, left running. */
async function streamed(folder: string, keyed: boolean): Promise<{ id: string; snapshot: LiveSnapshot; lastAt: number }> {
  mkdirSync(folder, { recursive: true })
  const first = auditSnapshot(0)
  if (keyed) {
    // As a journal made before this build holds it.
    const db = new DatabaseSync(join(folder, `${first.session.id}.sqlite`))
    db.exec(KEYED)
    db.close()
  }
  const journal = new LiveJournal(folder, first.session.id)
  let snapshot: LiveSnapshot = { ...first, blocks: [{ type: "text", id: "answer", text: "" }], revision: first.revision + 1, activityAt: 5_000_100 }
  journal.commit(snapshot)
  journal.writeWith(writer)
  let at = 5_000_100
  for (let word = 0; word < FLUSHES; word++) {
    const previous = snapshot
    const [answer] = previous.blocks
    assert.ok(answer?.type === "text")
    at += 25
    snapshot = { ...previous, blocks: [{ ...answer, text: answer.text + `w${word} ` }], revision: previous.revision + 1, activityAt: at }
    journal.commit(snapshot, previous)
  }
  journal["settleWrites"]()
  if (!keyed) {
    const db = new DatabaseSync(join(folder, `${first.session.id}.sqlite`), { readOnly: true })
    const held = Number(db.prepare(OLDER.activity).get()?.at)
    db.close()
    assert.ok(Math.floor(held / 1000) === Math.floor(at / 1000) && held < at, `streaming, the row holds the second, not each flush: ${held} of ${at}`)
  }
  await journal.close()
  return { id: first.session.id, snapshot, lastAt: at }
}

try {
  const fresh = await streamed(join(root, "new"), false)
  const keyed = await streamed(join(root, "keyed"), true)
  const open = (folder: string, id: string) => new DatabaseSync(join(root, folder, `${id}.sqlite`))
  const now = open("new", fresh.id), before = open("keyed", keyed.id)
  try {
    assert.doesNotMatch(String(now.prepare("SELECT sql FROM sqlite_schema WHERE name='block_appends'").get()?.sql), /PRIMARY KEY/)
    assert.match(String(before.prepare("SELECT sql FROM sqlite_schema WHERE name='block_appends'").get()?.sql), /PRIMARY KEY/)
    for (const read of ["counts", "rows", "unsettled"] as const)
      assert.deepEqual(now.prepare(OLDER[read]).all(), before.prepare(OLDER[read]).all(), `an older build's ${read} read the same of both`)
    assert.deepEqual(now.prepare(OLDER.suffixes).all(0), before.prepare(OLDER.suffixes).all(0))
    assert.ok(now.prepare(OLDER.suffixes).all(0).length > 0, "the turn's suffixes are there to read")
    assert.equal(now.prepare(OLDER.retained).all().length, now.prepare(OLDER.rows).all().length, "the manifest's rowid read takes every row")
    assert.equal(Number(now.prepare(OLDER.activity).get()?.at), fresh.lastAt, "closed, the activity row is exact")

    // An older writer goes on with the turn: its next suffix, then its activity statements.
    const next = now.prepare(OLDER.counts).get()
    now.prepare(OLDER.append).run(0, Number(next?.count), JSON.stringify("older "))
    now.prepare(OLDER.streamActivity).run(fresh.lastAt + 2_000)
    now.prepare(OLDER.keepActivity).run(fresh.lastAt + 3_000)
  } finally {
    now.close()
    before.close()
  }
  const again = new LiveJournal(join(root, "new"), fresh.id)
  try {
    const [answer] = again.read()?.blocks ?? []
    assert.ok(answer?.type === "text")
    const streamedText = fresh.snapshot.blocks[0]?.type === "text" ? fresh.snapshot.blocks[0].text : ""
    assert.equal(answer.text, streamedText + "older ", "this build reads what the older writer appended")
    assert.equal(again.lastMoved, fresh.lastAt + 3_000)
  } finally {
    await again.close()
  }

  // Settled, as the cold pass takes it: the manifest of a journal of either table hashes it alike.
  const settled = open("new", fresh.id)
  try {
    settled.prepare(OLDER.clear).run(0)
    assert.equal(settled.prepare(OLDER.unsettled).get(), undefined)
    assert.equal(coldJournalManifest(settled, "binding", 1).version, 1, "the cold manifest reads a new journal")
  } finally {
    settled.close()
  }
  console.log(`PASS: an older build's reads of a new journal's ${FLUSHES} streamed suffixes match a keyed journal's; its writes are read back; the activity row holds the second while streaming and the exact time once closed; the cold manifest takes it`)
} finally {
  await writer.stop()
  rmSync(root, { recursive: true, force: true })
}
