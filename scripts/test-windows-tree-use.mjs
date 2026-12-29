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
  mkdirSync(join(outside, "child"))
  symlinkSync(outside, link, "junction")
  try {
    assert.throws(() => probe(root))
    assert.throws(() => probe(link))
    assert.throws(() => probe(join(link, "child")))
  } finally { unlinkSync(link) }
  for (const mode of ["r", "r+"]) {
    const fd = openSync(file, mode)
    try {
      assert.deepEqual(probe(root), held)
      assert.equal(readFileSync(fd, "utf8"), "keep")
    } finally { closeSync(fd) }
  }
  const powershell = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
  const locked = execFileSync(powershell, ["-NoProfile", "-NonInteractive", "-Command", `
    $ErrorActionPreference = 'Stop'
    $file = [IO.File]::Open($env:TEST_FILE, 'Open', 'Read', 'None')
    try {
      & $env:TEST_HELPER tree-use $env:TEST_TREE
      if ($LASTEXITCODE -ne 0 -or $file.ReadByte() -ne 107) { throw 'Lost exclusive reader' }
    } finally { $file.Dispose() }
  `], { encoding: "utf8", timeout: 15000, env: { ...process.env, TEST_FILE: file, TEST_HELPER: helper, TEST_TREE: root } })
  assert.deepEqual(locked.trim().split(/\r?\n/), held)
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
  writeFileSync(moved + ":extra", "private")
  assert.throws(() => probe(hold))
  assert.equal(readFileSync(moved + ":extra", "utf8"), "private")
  console.log("Windows tree use passed")
}
