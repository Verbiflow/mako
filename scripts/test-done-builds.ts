import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { lstat, mkdir, readFile, truncate, writeFile } from "node:fs/promises"
import { testScratch } from "./lib/test-scratch.mjs"
import { dirname, join } from "node:path"
import { test } from "node:test"
import type { DoneBuildsPass, DoneBuildsReport } from "@mako/host/contracts/done-builds"
import { MakoStorage } from "@mako/host/usage/storage"
import { declareStorageMethods } from "@mako/host/usage/storage-methods"

function desk(history: string) {
  const storage = new MakoStorage({ roots: [dirname(history)], collectors: () => [], emit: () => {}, measure: async () => new Map() })
  let report: (() => Promise<DoneBuildsReport>) | undefined
  let remove: (() => Promise<DoneBuildsPass>) | undefined
  declareStorageMethods({ handle(channel, listener) {
    if (channel === "mako:done-builds") {
      // SAFETY: the registered history reader takes no arguments and returns the legacy report.
      report = listener as () => Promise<DoneBuildsReport>
    }
    if (channel === "mako:done-builds-free") {
      // SAFETY: this legacy no-argument call wraps the report with its freed byte count.
      remove = listener as () => Promise<DoneBuildsPass>
    }
  } }, storage, history)
  assert.ok(report && remove)
  return { report, remove, storage }
}

test("an old desk's Remove, a disk check and restart leave installs, kept scratch and interrupted moves intact", async () => {
  const root = testScratch("mako-done-builds-")
  const history = join(root, "done-builds.json")
  const note = join(root, "done-builds-aside.json")
  const freed = [{ thread: randomUUID(), bytes: 123, at: 1 }]
  await writeFile(history, JSON.stringify({ version: 1, freed }))
  const aside = join(root, `.target.mako-removing-${randomUUID()}`)
  const files = ["node_modules/pkg/patch.ts", "src/unsynced.ts", "scratch/.keep", "scratch/target/render", "target/output"].map((path) => join(root, path))
  for (const folder of [aside, join(root, "target"), join(root, "scratch/target")]) {
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, "CACHEDIR.TAG"), "Signature: 8a477f597d28d172789f06886806bc55")
    await writeFile(join(folder, "build"), "")
    await truncate(join(folder, "build"), 60 * 1024 ** 2)
  }
  const info = await lstat(aside, { bigint: true })
  const record = JSON.stringify({ version: 1, aside: [{ path: aside, device: String(info.dev), inode: String(info.ino), born: String(info.birthtimeNs) }] })
  await writeFile(note, record)
  await writeFile(join(root, ".gitignore"), "node_modules/\ntarget/\n")
  for (const path of files) {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, "sole copy")
  }
  for (const path of [join(aside, "late-write"), join(aside, "resumed")]) {
    const host = desk(history)
    await writeFile(path, "sole copy")
    files.push(path)
    const report = await host.report()
    assert.deepEqual(report, { at: null, held: [], freeing: false, freed })
    await host.storage.watch()
    assert.deepEqual(await host.remove(), { report, freedBytes: 0 })
    assert.equal(await readFile(note, "utf8"), record)
    for (const file of files) assert.equal(await readFile(file, "utf8"), "sole copy")
  }
})
