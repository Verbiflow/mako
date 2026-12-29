import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { applyProjectChange, ProjectChangeSchema, type ProjectState } from "../packages/protocol/src/project-coordination.js"

const first = randomUUID(), second = randomUUID()
const empty: ProjectState = { version: 0, claims: [], evidence: [], decisions: [] }
const claim = { kind: "claim", expectedVersion: 0, id: "editor", path: "src/editor" } as const
const held = applyProjectChange(empty, first, claim, 1)
assert.throws(() => applyProjectChange(held, first, claim, 2), /changed/)
assert.throws(() => applyProjectChange(held, second, { ...claim, id: "nested", expectedVersion: 1, path: "src/editor/file" }, 2), /claimed/)
assert.throws(() => applyProjectChange(held, second, { kind: "release", id: claim.id, expectedVersion: 1 }, 3), /owner/)
for (const path of ["/tmp", "../escape", "C:/escape", "a//b", "a\\b", "./file"])
  assert.equal(ProjectChangeSchema.safeParse({ ...claim, path }).success, false)
