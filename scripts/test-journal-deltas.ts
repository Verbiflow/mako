import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { JournalReaders } from "@mako/host/conversations/journal-readers"
import { JournalWriter } from "@mako/host/conversations/journal-writer"
import { isPaged } from "@mako/host/conversations/paged-entries"
import { ColdJournal, LiveJournal } from "@mako/host/conversations/live-journal"
import type { RecordRef } from "@mako/sessions/entries"
import { readStreamOriginal } from "@mako/sessions/record-original"
import { deliverLiveUpdates, reduceLiveUpdates, type LiveUpdate } from "@mako/sessions/live-content"
import { ConversationControlSchema } from "@mako/host/contracts/conversation-control"
import { auditSnapshot } from "./performance-audit-fixtures"

const root = await mkdtemp(join(tmpdir(), "mako-journal-deltas-"))
let snapshot = auditSnapshot(2, "fixture", 524288, 0)
let journal = new LiveJournal(root, snapshot.session.id)
try {
  journal.commit(snapshot)
  for (const text of [
    " next",
    "\ud835",
    "\udc9c",
    ...Array.from({ length: 24 }, () => " tail"),
  ]) {
    const previous = snapshot
    snapshot = {
      ...snapshot,
      revision: snapshot.revision + 1,
      blocks: reduceLiveUpdates(snapshot.blocks, [
        { kind: "text", id: "text-1", text },
      ]),
    }
    journal.commit(snapshot, previous)
  }
  const raw = new DatabaseSync(join(root, `${snapshot.session.id}.sqlite`), {
    readOnly: true,
  })
  try {
    const row = raw
      .prepare(
        "SELECT count(*) AS count, sum(length(value)) AS bytes FROM block_appends"
      )
      .get()
    assert.ok(
      row && Number(row.count) > 0 && Number(row.bytes) < 4096,
      "Growing text must persist small deltas instead of repeated half-megabyte prefixes"
    )
  } finally {
    raw.close()
  }
  journal.close()
  journal = new LiveJournal(root, snapshot.session.id)
  assert.deepEqual(journal.read()?.blocks, snapshot.blocks)
  const usage = { used: 40_000, size: 200_000, tokens: { input: 1, cacheRead: 2, cacheWrite: 3, output: 4, reasoning: 1 }, cost: { amount: 0.5, currency: "USD" } }
  const metered = { ...snapshot, revision: snapshot.revision + 1, session: { ...snapshot.session, usage } }
  journal.commit(metered, snapshot)
  snapshot = metered
  journal.close()
  journal = new LiveJournal(root, snapshot.session.id)
  assert.deepEqual(journal.read()?.session.usage, { used: 40_000, size: 200_000 }, "A restart reopens the conversation as full as it was, without the ended process's spend")
  const writer = new DatabaseSync(join(root, `${snapshot.session.id}.sqlite`))
  const rejected = {
    ...snapshot,
    revision: snapshot.revision + 1,
    blocks: reduceLiveUpdates(snapshot.blocks, [
      { kind: "text", id: "text-1", text: " retry" },
    ]),
  }
  try {
    writer.exec(
      "CREATE TRIGGER reject_append BEFORE INSERT ON block_appends BEGIN SELECT RAISE(ABORT, 'fixture append refusal'); END"
    )
    assert.throws(
      () => journal.commit(rejected, snapshot),
      /fixture append refusal/
    )
    assert.deepEqual(journal.read()?.blocks, snapshot.blocks)
    writer.exec("DROP TRIGGER reject_append")
    journal.commit(rejected, snapshot)
    snapshot = rejected
    for (let index = 0; index < 140; index++) {
      const previous = snapshot
      snapshot = {
        ...snapshot,
        revision: snapshot.revision + 1,
        blocks: reduceLiveUpdates(snapshot.blocks, [
          { kind: "text", id: "text-1", text: " more" },
        ]),
      }
      journal.commit(snapshot, previous)
    }
    assert.deepEqual(journal.read()?.blocks, snapshot.blocks)
    const row = writer
      .prepare("SELECT count(*) AS count FROM block_appends")
      .get()
    assert.ok(
      row && Number(row.count) <= 128,
      "Append replay remains bounded by compaction"
    )
  } finally {
    writer.close()
  }
  const before = snapshot
  snapshot = {
    ...snapshot,
    blocks: reduceLiveUpdates(snapshot.blocks, [
      { kind: "text", id: "text-1", text: "rewritten", replace: true },
    ]),
  }
  journal.commit(snapshot, before)
  assert.deepEqual(journal.read()?.blocks, snapshot.blocks)
  const shorter = {
    ...snapshot,
    blocks: snapshot.blocks.slice(0, 2),
    session: { ...snapshot.session, status: "ready" as const },
  }
  journal.commit(shorter, snapshot)
  assert.deepEqual(journal.read()?.blocks, shorter.blocks)
  snapshot = shorter

  // A harness's model list rides in its own row: a status change leaves it alone.
  const configOptions = [{ kind: "select" as const, id: "model", label: "Model", current: "m0", values: Array.from({ length: 721 }, (_, index) => ({ value: `m${index}`, label: `Model ${index}`, description: "A model choice with a description" })) }]
  const commands = [{ name: "review", description: "Review the change" }]
  const listed = { ...snapshot, revision: snapshot.revision + 1, session: { ...snapshot.session, configOptions, commands } }
  journal.commit(listed, snapshot)
  const inspect = new DatabaseSync(join(root, `${snapshot.session.id}.sqlite`))
  const optionsBytes = () => Number(inspect.prepare("SELECT length(value) AS bytes FROM options WHERE id=1").get()?.bytes ?? 0)
  const metadataRow = () => String(inspect.prepare("SELECT value FROM metadata WHERE id=1").get()?.value)
  try {
    assert.ok(optionsBytes() > 30_000 && metadataRow().length < 4_000, "Model options are stored apart from the session")
    assert.ok(!metadataRow().includes("Review the change"), "Commands are not stored; nothing reads them back")
    inspect.exec("CREATE TABLE option_writes (n INTEGER); CREATE TRIGGER count_options AFTER INSERT ON options BEGIN INSERT INTO option_writes VALUES (1); END")
    const running = { ...listed, revision: listed.revision + 1, session: { ...listed.session, status: "running" as const } }
    journal.commit(running, listed)
    assert.equal(Number(inspect.prepare("SELECT count(*) AS n FROM option_writes").get()?.n), 0, "A status change does not rewrite the model options")
    inspect.exec("DROP TRIGGER count_options; DROP TABLE option_writes")
    journal.close()
    journal = new LiveJournal(root, snapshot.session.id)
    assert.deepEqual(journal.read()?.session.configOptions, configOptions, "Options read back with the session")
    assert.deepEqual(journal.summary()?.session.configOptions, configOptions, "A summary carries the options too")
    snapshot = running

    // A journal from before the split keeps its options inline until its next commit moves them.
    inspect.exec("DELETE FROM options")
    const legacy = JSON.parse(metadataRow())
    legacy.session.configOptions = configOptions
    inspect.prepare("UPDATE metadata SET value=? WHERE id=1").run(JSON.stringify(legacy))
    journal.close()
    journal = new LiveJournal(root, snapshot.session.id)
    const reopened = journal.read()!
    assert.deepEqual(reopened.session.configOptions, configOptions, "An older journal reads its inline options")
    const ready = { ...reopened, revision: reopened.revision + 1, session: { ...reopened.session, status: "ready" as const } }
    journal.commit(ready, reopened)
    journal.close()
    journal = new LiveJournal(root, snapshot.session.id)
    assert.deepEqual(journal.read()?.session.configOptions, configOptions, "Moving options out of an older journal keeps them")
    assert.ok(optionsBytes() > 30_000 && metadataRow().length < 4_000)

    const reread = journal.read()!
    const native = { tokens: { input: 6, cacheRead: 54_381, cacheWrite: 31_686, output: 27 }, cost: 0.6487 }
    const usage = { used: 30_000, size: 200_000, tokens: { input: 2, cacheRead: 26_104, cacheWrite: 4_551, output: 11 }, cost: { amount: 0.0981, currency: "USD" }, native }
    journal.commit({ ...reread, revision: reread.revision + 1, session: { ...reread.session, usage } }, reread)
    journal.close()
    journal = new LiveJournal(root, snapshot.session.id)
    assert.deepEqual(journal.read()?.session.usage, { used: 30_000, size: 200_000, native }, "The context and the harness's session totals reopen; the process's spend does not")

    const withUsage = journal.read()!
    const left = { id: randomUUID(), provider: "claude", nativeId: "claude-session", coveredBlocks: 0, includesBase: true, nativeUsage: native }
    const active = { id: randomUUID(), provider: "codex", nativeId: "codex-thread", coveredBlocks: 0, includesBase: true }
    const control = ConversationControlSchema.parse({ ...withUsage.control, activeBindingId: active.id, bindings: [left, active], transfers: [] })
    journal.commit({ ...withUsage, revision: withUsage.revision + 1, control }, withUsage)
    journal.close()
    journal = new LiveJournal(root, snapshot.session.id)
    assert.deepEqual(journal.read()?.control?.bindings[0].nativeUsage, native, "A binding the conversation left keeps its native session's totals")
  } finally {
    inspect.close()
  }
  console.log(
    "Journal deltas: bounded prefix writes, reopen, split Unicode, authoritative replacement, truncation, model options apart from the session, and session totals kept for a resume"
  )
} finally {
  journal.close()
  await rm(root, { recursive: true, force: true })
}

// The owner can open each entry's original while a turn is still running.
// Interleave three streams so a missing range and an extra line are both visible.
for (const threaded of [false, true]) {
  const folder = await mkdtemp(join(tmpdir(), "journal-stream-"))
  const writer = threaded ? new JournalWriter() : undefined
  const readers = new JournalReaders()
  let state = auditSnapshot(0)
  const id = state.session.id
  let store = new LiveJournal(folder, id)
  try {
    const kinds = ["text", "thinking", "tool"] as const
    const expected = ["", "", ""]
    let lines = ""
    if (writer) assert.ok(await writer.started())
    for (let step = 0; step < 36; step++) {
      const updates = kinds.map((kind, index): LiveUpdate => {
        const line = JSON.stringify({ kind, step }) + "\n"
        const from = lines.length
        lines += line
        expected[index] += line
        const stream: RecordRef = { file: "mako-streams:fixture/run.jsonl", ranges: [[from, lines.length]] }
        const text = step ? " tail" : "s".repeat(128 * 1024)
        if (kind !== "tool") return { kind, id: kind, stream, text }
        if (!step) return { kind, id: kind, stream, title: "fixture", status: "running", input: "{}", output: text }
        return { kind: "tool-update", id: kind, stream, inputAppend: " ", outputAppend: text }
      })
      const delivery = deliverLiveUpdates(state.blocks, updates)
      const previous = state
      state = { ...state, revision: state.revision + 1, blocks: delivery.blocks }
      store.commit(state, step ? previous : undefined, delivery.grown)
      if (!step && writer) store.writeWith(writer)
    }
    if (writer) assert.ok(store["writes"], "the writer handled streamed commits")
    await store.waitForWrites()
    await mkdir(join(folder, "fixture"))
    await writeFile(join(folder, "fixture", "run.jsonl"), lines)
    const check = async (entries: typeof state.blocks) => {
      assert.equal(entries.length, kinds.length)
      for (const [index, block] of entries.entries()) {
        assert.equal(block.type, kinds[index])
        assert.equal(block.stream?.ranges?.length, 36, `${block.type} ranges, threaded=${threaded}`)
        const parts = await readStreamOriginal(folder, block.stream!)
        assert.ok(parts.every(part => part.kind === "range"))
        assert.equal(parts.map(part => part.kind === "range" ? part.text : "").join(""), expected[index])
      }
    }
    const db = new DatabaseSync(store.file, { readOnly: true })
    try {
      const result = db.prepare(`SELECT count(*) AS n, sum(length(value) + length(patch)) AS bytes
        FROM block_appends JOIN block_append_ranges USING (block_id, sequence)`).get()!
      assert.equal(result.n, 35 * kinds.length)
      assert.ok(Number(result.bytes) < 8192, "each append stores only new payload and changed ranges")
      const payloads = db.prepare("SELECT block_id, value FROM block_appends").all()
      for (const row of payloads)
        assert.deepEqual(JSON.parse(String(row.value)), row.block_id === 2 ? { input: " ", output: " tail" } : " tail",
          "legacy readers get the complete suffix without understanding stream coordinates")
    } finally {
      db.close()
    }
    const before = JSON.stringify(state.blocks)
    assert.equal(store.pageBlocks(state.blocks, 0, state.blocks.length, Infinity).exact, false, "reconstructed rows cannot certify peer history")
    assert.ok(state.blocks.every(isPaged))
    await check(state.blocks)
    assert.ok(JSON.stringify(state.blocks) === before)
    await check(store.read()!.blocks)
    const cold = ColdJournal.open(folder, id)!
    try {
      await check(kinds.map((_, index) => cold.at(index)!))
    } finally {
      cold.close()
    }
    store.close()
    store = new LiveJournal(folder, id)
    let workerRead = false
    const reopened = (await store.readSliced(undefined, async (file, log) => {
      const rows = await readers.read(file, log)
      workerRead = true
      return rows
    }))!
    assert.ok(workerRead)
    await check(reopened.blocks)
    store.commit({ ...reopened, revision: reopened.revision + 1, session: { ...reopened.session, status: "ready" } }, reopened)
    store.close()
    store = new LiveJournal(folder, id)
    await check(store.read()!.blocks)
    const settled = new DatabaseSync(store.file, { readOnly: true })
    try {
      assert.equal(settled.prepare("SELECT 1 FROM block_append_ranges").get(), undefined)
    } finally {
      settled.close()
    }
    console.log(`Journal originals survive paging, cold read, restart and settlement, threaded=${threaded}`)
  } finally {
    store.close()
    await readers.stop()
    await writer?.stop()
    await rm(folder, { recursive: true, force: true })
  }
}

// Legacy rows have no stream patch. New rows can follow them, extend the last
// range or join earlier ones without making an intervening line readable.
{
  const folder = await mkdtemp(join(tmpdir(), "journal-mixed-"))
  const initial = auditSnapshot(0)
  const stream: RecordRef = { file: "mako-streams:fixture/reply.jsonl", ranges: [[0, 4], [10, 12]] }
  initial.blocks = [
    { type: "text", id: "reply", text: "start", stream },
    { type: "tool", id: "call", title: "fixture", status: "running", output: "start", stream },
  ]
  const store = new LiveJournal(folder, initial.session.id)
  try {
    store.commit(initial)
    let current = initial
    function append(ranges?: [number, number][]) {
      const frames = ranges && { file: stream.file, ranges }
      const delivery = deliverLiveUpdates(current.blocks, [
        { kind: "text", id: "reply", text: "+", stream: frames },
        { kind: "tool-update", id: "call", outputAppend: "+", stream: frames },
      ])
      const next = { ...current, revision: current.revision + 1, blocks: delivery.blocks }
      store.commit(next, current, delivery.grown)
      current = next
    }
    append()
    const db = new DatabaseSync(store.file, { readOnly: true })
    try {
      assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='block_append_ranges'").get(), undefined)
      const values = db.prepare("SELECT value FROM block_appends ORDER BY block_id").all()
      assert.deepEqual(values.map(row => row.value), ['"+"', '{"output":"+"}'])
    } finally {
      db.close()
    }
    append([[12, 14]])
    append([[4, 10], [18, 20]])
    for (const entry of store.read()!.blocks) assert.deepEqual(entry.stream?.ranges, [[0, 14], [18, 20]])
    for (let i = 0; i < 132; i++) append([[22 + i * 4, 24 + i * 4]])
    assert.deepEqual(store.read()!.blocks.map(entry => entry.stream), current.blocks.map(entry => entry.stream))
    assert.deepEqual(initial.blocks[0]?.stream?.ranges, [[0, 4], [10, 12]])

    // The same entry id and a continuing body cannot carry coordinates
    // across files, or leave behind the original after its removal.
    const reply = current.blocks[0]!
    assert.ok(reply.type === "text")
    const other = { ...reply, text: reply.text + "!", stream: { file: "other", ranges: stream.ranges } }
    const replaced = { ...current, revision: current.revision + 1, blocks: [other] }
    store.commit(replaced, current)
    assert.deepEqual(store.read()!.blocks, [other])
    const removed: typeof reply = { type: reply.type, id: reply.id, text: other.text + "!" }
    store.commit({ ...replaced, revision: replaced.revision + 1, blocks: [removed] }, replaced)
    assert.deepEqual(store.read()!.blocks, [removed])
  } finally {
    store.close()
    await rm(folder, { recursive: true, force: true })
  }
}

// A previous build can keep writing this file. Its three-column inserts,
// folds and truncations must never attach old coordinates to a reused slot.
{
  const folder = await mkdtemp(join(tmpdir(), "journal-rollback-"))
  const initial = auditSnapshot(0)
  const stream: RecordRef = { file: "fixture", ranges: [[0, 2]] }
  initial.blocks = [{ type: "thinking", id: "reply", text: "a", stream }]
  const store = new LiveJournal(folder, initial.session.id)
  const other = new DatabaseSync(store.file)
  try {
    store.commit(initial)
    const grow = (before: typeof initial, text: string, offset: number) => ({
      ...before, revision: before.revision + 1,
      blocks: reduceLiveUpdates(before.blocks, [
        { kind: "thinking", id: "reply", text, stream: { file: stream.file, ranges: [[offset, offset + 2]] } },
      ]),
    })
    const second = grow(initial, "b", 10)
    const third = grow(second, "c", 20)
    store.commit(second, initial)
    other.exec(`PRAGMA foreign_keys=OFF; PRAGMA recursive_triggers=OFF;
      CREATE TRIGGER reject_patch BEFORE INSERT ON block_append_ranges BEGIN SELECT RAISE(ABORT, 'fixture range refusal'); END`)
    assert.throws(() => store.commit(third, second), /fixture range refusal/)
    assert.deepEqual(store.read()?.blocks, second.blocks, "a failed patch rolls back the payload")
    other.exec("DROP TRIGGER reject_patch")
    store.commit(third, second)
    const cold = ColdJournal.open(folder, initial.session.id)!
    try {
      for (const change of [
        `UPDATE block_appends SET value='"x"' WHERE sequence=0`,
        `INSERT OR REPLACE INTO block_appends VALUES (0, 0, '"x"')`,
        `DELETE FROM block_appends WHERE block_id=0; INSERT INTO block_appends VALUES (0, 0, '"x"')`,
      ]) {
        other.exec(`BEGIN; ${change}`)
        assert.equal(other.prepare("SELECT 1 FROM block_append_ranges").get(), undefined)
        other.exec("ROLLBACK")
      }
      other.exec(`BEGIN; DELETE FROM block_appends WHERE block_id>=0;
        INSERT INTO block_appends VALUES (0, 0, '"x"'); COMMIT`)
      assert.deepEqual(store.read()?.blocks, [{ ...initial.blocks[0], text: "ax" }])
      assert.deepEqual(cold.at(0), third.blocks[0], "the older snapshot retains both payload and ranges")
    } finally {
      cold.close()
    }
  } finally {
    other.close()
    store.close()
    await rm(folder, { recursive: true, force: true })
  }
}
