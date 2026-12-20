import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import { copiedBaseBytes, LiveJournal } from "@mako/host/conversations/live-journal"

// A journal's base header is kept as columns (`base_header`) written with the base row, so the sweep never parses a
// copy an earlier build kept whole in the row. Journals written before the table existed are given one lazily: a
// page's row as a writable opening finds it, a whole copy at its next write; until then a whole copy is measured by
// its size alone.

const root = mkdtempSync(join(tmpdir(), "mako-journal-header-"))
const HeaderSchema = z.object({ bytes: z.number(), entry_rows: z.number().nullable(), entries: z.number().nullable(), harness: z.string().nullable() })

/** A journal as an earlier build left it: the tables it made, without `base_header` or its triggers. */
function earlierJournal() {
  const id = randomUUID()
  new LiveJournal(root, id).close()
  const path = join(root, `${id}.sqlite`)
  const db = new DatabaseSync(path)
  db.exec("DROP TRIGGER base_header_inserted; DROP TRIGGER base_header_updated; DROP TRIGGER base_header_deleted; DROP TABLE base_header")
  db.close()
  return { id, db: () => new DatabaseSync(path) }
}

function header(db: DatabaseSync) {
  const row = db.prepare("SELECT bytes, entry_rows, entries, harness FROM base_header WHERE id=1").get()
  return row ? HeaderSchema.parse(row) : undefined
}

const ref = { harness: "test-provider", nativeId: "native-1", path: "/Users/someone/session.jsonl" }
const entries = Array.from({ length: 2_000 }, (_, index) => ({ type: "text", id: `entry-${index}`, text: "x".repeat(200) }))
const whole = JSON.stringify({ start: 0, hasEarlier: false, preview: false, ref, entries })
const page = JSON.stringify({ start: 0, hasEarlier: false, preview: false, ref, entryRows: 3 })

try {
  {
    // A copy an earlier build kept whole in the base row is measured by its size, without parsing it: a row that isn't
    // JSON at all is measured the same, where `json_extract` failed on it.
    const { id, db } = earlierJournal()
    const write = db()
    write.prepare("INSERT OR REPLACE INTO base VALUES (1, ?)").run(`{${"x".repeat(200_000)}`)
    write.close()
    assert.equal(copiedBaseBytes(root, id), 200_001, "a whole copy is measured by its size alone")
  }

  {
    const { id, db } = earlierJournal()
    const write = db()
    write.prepare("INSERT OR REPLACE INTO base VALUES (1, ?)").run(whole)
    write.close()
    assert.equal(copiedBaseBytes(root, id), Buffer.byteLength(whole), "before any opening, the copy's bytes")

    // A writable opening makes the table and its triggers, and leaves a whole copy's row to its next write.
    new LiveJournal(root, id).close()
    const opened = db()
    assert.equal(header(opened), undefined, "a whole copy isn't parsed as the journal opens")
    opened.close()
    assert.equal(copiedBaseBytes(root, id), Buffer.byteLength(whole), "and is still measured by its size")

    // Its next write, by this build or an earlier one that knows nothing of the table, gives it its header.
    const earlier = db()
    earlier.prepare("INSERT OR REPLACE INTO base VALUES (1, ?)").run(page)
    earlier.exec("INSERT INTO base_entries VALUES (0, '\"a\"'), (1, '\"bb\"'), (2, '\"ccc\"'), (3, '\"rows written ahead\"')")
    assert.deepEqual(header(earlier), { bytes: Buffer.byteLength(page), entry_rows: 3, entries: null, harness: ref.harness }, "the trigger writes the header with the row")
    earlier.close()
    assert.equal(copiedBaseBytes(root, id), Buffer.byteLength(page) + 3 + 4 + 5, "the page and the rows it names, not the rows ahead")

    // A header that no longer matches its row (made some other way than through the base row) is read past.
    const stale = db()
    stale.exec("UPDATE base_header SET bytes = bytes + 1, entry_rows = NULL")
    stale.close()
    assert.equal(copiedBaseBytes(root, id), Buffer.byteLength(page) + 3 + 4 + 5, "a header of another size is not trusted")

    const cleared = db()
    cleared.prepare("INSERT OR REPLACE INTO base VALUES (1, 'null')").run()
    assert.deepEqual(header(cleared), { bytes: 4, entry_rows: null, entries: null, harness: null }, "no base: a header that says so")
    cleared.exec("DELETE FROM base")
    assert.equal(header(cleared), undefined, "a deleted row takes its header")
    cleared.close()
    assert.equal(copiedBaseBytes(root, id), 0)
  }

  {
    // A page's row an earlier build wrote gets its header as soon as a writable opening finds it.
    const { id, db } = earlierJournal()
    const write = db()
    write.prepare("INSERT OR REPLACE INTO base VALUES (1, ?)").run(page)
    write.close()
    new LiveJournal(root, id).close()
    const opened = db()
    assert.deepEqual(header(opened), { bytes: Buffer.byteLength(page), entry_rows: 3, entries: null, harness: ref.harness }, "backfilled at opening")
    opened.close()
  }

  {
    // A whole copy written after the table exists has its entries counted in its header, read without parsing it.
    const id = randomUUID()
    new LiveJournal(root, id).close()
    const db = new DatabaseSync(join(root, `${id}.sqlite`))
    db.prepare("INSERT OR REPLACE INTO base VALUES (1, ?)").run(whole)
    assert.deepEqual(header(db), { bytes: Buffer.byteLength(whole), entry_rows: null, entries: entries.length, harness: ref.harness })
    db.close()
  }
  console.log("PASS: a journal's base header is written with its row by any build, given lazily to older journals, and read without parsing a whole copy")
} finally {
  rmSync(root, { recursive: true, force: true })
}
