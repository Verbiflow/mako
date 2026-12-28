import assert from "node:assert/strict"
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
  await files.writeFile(join(main, "output", "data"), "staged")
  // Force a writer into the gap between a stale absence check and an ordinary rename.
  const rename = files.rename
  const hook = mock.method(files, "rename", async (from: string, target: string) => {
    if (target === to) await files.mkdir(to)
    await rename(from, target)
  })
  const { carryFiles } = await import("@mako/host/workspaces/worktree-carry")
  hook.mock.restore()
  const carry = (stage: import("@mako/host/workspaces/worktree-carry").Staged) =>
    carryFiles(git, main, checkout, [{ path: "output", link: false }], stage, Promise.resolve(["output"]))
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
} finally {
  await files.rm(root, { recursive: true, force: true })
}
