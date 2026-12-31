import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { appendFileSync, closeSync, openSync, readSync, writeSync } from "node:fs"
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { setTimeout as delay } from "node:timers/promises"
import { SessionCatalog } from "../dist/catalog.js"
import { CursorProvider } from "../dist/providers/cursor.js"
import { DevinCliProvider } from "../dist/providers/devin-cli.js"
import { OpenCodeProvider } from "../dist/providers/opencode.js"
import { NativeStores } from "../dist/read-only-sqlite.js"

/**
 * OpenCode, Devin's CLI and Cursor's desktop chats keep every session in one database, and Cursor's SDK agents stream
 * every run into one index, so a write by any session of the harness changes a file every watched run of it watches
 * (`watchWrites`). Each such write told every run, and
 * each read its tail for nothing. A write to a shared store is now checked against the watched sessions' stamps, read
 * in one query (`statShared`), and told only to the runs whose session moved; a write to a watched session is always
 * told, whatever happened to the store or the catalog in between.
 */

const RUNS = 5
const json = (value) => JSON.stringify(value)

class QuietRoots {
  watchRoot() {
    return { close() {} }
  }
}

async function until(check, what, ms = 5_000) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await check()) return
    await delay(10)
  }
  assert.fail(`timed out waiting for ${what}`)
}

/**
 * OpenCode's current store: a turn writes `session_message` rows, and rewrites the newest in place as it streams. With
 * `events`, as OpenCode does since its event tables came: each write is a projector's, moving the session's event
 * sequence in the same transaction. Without, a store from before them.
 */
async function opencode(home, events = true) {
  const root = join(home, ".local", "share", "opencode")
  await mkdir(root, { recursive: true })
  const file = join(root, "opencode-next.db")
  const world = { db: new DatabaseSync(file) }
  const db = { exec: (sql) => world.db.exec(sql), prepare: (sql) => world.db.prepare(sql) }
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT NOT NULL, name TEXT, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL);
    CREATE TABLE session (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, parent_id TEXT, directory TEXT NOT NULL, title TEXT NOT NULL, model TEXT, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, time_archived INTEGER);
    CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE UNIQUE INDEX session_message_session_seq_idx ON session_message(session_id, seq);`)
  if (events) db.exec("CREATE TABLE event_sequence (aggregate_id TEXT PRIMARY KEY, seq INTEGER NOT NULL, owner_id TEXT)")
  const projected = (id, write) => {
    db.exec("BEGIN")
    write()
    if (events) db.prepare("INSERT INTO event_sequence VALUES (?, 0, NULL) ON CONFLICT(aggregate_id) DO UPDATE SET seq = seq + 1").run(id)
    db.exec("COMMIT")
  }
  const now = Date.now() - 60_000
  db.prepare("INSERT INTO project VALUES (?, ?, ?, ?, ?)").run("p", home, "Probe", now, now)
  const seqs = new Map()
  const say = (id, at = Date.now()) => projected(id, () => {
    const seq = seqs.get(id) ?? 0
    seqs.set(id, seq + 1)
    db.prepare("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)").run(`msg_${id}_${seq}`, id, "user", seq, at, at, json({ text: `Step ${seq}`, files: [], agents: [], time: { created: at } }))
  })
  for (let i = 0; i <= RUNS; i++) {
    db.prepare("INSERT INTO session VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(`ses_${i}`, "p", null, home, `Run ${i}`, json({ id: "gpt-5.6-sol", providerID: "openai" }), now, now, null)
    for (let n = 0; n < 3; n++) say(`ses_${i}`, now + n)
  }
  return Object.assign(world, {
    events,
    name: events ? "OpenCode" : "OpenCode before its event tables",
    file,
    id: (i) => `ses_${i}`,
    provider: () => new OpenCodeProvider(new NativeStores(false), home, {}),
    // As OpenCode 2 projects a step: a new message, the session's row untouched.
    write: (i) => say(`ses_${i}`),
    // As it streams a reply: the newest message rewritten in place, at `at`.
    rewrite: (i, at) => projected(`ses_${i}`, () => db.prepare("UPDATE session_message SET data = ?, time_updated = ? WHERE session_id = ? AND seq = ?").run(json({ text: `Streamed ${Math.random()}`, files: [], agents: [], time: { created: at } }), at, `ses_${i}`, seqs.get(`ses_${i}`) - 1)),
    moves: [
      // Only the count moves: an older message taken out, no time written.
      ["a message taken out", (i) => projected(`ses_${i}`, () => db.prepare("DELETE FROM session_message WHERE session_id = ? AND seq = (SELECT MIN(seq) FROM session_message WHERE session_id = ?)").run(`ses_${i}`, `ses_${i}`))],
      // A rewind, as OpenCode commits one: the newest message taken off the end, the row's time moved.
      ["a rewind", (i) => projected(`ses_${i}`, () => {
        db.prepare("DELETE FROM session_message WHERE session_id = ? AND seq = (SELECT MAX(seq) FROM session_message WHERE session_id = ?)").run(`ses_${i}`, `ses_${i}`)
        db.prepare("UPDATE session SET time_updated = ? WHERE id = ?").run(Date.now(), `ses_${i}`)
      })],
      ["a rename", (i) => projected(`ses_${i}`, () => db.prepare("UPDATE session SET title = ? WHERE id = ?").run(`Renamed ${Math.random()}`, `ses_${i}`))],
      // Written by something other than OpenCode's projector, which moves no event sequence: still told.
      ["a message added outside an event", (i) => {
        const seq = seqs.get(`ses_${i}`) ?? 0
        seqs.set(`ses_${i}`, seq + 1)
        db.prepare("INSERT INTO session_message VALUES (?, ?, 'user', ?, ?, ?, '{}')").run(`msg_ses_${i}_${seq}`, `ses_${i}`, seq, Date.now() - 1_000, Date.now() - 1_000)
      }],
      ["a rename outside an event", (i) => db.prepare("UPDATE session SET title = ? WHERE id = ?").run(`Renamed ${Math.random()}`, `ses_${i}`)],
    ],
  })
}

/** Devin's CLI: a step is a node, and the session's row moves its newest node and activity. */
async function devin(home) {
  const dir = join(home, ".local", "share", "devin", "cli")
  await mkdir(join(dir, "session_locks"), { recursive: true })
  const file = join(dir, "sessions.db")
  const world = { db: new DatabaseSync(file) }
  const db = { exec: (sql) => world.db.exec(sql), prepare: (sql) => world.db.prepare(sql) }
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE sessions (id TEXT PRIMARY KEY, hidden INTEGER NOT NULL, last_activity_at INTEGER NOT NULL, working_directory TEXT NOT NULL, model TEXT NOT NULL, title TEXT NOT NULL, created_at INTEGER NOT NULL, main_chain_id INTEGER);
    CREATE TABLE message_nodes (row_id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, node_id INTEGER NOT NULL, parent_node_id INTEGER, chat_message TEXT NOT NULL, created_at INTEGER NOT NULL, UNIQUE (session_id, node_id));`)
  const heads = new Map()
  const say = (id, at = Date.now()) => {
    const top = heads.get(id) ?? 0
    db.prepare("INSERT INTO message_nodes (session_id, node_id, parent_node_id, chat_message, created_at) VALUES (?, ?, ?, ?, ?)").run(id, top + 1, top || null, json({ role: top % 2 ? "assistant" : "user", content: `Step ${top}` }), at)
    heads.set(id, top + 1)
    db.prepare("UPDATE sessions SET main_chain_id = ?, last_activity_at = ? WHERE id = ?").run(top + 1, at, id)
  }
  const now = Date.now() - 60_000
  for (let i = 0; i <= RUNS; i++) {
    db.prepare("INSERT INTO sessions VALUES (?, 0, ?, ?, ?, ?, ?, NULL)").run(`session-${i}`, now, home, "gpt-5-6-sol", `Run ${i}`, now)
    for (let n = 0; n < 3; n++) say(`session-${i}`, now + n)
  }
  return Object.assign(world, {
    name: "Devin CLI",
    file,
    id: (i) => `session-${i}`,
    provider: () => new DevinCliProvider(new NativeStores(false), home, {}),
    write: (i) => say(`session-${i}`),
    moves: [
      // A rewind: the main chain set back to an older node, the activity left alone.
      ["a rewind", (i) => db.prepare("UPDATE sessions SET main_chain_id = main_chain_id - 1 WHERE id = ?").run(`session-${i}`)],
      ["activity alone", (i) => db.prepare("UPDATE sessions SET last_activity_at = last_activity_at + 1 WHERE id = ?").run(`session-${i}`)],
      ["a rename", (i) => db.prepare("UPDATE sessions SET title = ? WHERE id = ?").run(`Renamed ${Math.random()}`, `session-${i}`)],
    ],
  })
}

/** Cursor's desktop chats: a step is a bubble in the key-value table, and the composer's header moves. */
async function cursor(home) {
  const root = join(home, process.platform === "darwin" ? "Library/Application Support/Cursor/User/globalStorage" : process.platform === "win32" ? "AppData/Roaming/Cursor/User/globalStorage" : ".config/Cursor/User/globalStorage")
  await mkdir(root, { recursive: true })
  const file = join(root, "state.vscdb")
  const world = { db: new DatabaseSync(file) }
  const db = { exec: (sql) => world.db.exec(sql), prepare: (sql) => world.db.prepare(sql) }
  db.exec("PRAGMA journal_mode=WAL; CREATE TABLE composerHeaders (composerId TEXT PRIMARY KEY, lastUpdatedAt INTEGER, checkpointAt INTEGER, isSubagent INTEGER, value TEXT); CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value TEXT)")
  const id = (i) => `12345678-1234-1234-1234-12345678900${i}`
  const bubbles = new Map()
  const put = (key, value) => db.prepare("INSERT OR REPLACE INTO cursorDiskKV VALUES (?, ?)").run(key, json(value))
  const say = (i, at = Date.now()) => {
    const list = bubbles.get(i) ?? []
    const bubbleId = `b${list.length}`
    list.push({ bubbleId })
    bubbles.set(i, list)
    put(`bubbleId:${id(i)}:${bubbleId}`, { bubbleId, type: list.length % 2 ? 1 : 2, text: `Step ${list.length}` })
    put(`composerData:${id(i)}`, { fullConversationHeadersOnly: list })
    db.prepare("UPDATE composerHeaders SET lastUpdatedAt = ? WHERE composerId = ?").run(at, id(i))
  }
  const now = Date.now() - 60_000
  for (let i = 0; i <= RUNS; i++) {
    db.prepare("INSERT INTO composerHeaders VALUES (?, ?, 1, 0, ?)").run(id(i), now, json({ composerId: id(i), name: `Run ${i}`, createdAt: now, lastUpdatedAt: now, workspaceIdentifier: { uri: { fsPath: home } } }))
    for (let n = 0; n < 3; n++) say(i, now + n)
  }
  return Object.assign(world, { name: "Cursor", file, id, provider: () => new CursorProvider(new NativeStores(false), home), write: (i) => say(i) })
}

/** Cursor's SDK agents: each keeps its blobs in its own store, and every agent's runs stream their events into index.db. */
async function cursorSdk(home) {
  const sdkRoot = join(home, ".mako", "cursor-sdk")
  const id = (i) => `agent-${i}`
  const store = (i) => join(sdkRoot, "agents", `agent-${createHash("sha256").update(id(i)).digest("hex")}`, "store.db")
  for (let i = 0; i <= RUNS; i++) {
    await mkdir(join(store(i), ".."), { recursive: true })
    await writeFile(store(i), "")
  }
  const file = join(sdkRoot, "index.db")
  const world = { db: new DatabaseSync(file) }
  const db = { exec: (sql) => world.db.exec(sql), prepare: (sql) => world.db.prepare(sql) }
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE agents (agent_id TEXT PRIMARY KEY, workspace_ref TEXT NOT NULL, status TEXT NOT NULL, active_run_id TEXT, latest_checkpoint_ref_json TEXT, name TEXT, metadata_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE runs (run_id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, turn_number INTEGER NOT NULL, status TEXT NOT NULL, model TEXT, model_params_json TEXT, start_checkpoint_ref_json TEXT, latest_checkpoint_ref_json TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE run_events (run_id TEXT NOT NULL, seq INTEGER NOT NULL, offset TEXT NOT NULL, event_type TEXT NOT NULL, payload_json TEXT, payload_ref TEXT, idempotency_key TEXT, created_at TEXT NOT NULL, PRIMARY KEY (run_id, seq), UNIQUE(run_id, offset));`)
  const at = "2026-12-24T10:00:00.000Z"
  const seqs = new Map()
  for (let i = 0; i <= RUNS; i++) {
    db.prepare("INSERT INTO agents (agent_id, workspace_ref, status, created_at, updated_at) VALUES (?, ?, 'RUNNING', ?, ?)").run(id(i), home, at, at)
    db.prepare("INSERT INTO runs (run_id, agent_id, turn_number, status, created_at, updated_at) VALUES (?, ?, 0, 'FINISHED', ?, ?)").run(`run-${i}-old`, id(i), at, at)
    db.prepare("INSERT INTO runs (run_id, agent_id, turn_number, status, created_at, updated_at) VALUES (?, ?, 1, 'RUNNING', ?, ?)").run(`run-${i}`, id(i), at, at)
  }
  // As a run streams: an event, its agent's and run's rows untouched.
  const write = (i) => {
    const seq = (seqs.get(i) ?? 0) + 1
    seqs.set(i, seq)
    db.prepare("INSERT INTO run_events VALUES (?, ?, ?, 'run_stream_event', '{}', NULL, NULL, ?)").run(`run-${i}`, seq, `o${seq}`, new Date().toISOString())
  }
  let runs = 1
  const moves = [
    ["a run's status, its time moved", (i) => db.prepare("UPDATE runs SET status = ?, updated_at = ? WHERE run_id = ?").run(`S${Math.random()}`, new Date().toISOString(), `run-${i}`)],
    ["a run's status, its time left alone", (i) => db.prepare("UPDATE runs SET status = ? WHERE run_id = ?").run(`S${Math.random()}`, `run-${i}`)],
    ["a run's checkpoint, its time left alone", (i) => db.prepare("UPDATE runs SET latest_checkpoint_ref_json = ? WHERE run_id = ?").run(json({ blobId: `${Math.random()}` }), `run-${i}`)],
    ["an older run taken out", (i) => db.prepare("DELETE FROM runs WHERE run_id = ?").run(`run-${i}-old`)],
    ["the active run's status when it isn't the latest, its time left alone", (i) => {
      const run = `run-${i}-active`
      db.prepare("INSERT INTO runs (run_id, agent_id, turn_number, status, created_at, updated_at) VALUES (?, ?, -1, 'RUNNING', ?, ?)").run(run, id(i), at, at)
      db.prepare("UPDATE agents SET active_run_id = ? WHERE agent_id = ?").run(run, id(i))
    }, (i) => db.prepare("UPDATE runs SET status = ? WHERE run_id = ?").run(`S${Math.random()}`, `run-${i}-active`)],
    ["a new run's first event at 0", (i) => {
      const run = `run-${i}-${++runs}`
      db.prepare("INSERT INTO runs (run_id, agent_id, turn_number, status, created_at, updated_at) VALUES (?, ?, ?, 'RUNNING', ?, ?)").run(run, id(i), runs, at, at)
    }, (i) => db.prepare("INSERT INTO run_events VALUES (?, 0, 'o0', 'run_stream_event', '{}', NULL, NULL, ?)").run(`run-${i}-${runs}`, new Date().toISOString())],
  ]
  return Object.assign(world, { name: "Cursor SDK", file, id, pathOf: store, provider: () => new CursorProvider(new NativeStores(false), home), write, own: (i) => appendFileSync(store(i), "x"), moves })
}

const measured = []
for (const make of [opencode, (home) => opencode(home, false), devin, cursor, cursorSdk]) {
  const home = await mkdtemp(join(tmpdir(), "mako-shared-store-moves-"))
  const catalogs = []
  try {
    const world = await make(home)
    const open = async () => {
      const provider = world.provider()
      const catalog = new SessionCatalog([provider], { watches: new QuietRoots() })
      catalogs.push(catalog)
      await catalog.scan()
      catalog.startWatching()
      // An SDK agent's run is watched by its store's path, listed or not.
      const pathOf = world.pathOf ?? ((i) => catalog.list().find((ref) => ref.nativeId === world.id(i))?.path)
      for (let i = 0; i <= RUNS; i++) assert.ok(pathOf(i), `${world.name} lists session ${i}`)
      const watch = (i) => {
        const run = { told: [], stop: null }
        run.stop = catalog.watchWrites(pathOf(i), () => run.told.push(Date.now()))
        return run
      }
      return { catalog, provider, watch, pathOf }
    }
    const told = (runs) => runs.map((run) => run.told.length)
    /** Writes, then waits until the run is told, and says how long that took. */
    const toldOf = async (run, write, what) => {
      const had = run.told.length
      const at = Date.now()
      write()
      await until(() => run.told.length > had, `${world.name}: ${what}`)
      return run.told.at(-1) - at
    }

    // Session 0 writes; runs watch sessions 1 to 5.
    let { catalog, provider, watch, pathOf } = await open()
    let runs = Array.from({ length: RUNS }, (_, n) => watch(n + 1))
    await delay(100)
    // The first look has no stamp to compare with: every run is told once.
    world.write(0)
    await until(() => runs.every((run) => run.told.length === 1), `${world.name}: the first look tells every run`)
    await delay(150)
    const before = told(runs)

    // The fan-out: another session's writes tell no run.
    for (let write = 0; write < 10; write++) {
      world.write(0)
      await delay(30)
    }
    await delay(300)
    assert.deepEqual(told(runs), before, `${world.name}: a write to a session no run watches tells none`)

    // A write to one watched session tells its run and only it.
    const third = runs[2]
    measured.push(`${world.name}: a run told of its session's write in ${await toldOf(third, () => world.write(3), "a write to a watched session")} ms`)
    await delay(300)
    // Once, or twice when the look began in the millisecond of the write it read (a stamp that late isn't kept).
    const after = told(runs)
    assert.deepEqual(after.filter((_, n) => n !== 2), before.filter((_, n) => n !== 2), `${world.name}: only the written session's run is told`)
    assert.ok(after[2] > before[2] && after[2] <= before[2] + 2, `${world.name}: the written session's run is told of it`)

    // Each part of a stamp moves it: every such change is told to its run. A move with a step before it (a run made, then
    // its first event) is told at the second.
    for (const [what, first, second] of world.moves ?? []) {
      if (second) {
        first(5)
        await delay(150)
      }
      await toldOf(runs[4], () => (second ?? first)(5), what)
      await delay(150)
    }

    // A write to a session's own store, beside the shared one, tells its run at once, and only it.
    if (world.own) {
      // An older SDK index has runs but no active_run_id. It still filters unrelated writes.
      world.db.exec("ALTER TABLE agents DROP COLUMN active_run_id")
      await delay(300)
      const unchanged = told(runs)
      world.write(0)
      await delay(300)
      assert.deepEqual(told(runs), unchanged, "an older SDK index filters writes to other agents")
      const others = told(runs).filter((_, n) => n !== 4)
      await toldOf(runs[4], () => world.own(5), "a write to an SDK agent's own store")
      await delay(300)
      assert.deepEqual(told(runs).filter((_, n) => n !== 4), others, `${world.name}: a session's own store tells no other run`)
    }

    // Never missed: each of a run's writes is told, one after another, and the last of a burst after it landed.
    for (let write = 0; write < 5; write++) await toldOf(runs[0], () => world.write(1), `write ${write} to a watched session`)
    let last = 0
    for (let write = 0; write < 8; write++) {
      world.write(write % 2 ? 1 : 0)
      last = Date.now()
      await delay(15)
    }
    await until(() => runs[0].told.at(-1) >= last, `${world.name}: the burst's last write is told after it landed`)

    // OpenCode rewrites a message in place: the stamp is the newest time, so a rewrite in the millisecond a look read is
    // told at the next look all the same (here as a writer's clock ahead of this one).
    if (world.rewrite) {
      if (world.events) {
        // Two commits stamped before either look ran can share a millisecond. Only the event sequence moves.
        const past = Date.now() - 1_000
        await toldOf(runs[1], () => world.rewrite(2, past), "a delayed write")
        await delay(150)
        await toldOf(runs[1], () => world.rewrite(2, past), "a delayed rewrite with the same timestamp")
      }
      const ahead = Date.now() + 60_000
      await toldOf(runs[1], () => world.rewrite(2, ahead), "a rewrite in place")
      await delay(150)
      await toldOf(runs[1], () => world.rewrite(2, ahead), "a second rewrite stamped the same millisecond")
    }

    // A write while a look reads the store, after its query did: told by the look after it.
    const real = provider.statShared.bind(provider)
    let held = null
    provider.statShared = async (paths) => {
      const found = await real(paths)
      if (held) await held
      return found
    }
    await delay(150)
    let release
    held = new Promise((resolve) => (release = resolve))
    world.write(0)
    await delay(100)
    // Heard while the look is held, so only the look after it can tell it.
    const during = runs[3].told.length
    world.write(4)
    await delay(200)
    assert.equal(runs[3].told.length, during, `${world.name}: the held look hasn't told it`)
    held = null
    release()
    await until(() => runs[3].told.length > during, `${world.name}: a write made while a look ran`)
    provider.statShared = real

    // What looks cost. None while nothing writes. Under writes without pause, a fast look's next starts WRITE_TELL_MS
    // after it ends, and a slow one's (here 300 ms, past SLOW_LOOK_MS) SLOW_LOOK_PACE_MS after it ends: about 4 looks in
    // 2.4 s, where pacing from the look's start, or not pacing, would make 6 to 8. The writes are to a session no run
    // watches, so the stamps are a fast look's to return as they are.
    const answer = await real([...[...catalog["sharedStores"].values()][0].sessions])
    let counted = 0
    const burst = async (look) => {
      provider.statShared = async (paths) => {
        counted++
        return look(paths)
      }
      await delay(800)
      counted = 0
      const end = Date.now() + 2400
      while (Date.now() < end) {
        world.write(0)
        await delay(25)
      }
      await delay(1000)
      provider.statShared = real
      return counted
    }
    provider.statShared = async (paths) => {
      counted++
      return real(paths)
    }
    await delay(300)
    counted = 0
    await delay(1500)
    assert.equal(counted, 0, `${world.name}: a store nobody writes isn't looked at`)
    const fast = await burst(async () => new Map(answer))
    assert.ok(fast >= 12, `${world.name}: fast looks under writes without pause came ${fast} times in 2.4 s`)
    const slow = await burst(async (paths) => {
      await delay(300)
      return real(paths)
    })
    assert.ok(slow >= 2 && slow <= 5, `${world.name}: 300 ms looks under writes without pause came ${slow} times in 2.4 s`)
    measured.push(`${world.name}: under writes without pause, ${fast} fast looks and ${slow} of 300 ms in 2.4 s`)
    provider.statShared = real
    await delay(600)

    const shm = `${world.file}-shm`
    world.db.exec("PRAGMA wal_autocheckpoint=0")
    /**
     * A write to session 4 its readers can't see yet: the index header as it was before it. The function it returns puts
     * the header that holds it back, or with false leaves it unindexed (its writer gone), and lets the index go.
     */
    const unindexed = () => {
      const fd = openSync(shm, "r+")
      const old = Buffer.alloc(96)
      const current = Buffer.alloc(96)
      readSync(fd, old, 0, 96, 0)
      world.write(4)
      readSync(fd, current, 0, 96, 0)
      writeSync(fd, old, 0, 96, 0)
      return (index = true) => {
        if (index) writeSync(fd, current, 0, 96, 0)
        closeSync(fd)
      }
    }
    const pendingReal = provider.pendingShared.bind(provider)
    // A commit on disk its readers can't see yet: the store's index still says the store as it was before it (a writer
    // between writing a commit and indexing it, a sync in between). It's indexed through a shared mapping, which raises
    // no file event, so a look that found it pending follows it, and tells the run once it's seen.
    await delay(150)
    const unseen = runs[3].told.length
    let index = unindexed()
    await delay(60)
    assert.equal(runs[3].told.length, unseen, `${world.name}: a commit not yet indexed isn't seen`)
    index()
    await until(() => runs[3].told.length > unseen, `${world.name}: a commit seen once it's indexed, with no file event`)

    // Indexed just after a look's query read the store (its writer's sync ending then): only the check made before the
    // query finds it, so the check comes first.
    await delay(150)
    let afterQuery = null
    provider.statShared = async (paths) => {
      const found = await real(paths)
      if (afterQuery) {
        afterQuery()
        afterQuery = null
      }
      return found
    }
    const justAfter = runs[3].told.length
    afterQuery = unindexed()
    await until(() => runs[3].told.length > justAfter, `${world.name}: a commit indexed just after a look's query`)
    provider.statShared = real

    // Left unindexed for longer than any sync (a writer descheduled, or stopped part way): followed by its few reads,
    // less often each time and with no look, until it's seen, then told with no write.
    await delay(150)
    let looks = 0
    let checks = 0
    provider.statShared = (paths) => {
      looks++
      return real(paths)
    }
    provider.pendingShared = (files) => {
      checks++
      return pendingReal(files)
    }
    const stopped = runs[3].told.length
    index = unindexed()
    await delay(4000)
    assert.equal(runs[3].told.length, stopped, `${world.name}: a commit left unindexed isn't seen`)
    assert.ok(looks <= 2, `${world.name}: a commit left unindexed was looked at ${looks} times`)
    assert.ok(checks >= 4 && checks <= 8, `${world.name}: a commit left unindexed was checked ${checks} times in 4 s`)
    index()
    await until(() => runs[3].told.length > stopped, `${world.name}: a commit seen long after it was found, with no file event`)

    // Another commit in the place of one left unindexed (its writer gone; the next writes over it, as the index it takes
    // says): another commit, followed from the start, not where the first one's checks had got to.
    await delay(150)
    const gone = unindexed()
    await delay(3500)
    const replacing = runs[3].told.length
    index = unindexed()
    await delay(150)
    const indexedAt = Date.now()
    index()
    await until(() => runs[3].told.length > replacing, `${world.name}: a commit written over one left unindexed`)
    assert.ok(Date.now() - indexedAt < 900, `${world.name}: a commit written over one left unindexed is followed from the start`)
    gone(false)
    provider.statShared = real
    provider.pendingShared = pendingReal
    world.db.exec("PRAGMA wal_autocheckpoint=1000")

    // A store that can't be read just now tells every run: it can't say which moved.
    provider.statShared = async () => null
    await delay(150)
    const unread = told(runs)
    world.write(0)
    await until(() => runs.every((run, n) => run.told.length > unread[n]), `${world.name}: an unreadable store tells every run`)
    provider.statShared = real
    await delay(150)

    // A commit written just after a look checked for one not yet indexed, the look begun by a write's file event: heard,
    // so the store is looked at again. On macOS a file is watched again only once its watch's callback returns, so a
    // check made there would hear nothing of a write made before it returned. With one session watched, so that no
    // other's watch asks for a look of its own.
    for (const run of runs) if (run !== runs[3]) run.stop()
    runs = [runs[3]]
    let inside = false
    let indexAmid = null
    provider.pendingShared = (files) => {
      const pending = pendingReal(files)
      if (inside) {
        inside = false
        indexAmid = unindexed()
      }
      return pending
    }
    // Emptied, so the writes after it grow the file: a write in place is heard as the file replaced, and watched again.
    world.db.exec("PRAGMA wal_checkpoint(TRUNCATE)")
    await delay(600)
    const amid = runs[0].told.length
    inside = true
    world.write(0)
    await until(() => indexAmid !== null, `${world.name}: a look checked for a commit not yet indexed`)
    await delay(60)
    assert.equal(runs[0].told.length, amid, `${world.name}: a commit not yet indexed isn't seen`)
    indexAmid()
    await until(() => runs[0].told.length > amid, `${world.name}: a commit written just after a look checked for one`)
    provider.pendingShared = pendingReal

    // A commit left unindexed is followed only while its store is watched.
    let following = 0
    provider.pendingShared = (files) => {
      following++
      return pendingReal(files)
    }
    world.db.exec("PRAGMA wal_autocheckpoint=0")
    const leftOver = unindexed()
    await until(() => following >= 2, `${world.name}: a commit left unindexed is followed`)
    for (const run of runs) run.stop()
    const atStop = following
    await delay(2500)
    assert.equal(following, atStop, `${world.name}: a store nobody watches isn't followed`)
    leftOver()
    provider.pendingShared = pendingReal
    world.db.exec("PRAGMA wal_autocheckpoint=1000")

    // Watched again from nothing (every watch of the store stopped): its first write is told.
    assert.equal(catalog["sharedStores"].size, 0, `${world.name}: a store nobody watches is let go`)
    if (provider["shared"]) {
      assert.equal(provider["shared"].size, 0, `${world.name}: nor its stamps kept`)
      // Let go while a look awaits its stat: the look keeps none of what it read.
      const inFlight = provider.statShared([pathOf(1)])
      provider.releaseShared(provider.observationPaths(pathOf(1)))
      await inFlight
      assert.equal(provider["shared"].size, 0, `${world.name}: nor the stamps of a look in flight when it was let go`)
    }
    runs = [watch(1)]
    await delay(100)
    await toldOf(runs[0], () => world.write(1), "a write after the store was watched again")

    // The store replaced on disk by a copy of itself: no stamp moved, but the files did, so every run is told.
    const copy = `${world.file}.next`
    world.db.exec(`VACUUM INTO '${copy}'`)
    world.db.close()
    await rm(`${world.file}-wal`, { force: true })
    await rm(`${world.file}-shm`, { force: true })
    await delay(150)
    const replacedAt = runs[0].told.length
    await rename(copy, world.file)
    await until(() => runs[0].told.length > replacedAt, `${world.name}: a store replaced by a copy of itself`)
    // And a write to the store that replaced it is told.
    world.db = new DatabaseSync(world.file)
    await delay(150)
    await toldOf(runs[0], () => world.write(1), "a write to the store that replaced the old one")

    // A listener that throws as a replacement is told leaves the replacement to tell at the next look: the store's files
    // and stamps are kept only once their runs were told.
    const thrown = []
    const caught = (error) => {
      if (error?.message !== "A listener failed.") {
        console.error(error)
        process.exit(1)
      }
      thrown.push(error)
    }
    process.on("unhandledRejection", caught)
    process.on("uncaughtException", caught)
    let throwing = false
    const breaking = catalog.watchWrites(pathOf(2), () => {
      if (throwing) throw new Error("A listener failed.")
    })
    const beside = watch(3)
    await delay(100)
    // Its first look, begun by the watch or by this write, tells it: it has no stamp yet.
    world.write(0)
    await until(() => beside.told.length > 0, `${world.name}: a run beside a listener that throws, first look`)
    await delay(150)
    const besideHad = beside.told.length
    const next = `${world.file}.again`
    world.db.exec(`VACUUM INTO '${next}'`)
    world.db.close()
    await rm(`${world.file}-wal`, { force: true })
    await rm(`${world.file}-shm`, { force: true })
    await delay(150)
    throwing = true
    await rename(next, world.file)
    await until(() => thrown.length > 0, `${world.name}: the listener threw`)
    throwing = false
    world.db = new DatabaseSync(world.file)
    await delay(150)
    if (beside.told.length === besideHad) await toldOf(beside, () => world.write(0), "a replacement a throwing listener cut short")
    process.off("unhandledRejection", caught)
    process.off("uncaughtException", caught)
    breaking()
    beside.stop()
    runs[0].stop()

    // A restart: a new catalog on the same store tells a watched run of its write.
    await catalog.stop()
    ;({ catalog, provider, watch, pathOf } = await open())
    const restarted = watch(2)
    await delay(100)
    await toldOf(restarted, () => world.write(2), "a write after a restart")
    restarted.stop()
    world.db.close()
  } finally {
    for (const catalog of catalogs) await catalog.stop()
    await rm(home, { recursive: true, force: true })
  }
}
console.log(`shared store moves: a write tells only the runs whose session moved, and never misses one\n  ${measured.join("\n  ")}`)
