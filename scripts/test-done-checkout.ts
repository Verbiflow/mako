import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Git } from "@mako/git"
import { ThreadStore } from "@mako/host/threads/store"
import { ThreadWorktreeService } from "@mako/host/workspaces/thread-worktrees"
import { WorktreeRetention } from "@mako/host/workspaces/worktree-retention"
import { inspectDone } from "@mako/host/workspaces/done-checkout"
import { DoneRetirement } from "@mako/host/workspaces/done-retirement"

const root = await realpath(await mkdtemp(join(tmpdir(), "done-checkout-")))
const store = new ThreadStore(join(root, "threads.sqlite"))
try {
  const git = new Git()
  const project = join(root, "project"), managed = join(root, "worktrees"), path = join(managed, "example")
  await mkdir(project)
  await git.output(project, ["init", "-q", "-b", "main"])
  await git.output(project, ["config", "user.name", "Test"])
  await git.output(project, ["config", "user.email", "test@example.com"])
  await writeFile(join(project, ".gitignore"), "node_modules/\n")
  await git.output(project, ["add", "."])
  await git.output(project, ["commit", "-qm", "base"])
  const base = await git.output(project, ["rev-parse", "HEAD"])
  await git.output(project, ["worktree", "add", "-b", "example", path])
  const { thread } = store.registerJournal({ conversationId: randomUUID(), createdAt: 1, harness: "codex", bindings: [] }, { kind: "service", name: "migration" })
  store.attachWorktree({ path, thread, repoRoot: project, project, branch: "example", base })
  const worktrees = new ThreadWorktreeService({ git, root: managed, threads: store })
  let active = false, held = false, undo = false
  const retention = new WorktreeRetention({
    file: join(root, "worktree-retention.json"), root: managed, worktrees: () => store.worktrees(), finished: () => 1,
    using: async () => [], openFiles: async () => [], repository: async () => assert.fail(), fetch: async () => assert.fail(), remove: async () => assert.fail(),
  })
  const done = new DoneRetirement({
    root, current: id => store.markEntry(id),
    inspect: (id, mark) => inspectDone({
      root, store, worktrees, retention,
      finished: () => active ? undefined : 1,
      settled: async () => {},
      using: async () => false,
      openFiles: async folder => {
        if (undo && folder !== path) store.workStarted(thread)
        return held ? [join(folder, ".gitignore")] : []
      },
      allocated: async () => 4096,
    }, id, mark),
  })
  const preview = async () => (await done.preview([thread]))[0]!
  const approve = () => store.markThread({ operationId: randomUUID(), thread, actor: store.person(), change: { status: "done" }, humanDone: true })
  active = true
  assert.match((await preview()).reason, /active/)
  active = false
  held = true
  assert.match((await preview()).reason, /open/)
  held = false
  const install = join(path, "node_modules")
  await mkdir(install)
  await writeFile(join(install, "patch"), "unique")
  assert.match((await preview()).reason, /Ignored/)
  await done.heard([approve()])
  assert.equal(await readFile(join(install, "patch"), "utf8"), "unique")
  await rm(install, { recursive: true })
  assert.equal((await preview()).eligible, true, (await preview()).reason)
  await done.heard(store.doneRequests())
  assert.equal(store.worktrees().length, 1, "an old protected request never acts on changed files")
  undo = true
  await done.heard([approve()])
  assert.equal(store.worktrees().length, 1)
  assert.equal(store.retiredWorktrees().length, 0)
  assert.equal(await readFile(join(path, ".gitignore"), "utf8"), "node_modules/\n")
  undo = false
  await done.heard([approve()])
  assert.equal((await preview()).receipt?.state, "retired", JSON.stringify(await preview()))
  assert.equal(store.worktrees().length, 0)
  assert.ok(store.retiredWorktrees()[0]?.pinned)
  await worktrees.restoreRetired(path)
  assert.equal(await readFile(join(path, ".gitignore"), "utf8"), "node_modules/\n")
  await done.close()
  retention.close()
  await worktrees.closeSummaries()
} finally {
  store.close()
  await rm(root, { recursive: true, force: true })
}
