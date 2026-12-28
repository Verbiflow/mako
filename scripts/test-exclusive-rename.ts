import assert from "node:assert/strict"
import { lstat, mkdir, mkdtemp, readlink, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { renameExclusive } from "@mako/host/base/rename-exclusive"

const root = await mkdtemp(join(tmpdir(), "publish Ω-"))
const from = join(root, "stage")
const to = join(root, "other $'&")
try {
  for (const source of ["folder", "link"]) {
    if (source === "folder") await mkdir(from)
    else await symlink(join(root, "missing"), from, "junction")
    const staged = await lstat(from, { bigint: true })
    for (const create of [() => mkdir(to), () => writeFile(to, "other"), () => symlink(join(root, "absent"), to, "junction")]) {
      await create()
      const other = await lstat(to, { bigint: true })
      await assert.rejects(renameExclusive(from, to), { code: "EEXIST" })
      assert.equal((await lstat(to, { bigint: true })).ino, other.ino)
      assert.equal((await lstat(from, { bigint: true })).ino, staged.ino)
      await rm(to, { recursive: true })
    }
    await renameExclusive(from, to)
    assert.equal((await lstat(to, { bigint: true })).ino, staged.ino)
    if (source === "link") assert.equal(await readlink(to), join(root, "missing"))
    await rm(to, { recursive: true })
  }
} finally {
  await rm(root, { recursive: true, force: true })
}
