import fs from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import * as files from "node:fs/promises"
import assert from "node:assert/strict"
import { test } from "node:test"
import { execFileSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { appendFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { cloneFile, cloneFileSync, cloneFolder, copyTree } from "../dist/clone-file.js"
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
    if (process.platform !== "darwin") {
      await assert.rejects(cloneFolder(tree, join(folder, "copy")), { code: "ENOTSUP" })
      await copyTree(tree, join(folder, "copy"), files)
    } else await cloneFolder(tree, join(folder, "copy"))
    assert.equal(readFileSync(join(folder, "copy", "inner", "file"), "utf8"), "text")
    assert.equal(readlinkSync(join(folder, "copy", "link")), "inner/file", "links stay as they are")
    if (process.platform === "darwin") await assert.rejects(cloneFolder(tree, join(folder, "copy")), { code: "EEXIST" })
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

test("concurrent copies leave one independent winner and no partial file", async (t) => {
  const root = await files.mkdtemp(join(tmpdir(), "mako-racing-"))
  t.after(() => files.rm(root, { recursive: true, force: true }))
  const from = join(root, "source")
  const to = join(root, "winner")
  const bytes = randomBytes(512 * 1024)
  await files.writeFile(from, bytes)
  const results = await Promise.allSettled([cloneFile(from, to), cloneFile(from, to)])
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1)
  assert.equal(results.find(result => result.status === "rejected").reason.code, "EEXIST")
  assert.equal((await files.stat(to)).nlink, 1)
  await files.writeFile(from, "changed")
  assert.deepEqual(await files.readFile(to), bytes)
  assert.deepEqual((await files.readdir(root)).sort(), ["source", "winner"])
})

test("each pair reaches the native copy, with failures preserved", async (t) => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")
  t.after(() => Object.defineProperty(process, "platform", platform))
  const exclusive = files.constants.COPYFILE_FICLONE | files.constants.COPYFILE_EXCL
  for (const value of ["linux", "win32"]) {
    Object.defineProperty(process, "platform", { ...platform, value })
    const calls = []
    const disk = {
      async copyFile(from, to, flags) {
        calls.push([from, to, flags])
        if (from === "full") throw Object.assign(new Error("full"), { code: "ENOSPC" })
      },
      async utimes(path) { calls.push(path) },
      async link(from, to) { calls.push([from, to]) },
      async rm(path) { calls.push(path) },
    }
    await assert.rejects(cloneFile("full", "b", disk), { code: "ENOSPC" })
    await cloneFile("a", "b", disk)
    const target = calls[1][1]
    assert.equal(target === "b", value === "linux")
    assert.deepEqual(calls, [["full", calls[0][1], exclusive], ["a", target, exclusive],
      ...value === "win32" ? [target, [target, "b"], target] : []])
  }
})

test("a staged tree keeps relative links, modes and filters", async (t) => {
  const root = await files.mkdtemp(join(tmpdir(), "mako-tree-"))
  t.after(() => files.rm(root, { recursive: true, force: true }))
  const from = join(root, "source")
  const to = join(root, "stage")
  await files.mkdir(from)
  await files.writeFile(join(from, "run"), "original", { mode: 0o755 })
  await files.writeFile(join(from, "omit"), "")
  await files.symlink("run", join(from, "link"))
  await copyTree(from, to, files, path => path !== join(from, "omit"))
  assert.deepEqual((await files.readdir(to)).sort(), ["link", "run"])
  assert.equal(await files.readlink(join(to, "link")), "run")
  assert.equal((await files.stat(join(to, "run"))).mode, (await files.stat(join(from, "run"))).mode)
  await files.writeFile(join(to, "run"), "changed")
  assert.equal(await files.readFile(join(from, "run"), "utf8"), "original")
})

test("a failed Mac publication falls back only when unsupported", { skip: process.platform !== "darwin" }, async (t) => {
  const root = await files.mkdtemp(join(tmpdir(), "mako-publish-"))
  t.after(() => files.rm(root, { recursive: true, force: true }))
  const source = join(root, "source")
  const dest = join(root, "dest")
  await files.writeFile(source, randomBytes(512 * 1024))
  const fail = code => ({ ...files, async link() { throw Object.assign(new Error(code), { code }) } })
  await assert.rejects(cloneFile(source, dest, fail("EIO")), { code: "EIO" })
  assert.deepEqual(await files.readdir(root), ["source"])
  await cloneFile(source, dest, fail("ENOTSUP"))
  assert.deepEqual(await files.readFile(dest), await files.readFile(source))
  await files.unlink(dest)
  await files.symlink("missing", dest)
  await assert.rejects(cloneFile(source, dest), { code: "EEXIST" })
  assert.equal(await files.readlink(dest), "missing")
  assert.deepEqual((await files.readdir(root)).sort(), ["dest", "source"])
})

test("racing folder copies never merge or nest their trees", { skip: process.platform !== "darwin" }, async (t) => {
  const root = await files.mkdtemp(join(tmpdir(), "mako-folders-"))
  t.after(() => files.rm(root, { recursive: true, force: true }))
  const dest = join(root, "dst")
  const sources = ["first", "second"]
  for (const source of sources) {
    await files.mkdir(join(root, source))
    await files.writeFile(join(root, source, "file"), source)
  }
  const results = await Promise.allSettled(sources.map(source => cloneFolder(join(root, source), dest)))
  const winner = results.findIndex(result => result.status === "fulfilled")
  assert.notEqual(winner, -1)
  assert.equal(results[1 - winner].status, "rejected")
  assert.deepEqual(await files.readdir(dest), ["file"])
  assert.equal(await files.readFile(join(dest, "file"), "utf8"), sources[winner])
  assert.deepEqual((await files.readdir(root)).sort(), ["dst", "first", "second"])
})

test("a competing empty or populated folder keeps its identity and a failed copy can retry", { skip: process.platform !== "darwin" }, async (t) => {
  const root = await files.mkdtemp(join(tmpdir(), "mako-folder-failure-"))
  t.after(() => files.rm(root, { recursive: true, force: true }))
  const from = join(root, "tree")
  await files.mkdir(from)
  await files.writeFile(join(from, "file"), "input")
  for (const empty of [true, false]) {
    const dest = join(root, String(empty))
    let winner
    const disk = { ...files, async mkdtemp(prefix) {
      await files.mkdir(dest, { mode: 0o750 })
      winner = await files.stat(dest)
      if (!empty) {
        await files.writeFile(join(dest, "file"), "winner")
        await files.writeFile(join(dest, "other"), "unrelated")
      }
      return files.mkdtemp(prefix)
    } }
    await assert.rejects(cloneFolder(from, dest, disk))
    assert.equal((await files.stat(dest)).ino, winner.ino)
    if (empty) assert.deepEqual(await files.readdir(dest), [])
    else {
      assert.equal(await files.readFile(join(dest, "file"), "utf8"), "winner")
      assert.equal(await files.readFile(join(dest, "other"), "utf8"), "unrelated")
    }
    await files.rm(dest, { recursive: true })
    await cloneFolder(from, dest)
    assert.equal(await files.readFile(join(dest, "file"), "utf8"), "input")
  }
  assert.deepEqual((await files.readdir(root)).sort(), ["false", "tree", "true"])
})

test("a staging failure cleans only the private tree and permits immediate retry", { skip: process.platform !== "darwin" }, async (t) => {
  const root = await files.mkdtemp(join(tmpdir(), "mako-retry-"))
  t.after(() => files.rm(root, { recursive: true, force: true }))
  const from = join(root, "tree")
  const dest = join(root, "dest")
  await files.mkdir(from)
  await files.writeFile(join(from, "file"), "input")
  // A missing input makes cp -c hand off to the fallback. Fail after
  // creating a partial tree so cleanup and retry both have work to do.
  const disk = { ...files, async cp(_, target) {
    await files.mkdir(target)
    throw Object.assign(new Error("failed"), { code: "EIO" })
  } }
  await assert.rejects(cloneFolder(join(root, "absent"), dest, disk), { code: "EIO" })
  assert.deepEqual(await files.readdir(root), ["tree"])
  await cloneFolder(from, dest)
  assert.equal(await files.readFile(join(dest, "file"), "utf8"), "input")
})

test("unsupported folder publication refuses before touching the destination", async (t) => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")
  t.after(() => Object.defineProperty(process, "platform", platform))
  for (const value of ["linux", "win32"]) {
    Object.defineProperty(process, "platform", { ...platform, value })
    await assert.rejects(cloneFolder("input", "winner", {}), { code: "ENOTSUP" })
  }
})

test("Windows timestamp failures leave another writer's file alone", async (t) => {
  const root = await files.mkdtemp(join(tmpdir(), "mako-age-"))
  t.after(() => files.rm(root, { recursive: true, force: true }))
  const platform = Object.getOwnPropertyDescriptor(process, "platform")
  const original = fs.utimesSync
  t.after(() => {
    Object.defineProperty(process, "platform", platform)
    fs.utimesSync = original
    syncBuiltinESMExports()
  })
  const source = join(root, "input")
  await files.writeFile(source, "original")
  Object.defineProperty(process, "platform", { ...platform, value: "win32" })
  for (const name of ["async", "sync"]) {
    const dest = join(root, name)
    const aside = dest + ".aside"
    const interrupt = path => {
      if (path === dest) fs.renameSync(dest, aside)
      fs.writeFileSync(dest, "winner", { flag: "wx" })
      throw Object.assign(new Error("timestamp failed"), { code: "EPERM" })
    }
    if (name === "async") {
      await assert.rejects(cloneFile(source, dest, { ...files, utimes: interrupt }), { code: "EPERM" })
    } else {
      fs.utimesSync = interrupt
      syncBuiltinESMExports()
      assert.throws(() => cloneFileSync(source, dest), { code: "EPERM" })
    }
    assert.equal(await files.readFile(dest, "utf8"), "winner")
  }
  assert.deepEqual((await files.readdir(root)).sort(), ["async", "input", "sync"])
})

test("Windows without links publishes the timestamped copy exclusively", async (t) => {
  const root = await files.mkdtemp(join(tmpdir(), "mako-no-links-"))
  t.after(() => files.rm(root, { recursive: true, force: true }))
  const platform = Object.getOwnPropertyDescriptor(process, "platform")
  t.after(() => Object.defineProperty(process, "platform", platform))
  const source = join(root, "source")
  const dest = join(root, "dest")
  await files.writeFile(source, "original")
  await files.utimes(source, 1, 1)
  Object.defineProperty(process, "platform", { ...platform, value: "win32" })
  const disk = { ...files, async link() { throw Object.assign(new Error("no links"), { code: "EOPNOTSUPP" }) } }
  await cloneFile(source, dest, disk)
  assert.equal(await files.readFile(dest, "utf8"), "original")
  assert.ok(Date.now() - (await files.stat(dest)).mtimeMs < 60_000)
  await files.writeFile(dest, "winner")
  await assert.rejects(cloneFile(source, dest, disk), { code: "EEXIST" })
  assert.equal(await files.readFile(dest, "utf8"), "winner")
  assert.deepEqual((await files.readdir(root)).sort(), ["dest", "source"])
})
