import assert from "node:assert/strict"
import { test } from "node:test"
import { ProjectApexReplySchema, ProjectApexRequestSchema, projectApexPath } from "../dist/project-apex.js"

test("Project Apex creation has a portable key and a separate confirmation", () => {
  assert.equal(projectApexPath("one/two"), "/v1/accounts/one%2Ftwo/project-apex")
  const reserve = { kind: "reserve", project: "github.com/acme/app/..", generation: 0, op: crypto.randomUUID(), conversationId: crypto.randomUUID() }
  assert.deepEqual(ProjectApexRequestSchema.parse(reserve), reserve)
  for (const patch of [{ project: "/local" }, { project: "github.com/acme/app/../other" }, { deviceId: crypto.randomUUID() }, { kind: "confirm" }, { generation: -1 }]) {
    assert.equal(ProjectApexRequestSchema.safeParse({ ...reserve, ...patch }).success, false)
  }
  const state = { kind: "reserved", generation: 1, conversationId: reserve.conversationId, deviceId: crypto.randomUUID() }
  assert.deepEqual(ProjectApexReplySchema.parse({ state }), { state })
  assert.equal(ProjectApexReplySchema.safeParse({ state: { ...state, kind: "confirmed" } }).success, false)
  assert.equal(ProjectApexReplySchema.safeParse({ state: { kind: "released", generation: 0 } }).success, false)
})

test("only a confirmed owner may report a replacement origin", () => {
  const owner = { deviceId: crypto.randomUUID(), conversationId: crypto.randomUUID(), generation: 5 }
  const placement = { session: crypto.randomUUID(), threadId: crypto.randomUUID(), placement: 2 }
  const replacement = { deviceId: crypto.randomUUID(), generation: 2 }
  const state = { ...owner, ...placement, kind: "confirmed", replacement }
  assert.deepEqual(ProjectApexReplySchema.parse({ state }), { state })
  assert.equal(ProjectApexReplySchema.safeParse({ state: { ...state, replacement: { ...replacement, generation: 0 } } }).success, false)
  assert.equal(ProjectApexReplySchema.safeParse({ state: { ...owner, kind: "reserved", replacement } }).success, false)
  const confirm = { project: "github.com/acme/app", kind: "confirm", ...placement, conversationId: owner.conversationId, generation: 3, op: crypto.randomUUID() }
  assert.deepEqual(ProjectApexRequestSchema.parse(confirm), confirm)
  assert.equal(ProjectApexRequestSchema.safeParse({ ...confirm, replacement }).success, false)
})
