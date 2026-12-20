import assert from "node:assert/strict"
import fs, { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Actor, ThreadId } from "@mako/host/contracts/thread-identity"
import { ThreadStore } from "@mako/host/threads/store"

/**
 * A move's place check (`ThreadStore.assertMovePlace`) on a real store: the folders it's asked about name the Thread's
 * own worktrees however they're spelled, and no other Thread's. Each row's folder is resolved once until this device's
 * worktrees change, so a check touches the disk only for the paths it's asked about, however many rows there are.
 */
const root = mkdtempSync(join(tmpdir(), "mako-move-place-"))
const migration: Actor = { kind: "service", name: "migration" }
const native = fs.realpathSync.native
let resolved = 0
// SAFETY: the wrapper takes and returns what `realpathSync.native` does, and only counts the call before passing it on.
fs.realpathSync.native = ((path: fs.PathLike, options?: fs.EncodingOption) => {
  resolved += 1
  return native(path, options)
}) as typeof fs.realpathSync.native
const changed = /worktree changed/
try {
  const store = new ThreadStore(join(root, "threads.sqlite"))
  const thread = () => store.registerJournal({ conversationId: randomUUID(), createdAt: Date.now(), bindings: [], harness: "codex" }, migration).thread
  const attach = (owner: ThreadId, path: string) =>
    store.attachWorktree({ path, thread: owner, repoRoot: join(root, "repo"), project: join(root, "repo"), branch: randomUUID(), base: "main" })

  const own = thread()
  const other = thread()
  const mine = join(root, "worktrees", "own")
  const theirs = join(root, "worktrees", "other")
  mkdirSync(mine, { recursive: true })
  mkdirSync(theirs, { recursive: true })
  attach(own, mine)
  attach(other, theirs)
  for (let at = 0; at < 50; at += 1) attach(thread(), join(root, "retired", `fin-${at}`, "repo", "worktree"))

  store.assertMovePlace(own, [mine])
  // macOS's temporary folder is a symlink: the same worktree spelled as the file system names it is still its own.
  store.assertMovePlace(own, [realpathSync(mine)])
  store.assertMovePlace(own, [`${mine}/`])
  assert.throws(() => store.assertMovePlace(own, [theirs]), changed, "another Thread's worktree isn't this one's")
  assert.throws(() => store.assertMovePlace(own, [mine, theirs]), changed, "nor is it beside this one's")
  assert.throws(() => store.assertMovePlace(own, [join(root, "worktrees", "elsewhere")]), changed, "a folder no row names isn't this Thread's")
  assert.throws(() => store.assertMovePlace(own, [mine, join(root, "worktrees", "elsewhere")]), changed, "a Thread moves with exactly its worktrees")
  const unplaced = thread()
  store.assertMovePlace(unplaced, [join(root, "worktrees", "elsewhere")])
  assert.throws(() => store.assertMovePlace(unplaced, [realpathSync(theirs)]), changed, "a Thread with no worktree can't take another's")

  resolved = 0
  for (let round = 0; round < 10; round += 1) store.assertMovePlace(own, [mine])
  assert.equal(resolved, 10, "each check resolves the one path it's asked about, and none of the 52 rows'")
  // Another process's commit (the person's CLIs and other hosts write all day) changes no folder on disk.
  const foreign = new ThreadStore(join(root, "threads.sqlite"))
  foreign.registerJournal({ conversationId: randomUUID(), createdAt: Date.now(), bindings: [], harness: "codex" }, migration)
  foreign.close()
  resolved = 0
  store.assertMovePlace(own, [mine])
  assert.equal(resolved, 1, "nor after another process's commit")

  // A row's folder is resolved again once this device's worktrees change: the row of a folder not made yet, which a
  // symlink then makes, names where it points after the next worktree write.
  const later = thread()
  const pending = join(root, "linked", "worktree")
  attach(later, pending)
  store.assertMovePlace(later, [pending])
  mkdirSync(join(root, "target", "worktree"), { recursive: true })
  symlinkSync(join(root, "target"), join(root, "linked"))
  attach(thread(), join(root, "worktrees", "another"))
  store.assertMovePlace(later, [join(root, "target", "worktree")])
  store.detachWorktree(theirs)
  store.assertMovePlace(own, [mine])
  store.assertMovePlace(unplaced, [theirs])

  const revision = store.worktreesRevision()
  store.assertMovePlace(own, [mine])
  assert.equal(store.worktreesRevision(), revision, "a check changes no worktree")
  attach(thread(), join(root, "worktrees", "one-more"))
  assert.notEqual(store.worktreesRevision(), revision, "a worktree attached moves the revision readiness plans by")
  store.close()
  console.log("move place: ok")
} finally {
  fs.realpathSync.native = native
  rmSync(root, { recursive: true, force: true })
}
