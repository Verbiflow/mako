// A push of a session the remote held whole at an earlier count reads only the units changed since (`changedUnits`):
// a Cursor chat of 645,856 units was read through, 340 ms of CPU, at each push of a turn that added a few rows. The
// store logs each unit's change by its own triggers, so whatever changed it (a version, a unit added, what the remote
// holds lowered or forgotten, a unit shared with another session, another build's write) is read again, and after
// every push here the remote holds the session whole.
import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { NativeStores } from "../dist/read-only-sqlite.js"
import { RecordStore } from "../dist/record-store.js"
import { RecordSync } from "../dist/record-sync.js"
import { MemoryRemote } from "./memory-remote.mjs"

const root = await mkdtemp(join(tmpdir(), "mako-push-changed-units-"))
const folder = join(root, "store")
const open = () => new RecordStore(folder, new NativeStores(false))
const raw = () => {
  const db = new DatabaseSync(join(folder, "records.sqlite"))
  db.function("mako_store_format", () => 3)
  return db
}
try {
  const home = join(root, "files")
  await mkdir(join(home, "claude"), { recursive: true })
  const records = (...files) => ({ roots: [{ name: "copy", path: home }], files, databases: [] })
  let store = open()
  for (const name of ["s1", "s2"]) {
    const file = join(home, "claude", `${name}.copy`)
    await writeFile(file, `${name}\n`)
    await store.capture({ harness: "claude", nativeId: name, home, records: records(file) })
  }

  // Many rows, a few with several versions, each naming the chunks the store holds already.
  const db = raw()
  const sessionOf = (name) => Object.values(db.prepare("SELECT id FROM sessions WHERE native_id = ?").get(name))[0]
  const s1 = sessionOf("s1")
  const s2 = sessionOf("s2")
  const sample = db.prepare("SELECT v.* FROM versions v JOIN session_units su ON su.unit = v.unit WHERE su.session = ?").get(s1)
  let seconds = 0
  const addVersion = (unit) => {
    const head = Object.values(db.prepare("SELECT head FROM units WHERE id = ?").get(unit))[0]
    db.prepare("INSERT INTO versions (unit, seq, kind, at, size, digest, tail, chunks, captured_at) VALUES (?, ?, 'replace', ?, ?, ?, ?, ?, ?)")
      .run(unit, head + 1, ++seconds, sample.size, sample.digest, sample.tail, sample.chunks, seconds)
    db.prepare("UPDATE units SET head = ? WHERE id = ?").run(head + 1, unit)
  }
  const addUnit = (session, key) => {
    const { lastInsertRowid } = db.prepare("INSERT INTO units (harness, key, role) VALUES ('claude', ?, 'row')").run(key)
    db.prepare("INSERT INTO session_units (session, unit) VALUES (?, ?)").run(session, lastInsertRowid)
    addVersion(Number(lastInsertRowid))
    return Number(lastInsertRowid)
  }
  db.exec("BEGIN")
  const rows = Array.from({ length: 5_000 }, (_, at) => addUnit(s1, `row ${at}`))
  for (const unit of rows.filter((_, at) => at % 17 === 0)) for (let more = 0; more < 3; more++) addVersion(unit)
  db.exec("COMMIT")
  const allUnits = Object.values(db.prepare("SELECT json_group_array(unit) AS units FROM (SELECT unit FROM session_units WHERE session = ? ORDER BY unit)").get(s1)).map((list) => JSON.parse(list))[0]

  // An export given units, a batch at a time, each noted held as a push notes it, comes to the full export's versions
  // of those units, each once.
  const remote = new MemoryRemote("account/devices/d1/originals")
  const versionsOf = (units) => units.flatMap((unit) => unit.versions.map((version) => `${unit.key}@${version.seq}`))
  let pages = 0
  const exported = async (page) => {
    const to = `account/devices/page-${++pages}/originals`
    const seen = []
    let cursor
    for (;;) {
      const batch = store.exportFor(to, "claude", "s1", { ...page, ...cursor !== undefined && { cursor } })
      if (!batch.bundle.units.length) return seen
      seen.push(...versionsOf(batch.bundle.units))
      await store.remoteHolds(to, "claude", "s1", batch.bundle)
      if (batch.cursor === null) return seen
      cursor = batch.cursor
    }
  }
  const full = await exported({})
  const keyOf = new Map(db.prepare("SELECT id, key FROM units").all().map((row) => [row.id, row.key]))
  for (const units of [allUnits, allUnits.filter((_, at) => at % 7 === 3), allUnits.slice(-3), [allUnits[0]], []]) {
    const keys = new Set(units.map((unit) => keyOf.get(unit)))
    const wanted = full.filter((entry) => keys.has(entry.slice(0, entry.lastIndexOf("@"))))
    for (const limit of [7, 1_000, 10_000]) assert.deepEqual(await exported({ limit, units }), wanted, `${units.length} units, ${limit} versions a batch`)
  }

  // Pushes, counting what each export was given to read.
  const sync = new RecordSync(store, remote, { soleWriter: true })
  let given = []
  const spy = (target) => {
    const exportSteps = target.exportSteps.bind(target)
    target.exportSteps = function* (...args) {
      given.push(args[3]?.units?.length ?? "all")
      return yield* exportSteps(...args)
    }
  }
  spy(store)
  const holdsWhole = (name) => {
    for (const [key, head] of Object.entries(store.holdings("claude", name)))
      assert.equal((remote.units.get(`claude\n${name}\n${key}`)?.length ?? 0) - 1, head, `the remote holds ${key} of ${name} at the store's head`)
  }
  const push = async (name = "s1") => {
    given = []
    const report = await sync.push("claude", name)
    holdsWhole(name)
    return { versions: report.versions, given }
  }

  assert.deepEqual((await push()).given, ["all"], "never held whole: read through")
  assert.deepEqual(await push(), { versions: 0, given: [] }, "held whole, nothing changed: nothing read")

  db.exec("BEGIN")
  addVersion(rows[10])
  addVersion(rows[4_000])
  addUnit(s1, "row new")
  db.exec("COMMIT")
  assert.deepEqual(await push(), { versions: 3, given: [3] }, "a turn: only the units it changed are read")
  assert.deepEqual(await push(), { versions: 0, given: [] })

  // Another build lowers what the remote is known to hold of one unit: that unit is read again, and goes.
  db.prepare("UPDATE remote_session_units SET head = head - 1 WHERE unit = ?").run(rows[20])
  assert.deepEqual((await push()).given, [1], "the lowered unit is read again")

  // What the remote holds is forgotten (its holdings read again, as a gap's answer does): every unit is read again.
  await store.remoteHolds(remote.id, "claude", "s1", { holdings: {} })
  assert.deepEqual((await push()).given, [allUnits.length + 1], "every unit forgotten is read again")

  // A unit two sessions share: a version of it is a change of each.
  db.prepare("INSERT INTO session_units (session, unit) VALUES (?, ?)").run(s2, rows[30])
  assert.ok((await push("s2")).versions > 0)
  assert.deepEqual((await push("s2")).given, [])
  addVersion(rows[30])
  assert.deepEqual(await push("s1"), { versions: 1, given: [1] }, "the shared unit's version goes with one session")
  assert.deepEqual(await push("s2"), { versions: 1, given: [1] }, "and with the other")

  // A unit that leaves a session leaves its log.
  db.prepare("DELETE FROM session_units WHERE session = ? AND unit = ?").run(s2, rows[30])
  assert.equal(Object.values(db.prepare("SELECT count(*) FROM session_unit_changes WHERE session = ? AND unit = ?").get(s2, rows[30]))[0], 0)

  // A session forgotten whole leaves no log behind.
  await store.forget("claude", "s2")
  assert.equal(Object.values(db.prepare("SELECT count(*) FROM session_unit_changes WHERE session = ?").get(s2))[0], 0, "a forgotten session's log goes")

  // Another remote held whole at its own count.
  const elsewhere = new RecordSync(store, new MemoryRemote("account/devices/d2/originals"), { soleWriter: true })
  given = []
  await elsewhere.push("claude", "s1")
  assert.deepEqual(given, ["all"], "a remote never found whole reads through, whatever another holds")

  // A store a build before the log wrote, which found a remote whole: the count it noted stands for changes no log saw,
  // so it's forgotten as the log is taken, and the next push reads through once.
  db.exec(`
    DROP TABLE session_unit_changes;
    DROP TRIGGER session_changes_version; DROP TRIGGER session_changes_unit; DROP TRIGGER session_changes_forgotten; DROP TRIGGER session_changes_lowered; DROP TRIGGER session_unit_changes_left;
    CREATE TRIGGER session_changes_version AFTER INSERT ON versions BEGIN
      INSERT INTO session_changes (session, changes) SELECT session, 1 FROM session_units WHERE unit = NEW.unit AND true ON CONFLICT (session) DO UPDATE SET changes = changes + 1;
    END;
  `)
  addVersion(rows[40])
  db.close()
  await store.close()
  store = open()
  spy(store)
  const reopened = raw()
  assert.equal(Object.values(reopened.prepare("SELECT count(*) FROM remote_whole").get())[0], 0, "counts noted before the log are forgotten")
  const again = new RecordSync(store, remote, { soleWriter: true })
  given = []
  assert.equal((await again.push("claude", "s1")).versions, 1)
  assert.deepEqual(given, ["all"], "read through once")
  holdsWhole("s1")
  reopened.close()
  await store.close()
  console.log("push changed units ok")
} finally {
  await rm(root, { recursive: true, force: true })
}
