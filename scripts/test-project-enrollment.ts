import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ProjectEnrollment, directionId } from "@mako/host/conversations/project-enrollment"

const root = mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "enrollment-"))
const pin = (device: string) => ({ device, thread: randomUUID(), session: randomUUID(), generation: 1 })
const first = pin(randomUUID())
const second = pin(randomUUID())
const third = pin(first.device)
const project = "example.com/one"
const owner = "synthetic"
const file = join(root, "grants.json")
let store = new ProjectEnrollment(file)
const here = () => store.project(owner, first.device, project)
const change = (action: "enable" | "revoke", revision = here().view.revision) =>
  store.update({ action, revision, threadId: first.thread }, owner, first.device, project)
try {
  const original = here()
  assert.ok(original.permits(first, second))
  assert.ok(original.permits(second, first))
  assert.ok(original.permits(third, first))
  assert.ok(!original.permits(first, first))
  assert.equal(existsSync(file), false)
  store = new ProjectEnrollment(file)
  assert.equal(here().enrollment, original.enrollment)
  const active = here()
  const off = change("revoke")
  assert.ok(!active.permits(first, second))
  assert.throws(() => change("enable", original.view.revision))
  store = new ProjectEnrollment(file)
  assert.deepEqual(here().view, off)
  assert.ok(!here().permits(first, third))
  for (const other of [store.project(owner, first.device, "other"), store.project("other", first.device, project),
    store.project(owner, second.device, project)]) {
    assert.ok(other.view.enabled)
    assert.notEqual(other.enrollment, original.enrollment)
    assert.throws(() => change("enable", other.view.revision))
  }
  change("enable")
  assert.notEqual(here().enrollment, original.enrollment)
  assert.ok(here().permits(first, third))
  assert.notEqual(directionId(project, first, second), directionId(project, second, first))
  const legacy = { scope: here().scope, projectId: project, revision: randomUUID(), enrollment: randomUUID() }
  writeFileSync(file, JSON.stringify([{ ...legacy, grants: [{ from: first, to: second }] }]))
  store = new ProjectEnrollment(file)
  assert.ok(here().view.restricted)
  assert.ok(here().permits(first, second))
  assert.ok(!here().permits(second, first))
  assert.ok(!here().permits(first, { ...second, generation: 2 }))
  change("revoke")
  assert.deepEqual(here().policy?.grants, [])
  store = new ProjectEnrollment(file)
  change("enable")
  assert.ok(here().permits(first, second))
  assert.ok(!here().permits(first, third))
  writeFileSync(file, JSON.stringify([{ ...legacy, grants: [] }]))
  store = new ProjectEnrollment(file)
  assert.ok(!here().view.enabled)
  writeFileSync(file, "invalid")
  store = new ProjectEnrollment(file)
  assert.ok(!here().view.enabled)
  assert.throws(() => change("enable"))
  console.log("Project defaults, isolation, legacy restrictions, revocation and restart passed")
} finally {
  rmSync(root, { recursive: true, force: true })
}
