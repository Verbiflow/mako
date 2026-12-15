// The app data dir each agy launch runs in (`claimAgyRunDirectory`): agy 1.5.22 resumes, as each process starts, every
// conversation its folder's summaries say was running, so no two live agy share one, and a conversation whose agy died
// mid-turn is resumed by its own reopen, in the folder it ran in. The live proof is
// `scripts/prove-antigravity-concurrent-turns.ts`; this one runs no agy.
import assert from "node:assert/strict"
import { lstat, mkdir, mkdtemp, readFile, readlink, rm, symlink, utimes, writeFile } from "node:fs/promises"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { claimAgyRunDirectory, prepareAgyRunDirectory } from "@mako/host/harnesses/antigravity/run-directory"
import { ensureAgyAccountDirectory } from "@mako/host/harnesses/antigravity/account-directory"
import { AGY_CLI_DATA, AGY_RUNS, AntigravityProvider, agyRunDirectory } from "@mako/sessions"
import { NativeStores } from "@mako/sessions/read-only-sqlite"

const scratch = await mkdtemp(join(tmpdir(), "mako-agy-runs-"))
const gemini = join(scratch, ".gemini")
const ACCOUNT = "mako-antigravity-account.work"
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

try {
  await ensureAgyAccountDirectory(gemini, ACCOUNT)
  const own = join(gemini, ACCOUNT)
  await writeFile(join(own, "antigravity-oauth-token"), "token-1")
  await writeFile(join(own, "hooks.json"), "{}")
  await mkdir(join(own, "log"))
  summaries(ACCOUNT, [{ id: DONE, status: "CASCADE_RUN_STATUS_IDLE" }])

  // The account's own folder while no agy runs there; a second launch meanwhile runs beside it, linked to it.
  const first = await claimAgyRunDirectory({ gemini, account: ACCOUNT, running })
  assert.equal(first.directory, ACCOUNT, "a launch alone runs in its account's folder, as before")
  const second = await claimAgyRunDirectory({ gemini, account: ACCOUNT, running })
  assert.equal(second.directory, slot(1), "a launch while the first's agy is starting runs beside it")
  const run = join(gemini, slot(1))
  for (const name of ["conversations", "brain", "annotations", "implicit", "antigravity-oauth-token", "hooks.json"])
    assert.equal(await readlink(join(run, name)), join(own, name), `its ${name} is the account's`)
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
  await rm(join(run, "antigravity-oauth-token"))
  await writeFile(join(run, "antigravity-oauth-token"), "token-2")
  await utimes(join(own, "antigravity-oauth-token"), new Date(Date.now() - 60_000), new Date(Date.now() - 60_000))
  await prepareAgyRunDirectory(gemini, ACCOUNT, slot(1))
  assert.equal(await readFile(join(own, "antigravity-oauth-token"), "utf8"), "token-2", "the account keeps the refreshed sign-in")
  assert.equal(await readlink(join(run, "antigravity-oauth-token")), join(own, "antigravity-oauth-token"))
  // A link to anything else is put back.
  await rm(join(run, "hooks.json"))
  await symlink(join(scratch, "elsewhere"), join(run, "hooks.json"))
  await prepareAgyRunDirectory(gemini, ACCOUNT, slot(1))
  assert.equal(await readlink(join(run, "hooks.json")), join(own, "hooks.json"))
  const warm = await claimAgyRunDirectory({ gemini, account: ACCOUNT, runsNoTurn: true, running })
  assert.equal(warm.directory, slot("idle"), "a warm-up or the model catalog runs in a folder that never runs a turn")
  console.log("PASS: a refreshed sign-in goes back to its account, and a warm-up runs apart")

  // Readers: the launch's folder from its environment, never another account's or outside Mako's.
  const env = { HOME: scratch, MAKO_AGY_DATA_DIRECTORY: ACCOUNT }
  assert.equal(agyRunDirectory({ ...env, MAKO_AGY_RUN_DIRECTORY: slot(1) }), slot(1))
  assert.equal(agyRunDirectory(env), ACCOUNT)
  for (const wrong of [`${AGY_RUNS}/mako-antigravity-account.other/1`, `${AGY_RUNS}/${ACCOUNT}/../../x`, "antigravity-cli", `${AGY_RUNS}/${ACCOUNT}/0`])
    assert.equal(agyRunDirectory({ ...env, MAKO_AGY_RUN_DIRECTORY: wrong }), ACCOUNT, `not ${wrong}`)

  // The catalog finds a conversation whose summary row only the folder it ran in holds.
  const shared = join(gemini, AGY_CLI_DATA)
  await writeFile(join(shared, "conversations", `${DONE}.db`), "")
  summaries(AGY_CLI_DATA, [])
  const provider = new AntigravityProvider(new NativeStores(false), gemini)
  const [file] = await provider.discover()
  assert.ok(file)
  summaries(slot(1), [{ id: DONE, status: "CASCADE_RUN_STATUS_IDLE" }])
  await rm(join(own, "conversation_summaries.db"))
  assert.equal((await provider.peek(file))?.title, "Nightly import", "its row is read where agy wrote it")
  console.log("PASS: Mako reads a launch's folder where it ran, and a conversation's summary from whichever folder holds it")
} finally {
  await rm(scratch, { recursive: true, force: true })
}
