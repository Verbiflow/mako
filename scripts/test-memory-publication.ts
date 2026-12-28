import assert from "node:assert/strict"
import fs from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mock } from "node:test"
import { MemoryFiles, memoryPath, recoverMemoryWrite } from "@mako/host/base/memory-files"

const home = { scope: "you" } as const
const original = { ...home, id: "first", topic: "Reports", lesson: "Before", savedAt: 1, confirmedAt: 1, quote: "Before" }
const editor = "## Reports\n\nEditor\n"
const root = fs.mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "memory-publication-"))
const target = memoryPath(root, home)
const index = join(root, "rule-layers.json")
const read = (path: string) => fs.readFileSync(path, "utf8")
const { renameSync, linkSync } = fs
try {
  new MemoryFiles(root, undefined).write({ memories: [original] })
  const before = read(index)
  const writer = new MemoryFiles(root, before)
  writer.read(JSON.parse(before))
  let injected = false
  for (const [name, place] of [["renameSync", renameSync], ["linkSync", linkSync]] as const) {
    mock.method(fs, name, (source: string, destination: string) => {
      if (!injected && destination === target) {
        injected = true
        fs.writeFileSync(target, editor)
      }
      place(source, destination)
    })
  }
  syncBuiltinESMExports()
  assert.throws(() => writer.write({ memories: [{ ...original, lesson: "After" }] }))
  assert.ok(injected)
  assert.equal(read(target), editor)
  assert.equal(read(index), before)
  recoverMemoryWrite(root)
  const [edited] = new MemoryFiles(root, before).read(JSON.parse(before))
  assert.equal(edited?.id, original.id)
  assert.equal(edited?.quote, undefined)
} finally {
  mock.restoreAll()
  syncBuiltinESMExports()
  fs.rmSync(root, { recursive: true, force: true })
}
