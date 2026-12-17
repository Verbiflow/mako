import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs"
import { copyFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { SqliteLocalAgentStore } from "@cursor/sdk/sqlite"
import { NativeStores } from "../dist/read-only-sqlite.js"
import { RecordStore } from "../dist/record-store.js"
import { CursorProvider } from "../dist/providers/cursor.js"
import { coolCursorSdkAgent, warmCursorSdkAgent } from "../dist/providers/cursor-sdk-cold.js"
import { cursorSdkStateRoot, cursorSdkIndexPath, cursorSdkStorePath } from "../dist/providers/cursor-sdk-paths.js"

// Run with --large to exercise both directions over 4,096 checkpoints and 4,096 events.
const large = process.argv.includes("--large")
const home = mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "cursor-cold-"))
const stateRoot = cursorSdkStateRoot(join(home, ".mako"))
const recoveredRoot = cursorSdkStateRoot(join(home, "recovered"))
const stores = new NativeStores(false)
const agentId = "96663554-dd44-4881-8877-e01db08cbae7"
const other = "3e728225-644b-4d62-88c1-ba3bd35f89a4"
const path = cursorSdkStorePath(stateRoot, agentId)
const index = cursorSdkIndexPath(stateRoot)
const proof = cursorSdkStorePath(recoveredRoot, agentId)
const recovered = cursorSdkIndexPath(recoveredRoot)
const old = Date.parse("2025-01-05T00:00:00.000Z")
const beforeMs = old + 86_400_000
const quiet = () => utimesSync(path, old / 1000, old / 1000)
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex")
const field = (id) => Buffer.concat([Buffer.from([10, 32]), Buffer.from(id, "hex")])

function database(file, read) {
  assert.ok(existsSync(file))
  const db = new DatabaseSync(file)
  try {
    return read(db)
  } finally {
    db.close()
  }
}

// The SDK itself creates the schema, meta, checkpoints, runs and events. No agent process or service is involved.
async function seed(sdk, id, size) {
  const put = async (data) => {
    const blobId = hash(data)
    await sdk.checkpoints.create({ agentId: id, blobId, data })
    return blobId
  }
  const messages = []
  let latest
  await sdk.agents.create({ agent: { agentId: id, cwd: home, status: "idle", createdAt: old, updatedAt: old } })
  for (let turnNumber = 1; turnNumber <= 2; turnNumber++) {
    const runId = id + "-" + turnNumber
    const startCheckpointRef = latest
    const prompt = await put(Buffer.from(JSON.stringify({ role: "user", content: "question " + turnNumber })))
    const answer = await put(Buffer.from(JSON.stringify({ role: "assistant", content: [{ type: "text", text: "answer " + "a".repeat(size) + turnNumber }] })))
    messages.push(field(prompt), field(answer))
    if (large && id === agentId) {
      for (let i = 0; i < 2048; ++i) {
        const text = turnNumber + "-" + i + "x".repeat(40 * 1024)
        messages.push(field(await put(Buffer.from(JSON.stringify({ role: "assistant", content: text })))))
      }
    }
    const rootBlobId = await put(Buffer.concat(messages))
    latest = { rootBlobId, schemaVersion: 1 }
    await sdk.runs.create({ run: { agentId: id, runId, turnNumber, status: "finished", createdAt: old, startedAt: old, endedAt: old, updatedAt: old, startCheckpointRef, latestCheckpointRef: latest } })
    const events = large && id === agentId ? 2048 : 3
    const payload = events > 3 ? "A generated line of a tool result.\n".repeat(1024) : ""
    for (let seq = 1; seq <= events; seq++)
      await sdk.runEvents.append({ runId, eventType: "run_stream_event", payload: { type: "sdk_message", message: { type: "assistant", text: "step " + seq + payload } } })
  }
  await sdk.agents.update({ agent: { agentId: id, cwd: home, status: "idle", createdAt: old, updatedAt: old, latestCheckpoint: latest } })
  return latest
}

// Hash every value, including metadata, without printing any of it in a failing assertion.
function snapshot(id) {
  const digest = createHash("sha256")
  database(index, db => {
    for (const query of [
      "SELECT * FROM agents WHERE agent_id = ?",
      "SELECT * FROM runs WHERE agent_id = ? ORDER BY turn_number",
      "SELECT * FROM run_events WHERE run_id IN (SELECT run_id FROM runs WHERE agent_id = ?) ORDER BY run_id, seq",
    ]) for (const row of db.prepare(query).iterate(id)) digest.update(JSON.stringify(row))
  })
  database(cursorSdkStorePath(stateRoot, id), db => {
    for (const row of db.prepare("SELECT * FROM meta ORDER BY key").iterate()) digest.update(JSON.stringify(row))
    for (const { id, data } of db.prepare("SELECT * FROM blobs ORDER BY id").iterate()) digest.update(id).update(hash(data))
  })
  return digest.digest("hex")
}

async function measure(label, run) {
  const start = performance.now()
  const initial = process.memoryUsage.rss()
  let peak = initial
  let last = start
  let pause = 0
  let beats = 0
  const tick = () => {
    const now = performance.now()
    peak = Math.max(peak, process.memoryUsage.rss())
    pause = Math.max(pause, now - last)
    last = now
    beats++
  }
  const timer = setInterval(tick, 5)
  try {
    const value = await run()
    tick()
    console.log({ label, elapsedMs: Math.round(last - start), longestIntervalMs: Math.round(pause), peakMiB: Math.round(peak / 2 ** 20), growthMiB: Math.round((peak - initial) / 2 ** 20), beats })
    if (large) assert.ok(beats > 2, "the daemon can answer while the comparison runs")
    return value
  } finally {
    clearInterval(timer)
  }
}

async function exercise() {
  const sdk = await SqliteLocalAgentStore.open({ workspaceRef: home, stateRoot })
  let latest
  try {
    latest = await seed(sdk, agentId, 4 * 1024 * 1024)
    await seed(sdk, other, 10)
  } finally {
    await sdk.dispose()
  }
  database(index, (db) => db.prepare("UPDATE run_events SET created_at = ?").run(new Date(old).toISOString()))
  // SqliteLocalAgentStore sets the store creation time from its wall clock.
  database(path, (db) => {
    const meta = JSON.parse(Buffer.from(db.prepare("SELECT value FROM meta WHERE key = '0'").get().value, "hex").toString())
    db.prepare("UPDATE meta SET value = ? WHERE key = '0'").run(Buffer.from(JSON.stringify({ ...meta, createdAt: old })).toString("hex"))
  })
  quiet()
  const provider = new CursorProvider(stores, home)
  const records = await provider.records(path)
  assert.equal(records.databases.length, 2)
  const capture = new RecordStore(join(home, "records"), new NativeStores(true, join(home, "records", "restored")))
  try {
    const session = { harness: "cursor", nativeId: agentId }
    const fingerprint = "fixture"
    await capture.capture({ ...session, path, home, records, observed: "1.6.0", stamp: fingerprint })
    const restored = await capture.restore({ ...session, home: dirname(recoveredRoot), stores: new NativeStores(true, recoveredRoot), roots: [{ name: "cursor-sdk", path: recoveredRoot }] })
    assert.equal(restored.written, true)
    assert.equal(restored.diverged.length, 0)
    const original = snapshot(agentId)
    const sibling = snapshot(other)
    const source = { ...session, store: capture, installed: "1.6.0", current: () => true }
    const ref = await provider.peek(await provider.stat(path))
    assert.equal(ref?.nativeId, agentId)
    const retire = { ...source, refs: [ref], beforeMs, capture: capture.captureHead("cursor", agentId).capture, fingerprint }
    const warm = { ...source, path }
    const noStage = () => assert.ok(!readdirSync(capture.folder).some((name) => name.startsWith(".cursor-recovery-")))
    for (const override of [
      { refs: [ref, ref] }, { refs: [{ ...ref, locked: true }] }, { refs: [{ ...ref, childOf: { nativeId: other } }] },
      { current: () => false }, { installed: undefined }, { fingerprint: "changed" }, { capture: 0 }, { installed: "1.0.0" },
    ]) assert.equal(await provider.retireCold({ ...retire, ...override }), false)
    noStage()
    const retiring = measure("retire with staging", () => provider.retireCold(retire))
    // Another request must wait for cleanup, then get its own live check before it can stage.
    const queued = provider.warmCold({ ...warm, current: () => {
      noStage()
      assert.equal(existsSync(path), false)
      return false
    } })
    assert.deepEqual(await Promise.all([retiring, queued]), [true, false])
    noStage()
    assert.equal(existsSync(path), false)
    assert.equal(await provider.warmCold({ ...warm, installed: "1.0.0" }), false)
    assert.equal(await provider.warmCold({ ...warm, current: () => false }), false)
    assert.equal(await provider.warmCold({ ...warm, installed: undefined }), false)
    assert.equal(existsSync(path), false)
    noStage()
    assert.equal(await measure("warm with staging", () => provider.warmCold(warm)), true)
    noStage()
    assert.equal(snapshot(agentId), original)
    assert.equal(snapshot(other), sibling)
    assert.equal((await provider.peek(await provider.stat(path)))?.nativeId, agentId)
    quiet()
  } finally {
    await capture.close()
  }
  const original = snapshot(agentId)
  const sibling = snapshot(other)
  const input = { agentId, path, stateRoot, recoveredRoot, stores, records: async () => records, beforeMs, verify: () => true }
  const cool = (overrides = {}) => coolCursorSdkAgent({ ...input, ...overrides })
  const warm = async (overrides = {}) => {
    const stage = mkdtempSync(join(home, "stage-"))
    try {
      const store = cursorSdkStorePath(stage, agentId)
      mkdirSync(dirname(store), { recursive: true })
      await copyFile(proof, store)
      await copyFile(recovered, cursorSdkIndexPath(stage))
      return await warmCursorSdkAgent({ ...input, recoveredRoot: stage, ...overrides })
    } finally {
      rmSync(stage, { recursive: true, force: true })
    }
  }
  if (large) {
    const nativeBytes = statSync(path).size
    assert.ok(nativeBytes > 160 * 1024 * 1024)
    const eventBytes = database(index, db => db.prepare("SELECT sum(length(payload_json)) AS bytes FROM run_events WHERE run_id IN (SELECT run_id FROM runs WHERE agent_id = ?)").get(agentId).bytes)
    assert.ok(eventBytes >= 128 * 1024 * 1024)
    console.log({ nativeBytes, eventBytes, indexBytes: statSync(index).size })
    // Withdraw during the streamed write, then inspect both the lock and the view
    // another SDK connection sees at the final guard, before the transaction rolls back.
    const revoke = async (run, expected) => {
      let checks = 0
      let current = true
      let locked = false
      let visible
      const result = await run({ ...input, verify() {
        if (++checks === 2) setImmediate(() => { current = false })
        if (checks === 3) database(index, db => {
          visible = db.prepare("SELECT count(*) AS n FROM run_events WHERE run_id IN (SELECT run_id FROM runs WHERE agent_id = ?)").get(agentId).n
          try { db.exec("BEGIN IMMEDIATE") } catch (error) { locked = error.errcode === 5 }
        })
        return current
      } })
      assert.equal(result.outcome, "kept")
      assert.equal(checks, 3)
      assert.ok(locked)
      assert.equal(visible, expected)
      assert.equal(snapshot(other), sibling)
    }
    await revoke(coolCursorSdkAgent, 4096)
    assert.equal(snapshot(agentId), original)
    assert.deepEqual(await measure("retire", cool), { outcome: "removed", bytes: nativeBytes })
    assert.equal(existsSync(path), false)
    assert.equal(snapshot(other), sibling)
    await revoke(warmCursorSdkAgent, 0)
    assert.equal(existsSync(path), false)
    assert.equal((await measure("warm", () => warmCursorSdkAgent(input))).outcome, "restored")
    rmSync(recoveredRoot, { recursive: true })
    assert.equal(snapshot(agentId), original)
    assert.equal(snapshot(other), sibling)
    const reopened = await SqliteLocalAgentStore.open({ workspaceRef: home, stateRoot })
    try {
      assert.deepEqual((await reopened.agents.get({ agentId })).latestCheckpoint, latest)
      assert.equal(hash(await reopened.checkpoints.get({ agentId, blobId: latest.rootBlobId })), latest.rootBlobId)
    } finally {
      await reopened.dispose()
    }
    return
  }
  const kept = async (overrides = {}) => {
    const outcome = await cool(overrides)
    assert.equal(outcome.outcome, "kept")
    assert.equal(snapshot(agentId), original)
    assert.equal(snapshot(other), sibling)
    return outcome.reason
  }
  await kept({ verify: () => false })
  // Interrupt the actual worker with both snapshots open. Its exit cannot count as
  // success and all its locks must be gone before another attempt can start.
  let comparing
  process.once("worker", worker => { comparing = worker })
  let stopped = false
  await kept({ records: async () => {
    await comparing.terminate()
    stopped = true
    return records
  } })
  assert.ok(stopped)
  let calls = 0
  assert.equal(await kept({ verify: () => ++calls === 1 }), "Recovery changed", "the final proof is mandatory")
  assert.equal(calls, 2)
  calls = 0
  assert.equal(await kept({ verify: () => ++calls < 3 }), "Recovery changed before commit", "the transaction rolls back after deletion")
  await kept({ stores: new NativeStores(true) })
  await kept({ path: cursorSdkStorePath(stateRoot, other) })
  await kept({ records: async () => ({ ...records, children: [proof] }) })
  await kept({ records: async () => ({ ...records, databases: records.databases.slice(0, 1) }) })
  await kept({ beforeMs: old })
  await kept({ recoveredRoot: stateRoot })
  await kept({ recoveredRoot: join(home, "missing") })
  const extra = join(dirname(path), "unexpected")
  writeFileSync(extra, "unmanaged")
  await kept()
  rmSync(extra)
  linkSync(path, join(home, "alias"))
  await kept()
  rmSync(join(home, "alias"))
  utimesSync(path, new Date(), new Date())
  assert.equal(await kept(), "Missing or recent store")
  quiet()
  for (const file of [index, path]) {
    const db = new DatabaseSync(file)
    try {
      db.exec("BEGIN IMMEDIATE")
      assert.equal((await cool()).outcome, "kept", "the SDK owns the write lock")
    } finally {
      db.close()
    }
    assert.equal(snapshot(agentId), original)
  }
  // A read that is still open when SQLite promotes the checkpoint snapshot must block removal.
  const reader = new DatabaseSync(path, { readOnly: true })
  try {
    reader.exec("BEGIN; SELECT key FROM meta")
    assert.equal((await cool()).outcome, "kept")
  } finally {
    reader.close()
  }
  database(path, db => db.exec("PRAGMA journal_mode = WAL"))
  quiet()
  // The writer commits while the worker is comparing. Restoring the same values does not
  // authorize retirement of a different snapshot, even if the worker saw those exact values.
  for (const [file, sql] of [
    [index, "UPDATE agents SET status = 'RUNNING'; UPDATE agents SET status = 'IDLE'"],
    [path, "INSERT INTO blobs VALUES ('racing', x'01'); DELETE FROM blobs WHERE id = 'racing'"],
  ]) {
    const pending = cool()
    database(file, (db) => db.exec(sql))
    assert.equal((await pending).outcome, "kept")
    assert.equal(snapshot(agentId), original)
    assert.equal(snapshot(other), sibling)
    quiet()
  }
  let valid = true
  const pending = cool({ verify: () => valid })
  await new Promise(resolve => setImmediate(resolve))
  valid = false
  assert.equal((await pending).outcome, "kept")
  assert.equal(snapshot(agentId), original)
  const checking = cool()
  writeFileSync(recovered + "-journal", "open")
  try {
    assert.equal((await checking).outcome, "kept")
    assert.equal(snapshot(agentId), original)
  } finally {
    rmSync(recovered + "-journal")
  }
  // Swap in a broken recovery and put its unmodified database back after each check.
  const change = async (file, sql, reason) => {
    const originalFile = file === recovered ? join(home, "save-index") : join(home, "save-store")
    renameSync(file, originalFile)
    try {
      database(originalFile, (db) => db.prepare("VACUUM INTO ?").run(file))
      database(file, (db) => db.exec(sql))
      assert.equal(await kept(), reason)
    } finally {
      rmSync(file)
      renameSync(originalFile, file)
    }
  }
  await change(recovered, "DELETE FROM run_events WHERE seq = 2", "Incomplete run events")
  await change(recovered, "UPDATE run_events SET payload_json = '{}' WHERE seq = 2", "The recovered rows differ")
  await change(recovered, "UPDATE run_events SET payload_ref = 'outside'", "Incomplete run events")
  await change(recovered, "UPDATE run_events SET created_at = '2025-01-06T00:00:00.000Z' WHERE seq = 2", "Recent or undated activity")
  await change(recovered, `UPDATE run_events SET payload_json = '{"message":{"name":"task"}}'`, "Referenced child")
  await change(recovered, "UPDATE runs SET status = 'QUEUED' WHERE turn_number = 1", "Incomplete or active runs")
  await change(recovered, "UPDATE agents SET active_run_id = 'held'", "Missing or active agent")
  await change(recovered, `UPDATE agents SET metadata_json = '{"makoImport":{}}'`, "Imported or related agent")
  await change(recovered, "UPDATE runs SET start_checkpoint_ref_json = NULL WHERE turn_number = 2", "Broken checkpoint chain")
  await change(proof, "DELETE FROM blobs WHERE substr(data, 1, 1) = x'7B'", "Missing or unreadable checkpoint")
  await change(proof, "UPDATE blobs SET data = x'7b7d' WHERE substr(data, 1, 1) = x'7B'", "Corrupt checkpoint bytes")
  await change(proof, "DROP TABLE meta", "Unrecognized SDK schema")
  await change(proof, "CREATE TABLE other (id TEXT)", "Unrecognized SDK schema")
  database(index, (db) => db.exec("CREATE TRIGGER related AFTER DELETE ON agents BEGIN DELETE FROM runs; END"))
  assert.equal(await kept(), "Unrecognized SDK schema")
  database(index, (db) => db.exec("DROP TRIGGER related"))

  // The SDK cannot discover the agent before the index transaction commits. Either interrupted direction
  // can leave this exact state. A different store at its path must never be overwritten or adopted.
  database(index, (db) => {
    db.prepare("DELETE FROM run_events WHERE run_id IN (SELECT run_id FROM runs WHERE agent_id = ?)").run(agentId)
    db.prepare("DELETE FROM runs WHERE agent_id = ?").run(agentId)
    db.prepare("DELETE FROM agents WHERE agent_id = ?").run(agentId)
  })
  database(path, (db) => db.exec("INSERT INTO blobs VALUES ('unseen', x'01')"))
  assert.equal((await warm()).outcome, "kept")
  database(path, (db) => assert.equal(db.prepare("DELETE FROM blobs WHERE id = 'unseen'").run().changes, 1))
  assert.deepEqual(await warm(), { outcome: "restored", bytes: 0 })
  assert.equal(snapshot(agentId), original)
  quiet()

  // Lose permission while the durable index commit finishes. No checkpoint
  // may be unlinked, and a fresh warm must repair the unlisted store.
  calls = 0
  await assert.rejects(() => cool({ verify: () => ++calls < 4 }), /interrupted/)
  assert.equal(existsSync(path), true)
  database(index, db => assert.equal(db.prepare("SELECT 1 FROM agents WHERE agent_id = ?").get(agentId), undefined))
  assert.deepEqual(await warm(), { outcome: "restored", bytes: 0 })
  assert.equal(snapshot(agentId), original)
  quiet()
  const nativeBytes = statSync(path).size
  const started = performance.now()
  const removed = await cool()
  const coldMs = performance.now() - started
  assert.deepEqual(removed, { outcome: "removed", bytes: nativeBytes })
  assert.equal(existsSync(path), false)
  assert.equal(snapshot(other), sibling)
  database(index, (db) => {
    for (const table of ["agents", "runs", "run_events"])
      assert.equal(db.prepare("SELECT count(*) AS n FROM " + table).get().n, { agents: 1, runs: 2, run_events: 6 }[table])
  })
  assert.equal((await cool()).outcome, "kept")
  assert.equal((await warm({ verify: () => false })).outcome, "kept")
  assert.equal(existsSync(path), false)
  database(index, (db) => db.prepare("INSERT INTO run_events (run_id, seq, offset, event_type, payload_json, created_at) VALUES (?, 99, '99', 'unexpected', '{}', ?)").run(agentId + "-1", new Date(old).toISOString()))
  assert.equal((await warm()).outcome, "kept", "an orphan event also blocks the restore")
  assert.equal(existsSync(path), false)
  database(index, (db) => db.prepare("DELETE FROM run_events WHERE run_id = ? AND seq = 99").run(agentId + "-1"))
  // A failure after publishing the checkpoint file but before committing the index is uncertain.
  calls = 0
  await assert.rejects(() => warm({ verify: () => ++calls < 4 }), /interrupted/)
  assert.equal(existsSync(path), true)
  database(index, (db) => assert.equal(db.prepare("SELECT 1 FROM agents WHERE agent_id = ?").get(agentId), undefined))
  assert.deepEqual(await warm(), { outcome: "restored", bytes: 0 })
  assert.equal(snapshot(agentId), original)
  quiet()
  assert.equal((await cool()).outcome, "removed")
  const restoreAt = performance.now()
  const restored = await warm()
  const warmMs = performance.now() - restoreAt
  assert.equal(restored.outcome, "restored", JSON.stringify(restored))
  assert.equal(snapshot(agentId), original)
  assert.equal(snapshot(other), sibling)
  assert.equal((await warm()).outcome, "present")
  const reopened = await SqliteLocalAgentStore.open({ workspaceRef: home, stateRoot })
  try {
    const agent = await reopened.agents.get({ agentId })
    assert.deepEqual(agent.latestCheckpoint, latest)
    const bytes = await reopened.checkpoints.get({ agentId, blobId: latest.rootBlobId })
    assert.equal(hash(bytes), latest.rootBlobId)
    const runs = await reopened.runs.list({ filter: { agentIds: [agentId] } })
    assert.equal(runs.items.length, 2)
    for (const run of runs.items) assert.equal((await reopened.runEvents.list({ runId: run.runId })).items.length, 3)
  } finally {
    await reopened.dispose()
  }
  console.log({ nativeBytes, coldMs, warmMs, peakKiB: process.resourceUsage().maxRSS })
}

try {
  await exercise()
} finally {
  rmSync(home, { recursive: true, force: true })
}
