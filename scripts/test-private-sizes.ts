import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { link, lstat, mkdtemp, realpath, rm, truncate, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { PrivateSizes } from "@mako/host/workspaces/private-sizes"

test("APFS private data excludes clones, changed identities and other names, with a bounded batch", { skip: process.platform !== "darwin" }, async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "private-sizes-")))
  try {
    const helper = join(root, "helper")
    execFileSync(process.execPath, ["scripts/build-file-events.mjs", "--require", "--output", helper])
    const original = join(root, "original"), clone = join(root, "clone\nwith newline")
    const size = 4 * 1024 ** 2
    await writeFile(original, Buffer.alloc(size, 42))
    execFileSync("/bin/cp", ["-c", original, clone])
    const batch = new PrivateSizes()
    const offer = async (path: string) => {
      const info = await lstat(path, { bigint: true })
      batch.offer(path, info, Number(info.blocks * 512n))
    }
    await offer(clone)
    assert.equal(await batch.measure(join(root, "missing")), undefined)
    assert.deepEqual(await batch.measure(helper), { covered: size, privateBytes: 0 })
    await truncate(clone, 0)
    assert.equal(await batch.measure(helper), undefined)
    await offer(original)
    assert.deepEqual(await batch.measure(helper), { covered: size, privateBytes: size })
    await link(original, join(root, "alias"))
    assert.equal(await batch.measure(helper), undefined)
    const files = new PrivateSizes()
    const info = await lstat(original, { bigint: true })
    files.offer(original, info, size)
    assert.equal(await files.measure(helper), undefined)
    for (let i = 0; i < 129; i++) {
      const path = join(root, String(i))
      await writeFile(path, "fixture")
      files.offer(path, await lstat(path, { bigint: true }), size)
    }
    assert.equal((await files.measure(helper))?.covered, 128 * size)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
