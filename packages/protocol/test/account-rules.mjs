import assert from "node:assert/strict"
import { test } from "node:test"
import { AccountRulesSchema, AccountRulesWritesSchema, accountRulesPath, projectKey, rulesForProject, trustKey } from "../dist/account-rules.js"
import { applyPreferenceWrites } from "../dist/preferences.js"

const APP = "github.com/acme/app"
const WEB = "github.com/acme/app/packages/web"
const entry = (value, at = 1, op = "a") => ({ value, at, op })
const lesson = (scope, project, topic) => ({ scope, ...(project && { project }), topic, lesson: `${topic} applies`, savedAt: 1, confirmedAt: 1 })

test("a project is its repository and the folder in it, never a path", () => {
  assert.equal(projectKey("https://github.com/Acme/App.git", ""), APP)
  assert.equal(projectKey("https://github.com/acme/app", "/packages/web/"), WEB)
  assert.equal(projectKey("git@github.com:acme/app.git", ""), undefined)
  assert.equal(accountRulesPath("u 1"), "/v1/accounts/u%201/rules")
})

test("each entry holds what its name says", () => {
  assert.ok(AccountRulesSchema.safeParse({ you: entry("Be brief."), [`shared:${APP}`]: entry(null), "memory:m-1": entry(lesson("you", undefined, "tests")) }).success)
  assert.ok(!AccountRulesSchema.safeParse({ "you:/Users/me/app": entry("x") }).success, "a path is no project")
  assert.ok(!AccountRulesSchema.safeParse({ "memory:m-1": entry("text") }).success, "a lesson is an object")
  assert.ok(!AccountRulesSchema.safeParse({ "memory:m-1": entry(lesson("folder", undefined, "x")) }).success, "a project's lesson names it")
  assert.ok(!AccountRulesSchema.safeParse({ you: entry("x".repeat(8_001)) }).success)
  assert.ok(!AccountRulesWritesSchema.safeParse({ rules: {}, extra: 1 }).success)
})

test("a Thread reads the person's layers, its project's, and the lessons for either", () => {
  const rules = {
    you: entry("Be brief."),
    [`you:${APP}`]: entry("Run the suite."),
    [`shared:${APP}`]: entry(""),
    [`shared:${WEB}`]: entry("Web only."),
    "memory:a": entry(lesson("you", undefined, "everywhere")),
    "memory:b": entry(lesson("folder", APP, "app")),
    "memory:c": entry(lesson("folder", WEB, "web")),
    "memory:d": entry(null),
  }
  const read = rulesForProject(rules, APP)
  assert.deepEqual({ ...read, memories: read.memories.map((memory) => memory.topic) }, { you: "Be brief.", youInProject: "Run the suite.", memories: ["everywhere", "app"] })
  assert.deepEqual(rulesForProject(rules, undefined).memories.map((memory) => memory.topic), ["everywhere"])
})

test("a removal is an entry, so a device that still holds it doesn't put it back", () => {
  const held = { "memory:a": entry(lesson("you", undefined, "old"), 10, "x") }
  const { preferences } = applyPreferenceWrites(held, { "memory:a": entry(null, 20, "y") }, 100)
  assert.equal(applyPreferenceWrites(preferences, { "memory:a": entry(lesson("you", undefined, "old"), 10, "x") }, 100).preferences["memory:a"].value, null)
})

test("a harness's trust is kept by repository, read by every folder of it, and only as true", () => {
  assert.equal(trustKey("grok", WEB), `trust:grok:${APP}`)
  assert.ok(AccountRulesSchema.safeParse({ [`trust:grok:${APP}`]: entry(true), [`trust:claude-code:${APP}`]: entry(null) }).success)
  assert.ok(!AccountRulesSchema.safeParse({ [`trust:grok:${APP}`]: entry(false) }).success, "a decline isn't kept")
  assert.ok(!AccountRulesSchema.safeParse({ [`trust:grok:${WEB}`]: entry(true) }).success, "trust names a repository, not a folder in it")
  const rules = { [`trust:grok:${APP}`]: entry(true), "trust:grok:github.com/acme/other": entry(true), [`trust:devin:${APP}`]: entry(null) }
  assert.deepEqual(rulesForProject(rules, WEB).trusted, ["grok"])
  assert.equal(rulesForProject(rules, undefined).trusted, undefined)
  assert.equal(rulesForProject({}, APP).trusted, undefined)
})

test("device renewals are negotiated and absent on the original strict wire", async () => {
  const { DeviceSignInsReadSchema, DeviceSignInsWriteSchema } = await import("../dist/device-sign-ins.js")
  const oldRead = { revision: null, mine: null, peers: [] }
  const oldWrite = { expected: null, revision: crypto.randomUUID(), entries: [] }
  assert.deepEqual(DeviceSignInsReadSchema.parse(oldRead), oldRead)
  assert.deepEqual(DeviceSignInsWriteSchema.parse(oldWrite), oldWrite)
  const grant = crypto.randomUUID()
  assert.ok(!DeviceSignInsWriteSchema.safeParse({ ...oldWrite, renewals: [{ index: 0, grant }] }).success)
  assert.ok(!DeviceSignInsReadSchema.safeParse({ ...oldRead, renewals: [{ grant, stage: grant }] }).success)
})

test("only the account supplies writers, outside the strict lesson and the machine snapshot", async () => {
  const { AccountRulesAnswerSchema, memoryWriters, memoryOperation } = await import("../dist/account-rules.js")
  const key = "memory:m"
  const original = "11111111-1111-4111-8111-111111111111"
  const editor = "22222222-2222-4222-8222-222222222222"
  const value = lesson("you", undefined, "tests")
  const rules = { [key]: entry(value, 1, memoryOperation("a", "created")) }
  assert.deepEqual(AccountRulesSchema.parse(rules), rules)
  const writers = memoryWriters({ rules: {}, revision: 0 }, rules, original)
  assert.deepEqual(writers, { [key]: { original, editor: original } })
  const held = AccountRulesAnswerSchema.parse({ rules, revision: 1, writers })
  assert.equal(AccountRulesWritesSchema.safeParse({ rules, writers }).success, false)
  assert.deepEqual(rulesForProject(held.rules, APP), { memories: [value] })
  const edit = (op, change) => memoryWriters(held, { [key]: entry({ ...value, ...change }, 2, op) }, editor)
  assert.deepEqual(edit("old", { lesson: "manual" }), { [key]: { original } })
  assert.deepEqual(edit("old", { confirmedAt: 2 }), writers)
  assert.deepEqual(edit(memoryOperation("b", "created"), { lesson: "collision" }), { [key]: { original, editor } })
  assert.deepEqual(edit(memoryOperation("b", "created"), { savedAt: 2, lesson: "independent" }), { [key]: { original: editor, editor } })
  assert.deepEqual(edit(memoryOperation("b", "edited"), {}), { [key]: { original, editor } })
  assert.deepEqual(memoryWriters(held, { [key]: entry(null) }, editor), {})
})
