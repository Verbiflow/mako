// The desk lets go of earlier builds' compiled code once, when a new build first starts, and never again for that build.
import assert from "node:assert/strict"
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { retireOldDeskCode } from "../electron/desk-code-cache.ts"

const root = await mkdtemp(join(tmpdir(), "mako-desk-code-"))
try {
  const dist = join(root, "dist")
  const folder = join(root, "ui")
  await Promise.all([mkdir(dist), mkdir(folder)])
  let clears = 0
  const clear = async () => { clears += 1 }

  await writeFile(join(dist, "index.html"), `<script src="/assets/index-a.js"></script>`)
  assert.equal(await retireOldDeskCode(dist, folder, clear), "cleared", "a build with no record clears what came before it")
  assert.equal(clears, 1)
  assert.equal(await retireOldDeskCode(dist, folder, clear), "unchanged", "the same build keeps the code it compiled")
  assert.equal(clears, 1)

  await writeFile(join(dist, "index.html"), `<script src="/assets/index-b.js"></script>`)
  assert.equal(await retireOldDeskCode(dist, folder, clear), "cleared", "a new build clears the last one's code")
  assert.equal(clears, 2)
  assert.equal(await retireOldDeskCode(dist, folder, clear), "unchanged")

  await writeFile(join(folder, "desk-code-build.json"), "not json")
  assert.equal(await retireOldDeskCode(dist, folder, clear), "cleared", "an unreadable record counts as none")
  assert.equal(clears, 3)

  const failing = async () => { throw new Error("clearing failed") }
  await writeFile(join(dist, "index.html"), `<script src="/assets/index-c.js"></script>`)
  await assert.rejects(retireOldDeskCode(dist, folder, failing), /clearing failed/)
  assert.equal(await retireOldDeskCode(dist, folder, clear), "cleared", "a clear that failed is tried again on the next start")
  assert.deepEqual((await readdir(folder)).filter((name) => name.endsWith(".tmp")), [], "the record is written whole")
  console.log("desk code cache: ok")
} finally {
  await rm(root, { recursive: true, force: true })
}
