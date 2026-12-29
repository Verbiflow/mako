import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { applyProjectChange, ProjectChangeSchema, type ProjectState } from "@mako/protocol/project-coordination"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ProjectCoordinationStore } from "@mako/host/workspaces/project-coordination"
import { createMakoBridge } from "@mako/host/contracts/renderer-bridge"
import { hostCallReplay } from "@mako/host/contracts/host-call-policy"
import { compactionWorld } from "./lib/compaction-world.ts"

const first = randomUUID(), second = randomUUID()
const empty: ProjectState = { version: 0, claims: [], evidence: [], decisions: [] }
const claim = { kind: "claim", expectedVersion: 0, id: "editor", path: "src/editor" } as const
const held = applyProjectChange(empty, first, claim, 1)
assert.throws(() => applyProjectChange(held, first, claim, 2), /changed/)
assert.throws(() => applyProjectChange(held, second, { ...claim, id: "nested", expectedVersion: 1, path: "src/editor/file" }, 2), /claimed/)
const mixed = applyProjectChange(empty, first, { ...claim, path: "Render/Café" }, 1)
for (const path of ["render/Café", "RENDER/Cafe\u0301/file", "render"])
  assert.throws(() => applyProjectChange(mixed, second, { ...claim, id: "different", expectedVersion: 1, path }, 2), /claimed/)
assert.equal(mixed.claims[0]?.path, "Render/Café")
assert.throws(() => applyProjectChange(held, second, { kind: "release", id: claim.id, expectedVersion: 1 }, 3), /owner/)
for (const path of ["/tmp", "../escape", "C:/escape", "a//b", "a\\b", "./file"])
  assert.equal(ProjectChangeSchema.safeParse({ ...claim, path }).success, false)

const root = await mkdtemp(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "project-"))
try {
  const nested = randomUUID(), peer = randomUUID(), other = randomUUID()
  const rows = [
    { threadId: first, title: "First", folder: "main", sessionId: randomUUID() },
    { threadId: second, title: "Child", parentThreadId: first, folder: "worktree" },
    { threadId: nested, title: "Nested", parentThreadId: second, folder: "worktree" },
    { threadId: peer, title: "Independent", folder: "main" },
    { threadId: other, title: "Other", folder: "other" },
  ]
  let owner = "account-a"
  const source = {
    owner: () => owner,
    listed: () => rows,
    identities: async () => ({ main: "git.example.com/example/app", worktree: "git.example.com/example/app", other: "git.example.com/example/other" }),
  }
  const reopen = () => new ProjectCoordinationStore(join(root, "projects.sqlite"), source)
  const store = reopen()
  const head = "a".repeat(40)
  store.queue = async ({ projectId, owner }) => {
    if (owner !== "account-a" || projectId !== "git.example.com/example/app") return
    return {
      revision: head, destination: "example/app/main",
      attempts: [{ batch: randomUUID(), base: head, ids: ["patch"], candidate: head, result: "fail" }],
      changes: [{ id: "patch", head, status: "queued" }],
      active: { phase: "testing", base: head, ids: ["patch"], owner: randomUUID() },
    }
  }
  const session = await store.localProject(first)
  assert.ok(session.permits())
  rows[0].sessionId = randomUUID()
  assert.equal(session.permits(), false)
  owner = "account-b"
  assert.throws(session.permits, /account/)
  owner = "account-a"
  const snapshot = await store.read(first)
  assert.equal(snapshot.threads.length, 4)
  assert.equal(snapshot.queue?.active?.phase, "testing")
  assert.equal(snapshot.queue?.destination, "example/app/main")
  assert.equal(snapshot.queue?.attempts[0]?.result, "fail")
  assert.ok(snapshot.queue?.active && !("owner" in snapshot.queue.active))
  assert.equal((await store.read(other)).queue, undefined)
  assert.equal((await reopen().read(first)).queue, undefined)
  assert.equal((await store.read(peer)).threads.find(item => item.threadId === nested)?.parentThreadId, second)
  const results = await Promise.allSettled([store.change(first, claim), reopen().change(peer, claim)])
  assert.equal(results.filter(row => row.status === "fulfilled").length, 1)
  assert.equal((await store.change(other, claim)).version, 1)
  const evidence = { kind: "evidence", expectedVersion: 1, id: "check", source: "test", summary: "Passed", revision: "abc" } as const
  await store.change(nested, evidence)
  await assert.rejects(store.change(peer, { ...evidence, expectedVersion: 2 }), /new evidence/)
  await assert.rejects(store.read(randomUUID()), /local Thread/)
  const decide = { kind: "decide", expectedVersion: 2, id: "ship", evidenceIds: ["check"], summary: "Keep it" } as const
  await assert.rejects(store.change(other, { ...decide, expectedVersion: 1, evidenceIds: ["check"] }), /this project/)
  await store.change(peer, { ...decide, evidenceIds: ["check"] })
  await assert.rejects(store.change(first, { ...decide, expectedVersion: 3, evidenceIds: [] }), /owner/)
  await store.change(peer, { ...decide, expectedVersion: 3, evidenceIds: ["check"] })
  const world = compactionWorld(join(root, "journal"), { id: nested })
  try {
    await world.start()
    await world.owner.act(world.id, { kind: "compact", id: randomUUID() })
    assert.equal(world.calls.length, 1)
    world.result(world.calls[0]!, { kind: "completed" })
    assert.equal(world.prompts.length, 0)
  } finally {
    await world.close()
  }
  rows.splice(1, 2)
  const restored = await reopen().read(peer)
  assert.equal(restored.decisions[0]?.version, 2)
  assert.equal(restored.evidence[0]?.ownerThreadId, nested)
  assert.equal(restored.claims.length, 1)
  owner = "account-b"
  assert.equal((await store.read(first)).version, 0)
  const portable = () => new ProjectCoordinationStore(join(root, "projects.sqlite"), {
    ...source,
    identities: async () => ({ main: "github.com/example/app", other: "github.com/example/other" }),
  })
  const device = portable()
  await assert.rejects(device.change(first, claim), /Reconnect/)
  device.exchange = async () => { owner = "account-a"; return empty }
  await assert.rejects(device.read(first), /account/)
  let authoritative = empty
  let writes = 0
  device.exchange = async ({ threadId, change }) => {
    if (change) {
      authoritative = applyProjectChange(authoritative, threadId, change, 1)
      writes++
    }
    throw new Error("Offline")
  }
  await assert.rejects(device.change(first, claim), /Offline/)
  const reconnected = portable()
  reconnected.exchange = async ({ threadId, change }) => {
    if (change) authoritative = applyProjectChange(authoritative, threadId, change, 2)
    return authoritative
  }
  assert.equal((await reconnected.read(peer)).claims[0]?.ownerThreadId, first)
  await assert.rejects(reconnected.change(peer, claim), /changed/)
  assert.equal(writes, 1)
  await assert.rejects(portable().read(peer), /Reconnect/)
  reconnected.exchange = async () => {
    rows.splice(rows.findIndex(row => row.threadId === first), 1)
    return authoritative
  }
  const afterRemoval = await reconnected.read(peer)
  assert.deepEqual(afterRemoval.threads.map(row => row.threadId), [peer])
  assert.equal(afterRemoval.claims[0]?.ownerThreadId, first, "removing a member never transfers its claims")
  await assert.rejects(reconnected.read(first), /local Thread/)
  assert.equal((await reopen().read(peer)).version, 4)
  const calls: string[] = []
  const old = createMakoBridge({
    async invoke(channel) { calls.push(channel); throw new Error("Unknown method") },
    onEvent: () => () => {}, pathForFile: () => null, resolveFileUrl: url => url,
  })
  await assert.rejects(old.projectCoordination({ threadId: first }), /Unknown method/)
  assert.deepEqual(calls, ["mako:project-coordination"])
  assert.equal(hostCallReplay("mako:project-coordination"), "read")
  assert.equal(hostCallReplay("mako:project-coordinate"), "never")
  assert.equal(hostCallReplay("mako:project-staging"), "never")
  console.log("Passed project membership, ownership, restart, compaction, account isolation and old host checks.")
} finally {
  await rm(root, { recursive: true, force: true })
}
