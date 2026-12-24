import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import { DeviceIdSchema, MoveIdSchema } from "@mako/host/contracts/thread-execution"
import { SYNC_WINDOW_MS } from "@mako/host/contracts/sync-window"
import { planColdJournal, validateColdJournalRestore, type ColdJournalInput } from "@mako/host/conversations/cold-journal-plan"
import { RANGE_LAYOUT } from "@mako/host/conversations/journal-append-ranges"
import { LiveJournal } from "@mako/host/conversations/live-journal"
import { openReadOnly } from "@mako/sessions/read-only-sqlite"
import { ThreadStore } from "@mako/host/threads/store"
import { auditSnapshot } from "./performance-audit-fixtures.js"

const createdAt = 1_750_000_000_000
const owner = JSON.stringify(["https://example.com", "fixture"])

async function fixture(run: (input: ColdJournalInput, file: string) => Promise<void> | void, turns = 2) {
  const root = mkdtempSync(join(tmpdir(), "mako-cold-journal-"))
  const store = new ThreadStore(join(root, "threads.sqlite"))
  try {
    const snapshot = auditSnapshot(turns)
    const { id: conversation, harness, nativeId } = snapshot.session
    const facts = { conversationId: conversation, createdAt, harness, bindings: [] }
    store.registerJournal(facts, store.person(), owner)
    const binding = { id: conversation, provider: harness, nativeId, path: join(root, "fixture"), coveredBlocks: 0, includesBase: false }
    store.registerJournal({ ...facts, bindings: [binding] }, store.person())
    snapshot.control = { activeBindingId: conversation, bindings: [binding], merges: [], transfers: [] }
    snapshot.session.status = "ready"
    snapshot.session.connection = "hibernated"
    snapshot.createdAt = createdAt
    for (const request of snapshot.requests) request.status = "completed"
    snapshot.base = {
      ref: { harness, nativeId: "fixture-native", path: binding.path }, start: 0, total: 1, hasEarlier: false,
      entries: [{ type: "text", id: "prior", text: "Earlier answer 🐟" }],
    }
    const journal = new LiveJournal(root, conversation)
    try {
      journal.commit(snapshot, undefined, undefined, "restore")
    } finally {
      await journal.close()
    }
    await run({ root, conversation, store, owner, enrollment: "fixture", quietAt: () => createdAt, now: createdAt + SYNC_WINDOW_MS + 1 }, join(root, conversation + ".sqlite"))
  } finally {
    store.close()
    rmSync(root, { recursive: true, force: true })
  }
}

function manifest(input: ColdJournalInput) {
  const result = planColdJournal(input)
  assert.equal(result.state, "keep")
  assert.equal(result.reason, "no-journal-backup")
  return result.manifest
}

function edit(file: string, sql: string) {
  const db = new DatabaseSync(file)
  try { db.exec(sql) } finally { db.close() }
}

async function replay({ root, conversation }: ColdJournalInput) {
  const journal = new LiveJournal(root, conversation)
  try {
    return { snapshot: journal.read(), log: journal.makoLog() }
  } finally {
    await journal.close()
  }
}

test("only a complete staged reconstruction replays the original journal, and neither authorizes eviction", () =>
  fixture(async (input, file) => {
    const before = readFileSync(file)
    const names = readdirSync(input.root)
    const expected = manifest(input)
    assert.deepEqual(readdirSync(input.root), names)
    assert.deepEqual(readFileSync(file), before)
    assert.equal(expected.blocks.rows, 6)
    assert.equal(expected.base.rows, 1)
    assert.equal(expected.base.bytes, Buffer.byteLength(JSON.stringify({ type: "text", id: "prior", text: "Earlier answer 🐟" })))
    assert.doesNotMatch(JSON.stringify(expected), /fixture|example\.com|Earlier answer|Inspect file/)
    const staged = { ...input, root: join(input.root, "stage") }
    mkdirSync(staged.root)
    const target = join(staged.root, input.conversation + ".sqlite")
    assert.equal(validateColdJournalRestore(expected, staged), false)
    assert.deepEqual(readdirSync(staged.root), [])
    copyFileSync(file, target)
    edit(target, "DELETE FROM blocks; DELETE FROM base_entries")
    const { database: original } = openReadOnly(file)
    try {
      for (const table of ["blocks", "base_entries"]) {
        assert.equal(validateColdJournalRestore(expected, staged), false)
        const db = new DatabaseSync(target)
        try {
          const insert = db.prepare(`INSERT INTO ${table} VALUES (?, ?)`)
          for (const row of original.prepare(`SELECT * FROM ${table} ORDER BY id DESC`).iterate()) insert.run(row.id, row.value)
        } finally {
          db.close()
        }
      }
    } finally {
      original.close()
    }
    assert.equal(validateColdJournalRestore(expected, staged), true)
    assert.equal(validateColdJournalRestore(expected, { ...staged, enrollment: "another" }), false)
    assert.deepEqual(await replay(staged), await replay(input))
    assert.equal(planColdJournal(staged).state, "keep")
  }))

test("a settled journal can keep the exact range layout, with no pending patches", () =>
  fixture((input, file) => {
    const original = manifest(input)
    edit(file, RANGE_LAYOUT.join(";"))
    const expected = manifest(input)
    assert.notEqual(expected.retained, original.retained)
    assert.equal(validateColdJournalRestore(expected, input), true)
    edit(file, "INSERT INTO block_append_ranges VALUES (0, 0, '[0,[]]')")
    assert.equal("manifest" in planColdJournal(input), false)
    edit(file, "DELETE FROM block_append_ranges; DROP TRIGGER block_append_ranges_delete")
    assert.equal("manifest" in planColdJournal(input), false)
    edit(file, "CREATE TRIGGER block_append_ranges_delete AFTER DELETE ON block_appends BEGIN SELECT 1; END")
    assert.equal("manifest" in planColdJournal(input), false)
  }))

test("a journal with a later build's table besides every one this build knows is kept as newer, not as unreadable", () =>
  fixture((input, file) => {
    manifest(input)
    edit(file, "CREATE TABLE later_index (id INTEGER PRIMARY KEY)")
    assert.deepEqual(planColdJournal(input), { state: "keep", reason: "newer-layout" })
    // One missing a table this build knows is still unreadable, a later table beside it or not.
    edit(file, "DROP TABLE prompted")
    assert.deepEqual(planColdJournal(input), { state: "keep", reason: "unreadable" })
  }))

test("payload edits, retained state changes and incomplete journals invalidate a local match", () =>
  fixture((input, file) => {
    const expected = manifest(input)
    const staged = { ...input, root: join(input.root, "stage") }
    mkdirSync(staged.root)
    const target = join(staged.root, input.conversation + ".sqlite")
    for (const change of [
      "UPDATE blocks SET value=replace(value,'Finding 0','Finding 1') WHERE id=2",
      "UPDATE blocks SET value=value || ' ' WHERE id=0",
      "DELETE FROM blocks WHERE id=1",
      "DELETE FROM blocks WHERE id=5",
      "UPDATE base_entries SET value=json_set(value,'$.text','other')",
      "UPDATE base SET value='null'",
      "UPDATE metadata SET value=json_set(value,'$.session.title','other')",
      "UPDATE metadata SET value=json_set(value,'$.control.bindings[0].nativeId','other')",
      "UPDATE progress SET revision=revision+1 WHERE id=1",
      "UPDATE requests SET value=json_set(value,'$.text','other')",
      "UPDATE log SET value=value || ' '",
      "DELETE FROM turn_index",
      "UPDATE blocks SET value='malformed fixture data'",
      "CREATE TABLE future(id INTEGER)",
    ]) {
      copyFileSync(file, target)
      edit(target, change)
      assert.equal(validateColdJournalRestore(expected, staged), false, change)
    }
    assert.deepEqual(manifest(input), expected)
  }))

test("the exact week boundary, unknown work, account mismatch and a move stay local", () =>
  fixture(input => {
    const keep = (change: Partial<ColdJournalInput>, reason: string) =>
      assert.deepEqual(planColdJournal({ ...input, ...change }), { state: "keep", reason })
    keep({ now: input.now - 1 }, "active")
    keep({ now: NaN }, "active")
    keep({ quietAt: () => undefined }, "active")
    keep({ quietAt: () => createdAt + 10 }, "active")
    keep({ enrollment: undefined }, "unowned")
    keep({ owner: JSON.stringify(["https://other.example.com", "fixture"]) }, "unowned")
    keep({ conversation: "../other" }, "unowned")
    const { store, conversation } = input
    const place = store.journalPlacement(conversation)
    assert.ok(place)
    store.beginMove({ actor: store.person(), move: MoveIdSchema.parse(randomUUID()), thread: place.thread,
      target: { kind: "device", device: DeviceIdSchema.parse(randomUUID()) } })
    keep({}, "unowned")
    assert.equal(store.execution(place.session)?.state, "leaving")
  }))

test("unsettled and unsupported histories never produce a manifest", () =>
  fixture((input, file) => {
    const staged = { ...input, root: join(input.root, "stage") }
    mkdirSync(staged.root)
    const target = join(staged.root, input.conversation + ".sqlite")
    for (const change of [
      "UPDATE activity SET at=at+1",
      "ALTER TABLE blocks ADD COLUMN unknown TEXT",
      "UPDATE base SET value=json_remove(value,'$.ref')",
      "UPDATE metadata SET value=json_set(value,'$.permissions',json_array(json_object()))",
      "UPDATE metadata SET value=json_set(value,'$.session.status','running')",
      "UPDATE requests SET value=json_set(value,'$.status','queued')",
      "UPDATE requests SET value=json_set(value,'$.status','uncertain')",
      "INSERT INTO block_appends VALUES (2,0,'\"tail\"')",
      "UPDATE metadata SET value=json_set(value,'$.baseSource',json('{}'))",
      "UPDATE metadata SET value=json_set(value,'$.control.ancestry',json_object('kind','fork','parentId',json_extract(value,'$.session.id'),'point','turn','sourceRevision',1))",
    ]) {
      copyFileSync(file, target)
      edit(target, change)
      assert.equal("manifest" in planColdJournal(staged), false, change)
    }
    const writer = new DatabaseSync(file)
    try {
      writer.exec("BEGIN IMMEDIATE")
      assert.deepEqual(planColdJournal(input), { state: "keep", reason: "active" })
    } finally {
      writer.close()
    }
  }))

if (process.argv.includes("--bench")) {
  await fixture((input, file) => {
    const recent = { ...input, now: input.now - 1 }
    const began = performance.now()
    for (let i = 0; i < 1000; i++) assert.equal(planColdJournal(recent).reason, "active")
    console.log({ recentMeanMs: (performance.now() - began) / 1000, rssBeforeScan: process.memoryUsage.rss() })
    for (let i = 0; i < 6; i++) {
      const start = performance.now()
      const result = manifest(input)
      console.log({ pass: i + 1, ms: performance.now() - start, file: statSync(file).size,
        payload: result.base.bytes + result.blocks.bytes, manifest: Buffer.byteLength(JSON.stringify(result)), rss: process.memoryUsage.rss() })
    }
  }, 5000)
}
