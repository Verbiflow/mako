import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { promises as files } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { Git } from "@mako/git"
import { CHECKOUT_GRANTS, CheckoutBorrowing, LOCAL_ACCOUNT } from "@mako/host/workspaces/checkout-borrowing"

const git = new Git()
const claim = (path: string) => basename(path) === "entry" && basename(dirname(path)).startsWith(".carry-claim-")
async function convert(root: string, mode: string) {
  const main = join(root, "main")
  const checkout = join(root, "checkout")
  await files.mkdir(join(main, "cache", "item"), { recursive: true })
  await files.mkdir(checkout)
  execFileSync("git", ["init", "-q"], { cwd: main })
  await files.writeFile(join(main, ".gitignore"), "cache/\n")
  await files.writeFile(join(main, "cache", "item", "data"), "original")
  const broker = CheckoutBorrowing.open(git, join(root, "broker"))
  await broker.bring("test", main, checkout, [{ path: "cache", link: true }])
  if (mode === "missing") await files.rm(join(main, "cache", "item"), { recursive: true })
  const unlink = files.unlink
  files.unlink = async path => {
    if (!claim(String(path))) return unlink(path)
    if (mode === "missing") assert((await files.lstat(path)).isSymbolicLink())
    else assert.equal(await files.readFile(join(String(path), "data"), "utf8"), "original")
    await files.writeFile(join(checkout, "cache", "item"), "writer", { flag: "wx" })
    if (mode === "error") throw Object.assign(new Error("injected failure"), { code: "EIO" })
    if (mode === "after") await unlink(path)
    process.exit(91)
  }
  await assert.rejects(broker.bring("test", main, checkout, [{ path: "cache" }]), /previous entry remains/)
  await broker.borrowing.close()
}

async function recover(root: string, mode: string) {
  const child = spawnSync(process.execPath, ["--import", "tsx", import.meta.filename, "--child", root, mode], { encoding: "utf8" })
  assert.equal(child.status, mode === "error" ? 0 : 91, child.stderr)
  const checkout = join(root, "checkout")
  const held = (await files.readdir(root)).find(name => name.startsWith(".carry-claim-"))
  assert(held)
  const entry = join(root, held, "entry")
  if (mode === "missing") {
    const source = join(root, "main", "cache", "item")
    await files.mkdir(source)
    await files.writeFile(join(source, "data"), "recreated")
    assert.equal(await files.readFile(join(entry, "data"), "utf8"), "recreated")
  }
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
    if (mode === "error") {
      const unlink = files.unlink
      files.unlink = async path => {
        if (claim(String(path))) throw Object.assign(new Error("retry cleanup"), { code: "EIO" })
        return unlink(path)
      }
      try { await assert.rejects(broker.keep(checkout), /retry cleanup/) }
      finally { files.unlink = unlink }
    }
    await broker.keep(checkout)
    for (const grant of [CHECKOUT_GRANTS.live, CHECKOUT_GRANTS.copy]) {
      await broker.borrowing.revoke(grant, { kind: "person", account: LOCAL_ACCOUNT })
      await broker.keep(checkout)
    }
    assert.equal((await broker.borrowing.leases()).length, 0)
    assert.equal(await files.readFile(join(checkout, "cache", "item"), "utf8"), "writer")
    assert.equal(await files.readFile(join(root, "main", "cache", "item", "data"), "utf8"), mode === "missing" ? "recreated" : "original")
    if (mode === "replace") assert.equal(await files.readFile(entry, "utf8"), "replacement")
    else if (mode === "folder") assert((await files.lstat(entry)).isSymbolicLink())
    else await assert.rejects(files.lstat(entry), { code: "ENOENT" })
  } finally {
    await broker.borrowing.close()
  }
}

if (process.argv[2] === "--child") await convert(process.argv[3], process.argv[4])
else for (const mode of ["missing", "before", "error", "after", "replace", "folder"]) {
  const root = await files.realpath(await files.mkdtemp(join(tmpdir(), "carry-recovery-")))
  try { await recover(root, mode) }
  finally { await files.rm(root, { recursive: true, force: true }) }
}
