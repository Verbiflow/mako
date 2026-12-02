import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { copyFile, mkdtemp, mkdir, rm, utimes } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { CursorProvider } from "../dist/providers/cursor.js"
import { CURSOR_QUIET_MS, DORMANT_MS, STALE_RUN_MS, collectCursorCheckpoints, compactCursorSdkIndex, readCursorAgent, retireCursorSdkAgent, vacuumVerdict } from "../dist/providers/cursor-sdk-collect.js"
import { COMPACTION_READINGS_KEY } from "../dist/providers/cursor-compactions.js"
import { NativeStores } from "../dist/read-only-sqlite.js"

const stores = new NativeStores(false)

// Cursor's SDK saves a root listing the whole conversation after every step
// and never deletes the one before. The collector keeps the newest copy of
// the conversation: what the agent's latest checkpoint and each run's
// checkpoints reach (windows, subagents, turns, prompts, messages), and
// every blob nothing reaches (a prompt record the fold finds by scanning).
// Every other root goes, with what only those roots reached: the roots a
// prompt names as the conversation it was sent against, a root a tool's
// output quotes, the roots the fold's compaction search read (its readings
// kept in the store's meta), and the turn versions each step wrote. The
// conversation reads the same before and after.
const sha = (text) => createHash("sha256").update(text).digest("hex")
const varint = (value) => {
  const bytes = []
  while (value > 0x7f) {
    bytes.push((value & 0x7f) | 0x80)
    value = Math.floor(value / 128)
  }
  bytes.push(value)
  return Buffer.from(bytes)
}
const field = (number, data) => Buffer.concat([varint((number << 3) | 2), varint(data.length), data])
const number = (n, value) => Buffer.concat([varint(n << 3), varint(value)])
const said = (text) => ({ role: "user", content: [{ type: "text", text: `<user_query>${text}</user_query>` }] })
const answer = (text) => ({ role: "assistant", content: [{ type: "text", text }] })
const system = { role: "system", content: "You are an AI coding assistant." }
const context = { role: "user", content: [{ type: "text", text: "<user_info>workspace</user_info>" }] }
const summarized = { role: "user", content: [{ type: "text", text: " <summary>summary 1</summary>" }] }
const checkpoint = (blobId) => JSON.stringify({ blobId, storeKind: "local-agent-store" })

/** A main root: its messages, turns (field 8), archived windows, the workspace (field 9) and, when given, its context reading (field 5). */
const root = (hashes, { windows = [], used, subagents = [], turns = [] } = {}) => Buffer.concat([
  ...hashes.map((key) => field(1, Buffer.from(key, "hex"))),
  ...used === undefined ? [] : [field(5, Buffer.concat([number(1, used), number(2, 200_000)]))],
  ...turns.map((key) => field(8, Buffer.from(key, "hex"))),
  field(9, Buffer.from("workspace")),
  ...windows.map((key) => field(13, Buffer.from(key, "hex"))),
  ...subagents.map(([name, key]) => field(31, Buffer.concat([field(1, Buffer.from(name)), field(2, Buffer.from(key, "hex"))]))),
])
/** A prompt as the SDK records it (`agent.v1.UserMessage`): its text, the conversation it was sent against (field 10), when (field 25). */
const promptRecord = (text, state, at) => Buffer.concat([field(1, Buffer.from(text)), field(2, Buffer.from(`message-${text}`)), field(10, Buffer.from(state, "hex")), number(25, at)])
/** A turn (`AgentConversationTurnStructure`): its prompt record and its steps so far. Each step writes it again. */
const turn = (prompt, steps) => Buffer.concat([field(1, Buffer.from(prompt, "hex")), ...steps.map((key) => field(2, Buffer.from(key, "hex")))])

/**
 * One agent's store and index rows: two runs, the second summarizing mid-run, each step leaving a root and a version of
 * its turn behind. `kept` must survive a collection, `superseded` and `stranded` must go.
 */
async function agentFixture(sdkRoot, index, id, { status = "IDLE", runStatus = "FINISHED", updatedAt = "2026-09-26T00:00:09.000Z", steps = 300, writtenAt } = {}) {
  const directory = join(sdkRoot, "agents", `agent-${sha(id)}`)
  await mkdir(directory, { recursive: true })
  const path = join(directory, "store.db")
  const store = new DatabaseSync(path)
  store.exec("PRAGMA journal_mode = WAL; CREATE TABLE blobs (id TEXT PRIMARY KEY, data BLOB); CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)")
  const put = (data, key = sha(data)) => {
    store.prepare("INSERT OR REPLACE INTO blobs VALUES (?, ?)").run(key, data)
    return key
  }
  const message = (value) => put(Buffer.from(JSON.stringify(value)))
  const kept = {}
  const superseded = []
  const stranded = []
  const opening = [message(system), message(context)]
  // A prompt record nothing names, as one the fold finds by scanning: it stays.
  kept.scanned = put(Buffer.concat([field(1, Buffer.from("x".repeat(32))), field(10, Buffer.from(sha("state"), "hex")), number(25, 1_790_000_000)]))
  const first = [message(said("first")), message(answer("one"))]
  const firstSteps = []
  // A message only a superseded root lists (a step's partial answer) goes with it.
  const only = (value) => {
    const key = message(value)
    stranded.push(key)
    return key
  }
  for (let step = 0; step < steps; step++) firstSteps.push(put(root([...opening, ...first.slice(0, 1), only(answer(`thinking ${step}`))], { used: 1000 + step })))
  superseded.push(...firstSteps)
  // The first run's prompt was sent against a conversation the first steps already replaced.
  kept.prompt1 = put(promptRecord("first", firstSteps[Math.min(5, steps - 1)], 1_790_000_100))
  kept.turn1 = put(turn(kept.prompt1, first))
  kept.root1 = put(root([...opening, ...first], { used: 2000, turns: [kept.turn1] }))
  const window = put(Buffer.concat([...opening, ...first].map((key) => field(1, Buffer.from(key, "hex"))).concat([field(2, Buffer.from("summary 1"))])))
  const subagent = put(root([message(system), message(said("look around"))]))
  // A tool's output that quotes a superseded root's id names nothing the conversation needs.
  const quoted = message({ role: "tool", content: [{ type: "tool-result", toolCallId: "call-1", toolName: "Shell", result: `latest root: ${firstSteps[Math.min(7, steps - 1)]}` }] })
  const second = [message(said("second")), quoted, message(answer("two"))]
  kept.prompt2 = put(promptRecord("second", kept.root1, 1_790_000_200))
  const secondSteps = []
  // Each step writes the turn again, naming that step's message; the latest turn names neither.
  const stepTurn = (step) => {
    const version = put(turn(kept.prompt2, [second[0], only(answer(`step ${step}`))]))
    stranded.push(version)
    return version
  }
  for (let step = 0; step < steps; step++) secondSteps.push(put(root([...opening, ...first, second[0], only(answer(`reading ${step}`))], { used: 3000 + step, turns: [kept.turn1, stepTurn(step)] })))
  // The summary: the first root holding the window still carries the reading from before it; the next measures what it left.
  const boundary = put(root([message(system), message(summarized), second[0]], { windows: [window], used: 3000 + steps - 1 }))
  const measured = put(root([message(system), message(summarized), second[0], only(answer("after"))], { windows: [window], used: 900 }))
  for (let step = 0; step < steps; step++) secondSteps.push(put(root([message(system), message(summarized), second[0], only(answer(`later ${step}`))], { windows: [window], used: 950 + step })))
  superseded.push(...secondSteps, boundary, measured)
  kept.turn2 = put(turn(kept.prompt2, second))
  kept.root2 = put(root([message(system), message(summarized), ...second], { windows: [window], used: 1500, subagents: [["explore", subagent]], turns: [kept.turn1, kept.turn2] }))
  kept.window = window
  kept.subagent = subagent
  store.prepare("INSERT INTO meta VALUES (?, ?)").run("0", JSON.stringify({ agentId: id, name: "Collect" }))
  store.close()
  if (writtenAt) for (const file of [path, `${path}-wal`]) if (existsSync(file)) await utimes(file, writtenAt, writtenAt)
  index.prepare("INSERT INTO agents VALUES (?, ?, ?, ?, 'Collect', '{}', '2026-09-26T00:00:00.000Z', ?)").run(id, sdkRoot, status, checkpoint(kept.root2), updatedAt)
  const run = index.prepare("INSERT INTO runs VALUES (?, ?, ?, ?, 'composer-2.5', NULL, ?, ?, '2026-09-26T00:00:00.000Z', ?, '2026-09-26T00:00:00.000Z', NULL)")
  run.run(`${id}-run-1`, id, 1, "FINISHED", null, checkpoint(kept.root1), updatedAt)
  run.run(`${id}-run-2`, id, 2, runStatus, checkpoint(kept.root1), checkpoint(kept.root2), updatedAt)
  return { path, directory, kept, superseded, stranded }
}

const ids = (path) => {
  const database = new DatabaseSync(path, { readOnly: true })
  try {
    return new Set(database.prepare("SELECT id FROM blobs").all().map((row) => row.id))
  } finally {
    database.close()
  }
}

const home = await mkdtemp(join(tmpdir(), "mako-cursor-collect-"))
try {
  const userRoot = join(home, ".mako")
  const sdkRoot = join(userRoot, "cursor-sdk")
  await mkdir(join(sdkRoot, "agents"), { recursive: true })
  const index = new DatabaseSync(join(sdkRoot, "index.db"))
  index.exec(
    "CREATE TABLE agents (agent_id TEXT PRIMARY KEY, workspace_ref TEXT NOT NULL, status TEXT NOT NULL, latest_checkpoint_ref_json TEXT, name TEXT, metadata_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);" +
      "CREATE TABLE runs (run_id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, turn_number INTEGER NOT NULL, status TEXT NOT NULL, model TEXT, model_params_json TEXT, start_checkpoint_ref_json TEXT, latest_checkpoint_ref_json TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, started_at TEXT, finished_at TEXT);" +
      "CREATE TABLE run_events (run_id TEXT NOT NULL, seq INTEGER NOT NULL, offset TEXT NOT NULL, event_type TEXT NOT NULL, payload_json TEXT, payload_ref TEXT, idempotency_key TEXT, created_at TEXT NOT NULL, PRIMARY KEY (run_id, seq), UNIQUE(run_id, offset));"
  )
  const now = Date.now() + 2 * CURSOR_QUIET_MS
  const hoursAgo = (hours) => new Date(now - hours * 3_600_000).toISOString()
  const idle = await agentFixture(sdkRoot, index, "11111111-1111-4111-8111-111111111111")
  // Running an hour ago and quiet since: a long tool call, not a dead run.
  const running = await agentFixture(sdkRoot, index, "22222222-2222-4222-8222-222222222222", { status: "RUNNING", runStatus: "RUNNING", updatedAt: hoursAgo(1), steps: 4 })
  const recent = await agentFixture(sdkRoot, index, "33333333-3333-4333-8333-333333333333", { updatedAt: new Date(now - 60_000).toISOString(), steps: 4 })
  const queued = await agentFixture(sdkRoot, index, "44444444-4444-4444-8444-444444444444", { runStatus: "QUEUED", updatedAt: hoursAgo(1), steps: 4 })
  // Left RUNNING by a process that died two days ago: nothing moved since.
  const deadRun = new Date(now - STALE_RUN_MS - 3_600_000)
  const dead = await agentFixture(sdkRoot, index, "55555555-5555-4555-8555-555555555555", { status: "RUNNING", runStatus: "RUNNING", updatedAt: deadRun.toISOString(), steps: 4, writtenAt: deadRun })
  const reader = () => new CursorProvider(stores, home, userRoot, join(home, `outputs-${Math.random()}.sqlite`))
  const read = async (path) => JSON.stringify((await reader().read(path)).entries)
  const before = await read(idle.path)
  assert.match(before, /Context compacted/, "the fixture's summary is drawn")
  assert.match(before, /3\.3K → 900 tokens/, "with the reading from before it, which the search finds among the intermediate roots")
  const pristine = join(home, "pristine.db")
  await copyFile(idle.path, pristine)
  const idleDirectory = idle.directory.split("/").at(-1)

  // A crash between batches: what went is only superseded roots, and the agent reads the same.
  const crashed = collectCursorCheckpoints({ stateRoot: sdkRoot, stores, now, directories: [idleDirectory], beforeBatch: (batch) => { if (batch === 1) throw new Error("crash") } })
  assert.equal(crashed[0].outcome, "skipped")
  const afterCrash = ids(idle.path)
  assert.equal([...idle.superseded, ...idle.stranded].filter((key) => !afterCrash.has(key)).length, 256, "the first batch committed and nothing after it")
  assert.ok(idle.superseded.every((key) => afterCrash.has(key)), "what only superseded roots reach goes first: the roots stay for the next pass to reach the rest from")
  assert.equal(await read(idle.path), before, "a store cut short between batches reads as it did: the compaction readings went in with the first batch")

  // A write between batches (the SDK saving a step) ends the sweep.
  const moved = collectCursorCheckpoints({
    stateRoot: sdkRoot, stores, now, directories: [idleDirectory],
    beforeBatch: (batch) => {
      if (batch !== 1) return
      const writer = new DatabaseSync(idle.path)
      writer.prepare("INSERT INTO blobs VALUES (?, ?)").run(sha("late"), Buffer.from("late"))
      writer.close()
    },
  })
  assert.equal(moved[0].reason, "moved", "a blob written mid-sweep stops it")
  assert.equal(moved[0].stamp, undefined, "a sweep cut short leaves the store to look at again")

  const sweeps = collectCursorCheckpoints({ stateRoot: sdkRoot, stores, now, vacuumMinBytes: 1 })
  const of = (agent) => sweeps.find((sweep) => sweep.directory === agent.directory.split("/").at(-1))
  assert.equal(of(running).reason, "running", "a running agent is left alone")
  assert.equal(of(queued).reason, "running", "so is one with a run queued")
  assert.equal(of(recent).reason, "recent", "an agent written in the last half hour is left alone")
  for (const agent of [running, queued]) {
    const left = ids(agent.path)
    assert.ok([...agent.superseded, ...agent.stranded].every((key) => left.has(key)), "and keeps every root")
  }
  assert.equal(of(dead).outcome, "collected", "an agent a dead process left running a day ago is collected")
  const deadLeft = ids(dead.path)
  assert.ok(dead.superseded.every((key) => !deadLeft.has(key)) && Object.values(dead.kept).every((key) => deadLeft.has(key)), "its checkpoints kept, the superseded ones gone")
  const sweep = of(idle)
  assert.equal(sweep.outcome, "collected")
  assert.equal(sweep.reason, undefined)
  assert.ok(sweep.vacuumed, "what went is given back to the disk")
  assert.ok(sweep.fileAfter < sweep.fileBefore / 2, `the store shrank: ${sweep.fileBefore} → ${sweep.fileAfter}`)
  assert.equal(await read(idle.path), before, "the agent reads after the collection as it did before, its summary placed and measured the same")
  assert.equal(sweep.placed, 0, "every compaction reading is final, so none of the roots its search read is kept")
  const left = ids(idle.path)
  for (const [name, key] of Object.entries(idle.kept)) assert.ok(left.has(key), `${name} is kept`)
  assert.ok(left.has(sha("late")), "a blob nothing reaches stays")
  assert.deepEqual(idle.superseded.filter((key) => left.has(key)), [], "every superseded root goes: those the prompts were sent against, the one a tool's output quotes, and those the compaction search read")
  assert.deepEqual(idle.stranded.filter((key) => left.has(key)), [], "and the turn versions only they reached")

  const again = collectCursorCheckpoints({ stateRoot: sdkRoot, stores, now, stamps: new Map([[sweep.directory, sweep.stamp]]) })
  assert.equal(again.find((each) => each.directory === sweep.directory).reason, "unchanged", "a store as the last pass left it is skipped")

  // What a sweep frees under an eighth of the file waits for the agent's next steps. Once the agent has been dormant a
  // day it goes back to the disk from a sixteenth: one sweep more, then skipped again. It had stayed for good.
  const dormant = await agentFixture(sdkRoot, index, "77777777-7777-4777-8777-777777777777", { updatedAt: hoursAgo(2) })
  const dormantDirectory = dormant.directory.split("/").at(-1)
  const lively = collectCursorCheckpoints({ stateRoot: sdkRoot, stores, now, directories: [dormantDirectory], vacuumMinBytes: Number.MAX_SAFE_INTEGER })[0]
  assert.equal(lively.outcome, "collected")
  assert.equal(lively.vacuumed, false, "an agent quiet for hours keeps what went in its file, for its next steps")
  assert.equal(lively.stamp.dormant, undefined)
  const later = now + DORMANT_MS
  const dormantSweep = collectCursorCheckpoints({ stateRoot: sdkRoot, stores, now: later, directories: [dormantDirectory], stamps: new Map([[dormantDirectory, lively.stamp]]), vacuumMinBytes: 1 })[0]
  assert.equal(dormantSweep.reason, undefined, "a store unchanged since an agent went dormant is swept once more")
  assert.ok(dormantSweep.vacuumed && dormantSweep.fileAfter < lively.fileAfter, `and what went is given back: ${lively.fileAfter} → ${dormantSweep.fileAfter}`)
  assert.equal(dormantSweep.stamp.dormant, true)
  const dormantAgain = collectCursorCheckpoints({ stateRoot: sdkRoot, stores, now: later, directories: [dormantDirectory], stamps: new Map([[dormantDirectory, dormantSweep.stamp]]) })[0]
  assert.equal(dormantAgain.reason, "unchanged", "then it's skipped again")
  // The share: a file with a tenth free is compacted once its agent is dormant, not before.
  const shares = new DatabaseSync(join(home, "shares.db"))
  shares.exec("CREATE TABLE blobs (id INTEGER PRIMARY KEY, data BLOB)")
  const insert = shares.prepare("INSERT INTO blobs (data) VALUES (?)")
  for (let row = 0; row < 1000; row++) insert.run(Buffer.alloc(4000, row % 251))
  shares.exec("DELETE FROM blobs WHERE id % 10 = 0")
  assert.equal(vacuumVerdict(shares, 1, Number.MAX_SAFE_INTEGER), undefined, "a tenth free is under an eighth")
  assert.equal(vacuumVerdict(shares, 1, Number.MAX_SAFE_INTEGER, 16), "vacuum", "and over a sixteenth")
  shares.close()

  // Without the kept readings the search finds nothing to read: the readings are what keep the summary's numbers.
  const bare = join(home, "bare.db")
  await copyFile(idle.path, bare)
  const editor = new DatabaseSync(bare)
  assert.ok(editor.prepare("SELECT value FROM meta WHERE key = ?").get(COMPACTION_READINGS_KEY), "the readings are kept in the store's meta")
  editor.prepare("DELETE FROM meta WHERE key = ?").run(COMPACTION_READINGS_KEY)
  editor.close()
  await copyFile(idle.path, pristine.replace("pristine", "collected"))
  await copyFile(bare, idle.path)
  assert.notEqual(await read(idle.path), before, "a collected store without its readings reads otherwise")
  await copyFile(pristine.replace("pristine", "collected"), idle.path)

  const older = collectCursorCheckpoints({ stateRoot: sdkRoot, stores, now, dryRun: true, directories: [sweep.directory], stamps: new Map([[sweep.directory, { ...sweep.stamp, rule: undefined }]]) })
  assert.equal(older[0].reason, "dry run", "one an older marking left is looked at again")

  // A dry run counts the same blobs and deletes nothing.
  await copyFile(pristine, idle.path)
  await rm(`${idle.path}-wal`, { force: true })
  await rm(`${idle.path}-shm`, { force: true })
  const dry = collectCursorCheckpoints({ stateRoot: sdkRoot, stores, now, dryRun: true, directories: [sweep.directory] })
  assert.equal(dry[0].reason, "dry run")
  assert.equal(dry[0].deleted + dry[0].stranded, idle.superseded.length + idle.stranded.length, "a dry run counts the superseded roots a collection deletes, and what only they reach")
  assert.ok(dry[0].stranded > 0, "the step messages only superseded roots and turns named among them")
  assert.equal(ids(idle.path).size, ids(pristine).size, "a dry run deletes nothing")

  // An ended Thread's agent goes from the SDK's store once Mako's records hold it: only as it was when they took it.
  const ended = await agentFixture(sdkRoot, index, "66666666-6666-4666-8666-666666666666", { updatedAt: deadRun.toISOString(), steps: 4, writtenAt: deadRun })
  const endedId = "66666666-6666-4666-8666-666666666666"
  const event = index.prepare("INSERT INTO run_events VALUES (?, ?, ?, 'run_status', ?, NULL, NULL, '2026-09-26T00:00:00.000Z')")
  for (let seq = 0; seq < 4000; seq++) event.run(`${endedId}-run-2`, seq, `o${seq}`, JSON.stringify({ padding: "x".repeat(1000) }))
  const reading = readCursorAgent({ stateRoot: sdkRoot, stores, agentId: endedId, now })
  assert.ok(reading && !reading.running && reading.stillMs > STALE_RUN_MS, "it reads as quiet")
  event.run(`${endedId}-run-2`, 4000, "o4000", "{}")
  assert.deepEqual(retireCursorSdkAgent({ stateRoot: sdkRoot, stores, agentId: endedId, stamp: reading.stamp, quietMs: CURSOR_QUIET_MS, now }), { outcome: "kept", reason: "moved" }, "an event written since the records took it keeps it")
  assert.ok(existsSync(ended.path))
  const runningReading = readCursorAgent({ stateRoot: sdkRoot, stores, agentId: "22222222-2222-4222-8222-222222222222", now })
  assert.equal(retireCursorSdkAgent({ stateRoot: sdkRoot, stores, agentId: "22222222-2222-4222-8222-222222222222", stamp: runningReading.stamp, quietMs: CURSOR_QUIET_MS, now }).reason, "running", "a running agent is never removed")
  assert.equal(retireCursorSdkAgent({ stateRoot: sdkRoot, stores, agentId: "33333333-3333-4333-8333-333333333333", stamp: readCursorAgent({ stateRoot: sdkRoot, stores, agentId: "33333333-3333-4333-8333-333333333333", now }).stamp, quietMs: CURSOR_QUIET_MS, now }).reason, "recent", "nor one written in the quiet time")
  const fresh = readCursorAgent({ stateRoot: sdkRoot, stores, agentId: endedId, now })
  const retired = retireCursorSdkAgent({ stateRoot: sdkRoot, stores, agentId: endedId, stamp: fresh.stamp, quietMs: CURSOR_QUIET_MS, now })
  assert.equal(retired.outcome, "removed", "as the records hold it, it goes")
  assert.ok(retired.bytes > 0)
  assert.equal(existsSync(ended.directory), false, "its folder")
  assert.deepEqual([index.prepare("SELECT count(*) AS n FROM agents WHERE agent_id = ?").get(endedId).n, index.prepare("SELECT count(*) AS n FROM runs WHERE agent_id = ?").get(endedId).n, index.prepare("SELECT count(*) AS n FROM run_events WHERE run_id LIKE ?").get(`${endedId}%`).n], [0, 0, 0], "and its rows, its runs' events with them")

  // The index gives the removed events' space back, but not while an agent runs.
  const busy = compactCursorSdkIndex({ stateRoot: sdkRoot, stores, quietMs: 0, now, vacuumMinBytes: 1 })
  assert.equal(busy.reason, "running", "an agent running keeps the index as it is")
  index.prepare("UPDATE runs SET status = 'FINISHED' WHERE status IN ('RUNNING', 'QUEUED')").run()
  const compacted = compactCursorSdkIndex({ stateRoot: sdkRoot, stores, quietMs: 0, now, vacuumMinBytes: 1 })
  assert.equal(compacted.outcome, "vacuumed")
  assert.ok(compacted.fileAfter < compacted.fileBefore / 2, `the index shrank: ${compacted.fileBefore} → ${compacted.fileAfter}`)
  assert.equal(compactCursorSdkIndex({ stateRoot: sdkRoot, stores, quietMs: 0, now, vacuumMinBytes: 1 }).reason, "small", "an index with nothing free isn't rewritten again")
  index.close()
  console.log(`Cursor checkpoints: ${idle.superseded.length} superseded roots and ${idle.stranded.length} blobs only they reached collected, none kept for the compaction search; the store shrank ${sweep.fileBefore} → ${sweep.fileAfter} bytes and reads the same; running, queued and recent agents left alone, a dead run's collected; a crash or a write mid-sweep loses nothing; an ended agent goes only as its records hold it, and the index shrank ${compacted.fileBefore} → ${compacted.fileAfter}`)
} finally {
  await rm(home, { recursive: true, force: true })
}
