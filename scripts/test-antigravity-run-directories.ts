// The app data dir each agy launch runs in (`claimAgyRunDirectory`): agy 1.5.22 resumes, as each process starts, every
// conversation its folder's summaries say was running, so no two live agy share one, and a conversation whose agy died
// mid-turn is resumed by its own reopen, in the folder it ran in. The live proof is
// `scripts/prove-antigravity-concurrent-turns.ts`; this one runs no agy.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import fs, { link, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, symlink, unlink, utimes, writeFile } from "node:fs/promises"
import { syncBuiltinESMExports } from "node:module"
import { mock } from "node:test"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { claimAgyRunDirectory, prepareAgyRunDirectory } from "@mako/host/harnesses/antigravity/run-directory"
import { ensureAgyAccountDirectory } from "@mako/host/harnesses/antigravity/account-directory"
import { SIGN_IN_FILE, withAgyUsageHome } from "@mako/host/harnesses/antigravity/links"
import { AccountRoot } from "@mako/host/harnesses/accounts-common"
import { memorySecrets } from "@mako/host/base/secrets"
import { antigravityAccounts } from "@mako/host/harnesses/antigravity/accounts"
import { antigravityMcp } from "@mako/host/harnesses/antigravity/mcp"
import { codexMcpSource } from "@mako/host/harnesses/codex/mcp"
import { codexAccountCapability } from "@mako/host/harnesses/codex/accounts"
import { createProviderHost } from "@mako/host/harnesses/host"
import { toolHarnesses } from "@mako/host/harnesses/tool-harnesses"
import { mcpRegistry } from "@mako/host/tools/mcp-registry"
import { AGY_CLI_DATA, AGY_RUNS, AntigravityProvider, agyConversationPath, agyRunDirectory } from "@mako/sessions"
import { NativeStores } from "@mako/sessions/read-only-sqlite"

const scratch = await mkdtemp(join(tmpdir(), "mako-agy-runs-"))
const gemini = join(scratch, "Test Home", ".gemini")
const windows = process.platform === "win32"
const standardUser = process.argv.includes("--standard-user")
const directoryLink = windows ? "junction" : "dir"
const shared = join(gemini, AGY_CLI_DATA)

const ACCOUNT = "mako-antigravity-account.work"
const own = join(gemini, ACCOUNT)
const token = join(own, SIGN_IN_FILE)
const RUNNING = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d"
const DONE = "1b2c3d4e-5f60-4718-892a-3b4c5d6e7f80"
const slot = (n: number | string) => `${AGY_RUNS}/${ACCOUNT}/${n}`
let live = new Set<string>()
const running = async () => live

/** A folder's summaries as agy 1.5.22 keeps them, its columns that matter here. */
function summaries(folder: string, rows: { id: string; status: string; notFullyIdle?: boolean; steps?: number }[]) {
  const db = new DatabaseSync(join(gemini, folder, "conversation_summaries.db"))
  try {
    db.exec("CREATE TABLE IF NOT EXISTS conversation_summaries (conversation_id text PRIMARY KEY, title text NOT NULL DEFAULT '', preview text NOT NULL DEFAULT '', step_count integer NOT NULL DEFAULT 0, last_modified_time datetime NOT NULL DEFAULT '2026-12-05T10:00:00Z', workspace_uris text NOT NULL DEFAULT '[]', status text NOT NULL DEFAULT '', not_fully_idle numeric NOT NULL DEFAULT false, killed numeric NOT NULL DEFAULT false, parent_conversation_id text NOT NULL DEFAULT '', agent_name text NOT NULL DEFAULT '')")
    for (const row of rows) db.prepare("INSERT OR REPLACE INTO conversation_summaries (conversation_id, title, step_count, status, not_fully_idle) VALUES (?, 'Nightly import', ?, ?, ?)").run(row.id, row.steps ?? 2, row.status, row.notFullyIdle ? 1 : 0)
  } finally { db.close() }
}

async function sameFile(left: string, right: string) {
  const a = await stat(left, { bigint: true })
  const b = await stat(right, { bigint: true })
  assert.deepEqual([a.dev, a.ino], [b.dev, b.ino])
  assert.equal((await lstat(left)).isSymbolicLink(), !windows)
}

async function replace(path: string, value: string) {
  await writeFile(path + ".next", value)
  await rename(path + ".next", path)
}

// Before Codex starts its app-server, MCP discovery prepares every source's account, including a
// selected Antigravity key. Use real account selection but never look up or start either executable.
async function codexPreparation(key: string) {
  const userRoot = join(scratch, "mcp")
  const host = createProviderHost({ userRoot })
  const root = new AccountRoot(userRoot)
  const accounts = antigravityAccounts(root, memorySecrets())
  host.accountCapabilities.register(codexAccountCapability(root, host.discovery))
  host.accountCapabilities.register(accounts)
  for (const source of [codexMcpSource, antigravityMcp]) host.mcpSources.register({ ...source, command: () => null, cliList: null })
  await accounts.addApiKey!(key, "fixture")
  await root.writeSelection("antigravity", key)
  const previous = process.env.GEMINI_HOME
  const native = fs.symlink
  try {
    process.env.GEMINI_HOME = gemini
    if (windows) {
      // Even when the runner permits ordinary symlinks, only a real junction may succeed here.
      mock.method(fs, "symlink", async (...args: Parameters<typeof native>) => {
        if (args[2] !== "junction") throw Object.assign(new Error("symlink denied"), { code: "EPERM" })
        return native(...args)
      })
      syncBuiltinESMExports()
    }
    const snapshot = await mcpRegistry(toolHarnesses(host)).discover(scratch, "codex")
    assert.deepEqual(snapshot.providers.map(({ id, account }) => [id, account]), [["codex", "default"], ["antigravity", key]])
    console.log("PASS: Codex MCP preparation includes the selected Antigravity account")
  } finally {
    if (windows) {
      mock.restoreAll()
      syncBuiltinESMExports()
    }
    if (previous === undefined) delete process.env.GEMINI_HOME
    else process.env.GEMINI_HOME = previous
  }
}

try {
  if (standardUser) {
    assert.ok(windows)
    // Some hosted images allow ordinary symlinks even for a standard user. Check the
    // actual link types below, regardless of this process's permission to make one.
    const probe = join(scratch, "symlink-probe")
    const target = join(scratch, "empty")
    await mkdir(target)
    let allowed = true
    try {
      await symlink(target, probe, "dir")
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EPERM")) throw error
      allowed = false
    }
    if (allowed) await unlink(probe)
    console.log(`This Windows user ${allowed ? "can" : "cannot"} make ordinary directory symlinks`)
  }
  const key = "key." + RUNNING
  const keyed = "mako-antigravity-" + key
  const old = join(gemini, keyed, "conversations")
  await mkdir(old, { recursive: true })
  await writeFile(join(old, "legacy"), "keep")
  await codexPreparation(key)
  await Promise.all([ensureAgyAccountDirectory(gemini, keyed), ensureAgyAccountDirectory(gemini, keyed)])
  assert.equal(await readFile(join(shared, "conversations", "legacy"), "utf8"), "keep")
  const elsewhere = join(scratch, "other")
  await mkdir(elsewhere)
  await writeFile(join(elsewhere, "unrelated"), "leave")
  await mkdir(own)
  await symlink(elsewhere, join(own, "brain"), directoryLink)
  await ensureAgyAccountDirectory(gemini, ACCOUNT)
  for (const entry of ["conversations", "brain", "annotations", "implicit"]) {
    assert.equal(await realpath(join(own, entry)), await realpath(join(shared, entry)))
    assert.equal(await realpath(join(gemini, keyed, entry)), await realpath(join(shared, entry)))
  }
  assert.equal(await readFile(join(elsewhere, "unrelated"), "utf8"), "leave")
  console.log("PASS: saved keys and sign-ins share the same directories and preserve legacy conversations")
  await writeFile(join(own, "antigravity-oauth-token"), "token-1")
  await utimes(token, new Date(0), new Date(0))
  await writeFile(join(own, "hooks.json"), "{}")
  await mkdir(join(own, "plugins"))
  await mkdir(join(own, "log"))
  summaries(ACCOUNT, [{ id: DONE, status: "CASCADE_RUN_STATUS_IDLE" }])

  // The account's own folder while no agy runs there; a second launch meanwhile runs beside it, linked to it.
  const first = await claimAgyRunDirectory({ gemini, account: ACCOUNT, running })
  assert.equal(first.directory, ACCOUNT, "a launch alone runs in its account's folder, as before")
  const second = await claimAgyRunDirectory({ gemini, account: ACCOUNT, running })
  assert.equal(second.directory, slot(1), "a launch while the first's agy is starting runs beside it")
  const run = join(gemini, slot(1))
  for (const name of ["conversations", "brain", "annotations", "implicit", "plugins"]) {
    assert.ok((await lstat(join(run, name))).isSymbolicLink())
    assert.equal(await realpath(join(run, name)), await realpath(join(own, name)))
  }
  for (const name of [SIGN_IN_FILE, "hooks.json"]) await sameFile(join(run, name), join(own, name))
  for (const name of ["conversation_summaries.db", "log"]) await assert.rejects(lstat(join(run, name)), `its ${name} is its own, made by agy`)
  first.release()
  second.release()
  console.log("PASS: a launch runs in its account's folder, and one beside it while that's taken, linked to the account's")

  // Taken by an agy this host didn't start (another host's, or one that outlived its host): the process table says.
  live = new Set([ACCOUNT])
  const beside = await claimAgyRunDirectory({ gemini, account: ACCOUNT, running })
  assert.equal(beside.directory, slot(1))
  live = new Set([ACCOUNT, slot(1)])
  const third = await claimAgyRunDirectory({ gemini, account: ACCOUNT, running })
  assert.equal(third.directory, slot(2), "each live agy has its own folder")
  beside.release()
  if (windows) {
    live = new Set([ACCOUNT, slot(1).replaceAll("/", "\\")])
    const next = await claimAgyRunDirectory({ gemini, account: ACCOUNT, running })
    assert.equal(next.directory, slot(3))
    next.release()
  }
  third.release()
  live = new Set()
  // Two launches at once never get one folder.
  const both = await Promise.all([claimAgyRunDirectory({ gemini, account: ACCOUNT, running }), claimAgyRunDirectory({ gemini, account: ACCOUNT, running })])
  assert.notEqual(both[0].directory, both[1].directory)
  for (const each of both) each.release()
  console.log("PASS: a folder an agy runs in, by the process table or a launch of this host's, is never handed out again")

  // A conversation whose agy died mid-turn: its own reopen takes the folder that says so, any other launch one that doesn't.
  summaries(ACCOUNT, [{ id: RUNNING, status: "CASCADE_RUN_STATUS_RUNNING" }])
  const other = await claimAgyRunDirectory({ gemini, account: ACCOUNT, running })
  assert.equal(other.directory, slot(1), "another Thread's launch leaves the unfinished turn for its own")
  const reopen = await claimAgyRunDirectory({ gemini, account: ACCOUNT, resume: RUNNING, running })
  assert.equal(reopen.directory, ACCOUNT, "the conversation's reopen runs where agy resumes it")
  other.release()
  reopen.release()
  summaries(ACCOUNT, [{ id: RUNNING, status: "CASCADE_RUN_STATUS_IDLE", notFullyIdle: true }])
  const busy = await claimAgyRunDirectory({ gemini, account: ACCOUNT, running })
  assert.equal(busy.directory, slot(1), "background work left running counts as unfinished too, as agy reads it")
  busy.release()
  summaries(ACCOUNT, [{ id: RUNNING, status: "CASCADE_RUN_STATUS_IDLE" }])
  console.log("PASS: a conversation whose agy died mid-turn is resumed by its own reopen, in the folder it ran in, and by no other launch")

  // A sign-in agy refreshed in the folder beside, which replaced its link with a file, goes back to the account.
  const launched = join(run, SIGN_IN_FILE)
  await replace(launched, "token-2")
  await prepareAgyRunDirectory(gemini, ACCOUNT, slot(1))
  assert.equal(await readFile(token, "utf8"), "token-2")
  await sameFile(launched, token)
  await replace(token, "new login")
  await utimes(token, new Date(0), new Date(0))
  await prepareAgyRunDirectory(gemini, ACCOUNT, slot(1))
  assert.equal(await readFile(launched, "utf8"), "new login", "a stale hard link cannot undo a new login, even one with an older timestamp")
  await sameFile(launched, token)
  await unlink(join(run, "hooks.json"))
  const foreign = join(elsewhere, "unrelated")
  if (windows) await link(foreign, join(run, "hooks.json"))
  else await symlink(foreign, join(run, "hooks.json"))
  await prepareAgyRunDirectory(gemini, ACCOUNT, slot(1))
  await sameFile(join(run, "hooks.json"), join(own, "hooks.json"))
  assert.equal(await readFile(foreign, "utf8"), "leave")
  const idle = await Promise.all(Array.from({ length: 4 }, () => claimAgyRunDirectory({ gemini, account: ACCOUNT, runsNoTurn: true, running })))
  for (const warm of idle) {
    assert.equal(warm.directory, slot("idle"))
    await sameFile(join(gemini, warm.directory, SIGN_IN_FILE), token)
    warm.release()
  }
  if (standardUser) {
    const folders = [join(gemini, keyed), own, run, join(gemini, slot("idle"))]
    const paths = folders.flatMap((folder) => ["conversations", "brain", "annotations", "implicit"].map((name) => join(folder, name)))
    paths.push(join(run, "plugins"), join(gemini, slot("idle"), "plugins"))
    execFileSync("pwsh", ["-NoProfile", "-NonInteractive", "-File", "scripts/windows-host/antigravity-accounts.ps1", "-CheckJunctions", ...paths], { stdio: "inherit" })
  }
  await assert.rejects(prepareAgyRunDirectory(gemini, ACCOUNT, `${AGY_RUNS}/different/1`))
  await symlink(elsewhere, join(gemini, slot(9)), directoryLink)
  await assert.rejects(prepareAgyRunDirectory(gemini, ACCOUNT, slot(9)))
  assert.deepEqual(await readdir(elsewhere), ["unrelated"])
  console.log("PASS: a refreshed sign-in goes back to its account, and a warm-up runs apart")

  // Readers: the launch's folder from its environment, never another account's or outside Mako's.
  const env = { HOME: scratch, MAKO_AGY_DATA_DIRECTORY: ACCOUNT }
  assert.equal(agyRunDirectory({ ...env, MAKO_AGY_RUN_DIRECTORY: slot(1) }), slot(1))
  assert.equal(agyRunDirectory(env), ACCOUNT)
  for (const wrong of [`${AGY_RUNS}/mako-antigravity-account.other/1`, `${AGY_RUNS}/${ACCOUNT}/../../x`, "antigravity-cli", `${AGY_RUNS}/${ACCOUNT}/0`])
    assert.equal(agyRunDirectory({ ...env, MAKO_AGY_RUN_DIRECTORY: wrong }), ACCOUNT, `not ${wrong}`)

  // The catalog finds a conversation whose summary row only the folder it ran in holds.
  const database = join(shared, "conversations", `${DONE}.db`)
  await writeFile(database, "")
  assert.equal(agyConversationPath({ GEMINI_HOME: gemini, MAKO_AGY_DATA_DIRECTORY: ACCOUNT }, DONE), database)
  if (windows) assert.equal(agyRunDirectory({ ...env, MAKO_AGY_RUN_DIRECTORY: slot(1).replaceAll("/", "\\") }), slot(1))
  summaries(AGY_CLI_DATA, [])
  const provider = new AntigravityProvider(new NativeStores(false), gemini)
  const [file] = await provider.discover()
  assert.ok(file)
  if (windows) assert.equal(provider.watchTarget(database.replaceAll("\\", "/")), database.replaceAll("\\", "/"))
  summaries(slot(1), [{ id: DONE, status: "CASCADE_RUN_STATUS_IDLE" }])
  await rm(join(own, "conversation_summaries.db"))
  assert.equal((await provider.peek(file))?.title, "Nightly import", "its row is read where agy wrote it")
  console.log("PASS: Mako reads a launch's folder where it ran, and a conversation's summary from whichever folder holds it")
  const usageFile = (home: string) => join(home, ".gemini", AGY_CLI_DATA, SIGN_IN_FILE)
  const usage = (read: (home: string) => Promise<void>) => withAgyUsageHome(gemini, ACCOUNT, read)
  await usage(async (home) => {
    await sameFile(usageFile(home), token)
    assert.deepEqual(await readdir(join(home, ".gemini", AGY_CLI_DATA)), [SIGN_IN_FILE])
    await replace(usageFile(home), "refreshed")
  })
  assert.equal(await readFile(token, "utf8"), "refreshed")
  await assert.rejects(usage(async (home) => {
    await replace(usageFile(home), "late")
    await replace(token, "newer account")
    throw new Error("usage failed")
  }), /usage failed/)
  assert.equal(await readFile(token, "utf8"), "newer account")
  await usage(async (home) => {
    await replace(usageFile(home), "late")
    await unlink(token)
  })
  await assert.rejects(lstat(token), { code: "ENOENT" })
  assert.ok(!(await readdir(join(gemini, AGY_RUNS, ACCOUNT))).some((name) => name.startsWith(".usage-")))
  await prepareAgyRunDirectory(gemini, ACCOUNT, slot(1))
  await assert.rejects(stat(launched), { code: "ENOENT" })
  if (windows) await assert.rejects(lstat(launched), { code: "ENOENT" })
  console.log("PASS: usage publishes only the current account's refresh and always removes its home")

  const root = new AccountRoot(scratch)
  const accounts = antigravityAccounts(root, memorySecrets())
  const previous = process.env.GEMINI_HOME
  try {
    process.env.GEMINI_HOME = gemini
    const runs = join(gemini, AGY_RUNS)
    await rename(runs, runs + ".saved")
    await mkdir(join(elsewhere, ACCOUNT))
    await symlink(elsewhere, runs, directoryLink)
    await assert.rejects(accounts.removeAccount("work"), /points elsewhere/)
    assert.ok((await stat(join(elsewhere, ACCOUNT))).isDirectory())
    await unlink(runs)
    await rename(runs + ".saved", runs)
    await accounts.removeAccount("work")
  } finally {
    if (previous === undefined) delete process.env.GEMINI_HOME
    else process.env.GEMINI_HOME = previous
  }
  await assert.rejects(lstat(own), { code: "ENOENT" })
  await assert.rejects(lstat(join(gemini, AGY_RUNS, ACCOUNT)), { code: "ENOENT" })
  assert.equal(await readFile(foreign, "utf8"), "leave")
  assert.equal(await readFile(join(old, "legacy"), "utf8"), "keep")
  assert.ok((await stat(database)).isFile())
  console.log("PASS: account removal preserves the shared store, other accounts and unrelated junction targets")
} finally {
  await rm(scratch, { recursive: true, force: true })
}
