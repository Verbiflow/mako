import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Git, type RunOptions } from "@mako/git"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { ProjectLinks } from "@mako/host/conversations/project-links"
import { projectOrigins } from "@mako/host/conversations/synced-project"
import { childHistory } from "@mako/host/workspaces/watch-backend"
import { WorktreeCopies } from "@mako/host/conversations/worktree-copies"
import { captureSnapshot, snapshotReply } from "@mako/host/conversations/worktree-snapshot"
import { init, localGit, source as placement } from "./lib/synced-project.js"

class Meter extends Git {
  calls = 0
  blobReads = 0
  outputBytes = 0
  override async run(options: RunOptions) {
    this.calls++
    if (options.args.includes("cat-file") && options.args.includes("--batch")) this.blobReads++
    const result = await super.run(options)
    this.outputBytes += result.stdout.length
    return result
  }
}

const root = await realpath(await mkdtemp(join(tmpdir(), "git-worktree-base-")))
const owner = new Meter(), viewer = new Meter()
const folder = join(root, "project"), cwd = join(root, "worktree"), nearby = join(root, "nearby")
const local = "viewer", branch = "topic"
const now = Date.now()
const source = { ...placement, thread: ThreadIdSchema.parse("13ea0495-aa1f-4250-903d-072a675099a8") }
const request = { source, folder }
let target = { ...request, cwd, local, branch, grant: "fixture", activity: now - 500, expires: now + 3_600_000 }
const policy = new ProjectLinks(join(root, "settings"))
const sizes = process.env.MAKO_WORKTREE_FIXTURE === "large" ? [100_000] :
  process.env.MAKO_WORKTREE_FIXTURE === "project" ? [7838, 8127, 2606] : [1100, 8]
const path = (i: number) => "src/group-" + Math.floor(i / 250) + "/file-" + i + ".ts"
const cache = join(root, "cache")
let copies: WorktreeCopies | undefined
try {
  await mkdir(nearby)
  const members = sizes.map((size, i) => {
    const slot = "repo-" + i
    const repoRoot = init(folder, slot)
    const tree = join(cwd, slot)
    const remote = localGit(repoRoot, "remote", "get-url", "origin").trim()
    const add = (name: string, body: string) => "M 100644 inline " + name + "\ndata " + body.length + "\n" + body + "\n"
    const input = ["commit refs/heads/fixture\ncommitter Example <test@example.com> 1700000000 +0000\ndata 4\nbase\n",
      add(".gitignore", "ignored\n"), add(".env", "filtered\n")]
    for (let n = 0; n < size; n++) input.push(add(path(n), "export const sample = " + n + "\n"))
    execFileSync("git", ["fast-import", "--quiet"], { cwd: repoRoot, input: input.join("") + "\ndone\n" })
    localGit(repoRoot, "symbolic-ref", "HEAD", "refs/heads/fixture")
    localGit(repoRoot, "worktree", "add", "-qb", branch, tree)
    const destination = join(nearby, slot)
    localGit(nearby, "clone", "--no-checkout", "--no-local", "-q", repoRoot, destination)
    localGit(destination, "remote", "set-url", "origin", remote)
    return { repoRoot, path: tree, branch, base: localGit(tree, "rev-parse", "HEAD").trim(), createdAt: now, project: folder, thread: source.thread }
  })
  const first = members[0]!.path
  const destination = join(nearby, "repo-0")
  await writeFile(join(destination, "mine"), "untouched")
  const refs = localGit(destination, "show-ref")
  await policy.remember(request, { device: local, github: false, repositories: await projectOrigins(viewer, nearby, "destination") }, nearby)
  let position = 0, invalid = false
  const native = process.env.MAKO_WORKTREE_FIXTURE && process.platform === "darwin"
  const history = native ? childHistory() : {
    mark: async () => ({ id: String(position), at: "0" }),
    since: async (mark: { id: string }) => ({ lost: invalid ? [first] : [], paths: mark.id === String(position) ? [] : [first], ignored: [] }),
  }
  const check = Object.assign(async () => true, { history })
  let network = true, bytes = 0, payload = 0, calls = 0
  let held = false, notifications = 0
  const start = () => {
    const result = new WorktreeCopies({ folder: cache, now: () => now, allowed: () => true, holds: () => held, changed: () => { notifications++ },
      fetch: async input => {
        assert.ok(network)
        const reply = snapshotReply.parse(await captureSnapshot(owner, local, input, members, check))
        bytes += Buffer.byteLength(JSON.stringify(input)) + Buffer.byteLength(JSON.stringify(reply))
        payload += reply.blobs.reduce((sum, item) => sum + Buffer.byteLength(item.content, "base64"), 0)
        calls++
        return reply
      } })
    result.register(viewer, policy)
    return result
  }
  copies = start()
  const measure = async (step: string) => {
    bytes = payload = calls = owner.calls = viewer.calls = owner.outputBytes = owner.blobReads = 0
    const cpu = process.cpuUsage(), before = performance.now()
    const work = copies!.listed([target], true, () => network)
    if (!network) assert.equal(copies!.open(target, true), undefined, "the receipt is still being verified")
    await work
    const elapsed = performance.now() - before
    const usage = process.cpuUsage(cpu)
    const view = copies!.open(target)
    assert.ok(view?.members.every(row => row.base && !row.withheld), step)
    const file = await stat(join(cache, "worktree-copies.sqlite"))
    console.log(JSON.stringify({ sizes, step, history: native ? "native" : "fixture", ms: Math.round(elapsed), nodeCpuMs: Math.round((usage.user + usage.system) / 1000),
      rss: process.memoryUsage().rss, peakKiB: process.resourceUsage().maxRSS, owner: owner.calls, viewer: viewer.calls,
      ownerBlobs: owner.blobReads, ownerOutput: owner.outputBytes, calls, bytes, payload, disk: file.blocks * 512, logical: file.size }))
    return view!
  }
  const clean = await measure("cold")
  assert.equal(owner.blobReads, 0)
  assert.equal(payload, 0)
  assert.equal(clean.members[0]?.paths.length, 0)
  assert.equal((await clean.readFile("repo-0", path(7), "work"))?.bytes.toString(), "export const sample = 7\n")
  await assert.rejects(clean.readFile("repo-0", ".env", "work"))
  await assert.rejects(clean.readFile("repo-0", "../outside", "work"))
  held = true
  await assert.rejects(clean.readFile("repo-0", path(0), "head"))
  held = false
  clean.close()
  const same = await measure("relist")
  assert.equal(calls + owner.calls + viewer.calls, 0)
  same.close()
  target = { ...target, activity: target.activity + 1 }
  const warm = await measure("warm")
  assert.equal(owner.blobReads + payload, 0)
  if (!native) assert.ok(owner.outputBytes < 10_000)
  warm.close()
  if (!native) {
    invalid = true
    target = { ...target, activity: target.activity + 1 }
    const lost = await measure("lost events")
    assert.ok(owner.outputBytes > 10_000)
    lost.close()
    invalid = false
  }
  if (!native) {
    const refused = async () => {
      target = { ...target, activity: target.activity + 1 }
      await copies!.listed([target], true, () => true)
      assert.equal(copies!.open(target), undefined)
    }
    localGit(first, "update-index", "--assume-unchanged", path(2))
    await refused()
    localGit(first, "update-index", "--no-assume-unchanged", path(2))
    localGit(first, "update-index", "--skip-worktree", path(3))
    await refused()
    localGit(first, "update-index", "--no-skip-worktree", path(3))
    await writeFile(join(first, ".env"), "changed but withheld")
    position++
    await refused()
    await writeFile(join(first, ".env"), "filtered\n")
    localGit(first, "add", ".env")
    // This edit is visible to history alone. Neither HEAD nor index changes.
    await writeFile(join(first, "visible"), "new untracked file")
    position++
    target = { ...target, activity: target.activity + 1 }
    const changed = await measure("untracked")
    assert.equal(changed.read("repo-0", "visible", "work")?.bytes.toString(), "new untracked file")
    changed.close()
    await rm(join(first, "visible"))
  }
  position++
  await writeFile(join(first, path(0)), "index")
  localGit(first, "add", path(0))
  await writeFile(join(first, path(0)), "work")
  await writeFile(join(first, "new"), "untracked")
  await writeFile(join(first, "ignored"), "ignored")
  await rm(join(first, path(1)))
  target = { ...target, activity: target.activity + 1 }
  const dirty = await measure("dirty")
  assert.equal(payload, 18)
  assert.equal((await dirty.readFile("repo-0", path(0), "index"))?.bytes.toString(), "index")
  assert.equal((await dirty.readFile("repo-0", path(0), "work"))?.bytes.toString(), "work")
  assert.equal(dirty.read("repo-0", path(1), "work"), null)
  assert.equal(dirty.read("repo-0", "new", "work")?.bytes.toString(), "untracked")
  await assert.rejects(dirty.readFile("repo-0", "ignored", "work"))
  dirty.close()
  position++
  localGit(first, "add", path(1))
  localGit(first, "-c", "user.name=Example", "-c", "user.email=fixture@example.com", "commit", "-qm", "unpublished")
  target = { ...target, activity: target.activity + 1 }
  const unpublished = await measure("unpublished")
  assert.notEqual(unpublished.members[0]?.head, unpublished.members[0]?.base)
  assert.equal(unpublished.read("repo-0", path(1), "head"), null)
  assert.equal(unpublished.read("repo-0", path(0), "head")?.bytes.toString(), "index")
  unpublished.close()
  copies.close()
  network = false
  copies = start()
  const offline = await measure("offline")
  assert.equal(calls + owner.calls, 0)
  assert.equal(notifications, 1)
  const visible = copies.open(target, true)
  assert.ok(visible)
  visible.close()
  const before = viewer.calls
  const catalog = offline.catalog()
  assert.equal(viewer.calls, before, "a saved catalog never consults Git")
  assert.equal(catalog.flatMap(member => member.files).length, 3)
  assert.ok(catalog[0]?.files.find(file => file.path === path(1))?.deleted)
  assert.ok(catalog[0]?.files.find(file => file.path === path(0))?.unstaged)
  assert.ok(catalog[0]?.files.find(file => file.path === "new")?.untracked)
  held = true
  assert.throws(() => offline.catalog())
  held = false
  assert.equal((await offline.readFile("repo-0", path(7), "work"))?.bytes.toString(), "export const sample = 7\n")
  assert.equal(offline.read("repo-0", path(0), "work")?.bytes.toString(), "work")
  await policy.remember({ ...request, folder: join(root, "another") },
    { device: local, github: false, repositories: await projectOrigins(viewer, nearby, "destination") }, nearby)
  await assert.rejects(offline.readFile("repo-0", path(7), "work"))
  assert.equal(notifications, 2, "a remap clears an open preview")
  offline.close()
  assert.equal(localGit(destination, "show-ref"), refs)
  assert.equal(await readFile(join(destination, "mine"), "utf8"), "untouched")
} finally {
  copies?.close()
  await rm(root, { recursive: true, force: true })
}
