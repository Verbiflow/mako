import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ProjectEnrollment, directionId, participants } from "@mako/host/conversations/project-enrollment"
import type { ProjectMailRequest } from "@mako/host/contracts/project-coordination"

const root = mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "enrollment-"))
const pin = (device: string) => ({ device, thread: randomUUID(), session: randomUUID(), generation: 1 })
const first = pin(randomUUID())
const second = pin(randomUUID())
const third = pin(first.device)
const fourth = pin(first.device)
const choices = [first, second, third, fourth].map(pin => ({ pin, title: "Thread" }))
const project = "example.com/one"
const owner = "synthetic"
const file = join(root, "grants.json")
let store = new ProjectEnrollment(file)
const read = { action: "read", threadId: first.thread } as const
const manage = (request: ProjectMailRequest, name = project, account: string | undefined = owner) =>
  store.update(request, account, first.device, name, choices, false)
try {
  const initial = manage(read)
  assert.ok(store.empty)
  assert.deepEqual(initial.grants, [])
  assert.ok(!existsSync(file))
  const allow = { ...read, action: "allow", revision: initial.revision, from: initial.choices[0].id, to: initial.choices[1].id } as const
  assert.throws(() => manage(allow, project, "different"))
  assert.throws(() => manage(allow, "example.com/other"))
  assert.throws(() => manage({ ...allow, from: allow.to }))
  choices[0].pin.generation++
  assert.throws(() => manage(allow))
  choices[0].pin.generation--
  const saved = manage(allow)
  assert.throws(() => manage(allow))
  const another = manage(read, "example.com/other")
  manage({ ...allow, revision: another.revision, from: another.choices[2].id, to: another.choices[3].id }, "example.com/other")
  store = new ProjectEnrollment(file)
  assert.deepEqual(manage(read), saved)
  assert.equal(store.forThread(owner, first.device, third.thread)?.projectId, "example.com/other")
  assert.equal(store.forThread(undefined, first.device, first.thread), undefined)
  assert.equal(store.forThread(owner, second.device, first.thread), undefined)
  const policy = store.forThread(owner, first.device, first.thread)
  assert.ok(policy)
  assert.deepEqual(participants(policy), [first, second])
  assert.notEqual(directionId(project, first, second), directionId(project, second, first))
  assert.notEqual(directionId(project, first, second), directionId(project, first, { ...second, generation: 2 }))
  const other = new ProjectEnrollment(join(root, "other.json"))
  const view = other.update(read, owner, second.device, project, choices, false)
  other.update({ ...allow, revision: view.revision, from: view.choices[0].id, to: view.choices[1].id }, owner, second.device, project, choices, false)
  const remote = other.forThread(owner, second.device, second.thread)
  assert.ok(remote)
  assert.notEqual(policy.enrollment, remote.enrollment)
  assert.deepEqual(policy.grants, remote.grants)
  const revoked = manage({ ...read, action: "revoke", revision: saved.revision })
  store = new ProjectEnrollment(file)
  assert.equal(store.forThread(owner, first.device, first.thread), undefined)
  assert.ok(store.forThread(owner, first.device, third.thread))
  assert.throws(() => manage(allow))
  manage({ ...allow, revision: revoked.revision })
  assert.notEqual(store.forThread(owner, first.device, first.thread)?.enrollment, policy.enrollment)
  writeFileSync(file, "{")
  assert.ok(new ProjectEnrollment(file).empty)
  console.log("No default grants, scoped approvals, account and device changes, stale edits, multiple projects and restart passed")
} finally {
  rmSync(root, { recursive: true, force: true })
}
