/**
 * A conversation in memory at rest holds no descriptors on its journal (`npm run test:journal-writer`): its connection
 * closes once nothing has used it for a while (`JournalDormancy`, `LiveJournal.sleep`), and with it every descriptor
 * SQLite kept on the file, the ones other threads' connections left included. The next read or write opens it again
 * and finds what was written, paged entries read back on the new connection, and a journal still at work, or closed,
 * is never closed or opened by it.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/test-journal-dormancy.ts
 */
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import type { Entry } from "@mako/sessions/entries"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { JournalDormancy } from "@mako/host/conversations/journal-dormancy"
import { JournalReaders } from "@mako/host/conversations/journal-readers"
import { JournalWriter } from "@mako/host/conversations/journal-writer"
import { LiveJournal } from "@mako/host/conversations/live-journal"
import { isPaged } from "@mako/host/conversations/paged-entries"
import { WalPrimer } from "@mako/host/conversations/wal-primer"
import { openFiles } from "./lib/open-files.ts"

const IDLE_MS = 40

/** The descriptors this process holds on a journal's files, by the file's suffix ("" for the database file itself). */
function descriptors(path: string) {
  const names = openFiles()
  const bare = realpathSync.native(path)
  const named = (suffix: string) => names.filter((name) => name === `${bare}${suffix}`).length
  return { db: named(""), wal: named("-wal"), shm: named("-shm") }
}
const held = (path: string) => Object.values(descriptors(path)).reduce((sum, count) => sum + count, 0)
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
/**
 * Until every journal has closed its connection: a pass finds it idle and asks the primer to checkpoint its WAL, a later
 * one closes it. A journal that commits often keeps its place on the checkpoint worker for a few seconds after
 * (`QUIET_MS`), and its connection with it.
 */
const passes = async (dormancy: JournalDormancy) => {
  for (let at = 0; at < 250 && dormancy.open() > 0; at += 1) await delay(IDLE_MS)
}
const long = (what: string) => `${what} `.repeat(400)
const WalCounters = z.object({ log: z.number(), checkpointed: z.number() })
/** The pages in a journal's WAL and those of them already in its database file, read on a connection of the test's own. */
function walCounters(path: string) {
  const db = new DatabaseSync(path)
  try {
    return WalCounters.parse(db.prepare("PRAGMA wal_checkpoint(NOOP)").get())
  } finally {
    db.close()
  }
}

function snapshotOf(id: string, blocks: Entry[], revision = 1, status: LiveSnapshot["session"]["status"] = "ready"): LiveSnapshot {
  return {
    session: { id, harness: "fixture", cwd: "/tmp", status, connection: "disconnected", modes: [], currentMode: null, configOptions: [] },
    revision, createdAt: 1, base: null, blocks, permissions: [], requests: [],
  }
}

const root = mkdtempSync(join(tmpdir(), "mako-journal-dormancy-"))
const primer = new WalPrimer()
const readers = new JournalReaders()
const writer = new JournalWriter()
try {
  // At rest and unused: every descriptor on the journal's files goes, the ones other threads' connections left with it.
  {
    const dormancy = new JournalDormancy(IDLE_MS)
    const id = randomUUID()
    const journal = new LiveJournal(root, id)
    const path = journal.file
    const first = snapshotOf(id, [{ type: "user", id: "user-1", text: "Short ask" }, { type: "text", id: "text-1", text: long("reply") }])
    journal.commit(first)
    // What a host's read-in does: a reader's connection on another thread, and the primer's.
    await readers.read(path, false)
    await primer.prime(path)
    journal.checkpointWith(primer)
    journal.writeWith(writer)
    journal.rest()
    const open = descriptors(path)
    assert.ok(open.db >= 2, `SQLite keeps the database file open once for each connection another thread closed while this one is open (${JSON.stringify(open)})`)
    journal.sleepWith(dormancy)
    assert.equal(dormancy.open(), 1)
    await passes(dormancy)
    assert.equal(dormancy.open(), 0, "the journal at rest closed its connection")
    assert.deepEqual(descriptors(path), { db: 0, wal: 0, shm: 0 }, "and holds nothing on its files")
    assert.equal(existsSync(`${path}-wal`), false, "its WAL was checkpointed and removed")

    // Read again: it opens, and finds what it wrote.
    assert.deepEqual(journal.read()?.blocks, first.blocks, "a read opens the journal again and finds what was written")
    assert.ok(held(path) > 0, "and holds it open")
    assert.equal(dormancy.open(), 1, "until it is at rest again")
    // Written again: the commit lands, and another opener reads it.
    const blocks: Entry[] = [...first.blocks, { type: "text", id: "text-2", text: "more" }]
    const second = snapshotOf(id, blocks, 2)
    journal.commit(second, first)
    await passes(dormancy)
    assert.equal(held(path), 0, "at rest again, it lets go again")
    const other = new LiveJournal(root, id)
    assert.deepEqual(other.read()?.blocks, blocks, "what it wrote after opening again is in the file")
    void other.close()

    // Entries paged from its rows read back through the connection it opens again.
    const paged: Entry[] = structuredClone(blocks)
    journal.pageBlocks(paged, 0, paged.length, Infinity)
    assert.ok(isPaged(paged[1]!), "a long entry is paged")
    await passes(dormancy)
    assert.equal(held(path), 0)
    assert.equal(JSON.stringify(paged), JSON.stringify(blocks), "a paged entry reads its row back after the connection closed")

    // Closed, it is never opened again. (Its close waits on the paged entries still held here before tidying.)
    void journal.close()
    assert.equal(journal.sleep(Infinity, IDLE_MS), "gone")
    assert.equal(held(path), 0)
    dormancy.stop()
  }

  // A journal at work keeps its connection: a running turn, however quiet its harness.
  {
    const dormancy = new JournalDormancy(IDLE_MS)
    const id = randomUUID()
    const journal = new LiveJournal(root, id)
    let snapshot = snapshotOf(id, [{ type: "text", id: "answer", text: "" }], 1, "running")
    journal.commit(snapshot)
    journal.writeWith(writer)
    journal.sleepWith(dormancy)
    const previous = snapshot
    snapshot = { ...previous, blocks: [{ type: "text", id: "answer", text: "streamed" }], revision: 2 }
    journal.commit(snapshot, previous)
    assert.equal(journal.sleep(Infinity, IDLE_MS), "awake", "a running turn keeps it open")
    assert.ok(held(journal.file) > 0)
    void journal.close()
    dormancy.stop()
  }

  // Used within the idle time, it stays open.
  {
    const dormancy = new JournalDormancy(60_000)
    const id = randomUUID()
    const journal = new LiveJournal(root, id)
    journal.commit(snapshotOf(id, []))
    journal.sleepWith(dormancy)
    assert.equal(journal.sleep(performance.now(), 60_000), "awake", "a journal just used stays open")
    void journal.close()
    dormancy.stop()
  }
  // Closed as the memory sweep closes one: the primer's worker holds the file first, so the connection closed on this
  // thread isn't the last and neither checkpoints its log nor removes its files; the worker's close, after it, does.
  {
    const id = randomUUID()
    const journal = new LiveJournal(root, id)
    journal.commit(snapshotOf(id, Array.from({ length: 200 }, (_, index): Entry => ({ type: "text", id: `text-${index}`, text: long(`reply ${index}`) }))))
    assert.equal(journal.holdForClose(), undefined, "without a primer there's nothing to hold for, and the close does it as before")
    journal.checkpointWith(primer)
    const ahead = walCounters(journal.file)
    assert.ok(ahead.log > ahead.checkpointed, `the commit left its log ahead of the checkpoint (${JSON.stringify(ahead)})`)
    const holding = journal.holdForClose()
    assert.ok(holding, "with a primer, its worker is asked to hold the file")
    assert.equal(journal.holdForClose(), undefined, "asked again meanwhile, it's already held")
    await holding
    const closing = journal.close()
    assert.ok(existsSync(`${journal.file}-wal`), "the close here wasn't the last: its log is still there")
    await closing
    assert.equal(existsSync(`${journal.file}-wal`), false, "the worker's close, after it, checkpointed the log and removed it")
    assert.equal(journal.holdForClose(), undefined, "closed, nothing to hold for")
    const reread = new LiveJournal(root, id)
    assert.equal(reread.read()?.blocks.length, 200, "and what it wrote is in the file")
    void reread.close()
  }

  // Held for a close that didn't follow (kept in memory after all): the worker lets go, and the close later is the last.
  {
    const id = randomUUID()
    const journal = new LiveJournal(root, id)
    journal.commit(snapshotOf(id, [{ type: "text", id: "text-1", text: long("kept") }]))
    journal.checkpointWith(primer)
    await journal.holdForClose()
    journal.releaseHold()
    journal.releaseHold()
    await delay(200)
    void journal.close()
    assert.equal(existsSync(`${journal.file}-wal`), false, "the worker let go, so this close was the last and removed the log")
    // A hold let go of before the worker took it lets go of the file as soon as it does.
    const other = new LiveJournal(root, randomUUID())
    other.commit(snapshotOf(randomUUID(), [{ type: "text", id: "text-1", text: "short" }]))
    other.checkpointWith(primer)
    const early = other.holdForClose()
    other.releaseHold()
    await early
    await delay(200)
    void other.close()
    assert.equal(existsSync(`${other.file}-wal`), false, "a hold let go of before it was taken holds nothing")
  }
  console.log("journal dormancy: a conversation at rest holds no descriptors on its journal, opens it again to read or write, one at work or closed is left alone, and one the memory sweep closes is closed last on the primer's worker")
} finally {
  await Promise.all([primer.stop(), readers.stop(), writer.stop()])
  rmSync(root, { recursive: true, force: true })
}
