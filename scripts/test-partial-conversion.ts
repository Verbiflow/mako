import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, readdir, unlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Git } from "@mako/git"
import { LocalBorrowing } from "@mako/host/base/local-borrowing"
import { CHECKOUT_GRANTS, CHECKOUT_SOURCES, CheckoutBorrowing, LOCAL_ACCOUNT, LOCAL_DEVICE } from "@mako/host/workspaces/checkout-borrowing"
import { LINKED_MARK } from "@mako/host/workspaces/worktree-carry"

const root = await realpath(await mkdtemp(join(tmpdir(), "partial-carry-")))
try {
  for (const race of ["second", "marker", "interrupted", "inplace"]) {
    const checkout = join(root, race)
    const main = join(root, race + "-source")
    const output = join(checkout, "output")
    const source = join(main, "output")
    await mkdir(checkout)
    await mkdir(source, { recursive: true })
    const marker = join(output, LINKED_MARK)
    for (const name of ["a", "b"]) {
      await mkdir(join(source, name))
      await writeFile(join(source, name, "data"), "copy")
    }
    const borrowing = new LocalBorrowing({ device: LOCAL_DEVICE, account: LOCAL_ACCOUNT, sources: CHECKOUT_SOURCES })
    let count = -1
    const git = new Git()
    await git.run({ cwd: main, args: ["init", "-q"] })
    await writeFile(join(main, ".gitignore"), "output/\n")
    const broker = new CheckoutBorrowing({ git, borrowing, beforeLanding: async () => {
      if (++count !== 2) return
      if (race === "interrupted") {
        const staging = join(root, ".carrying")
        const pending = await readdir(staging)
        assert.equal(pending.length, 1)
        await rm(join(staging, pending[0]), { recursive: true })
        return
      }
      const path = race === "second" ? join(output, "b") : marker
      if (race !== "inplace") await unlink(path)
      await writeFile(path, "writer")
    } })
    try {
      await broker.bring("thread", main, checkout, [{ path: "output", link: true }])
      const conversion = broker.bring("thread", main, checkout, [{ path: "output" }])
      if (race === "interrupted") await assert.rejects(conversion)
      else assert.deepEqual((await conversion).owned, [])
      assert.equal(count, 2, "both child conversions reached the lease check")
      assert.equal(await readFile(join(output, "a", "data"), "utf8"), "copy")
      await borrowing.revoke(CHECKOUT_GRANTS.copy, { kind: "person", account: LOCAL_ACCOUNT })
      await broker.keep()
      await borrowing.revoke(CHECKOUT_GRANTS.live, { kind: "person", account: LOCAL_ACCOUNT })
      await broker.keep()
      assert.equal((await borrowing.leases()).length, 0)
      await assert.rejects(lstat(join(output, "a")), { code: "ENOENT" })
      if (race !== "second") await assert.rejects(lstat(join(output, "b")), { code: "ENOENT" })
      if (race === "interrupted") {
        const recovery = (await readdir(root)).find(name => name.startsWith(".carry-claim-"))
        assert.equal(recovery, undefined, "a claimed link would bypass live lease revocation")
        assert.equal(await readFile(join(source, "b", "data"), "utf8"), "copy")
        continue
      }
      assert.equal(await readFile(race === "second" ? join(output, "b") : marker, "utf8"), "writer")
    } finally {
      await borrowing.close()
    }
  }
} finally {
  await rm(root, { recursive: true, force: true })
}
