import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setImmediate as nextTurn } from "node:timers/promises"
import { Git } from "@mako/git"
import type { MoveCheckpoint } from "@mako/protocol/moves"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { ColdWorktrees, type ColdAccount } from "@mako/host/workspaces/cold-worktrees"
import { ThreadWorktreeService } from "@mako/host/workspaces/thread-worktrees"
import { AgentsWorld } from "./lib/agents-world.ts"

/**
 * A cold Thread's worktree goes to the account whole and comes back whole (docs/storage.md, `ColdWorktrees`). On
 * 2026-11-30, 39.6 GB of one Mac's worktrees were held by uncommitted work or ignored files only they had.
 *
 * Real Git: a worktree with an unpushed commit, a staged change, an unstaged one, an untracked file and an ignored file
 * only it holds is captured, sent, confirmed by the account's own size for its hash, then retired; the next message
 * makes it again with every one of those as it was, and installed packages are not brought back. It never goes while
 * the account lacks the bytes, without the cloud plan, while its Thread is hot or anything has it open; a failed read
 * back changes nothing and keeps the record for the next try.
 */
const root = await realpath(await mkdtemp(join(tmpdir(), "mako-cold-worktrees-")))
const git = new Git()
const commit = (cwd: string, message: string) => git.output(cwd, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "-c", "commit.gpgSign=false", "commit", "-qm", message])
const DAY = 86_400_000

/** The account, as a map of checkpoints by hash, with switches for what it holds and whether it's reachable. */
class FakeAccount implements ColdAccount {
  readonly kept = new Map<string, string>()
  unavailableWhy: string | undefined
  lies = false
  reads = true
  async unavailable() { return this.unavailableWhy }
  async send(checkpoint: MoveCheckpoint, file: string) {
    const at = join(root, "account", checkpoint.sha256)
    await mkdir(join(root, "account"), { recursive: true })
    await copyFile(file, at)
    this.kept.set(checkpoint.sha256, at)
  }
  async heldBytes(sha256: string) {
    const at = this.kept.get(sha256)
    if (!at || this.lies) return null
    return (await stat(at)).size
  }
  async read(sha256: string, file: string) {
    const at = this.kept.get(sha256)
    if (!at || !this.reads) throw new Error("The account couldn't be reached.")
    await copyFile(at, file)
  }
}

/** An automatic pass should leave time for live work even when no checkout goes. */
async function backgroundPass() {
  const project = join(root, "project")
  const scratch = join(root, "bundles")
  const worktrees = join(root, "many")
  const now = Date.now()
  const folders = Array.from({ length: 24 }, (_, index) => join(worktrees, String(index)))
  const age = new Map<string, number>()
  const rows = folders.flatMap((folder, index) => {
    const thread = ThreadIdSchema.parse(randomUUID())
    age.set(thread, now - 10 * DAY + index)
    return ["front", "back"].map(slot => ({
      thread, project, repoRoot: join(project, slot), path: join(folder, slot),
      branch: "topic", base: "a".repeat(40), createdAt: now - 11 * DAY,
    }))
  }).reverse()
  for (const row of rows) await mkdir(row.path, { recursive: true })
  const account = new FakeAccount()
  const unrelated = Array.from({ length: 1024 }, (_, i) => join(root, "other", String(i)))
  let hot = true, quiet = 0, labels = 0, registries = 0, scans = 0
  const probes: string[] = [], captures: string[] = []
  const cold = new ColdWorktrees({
    root: worktrees, scratch, account: () => account,
    worktrees: () => { registries++; return rows },
    settings: async () => ({ days: 7, kept: [], finishedFins: true }),
    closedFinished: () => false, leadsOpenFins: () => false,
    quietAt: thread => { quiet++; return hot ? now : age.get(thread) },
    title: () => { labels++; return "Fixture" },
    openFiles: async () => {
      scans++
      // The first checkout has an open descendant. Another opens between preview and capture.
      return [...unrelated, join(folders[0]!, "front", "file"), ...(scans >= 3 ? [folders[16]!] : [])]
    },
    using: async path => { probes.push(path); return folders.indexOf(path) < 16 ? ["busy"] : [] },
    capture: async row => { captures.push(row.path); throw new Error("Too large") },
    retire: async () => assert.fail("no capture succeeded"),
  })
  const turn = nextTurn().then(() => quiet)
  const pass = cold.run()
  assert.equal(cold.run(), pass)
  assert.equal(await pass, 0)
  assert.ok(await turn < folders.length, "a live callback runs before the hot scan finishes")
  assert.equal(quiet, folders.length, "one age lookup per checkout across both repositories")
  assert.equal(scans, 0)
  hot = false
  assert.equal(await cold.run(), 0)
  assert.equal(registries, 2, "one registry snapshot per preliminary pass")
  assert.equal(scans, 1)
  assert.deepEqual(probes, folders.slice(1, 16), "the open and busy oldest checkouts exhaust the probe budget")
  assert.equal(await cold.run(), 0)
  assert.equal(scans, 6, "a new preview and four independent checks before capture")
  assert.deepEqual(captures, folders.slice(17, 20).map(folder => join(folder, "back")), "the next four get a turn and a newly open checkout stays")
  assert.deepEqual(await readdir(scratch), [])
  assert.equal(labels, 0)
  const items = await cold.items()
  assert.equal(items.length, folders.length, "explicit review still checks every checkout")
  assert.equal(items.filter(item => item.class === "now").length, 7)
}

try {
  await backgroundPass()
  const project = join(root, "project"), remote = join(root, "remote.git"), worktree = join(root, "worktrees", "cold")
  await mkdir(project, { recursive: true })
  await git.output(project, ["init", "-q", "-b", "main"])
  await writeFile(join(project, ".gitignore"), "node_modules/\nnotes.md\n")
  await writeFile(join(project, "app.ts"), "export const app = 1\n")
  await git.output(project, ["add", "."]); await commit(project, "base")
  await git.output(root, ["init", "-q", "--bare", remote])
  await git.output(project, ["remote", "add", "origin", remote])
  await git.output(project, ["push", "-q", "origin", "main"])
  await git.output(project, ["fetch", "-q", "origin"])
  await git.output(project, ["remote", "set-head", "origin", "main"])
  const base = await git.output(project, ["rev-parse", "HEAD"])
  await git.output(project, ["worktree", "add", "-q", "-b", "fin/cold", worktree])
  // An unpushed commit, a staged change, an unstaged one, an untracked file, an ignored file only it holds, an install.
  await writeFile(join(worktree, "committed.ts"), "export const committed = 1\n")
  await git.output(worktree, ["add", "."]); await commit(worktree, "unpushed work")
  const head = await git.output(worktree, ["rev-parse", "HEAD"])
  await writeFile(join(worktree, "staged.ts"), "export const staged = 1\n")
  await git.output(worktree, ["add", "staged.ts"])
  await writeFile(join(worktree, "app.ts"), "export const app = 2\n")
  await writeFile(join(worktree, "untracked.ts"), "export const untracked = 1\n")
  await writeFile(join(worktree, "notes.md"), "the person's own notes\n")
  await mkdir(join(worktree, "node_modules", "pkg"), { recursive: true })
  await writeFile(join(worktree, "node_modules", "pkg", "index.js"), "module.exports = 1\n")

  const world = new AgentsWorld({ root: join(root, "host"), script: () => "ok" })
  try {
    const apex = await world.apex("codex", "full")
    const thread = ThreadIdSchema.parse(world.store.journalPlacement(apex.conversation)!.thread)
    world.store.attachWorktree({ path: worktree, thread, repoRoot: project, project, branch: "fin/cold", base })
    const service = new ThreadWorktreeService(git, join(root, "mako"), world.store)
    const account = new FakeAccount()
    service.followColdCheckpoints((sha256, file) => account.read(sha256, file))
    let quietAt: number | undefined = Date.now() - 10 * DAY, open: string[] = [], fins = false
    const kept: string[] = []
    const settings = { days: 7, kept, finishedFins: true }
    let keepDuringUpload = false
    const cold = new ColdWorktrees({
      root: join(root, "worktrees"), worktrees: () => world.store.worktrees(), closedFinished: () => true,
      settings: async () => ({ ...settings, kept: [...settings.kept] }),
      quietAt: () => quietAt, leadsOpenFins: () => fins, title: () => "Cold work",
      using: async () => [], openFiles: async () => open, account: () => account,
      capture: (row, folder) => {
        if (keepDuringUpload) settings.kept.push(worktree)
        return service.coldCapture(row, folder)
      },
      retire: async (path, checkpoints) => { await service.remove(path, "finished", checkpoints) },
      scratch: join(root, "scratch"),
    })
    const item = async () => (await cold.items()).find((each) => each.path === worktree)

    // Hot, at work, leading Fins, or open: not the cold tier's, or kept.
    quietAt = Date.now() - 2 * DAY
    assert.equal(await item(), undefined, "a Thread worked in within the hot days isn't cold")
    quietAt = undefined
    assert.equal(await item(), undefined, "nor one at work")
    quietAt = Date.now() - 10 * DAY; fins = true
    assert.equal(await item(), undefined, "nor an Apex with a Fin still open")
    fins = false; open = [join(worktree, "app.ts")]
    assert.equal((await item())?.class, "keep", "an open file keeps it")
    open = []
    account.unavailableWhy = "Cold Threads go to your Mako cloud on the cloud plan."
    assert.equal(await item(), undefined, "without the cloud plan there's no cold tier to list")
    const offPlan = { id: `cold:${worktree}`, store: "cold" as const, path: worktree, label: "Cold work", bytes: null, class: "now" as const, reason: "" }
    assert.equal((await cold.reclaim([offPlan])).get(offPlan.id), account.unavailableWhy, "nor does anything go if asked")
    assert.equal(existsSync(join(worktree, "notes.md")), true)
    account.unavailableWhy = undefined

    // The account doesn't confirm the bytes: nothing goes.
    account.lies = true
    const refused = await cold.reclaim([(await item())!])
    assert.match(String(refused.get(`cold:${worktree}`)), /doesn't hold/)
    assert.equal(await readFile(join(worktree, "app.ts"), "utf8"), "export const app = 2\n", "the worktree stays as it was")
    account.lies = false

    settings.finishedFins = false
    assert.equal((await item())?.class, "keep", "keeping finished Fins protects their checkouts")
    settings.finishedFins = true
    keepDuringUpload = true
    assert.equal(await cold.run(), 0)
    assert.equal(existsSync(worktree), true, "a keep during upload wins over its earlier preview")
    assert.equal((await item())?.class, "keep")
    keepDuringUpload = false
    settings.kept.length = 0

    // The four oldest checkouts fail every capture. Later work must still get a turn.
    const rows = Array.from({ length: 6 }, (_, index) => ({
      ...world.store.worktrees()[0]!, path: join(root, "worktrees", String(index)),
    }))
    for (const row of rows) await mkdir(row.path)
    const attempts: string[] = []
    let looks = 0
    const rounds = new ColdWorktrees({
      root: join(root, "worktrees"), worktrees: () => rows, settings: async () => settings, closedFinished: () => false,
      quietAt: () => quietAt, leadsOpenFins: () => false, title: () => undefined,
      using: async () => [], openFiles: async () => { looks += 1; return [] }, account: () => account,
      capture: async (row) => { attempts.push(row.path); throw new Error("Too large") },
      retire: async () => assert.fail("cannot retire after a failed capture"),
      scratch: join(root, "scratch"),
    })
    assert.equal(await rounds.run(), 0)
    assert.equal(looks, 5, "one preview scan and a fresh scan before each capture")
    assert.equal(attempts.length, 4)
    assert.equal(await rounds.run(), 0)
    assert.deepEqual(attempts, rows.map((row) => row.path))
    await rounds.run()
    assert.deepEqual(attempts.slice(6), attempts.slice(0, 4), "failures are reconsidered next round")

    // It goes: captured, sent, confirmed, retired with its checkpoint on record.
    assert.equal((await item())?.class, "now")
    assert.equal(await cold.run(), 1)
    assert.equal(existsSync(worktree), false, "the checkout is gone")
    const [record] = world.store.retiredWorktrees()
    assert.ok(record?.checkpoint && account.kept.has(record.checkpoint.sha256), "kept on record with the checkpoint the account holds")

    // A failed read back changes nothing and keeps the record.
    account.reads = false
    const failed = await service.restoreRetired(join(worktree, "src"))
    assert.ok(failed?.kind === "failed" && /Mako cloud/.test(failed.why), JSON.stringify(failed))
    assert.equal(existsSync(join(worktree, "app.ts")), false, "nothing half made")
    assert.equal(world.store.retiredWorktrees().length, 1)
    // The failed read may have raced a writer. A readable HEAD alone mustn't spend the retirement record on retry.
    service.followColdCheckpoints(async (hash, file) => {
      await writeFile(join(worktree, "notes.md"), "during read")
      await account.read(hash, file)
    })
    assert.equal((await service.restoreRetired(worktree))?.kind, "failed")
    assert.equal((await service.restoreRetired(worktree))?.kind, "failed")
    assert.equal(await readFile(join(worktree, "notes.md"), "utf8"), "during read")
    assert.deepEqual(world.store.retiredWorktrees(), [record])
    await git.output(project, ["worktree", "remove", "--force", worktree])
    service.followColdCheckpoints((hash, file) => account.read(hash, file))
    account.reads = true

    // The next message makes it again, as it was.
    const back = await service.restoreRetired(worktree)
    assert.ok(back?.kind === "restored", JSON.stringify(back))
    assert.equal(await git.output(worktree, ["rev-parse", "HEAD"]), head, "the unpushed commit")
    assert.equal(await git.output(worktree, ["symbolic-ref", "--short", "HEAD"]), "fin/cold")
    assert.equal(await git.output(worktree, ["diff", "--cached", "--name-only"]), "staged.ts", "what was staged is staged")
    assert.equal(await readFile(join(worktree, "app.ts"), "utf8"), "export const app = 2\n", "the unstaged change")
    assert.equal(await readFile(join(worktree, "untracked.ts"), "utf8"), "export const untracked = 1\n", "the untracked file")
    assert.equal(await readFile(join(worktree, "notes.md"), "utf8"), "the person's own notes\n", "the ignored file only it held")
    assert.equal(existsSync(join(worktree, "node_modules")), false, "installs are made again, not carried")
    assert.deepEqual(world.store.retiredWorktrees(), [])
    assert.deepEqual(world.store.worktrees().map((row) => row.path), [worktree])
  } finally {
    await world.close()
  }
  console.log("cold worktrees: whole work to the account and back; never hot, open, unconfirmed or off the cloud plan; a failed read keeps the record")
} finally {
  git.close()
  await rm(root, { recursive: true, force: true })
}
