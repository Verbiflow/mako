import assert from "node:assert/strict"
import { mkdir, writeFile, unlink } from "node:fs/promises"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

import { SessionCatalog } from "../dist/catalog.js"
import { CATALOG_CACHE_VERSION } from "../dist/catalog-cache.js"
import { DevinCliProvider } from "../dist/providers/devin-cli.js"
import { DevinChildLinks } from "../dist/providers/devin-cli-children.js"
import { proposedPlan } from "../dist/entries.js"
import { keepCopies } from "./fixtures/archive-copies.mjs"
import { NativeStores } from "../dist/read-only-sqlite.js"

const nativeStores = new NativeStores(false)

const home = mkdtempSync(join(tmpdir(), "mako-devin-cli-"))
const dir = join(home, ".local", "share", "devin", "cli")
await mkdir(dir, { recursive: true })
const database = new DatabaseSync(join(dir, "sessions.db"))

database.exec(`
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    hidden INTEGER NOT NULL,
    last_activity_at INTEGER NOT NULL,
    working_directory TEXT NOT NULL,
    model TEXT NOT NULL,
    title TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    main_chain_id INTEGER
  );
  CREATE TABLE message_nodes (
    row_id INTEGER PRIMARY KEY,
    session_id TEXT NOT NULL,
    node_id INTEGER NOT NULL,
    parent_node_id INTEGER,
    chat_message TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
`)

database
  .prepare(
    "INSERT INTO sessions (id, hidden, last_activity_at, working_directory, model, title, created_at, main_chain_id) VALUES (?, 0, ?, ?, ?, ?, ?, ?)"
  )
  .run("session-1", 2, "/work", "gpt-5-6-sol-high-priority", "Live session", 1, 2)
const insert = database.prepare(
  "INSERT INTO message_nodes (row_id, session_id, node_id, parent_node_id, chat_message, created_at) VALUES (?, ?, ?, ?, ?, ?)"
)
insert.run(1, "session-1", 1, null, JSON.stringify({ role: "user", content: "hello" }), 1)
insert.run(
  2,
  "session-1",
  2,
  1,
  JSON.stringify({
    role: "assistant",
    thinking: { text: "checking" },
    content: "",
    tool_calls: [
      {
        id: "tool-1",
        function: { name: "shell", arguments: { command: "pwd" } },
      },
    ],
  }),
  2
)
insert.run(
  6,
  "session-1",
  100,
  null,
  JSON.stringify({ role: "user", content: "internal subagent prompt" }),
  2
)
database.exec("ALTER TABLE message_nodes ADD COLUMN metadata TEXT")
database
  .prepare("UPDATE message_nodes SET metadata = ? WHERE row_id = ?")
  .run(
    JSON.stringify({
      metrics: {
        input_tokens: 120,
        output_tokens: 30,
        cache_read_tokens: 40,
        cache_creation_tokens: 10,
      },
    }),
    2
  )

database.close()

try {
  const locks = join(dir, "session_locks")
  await mkdir(locks)
  await writeFile(join(locks, "session-1.lock"), String(process.pid))
  // Native lock files outlive sessions; unrelated locks must not affect results.
  for (let batch = 0; batch < 20; batch++) await Promise.all(Array.from({ length: 50 }, (_, i) => writeFile(join(locks, `retired-${batch}-${i}.lock`), String(process.pid))))
  const provider = new DevinCliProvider(nativeStores, home)
  const [file] = await provider.discover()
  assert.ok(file)
  assert.equal(file.bytes, 2)
  assert.equal(file.locked, true)

  const imageDb = new DatabaseSync(join(dir, "sessions.db"))
  imageDb.prepare("INSERT INTO sessions (id, hidden, last_activity_at, working_directory, model, title, created_at, main_chain_id) VALUES (?, 0, ?, ?, ?, ?, ?, ?)")
    .run("native-images", 1, "/work", "swe", 'functions.js:0{"code":"internal"}', 1, 0)
  imageDb.prepare("INSERT INTO message_nodes (row_id, session_id, node_id, parent_node_id, chat_message, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(700, "native-images", 0, null, JSON.stringify({role: "user", content: "[Image 1: /staged/sample.png]\n\n<mako-local-control>\nPrivate setup metadata\n</mako-local-control>\n\n[Attachment 28] [Attachment 29]\nInspect supplied files", images: [{source_path: "/staged/sample.png", mime_type: "image/png", base64_data: "retained-native-bytes"}, {source_path: "/staged/extra.webp", mime_type: "image/webp", base64_data: "extra-bytes"}]}), 1)
  imageDb.close()
  const restoredImages = await provider.read(join(dir, "sessions.db") + "#native-images")
  assert.equal(restoredImages.ref.title, "Inspect supplied files")
  assert.equal(restoredImages.entries[0].text.includes("Private setup metadata"), false)
  assert.deepEqual(restoredImages.entries[0].attachments.map(a => [a.name, a.source.kind]), [["sample.png", "inline"], ["extra.webp", "inline"]], "native bytes replace the referenced image once and retain unreferenced stored images")
  assert.equal(restoredImages.entries[0].attachments[0].source.data, "retained-native-bytes")
  // Keep subsequent catalog assertions scoped to their original fixture.
  const removeImageFixture = new DatabaseSync(join(dir, "sessions.db"))
  removeImageFixture.prepare("DELETE FROM message_nodes WHERE session_id = ?").run("native-images")
  removeImageFixture.prepare("DELETE FROM sessions WHERE id = ?").run("native-images")
  removeImageFixture.close()
  // Each file a prompt linked to (ACP `resource_link`), which Devin keeps as `[name](file://path)` straight after the
  // words, is an attachment again; a link the person typed, apart from the words before it, stays in the words.
  const filesDb = new DatabaseSync(join(dir, "sessions.db"))
  filesDb.prepare("INSERT INTO sessions (id, hidden, last_activity_at, working_directory, model, title, created_at, main_chain_id) VALUES (?, 0, ?, ?, ?, ?, ?, ?)")
    .run("native-files", 1, "/work", "swe", "", 1, 1)
  filesDb.prepare("INSERT INTO message_nodes (row_id, session_id, node_id, parent_node_id, chat_message, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(710, "native-files", 0, null, JSON.stringify({role: "user", content: "Summarize these.[notes.txt](file:///kept/1-notes.txt)[report (1).pdf](file:///kept/2-report%20(1).pdf)"}), 1)
  filesDb.prepare("INSERT INTO message_nodes (row_id, session_id, node_id, parent_node_id, chat_message, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(711, "native-files", 1, 0, JSON.stringify({role: "user", content: "Compare with [old notes](file:///work/old.txt)"}), 2)
  filesDb.close()
  const restoredFiles = await provider.read(join(dir, "sessions.db") + "#native-files")
  assert.equal(restoredFiles.ref.title, "Summarize these.")
  const [linked, typed] = restoredFiles.entries.filter((entry) => entry.type === "user")
  assert.equal(linked.text, "Summarize these.")
  assert.deepEqual(linked.attachments.map((a) => [a.name, a.source.path]), [["notes.txt", "/kept/1-notes.txt"], ["report (1).pdf", "/kept/2-report (1).pdf"]], "each linked file is an attachment, named as it was sent")
  assert.equal(typed.text, "Compare with [old notes](file:///work/old.txt)", "a link the person typed stays theirs")
  assert.ok(!typed.attachments?.length)
  const removeFilesFixture = new DatabaseSync(join(dir, "sessions.db"))
  removeFilesFixture.prepare("DELETE FROM message_nodes WHERE session_id = ?").run("native-files")
  removeFilesFixture.prepare("DELETE FROM sessions WHERE id = ?").run("native-files")
  removeFilesFixture.close()

  const opened = await provider.read(file.path)
  assert.ok(opened)
  assert.equal(opened.ref.model, "gpt-5-6-sol-high-priority")
  assert.equal(opened.ref.locked, true)
  assert.deepEqual(opened.entries.map((entry) => entry.type), ["user", "thinking", "tool"])
  assert.deepEqual(opened.entries.at(-1).usage, {
    input: 120,
    output: 30,
    cacheRead: 40,
    cacheWrite: 10,
  })
  const firstTool = opened.entries.find((entry) => entry.type === "tool")
  assert.equal(firstTool?.name, "shell")
  assert.equal(firstTool?.output, undefined)

  await writeFile(join(locks, "session-1.lock"), "99999999")
  const [unlocked] = await provider.discover()
  assert.equal(unlocked.locked, false)
  await unlink(join(locks, "session-1.lock"))
  assert.equal((await provider.read(file.path)).ref.locked, false, "single-session read sees lock removal")
  await writeFile(join(locks, "session-1.lock"), String(process.pid))
  assert.equal((await provider.discover())[0].locked, true, "new lock is not hidden by cached discovery")
  await writeFile(join(locks, "session-1.lock"), "99999999")

  const follower = provider.createFollower(file.path, file.bytes)
  const writable = new DatabaseSync(join(dir, "sessions.db"))
  writable
    .prepare("INSERT INTO message_nodes (row_id, session_id, node_id, parent_node_id, chat_message, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(
      3,
      "session-1",
      3,
      2,
      JSON.stringify({ role: "tool", tool_call_id: "tool-1", content: "/work" }),
      3
    )
  writable
    .prepare("UPDATE sessions SET last_activity_at = ?, main_chain_id = ? WHERE id = ?")
    .run(3, 3, "session-1")
  writable.close()

  const completed = await follower.next()
  assert.equal(completed.replace, true)
  assert.equal(completed.replaceFrom, 2, "the result redraws its call alone")
  const completedTool = completed.entries.find((entry) => entry.type === "tool")
  assert.equal(completedTool?.output, "/work")

  const continued = new DatabaseSync(join(dir, "sessions.db"))
  continued
    .prepare("INSERT INTO message_nodes (row_id, session_id, node_id, parent_node_id, chat_message, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(4, "session-1", 4, 3, JSON.stringify({ role: "user", content: "continue" }), 4)
  continued
    .prepare("INSERT INTO message_nodes (row_id, session_id, node_id, parent_node_id, chat_message, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(5, "session-1", 5, 4, JSON.stringify({ role: "assistant", content: "done" }), 5)
  continued
    .prepare("UPDATE sessions SET last_activity_at = ?, main_chain_id = ? WHERE id = ?")
    .run(5, 5, "session-1")
  continued.close()

  const appended = await follower.next()
  assert.equal(appended.replace, false)
  assert.deepEqual(
    appended.entries.map((entry) => entry.type),
    ["user", "text"]
  )
  assert.equal(appended.nextByte, 5)

  const notified = new DatabaseSync(join(dir, "sessions.db"))
  notified
    .prepare("INSERT INTO message_nodes (row_id, session_id, node_id, parent_node_id, chat_message, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(
      7,
      "session-1",
      6,
      5,
      JSON.stringify({
        role: "system",
        content:
          "<subagent_completion_notification>\n[Background subagent with agent_id=agent-1 completed]\n\nFound the root cause.\n</subagent_completion_notification>",
      }),
      6
    )
  notified
    .prepare("UPDATE sessions SET last_activity_at = ?, main_chain_id = ? WHERE id = ?")
    .run(6, 6, "session-1")
  notified.close()

  const subagent = await follower.next()
  assert.equal(subagent.replace, false)
  // Idle when it arrived, the completion opens the turn Devin runs on it, and its report is what that line opens onto.
  const subagentOpener = subagent.entries.find((entry) => entry.type === "provider-turn")
  assert.equal(subagentOpener?.cause?.kind, "agent")
  assert.equal(subagentOpener?.body, "Found the root cause.")

  const stopped = new DatabaseSync(join(dir, "sessions.db"))
  stopped
    .prepare("INSERT INTO message_nodes (row_id, session_id, node_id, parent_node_id, chat_message, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(8, "session-1", 7, 6, JSON.stringify({ role: "system", content: "[Response interrupted by user]" }), 7)
  stopped
    .prepare("UPDATE sessions SET last_activity_at = ?, main_chain_id = ? WHERE id = ?")
    .run(7, 7, "session-1")
  stopped.close()
  const stop = await follower.next()
  assert.deepEqual(
    stop.entries.map((entry) => [entry.type, entry.label]),
    [["event", "Interrupted"]],
    "Devin's stop notice reads as the shared Interrupted event"
  )

  // The session's own nodes, which a read walks, not the database they share.
  const sizes = new DatabaseSync(join(dir, "sessions.db"))
  const own = sizes.prepare("SELECT SUM(length(CAST(chat_message AS BLOB))) AS bytes FROM message_nodes WHERE session_id = ?").get("session-1").bytes
  sizes.close()
  assert.equal(await provider.recordBytes(file.path), own)
  assert.equal(await provider.recordBytes(file.path.replace("session-1", "missing")), 0)
  const limited = new DatabaseSync(join(dir, "sessions.db"))
  limited
    .prepare("INSERT INTO message_nodes (row_id, session_id, node_id, parent_node_id, chat_message, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(9, "session-1", 8, 7, JSON.stringify({ role: "user", content: "One more" }), 8)
  limited.prepare("UPDATE sessions SET last_activity_at = ?, main_chain_id = ? WHERE id = ?").run(8, 8, "session-1")
  limited.close()
  const grownBytes = await provider.recordBytes(file.path)
  assert.deepEqual(await follower.next(grownBytes), { entries: [], nextByte: 7, replace: false, reload: true }, "a change of a session past the limit reloads, reading nothing")
  assert.deepEqual((await follower.next(grownBytes + 1)).entries.map((entry) => entry.text), ["One more"], "and below it continues")

  const cachePath = join(home, "catalog-cache.json")
  await writeFile(
    cachePath,
    JSON.stringify({
      version: CATALOG_CACHE_VERSION,
      entries: {
        [file.path]: {
          bytes: file.bytes,
          mtimeMs: file.mtimeMs,
          revision: file.revision,
          ref: opened.ref,
        },
      },
    })
  )
  const cached = new SessionCatalog(
    [
      {
        harness: "devin",
        displayName: "Devin",
        roots: () => [dir],
        discover: async () => [file],
        peek: async () => {
          throw new Error("unchanged cached refs must not be re-read")
        },
        read: async () => null,
      },
    ],
    { cachePath }
  )
  const [cachedRef] = await cached.scan()
  assert.equal(cachedRef.locked, true)
  await cached.stop()
  const unknownModel = new DatabaseSync(join(dir, "sessions.db"))
  unknownModel.prepare("UPDATE sessions SET model = '' WHERE id = ?").run("session-1")
  unknownModel.close()
  const unconfigured = await provider.read(file.path)
  assert.ok(unconfigured)
  assert.equal(unconfigured.ref.model, undefined, "an empty native model is unknown")
  assert.equal(unconfigured.ref.settings.model, undefined, "an empty native model is not a selection")
  // A copy an earlier build kept of it reads back with its model unknown.
  await keepCopies(join(home, "archive"), [unconfigured])
  const restarted = new SessionCatalog([], { archivePath: join(home, "archive") })
  try {
    assert.equal((await restarted.scan()).length, 1)
    assert.deepEqual((await restarted.open(file.path)).entries, unconfigured.entries)
    assert.equal((await restarted.open(file.path)).ref.settings.model, undefined)
  } finally {
    await restarted.stop()
  }
  const watched = new SessionCatalog([provider])
  const writer = new DatabaseSync(join(dir, "sessions.db"))
  try {
    await watched.scan()
    const viewed = await watched.open(file.path)
    const heard = Promise.withResolvers()
    // The thread pool kept busy as the follow starts and the writes land, as a loaded machine's is: a look that took
    // its first stat there, after the writes, held them as its baseline and never saw them change.
    const { pbkdf2 } = await import("node:crypto")
    for (let thread = 0; thread < 8; thread++) pbkdf2("busy", "pool", 400_000, 32, "sha256", () => {})
    watched.follow(file.path, viewed.ref.bytes, entries => {
      if (entries.some(entry => entry.type === "user" && entry.text === "observed through WAL")) heard.resolve()
    })
    watched.startWatching()
    for (const watcher of watched.watchers.values()) watcher.close()
    writer.exec("PRAGMA journal_mode=WAL")
    writer.prepare("INSERT INTO message_nodes (row_id, session_id, node_id, parent_node_id, chat_message, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(
      999, "session-1", 999, 6, JSON.stringify({ role: "user", content: "observed through WAL" }), 999
    )
    writer.prepare("UPDATE sessions SET last_activity_at = ?, main_chain_id = ? WHERE id = ?").run(999, 999, "session-1")
    // The follow's own look delivers it: the bound only says it wasn't the catalog's 15 s sweep of followed files.
    let timer
    const bound = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Devin WAL update delivered without directory events")), 10_000) })
    await Promise.race([heard.promise, bound]).finally(() => clearTimeout(timer))
    console.log("Devin native WAL observation delivered without directory events")
  } finally { await watched.stop(); writer.close() }
  // Devin's rename writes the title alone and leaves last_activity_at be.
  const renaming = new SessionCatalog([provider])
  try {
    const before = (await renaming.scan()).find(ref => ref.nativeId === "session-1")
    const renamer = new DatabaseSync(join(dir, "sessions.db"))
    renamer.prepare("UPDATE sessions SET title = ? WHERE id = ?").run("Renamed in Devin", "session-1")
    renamer.close()
    const after = (await renaming.scan()).find(ref => ref.nativeId === "session-1")
    assert.notEqual(before.title, "Renamed in Devin")
    assert.equal(after.title, "Renamed in Devin", "a rename that moves no timestamp still reaches the row")
    console.log("Devin rename without an activity bump reaches the row")
  } finally { await renaming.stop() }

  // Recorded from devin 3000.10.23: a failed tool result, and the system
  // message an automatic compaction leaves in place of the history it summarized.
  const annotated = new DatabaseSync(join(dir, "sessions.db"))
  annotated
    .prepare("INSERT INTO sessions (id, hidden, last_activity_at, working_directory, model, title, created_at, main_chain_id) VALUES (?, 0, ?, ?, ?, ?, ?, ?)")
    .run("session-2", 20, "/work", "swe-1-6", "Compacted", 10, 15)
  const node = annotated.prepare("INSERT INTO message_nodes (row_id, session_id, node_id, parent_node_id, chat_message, created_at, metadata) VALUES (?, ?, ?, ?, ?, ?, ?)")
  const extensions = (value) => ({ metadata: { num_tokens: null, extensions: value, telemetry: { source: "system" } } })
  node.run(1011, "session-2", 11, null, JSON.stringify({ role: "user", content: "Speed up the build" }), 11, null)
  node.run(1012, "session-2", 12, 11, JSON.stringify({ role: "assistant", content: "", tool_calls: [{ id: "call-edit", name: "edit", arguments: { file_path: "/work/a.ts" } }] }), 12, null)
  node.run(1013, "session-2", 13, 12, JSON.stringify({
    role: "tool",
    tool_call_id: "call-edit",
    content: "Tool 'edit' validation failed: String not found in file.",
    ...extensions({ "chisel/tool_result_meta": { success: false, failure_reason: "ValidationError", kind: "edit" }, "chisel/tool_failure": { reason: "ValidationError" } }),
  }), 13, null)
  node.run(1014, "session-2", 14, 13, JSON.stringify({
    role: "system",
    content: "You are continuing work from a previous conversation thread. Below is a summary of the previous conversation thread:\nFull conversation history saved at /Users/me/.local/share/devin/cli/summaries/history_19c6.md.\nSummary:\n## 1. Request and Intent\n\nMake the build faster.",
    ...extensions({ "devin-rs/summary": { source: "async_file_compactor" }, "compact/edited_files": { paths: ["/work/a.ts"] } }),
  }), 14, JSON.stringify({ summarized_from: 335, num_tokens_preceding: null, is_system_prefix: null }))
  node.run(1015, "session-2", 15, 14, JSON.stringify({
    role: "system",
    content: "The session mode has changed: you are now in the 'Ask' mode.",
    ...extensions({ mode_transition: { from: "normal", to: "ask" } }),
  }), 15, null)
  annotated.close()
  const compacted = await provider.read(`${join(dir, "sessions.db")}#session-2`)
  assert.ok(compacted)
  const failedTool = compacted.entries.find((entry) => entry.type === "tool")
  assert.equal(failedTool?.status, "failed", "a failed tool result reads as failed")
  const markers = compacted.entries.filter((entry) => entry.type === "event").map(({ id: _id, record: _record, ...marker }) => marker)
  assert.deepEqual(markers, [{ type: "event", source: { harness: "devin", record: "history_19c6" }, at: 14_000, label: "Context compacted", body: "## 1. Request and Intent\n\nMake the build faster." }],
    "the compaction reads as a marker carrying its summary; a mode change is not shown")
  assert.ok(!compacted.entries.some((entry) => entry.type === "user" && /continuing work/.test(entry.text)))
  console.log("Devin compaction summaries read as markers and failed tool results as failed")

  // Shapes from a devin 3000.10.23 plan capture: the chat rows hold the
  // model's own arguments, `tool_call_state` the ACP calls with the rendered plan file.
  const planning = new DatabaseSync(join(dir, "sessions.db"))
  planning.exec("CREATE TABLE tool_call_state (session_id TEXT NOT NULL, tool_call_id TEXT NOT NULL, tool_call_json TEXT, tool_call_update_json TEXT, PRIMARY KEY (session_id, tool_call_id))")
  planning
    .prepare("INSERT INTO sessions (id, hidden, last_activity_at, working_directory, model, title, created_at, main_chain_id) VALUES (?, 0, ?, ?, ?, ?, ?, ?)")
    .run("session-3", 30, "/work", "swe-1-6", "Planned", 20, 27)
  const planNode = planning.prepare("INSERT INTO message_nodes (row_id, session_id, node_id, parent_node_id, chat_message, created_at) VALUES (?, ?, ?, ?, ?, ?)")
  const planCall = planning.prepare("INSERT INTO tool_call_state (session_id, tool_call_id, tool_call_json, tool_call_update_json) VALUES ('session-3', ?, ?, ?)")
  const planPath = "/Users/me/.devin/plans/plan-1.md"
  const rendered = (body) => `---\nagent: devin\nsession: session-3\n---\n# Create hello.txt\n\n${body}`
  const writePlan = (id, body) => {
    planCall.run(id, JSON.stringify({ toolCallId: id, title: "Updated plan: Create hello.txt", kind: "edit", content: [{ type: "diff", path: planPath, newText: rendered(body) }], rawInput: { file_path: planPath }, _meta: { "cognition.ai/isPlanFileEdit": true, "cognition.ai/inferenceToolName": "write_plan" } }),
      JSON.stringify({ toolCallId: id, status: "completed" }))
    return { id, name: "write_plan", arguments: { title: "Create hello.txt", summary: "", plan: body } }
  }
  planCall.run("exit_plan_mode:0#3", JSON.stringify({ toolCallId: "exit_plan_mode:0#3", title: "Exit plan mode", kind: "switch_mode", rawInput: { plan: "Write hello.txt" }, _meta: { "cognition.ai/isExitPlan": true, "cognition.ai/planFilePath": planPath } }),
    JSON.stringify({ toolCallId: "exit_plan_mode:0#3", status: "completed" }))
  planNode.run(1021, "session-3", 21, null, JSON.stringify({ role: "user", content: "Plan hello.txt" }), 21)
  planNode.run(1022, "session-3", 22, 21, JSON.stringify({ role: "assistant", content: "", tool_calls: [writePlan("write_plan:0#1", "Write hello.txt")] }), 22)
  planNode.run(1023, "session-3", 23, 22, JSON.stringify({ role: "tool", tool_call_id: "write_plan:0#1", content: "Plan saved" }), 23)
  planNode.run(1024, "session-3", 24, 23, JSON.stringify({ role: "assistant", content: "", tool_calls: [writePlan("write_plan:0#2", "Write hello.txt containing hi")] }), 24)
  planNode.run(1025, "session-3", 25, 24, JSON.stringify({ role: "tool", tool_call_id: "write_plan:0#2", content: "Plan saved" }), 25)
  planNode.run(1026, "session-3", 26, 25, JSON.stringify({ role: "assistant", content: "", tool_calls: [{ id: "exit_plan_mode:0#3", name: "exit_plan_mode", arguments: { plan: "Write hello.txt" } }] }), 26)
  planNode.run(1027, "session-3", 27, 26, JSON.stringify({ role: "tool", tool_call_id: "exit_plan_mode:0#3", content: "User approved the plan" }), 27)
  planning.close()
  const planned = await provider.read(`${join(dir, "sessions.db")}#session-3`)
  const plans = planned.entries.filter((entry) => entry.type === "proposed-plan").map(proposedPlan)
  assert.deepEqual(plans, [{ type: "proposed-plan", id: "devin:session-3:write_plan:0#1", text: "# Create hello.txt\n\nWrite hello.txt containing hi", status: "proposed" }],
    "a plan reads as the live card: one card per plan file under its first edit's id, revised in place, without front matter")
  console.log("Devin plans read as the cards the live session showed")

  // Shapes from a devin 3000.10.23 steered-shell pair: a message steered in
  // during `sleep 3` is written when it arrived and stored after the result.
  const steering = new DatabaseSync(join(dir, "sessions.db"))
  steering
    .prepare("INSERT INTO sessions (id, hidden, last_activity_at, working_directory, model, title, created_at, main_chain_id) VALUES (?, 0, ?, ?, ?, ?, ?, ?)")
    .run("session-4", 40, "/work", "swe-1-6", "Steered", 30, 37)
  const steerNode = steering.prepare("INSERT INTO message_nodes (row_id, session_id, node_id, parent_node_id, chat_message, created_at) VALUES (?, ?, ?, ?, ?, ?)")
  const made = (role, seconds, body) => JSON.stringify({ role, ...body, metadata: { created_at: `2026-10-07T07:37:${String(seconds).padStart(2, "0")}.000000Z` } })
  steerNode.run(1031, "session-4", 31, null, made("user", 43, { content: "Run sleep 3" }), 31)
  steerNode.run(1032, "session-4", 32, 31, made("assistant", 44, { content: "Running it.", tool_calls: [{ id: "exec:1", name: "exec", arguments: { command: "sleep 3" } }] }), 32)
  steerNode.run(1033, "session-4", 33, 32, made("tool", 47, { tool_call_id: "exec:1", content: "done" }), 33)
  steerNode.run(1034, "session-4", 34, 33, made("user", 45, { content: "Also read notes.md" }), 34)
  steerNode.run(1035, "session-4", 35, 34, made("assistant", 49, { content: "", tool_calls: [{ id: "read:2", name: "read", arguments: { file_path: "notes.md" } }] }), 35)
  steerNode.run(1036, "session-4", 36, 35, made("tool", 50, { tool_call_id: "read:2", content: "Release: Friday" }), 36)
  steerNode.run(1037, "session-4", 37, 36, made("user", 58, { content: "Which day again?" }), 37)
  steering.close()
  const steered = await provider.read(`${join(dir, "sessions.db")}#session-4`)
  const prompts = steered.entries.filter((entry) => entry.type === "user").map(({ id, text, steeringFor }) => ({ id, text, steeringFor }))
  assert.deepEqual(prompts, [
    { id: "1031", text: "Run sleep 3", steeringFor: undefined },
    { id: "1034", text: "Also read notes.md", steeringFor: "1031" },
    { id: "1037", text: "Which day again?", steeringFor: undefined },
  ], "a message made before the step it follows was steered into that turn; one made after a turn that ended on a tool opens its own")
  console.log("Devin steered messages read as steering the turn they arrived during")

  // A read counts its subagents' spend, and finds them by reading the
  // session's whole forest; a session that never called `run_subagent` has
  // none, though its system prompt names the tool, and is read without it.
  const spending = new DatabaseSync(join(dir, "sessions.db"))
  const spendNode = spending.prepare("INSERT INTO message_nodes (row_id, session_id, node_id, parent_node_id, chat_message, created_at) VALUES (?, ?, ?, ?, ?, ?)")
  const spendSession = spending.prepare("INSERT INTO sessions (id, hidden, last_activity_at, working_directory, model, title, created_at, main_chain_id) VALUES (?, 0, ?, ?, ?, ?, ?, ?)")
  const metrics = (output) => ({ metrics: { input_tokens: 10, output_tokens: output, cache_read_tokens: 0, cache_creation_tokens: 0 } })
  const profiles = JSON.stringify({ role: "system", content: "Available subagent profiles for the `run_subagent` tool. Choose the most appropriate profile." })
  spendSession.run("session-5", 50, "/work", "swe-1-6", "No subagents", 41, 43)
  spendNode.run(1041, "session-5", 41, null, profiles, 41)
  spendNode.run(1042, "session-5", 42, 41, JSON.stringify({ role: "user", content: "Say hi" }), 42)
  spendNode.run(1043, "session-5", 43, 42, JSON.stringify({ role: "assistant", content: "Hi.", metadata: metrics(5) }), 43)
  const task = "Read notes.md and report the release day."
  spendSession.run("session-6", 60, "/work", "swe-1-6", "One subagent", 51, 56)
  spendNode.run(1051, "session-6", 51, null, profiles, 51)
  spendNode.run(1052, "session-6", 52, 51, JSON.stringify({ role: "user", content: "Ask a subagent for the release day" }), 52)
  spendNode.run(1053, "session-6", 53, 52, JSON.stringify({ role: "assistant", content: "", tool_calls: [{ id: "run:1", name: "run_subagent", arguments: { title: "Release day", task } }], metadata: metrics(5) }), 53)
  spendNode.run(1061, "session-6", 61, null, JSON.stringify({ role: "system", content: "You are a subagent of Devin." }), 54)
  spendNode.run(1062, "session-6", 62, 61, JSON.stringify({ role: "user", content: task }), 54)
  spendNode.run(1063, "session-6", 63, 62, JSON.stringify({ role: "assistant", content: "Friday.", metadata: metrics(700) }), 54)
  spendNode.run(1054, "session-6", 54, 53, JSON.stringify({ role: "tool", tool_call_id: "run:1", content: "Subagent agent_id=helper-1 completed successfully: Friday." }), 55)
  spendNode.run(1055, "session-6", 55, 54, JSON.stringify({ role: "assistant", content: "Friday.", metadata: metrics(5) }), 56)
  spendNode.run(1056, "session-6", 56, 55, JSON.stringify({ role: "user", content: "Thanks" }), 57)
  spending.close()
  const analysed = []
  const children = DevinChildLinks.prototype.children
  DevinChildLinks.prototype.children = function (db, session, parentPath) {
    analysed.push(session)
    return children.call(this, db, session, parentPath)
  }
  try {
    const spent = async (session) => {
      const read = await provider.read(`${join(dir, "sessions.db")}#${session}`)
      return read.entries.reduce((total, entry) => total + (entry.usage?.output ?? 0), 0)
    }
    assert.equal(await spent("session-5"), 5)
    assert.deepEqual(analysed, [], "a session whose chain calls no subagent and whose store heads none is read without looking for subagents")
    assert.equal(await spent("session-6"), 710, "a session that ran a subagent counts its calls in the parent's turns")
    assert.deepEqual(analysed, ["session-6"])
  } finally {
    DevinChildLinks.prototype.children = children
  }
  const heads = new DatabaseSync(join(dir, "sessions.db"))
  const links = new DevinChildLinks()
  assert.equal(links.mayHaveChildren(heads, "session-5", [profiles]), false, "a store from before `subagent_heads` heads none")
  assert.equal(links.mayHaveChildren(heads, "session-6", [JSON.stringify({ role: "assistant", tool_calls: [{ function: { name: "run_subagent" } }] })]), true)
  heads.exec("CREATE TABLE subagent_heads (session_id TEXT NOT NULL, agent_id TEXT NOT NULL, chain_node_id INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (session_id, agent_id))")
  heads.prepare("INSERT INTO subagent_heads VALUES (?, ?, ?, ?)").run("session-5", "rewound", 41, 50)
  assert.equal(links.mayHaveChildren(heads, "session-5", [profiles]), true, "a subagent its store heads is looked for, whatever the chain says")
  heads.close()
  console.log("Devin reads look for subagents' spend only in sessions that ran one")
  provider.close()
  console.log("Devin CLI tests clean: streamed rows, tools, thinking, locks, and incremental follow verified.")
} finally {
  rmSync(home, { recursive: true, force: true })
}
