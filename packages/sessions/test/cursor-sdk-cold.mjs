import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { SqliteLocalAgentStore } from "@cursor/sdk/sqlite"
import { NativeStores } from "../dist/read-only-sqlite.js"
import { RecordStore } from "../dist/record-store.js"
import { CursorProvider } from "../dist/providers/cursor.js"
import { coolCursorSdkAgent, warmCursorSdkAgent } from "../dist/providers/cursor-sdk-cold.js"
import { cursorSdkStateRoot, cursorSdkIndexPath, cursorSdkStorePath } from "../dist/providers/cursor-sdk-paths.js"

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
    const rootBlobId = await put(Buffer.concat(messages))
    latest = { rootBlobId, schemaVersion: 1 }
    await sdk.runs.create({ run: { agentId: id, runId, turnNumber, status: "finished", createdAt: old, startedAt: old, endedAt: old, updatedAt: old, startCheckpointRef, latestCheckpointRef: latest } })
    for (let seq = 1; seq <= 3; seq++)
      await sdk.runEvents.append({ runId, eventType: "run_stream_event", payload: { type: "sdk_message", message: { type: "assistant", text: "step " + seq } } })
  }
  await sdk.agents.update({ agent: { agentId: id, cwd: home, status: "idle", createdAt: old, updatedAt: old, latestCheckpoint: latest } })
  return latest
}

// Hash every value, including metadata, without printing any of it in a failing assertion.
function snapshot(id) {
  const rows = database(index, (db) => [
    db.prepare("SELECT * FROM agents WHERE agent_id = ?").all(id),
    db.prepare("SELECT * FROM runs WHERE agent_id = ? ORDER BY turn_number").all(id),
    db.prepare("SELECT * FROM run_events WHERE run_id IN (SELECT run_id FROM runs WHERE agent_id = ?) ORDER BY run_id, seq").all(id),
  ])
  const blobs = database(cursorSdkStorePath(stateRoot, id), (db) => {
    rows.push(db.prepare("SELECT * FROM meta ORDER BY key").all())
    return db.prepare("SELECT * FROM blobs ORDER BY id").all().map(({ id, data }) => [id, hash(data)])
  })
  return hash(JSON.stringify([rows, blobs]))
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
    const retireAt = performance.now()
    assert.equal(await provider.retireCold(retire), true)
    const stagedColdMs = performance.now() - retireAt
    noStage()
    assert.equal(existsSync(path), false)
    assert.equal(await provider.warmCold({ ...warm, installed: "1.0.0" }), false)
    assert.equal(await provider.warmCold({ ...warm, current: () => false }), false)
    assert.equal(await provider.warmCold({ ...warm, installed: undefined }), false)
    assert.equal(existsSync(path), false)
    noStage()
    const warmAt = performance.now()
    assert.equal(await provider.warmCold(warm), true)
    const stagedWarmMs = performance.now() - warmAt
    noStage()
    assert.equal(snapshot(agentId), original)
    assert.equal(snapshot(other), sibling)
    assert.equal((await provider.peek(await provider.stat(path)))?.nativeId, agentId)
    quiet()
    console.log({ stagedColdMs, stagedWarmMs })
  } finally {
    await capture.close()
  }
  const original = snapshot(agentId)
  const sibling = snapshot(other)
  const input = { agentId, path, stateRoot, recoveredRoot, stores, records, beforeMs, verify: () => true }
  const cool = (overrides = {}) => coolCursorSdkAgent({ ...input, ...overrides })
  const warm = (overrides = {}) => {
    const stage = mkdtempSync(join(home, "stage-"))
    try {
      const store = cursorSdkStorePath(stage, agentId)
      mkdirSync(dirname(store), { recursive: true })
      copyFileSync(proof, store)
      copyFileSync(recovered, cursorSdkIndexPath(stage))
      return warmCursorSdkAgent({ ...input, recoveredRoot: stage, ...overrides })
    } finally {
      rmSync(stage, { recursive: true, force: true })
    }
  }
  const kept = (overrides = {}) => {
    const outcome = cool(overrides)
    assert.equal(outcome.outcome, "kept")
    assert.equal(snapshot(agentId), original)
    assert.equal(snapshot(other), sibling)
    return outcome.reason
  }
  kept({ verify: () => false })
  let calls = 0
  assert.equal(kept({ verify: () => ++calls === 1 }), "Recovery changed", "the final proof is mandatory")
  assert.equal(calls, 2)
  calls = 0
  assert.equal(kept({ verify: () => ++calls < 3 }), "Recovery changed before commit", "the transaction rolls back after deletion")
  kept({ stores: new NativeStores(true) })
  kept({ path: cursorSdkStorePath(stateRoot, other) })
  kept({ records: { ...records, children: [proof] } })
  kept({ records: { ...records, databases: records.databases.slice(0, 1) } })
  kept({ beforeMs: old })
  kept({ recoveredRoot: stateRoot })
  kept({ recoveredRoot: join(home, "missing") })
  const extra = join(dirname(path), "unexpected")
  writeFileSync(extra, "unmanaged")
  kept()
  rmSync(extra)
  linkSync(path, join(home, "alias"))
  kept()
  rmSync(join(home, "alias"))
  utimesSync(path, new Date(), new Date())
  assert.equal(kept(), "Missing or recent store")
  quiet()
  for (const file of [index, path]) {
    database(file, (db) => {
      db.exec("BEGIN IMMEDIATE")
      try {
        assert.equal(cool().outcome, "kept", "the SDK owns the write lock")
      } finally {
        db.exec("ROLLBACK")
      }
    })
    assert.equal(snapshot(agentId), original)
  }
  // Swap in a broken recovery and put its unmodified database back after each check.
  const change = (file, sql, reason) => {
    const originalFile = file === recovered ? join(home, "save-index") : join(home, "save-store")
    renameSync(file, originalFile)
    try {
      database(originalFile, (db) => db.prepare("VACUUM INTO ?").run(file))
      database(file, (db) => db.exec(sql))
      assert.equal(kept(), reason)
    } finally {
      rmSync(file)
      renameSync(originalFile, file)
    }
  }
  change(recovered, "DELETE FROM run_events WHERE seq = 2", "Incomplete run events")
  change(recovered, "UPDATE run_events SET payload_json = '{}' WHERE seq = 2", "The recovered rows differ")
  change(recovered, "UPDATE run_events SET payload_ref = 'outside'", "Incomplete run events")
  change(recovered, "UPDATE run_events SET created_at = '2025-01-06T00:00:00.000Z' WHERE seq = 2", "Recent or undated activity")
  change(recovered, `UPDATE run_events SET payload_json = '{"message":{"name":"task"}}'`, "Referenced child")
  change(recovered, "UPDATE runs SET status = 'QUEUED' WHERE turn_number = 1", "Incomplete or active runs")
  change(recovered, "UPDATE agents SET active_run_id = 'held'", "Missing or active agent")
  change(recovered, `UPDATE agents SET metadata_json = '{"makoImport":{}}'`, "Imported or related agent")
  change(recovered, "UPDATE runs SET start_checkpoint_ref_json = NULL WHERE turn_number = 2", "Broken checkpoint chain")
  change(proof, "DELETE FROM blobs WHERE substr(data, 1, 1) = x'7B'", "Missing or unreadable checkpoint")
  change(proof, "UPDATE blobs SET data = x'7b7d' WHERE substr(data, 1, 1) = x'7B'", "Corrupt checkpoint bytes")
  change(proof, "DROP TABLE meta", "Unrecognized SDK schema")
  change(proof, "CREATE TABLE other (id TEXT)", "Unrecognized SDK schema")
  database(index, (db) => db.exec("CREATE TRIGGER related AFTER DELETE ON agents BEGIN DELETE FROM runs; END"))
  assert.equal(kept(), "Unrecognized SDK schema")
  database(index, (db) => db.exec("DROP TRIGGER related"))

  // The SDK cannot discover the agent before the index transaction commits. Either interrupted direction
  // can leave this exact state. A different store at its path must never be overwritten or adopted.
  database(index, (db) => {
    db.prepare("DELETE FROM run_events WHERE run_id IN (SELECT run_id FROM runs WHERE agent_id = ?)").run(agentId)
    db.prepare("DELETE FROM runs WHERE agent_id = ?").run(agentId)
    db.prepare("DELETE FROM agents WHERE agent_id = ?").run(agentId)
  })
  database(path, (db) => db.exec("INSERT INTO blobs VALUES ('unseen', x'01')"))
  assert.equal(warm().outcome, "kept")
  database(path, (db) => assert.equal(db.prepare("DELETE FROM blobs WHERE id = 'unseen'").run().changes, 1))
  assert.deepEqual(warm(), { outcome: "restored", bytes: 0 })
  assert.equal(snapshot(agentId), original)
  quiet()

  const nativeBytes = statSync(path).size
  const started = performance.now()
  const removed = cool()
  const coldMs = performance.now() - started
  assert.deepEqual(removed, { outcome: "removed", bytes: nativeBytes })
  assert.equal(existsSync(path), false)
  assert.equal(snapshot(other), sibling)
  database(index, (db) => {
    for (const table of ["agents", "runs", "run_events"])
      assert.equal(db.prepare("SELECT count(*) AS n FROM " + table).get().n, { agents: 1, runs: 2, run_events: 6 }[table])
  })
  assert.equal(cool().outcome, "kept")
  assert.equal(warm({ verify: () => false }).outcome, "kept")
  assert.equal(existsSync(path), false)
  database(index, (db) => db.prepare("INSERT INTO run_events (run_id, seq, offset, event_type, payload_json, created_at) VALUES (?, 99, '99', 'unexpected', '{}', ?)").run(agentId + "-1", new Date(old).toISOString()))
  assert.equal(warm().outcome, "kept", "an orphan event also blocks the restore")
  assert.equal(existsSync(path), false)
  database(index, (db) => db.prepare("DELETE FROM run_events WHERE run_id = ? AND seq = 99").run(agentId + "-1"))
  // A failure after publishing the checkpoint file but before committing the index is uncertain.
  calls = 0
  assert.throws(() => warm({ verify: () => ++calls < 3 }), /interrupted/)
  assert.equal(existsSync(path), true)
  database(index, (db) => assert.equal(db.prepare("SELECT 1 FROM agents WHERE agent_id = ?").get(agentId), undefined))
  assert.deepEqual(warm(), { outcome: "restored", bytes: 0 })
  assert.equal(snapshot(agentId), original)
  quiet()
  assert.equal(cool().outcome, "removed")
  const restoreAt = performance.now()
  const restored = warm()
  const warmMs = performance.now() - restoreAt
  assert.equal(restored.outcome, "restored", JSON.stringify(restored))
  assert.equal(snapshot(agentId), original)
  assert.equal(snapshot(other), sibling)
  assert.equal(warm().outcome, "present")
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
