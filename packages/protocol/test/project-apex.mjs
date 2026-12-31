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
