import assert from "node:assert/strict"
import { mkdir } from "node:fs/promises"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

import { SessionCatalog } from "../dist/catalog.js"
import { OpenCodeProvider } from "../dist/providers/opencode.js"
import { OPENCODE_IMPORTED_MODEL } from "../dist/providers/opencode.js"
import { NativeStores } from "../dist/read-only-sqlite.js"
import { messagesFromEntries } from "../dist/entry-sink.js"
import { proposedPlan } from "../dist/entries.js"

const nativeStores = new NativeStores(false)

// A caller-supplied home isolates fixtures from the user's native configuration.
const configuredHome = join(tmpdir(), "opencode-configured-root-test")
assert.deepEqual(new OpenCodeProvider(nativeStores, configuredHome).roots(), [join(configuredHome, ".local", "share", "opencode")])
assert.deepEqual(new OpenCodeProvider(nativeStores, configuredHome, { XDG_DATA_HOME: "/custom/data" }).roots(), ["/custom/data/opencode"])
assert.deepEqual(new OpenCodeProvider(nativeStores, configuredHome, { OPENCODE_DB: "/custom/exact.db" }).roots(), ["/custom"])
assert.deepEqual(new OpenCodeProvider(nativeStores, configuredHome, { OPENCODE_DB: ":memory:" }).roots(), [])

const home = mkdtempSync(join(tmpdir(), "sessions-opencode-"))
const root = join(home, ".local", "share", "opencode")
const legacyPath = join(root, "opencode.db")
const currentPath = join(root, "opencode-next.db")
const json = (value) => JSON.stringify(value)
// Entries read as the messages earlier builds gave, for fixtures written against them; entry ids are checked where they matter.
const plain = ({ id: _id, ...item }) => item
const grouped = (entries) => messagesFromEntries(entries).map((message) => message.kind !== "assistant" ? message
  : { ...plain(message), blocks: message.blocks.map((block) => block.type === "text" || block.type === "thinking" ? plain(block) : block) })
const apply = (entries, update) =>
  update.replace
    ? [...entries.slice(0, update.replaceFrom ?? 0), ...update.entries]
    : [...entries, ...update.entries]

await mkdir(root, { recursive: true })
const legacy = new DatabaseSync(legacyPath)
const current = new DatabaseSync(currentPath)

try {
  legacy.exec(`
    CREATE TABLE project (
      id TEXT PRIMARY KEY, worktree TEXT NOT NULL, name TEXT,
      time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL
    );
    CREATE TABLE session (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL, parent_id TEXT,
      directory TEXT NOT NULL, title TEXT NOT NULL,
      time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL,
      time_archived INTEGER
    );
    CREATE TABLE message (
      id TEXT PRIMARY KEY, session_id TEXT NOT NULL,
      time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL
    );
    CREATE INDEX message_session_idx ON message(session_id, time_created, id);
    CREATE TABLE part (
      id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL,
      time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL
    );
    CREATE INDEX part_session_idx ON part(session_id);
    CREATE TABLE session_v2 (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL, parent_id TEXT,
      directory TEXT NOT NULL, title TEXT NOT NULL, model TEXT,
      time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL,
      time_archived INTEGER
    );
    CREATE TABLE session_message (
      id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL,
      time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL
    );
    CREATE UNIQUE INDEX session_v2_message_seq_idx ON session_message(session_id, seq);
  `)
  current.exec(`
    CREATE TABLE project (
      id TEXT PRIMARY KEY, worktree TEXT NOT NULL, name TEXT,
      time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL
    );
    CREATE TABLE session (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL, parent_id TEXT,
      directory TEXT NOT NULL, title TEXT NOT NULL, model TEXT,
      time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL,
      time_archived INTEGER
    );
    CREATE TABLE message (
      id TEXT PRIMARY KEY, session_id TEXT NOT NULL,
      time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL
    );
    CREATE TABLE part (
      id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL,
      time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL
    );
    CREATE TABLE session_message (
      id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL,
      time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL
    );
    CREATE UNIQUE INDEX session_message_seq_idx ON session_message(session_id, seq);
    CREATE TABLE session_pending (
      id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL,
      data TEXT NOT NULL, delivery TEXT NOT NULL, admitted_seq INTEGER NOT NULL,
      time_created INTEGER NOT NULL
    );
  `)

  legacy.prepare("INSERT INTO project VALUES (?, ?, ?, ?, ?)").run(
    "legacy-project",
    "/projects/legacy-root",
    "Legacy project",
    1000,
    1000
  )
  const insertLegacySession = legacy.prepare(
    "INSERT INTO session VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  )
  insertLegacySession.run(
    "ses_legacy",
    "legacy-project",
    null,
    "/projects/legacy-root/app",
    "Legacy root session",
    1000,
    3000,
    null
  )
  insertLegacySession.run(
    "ses_legacy_child",
    "legacy-project",
    "ses_legacy",
    "/projects/legacy-root/app",
    "Search files (@explore subagent)",
    1100,
    2100,
    null
  )
  insertLegacySession.run(
    "ses_other",
    "legacy-project",
    null,
    "/projects/other",
    "Other session",
    1200,
    2200,
    null
  )
  const insertMessage = legacy.prepare(
    "INSERT INTO message VALUES (?, ?, ?, ?, ?)"
  )
  const insertPart = legacy.prepare(
    "INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)"
  )
  insertMessage.run(
    "msg_legacy_user",
    "ses_legacy",
    1000,
    1000,
    json({
      role: "user",
      time: { created: 1000 },
      agent: "build",
      model: { modelID: "claude-legacy", providerID: "anthropic" },
      system: "LEGACY_SYSTEM_SECRET",
    })
  )
  insertPart.run(
    "prt_001",
    "msg_legacy_user",
    "ses_legacy",
    1000,
    1000,
    json({ type: "text", text: "legacy prompt" })
  )
  insertPart.run(
    "prt_002",
    "msg_legacy_user",
    "ses_legacy",
    1001,
    1001,
    json({ type: "text", text: "LEGACY_SYNTHETIC_SECRET", synthetic: true })
  )
  insertMessage.run(
    "msg_legacy_assistant",
    "ses_legacy",
    2000,
    2000,
    json({
      role: "assistant",
      time: { created: 2000, completed: 2600 },
      modelID: "claude-legacy",
      providerID: "anthropic",
      cost: 0.125,
      tokens: {
        input: 100,
        output: 25,
        reasoning: 5,
        cache: { read: 40, write: 10 },
      },
      error: { name: "MessageAbortedError", data: { message: "request aborted" } },
    })
  )
  insertPart.run(
    "prt_010",
    "msg_legacy_assistant",
    "ses_legacy",
    2000,
    2000,
    json({ type: "reasoning", text: "legacy reasoning", time: { start: 2000 } })
  )
  insertPart.run(
    "prt_011",
    "msg_legacy_assistant",
    "ses_legacy",
    2100,
    2100,
    json({
      type: "tool",
      callID: "call_legacy",
      tool: "bash",
      state: {
        status: "completed",
        input: { command: "pwd" },
        output: "/projects/legacy-root/app",
        title: "pwd",
        metadata: {},
        time: { start: 2100, end: 2200 },
      },
    })
  )
  insertPart.run(
    "prt_012",
    "msg_legacy_assistant",
    "ses_legacy",
    2300,
    2300,
    json({ type: "text", text: "legacy answer" })
  )
  insertMessage.run(
    "msg_legacy_compaction",
    "ses_legacy",
    3000,
    3000,
    json({
      role: "user",
      time: { created: 3000 },
      system: "COMPACTION_PROTOCOL_SECRET",
    })
  )
  insertPart.run(
    "prt_020",
    "msg_legacy_compaction",
    "ses_legacy",
    3000,
    3000,
    json({ type: "compaction", auto: true })
  )
  insertMessage.run(
    "msg_other_user",
    "ses_other",
    1200,
    1200,
    json({ role: "user", time: { created: 1200 } })
  )
  insertPart.run(
    "prt_other",
    "msg_other_user",
    "ses_other",
    1200,
    1200,
    json({ type: "text", text: "other prompt" })
  )
  insertMessage.run(
    "msg_child_user",
    "ses_legacy_child",
    1300,
    1300,
    json({ role: "user", time: { created: 1300 } })
  )
  insertPart.run(
    "prt_child",
    "msg_child_user",
    "ses_legacy_child",
    1300,
    1300,
    json({ type: "text", text: "subagent protocol" })
  )

  const insertV2Session = legacy.prepare(
    "INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
  )
  insertV2Session.run(
    "ses_legacy",
    "legacy-project",
    null,
    "/projects/legacy-root/app",
    "Legacy shadow projection",
    json({ id: "shadow-model", providerID: "shadow-provider" }),
    1000,
    3000,
    null
  )
  insertV2Session.run(
    "ses_v2",
    "legacy-project",
    null,
    "/projects/v2-root",
    "OpenCode 2 session",
    json({ id: "gpt-v2", providerID: "openai", variant: "low" }),
    6000,
    7000,
    null
  )
  legacy.prepare("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)").run(
    "msg_v2_user",
    "ses_v2",
    "user",
    0,
    6000,
    6000,
    json({ text: "v2 prompt", files: [], agents: [], time: { created: 6000 } })
  )
  legacy.prepare("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)").run(
    "msg_v2_assistant",
    "ses_v2",
    "assistant",
    1,
    6500,
    7000,
    json({
      agent: "build",
      model: { id: "gpt-v2", providerID: "openai" },
      content: [
        { type: "text", text: "v2 answer" },
        { type: "file", uri: "data:image/png;base64,cHJvb2Y=", mime: "image/png" },
      ],
      finish: "stop",
      tokens: { input: 12, output: 4, reasoning: 1, cache: { read: 2, write: 0 } },
      time: { created: 6500, completed: 7000 },
    })
  )

  current.prepare("INSERT INTO project VALUES (?, ?, ?, ?, ?)").run(
    "current-project",
    "/projects/current-root",
    "Current project",
    4000,
    4000
  )
  const insertCurrentSession = current.prepare(
    "INSERT INTO session VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
  )
  insertCurrentSession.run(
    "ses_current",
    "current-project",
    null,
    "/projects/current-root/pkg",
    "Current root session",
    json({ id: "gpt-current", providerID: "openai" }),
    4000,
    8000,
    8100
  )
  insertCurrentSession.run(
    "ses_current_child",
    "current-project",
    "ses_current",
    "/projects/current-root/pkg",
    "Current child",
    null,
    4100,
    4200,
    null
  )
  const insertCurrent = current.prepare(
    "INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)"
  )
  insertCurrent.run(
    "msg_current_user",
    "ses_current",
    "user",
    0,
    4000,
    4000,
    json({
      text: "current prompt",
      files: [],
      agents: [],
      time: { created: 4000 },
      metadata: { hiddenProtocol: "CURRENT_USER_METADATA_SECRET" },
    })
  )
  insertCurrent.run(
    "msg_current_assistant",
    "ses_current",
    "assistant",
    1,
    5000,
    6000,
    json({
      agent: "build",
      model: { id: "gpt-current", providerID: "openai" },
      content: [
        { type: "reasoning", id: "reason_1", text: "current reasoning" },
        {
          type: "tool",
          id: "tool_1",
          name: "read",
          state: {
            status: "completed",
            input: { path: "README.md" },
            content: [{ type: "text", text: "current tool output" }],
            structured: {},
          },
          time: { created: 5100, completed: 5200 },
        },
        { type: "text", id: "text_1", text: "current answer" },
      ],
      finish: "stop",
      cost: 0.25,
      tokens: {
        input: 200,
        output: 50,
        reasoning: 10,
        cache: { read: 80, write: 20 },
      },
      time: { created: 5000, completed: 6000 },
    })
  )
  insertCurrent.run(
    "msg_current_system",
    "ses_current",
    "system",
    2,
    6100,
    6100,
    json({ text: "CURRENT_SYSTEM_SECRET", time: { created: 6100 } })
  )
  insertCurrent.run(
    "msg_current_compaction",
    "ses_current",
    "compaction",
    3,
    7000,
    7042,
    json({
      status: "completed",
      reason: "manual",
      summary: "The user asked about the README; it was read and answered.",
      recent: "CURRENT_RECENT_SECRET",
      time: { created: 7000 },
    })
  )
  insertCurrent.run(
    "msg_current_interrupted",
    "ses_current",
    "assistant",
    4,
    8000,
    8000,
    json({
      agent: "build",
      model: { id: "gpt-current", providerID: "openai" },
      content: [{ type: "text", id: "text_2", text: "partial answer" }],
      error: { type: "unknown", message: "generation interrupted" },
      time: { created: 8000 },
    })
  )
  insertCurrent.run(
    "msg_current_child_user",
    "ses_current_child",
    "user",
    0,
    4100,
    4100,
    json({ text: "current child protocol", files: [], agents: [], time: { created: 4100 } })
  )
  current
    .prepare("INSERT INTO session_pending VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(
      "pending_current",
      "ses_current",
      "prompt",
      json({ text: "queued" }),
      "steer",
      1,
      8100
    )

  const provider = new OpenCodeProvider(nativeStores, home)
  const discovered = await provider.discover()
  assert.equal(discovered.length, 4)
  assert.deepEqual(
    discovered.map((file) => file.path).sort(),
    [
      `${legacyPath}#ses_legacy`,
      `${legacyPath}#ses_other`,
      `${legacyPath}#v2:ses_v2`,
      `${currentPath}#ses_current`,
    ].sort()
  )
  assert.ok(discovered.every((file) => Number.isSafeInteger(file.bytes)))
  assert.deepEqual(
    (await provider.discover()).map((file) => file.path).sort(),
    discovered.map((file) => file.path).sort()
  )

  const legacyFile = discovered.find((file) => file.path.endsWith("#ses_legacy"))
  const currentFile = discovered.find((file) => file.path.endsWith("#ses_current"))
  const v2File = discovered.find((file) => file.path.endsWith("#v2:ses_v2"))
  assert.ok(legacyFile)
  assert.ok(currentFile)
  assert.ok(v2File)
  const legacyRef = await provider.peek(legacyFile)
  const currentRef = await provider.peek(currentFile)
  const v2Ref = await provider.peek(v2File)
  assert.equal(legacyRef.cwd, "/projects/legacy-root/app")
  assert.equal(legacyRef.title, "Legacy root session")
  assert.equal(legacyRef.model, "anthropic/claude-legacy")
  assert.equal(legacyRef.modelProvider, "anthropic")
  assert.equal(legacyRef.nativeArchived, undefined)
  assert.equal(legacyRef.archived, undefined, "archived means Mako kept what the store lost, never an OpenCode archive")
  assert.equal(currentRef.cwd, "/projects/current-root/pkg")
  assert.equal(currentRef.model, "openai/gpt-current")
  assert.equal(currentRef.modelProvider, "openai")
  assert.equal(currentRef.nativeArchived, true, "archived in OpenCode, still resumable")
  assert.equal(currentRef.archived, undefined)
  assert.equal(currentRef.active, undefined, "A persisted pending row is not a live process status")
  current.prepare("DELETE FROM session_pending WHERE id = ?").run("pending_current")
  assert.equal((await provider.peek(currentFile))?.active, undefined)
  assert.equal(v2Ref.cwd, "/projects/v2-root")
  assert.equal(v2Ref.title, "OpenCode 2 session")
  assert.equal(v2Ref.model, "openai/gpt-v2")
  assert.equal(v2Ref.modelProvider, "openai")
  assert.deepEqual(v2Ref.settings, {model:"openai/gpt-v2",options:{effort:"low"}})

  const v2Thread = await provider.read(v2File.path)
  assert.deepEqual(grouped(v2Thread.entries), [
    { kind: "user", id: "msg_v2_user", at: "1970-01-01T01:40:00.000Z", text: "v2 prompt" },
    {
      kind: "assistant",
      at: "1970-01-01T01:48:20.000Z",
      model: "gpt-v2",
      // OpenCode counts reasoning beside output; it is billed as output.
      usage: { input: 12, output: 5, cacheRead: 2, cacheWrite: 0 },
      blocks: [
        { type: "text", text: "v2 answer" },
        { type: "attachment", name: "Attachment", mimeType: "image/png", source: { kind: "inline", data: "cHJvb2Y=" } },
      ],
    },
  ])

  const legacyThread = await provider.read(legacyFile.path)
  assert.ok(legacyThread)
  assert.equal(legacyThread.ref.modelProvider, "anthropic")
  assert.deepEqual(grouped(legacyThread.entries), [
    { kind: "user", id: "msg_legacy_user", at: "1970-01-01T00:16:40.000Z", text: "legacy prompt" },
    {
      kind: "assistant",
      at: "1970-01-01T00:33:20.000Z",
      model: "claude-legacy",
      usage: { input: 100, output: 30, cacheRead: 40, cacheWrite: 10, costUsd: 0.125 },
      blocks: [
        { type: "thinking", text: "legacy reasoning" },
        {
          type: "tool",
          name: "bash",
          id: "call_legacy",
          input: '{"command":"pwd"}',
          output: "/projects/legacy-root/app",
          status: "completed",
        },
        { type: "text", text: "legacy answer" },
      ],
    },
    { kind: "event", id: "msg_legacy_assistant", source: { harness: "opencode", record: "msg_legacy_assistant" }, at: "1970-01-01T00:33:20.000Z", label: "Interrupted" },
    {
      kind: "event",
      id: "prt_020",
      source: { harness: "opencode", record: "prt_020" },
      at: "1970-01-01T00:50:00.000Z",
      label: "Context compacted",
      detail: "Automatic",
    },
  ])
  const legacySerialized = JSON.stringify(legacyThread)
  assert.ok(!legacySerialized.includes("LEGACY_SYSTEM_SECRET"))
  assert.ok(!legacySerialized.includes("LEGACY_SYNTHETIC_SECRET"))
  assert.ok(!legacySerialized.includes("COMPACTION_PROTOCOL_SECRET"))

  const currentThread = await provider.read(currentFile.path)
  assert.ok(currentThread)
  assert.deepEqual(grouped(currentThread.entries), [
    { kind: "user", id: "msg_current_user", at: "1970-01-01T01:06:40.000Z", text: "current prompt" },
    {
      kind: "assistant",
      at: "1970-01-01T01:23:20.000Z",
      model: "gpt-current",
      usage: { input: 200, output: 60, cacheRead: 80, cacheWrite: 20, costUsd: 0.25 },
      blocks: [
        { type: "thinking", text: "current reasoning" },
        {
          type: "tool",
          name: "read",
          id: "tool_1",
          input: '{\n  "path": "README.md"\n}',
          details: [{ type: "location", path: "/projects/current-root/pkg/README.md" }],
          effects: [{ kind: "read", path: "/projects/current-root/pkg/README.md" }],
          output: "current tool output",
          status: "completed",
          toolKind: "read",
        },
        { type: "text", text: "current answer" },
      ],
    },
    {
      kind: "event",
      id: "msg_current_compaction",
      source: { harness: "opencode", record: "msg_current_compaction" },
      at: "1970-01-01T01:56:40.000Z",
      label: "Context compacted",
      detail: "Manual · from 360 tokens · took 42s",
      body: "The user asked about the README; it was read and answered.",
    },
    {
      kind: "assistant",
      at: "1970-01-01T02:13:20.000Z",
      model: "gpt-current",
      blocks: [{ type: "text", text: "partial answer" }],
    },
    { kind: "event", id: "msg_current_interrupted", source: { harness: "opencode", record: "msg_current_interrupted" }, at: "1970-01-01T02:13:20.000Z", label: "Interrupted" },
  ])
  const currentSerialized = JSON.stringify(currentThread)
  assert.ok(!currentSerialized.includes("CURRENT_SYSTEM_SECRET"))
  assert.ok(!currentSerialized.includes("CURRENT_RECENT_SECRET"), "the compaction's summary is shown; the recent turns it keeps verbatim are not")
  assert.ok(!currentSerialized.includes("CURRENT_USER_METADATA_SECRET"))

  const isolatedFollower = provider.createFollower(legacyFile.path, legacyThread.ref.bytes)
  const beforeIsolation = new Map(
    discovered.map((file) => [file.path, file.bytes])
  )
  legacy.prepare("UPDATE session SET time_updated = ? WHERE id = ?").run(3500, "ses_other")
  insertMessage.run(
    "msg_other_assistant",
    "ses_other",
    3500,
    3500,
    json({ role: "assistant", modelID: "other-model", providerID: "other-provider", time: { created: 3500 } })
  )
  insertPart.run(
    "prt_other_answer",
    "msg_other_assistant",
    "ses_other",
    3500,
    3500,
    json({ type: "text", text: "other answer" })
  )
  const isolated = await isolatedFollower.next()
  assert.deepEqual(isolated, {
    entries: [],
    nextByte: legacyThread.ref.bytes,
    replace: false,
  })
  const afterIsolation = new Map(
    (await provider.discover()).map((file) => [file.path, file.bytes])
  )
  assert.equal(afterIsolation.get(legacyFile.path), beforeIsolation.get(legacyFile.path))
  assert.notEqual(
    afterIsolation.get(`${legacyPath}#ses_other`),
    beforeIsolation.get(`${legacyPath}#ses_other`)
  )

  let legacyIncremental = structuredClone(legacyThread.entries)
  insertMessage.run(
    "msg_legacy_append",
    "ses_legacy",
    4000,
    4000,
    json({
      role: "assistant",
      modelID: "claude-legacy",
      providerID: "anthropic",
      time: { created: 4000 },
    })
  )
  insertPart.run(
    "prt_030",
    "msg_legacy_append",
    "ses_legacy",
    4000,
    4000,
    json({ type: "text", text: "appended answer" })
  )
  legacy.prepare("UPDATE session SET time_updated = ? WHERE id = ?").run(4000, "ses_legacy")
  const legacyAppend = await isolatedFollower.next()
  assert.equal(legacyAppend.replace, false)
  assert.deepEqual(grouped(legacyAppend.entries), [
    {
      kind: "assistant",
      at: "1970-01-01T01:06:40.000Z",
      model: "claude-legacy",
      blocks: [{ type: "text", text: "appended answer" }],
    },
  ])
  legacyIncremental = apply(legacyIncremental, legacyAppend)

  legacy.prepare("UPDATE part SET time_updated = ?, data = ? WHERE id = ?").run(
    5000,
    json({
      type: "tool",
      callID: "call_legacy",
      tool: "bash",
      state: {
        status: "completed",
        input: { command: "pwd" },
        output: "/projects/replaced",
        title: "pwd",
        metadata: {},
        time: { start: 2100, end: 5000 },
      },
    }),
    "prt_011"
  )
  legacy.prepare("UPDATE session SET time_updated = ? WHERE id = ?").run(5000, "ses_legacy")
  const legacyReplace = await isolatedFollower.next()
  assert.equal(legacyReplace.replace, true)
  assert.equal(legacyReplace.replaceFrom, 2, "the edited tool call is the first entry that changed")
  legacyIncremental = apply(legacyIncremental, legacyReplace)
  assert.deepEqual(legacyIncremental, (await provider.read(legacyFile.path)).entries)

  const currentFollower = provider.createFollower(currentFile.path, currentThread.ref.bytes)
  let currentIncremental = structuredClone(currentThread.entries)
  insertCurrent.run(
    "msg_current_append",
    "ses_current",
    "user",
    5,
    9000,
    9000,
    json({ text: "follow-up", files: [], agents: [], time: { created: 9000 } })
  )
  current.prepare("UPDATE session SET time_updated = ? WHERE id = ?").run(9000, "ses_current")
  const currentAppend = await currentFollower.next()
  assert.equal(currentAppend.replace, false)
  assert.deepEqual(grouped(currentAppend.entries), [
    { kind: "user", id: "msg_current_append", at: "1970-01-01T02:30:00.000Z", text: "follow-up" },
  ])
  currentIncremental = apply(currentIncremental, currentAppend)
  // A provider that kept no read of the session to diff against starts over at its first change.
  const coldFollower = new OpenCodeProvider(nativeStores, home).createFollower(currentFile.path, currentThread.ref.bytes)

  const replacedAssistant = {
    agent: "build",
    model: { id: "gpt-current", providerID: "openai" },
    content: [
      { type: "reasoning", id: "reason_1", text: "revised reasoning" },
      {
        type: "tool",
        id: "tool_1",
        name: "read",
        state: {
          status: "error",
          input: { path: "README.md" },
          content: [],
          structured: {},
          error: { type: "unknown", message: "read failed" },
        },
        time: { created: 5100, completed: 10_000 },
      },
      {
        type: "tool",
        id: "tool_2",
        name: "shell",
        state: {
          status: "error",
          input: { command: "sleep 45" },
          error: { type: "aborted", message: "Tool execution interrupted" },
        },
        time: { created: 5200, completed: 10_000 },
      },
      { type: "text", id: "text_1", text: "revised answer" },
    ],
    finish: "stop",
    cost: 0.3,
    tokens: {
      input: 210,
      output: 55,
      reasoning: 12,
      cache: { read: 82, write: 21 },
    },
    time: { created: 5000, completed: 10_000 },
  }
  current.prepare("UPDATE session_message SET time_updated = ?, data = ? WHERE id = ?").run(
    10_000,
    json(replacedAssistant),
    "msg_current_assistant"
  )
  current.prepare("UPDATE session SET time_updated = ? WHERE id = ?").run(10_000, "ses_current")
  const currentReplace = await currentFollower.next()
  assert.equal(currentReplace.replace, true)
  assert.equal(currentReplace.replaceFrom, 1)
  currentIncremental = apply(currentIncremental, currentReplace)
  const currentFull = await provider.read(currentFile.path)
  assert.deepEqual(currentIncremental, currentFull.entries)
  const coldFirst = await coldFollower.next()
  assert.deepEqual([coldFirst.replace, coldFirst.replaceFrom, coldFirst.reset], [true, 0, true])
  assert.deepEqual(coldFirst.entries, currentFull.entries)
  // A session's own rows, which a read takes, not the store they share.
  const ownRows = (database, table, id) => database.prepare(`SELECT COALESCE(SUM(length(CAST(data AS BLOB))), 0) AS bytes FROM ${table} WHERE session_id = ?`).get(id).bytes
  assert.equal(await provider.recordBytes(currentFile.path), ownRows(current, "session_message", "ses_current"))
  assert.equal(await provider.recordBytes(legacyFile.path), ownRows(legacy, "message", "ses_legacy") + ownRows(legacy, "part", "ses_legacy"))
  current.prepare("UPDATE session SET time_updated = ? WHERE id = ?").run(11_000, "ses_current")
  const currentBytes = await provider.recordBytes(currentFile.path)
  assert.deepEqual(await currentFollower.next(currentBytes), { entries: [], nextByte: currentFollower.offset, replace: false, reload: true }, "a change of a session past the limit reloads, reading nothing")
  assert.equal((await currentFollower.next(currentBytes + 1)).reload, undefined, "and below it is read")
  const [replacedTool, stoppedTool] = grouped(currentFull.entries)
    .filter((entry) => entry.kind === "assistant")
    .flatMap((entry) => entry.blocks)
    .filter((block) => block.type === "tool")
  assert.deepEqual(stoppedTool, {
    type: "tool",
    name: "shell",
    id: "tool_2",
    input: '{\n  "command": "sleep 45"\n}',
    output: "Tool execution interrupted",
    effects: [{ kind: "command", command: "sleep 45", cwd: "/projects/current-root/pkg" }],
    status: "canceled",
    canceled: true,
    toolKind: "execute",
  }, "a call the user stopped reads as cancelled, not failed, and still reports the command it started")
  assert.deepEqual(replacedTool, {
    type: "tool",
    name: "read",
    id: "tool_1",
    input: '{\n  "path": "README.md"\n}',
    details: [{ type: "location", path: "/projects/current-root/pkg/README.md" }],
    effects: [{ kind: "read", path: "/projects/current-root/pkg/README.md" }],
    output: "read failed",
    status: "failed",
    error: true,
    toolKind: "read",
  })

  const catalog = new SessionCatalog([provider])
  try {
    await catalog.scan()
    const viewed = await catalog.open(currentFile.path)
    const updates = []
    catalog.follow(currentFile.path, viewed.ref.bytes, entries => updates.push(...entries))
    catalog.startWatching()
    for (const watcher of catalog.watchers.values()) watcher.close()
    current.exec("PRAGMA journal_mode=WAL")
    current.prepare("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      "msg_observed", "ses_current", "user", 6, 11000, 11000,
      json({ text: "observed through WAL", files: [], agents: [], time: { created: 11000 } })
    )
    current.prepare("UPDATE session SET time_updated = ? WHERE id = ?").run(11000, "ses_current")
    const deadline = Date.now() + 2000
    while (!updates.some(entry => entry.type === "user" && entry.text === "observed through WAL")) {
      assert.ok(Date.now() < deadline, "OpenCode WAL update delivered without directory events")
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    console.log("OpenCode native WAL observation delivered without directory events")
  } finally { await catalog.stop() }

  // Markers: a retried step, compactions that completed, failed or still
  // run, and a turn that failed. Shapes from a real OpenCode 2 store.
  {
    const at = (seq) => new Date((12_000 + seq) * 1000).toISOString()
    const row = (id, type, seq, data) =>
      insertCurrent.run(id, "ses_markers", type, seq, 12_000 + seq, 12_000 + seq, json({ ...data, time: { created: 12_000 + seq } }))
    const invalidOutput = { type: "provider.invalid-output", message: "The provider response ended with an unknown finish reason." }
    const tokens = (input, output) => ({ input, output, reasoning: 0, cache: { read: 0, write: 0 } })
    insertCurrentSession.run("ses_markers", "current-project", null, "/projects/current-root/pkg", "Markers", null, 12_000, 12_000, null)
    row("m_user", "user", 0, { text: "go", files: [], agents: [] })
    row("m_retried", "assistant", 1, {
      content: [{ type: "text", id: "t1", text: "partial" }], finish: "error", error: invalidOutput,
      retry: { attempt: 2, at: 12_001_500, error: invalidOutput }, tokens: tokens(1000, 10),
    })
    row("m_continue", "synthetic", 2, { text: "The previous response was interrupted. Continue from where you left off without repeating completed content." })
    row("m_done", "assistant", 3, { content: [{ type: "text", id: "t2", text: "done" }], finish: "stop", tokens: tokens(1500, 20) })
    row("m_compacted", "compaction", 4, { status: "completed", reason: "auto", summary: "Worked on the task.", recent: "RECENT_SECRET" })
    row("m_compaction_failed", "compaction", 5, { status: "failed", reason: "auto", error: { type: "compaction.failed", message: "The model could not summarize" } })
    row("m_compacting", "compaction", 6, { status: "running", reason: "manual", summary: "", recent: "" })
    row("m_again", "user", 7, { text: "again", files: [], agents: [] })
    row("m_failed", "assistant", 8, { content: [], finish: "error", error: { type: "provider.invalid-request", message: "Invalid request: context too long\nsee provider logs" } })
    row("m_system", "system", 9, { text: "Today's date is now: Mon Aug 31 2026", description: "Instructions updated: core/date" })
    const markers = await provider.read(`${currentPath}#ses_markers`)
    assert.deepEqual(grouped(markers.entries), [
      { kind: "user", id: "m_user", at: at(0), text: "go" },
      { kind: "assistant", at: at(1), usage: { input: 1000, output: 10, cacheRead: 0, cacheWrite: 0 }, blocks: [{ type: "text", text: "partial" }] },
      { kind: "event", id: "m_retried", source: { harness: "opencode", record: "m_retried" }, at: at(1), label: "Retried", detail: "attempt 2 · The provider response ended with an unknown finish reason.", tone: "warning" },
      { kind: "assistant", at: at(3), usage: { input: 1500, output: 20, cacheRead: 0, cacheWrite: 0 }, blocks: [{ type: "text", text: "done" }] },
      { kind: "event", id: "m_compacted", source: { harness: "opencode", record: "m_compacted" }, at: at(4), label: "Context compacted", detail: "Automatic · from 1.52K tokens", body: "Worked on the task." },
      { kind: "event", id: "m_compaction_failed", source: { harness: "opencode", record: "m_compaction_failed" }, at: at(5), label: "Compaction failed", detail: "The model could not summarize", tone: "warning" },
      { kind: "user", id: "m_again", at: at(7), text: "again" },
      { kind: "event", id: "m_failed", source: { harness: "opencode", record: "m_failed" }, at: at(8), label: "Turn failed", detail: "Request rejected", body: "Invalid request: context too long\nsee provider logs", tone: "error" },
    ], "a retried step continues its turn, so OpenCode's continue notice opens none; a running compaction and system rows show nothing")
    assert.ok(!JSON.stringify(markers).includes("RECENT_SECRET"))
  }
  {
    insertLegacySession.run("ses_legacy_failed", "legacy-project", null, "/projects/legacy-root/app", "Legacy failure", 13_000, 13_000, null)
    const overloaded = { name: "APIError", data: { message: "Overloaded", isRetryable: true } }
    insertMessage.run("msg_legacy_failed", "ses_legacy_failed", 13_000, 13_000,
      json({ role: "assistant", time: { created: 13_000 }, error: overloaded }))
    insertPart.run("prt_legacy_partial", "msg_legacy_failed", "ses_legacy_failed", 13_000, 13_000, json({ type: "text", text: "partial" }))
    insertPart.run("prt_legacy_retry", "msg_legacy_failed", "ses_legacy_failed", 13_001, 13_001,
      json({ type: "retry", attempt: 1, error: overloaded, time: { created: 13_001 } }))
    const failed = await provider.read(`${legacyPath}#ses_legacy_failed`)
    const at = new Date(13_000 * 1000).toISOString()
    assert.deepEqual(grouped(failed.entries), [
      { kind: "assistant", at, blocks: [{ type: "text", text: "partial" }] },
      { kind: "event", id: "prt_legacy_retry", source: { harness: "opencode", record: "prt_legacy_retry" }, at, label: "Retried", detail: "attempt 1 · Overloaded", tone: "warning" },
      { kind: "event", id: "msg_legacy_failed", source: { harness: "opencode", record: "msg_legacy_failed" }, at, label: "Turn failed", detail: "Provider error", body: "Overloaded", tone: "error" },
    ], "OpenCode 1 retries within one message; an error after them failed the turn")
  }
  console.log("OpenCode markers: retried steps, completed, failed and running compactions, failed turns in both stores")

  // A record history doesn't know keeps its kind on the Thread, and records
  // it deliberately leaves out don't count.
  {
    const row = (id, type, seq, data) =>
      insertCurrent.run(id, "ses_unread", type, seq, 16_000 + seq, 16_000 + seq, json({ ...data, time: { created: 16_000 + seq } }))
    insertCurrentSession.run("ses_unread", "current-project", null, "/projects/current-root/pkg", "Unread", null, 16_000, 16_000, null)
    row("u_user", "user", 0, { text: "go", files: [], agents: [] })
    row("u_system", "system", 1, { text: "instructions" })
    row("u_model", "model-switched", 2, { model: { id: "m", providerID: "p" } })
    row("u_future", "handoff", 3, { to: "review" })
    row("u_reply", "assistant", 4, {
      content: [{ type: "text", id: "t1", text: "done" }, { type: "citation", id: "c1", url: "https://example.com" }, { type: "text", id: "t2" }],
      finish: "stop",
    })
    const read = await provider.read(`${currentPath}#ses_unread`)
    assert.deepEqual(grouped(read.entries).filter((entry) => entry.kind === "assistant").map((entry) => entry.blocks), [[{ type: "text", text: "done" }]])
    assert.deepEqual(read.unread?.map(({ kind, reason, count }) => ({ kind, reason, count })), [
      { kind: "session_message handoff", reason: "unknown", count: 1 },
      { kind: "assistant citation", reason: "unknown", count: 1 },
      { kind: "assistant text", reason: "unreadable", count: 1 },
    ])
    assert.deepEqual(read.entries.map((entry) => entry.type === "unread" ? [entry.kind, JSON.stringify(entry.record)] : entry.type), [
      "user",
      ["session_message handoff", '{"rows":[{"table":"session_message","key":{"id":"u_future"}}]}'],
      "text",
      ["assistant citation", '{"rows":[{"table":"session_message","key":{"id":"u_reply"}}]}'],
      ["assistant text", '{"rows":[{"table":"session_message","key":{"id":"u_reply"}}]}'],
    ], "an unread record stands where it was and names its row")
    assert.equal((await provider.read(`${currentPath}#ses_markers`)).unread, undefined, "system rows are left out, not unread")

    insertLegacySession.run("ses_legacy_unread", "legacy-project", null, "/projects/legacy-root/app", "Legacy unread", 17_000, 17_000, null)
    insertMessage.run("msg_unread_user", "ses_legacy_unread", 17_000, 17_000, json({ role: "user", time: { created: 17_000 } }))
    insertPart.run("prt_unread_text", "msg_unread_user", "ses_legacy_unread", 17_000, 17_000, json({ type: "text", text: "hi" }))
    insertPart.run("prt_unread_future", "msg_unread_user", "ses_legacy_unread", 17_001, 17_001, json({ type: "mention", target: "@x" }))
    insertMessage.run("msg_unread_reply", "ses_legacy_unread", 17_002, 17_002, json({ role: "assistant", time: { created: 17_002 } }))
    insertPart.run("prt_unread_start", "msg_unread_reply", "ses_legacy_unread", 17_002, 17_002, json({ type: "step-start" }))
    insertPart.run("prt_unread_answer", "msg_unread_reply", "ses_legacy_unread", 17_003, 17_003, json({ type: "text", text: "hello" }))
    insertMessage.run("msg_unread_role", "ses_legacy_unread", 17_004, 17_004, json({ role: "observer", time: { created: 17_004 } }))
    const legacyRead = await provider.read(`${legacyPath}#ses_legacy_unread`)
    assert.deepEqual(legacyRead.entries.map((entry) => entry.type === "unread" ? [entry.kind, JSON.stringify(entry.record)] : entry.type), [
      "user",
      ["part mention", '{"rows":[{"table":"part","key":{"id":"prt_unread_future"}}]}'],
      "text",
      ["message observer", '{"rows":[{"table":"message","key":{"id":"msg_unread_role"}}]}'],
    ], "each unread record stands where it was and names its row")
    assert.deepEqual(legacyRead.unread?.map(({ kind, reason, count }) => ({ kind, reason, count })), [
      { kind: "part mention", reason: "unknown", count: 1 },
      { kind: "message observer", reason: "unknown", count: 1 },
    ])
  }
  console.log("OpenCode records history doesn't know keep their kind in both stores")

  // The Plan agent has no plan tool: the reply of a Plan step that ends the
  // turn is the plan, under the id its live step reported.
  {
    const row = (id, type, seq, data) =>
      insertCurrent.run(id, "ses_plan", type, seq, 14_000 + seq, 14_000 + seq, json({ ...data, time: { created: 14_000 + seq } }))
    insertCurrentSession.run("ses_plan", "current-project", null, "/projects/current-root/pkg", "Plan", null, 14_000, 14_000, null)
    row("p_user", "user", 0, { text: "plan it", files: [], agents: [] })
    row("p_look", "assistant", 1, { agent: "plan", content: [{ type: "text", id: "t0", text: "Looking around." }], finish: "tool-calls" })
    row("p_plan", "assistant", 2, { agent: "plan", content: [{ type: "reasoning", id: "r1", text: "weighing" }, { type: "text", id: "t1", text: "# Plan\n" }, { type: "text", id: "t2", text: "1. Do it." }], finish: "stop" })
    row("p_build", "assistant", 3, { agent: "build", content: [{ type: "text", id: "t3", text: "Built." }], finish: "stop" })
    const planned = await provider.read(`${currentPath}#ses_plan`)
    assert.deepEqual(planned.entries.filter((entry) => entry.type !== "user").map((entry) => entry.type === "proposed-plan" ? proposedPlan(entry) : [entry.id, entry.type, entry.text]), [
      ["p_look:0", "text", "Looking around."],
      ["p_plan:reasoning:0", "thinking", "weighing"],
      { type: "proposed-plan", id: "opencode:p_plan", text: "# Plan\n\n1. Do it.", status: "proposed" },
      ["p_build:0", "text", "Built."],
    ], "only a Plan step that ends its turn is a plan; its reply shows as the card")

    insertLegacySession.run("ses_legacy_plan", "legacy-project", null, "/projects/legacy-root/app", "Legacy plan", 15_000, 15_000, null)
    insertMessage.run("msg_legacy_plan", "ses_legacy_plan", 15_000, 15_000, json({ role: "assistant", agent: "plan", finish: "stop", time: { created: 15_000 } }))
    insertPart.run("prt_legacy_plan", "msg_legacy_plan", "ses_legacy_plan", 15_000, 15_000, json({ type: "text", text: "# Legacy plan" }))
    const legacyPlan = await provider.read(`${legacyPath}#ses_legacy_plan`)
    assert.deepEqual(grouped(legacyPlan.entries)[0].blocks, [{ type: "proposed-plan", id: "opencode:msg_legacy_plan", text: "# Legacy plan", status: "proposed" }])
  }
  console.log("OpenCode plans read as the cards the live session showed, in both stores")

  // A store OpenCode 2 created itself has session_v2 and session_message
  // and none of v1's tables.
  const freshHome = join(home, "fresh-v2")
  const freshRoot = join(freshHome, ".local", "share", "opencode")
  await mkdir(freshRoot, { recursive: true })
  const fresh = new DatabaseSync(join(freshRoot, "opencode.db"))
  try {
    fresh.exec(`
      CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT NOT NULL, name TEXT, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL);
      CREATE TABLE session_v2 (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, parent_id TEXT, directory TEXT NOT NULL, title TEXT NOT NULL, model TEXT, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, time_archived INTEGER);
      CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);
      INSERT INTO project VALUES ('global', '/', NULL, 1, 1);
      INSERT INTO session_v2 VALUES ('ses_fresh', 'global', NULL, '/work', 'Plan the billing migration', NULL, 1000, 2000, NULL);
    `)
    fresh.prepare("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      "msg_fresh", "ses_fresh", "user", 1, 1500, 1500,
      json({ text: "Plan the billing migration", files: [], agents: [], time: { created: 1500 } })
    )
    const freshProvider = new OpenCodeProvider(nativeStores, freshHome, {})
    const [freshFile, ...others] = await freshProvider.discover()
    assert.equal(others.length, 0)
    assert.ok(freshFile, "a store OpenCode 2 created lists its sessions")
    const freshRef = await freshProvider.peek(freshFile)
    assert.equal(freshRef?.nativeId, "ses_fresh")
    assert.equal(freshRef.title, "Plan the billing migration")
    console.log("OpenCode 2 store without v1 tables lists its sessions")

    fresh.exec("INSERT INTO session_v2 VALUES ('ses_imported', 'global', NULL, '/work', 'Imported', NULL, 3000, 3000, NULL)")
    fresh.prepare("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      "msg_imported", "ses_imported", "assistant", 1, 3000, 3000,
      json({ agent: "build", model: OPENCODE_IMPORTED_MODEL, content: [{ type: "text", text: "Imported answer." }], finish: "stop", time: { created: 3000, completed: 3000 } })
    )
    const imported = await freshProvider.read(`${join(freshRoot, "opencode.db")}#v2:ses_imported`)
    assert.equal(imported.ref.model, undefined, "Mako's import marker is not a model the session continues on")
    assert.equal(imported.ref.settings?.model, undefined)
    assert.equal(imported.entries[0].model, undefined)
    console.log("OpenCode sessions Mako imported show no model until OpenCode answers")
  } finally { fresh.close() }

  console.log("OpenCode provider tests clean: V1, V2, projected sessions, roots, metadata, tools, reasoning, usage, interruption, compaction, isolation, and follower diffs verified.")
} finally {
  legacy.close()
  current.close()
  rmSync(home, { recursive: true, force: true })
}
