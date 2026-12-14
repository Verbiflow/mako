// The platform switch exercises the Windows account path on POSIX too. Only directory junctions
// may reach the filesystem, even on a Windows runner where the test user can create symlinks.
import assert from "node:assert/strict"
import fs, { appendFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises"
import { syncBuiltinESMExports } from "node:module"
import os from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { mock } from "node:test"
import { parse } from "smol-toml"
import { AccountRoot } from "@mako/host/harnesses/accounts-common"
import { codexAccountCapability } from "@mako/host/harnesses/codex/accounts"
import { DiscoveryProcesses } from "@mako/host/harnesses/discovery-process"

const sandbox = await mkdtemp(join(os.tmpdir(), "codex shared homes "))
const home = join(sandbox, ".codex")
const root = new AccountRoot(join(sandbox, ".mako"))
const accounts = codexAccountCapability(root, new DiscoveryProcesses())
const account = (name: string) => root.dir("codex", name)
const index = "session_index.jsonl"
const names = (dir: string) => readFile(join(dir, index), "utf8")
const launch = (name: string) => accounts.accountEnv(name, {})
const line = (id: string, thread_name: string, day: number) =>
  JSON.stringify({ id, thread_name, updated_at: `2026-10-0${day}T00:00:00Z` }) + "\n"
const platform = Object.getOwnPropertyDescriptor(process, "platform")!
const symlink = fs.symlink
let denied = 0
try {
  mock.method(os, "homedir", () => sandbox)
  Object.defineProperty(process, "platform", { ...platform, value: "win32" })
  mock.method(fs, "symlink", async (...args: Parameters<typeof symlink>) => {
    if (args[2] === "junction") return symlink(...args)
    denied++
    throw Object.assign(new Error("Ordinary symlinks denied"), { code: "EPERM" })
  })
  syncBuiltinESMExports()
  await mkdir(home)
  await writeFile(join(home, "auth.json"), "terminal")
  await writeFile(join(home, "auth.json.bak"), "private")
  for (const name of ["one", "two"]) {
    await mkdir(account(name), { recursive: true })
    await writeFile(join(account(name), "auth.json"), JSON.stringify({ OPENAI_API_KEY: "fixture-" + name }))
  }
  assert.deepEqual(await accounts.accountEnv(null, {}), {})
  const one = account("one")
  const two = account("two")
  const first = await launch("one")
  assert.equal(first.CODEX_HOME, one)
  assert.equal(first.CODEX_SQLITE_HOME, home)
  assert.equal(denied, 0)
  for (const entry of ["sessions", "archived_sessions", "thread-writer-locks", "mcp-oauth-locks", "skills"])
    assert.equal(await realpath(join(one, entry)), await realpath(join(home, entry)))
  for (const file of [index, index + ".lock"])
    assert.equal((await stat(join(one, file), { bigint: true })).ino, (await stat(join(home, file), { bigint: true })).ino)

  assert.equal((await stat(join(home, index + ".lock"))).size, 0)
  await appendFile(join(one, index), line("same", "canonical", 2).trimEnd())
  await writeFile(join(two, index), line("same", "older", 1) + line("new", "adopt", 3) + line("new", "stale", 2))
  for (const folder of ["sessions", "archived_sessions"]) {
    await mkdir(join(two, folder, "nested"), { recursive: true })
    await mkdir(join(home, folder, "nested"), { recursive: true })
    await writeFile(join(two, folder, "nested", "different.jsonl"), "account rollout")
    await writeFile(join(two, folder, "nested", "same.jsonl"), "conflict")
    await writeFile(join(home, folder, "nested", "same.jsonl"), "canonical")
  }
  await writeFile(join(two, "state_5.sqlite"), "account database")
  await writeFile(join(two, "state_5.sqlite-wal"), "account journal")
  const database = new DatabaseSync(join(home, "state_5.sqlite"))
  try {
    database.exec("PRAGMA journal_mode=WAL; CREATE TABLE evidence (number INTEGER); INSERT INTO evidence VALUES (1)")
    const launches = await Promise.all(["two", "two", "one", "two"].map(launch))
    assert.ok(launches.every((entry) => entry.CODEX_SQLITE_HOME === home))
    const second = new DatabaseSync(join(launches[0].CODEX_SQLITE_HOME!, "state_5.sqlite"))
    try {
      second.exec("INSERT INTO evidence VALUES (2)")
      assert.equal(database.prepare("SELECT sum(number) AS total FROM evidence").get()?.total, 3)
    } finally { second.close() }
    await assert.rejects(lstat(join(one, "state_5.sqlite")), { code: "ENOENT" })
    assert.equal(await readFile(join(two, "state_5.sqlite"), "utf8"), "account database")
    assert.equal(await readFile(join(two, "state_5.sqlite-wal"), "utf8"), "account journal")
  } finally { database.close() }

  assert.equal(await names(home), line("same", "canonical", 2) + line("new", "adopt", 3))
  await appendFile(join(two, index), line("same", "later", 4))
  assert.equal(await names(one), await names(home))
  assert.ok((await names(one)).includes("later"))
  // Codex deletes a thread by replacing the index, breaking hard links to the previous file.
  await writeFile(join(home, "replacement"), line("new", "adopt", 3))
  await rename(join(home, "replacement"), join(home, index))
  await Promise.all([launch("one"), launch("two")])
  assert.equal(await names(one), line("new", "adopt", 3))
  await appendFile(join(home, index), line("next", "after replacement", 5))
  assert.equal(await names(two), await names(home))
  await writeFile(join(one, "thread-writer-locks", "thread.lock"), "held")
  assert.equal(await readFile(join(two, "thread-writer-locks", "thread.lock"), "utf8"), "held")
  for (const folder of ["sessions", "archived_sessions"]) {
    assert.equal(await readFile(join(one, folder, "nested", "different.jsonl"), "utf8"), "account rollout")
    assert.equal(await readFile(join(two, folder, "nested", "same.jsonl"), "utf8"), "canonical")
  }
  await assert.rejects(lstat(join(one, "auth.json.bak")), { code: "ENOENT" })
  assert.equal(await readFile(join(home, "auth.json"), "utf8"), "terminal")
  assert.notEqual(await readFile(join(one, "auth.json"), "utf8"), await readFile(join(two, "auth.json"), "utf8"))
  const unrelated = join(sandbox, "unrelated")
  await mkdir(unrelated)
  await writeFile(join(unrelated, "kept"), "untouched")
  await fs.unlink(join(two, "skills"))
  await symlink(unrelated, join(two, "skills"), "junction")
  await launch("two")
  assert.equal(await realpath(join(two, "skills")), await realpath(join(home, "skills")))
  assert.equal(await readFile(join(unrelated, "kept"), "utf8"), "untouched")
  const explicit = join(sandbox, "sqlite")
  assert.equal((await accounts.accountEnv("one", { CODEX_SQLITE_HOME: explicit })).CODEX_SQLITE_HOME, explicit)
  await writeFile(join(home, "config.toml"), 'sqlite_home = "database"\nlog_dir = "logs"\n')
  await launch("two")
  const config = parse(await readFile(join(two, "config.toml"), "utf8"))
  assert.equal(config.sqlite_home, join(home, "database"))
  assert.equal(config.log_dir, join(home, "logs"))
  assert.equal(config.cli_auth_credentials_store, "file")
  assert.equal(denied, 0)
  await accounts.removeAccount("two")
  assert.equal(await names(one), await names(home))
  assert.equal(await readFile(join(home, "sessions", "nested", "different.jsonl"), "utf8"), "account rollout")
  const kept = (await readdir(root.provider("codex"), { recursive: true })).filter((entry) => entry.includes(".recovered-") && entry.endsWith("same.jsonl"))
  assert.equal(kept.length, 2)
  for (const item of kept) assert.equal(await readFile(join(root.provider("codex"), item), "utf8"), "conflict")
  console.log("PASS: managed Codex shares Windows sessions, writer locks, names and SQLite paths without ordinary symlinks")
} finally {
  Object.defineProperty(process, "platform", platform)
  mock.restoreAll()
  syncBuiltinESMExports()
  await rm(sandbox, { recursive: true, force: true })
}
