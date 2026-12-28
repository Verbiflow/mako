import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { promises as files } from "node:fs"
import { mock } from "node:test"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { claimFiles } from "@mako/host/base/rename-exclusive"
import { Git } from "@mako/git"
import { CHECKOUT_GRANTS, CheckoutBorrowing, LOCAL_ACCOUNT } from "@mako/host/workspaces/checkout-borrowing"

const git = new Git()
const claim = (path: string) => basename(path) === "entry" && basename(dirname(path)).startsWith(".carry-claim-")
async function substituteFolder(folder: string) {
  await files.rename(folder, join(dirname(folder), "old-claim"))
  await files.mkdir(folder, { mode: 0o700 })
  const { ino } = await files.lstat(folder, { bigint: true })
  return async () => assert.equal((await files.lstat(folder, { bigint: true })).ino, ino)
}

async function convert(root: string, mode: string) {
  const main = join(root, "main")
  const checkout = join(root, "checkout")
  await files.mkdir(join(main, "cache", "item"), { recursive: true })
  await files.mkdir(checkout)
  execFileSync("git", ["init", "-q"], { cwd: main })
  await files.writeFile(join(main, ".gitignore"), "cache/\n")
  await files.writeFile(join(main, "cache", "item", "data"), "original")
  const broker = CheckoutBorrowing.open(git, join(root, "broker"))
  if (mode === "other") {
    const other = join(root, "other")
    await files.mkdir(other)
    await broker.bring("other", main, other, [{ path: "cache", link: true }])
  }
  await broker.bring("test", main, checkout, [{ path: "cache", link: true }])
  if (mode === "missing" || mode === "later") await files.rm(join(main, "cache", "item"), { recursive: true })
  if (mode === "capture-folder") {
    const capture = claimFiles.capture
    let verify: (() => Promise<void>) | undefined
    claimFiles.capture = async (path, target, ...identity) => {
      verify = await substituteFolder(dirname(target))
      return capture(path, target, ...identity)
    }
    try {
      await assert.rejects(broker.bring("test", main, checkout, [{ path: "cache" }]))
      assert(verify)
      await verify()
    } finally {
      claimFiles.capture = capture
      await broker.borrowing.close()
    }
    return
  }
  const unlink = claimFiles.unlink
  claimFiles.unlink = async (path, ...identity) => {
    if (!claim(String(path))) return unlink(path, ...identity)
    if (mode === "marker" || mode === "edited-marker") {
      if ((await files.lstat(path)).isSymbolicLink()) return unlink(path, ...identity)
      process.exit(91)
    }
    if (mode === "missing" || mode === "later") assert((await files.lstat(path)).isSymbolicLink())
    else assert.equal(await files.readFile(join(String(path), "data"), "utf8"), "original")
    await files.writeFile(join(checkout, "cache", "item"), "writer", { flag: "wx" })
    if (mode === "error" || mode === "later") throw Object.assign(new Error("injected failure"), { code: "EIO" })
    if (mode === "after") await unlink(path, ...identity)
    process.exit(91)
  }
  await assert.rejects(broker.bring("test", main, checkout, [{ path: "cache" }]), /previous entry remains/)
  await broker.borrowing.close()
}

async function recover(root: string, mode: string) {
  const child = spawnSync(process.execPath, ["--import", "tsx", import.meta.filename, "--child", root, mode], { encoding: "utf8" })
  assert.equal(child.status, mode === "error" || mode === "later" ? 0 : 91, child.stderr)
  const checkout = join(root, "checkout")
  const held = (await files.readdir(root)).find(name => name.startsWith(".carry-claim-"))
  assert(held)
  const entry = join(root, held, "entry")
  if (process.platform !== "win32") {
    const info = await files.lstat(join(root, held))
    assert.equal(info.uid, process.getuid?.())
    assert.equal(info.mode & 0o777, 0o700)
  }
  if (mode === "missing") {
    const source = join(root, "main", "cache", "item")
    await files.mkdir(source)
    await files.writeFile(join(source, "data"), "recreated")
    assert.equal(await files.readFile(join(entry, "data"), "utf8"), "recreated")
  }
  if (mode === "edited-marker") await files.writeFile(entry, "replacement")
  if (mode === "replace") {
    await files.unlink(entry)
    await files.writeFile(entry, "replacement")
  }
  if (mode === "folder") {
    await files.rename(join(root, held), join(root, "preserved"))
    await files.mkdir(join(root, held))
    await files.rename(join(root, "preserved", "entry"), entry)
  }
  const broker = CheckoutBorrowing.open(git, join(root, "broker"))
  try {
    const index = join(root, "broker", "placed.json")
    if (mode === "recover-folder") {
      const unlink = claimFiles.unlink
      let verify: (() => Promise<void>) | undefined
      claimFiles.unlink = async (path, ...identity) => {
        await unlink(path, ...identity)
        verify = await substituteFolder(dirname(path))
      }
      try { await broker.keep(checkout) }
      finally { claimFiles.unlink = unlink }
      assert(verify)
      await verify()
    }
    if (mode === "other") {
      const other = join(root, "other")
      await files.chmod(join(root, held), 0o750)
      await assert.rejects(broker.keep(checkout), /private/)
      for (const grant of [CHECKOUT_GRANTS.live, CHECKOUT_GRANTS.copy])
        await broker.borrowing.revoke(grant, { kind: "person", account: LOCAL_ACCOUNT })
      await broker.keep(other)
      await broker.keep()
      await assert.rejects(files.lstat(join(other, "cache", "item")), { code: "ENOENT" })
      assert((await files.lstat(entry)).isSymbolicLink())
      await assert.rejects(broker.keep(checkout), /private/)
      await files.chmod(join(root, held), 0o700)
    }
    if (mode === "before" && process.platform !== "win32") {
      const original = await files.readFile(index)
      await files.chmod(join(root, held), 0o755)
      await assert.rejects(broker.keep(checkout), /private/)
      assert.deepEqual(await files.readFile(index), original)
      assert((await files.lstat(entry)).isSymbolicLink())
      await files.chmod(join(root, held), 0o700)
      if (process.platform === "darwin") {
        execFileSync("/bin/chmod", ["+a", "everyone allow add_file", join(root, held)])
        await assert.rejects(broker.keep(checkout), { code: "EACCES" })
        assert.deepEqual(await files.readFile(index), original)
        assert((await files.lstat(entry)).isSymbolicLink())
        execFileSync("/bin/chmod", ["-N", join(root, held)])
      }
    }
    if (mode === "read") {
      const original = await files.readFile(index)
      for (const value of ["", "{", "{}", original.toString().replace(/"folder":"[^"]+"/, '"folder":"bogus"')]) {
        await files.writeFile(index, value)
        await assert.rejects(broker.keep(checkout))
        assert.equal(await files.readFile(index, "utf8"), value)
      }
      await files.writeFile(index, original)
      const read = files.readFile
      const failure = mock.method(files, "readFile", async (path: string, options: BufferEncoding) => {
        if (path === index) throw Object.assign(new Error("journal read"), { code: "EIO" })
        return read(path, options)
      })
      try { await assert.rejects(broker.keep(checkout), /journal read/) }
      finally { failure.mock.restore() }
      assert.deepEqual(await files.readFile(index), original)
    }
    if (mode === "late") {
      const pending = join(root, "pending")
      await files.rename(entry, pending)
      const remove = files.rmdir
      const late = mock.method(files, "rmdir", async (path: string) => {
        if (path === join(root, held)) await files.rename(pending, entry)
        return remove(path)
      })
      try { await assert.rejects(broker.keep(checkout), { code: "ENOTEMPTY" }) }
      finally { late.mock.restore() }
    }
    if (mode === "final-parent" || mode === "final-leaf") {
      const unlink = claimFiles.unlink
      let writer = ""
      claimFiles.unlink = async (path, ...identity) => {
        const pending = join(root, "saved")
        if (mode === "final-parent") {
          await files.rename(join(root, held), pending)
          await files.symlink(checkout, join(root, held), "junction")
          writer = join(checkout, basename(String(path)))
        } else {
          await files.rename(path, pending)
          writer = String(path)
        }
        await files.writeFile(writer, "writer", { flag: "wx" })
        return unlink(path, ...identity)
      }
      const original = await files.readFile(index)
      try { await assert.rejects(broker.keep(checkout)) }
      finally { claimFiles.unlink = unlink }
      assert.equal(await files.readFile(writer, "utf8"), "writer")
      assert.deepEqual(await files.readFile(index), original)
    }
    if (mode === "swap") {
      const unlink = claimFiles.unlink
      claimFiles.unlink = async (path, ...identity) => {
        if (path === entry) await files.rename(entry, join(root, "saved"))
        if (dirname(String(path)) === join(root, held)) await files.writeFile(entry, "replacement", { flag: "wx" })
        return unlink(path, ...identity)
      }
      try { await broker.keep(checkout) }
      finally { claimFiles.unlink = unlink }
      assert.equal(await files.readFile(entry, "utf8"), "replacement")
    }
    if (mode === "error") {
      const unlink = claimFiles.unlink
      claimFiles.unlink = async (path, ...identity) => {
        if (dirname(String(path)) === join(root, held)) throw Object.assign(new Error("retry cleanup"), { code: "EIO" })
        return unlink(path, ...identity)
      }
      try { await assert.rejects(broker.keep(checkout), /retry cleanup/) }
      finally { claimFiles.unlink = unlink }
    }
    await broker.keep(checkout)
    for (const grant of [CHECKOUT_GRANTS.live, CHECKOUT_GRANTS.copy]) {
      await broker.borrowing.revoke(grant, { kind: "person", account: LOCAL_ACCOUNT })
      await broker.keep(checkout)
    }
    assert.equal((await broker.borrowing.leases()).length, 0)
    if (mode === "other") assert.deepEqual(JSON.parse(await files.readFile(index, "utf8")), [])
    if (mode === "later") {
      const source = join(root, "main", "cache", "item")
      await files.mkdir(source)
      await files.writeFile(join(source, "data"), "recreated")
    }
    if (mode !== "marker" && mode !== "edited-marker") assert.equal(await files.readFile(join(checkout, "cache", "item"), "utf8"), "writer")
    assert.equal(await files.readFile(join(root, "main", "cache", "item", "data"), "utf8"), mode === "missing" || mode === "later" ? "recreated" : "original")
    if (mode === "replace" || mode === "swap" || mode === "edited-marker") assert.equal(await files.readFile(entry, "utf8"), "replacement")
    else if (mode === "folder") assert((await files.lstat(entry)).isSymbolicLink())
    else await assert.rejects(files.lstat(entry), { code: "ENOENT" })
  } finally {
    await broker.borrowing.close()
  }
}

if (process.argv[2] === "--child") await convert(process.argv[3], process.argv[4])
else for (const mode of ["capture-folder", "recover-folder", "other", "final-parent", "final-leaf", "later", "marker", "edited-marker", "read", "late", "swap", "missing", "before", "error", "after", "replace", "folder"]) {
  if (mode === "other" && process.platform === "win32") continue
  const root = await files.realpath(await files.mkdtemp(join(tmpdir(), "carry-recovery-")))
  try { await (mode === "capture-folder" ? convert(root, mode) : recover(root, mode)) }
  finally { await files.rm(root, { recursive: true, force: true }) }
}
