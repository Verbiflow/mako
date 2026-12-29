import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { subscribe, unsubscribe } from "node:diagnostics_channel"
import { mock } from "node:test"
import { promises as files } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { Git } from "@mako/git"

const root = await files.realpath(await files.mkdtemp(join(tmpdir(), "carry publication-")))
const checkout = join(root, "checkout")
const main = join(root, "main")
const to = join(checkout, "output")
const git = new Git()

try {
  await files.mkdir(checkout)
  await files.mkdir(join(main, "output"), { recursive: true })
  await git.run({ cwd: main, args: ["init", "-q"] })
  await files.writeFile(join(main, ".gitignore"), "output/\n")
  await files.writeFile(join(main, "output", "data"), "staged")
  // Force a writer into the gap between a stale absence check and an ordinary rename.
  const rename = files.rename
  let replaceDuringCleanup = ""
  const hook = mock.method(files, "rename", async (from: string, target: string) => {
    if (from === replaceDuringCleanup) {
      await rename(from, from + "-original")
      await files.writeFile(from, "concurrent")
    }
    if (target === to) await files.mkdir(to)
    await rename(from, target)
  })
  const { carryFiles, bringFiles } = await import("@mako/host/workspaces/worktree-carry")
  hook.mock.restore()
  const carry = (stage: import("@mako/host/workspaces/worktree-carry").Staged) =>
    carryFiles(git, main, checkout, { granted: [{ path: "output", link: false }], stage: () => stage })
  await carry(async (_entry, _stage, land) => {
    const landed = await land()
    assert.equal(hook.mock.callCount(), 0, "ordinary rename overwrote a concurrent empty folder")
    return landed
  })
  await files.rm(to, { recursive: true })
  await assert.rejects(carry(async (_entry, stage, land) => {
    assert(await land())
    await files.writeFile(stage, "another writer")
    throw new Error("interrupted after publication")
  }), /interrupted/)
  assert.equal(await files.readFile(join(to, "data"), "utf8"), "staged")
  const staging = join(root, ".carrying")
  const leftovers = await files.readdir(staging)
  assert.equal(leftovers.length, 1)
  assert.equal(await files.readFile(join(staging, leftovers[0]), "utf8"), "another writer")
  await files.rm(to, { recursive: true })
  await assert.rejects(carry(async (_entry, stage) => {
    replaceDuringCleanup = stage
    return false
  }), /Staging changed during cleanup/)
  const saved = (await files.readdir(root)).find(name => name.startsWith(".carry-discard-"))
  assert(saved)
  assert.equal(await files.readFile(join(root, saved, "entry"), "utf8"), "concurrent")
  await assert.rejects(carry(async (_entry, stage, land) => {
    await rename(stage, stage + "-original")
    await files.writeFile(stage, "writer")
    return land()
  }), /staged entry changed/)
  await assert.rejects(files.lstat(to), { code: "ENOENT" })
  if (process.platform !== "win32") {
    const item = join(checkout, "output", "data")
    await files.mkdir(to)
    await files.symlink(join(main, "output", "data"), item)
    const report = await bringFiles(git, main, checkout, {
      granted: [{ path: "output/data" }],
      stage: () => async (_path, _stage, land) => {
        await files.unlink(item)
        await files.writeFile(item, "concurrent", { flag: "wx" })
        return land()
      },
    })
    assert.equal(await files.readFile(item, "utf8"), "concurrent")
    assert.deepEqual(report.owned, [])
    assert.deepEqual(report.existing, ["output/data"])
    await files.unlink(item)
    await files.symlink(join(main, "output", "data"), item)
    const link = files.link
    const competitor = mock.method(files, "link", async (source: string, target: string) => {
      if (target === item) await files.writeFile(item, "later", { flag: "wx" })
      await link(source, target)
    })
    try {
      const raced = await bringFiles(git, main, checkout, [{ path: "output/data" }])
      assert.deepEqual(raced.existing, ["output/data"])
      assert.equal(await files.readFile(item, "utf8"), "later")
    } finally {
      competitor.mock.restore()
    }
    await files.unlink(item)
    await files.symlink(join(main, "output", "data"), item)
    const converted = await bringFiles(git, main, checkout, [{ path: "output/data" }])
    assert.deepEqual(converted.owned, ["output/data"])
    assert((await files.lstat(item)).isFile())
    assert.equal(await files.readFile(item, "utf8"), "staged")
  }
  // One move per linked output, independent of how many packages it contains.
  const packages = join(main, "node_modules")
  await files.mkdir(packages)
  for (let i = 0; i < 100; i++) await files.mkdir(join(packages, `package-${i}`))
  const entries = Array.from({ length: 100 }, (_, index) => `file-${index}`)
  for (const name of entries) await files.writeFile(join(main, name), "regular")
  const outputs = ["node_modules", "second", "third"]
  for (const name of outputs.slice(1)) await files.mkdir(join(main, name))
  let children = 0
  const count = () => { children++ }
  subscribe("child_process", count)
  try {
    const copied = await carryFiles(git, main, checkout, {
      granted: entries.map(path => ({ path, link: false })),
      stage: () => (_path, _stage, land) => land(),
    })
    assert.equal(copied.length, entries.length)
    assert.equal(children, 0)
    const placed = await carryFiles(git, main, checkout, {
      granted: outputs.map(path => ({ path, link: true })),
      stage: () => async (path, _stage, land) => {
        if (path === "second") await files.mkdir(join(checkout, path))
        return land()
      },
    })
    assert.deepEqual(placed, ["node_modules", "third"])
    assert.deepEqual(await files.readdir(join(checkout, "second")), [])
    assert.equal(children, outputs.length)
  } finally {
    unsubscribe("child_process", count)
  }
} finally {
  await files.rm(root, { recursive: true, force: true })
}
