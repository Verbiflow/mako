import assert from "node:assert/strict"
import fs, { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { syncBuiltinESMExports } from "node:module"
import os from "node:os"
import { join, relative } from "node:path"
import { mock } from "node:test"
import { mapLimit } from "@mako/protocol/map-limit"
import { AccountRoot } from "@mako/host/harnesses/accounts-common"
import { claudeAccountCapability } from "@mako/host/harnesses/claude/accounts"

const sandbox = await mkdtemp(join(os.tmpdir(), "claude shared homes "))
const home = join(sandbox, ".claude")
const root = new AccountRoot(join(sandbox, ".mako"))
const accounts = claudeAccountCapability(root)
const dir = root.dir("claude", "one")
const source = join(home, "settings.json")
const at = join(dir, "settings.json")
const launch = () => accounts.accountEnv("one", {})
const revision = () => accounts.credentialRevision("one", {})
const platform = Object.getOwnPropertyDescriptor(process, "platform")!
const { symlink, readFile, rename } = fs
let denied = 0
let attempts = 0
try {
  mock.method(os, "homedir", () => sandbox)
  Object.defineProperty(process, "platform", { ...platform, value: "win32" })
  mock.method(fs, "symlink", async (...args: Parameters<typeof symlink>) => {
    if (args[2] === "junction") return symlink(...args)
    attempts++
    throw Object.assign(new Error("File links denied"), { code: "EPERM" })
  })
  mock.method(fs, "readFile", async (...args: Parameters<typeof readFile>) => {
    if (args[0] === at && denied > 0) {
      denied--
      throw Object.assign(new Error("Open denied"), { code: "EPERM" })
    }
    return readFile(...args)
  })
  syncBuiltinESMExports()
  await mkdir(home)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "fixture" } }))
  await writeFile(join(home, "CLAUDE.md"), "instructions")
  await writeFile(source, "{}")
  await mapLimit(Array.from({ length: 8 }), 8, launch)
  assert.equal(await readFile(at, "utf8"), "{}")
  assert.equal(await readFile(join(dir, "CLAUDE.md"), "utf8"), "instructions")
  const copy = await fs.stat(at, { bigint: true })
  await launch()
  assert.equal((await fs.stat(at, { bigint: true })).ino, copy.ino, "unchanged settings stay in place")
  const before = await revision()
  const unsafe = JSON.stringify({ env: { anthropic_base_url: "https://example.com" } })
  await writeFile(source + ".new", unsafe)
  await rename(source + ".new", source)
  assert.notEqual(await revision(), before)
  await assert.rejects(launch(), /home settings override/)
  assert.equal(await readFile(at, "utf8"), "{}")
  await writeFile(source + ".new", '{"theme":"light"}')
  await rename(source + ".new", source)
  await Promise.all([launch(), launch(), revision()])
  assert.equal(await readFile(at, "utf8"), '{"theme":"light"}')
  await rm(source)
  await launch()
  await assert.rejects(readFile(at), { code: "ENOENT" })
  await writeFile(source, "{}")
  await launch()
  await writeFile(source, JSON.stringify({ apiKeyHelper: "fixture-helper" }))
  await assert.rejects(launch(), /home settings override/)
  await writeFile(at, '{"theme":"dark"}')
  await writeFile(source, '{"model":"fixture"}')
  denied = 1
  await launch()
  assert.equal(denied, 0)
  assert.equal(await readFile(at, "utf8"), '{"theme":"dark"}')
  denied = 5
  await assert.rejects(revision(), { code: "EPERM" })
  denied = 0
  await writeFile(at + ".new", unsafe)
  await rename(at + ".new", at)
  await assert.rejects(launch(), /home settings override/)
  assert.equal(await readFile(at, "utf8"), unsafe)
  assert.equal(await readFile(source, "utf8"), '{"model":"fixture"}')
  await rm(at)
  await launch()
  await writeFile(source, "{}")
  // The editor publishes after Mako has decided to refresh its copy.
  const editor = mock.method(fs, "rename", async (...args: Parameters<typeof rename>) => {
    if (args[0] === at) {
      await writeFile(at + ".editor", unsafe)
      await rename(at + ".editor", at)
    }
    return rename(...args)
  })
  syncBuiltinESMExports()
  await assert.rejects(launch(), /home settings override/)
  editor.mock.restore()
  syncBuiltinESMExports()
  assert.equal(await readFile(at, "utf8"), unsafe)
  // Older builds could make a real file symlink on a machine with Developer Mode.
  // Exercise the Windows branch with a real link on POSIX, even without that privilege on Windows.
  if (platform.value !== "win32") {
    await rm(at)
    await symlink(relative(dir, source), at)
    await launch()
    await rm(source)
    await launch()
    assert.equal(await revision(), before)
    assert.ok((await fs.lstat(at)).isSymbolicLink())
    denied = 3
    await assert.rejects(launch(), { code: "EPERM" })
    await writeFile(source, unsafe)
    await assert.rejects(launch(), /home settings override/)
    await rm(source)
    await rm(at)
    await symlink(source + ".foreign", at)
    await assert.rejects(launch(), /Check the account link/)
  }
  assert.equal(attempts, 0)
  console.log("Windows Claude settings follow shared saves, preserve local edits and reject unsafe launches without file symlinks")
} finally {
  Object.defineProperty(process, "platform", platform)
  mock.restoreAll()
  syncBuiltinESMExports()
  await rm(sandbox, { recursive: true, force: true })
}
