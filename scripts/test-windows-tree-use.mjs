import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { testScratch } from "./lib/test-scratch.mjs"

if (process.platform === "win32") {
  const helper = fileURLToPath(new URL("../build/mako-windows.exe", import.meta.url))
  const scratch = testScratch("tree-use-")
  const root = join(scratch, "checkout Ω"), hold = join(scratch, "hold")
  const folder = join(root, "nested"), file = join(folder, "data")
  mkdirSync(folder, { recursive: true })
  writeFileSync(file, "keep")
  const probe = path => execFileSync(helper, ["tree-use", path], { encoding: "utf8", timeout: 10000 }).trim().split(/\r?\n/)
  const clear = ["clear", "done"], held = ["held", "done"]
  assert.deepEqual(probe(root), clear)
  assert.throws(() => probe(join(root, "missing")))
  assert.throws(() => probe(file))
  const outside = join(scratch, "outside"), link = join(folder, "link")
  mkdirSync(outside)
  symlinkSync(outside, link, "junction")
  try {
    assert.throws(() => probe(root))
    assert.throws(() => probe(link))
  } finally { unlinkSync(link) }
  for (const mode of ["r", "r+"]) {
    const fd = openSync(file, mode)
    try {
      assert.deepEqual(probe(root), held)
      assert.equal(readFileSync(fd, "utf8"), "keep")
    } finally { closeSync(fd) }
  }
  const previous = process.cwd()
  process.chdir(folder)
  try { assert.deepEqual(probe(root), held) } finally { process.chdir(previous) }
  assert.deepEqual(probe(root), clear)
  renameSync(root, hold)
  const moved = join(hold, "nested", "data")
  const fd = openSync(moved, "r")
  try { assert.deepEqual(probe(hold), held) } finally { closeSync(fd) }
  assert.deepEqual(probe(hold), clear)
  assert.equal(readFileSync(moved, "utf8"), "keep")
  console.log("Windows tree use passed")
}
