import assert from "node:assert/strict"
import { test } from "node:test"
import { execFileSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { appendFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { cloneFile, cloneFileSync, cloneFolder } from "../dist/clone-file.js"
import { lazyPackage, onPackageLoad, packageLoads } from "../dist/index.js"

const loadOf = (name) => packageLoads().find((load) => load.name === name)

test("a package loads once, at its first use, for the first reason given", async () => {
  let loads = 0
  const module = { value: 1 }
  const fixture = lazyPackage("fixture-once", async () => { loads += 1; return module })
  assert.equal(loads, 0)
  assert.deepEqual(loadOf("fixture-once"), { name: "fixture-once", state: "unloaded" })
  const [first, second] = await Promise.all([fixture.load("first caller"), fixture.load("second caller")])
  assert.equal(first, module)
  assert.equal(second, module)
  assert.equal(loads, 1)
  const ready = loadOf("fixture-once")
  assert.equal(ready.state, "ready")
  assert.equal(ready.reason, "first caller")
  assert.ok(Number.isInteger(ready.ms) && ready.ms >= 0)
})

test("a failed load stays failed and names what needed it", async () => {
  let loads = 0
  const fixture = lazyPackage("fixture-failing", async () => { loads += 1; throw new Error("Cannot find package") })
  await assert.rejects(fixture.load("a feature"), /fixture-failing could not be loaded for a feature: Cannot find package/)
  await assert.rejects(fixture.load("another feature"), /for a feature/)
  assert.equal(loads, 1)
  const failed = loadOf("fixture-failing")
  assert.equal(failed.state, "failed")
  assert.equal(failed.error, "Cannot find package")
})

test("each change of state reaches the listeners, in order", async () => {
  const seen = []
  const stop = onPackageLoad((load) => { if (load.name === "fixture-listened") seen.push(load.state) })
  const fixture = lazyPackage("fixture-listened", async () => ({}))
  await fixture.load("listener")
  stop()
  assert.deepEqual(seen, ["loading", "ready"])
})

test("a second copy of this module, and a second declaration, record into the process's one record", async () => {
  const copy = await import("../dist/index.js?second-copy")
  assert.notEqual(copy.lazyPackage, lazyPackage)
  const seen = []
  const stop = onPackageLoad((load) => { if (load.name === "fixture-twice") seen.push(load.state) })
  const first = lazyPackage("fixture-twice", async () => "module")
  const second = copy.lazyPackage("fixture-twice", async () => "module")
  assert.equal(await first.load("source"), "module")
  assert.equal(await second.load("build"), "module")
  stop()
  assert.deepEqual(seen, ["loading", "ready"])
  assert.equal(copy.packageLoads().find((load) => load.name === "fixture-twice").reason, "source")
})

test("a cloned file or folder is a new file of its own, and nothing is written over", async () => {
  const folder = mkdtempSync(join(tmpdir(), "mako-clone-"))
  try {
    for (const size of [1000, 600_000]) {
      const from = join(folder, `from-${size}`)
      writeFileSync(from, randomBytes(size))
      utimesSync(from, new Date(0), new Date(0))
      for (const [name, clone] of [["async", cloneFile], ["sync", cloneFileSync]]) {
        const to = join(folder, `${name}-${size}`)
        await clone(from, to)
        assert.deepEqual(readFileSync(to), readFileSync(from))
        assert.ok(Date.now() - statSync(to).mtimeMs < 60_000, "made now, so no sweep of old temporaries takes it")
        await assert.rejects(async () => clone(from, to), { code: "EEXIST" })
        assert.deepEqual(readFileSync(to), readFileSync(from), "a refused copy leaves what is there")
        await assert.rejects(async () => clone(join(folder, "gone"), `${to}-gone`), { code: "ENOENT" })
        const linked = join(folder, `${name}-link-${size}`)
        symlinkSync(from, linked)
        await clone(linked, `${linked}-copy`)
        assert.ok(lstatSync(`${linked}-copy`).isFile(), "a link is followed, as copyFile follows it")
      }
      appendFileSync(join(folder, `async-${size}`), "more")
      assert.equal(statSync(from).size, size, "a write to the copy leaves the original")
    }
    const tree = join(folder, "tree")
    mkdirSync(join(tree, "inner"), { recursive: true })
    writeFileSync(join(tree, "inner", "file"), "text", { mode: 0o755 })
    symlinkSync("inner/file", join(tree, "link"))
    await cloneFolder(tree, join(folder, "copy"))
    assert.equal(readFileSync(join(folder, "copy", "inner", "file"), "utf8"), "text")
    assert.equal(readlinkSync(join(folder, "copy", "link")), "inner/file", "links stay as they are")
    await assert.rejects(cloneFolder(tree, join(folder, "copy")), { code: "EEXIST" })
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

test("a file locked in the Finder is copied without its lock", { skip: process.platform !== "darwin" }, async () => {
  const folder = mkdtempSync(join(tmpdir(), "mako-clone-"))
  const from = join(folder, "locked")
  writeFileSync(from, randomBytes(600_000))
  execFileSync("/usr/bin/chflags", ["uchg", from])
  try {
    await cloneFile(from, join(folder, "async"))
    cloneFileSync(from, join(folder, "sync"))
    for (const name of ["async", "sync"]) appendFileSync(join(folder, name), "more")
  } finally {
    execFileSync("/usr/bin/chflags", ["nouchg", from])
    rmSync(folder, { recursive: true, force: true })
  }
})
