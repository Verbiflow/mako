import assert from "node:assert/strict"
import { existsSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { DatabaseSync } from "node:sqlite"
import { planRecordImport, type PackedChunk, type RecordBundle, type RecordHead, type RecordPushAnswer, type RecordRemote, type RecordUnit } from "@mako/protocol/records"
import { JOURNAL_RECORDS, JournalNotSettled, backUpJournal, downloadBackup, restoreJournal, runJournalBackupJob, type JournalBackupState } from "@mako/host/conversations/journal-backup"
import { JournalBackups, restoreBeforeUse } from "@mako/host/conversations/journal-backups"
import { SyncAreas } from "@mako/host/base/sync-areas"
import { journalSignature } from "@mako/host/conversations/journal-retirements"
import { LiveRecords } from "@mako/host/conversations/live-records"
import { LiveJournal } from "@mako/host/conversations/live-journal"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { auditSnapshot } from "./performance-audit-fixtures.js"

/**
 * Journal backups (`journal-backup.ts`): a closed journal goes to an account kept in memory by the gateway's rule, is
 * read back before it counts, grows by appends, and comes back as a journal that reads as the one that went.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/test-journal-backup.ts
 */

/** The gateway's records routes for one device in memory: chunks by hash, versions numbered per unit, refusals said. */
class MemoryAccount implements RecordRemote {
  readonly id = "https://example.com/v1/devices/fixture/originals"
  readonly chunks = new Map<string, PackedChunk>()
  readonly units = new Map<string, RecordUnit>()
  stored = 0
  async missing(hashes: string[]) { return hashes.filter(hash => !this.chunks.has(hash)) }
  async putChunks(pack: PackedChunk[]) {
    for (const chunk of pack) if (!this.chunks.has(chunk.hash)) {
      this.chunks.set(chunk.hash, { ...chunk, body: Uint8Array.from(chunk.body) })
      this.stored += chunk.body.length
    }
    return { taken: pack.length }
  }
  /** Chunks read back, by count: what a verification downloads. */
  read = 0
  async readChunks(hashes: string[]) {
    this.read += hashes.length
    return hashes.flatMap(hash => this.chunks.get(hash) ?? [])
  }
  async push(bundle: RecordBundle): Promise<RecordPushAnswer> {
    const key = (unit: string) => `${bundle.harness}\n${bundle.nativeId}\n${unit}`
    const plan = planRecordImport(bundle, unit => {
      const held = this.units.get(key(unit))
      return held && { head: held.versions.length - 1, version: (seq: number) => held.versions[seq] }
    })
    for (const { unit, version } of plan.taking) {
      const held = this.units.get(key(unit.key)) ?? { ...unit, versions: [] }
      held.versions.push(version)
      this.units.set(key(unit.key), held)
    }
    return { ok: true, versions: plan.taking.length, held: plan.held, through: plan.taking.length }
  }
  async pushWith(bundle: RecordBundle, chunks: PackedChunk[]) {
    await this.putChunks(chunks)
    return this.push(bundle)
  }
  async holdings(harness: string, nativeId: string) {
    const holdings: Record<string, number> = {}
    for (const [key, unit] of this.units) if (key.startsWith(`${harness}\n${nativeId}\n`)) holdings[unit.key] = unit.versions.length - 1
    return { holdings, next: null }
  }
  async pull() { return null }
  async sessions() { return [] }
  async head(harness: string, nativeId: string): Promise<RecordHead | null> {
    const units = [...this.units].filter(([key]) => key.startsWith(`${harness}\n${nativeId}\n`)).map(([, unit]) => unit)
    return units.length ? { through: units.length, units } : null
  }
}

async function journalFixture(run: (root: string, conversation: string, snapshot: LiveSnapshot) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), "mako-journal-backup-"))
  try {
    const snapshot = auditSnapshot(3)
    const { harness, nativeId } = snapshot.session
    const path = join(root, "native.jsonl")
    snapshot.session.status = "ready"
    snapshot.session.connection = "hibernated"
    snapshot.threadPath = path
    snapshot.control = { activeBindingId: snapshot.session.id, bindings: [{ id: snapshot.session.id, provider: harness, nativeId, path, coveredBlocks: snapshot.blocks.length, includesBase: true }], merges: [], transfers: [] }
    for (const request of snapshot.requests) request.status = "completed"
    snapshot.base = { ref: { harness, nativeId: nativeId ?? "native", path }, start: 0, total: 1, hasEarlier: false, entries: [{ type: "text", id: "prior", text: "Earlier answer 🐟" }] }
    await write(root, snapshot)
    await run(root, snapshot.session.id, snapshot)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

async function write(root: string, snapshot: LiveSnapshot, previous?: LiveSnapshot) {
  const journal = new LiveJournal(root, snapshot.session.id)
  try {
    if (!previous && snapshot.base) await journal.writeAhead(snapshot.base)
    journal.commit(snapshot, previous, undefined, "restore")
  } finally {
    await journal.close()
  }
}

function read(root: string, conversation: string): LiveSnapshot {
  const journal = new LiveJournal(root, conversation)
  try {
    const snapshot = journal.read()
    assert.ok(snapshot)
    return snapshot
  } finally {
    journal.discard()
  }
}

async function backUp(root: string, conversation: string, remote: RecordRemote, previous?: JournalBackupState) {
  const path = join(root, `${conversation}.sqlite`)
  return backUpJournal({ path, conversation, signature: journalSignature(path) ?? "", previous, remote, now: () => 1_750_000_000_000 })
}

test("a journal goes to the account, is read back, and is sent again only when it changes", async () => {
  await journalFixture(async (root, conversation) => {
    const account = new MemoryAccount()
    const first = await backUp(root, conversation, account)
    assert.equal(first.state, "verified")
    assert.ok(first.state === "verified" && first.sent > 0 && !first.appended)
    const held = await downloadBackup(account, conversation)
    assert.ok(held)
    assert.equal(held.header.conversation, conversation)
    assert.equal(held.header.rows.base, 1)
    assert.equal(held.header.rows.blocks, read(root, conversation).blocks.length)
    assert.ok(first.state === "verified")
    assert.deepEqual(await backUp(root, conversation, account, first.backup), { state: "unchanged" })
    // Everything is kept under Mako's own record kind, never a harness's.
    assert.ok([...account.units.keys()].every(key => key.startsWith(`${JOURNAL_RECORDS}\n${conversation}\n`)))
  })
})

test("a journal that grew sends only its new rows, as an append", async () => {
  await journalFixture(async (root, conversation, snapshot) => {
    const account = new MemoryAccount()
    // A history of several chunks, so reading back only what was added is told from reading it all.
    const small = read(root, conversation)
    await write(root, { ...small, revision: small.revision + 1, blocks: [...small.blocks, { type: "text", id: "large", text: "x".repeat(300_000) }] }, small)
    const first = await backUp(root, conversation, account)
    assert.ok(first.state === "verified")
    assert.ok(account.read >= 6, "the first backup is read back whole")
    const before = account.stored
    const previous = read(root, conversation)
    const grown: LiveSnapshot = { ...previous, revision: previous.revision + 1, blocks: [...previous.blocks, { type: "text", id: "later", text: "A later answer, after the backup" }] }
    await write(root, grown, previous)
    account.read = 0
    const second = await backUp(root, conversation, account, first.backup)
    assert.ok(second.state === "verified")
    assert.equal(second.appended, true)
    assert.equal(account.read, 2, "read back: the appended rows' one chunk and the header's, not the whole backup")
    assert.ok(second.backup.rows.bytes > first.backup.rows.bytes)
    assert.ok(account.stored - before < 64 * 1024, "only the new rows' chunks went")
    assert.equal((await downloadBackup(account, conversation))?.header.rows.blocks, snapshot.blocks.length + 2)
  })
})

test("a missing journal comes back from its verified backup and reads as the one that went", async () => {
  await journalFixture(async (root, conversation) => {
    const account = new MemoryAccount()
    const sent = await backUp(root, conversation, account)
    assert.ok(sent.state === "verified")
    const original = read(root, conversation)
    for (const suffix of ["", "-wal", "-shm"]) rmSync(join(root, `${conversation}.sqlite${suffix}`), { force: true })
    assert.equal(await restoreJournal({ root, conversation, remote: account }), "restored")
    assert.ok(!existsSync(join(root, ".journal-restores", conversation)), "the staging folder goes")
    const restored = read(root, conversation)
    assert.deepEqual(restored.blocks, original.blocks)
    assert.deepEqual(restored.base?.entries, original.base?.entries)
    assert.equal(restored.session.harness, original.session.harness)
    assert.equal(restored.session.nativeId, original.session.nativeId)
    assert.equal(restored.control?.bindings[0]?.path, original.control?.bindings[0]?.path)
    assert.deepEqual(restored.requests, [], "requests and their proofs never left the device")
    // The restored journal backs up again: a journal keeps entries as it decodes them, so its rows may be re-encoded.
    const again = await backUp(root, conversation, account, sent.backup)
    assert.ok(again.state === "verified")
    assert.equal((await downloadBackup(account, conversation))?.header.rows.blocks, original.blocks.length)
  })
})

test("a restore never replaces a journal on disk and never lands a backup that doesn't check", async () => {
  await journalFixture(async (root, conversation) => {
    const account = new MemoryAccount()
    assert.equal(await restoreJournal({ root, conversation, remote: account }), "none")
    assert.equal((await backUp(root, conversation, account)).state, "verified")
    const file = join(root, `${conversation}.sqlite`)
    const before = statSync(file).mtimeMs
    assert.equal(await restoreJournal({ root, conversation, remote: account }), "present")
    assert.equal(statSync(file).mtimeMs, before)
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${file}${suffix}`, { force: true })
    for (const chunk of account.chunks.values()) chunk.body[chunk.body.length - 1] ^= 1
    await assert.rejects(restoreJournal({ root, conversation, remote: account }))
    assert.ok(!existsSync(file), "nothing lands from a backup that doesn't check")
  })
})

test("a journal whose last turn is still being folded in waits", async () => {
  await journalFixture(async (root, conversation) => {
    const { DatabaseSync } = await import("node:sqlite")
    const db = new DatabaseSync(join(root, `${conversation}.sqlite`))
    db.prepare("INSERT INTO block_appends (block_id, sequence, value) VALUES (0, 0, '\"x\"')").run()
    db.close()
    await assert.rejects(backUp(root, conversation, new MemoryAccount()), JournalNotSettled)
  })
})

test("a long backup scan yields and skips journals opened or transferred during the scan", async () => {
  await journalFixture(async (root) => {
    const ids = Array.from({ length: 130 }, (_, index) => "00000000-0000-4000-8000-" + String(index).padStart(12, "0"))
    for (const id of ids) writeFileSync(join(root, id + ".sqlite"), "")
    let owned = new Set(ids)
    let opened = ""
    const asked: string[] = []
    const backups = new JournalBackups({
      root,
      stateFile: join(root, "journal-backups.json"),
      owned: () => owned,
      open: id => id === opened,
      now: () => Date.now() + 86_400_000,
      link: async () => ({ id: "fixture", base: "https://example.com", authorization: "" }),
      run: async job => {
        asked.push(job.conversation)
        return { state: "unchanged" }
      },
    })
    setImmediate(() => {
      owned = new Set(ids.slice(1))
      opened = ids[1]
    })
    await backups.pass()
    assert.deepEqual(asked.sort(), ids.slice(2))
  })
})

test("a conversation whose journal was lost comes back before it's read or continued", async () => {
  await journalFixture(async (root, conversation, snapshot) => {
    const account = new MemoryAccount()
    const path = join(root, `${conversation}.sqlite`)
    const hourAgo = new Date(Date.now() - 60 * 60_000)
    utimesSync(path, hourAgo, hourAgo)
    const asked: string[] = []
    const backups = new JournalBackups({
      root,
      stateFile: join(root, "journal-backups.json"),
      owned: () => new Set([conversation]),
      open: () => false,
      link: async () => ({ id: account.id, base: account.id, authorization: "Bearer fixture" }),
      run: (job) => {
        asked.push(job.op)
        return runJournalBackupJob(job, account, () => false)
      },
    })
    // What each pass reports to Settings › Diagnostics › Sync, as the host keeps it.
    const areas = new SyncAreas()
    const unfollow = areas.follow()
    const reading = () => areas.readings().areas.find((each) => each.area === "journal-backups")
    const first = await backups.pass()
    assert.deepEqual({ journals: first.journals, current: first.current, never: first.never, failing: first.failing }, { journals: 1, current: 1, never: 0, failing: 0 })
    assert.deepEqual([reading()?.state, reading()?.last?.op, reading()?.facts?.current, reading()?.pending], ["ok", "back up journals", 1, 0])
    assert.ok(first.sentBytes > 0)
    // Unchanged since: nothing is read or sent, and a restart remembers it (the state file).
    const again = await new JournalBackups({ ...backups["deps"], run: () => assert.fail("an unchanged journal was read again") }).pass()
    assert.equal(again.current, 1)
    assert.equal(again.sentBytes, 0)

    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${path}${suffix}`, { force: true })
    const records = new LiveRecords({ root, appPath: root, driver: () => undefined, history: async () => null, emit() {} }, {
      busy: () => false, flush() {}, storageFailed() { assert.fail("fixture storage failed") }, loaded() {}, compact() {},
    })
    assert.deepEqual(records.open(), [])
    const live = { session: (id: string) => records.session(id), adoptRestored: (id: string) => { records.adopt(id) } }
    const restored = restoreBeforeUse(live, (id) => backups.restore(id))
    const waiting = restored(conversation)
    assert.ok(waiting, "a missing journal is restored before the read")
    await waiting
    assert.ok(existsSync(path))
    assert.equal(reading()?.last?.op, "back up journals", "a restore is a line of its own, not the area's state")
    unfollow()
    const resident = records.load(conversation)
    assert.ok(resident, "the restored conversation reads in as any saved one")
    assert.deepEqual(resident.snapshot.blocks.map(block => block.id), snapshot.blocks.map(block => block.id))
    assert.equal(resident.snapshot.session.nativeId, snapshot.session.nativeId)
    // Once it's here, a read goes on at once; an unowned conversation never asks the account.
    assert.equal(restored(conversation), undefined)
    const before = asked.length
    assert.equal(await backups.restore("8b3c6f2e-1d6a-4c55-9f0e-6a2b7c1d9e00"), false)
    assert.equal(asked.length, before)
    await records.stop()
  })
})

test("rows written ahead past the journal's history aren't part of it: the journal backs up and restores as it reads", async () => {
  await journalFixture(async (root, conversation) => {
    const path = join(root, `${conversation}.sqlite`)
    const db = new DatabaseSync(path)
    try {
      // As a close leaves them for its compaction to tidy (45 of one Mac's 754 journals on 2026-12-18).
      db.prepare("INSERT INTO base_entries (id, value) VALUES (?, ?)").run(1, JSON.stringify({ type: "text", id: "ahead", text: "not the journal's" }))
    } finally {
      db.close()
    }
    const account = new MemoryAccount()
    assert.equal((await backUp(root, conversation, account)).state, "verified")
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${path}${suffix}`, { force: true })
    assert.equal(await restoreJournal({ root, conversation, remote: account }), "restored")
    assert.deepEqual(read(root, conversation).base?.entries.map(entry => entry.id), ["prior"])
  })
})
