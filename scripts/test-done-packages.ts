import "./lib/scratch-git.mjs"
import { execFileSync } from "node:child_process"
import assert from "node:assert/strict"
import { randomBytes, randomUUID } from "node:crypto"
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile, statfs, lstat, symlink, readlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Git } from "@mako/git"
import { ThreadStore } from "@mako/host/threads/store"
import { ThreadWorktreeService } from "@mako/host/workspaces/thread-worktrees"
import { WorktreeRetention } from "@mako/host/workspaces/worktree-retention"
import { SharedInstalls } from "@mako/host/workspaces/shared-installs"
import { PrivateSizes } from "@mako/host/workspaces/private-sizes"
import { MakoStorage } from "@mako/host/usage/storage"
import { DonePackages } from "@mako/host/workspaces/done-packages"

async function check() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "done-packages-")))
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
    let active = false, held = false, permitted = true, job = false
    const retention = new WorktreeRetention({
      file: join(root, "worktree-retention.json"), root: managed, worktrees: () => store.worktrees(), finished: () => 1,
      using: async () => [], openFiles: async () => [], repository: async () => assert.fail(), fetch: async () => assert.fail(), remove: async () => assert.fail(),
    })
    const key = "a".repeat(32)
    const installs = new SharedInstalls(join(root, "installs"))
    const seed = installs.folder(key)
    const bytes = randomBytes(32 * 1024 ** 2)
    const lock = JSON.stringify({ packages: { "node_modules/example": { integrity: "sha512-" + "a".repeat(86) + "==", version: "1" } } })
    const file = (folder: string) => join(folder, "node_modules/example/tool")
    for (const folder of [path, seed]) {
      await mkdir(join(folder, "node_modules/example"), { recursive: true })
      await writeFile(join(folder, "node_modules/.package-lock.json"), lock)
      await writeFile(file(folder), bytes)
    }
    await writeFile(join(seed, ".mako-install.json"), JSON.stringify({ key, entries: ["node_modules"], command: "npm ci", inputs: ["package-lock.json"], builtAt: 1, tookMs: 1 }))
    await writeFile(join(path, "package-lock.json"), lock)
    await git.output(path, ["add", "package-lock.json"])
    await git.output(path, ["commit", "-qm", "lock"])
    const extra = join(path, "node_modules/example/notes")
    await writeFile(extra, "unique")
    const helper = join(root, "helper")
    execFileSync(process.execPath, ["scripts/build-file-events.mjs", "--require", "--output", helper])
    const second = (folder: string) => join(folder, "node_modules/example/runtime")
    const exclusive = async () => {
      const sample = new PrivateSizes()
      for (const target of [file(path), second(path)]) {
        const info = await lstat(target, { bigint: true })
        sample.offer(target, info, Number(info.blocks * 512n))
      }
      return (await sample.measure(helper))?.privateBytes
    }
    let checks = 0
    const packages = new DonePackages({
      helper,
      git, root, store, worktrees, retention, installs, busy: () => job, permitted: async () => { checks++; return permitted }, current: id => store.markEntry(id),
      finished: () => active ? undefined : 1, settled: async () => {}, using: async () => false,
      openFiles: async () => held ? [file(path)] : [], kept: async () => false,
    })
    packages.local = () => true
    const review = async () => (await packages.items()).filter(row => row.class === "approve")
    assert.deepEqual(await review(), [])
    store.markThread({ operationId: randomUUID(), thread, actor: store.person(), change: { status: "done" }, humanDone: true })
    const hidden = join(path, "node_modules/.package-lock.json")
    await rm(hidden)
    assert.deepEqual(await review(), [])
    assert.equal(checks, 0, "a missing install record skips even the ownership check")
    await writeFile(hidden, lock)
    permitted = false
    assert.deepEqual(await review(), [])
    permitted = true
    active = true
    assert.deepEqual(await review(), [])
    active = false
    const [item] = await review()
    assert.ok(item)
    assert.equal(item.bytes, (await lstat(file(path))).blocks * 512)
    assert.notEqual((await packages.reclaim([item], "now")).get(item.id), true)
    packages.local = () => false
    assert.notEqual((await packages.reclaim([item], "approve")).get(item.id), true)
    packages.local = () => true
    for (const marker of [join(path, ".keep"), join(path, ".mako-build.lock"), join(path, "node_modules/example/.keep")]) {
      await writeFile(marker, "")
      assert.notEqual((await packages.reclaim([item], "approve")).get(item.id), true)
      await rm(marker)
    }
    job = true
    assert.notEqual((await packages.reclaim([item], "approve")).get(item.id), true)
    job = false
    held = true
    assert.notEqual((await packages.reclaim([item], "approve")).get(item.id), true)
    held = false
    await writeFile(file(path), randomBytes(bytes.length))
    assert.notEqual((await packages.reclaim([item], "approve")).get(item.id), true)
    assert.deepEqual(await review(), [])
    await writeFile(file(path), bytes)
    assert.notEqual((await packages.reclaim([item], "approve")).get(item.id), true)
    for (const folder of [seed, path]) await writeFile(second(folder), bytes)
    // A matching install can have hundreds of extra files and a same-size local patch.
    // Verify that neither the package nor its parent ever becomes the unit of removal.
    const local = join(path, "node_modules/example")
    const notes = Array.from({ length: 310 }, (_, i) => join(local, "note-" + i))
    for (const note of notes) await writeFile(note, "only here")
    const alias = join(local, "alias")
    await symlink("notes", alias)
    const unique = join(local, "unlisted")
    const original = bytes.subarray(0, 9 * 1024 ** 2)
    const edited = randomBytes(original.length)
    await writeFile(unique, original)
    const patch = join(local, "patched")
    await writeFile(join(seed, "node_modules/example/patched"), original)
    await writeFile(patch, edited)
    const untouched = [extra, ...notes, alias, unique, patch]
    const identities = async () => {
      const entries = []
      for (const target of untouched) {
        const info = await lstat(target, { bigint: true })
        entries.push([info.ino, info.ctimeNs])
      }
      return entries
    }
    const prior = await identities()
    const storage = new MakoStorage({ roots: [root], collectors: () => [], emit: () => {}, reclaimers: () => [packages] })
    const plan = await storage.plan()
    assert.deepEqual(plan.items.map(item => item.path).sort(), [file(path), second(path)].sort())
    const ids = plan.items.map(entry => entry.id)
    assert.equal((await storage.reclaim("now", ids)).removed.length, 0)
    assert.equal((await storage.reclaim("approve", [item.id])).unmatched, 1)
    const free = async () => { const disk = await statfs(root); return disk.bavail * disk.bsize }
    const privateBefore = await exclusive()
    assert.ok(privateBefore && privateBefore >= 2 * bytes.length)
    const before = await free()
    const result = await storage.reclaim("approve", ids)
    const after = await free()
    assert.deepEqual(result.kept, [])
    assert.equal(result.removed.length, 2)
    const privateAfter = await exclusive()
    assert.equal(privateAfter, 0)
    console.log({ before, after, change: after - before, files: result.removed.length, privateBefore, privateAfter })
    assert.deepEqual(await readFile(file(path)), bytes)
    assert.notEqual((await lstat(file(path))).ino, (await lstat(file(seed))).ino)
    assert.deepEqual(await readFile(second(path)), bytes)
    assert.deepEqual(await identities(), prior)
    assert.equal(await readFile(extra, "utf8"), "unique")
    assert.equal(await readlink(alias), "notes")
    assert.deepEqual(await readFile(unique), original)
    assert.deepEqual(await readFile(patch), edited)
    assert.deepEqual(await review(), [])
    await writeFile(file(seed), "changed")
    assert.deepEqual(await readFile(file(path)), bytes)
    retention.close()
    await worktrees.closeSummaries()
  } finally {
    store.close()
    await rm(root, { recursive: true, force: true })
  }
}
if (process.platform === "darwin") await check()
