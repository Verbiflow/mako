import assert from "node:assert/strict"
import { mkdtemp, rm, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { openCodeHistorySealed, openCodeSessionOpens, readOpenCodeResumeRecord } from "@mako/host/harnesses/opencode/resume-store"
import { resumeVerdict, type NativeResumeReader } from "@mako/host/harnesses/native-continuation"
import { resumable, type ProviderBinding } from "@mako/host/contracts/conversation-control"
import type { ProviderProcessProbe } from "@mako/host/threads/harnesses"
import { sameNativeSource } from "@mako/host/harnesses/native-source"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import { createOpenCodeDriver, openCodeForkBoundary, openCodeForkUnderWatch, openCodeSessionMessages } from "@mako/host/harnesses/opencode/live-driver"
import { OpenCodeServers } from "@mako/host/harnesses/opencode/servers"
import { errorMessage } from "@mako/host/base/error-message"
import { locateOpenCodeSession, verifyOpenCodeSession } from "@mako/host/harnesses/opencode/installation"
import { NativeStores, type ReadOnlyOpenOptions } from "@mako/sessions/read-only-sqlite"

const nativeStores = new NativeStores(false)

const providerHost = createHarnessHost(detachedHarnessContext(nativeStores))

const servers = new OpenCodeServers()

const root = await mkdtemp(join(tmpdir(), "mako-opencode-resume-"))
const idle: ProviderProcessProbe = { provider: "opencode", probe: async () => ({ kind: "available", sessions: [] }) }
const read: NativeResumeReader = async binding => readOpenCodeResumeRecord(nativeStores, binding.path!, binding.nativeId!)
try {
  for (const layout of ["legacy", "mixed-v2", "current"] as const) {
    const path = join(root, layout === "current" ? "opencode-next.db" : `${layout}.db`)
    const db = new DatabaseSync(path)
    try {
      const table = layout === "mixed-v2" ? "session_v2" : "session"
      db.exec(`CREATE TABLE ${table} (id TEXT PRIMARY KEY, title TEXT);
        CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, data TEXT);
        CREATE TABLE part (id TEXT PRIMARY KEY, session_id TEXT, data TEXT);
        CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, data TEXT);
        CREATE TABLE session_pending (id TEXT PRIMARY KEY, session_id TEXT);
        CREATE TABLE session_inbox (id TEXT PRIMARY KEY, session_id TEXT);`)
      db.prepare(`INSERT INTO ${table} VALUES (?, ?)`).run("ses_one", "First")
      db.prepare(`INSERT INTO ${table} VALUES (?, ?)`).run("ses_other", "Other")
      const content = layout === "legacy" ? "part" : "session_message"
      db.prepare(`INSERT INTO ${content} VALUES (?, ?, ?)`).run("msg_one", "ses_one", "original content")
      const binding: ProviderBinding = { id: "fixture", provider: "opencode", nativeId: "ses_one", path: `${path}#${layout === "mixed-v2" ? "v2:" : ""}ses_one`, includesBase: true, coveredBlocks: 1 }
      const initial = await read(binding)
      if (layout === "legacy") {
        assert.equal(initial.kind, "unavailable")
        if (initial.kind === "unavailable") assert.match(initial.reason, /v1 sessions are no longer supported/)
        continue
      }
      assert.equal(initial.kind, "available", layout)
      const alias = join(root, `${layout}-alias.db`)
      await symlink(path, alias)
      const aliasPath = `${alias}#${layout === "mixed-v2" ? "v2:" : ""}ses_one`
      assert.deepEqual(await read({ ...binding, path: aliasPath }), initial, "DB aliases preserve schema and native source evidence")
      const driver = providerHost.liveDrivers.get("opencode")!
      assert.equal(await sameNativeSource(driver, binding.path!, aliasPath, binding.nativeId), true)
      assert.equal(await sameNativeSource(driver, binding.path!, `${alias}#v2:ses_other`, binding.nativeId), false, "a matching physical DB cannot authorize another native record")
      assert.equal(await sameNativeSource(driver, binding.path!, `${alias}#v2:ses_one`, binding.nativeId), layout === "mixed-v2", "schema namespaces cannot collapse into one identity")
      assert.equal((await resumeVerdict(binding, idle)).kind, "unavailable", "the former generic file fallback cannot read a database-row locator")
      assert.deepEqual(await resumeVerdict(binding, idle, read), { kind: "resumable", record: "unknown" })
      assert.equal(resumable(await resumeVerdict(binding, idle, read), "same"), false)
      binding.checkpoint = initial.checkpoint
      assert.deepEqual(await resumeVerdict(binding, idle, read), { kind: "resumable", record: "same" })
      db.prepare(`INSERT INTO ${content} VALUES (?, ?, ?)`).run("msg_other", "ses_other", "unrelated change")
      assert.deepEqual(await read(binding), initial, "another session's write must not change this checkpoint")
      db.prepare(`UPDATE ${content} SET data=? WHERE id=?`).run("modified content", "msg_one")
      assert.deepEqual(await resumeVerdict(binding, idle, read), { kind: "resumable", record: "moved" }, "same-count edits must change history evidence")
      assert.equal((await read({ ...binding, nativeId: "ses_wrong" })).kind, "unavailable")
      assert.equal((await read({ ...binding, nativeId: "ses_missing", path: `${path}#${layout === "mixed-v2" ? "v2:" : ""}ses_missing` })).kind, "unavailable")
      for (const state of ["active", "open"] as const) {
        assert.equal((await resumeVerdict(binding, { ...idle, probe: async () => ({ kind: "available", sessions: [{ nativeId: "ses_one", status: state }] }) }, read)).kind, "held")
      }
      // Only a holder seen holds: no probe, or one that can't answer, is no evidence another program has it.
      assert.equal((await resumeVerdict(binding, undefined, read)).kind, "resumable")
      assert.equal((await resumeVerdict(binding, { ...idle, probe: async () => ({ kind: "unavailable", reason: "failed" }) }, read)).kind, "resumable")
      for (const pending of ["session_pending", "session_inbox"]) {
        db.prepare(`INSERT INTO ${pending} VALUES (?, ?)`).run("pending", "ses_one")
        assert.equal((await read(binding)).kind, "unavailable", "native admitted input must be reconciled before loading")
        db.exec(`DELETE FROM ${pending}`)
      }
      if (layout === "mixed-v2") {
        const located = createOpenCodeDriver({ stores: nativeStores, servers, approvalRoot: async () => root })
        const resume = located.resume
        assert.ok(resume.kind === "native" && resume.locate)
        assert.equal(await resume.locate({ ...binding, path: undefined }, root, { OPENCODE_DB: path }), binding.path, "a binding that lost its path finds its record by native ID in the configured store")
        await assert.rejects(resume.locate({ ...binding, path: undefined, nativeId: "ses_missing" }, root, { OPENCODE_DB: path }), /could not be resolved/)
        db.prepare("INSERT INTO session_inbox VALUES (?, ?)").run("starting", "ses_one")
        assert.equal(await locateOpenCodeSession(nativeStores, "ses_one", { OPENCODE_DB: path }), binding.path, "a session OpenCode is still starting, with an input waiting, is found where it lives")
        await assert.rejects(verifyOpenCodeSession(nativeStores, "ses_one", undefined, { OPENCODE_DB: path }), /inputs awaiting execution/, "but is not loaded over that input")
        db.exec("DELETE FROM session_inbox")
        assert.equal(await verifyOpenCodeSession(nativeStores, "ses_one", undefined, { OPENCODE_DB: path }), binding.path)
        // Opening reads whether the session loads, never its history: only a checkpoint hashes that.
        const statements: string[] = []
        class Recording extends NativeStores {
          override open(database: string, options?: ReadOnlyOpenOptions) {
            const opened = super.open(database, options)
            const prepare = opened.prepare.bind(opened)
            opened.prepare = (sql: string) => { statements.push(sql); return prepare(sql) }
            return opened
          }
        }
        assert.deepEqual(openCodeSessionOpens(new Recording(false), binding.path!, "ses_one"), { kind: "opens" })
        assert.ok(statements.length > 0 && statements.every(sql => !sql.includes("session_message")), "opening never reads the session's messages")
        statements.length = 0
        assert.equal(readOpenCodeResumeRecord(new Recording(false), binding.path!, "ses_one").kind, "available")
        assert.ok(statements.some(sql => sql.includes("session_message")), "a checkpoint still reads them")
        db.prepare("INSERT INTO session_pending VALUES (?, ?)").run("waiting", "ses_one")
        assert.equal(openCodeSessionOpens(nativeStores, binding.path!, "ses_one").kind, "unavailable", "and opening still refuses a session with an input waiting")
        db.exec("DELETE FROM session_pending")
      }
    } finally { db.close() }
  }
  assert.equal(readOpenCodeResumeRecord(nativeStores, "/missing.db#%zz", "ses_one").kind, "unavailable")
  const turns = [
    { id: "a0", type: "agent-switched" }, { id: "u1", type: "user" }, { id: "r1", type: "assistant" },
    { id: "a1", type: "agent-switched" }, { id: "s1", type: "synthetic" }, { id: "u2", type: "user" }, { id: "r2", type: "assistant" },
  ]
  assert.deepEqual(openCodeForkBoundary(turns, "u1"), "a1", "a fork keeps its turn and drops the switches that opened the next one")
  assert.deepEqual(openCodeForkBoundary(turns, "u2"), undefined, "a fork from the last turn keeps the whole session")
  assert.deepEqual(openCodeForkBoundary([{ id: "u1", type: "user" }, { id: "u2", type: "user" }], "u1"), "u2", "a turn with no answer yet still ends at the next one")
  assert.throws(() => openCodeForkBoundary(turns, "u9"), /not in OpenCode's session/)
  const steered = [
    { id: "u1", type: "user" }, { id: "r1", type: "assistant" }, { id: "t1", type: "user" }, { id: "r1b", type: "assistant" },
    { id: "a1", type: "agent-switched" }, { id: "u2", type: "user" }, { id: "r2", type: "assistant" },
  ]
  assert.deepEqual(openCodeForkBoundary(steered, "u1", 1), "a1", "a fork keeps the message steered into its turn")
  assert.deepEqual(openCodeForkBoundary(steered.slice(0, 4), "u1", 1), undefined, "a steered last turn keeps the whole session")
  // OpenCode names a next page even after the last, and refuses a cursor sent with an order.
  const stored = Array.from({ length: 450 }, (_, index) => ({ id: `m${index}`, type: index % 2 ? "assistant" : "user" }))
  const pages: unknown[] = []
  const list = async (input: { order?: string; limit: number; cursor?: string }) => {
    pages.push(input)
    if (input.cursor && input.order) throw { _tag: "InvalidCursorError", message: "Cursor cannot be combined with order" }
    const start = input.cursor ? Number(input.cursor) : 0
    return { data: stored.slice(start, start + input.limit), cursor: { next: String(start + input.limit) } }
  }
  assert.deepEqual((await openCodeSessionMessages(list, "ses_one")).map(message => message.id), stored.map(message => message.id), "every page, in order")
  assert.equal(pages.length, 3, "and no page after a short one")
  // The page read is a startup step of its own, begun before the first page, and the fork is the next step.
  const order: string[] = []
  let pending: string | undefined
  const watched = async <T>(name: string, work: Promise<T>): Promise<T> => {
    assert.equal(pending, undefined, "one startup step at a time")
    pending = name
    order.push(name)
    try { return await work } finally { pending = undefined }
  }
  const forked = await openCodeForkUnderWatch(
    watched,
    async (input) => {
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(pending, "fork history", "a page that has not come back is under its own step")
      assert.equal(input.sessionID, "ses_one")
      return { data: [{ id: "u1", type: "user" }, { id: "r1", type: "assistant" }, { id: "u2", type: "user" }], cursor: { next: null } }
    },
    async (before) => {
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(pending, "session", "the fork's answer is under the next step")
      assert.equal(before, "u2")
      return "forked"
    },
    { nativeId: "ses_one", runId: "u1" },
  )
  assert.equal(forked, "forked")
  assert.deepEqual(order, ["fork history", "session"])
  assert.equal(errorMessage({ error: { _tag: "InvalidCursorError", message: "Cursor cannot be combined with order" } }), "Cursor cannot be combined with order", "a tagged rejection says what it was")

  // Messages shaped as OpenCode 2.0.1 keeps them: Console's sealed reasoning is `state.reasoningEncryptedContent`.
  const sealedPath = join(root, "sealed.db")
  const sealedDb = new DatabaseSync(sealedPath)
  try {
    sealedDb.exec("CREATE TABLE session_v2 (id TEXT PRIMARY KEY); CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, data TEXT)")
    const answer = (providerID: string, sealed: string) => JSON.stringify({ model: { id: "m", providerID }, content: [{ type: "text", text: "ok" }, { type: "reasoning", text: "", state: { itemId: "rs_1", reasoningEncryptedContent: sealed } }] })
    const insert = sealedDb.prepare("INSERT INTO session_message VALUES (?, ?, ?, ?, ?)")
    insert.run("u1", "ses_open", "user", 1, "{}")
    insert.run("r1", "ses_open", "assistant", 2, answer("openai", "gAAAA"))
    insert.run("u2", "ses_open", "user", 3, "{}")
    insert.run("r2", "ses_open", "assistant", 4, answer("opencode", "gAAAA"))
    insert.run("e1", "ses_empty", "user", 1, "{}")
    insert.run("f1", "ses_empty", "assistant", 2, answer("opencode", ""))
    const at = (nativeId: string) => `${sealedPath}#v2:${nativeId}`
    assert.equal(openCodeHistorySealed(nativeStores, at("ses_open"), "ses_open", "u1"), false, "a fork before Console's answer copies none of its reasoning; another provider's reasoning isn't sealed to the session")
    assert.equal(openCodeHistorySealed(nativeStores, at("ses_open"), "ses_open", "u1", 1), true, "with u2 steered into the first turn, the fork copies Console's answer to it")
    assert.equal(openCodeHistorySealed(nativeStores, at("ses_open"), "ses_open", "u2"), true, "a fork through Console's answer would copy reasoning it sealed to this session")
    assert.equal(openCodeHistorySealed(nativeStores, at("ses_open"), "ses_open", "missing"), true, "a run the store doesn't name checks the whole session")
    assert.equal(openCodeHistorySealed(nativeStores, at("ses_empty"), "ses_empty", "e1"), false, "reasoning with nothing sealed forks")
    assert.equal(openCodeHistorySealed(nativeStores, `${sealedPath}#ses_open`, "ses_open", "u2"), false, "a v1 locator never reads v2 rows")
  } finally { sealedDb.close() }
  console.log("OpenCode recovery: three store layouts, matching identity, consistent session-scoped fingerprints, old/moved history, ownership, native pending-input refusal, lookup by native ID, fork boundaries and Console-sealed history")
} finally { await rm(root, { recursive: true, force: true }) }
