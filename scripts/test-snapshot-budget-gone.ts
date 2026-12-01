import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { randomBytes, randomUUID } from "node:crypto"
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { Git } from "@mako/git"
import { WorkspaceSnapshots } from "@mako/host/workspaces/snapshots"
import { LiveJournal, readSnapshotSettlement } from "@mako/host/conversations/live-journal"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { auditSnapshot } from "./performance-audit-fixtures"

/*
 * The rewind budget evicts settled checkpoints of workspaces that are gone or whose branch moved on. Eviction took the
 * workspace's index lock and checked its HEAD first, so neither could ever go: on 2026-11-30 one Mac held 20.8 GB of
 * checkpoints against an 8 GiB budget, 12.4 GB of them for worktrees removed since. A checkpoint a guard keeps no longer
 * stops the pass from reaching older ones' successors either.
 */
const root = await realpath(await mkdtemp(join(tmpdir(), "mako-rewind-gone-")))
const storage = join(root, "workspace-snapshots"), journals = join(root, "conversations")
const git = new Git()
const store = new WorkspaceSnapshots(git, storage, { maxStorageBytes: 64 * 1024 ** 2 })
store.followSettlement(() => readSnapshotSettlement(journals))
const db = new DatabaseSync(join(storage, "snapshots.sqlite"))
const scopes = () => db.prepare("SELECT json_extract(value, '$.scope') AS scope FROM snapshots").all().map((row) => String(row.scope))
const opened: LiveJournal[] = []
const commit = (cwd: string, message: string) => git.output(cwd, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "-c", "commit.gpgSign=false", "commit", "-qam", message])

async function settledTurn(cwd: string): Promise<void> {
  await writeFile(join(cwd, "payload"), randomBytes(512 * 1024))
  const request = randomUUID()
  const before = await store.beginRun(request, cwd)
  await writeFile(join(cwd, "payload"), randomBytes(512 * 1024))
  const after = await store.endRun(request)
  const id = randomUUID(), base = auditSnapshot(0, "fixture", 0, 0)
  const snapshot: LiveSnapshot = { ...base,
    session: { ...base.session, id, cwd, status: "closed", connection: "disconnected" },
    requests: [{ id: request, createdAt: Date.now(), status: "completed", text: "settled turn", attachments: [], snapshots: { before: { kind: "ready", snapshot: before }, after: { kind: "ready", snapshot: after } } }],
  }
  const journal = new LiveJournal(journals, id)
  journal.commit(snapshot)
  opened.push(journal)
}

try {
  const repos = { gone: join(root, "gone"), moved: join(root, "moved"), kept: join(root, "kept") }
  for (const cwd of Object.values(repos)) {
    await mkdir(cwd)
    await git.output(cwd, ["init", "-q", "-b", "main"])
    await writeFile(join(cwd, "payload"), "first")
    await git.output(cwd, ["add", "."])
    await commit(cwd, "first")
    await settledTurn(cwd)
  }
  // A removed worktree, and a branch that committed since its turns.
  await rm(repos.gone, { recursive: true })
  await writeFile(join(repos.moved, "payload"), "second")
  await commit(repos.moved, "second")
  // The newest workspace's checkpoints fit; the two older ones' don't.
  await store.budget.configure({ mode: "evict", maxBytes: 1.25 * 1024 ** 2 })
  const plan = await store.budget.preview()
  assert.ok(plan.entries.filter((row) => row.scope !== repos.kept).every((row) => row.eligible), "settled turns of a gone or moved workspace are eligible")
  const report = await store.budget.run()
  assert.ok(report.entries.filter((row) => row.scope === repos.gone).every((row) => row.removed), "a gone workspace's checkpoints go")
  assert.ok(report.entries.filter((row) => row.scope === repos.moved).every((row) => row.removed), "a moved branch's checkpoints go")
  assert.equal(scopes().includes(repos.gone), false)
  assert.ok(scopes().includes(repos.kept), "the newest workspace's checkpoints stay within the budget")
  const names = await readdir(storage)
  assert.equal(names.some((name) => name.startsWith(".budget-retiring-")), false, "nothing is left half retired")
  console.log("Rewind budget: checkpoints of gone and moved workspaces are evicted oldest first, the newest kept")
} finally {
  for (const journal of opened) journal.close()
  db.close(); store.close(); git.close()
  await rm(root, { recursive: true, force: true })
}
