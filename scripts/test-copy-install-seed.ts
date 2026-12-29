import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mock } from "node:test"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { diskFiles as files } from "@mako/host/base/physical-files"
import { copyInstallSeed } from "@mako/host/workspaces/copy-install-seed"

if (process.platform === "linux") {
  const root = await files.mkdtemp(join(tmpdir(), "install-seed-"))
  const from = join(root, "seed")
  const to = join(root, "stage")
  try {
    await files.mkdir(from)
    for (let i = 0; i < 32; i++) await files.writeFile(join(from, String(i)), "data")
    // Cleanup must see every write settled, even if one file failed early.
    const copy = files.copyFile
    let calls = 0
    let active = 0
    let peak = 0
    const spy = mock.method(files, "copyFile", async (...args: Parameters<typeof copy>) => {
      peak = Math.max(peak, ++active)
      try {
        if (++calls === 8) throw new Error("copy failed")
        await copy(...args)
      } finally {
        active--
      }
    })
    try {
      await assert.rejects(copyInstallSeed(from, join(root, "partial")), /copy failed/)
      assert.ok(peak > 1 && peak <= 8)
      assert.equal(active, 0)
    } finally {
      spy.mock.restore()
    }

    await files.mkdir(to)
    await files.writeFile(join(from, "new"), "data")
    await assert.rejects(copyInstallSeed(from, to), { code: "EEXIST" })
    assert.deepEqual(await files.readdir(to), [])
    await files.rmdir(to)
    await files.symlink("missing", to)
    await assert.rejects(copyInstallSeed(from, to), { code: "EEXIST" })
    assert.equal(await files.readlink(to), "missing")
    await files.unlink(to)
    await assert.rejects(copyInstallSeed(from, join(from, "inside")))
    await assert.rejects(files.stat(join(from, "inside")), { code: "ENOENT" })

    const folder = join(from, "package")
    await files.mkdir(folder)
    for (let i = 0; i < 96; i++) await files.writeFile(join(folder, String(i)), String(i))
    const bin = join(folder, "0")
    await files.chmod(bin, 0o751)
    await files.chmod(folder, 0o750)
    await files.utimes(bin, 1, 1)
    await files.link(bin, join(folder, "alias"))
    await files.symlink("../missing", join(folder, "dangling"))
    await files.symlink(".", join(folder, "loop"))
    const mask = process.umask(0o077)
    try {
      await copyInstallSeed(from, to)
    } finally {
      process.umask(mask)
    }
    const made = join(to, "package")
    assert.equal((await files.stat(made)).mode & 0o777, 0o750)
    assert.equal((await files.stat(join(made, "0"))).mode & 0o777, 0o751)
    assert.ok((await files.stat(join(made, "0"))).mtimeMs > 1000)
    assert.equal(await files.readlink(join(made, "dangling")), "../missing")
    assert.equal(await files.readlink(join(made, "loop")), ".")
    await files.writeFile(join(made, "alias"), "edited")
    assert.equal(await files.readFile(bin, "utf8"), "0")
    for (let i = 0; i < 96; i++) assert.equal(await files.readFile(join(made, String(i)), "utf8"), String(i))

    execFileSync("mkfifo", [join(folder, "pipe")])
    await assert.rejects(copyInstallSeed(from, join(root, "failed")), /FIFO/)
  } finally {
    await files.rm(root, { recursive: true, force: true })
  }
}
