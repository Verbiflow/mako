import { execFileSync } from "node:child_process"
import { windowsIcacls } from "@mako/host/base/system-tools"
import assert from "node:assert/strict"
import { chmod, lstat, mkdir, mkdtemp, readlink, rename, rm, symlink, writeFile } from "node:fs/promises"
import { mock } from "node:test"
import { diskFiles } from "@mako/host/base/physical-files"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { hostCommand } from "@mako/host/base/host-command"
import { claimFiles, publishStaged, renameExclusive, windowsPublicationResult } from "@mako/host/base/rename-exclusive"

// An exit code and forged result without the approval handshake cannot establish success.
const stub = (script: string) => windowsPublicationResult(hostCommand(process.execPath, ["-e", script]))
assert.equal(await stub('process.stdout.write("!0\\n")'), "")
assert.equal(await stub('process.stdout.write("!");process.stdin.once("data", data => process.stdout.write(data.toString() === "!\\n" ? "0\\n" : "5\\n"))'), "0")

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
    for (const code of ["EXDEV", "EPERM", "EIO"]) {
      let attempts = 0
      await assert.rejects(publishStaged(from, to, staged, async () => {
        attempts++
        throw Object.assign(new Error(code), { code })
      }), { code })
      assert.equal(attempts, 1)
      assert.equal((await lstat(from, { bigint: true })).ino, staged.ino)
      await assert.rejects(lstat(to), { code: "ENOENT" })
    }
    assert(await publishStaged(from, to, staged, async () => {
      await renameExclusive(from, to)
      throw Object.assign(new Error("lost acknowledgement"), { code: "EIO" })
    }))
    assert.equal((await lstat(to, { bigint: true })).ino, staged.ino)
    if (source === "link") assert.equal(await readlink(to), join(root, "missing"))
    await rm(to, { recursive: true })
  }
  {
    const parent = join(root, "parent")
    await mkdir(parent)
    const checked = await lstat(parent, { bigint: true })
    await rename(parent, join(root, "away"))
    await symlink(root, parent, "junction")
    await mkdir(from)
    const source = await lstat(from, { bigint: true })
    await assert.rejects(renameExclusive(from, join(parent, "outside"), source, checked), { code: "EIO" })
    await assert.rejects(lstat(join(root, "outside")), { code: "ENOENT" })
    const ancestor = join(root, "ancestor")
    const inner = join(ancestor, "inner")
    await mkdir(inner, { recursive: true })
    const originalInner = await lstat(inner, { bigint: true })
    await rename(ancestor, join(root, "detached"))
    await mkdir(join(root, "inner"))
    await symlink(root, ancestor, "junction")
    await assert.rejects(renameExclusive(from, join(inner, "escape"), source, originalInner), { code: "EIO" })
    await assert.rejects(lstat(join(root, "inner", "escape")), { code: "ENOENT" })
    assert.equal((await lstat(from, { bigint: true })).ino, source.ino)
    await rename(from, join(root, "saved"))
    await writeFile(from, "writer")
    await assert.rejects(renameExclusive(from, to, source), { code: "EIO" })
    await rm(from)
  }
  if (process.platform === "win32") {
    // Substitute an unrelated directory between native creation and the host's identity check.
    let replacement = ""
    let permissions = ""
    const inspect = () => execFileSync(windowsIcacls(), [replacement], { encoding: "utf8" })
    const stat = diskFiles.lstat
    const swap = mock.method(diskFiles, "lstat", async (path: string, options: { bigint: true }) => {
      if (path.startsWith(join(root, ".carry-claim-"))) {
        replacement = path
        await rename(path, join(root, "original-private"))
        await mkdir(path)
        execFileSync(windowsIcacls(), [path, "/grant", "*S-1-1-0:R", "/q"])
        permissions = inspect()
      }
      return stat(path, options)
    }, { times: 1 })
    try { await assert.rejects(claimFiles.create(root), /changed during creation/) }
    finally { swap.mock.restore() }
    assert(permissions)
    assert.equal(inspect(), permissions)
  }
  if (process.platform === "darwin" || process.platform === "win32") {
    const shared = join(root, "shared")
    await mkdir(shared)
    if (process.platform === "darwin")
      execFileSync("/bin/chmod", ["+a", "everyone allow list,search,add_file,delete_child,directory_inherit", shared])
    else execFileSync(windowsIcacls(), [shared, "/grant", "*S-1-1-0:(OI)(CI)M", "/q"])
    const claim = await claimFiles.create(shared)
    const source = join(root, "link-to-claim")
    await symlink(join(root, "missing"), source, "junction")
    const identity = await lstat(source, { bigint: true })
    const destination = join(claim.folder, "entry")
    if (process.platform === "darwin") {
      await assert.rejects(claimFiles.capture(source, destination, identity, claim.directory), { code: "EACCES" })
      assert.equal((await lstat(source, { bigint: true })).ino, identity.ino)
      execFileSync("/bin/chmod", ["-N", claim.folder])
    }
    // Windows creates with a protected DACL even under an inheritable grant.
    await claimFiles.capture(source, destination, identity, claim.directory)
    await claimFiles.unlink(destination, identity, claim.directory)
  }
  const { folder: privateFolder, directory } = await claimFiles.create(root)
  const held = join(privateFolder, "entry")
  await symlink(join(root, "missing-target"), held, "junction")
  const link = await lstat(held, { bigint: true })
  await rename(privateFolder, join(root, "old-private"))
  await symlink(root, privateFolder, "junction")
  await writeFile(join(root, "entry"), "writer")
  await assert.rejects(claimFiles.unlink(held, link, directory))
  assert((await lstat(join(root, "entry"))).isFile())
  const retained = join(root, "old-private", "entry")
  const moved = join(root, "old-private")
  if (process.platform !== "win32") {
    await chmod(moved, 0o777)
    await assert.rejects(claimFiles.unlink(retained, link, directory))
    assert((await lstat(retained)).isSymbolicLink())
    await chmod(moved, 0o700)
  }
  if (process.platform === "win32") {
    execFileSync(windowsIcacls(), [moved, "/grant", "*S-1-1-0:M", "/q"])
    await assert.rejects(claimFiles.unlink(retained, link, directory))
    assert((await lstat(retained)).isSymbolicLink())
    execFileSync(windowsIcacls(), [moved, "/remove:g", "*S-1-1-0", "/q"])
  }
  if (process.platform === "darwin") {
    execFileSync("/bin/chmod", ["+a", "everyone allow add_file", moved])
    await assert.rejects(claimFiles.unlink(retained, link, directory))
    assert((await lstat(retained)).isSymbolicLink())
    execFileSync("/bin/chmod", ["-N", moved])
  }
  await claimFiles.unlink(retained, link, directory)
  await assert.rejects(lstat(retained), { code: "ENOENT" })
  await writeFile(retained, "writer")
  await assert.rejects(claimFiles.unlink(retained, link, directory))
  assert((await lstat(retained)).isFile())
  const marker = await lstat(retained, { bigint: true })
  await writeFile(retained, "changed marker")
  await assert.rejects(claimFiles.unlink(retained, marker, directory))
  await claimFiles.unlink(retained, await lstat(retained, { bigint: true }), directory)
  await assert.rejects(lstat(retained), { code: "ENOENT" })
  await mkdir(from)
  const original = await lstat(from, { bigint: true })
  await assert.rejects(publishStaged(from, to, original, async () => {
    await renameExclusive(from, join(root, "elsewhere"))
    await mkdir(to)
    throw Object.assign(new Error("interrupted"), { code: "EIO" })
  }), { code: "EIO" })
  assert((await lstat(to)).isDirectory())
} finally {
  await rm(root, { recursive: true, force: true })
}
