import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { Git } from "@mako/git"
import type { HistorySince } from "@mako/protocol"
import { FakeClock, FakeEventSource } from "@mako/protocol/attribution-conformance"
import { JournalLayout, layOut } from "@mako/host/attribution/journal-layout"
import { JournalStore } from "@mako/host/attribution/journal-store"
import { gitRepository, nodeFileSystem } from "@mako/host/attribution/ports"
import { LaptopTracker } from "@mako/host/attribution/tracker"
import { removeScratch } from "./lib/remove-scratch.mjs"

/*
 * The journal's largest tables take a smaller shape under the same names (`journal-layout.ts`), and an older build may
 * own the journal at any point of it: before, between two steps, or after. Each test reads and writes by the
 * statements builds up to December 2026 use, and holds the journal to one that never changed shape.
 */

/** What builds from before the layout run, word for word. */
const OLDER = {
  saveStat: "INSERT OR REPLACE INTO stats (root, path, dev, ino, size, mode, mtime_ns, ctime_ns, ref, checked_ns) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  deleteStat: "DELETE FROM stats WHERE root=? AND path=?",
  forgetRoot: "DELETE FROM stats WHERE root=?",
  saveCommit: "INSERT OR REPLACE INTO commits (root, oid, path, at, authors, ref) VALUES (?, ?, ?, ?, ?, ?)",
  pruneCommit: "DELETE FROM commits WHERE root=? AND oid=? AND path=?",
  saveActivity: `INSERT INTO activity (session, kind, id, thread, turn, checkout, cwd, label, named, record, started_at, ended_at, effects, status, run) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(session, kind, id) DO UPDATE SET thread=excluded.thread, turn=coalesce(excluded.turn, turn), checkout=coalesce(excluded.checkout, checkout),
      cwd=coalesce(excluded.cwd, cwd), label=coalesce(excluded.label, label), named=excluded.named, record=coalesce(excluded.record, record),
      started_at=min(started_at, excluded.started_at), ended_at=coalesce(excluded.ended_at, ended_at), effects=coalesce(excluded.effects, effects),
      status=coalesce(excluded.status, status), run=coalesce(excluded.run, run)`,
  pruneActivity: "DELETE FROM activity WHERE (session, kind, id) IN (SELECT session, kind, id FROM activity WHERE thread=?1 LIMIT ?2)",
}
const READ = [
  "SELECT root, path, ref FROM stats ORDER BY root, path",
  "SELECT root, path, dev, ino, size, mtime_ns, ref FROM stats WHERE ref IS NOT NULL ORDER BY root, path",
  "SELECT root, oid, path, at, authors, ref FROM commits ORDER BY root, oid, path",
  "SELECT authors AS data FROM commits WHERE root='r1' AND path='src/a3.ts' AND ref='sha256:c' ORDER BY at DESC LIMIT 1",
  "SELECT * FROM activity ORDER BY session, kind, id",
  "SELECT * FROM activity WHERE ended_at >= 5 AND started_at <= 40 UNION ALL SELECT * FROM activity WHERE ended_at IS NULL AND started_at <= 40",
  "SELECT DISTINCT thread FROM activity INDEXED BY activity_ended WHERE ended_at >= 1 ORDER BY thread",
  "SELECT thread, seq > 0 AS counted FROM thread_changes ORDER BY thread",
  "SELECT session, kind, id, thread FROM activity_changes ORDER BY session, kind, id",
]

/** A journal as an older build left it: the tables `MIGRATION` makes, with nothing of the layout. */
function older(path: string): DatabaseSync {
  JournalStore.open(path, { device: "older" }).close()
  const db = new DatabaseSync(path)
  db.exec(`DROP VIEW stats; DROP VIEW commits; ${["stat_rows", "clean_lists", "clean_paths", "clean_roots", "clean_gone", "commit_runs"].map((table) => `DROP TABLE ${table};`).join(" ")}
    ALTER TABLE stats_before RENAME TO stats; ALTER TABLE commits_before RENAME TO commits`)
  assert.match(String(db.prepare("SELECT sql FROM sqlite_master WHERE name='activity'").get()?.sql), /WITHOUT ROWID/)
  return db
}

const lines = (...runs: [author: number, lines: number][]) => new Uint8Array(Int32Array.from(runs.flatMap(([author, count]) => Array.from({ length: count }, () => author))).buffer)

/** Rows an older build wrote: three roots of one repository's folders, one of them let go, commits and calls. */
function fill(db: DatabaseSync): void {
  db.exec("BEGIN")
  const root = db.prepare("INSERT INTO roots (id, path, kind, repository, seen_at, tracked_at, active) VALUES (?, ?, 'workspace', 1, 1, 1, ?)")
  for (const [id, active] of [["r1", 1], ["r2", 1], ["r3", 0]] as const) root.run(id, `/${id}`, active)
  const stat = db.prepare(OLDER.saveStat)
  for (const id of ["r1", "r2"])
    for (let index = 0; index < 60; index++) stat.run(id, index % 3 ? `src/a${index}.ts` : index % 2 ? `top${index}` : `src/deep/é ${index}'.ts`, 1, index, 9, 33188, 1_794_447_951_947_000_123n, 5n, index % 20 === 7 ? `sha256:${index}` : null, 6n)
  const commit = db.prepare(OLDER.saveCommit)
  for (let index = 0; index < 300; index++) commit.run("r1", `oid${index % 7}`, `src/a${index}.ts`, index, index ? lines([0, 1], [-1, 2], [index * 70_001, 3], [2_147_483_647, 1], [255, index]) : new Uint8Array(0), index % 2 ? "sha256:c" : null)
  const call = db.prepare(OLDER.saveActivity)
  for (let index = 0; index < 1_200; index++) call.run(`s${index % 9}`, index % 5 ? "call" : "turn", `c${index}`, `t${index % 4}`, "turn", "/r1", null, "Edit", "[]", null, index, index % 50 ? index + 3 : null, index % 2 ? '[{"kind":"read","path":"/r1/a"}]' : null, null, null)
  db.exec("COMMIT")
}

const read = (db: DatabaseSync, statements: readonly string[] = READ) => statements.map((sql) => {
  const statement = db.prepare(sql)
  // File times in nanoseconds are past what a number holds.
  statement.setReadBigInts(true)
  return statement.all().map((row) => ({ ...row }))
})
/** The same rows in a journal another connection may hold open. */
function readAt(path: string) {
  const db = new DatabaseSync(path)
  try { return read(db) } finally { db.close() }
}

/** An older owner's writes while it owns the journal, a few of each. */
function write(db: DatabaseSync, round: number): void {
  db.exec("BEGIN IMMEDIATE")
  const stat = db.prepare(OLDER.saveStat)
  const at = (round * 7) % 60
  stat.run("r1", `src/a${at}.ts`, 2, round, 3, 33188, 7n, 8n, round % 2 ? `sha256:n${round}` : null, 9n)
  stat.run("r2", `new/n${round}.ts`, 2, round, 3, 33188, 7n, 8n, null, 9n)
  db.prepare(OLDER.deleteStat).run("r2", `src/a${(round * 5 + 1) % 60}.ts`)
  db.prepare(OLDER.saveCommit).run("r1", "oid1", `src/a${(round * 7 + 1) % 300}.ts`, 1_000 + round, lines([round, 4], [round + 1, 2]), "sha256:c")
  db.prepare(OLDER.pruneCommit).run("r1", `oid${round % 7}`, `src/a${round}.ts`)
  db.prepare(OLDER.saveActivity).run(`s${round % 9}`, "call", `c${(round * 11) % 1_300}`, "t9", null, null, "/r2", null, '["/r2/x"]', null, 2, round + 500, '[{"kind":"write","path":"/r2/x"}]', "completed", null)
  db.prepare(OLDER.pruneActivity).run(`t${round % 4}`, 3)
  if (round % 40 === 39) db.prepare(OLDER.forgetRoot).run("r2")
  db.exec("COMMIT")
}

function scratch(): string {
  return realpathSync(mkdtempSync(join(tmpdir(), "mako-journal-layout-")))
}

/** The journal at `path` and its log, as a crash now would leave them. */
function crashed(path: string, to: string): void {
  for (const end of ["", "-wal", "-shm"]) rmSync(`${to}${end}`, { force: true })
  for (const end of ["", "-wal"]) if (existsSync(`${path}${end}`)) copyFileSync(`${path}${end}`, `${to}${end}`)
}

test("stopped after any step, the journal reads the same to an older build, and the next owner finishes", () => {
  const folder = scratch()
  try {
    const path = join(folder, "journal.sqlite")
    const legacy = older(path)
    fill(legacy)
    const before = read(legacy)
    legacy.close()
    const store = JournalStore.open(path, { device: "new" })
    let steps = 0
    for (let done = false; !done; steps++) {
      const copy = join(folder, "crashed.sqlite")
      crashed(path, copy)
      assert.deepEqual(readAt(copy), before, `after ${steps} steps`)
      const next = JournalStore.open(copy, { device: "next" })
      while (!next.compactStep());
      next.close()
      assert.deepEqual(readAt(copy), before, `finished from ${steps} steps`)
      done = store.compactStep()
    }
    assert.ok(steps > 8, `${steps} steps`)
    assert.equal(store.statCounts().get("r1"), 60)
    store.close()
    const db = new DatabaseSync(path)
    assert.equal(db.prepare("SELECT (SELECT count(*) FROM stats_before) + (SELECT count(*) FROM commits_before) AS count").get()?.count, 0)
    assert.equal(db.prepare("SELECT count(*) AS count FROM clean_roots JOIN clean_lists USING (list) WHERE paths > 0").get()?.count, 2 * Number(db.prepare("SELECT count(*) AS count FROM clean_lists WHERE paths > 0").get()?.count), "both roots share every list")
    // An older owner looks for the next root this way, once a root: it stops at its first row, where a UNION is read whole.
    assert.doesNotMatch(db.prepare("EXPLAIN QUERY PLAN SELECT min(root) AS root FROM stats WHERE root > ?").all("").map((row) => String(row.detail)).join("\n"), /UNION|CO-ROUTINE|MATERIALIZE|USE TEMP/)
    assert.doesNotMatch(String(db.prepare("SELECT sql FROM sqlite_master WHERE name='activity'").get()?.sql), /WITHOUT ROWID/)
    db.close()
  } finally {
    removeScratch(folder)
  }
})

test("an older build with the journal open reads and writes through every step as in a journal that never changed", () => {
  const folder = scratch()
  try {
    const [plain, moving] = [older(join(folder, "plain.sqlite")), older(join(folder, "moving.sqlite"))]
    for (const db of [plain, moving]) fill(db)
    // Held open throughout, with statements prepared before the layout, as an older build's are.
    const kept = moving.prepare("SELECT count(*) AS count FROM stats WHERE root='r1'")
    kept.get()
    const store = JournalStore.open(join(folder, "moving.sqlite"), { device: "new" })
    let [done, finished] = [false, false]
    for (let round = 0; round < 90; round++) {
      for (const db of [plain, moving]) write(db, round)
      assert.deepEqual(read(moving), read(plain), `round ${round}`)
      // One step a round at first, so older writes land between any two; then to the end, with older owners going on.
      if (round < 45 || round % 10 === 0) done = store.compactStep()
      while (round === 45 && !done) done = store.compactStep()
      finished ||= done
      // A newer owner between two older ones puts the clean files it finds into lists again.
      if (round % 15 === 0) for (const root of ["r1", "r2"]) store.foldClean(root)
      assert.deepEqual(read(moving), read(plain), `round ${round}, after a step`)
      const counted = plain.prepare("SELECT root, count(*) AS count FROM stats GROUP BY root ORDER BY root").all().map((row) => [row.root, row.count])
      assert.deepEqual([...store.statCounts()].filter(([, count]) => count).sort(), counted, `round ${round}, counted`)
      assert.equal(kept.get()?.count, plain.prepare("SELECT count(*) AS count FROM stats WHERE root='r1'").get()?.count)
    }
    assert.ok(finished)
    // What an older build does as it opens a journal leaves this one alone, and it goes on from there.
    moving.exec(`CREATE TABLE IF NOT EXISTS stats (root TEXT); CREATE TABLE IF NOT EXISTS commits (root TEXT); CREATE TRIGGER IF NOT EXISTS activity_inserted AFTER INSERT ON activity BEGIN SELECT 1; END`)
    assert.ok(moving.prepare("PRAGMA table_info(commits)").all().some((column) => column.name === "ref"))
    assert.deepEqual(read(moving), read(plain))
    store.close()
    plain.close()
    moving.close()
  } finally {
    removeScratch(folder)
  }
})

test("a full disk stops a step whole: nothing is lost, and it goes on once there's room", () => {
  const folder = scratch()
  try {
    const db = older(join(folder, "journal.sqlite"))
    fill(db)
    const before = read(db)
    const room = (pages: number) => db.exec(`PRAGMA max_page_count=${Number(db.prepare("PRAGMA page_count").get()?.page_count) + pages}`)
    room(1)
    assert.throws(() => layOut(db), /full/)
    assert.deepEqual(read(db), before, "the views didn't fit: the tables stay")
    const transaction = <T,>(run: () => T): T => {
      db.exec("BEGIN IMMEDIATE")
      try {
        const result = run()
        db.exec("COMMIT")
        return result
      } catch (error) {
        if (db.isTransaction) db.exec("ROLLBACK")
        throw error
      }
    }
    room(1_000)
    layOut(db)
    const layout = new JournalLayout(db, (sql) => db.prepare(sql), transaction)
    let full = 0
    for (let done = false, spare = 0; !done; ) {
      // No page free inside the file either, so a step that needs one asks the disk.
      db.exec("PRAGMA max_page_count=1000000; VACUUM")
      room(spare)
      try {
        done = layout.step(() => {})
        spare = 0
      } catch (error) {
        assert.match(String(error), /full/)
        assert.deepEqual(read(db, READ.slice(0, 5)), before.slice(0, 5), "a step that didn't fit left nothing behind")
        full++
        spare++
      }
      // The last swap needs the journal's own indexes made again (`compactStep`): the store finishes from there.
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='activity_ended'").get()) break
    }
    assert.ok(full > 3, `the disk was full ${full} times`)
    db.close()
    const store = JournalStore.open(join(folder, "journal.sqlite"), { device: "next" })
    while (!store.compactStep());
    store.close()
    assert.deepEqual(readAt(join(folder, "journal.sqlite")), before)
  } finally {
    removeScratch(folder)
  }
})

const KILLED = "MAKO_TEST_JOURNAL_KILLED"
if (process.env[KILLED]) {
  const store = JournalStore.open(process.env[KILLED], { device: "killed" })
  console.log("stepping")
  while (!store.compactStep());
  console.log("done")
  process.exit(0)
}

test("killed anywhere, in a step or between two, it loses nothing", async () => {
  const folder = scratch()
  try {
    const path = join(folder, "journal.sqlite")
    const db = older(path)
    fill(db)
    const before = read(db)
    db.close()
    let kills = 0
    for (let finished = false; !finished; ) {
      const child = spawn(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url)], { env: { ...process.env, [KILLED]: path }, stdio: ["ignore", "pipe", "inherit"] })
      let said = ""
      child.stdout.on("data", (chunk: Buffer) => {
        said += chunk.toString()
        // Each a little later into its steps than the last, whatever it is in the middle of.
        if (said.includes("stepping") && !said.includes("done")) setTimeout(() => child.kill("SIGKILL"), 1 + kills * 6)
      })
      await once(child, "close")
      finished = said.includes("done")
      if (!finished) kills++
      assert.deepEqual(readAt(path), before, `killed ${kills} times`)
    }
    assert.ok(kills > 0)
  } finally {
    removeScratch(folder)
  }
})

/** The system's history when a test says it has one, and live events. */
class Events extends FakeEventSource {
  found: HistorySince | null = null
  override mark() { return Promise.resolve("1:1") }
  override since() { return Promise.resolve(this.found) }
}

for (const known of [true, false])
  test(`what changed while a clean root slept is found as changes since, not as there before tracking, ${known ? "from the system's history" : "with no history to read"}`, async () => {
    const folder = scratch()
    const repo = join(folder, "repo")
    mkdirSync(join(repo, "src"), { recursive: true })
    const git = (...args: string[]) => void execFileSync("git", ["-c", "user.email=test@example.com", "-c", "user.name=Test", ...args], { cwd: repo, stdio: "ignore" })
    git("init", "-q", "-b", "main")
    const body = (name: string) => Array.from({ length: 12 }, (_, line) => `export const ${name}${line} = ${line}\n`).join("")
    for (let index = 0; index < 120; index++) writeFileSync(join(repo, "src", `f${index}.ts`), body(`f${index}_`))
    writeFileSync(join(repo, "windows.txt"), "one\ntwo\n")
    writeFileSync(join(repo, "held.ts"), body("held"))
    git("add", ".")
    git("commit", "-q", "-m", "base")
    git("update-index", "--assume-unchanged", "held.ts")
    const clock = new FakeClock(Date.now())
    const events = new Events()
    const read = { files: 0 }
    const fs = nodeFileSystem()
    const runner = new Git()
    const open = () => LaptopTracker.open({ fs: { ...fs, read: (path) => { read.files++; return fs.read(path) } }, events, clock, storage: join(folder, "journal"), device: "asleep" },
      { repository: async (path) => gitRepository(runner, path), sleepAfterMs: 1 })
    const root = { id: "repo", path: repo, kind: "workspace" as const }
    try {
      const tracker = await open()
      await tracker.track(root)
      clock.advance(60_000)
      assert.deepEqual(await tracker.sleepIdle(), [repo])
      assert.deepEqual(tracker.store.pinned("repo"), [], "a clean root keeps no row of its own")
      assert.equal(tracker.store.statCounts().get("repo"), 122)
      assert.deepEqual(tracker.blame("repo", "src/f1.ts"), [], "asleep, it still knows its files")

      writeFileSync(join(repo, "src", "f1.ts"), `${body("f1_")}export const later = 1\n`)
      writeFileSync(join(repo, "src", "made.ts"), "export const made = 1\n")
      rmSync(join(repo, "src", "f2.ts"))
      renameSync(join(repo, "src", "f3.ts"), join(repo, "src", "moved.ts"))
      writeFileSync(join(repo, "src", "moved.ts"), `${body("f3_")}export const edited = 1\n`)
      writeFileSync(join(repo, "held.ts"), `${body("held")}export const told = 1\n`)
      // Rewritten as it was, and as Git checks it out with Windows line ends: neither is a change.
      writeFileSync(join(repo, "src", "f4.ts"), body("f4_"))
      if (known) writeFileSync(join(repo, "windows.txt"), "one\r\ntwo\r\n")
      events.found = known ? { paths: ["src/f1.ts", "src/made.ts", "src/f2.ts", "src/f3.ts", "src/moved.ts", "src/f4.ts", "held.ts", "windows.txt"].map((path) => join(repo, path)), complete: true, ignored: [] } : null
      await tracker.close()

      // Asleep across a restart too.
      const next = await open()
      read.files = 0
      await next.track(root)
      await next.settled()
      const found = next.changes(0).map((entry) => `${entry.kind} ${entry.from ? `${entry.from} → ` : ""}${entry.path}`).sort()
      assert.deepEqual(found, ["create src/made.ts", "delete src/f2.ts", "modify held.ts", "modify src/f1.ts", "rename src/f3.ts → src/moved.ts"])
      for (const entry of next.changes(0)) assert.ok(!("reason" in entry.author && entry.author.reason === "before-tracking"), `${entry.path}: ${JSON.stringify(entry.author)}`)
      assert.ok(read.files < 20, `${read.files} files read, not every one`)
      // One made, one deleted.
      assert.equal(next.store.statCounts().get("repo"), 122)
      await next.close()
    } finally {
      removeScratch(folder)
    }
  })

test("a sleeping root lets go of the content an older build kept that Git has, and keeps what Git hasn't", async () => {
  const folder = scratch()
  const repo = join(folder, "repo")
  mkdirSync(repo)
  const git = (...args: string[]) => void execFileSync("git", ["-c", "user.email=test@example.com", "-c", "user.name=Test", ...args], { cwd: repo, stdio: "ignore" })
  git("init", "-q", "-b", "main")
  for (const name of ["kept", "changed"]) writeFileSync(join(repo, `${name}.ts`), `export const ${name} = 1\n`)
  git("add", ".")
  git("commit", "-q", "-m", "base")
  const clock = new FakeClock(Date.now())
  const runner = new Git()
  try {
    const tracker = await LaptopTracker.open({ fs: nodeFileSystem(), events: new Events(), clock, storage: join(folder, "journal"), device: "pinned" },
      { repository: async (path) => gitRepository(runner, path), sleepAfterMs: 1 })
    await tracker.track({ id: "repo", path: repo, kind: "workspace" })
    clock.advance(60_000)
    assert.deepEqual(await tracker.sleepIdle(), [repo])
    const ref = (text: string) => `sha256:${createHash("sha256").update(text).digest("hex")}`
    const row = { dev: 1, ino: 1, size: 1, mode: 33188, mtimeNs: 1n, ctimeNs: 1n, checkedNs: 1n }
    tracker.store.saveStat("repo", "kept.ts", { ...row, ref: ref("export const kept = 1\n") })
    tracker.store.saveStat("repo", "changed.ts", { ...row, ref: ref("export const changed = 2\n") })
    await tracker.compact()
    assert.deepEqual(tracker.store.pinned("repo"), [{ path: "changed.ts", ref: ref("export const changed = 2\n") }])
    assert.deepEqual(tracker.store.statPaths("repo").sort(), ["changed.ts", "kept.ts"])
    await tracker.close()
  } finally {
    removeScratch(folder)
  }
})
