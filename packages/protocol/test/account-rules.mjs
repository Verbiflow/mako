import assert from "node:assert/strict"
import { test } from "node:test"
import { AccountRulesSchema, AccountRulesWritesSchema, accountRulesPath, projectKey, rulesForProject } from "../dist/account-rules.js"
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
