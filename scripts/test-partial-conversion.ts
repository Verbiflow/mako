import assert from "node:assert/strict"
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, unlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Git } from "@mako/git"
import { LocalBorrowing } from "@mako/host/base/local-borrowing"
import { CHECKOUT_GRANTS, CHECKOUT_SOURCES, CheckoutBorrowing, LOCAL_ACCOUNT, LOCAL_DEVICE } from "@mako/host/workspaces/checkout-borrowing"
import { LINKED_MARK } from "@mako/host/workspaces/worktree-carry"

const root = await realpath(await mkdtemp(join(tmpdir(), "partial-carry-")))
try {
  for (const race of ["second", "marker", "inplace"]) {
    const checkout = join(root, race)
    const main = join(root, race + "-source")
    const output = join(checkout, "output")
    const source = join(main, "output")
    await mkdir(output, { recursive: true })
    await mkdir(source, { recursive: true })
    const marker = join(output, LINKED_MARK)
    await writeFile(marker, source + "\n")
    for (const name of ["a", "b"]) {
      await mkdir(join(source, name))
      await writeFile(join(source, name, "data"), "copy")
      await symlink(join(source, name), join(output, name), "junction")
    }
    const borrowing = new LocalBorrowing({ device: LOCAL_DEVICE, account: LOCAL_ACCOUNT, sources: CHECKOUT_SOURCES })
    let count = 0
    const git = new class extends Git {
      override async output() { return "output/\0" }
    }()
    const broker = new CheckoutBorrowing({ git, borrowing, beforeLanding: async () => {
      if (++count !== 2) return
      const path = race === "second" ? join(output, "b") : marker
      if (race !== "inplace") await unlink(path)
      await writeFile(path, "writer")
    } })
    try {
      const report = await broker.bring("thread", main, checkout, [{ path: "output" }])
      assert.deepEqual(report.owned, [])
      assert.equal(await readFile(join(output, "a", "data"), "utf8"), "copy")
      await borrowing.revoke(CHECKOUT_GRANTS.copy, { kind: "person", account: LOCAL_ACCOUNT })
      await broker.keep()
      await assert.rejects(lstat(join(output, "a")), { code: "ENOENT" })
      if (race !== "second") await assert.rejects(lstat(join(output, "b")), { code: "ENOENT" })
      assert.equal(await readFile(race === "second" ? join(output, "b") : marker, "utf8"), "writer")
    } finally {
      await borrowing.close()
    }
  }
} finally {
  await rm(root, { recursive: true, force: true })
}
