import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { mock } from "node:test"
import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setImmediate as nextTurn } from "node:timers/promises"
import { Git } from "@mako/git"
import type { MoveCheckpoint } from "@mako/protocol/moves"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { PROJECT_CHECKOUT_FILE, projectCheckoutText, worktreeCheckout } from "@mako/host/contracts/thread-worktrees"
import { WorktreeHold } from "@mako/host/workspaces/worktree-hold"
import { ColdWorktrees, type ColdAccount } from "@mako/host/workspaces/cold-worktrees"
import { verifyColdRepository } from "@mako/host/workspaces/cold-worktree-checkpoint"
import { MoveCheckpointError } from "@mako/host/workspaces/move-checkpoint"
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
  sent = 0
  afterSend: (() => Promise<void>) | undefined
  lies = false
  reads = true
  async unavailable() { return this.unavailableWhy }
  async send(checkpoint: MoveCheckpoint, file: string) {
    const at = join(root, "account", checkpoint.sha256)
    await mkdir(join(root, "account"), { recursive: true })
    await copyFile(file, at)
    this.kept.set(checkpoint.sha256, at)
    this.sent++
    await this.afterSend?.()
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
    leadsOpenFins: () => false,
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

/** A dependency is cheap to detect and can change while another checkout is captured. */
async function mixedPass() {
  const area = join(root, "mixed")
  const retries = join(root, "mixed-retries.json")
  const paths = Array.from({ length: 24 }, (_, i) => join(area, String(i)))
  const rows = paths.map(path => ({
    path, thread: ThreadIdSchema.parse(randomUUID()), repoRoot: area, project: area,
    base: "a".repeat(40), branch: "topic", createdAt: 1,
  }))
  for (const path of paths) await mkdir(path, { recursive: true })
  const dependencies = new Set(paths.slice(0, 12))
  const captured: string[] = [], retired: string[] = []
  const commit = "a".repeat(40)
  const checks: object[] = []
  let probes = 0
  const cold = new ColdWorktrees({
    root: area, retries, scratch: join(root, "mixed-scratch"), now: () => 10 * DAY,
    checked: result => checks.push(result),
    worktrees: () => rows.filter(row => !retired.includes(row.path)), settings: async () => ({ days: 7, kept: [] }),
    quietAt: () => 1, leadsOpenFins: () => false, title: () => undefined,
    using: async () => [], openFiles: async () => { probes++; return [] },
    account: () => ({ unavailable: async () => undefined, send: async () => {}, heldBytes: async () => 1 }),
    checkDependency: path => {
      if (dependencies.has(path)) throw new WorktreeHold("dependency")
    },
    capture: async ({ path }) => {
      captured.push(path)
      if (path === paths[16]) dependencies.add(path)
      if (path === paths[17]) throw new WorktreeHold("ignored-entry")
      return {
        checkpoint: { version: 1, sha256: "a".repeat(64), bytes: 1, head: commit, index: commit, work: commit },
        file: path, leftOut: { entries: [], count: 0 },
        verify: async () => { if (path === paths[18]) throw new WorktreeHold("verification") },
      }
    },
    retire: async path => {
      if (path === paths[19]) throw new WorktreeHold("checkout-guard")
      retired.push(path)
    },
  })
  assert.equal(await cold.run(), 4, "twelve dependencies used to leave no capture slots for the four eligible checkouts")
  assert.deepEqual(retired, paths.slice(12, 16))
  assert.equal(probes, 9, "one preview plus two fresh checks per eligible checkout")
  assert.equal(await cold.run(), 0)
  assert.deepEqual(captured, paths.slice(12, 20))
  assert.deepEqual(retired, paths.slice(12, 16), "a dependency added during capture still prevents retirement")
  const saved = await readFile(retries, "utf8")
  for (const reason of ["dependency", "ignored-entry", "verification", "checkout-guard"])
    assert.ok(saved.includes(`"reason":"${reason}"`), reason)
  assert.equal(await cold.run(), 4, "finish the round before trying the oldest again")
  assert.deepEqual(retired, [...paths.slice(12, 16), ...paths.slice(20)])
  dependencies.delete(paths[3]!)
  assert.equal(await cold.run(), 1, "a released dependency gets a turn without waiting out a failed capture")
  assert.deepEqual(retired, [...paths.slice(12, 16), ...paths.slice(20), paths[3]])
  assert.deepEqual(captured, [...paths.slice(12), paths[3]])
  assert.deepEqual(checks, [
    { at: 10 * DAY, unconfirmed: 0, retired: 4, held: 12, deferred: 0 },
    { at: 10 * DAY, unconfirmed: 0, retired: 0, held: 4, deferred: 0 },
    { at: 10 * DAY, unconfirmed: 0, retired: 4, held: 0, deferred: 4 },
    { at: 10 * DAY, unconfirmed: 0, retired: 1, held: 11, deferred: 4 },
  ], "only completed removals count and no footprint estimate is reported as recovered space")
}

async function repeatedBlockers() {
  const area = join(root, "retry")
  const rows = Array.from({ length: 4 }, (_, index) => ({
    path: join(area, String(index)), thread: ThreadIdSchema.parse(randomUUID()),
    repoRoot: area, project: area, base: "a".repeat(40), branch: "topic", createdAt: 1,
  }))
  for (const row of rows) await mkdir(row.path, { recursive: true })
  const account = new FakeAccount()
  let now = DAY * 10, attempts = 0, scans = 0
  const cold = new ColdWorktrees({
    root: area, scratch: join(root, "retry-scratch"), now: () => now,
    worktrees: () => rows, settings: async () => ({ days: 7, kept: [] }),
    leadsOpenFins: () => false, quietAt: () => 1,
    title: () => undefined, using: async () => [], account: () => account,
    openFiles: async () => { scans++; return [] },
    capture: async row => {
      attempts++
      throw new MoveCheckpointError(row.path === rows[0]?.path ? "too-large" : "conflicts", "private detail")
    },
    retire: async () => assert.fail("blocked capture cannot retire"),
  })
  for (let hour = 0; hour < 24; hour++) {
    await cold.run()
    now += DAY / 24
  }
  assert.equal(attempts, 20, "four blocked checkouts run only at hours 0, 1, 3, 7 and 15")
  assert.equal(scans, 25, "deferred candidates need no open-file scan")
  rows[0]!.thread = ThreadIdSchema.parse(randomUUID())
  await cold.run()
  assert.equal(attempts, 21, "a different owner gets an immediate check")
  const items = await cold.items()
  assert.equal(items.length, 4)
  const reasons = await cold.reclaim(items)
  assert.equal(attempts, 25, "manual checks bypass the delay")
  assert.equal(account.sent, 0)
  for (const reason of reasons.values()) assert.doesNotMatch(String(reason), /private detail/)
}

async function projectCheckout() {
  const project = join(root, "group"), checkouts = join(root, "group-worktrees"), checkout = join(checkouts, "topic")
  const marker = join(checkout, PROJECT_CHECKOUT_FILE)
  const settingsFile = join(checkout, "settings.local.json")
  const branch = "fin/project"
  const members: Array<{ path: string; repoRoot: string; base: string }> = []
  for (const slot of ["app", "services/api"]) {
    const repoRoot = join(project, slot), path = join(checkout, slot)
    await mkdir(repoRoot, { recursive: true })
    await git.output(repoRoot, ["init", "-q", "-b", "main"])
    await writeFile(join(repoRoot, "readme.md"), "original\n")
    await writeFile(join(repoRoot, ".gitignore"), "notes.md\nnode_modules/\n")
    await git.output(repoRoot, ["add", "."])
    await commit(repoRoot, "base")
    const base = await git.output(repoRoot, ["rev-parse", "HEAD"])
    await git.output(repoRoot, ["worktree", "add", "-q", "-b", branch, path])
    members.push({ path, repoRoot, base })
  }
  await writeFile(marker, projectCheckoutText(project))
  const world = new AgentsWorld({ root: join(root, "group-host"), script: () => "ok" })
  try {
    const apex = await world.apex("codex", "full")
    const thread = ThreadIdSchema.parse(world.store.journalPlacement(apex.conversation)!.thread)
    world.store.attachWorktree({ path: checkout, thread, repoRoot: project, project, branch, base: members[0]!.base }, members)
    const service = new ThreadWorktreeService({ git, root: join(root, "group-mako"), threads: world.store })
    const account = new FakeAccount()
    service.followColdCheckpoints((hash, file) => account.read(hash, file))
    let captures = 0, replaced = false, keep = false, keepAtDelete = false
    const cold = new ColdWorktrees({
      root: checkouts, scratch: join(root, "group-scratch"), account: () => account,
      worktrees: () => world.store.worktrees().map(row => replaced ? { ...row, createdAt: row.createdAt + 1 } : row),
      settings: async () => ({ days: 7, kept: [], finishedFins: !keep }),
      leadsOpenFins: () => false, quietAt: () => Date.now() - 10 * DAY,
      title: () => "Project", openFiles: async () => [], using: async () => [],
      checkDependency: (path, rows) => service.checkDependency(path, rows),
      capture: (row, folder) => { captures++; return service.coldCapture(row, folder) },
      retire: async (path, checkpoints, check) => {
        const member = world.store.worktrees().find(row => worktreeCheckout(row) === path)!
        await service.remove(member.path, "finished", checkpoints, async () => {
          if (keepAtDelete) keep = true
        }, { checkPolicy: check })
      },
    })

    const [item] = await cold.items()
    assert.equal(item?.class, "now")
    assert.ok(item)
    const kept = async () => {
      assert.equal((await cold.items())[0]?.class, "keep")
      assert.equal(await cold.run(), 0)
      assert.notEqual((await cold.reclaim([item])).get(item.id), true, "manual reclamation rechecks a stale preview")
      assert.equal(captures, 0)
      assert.equal(account.sent, 0)
    }
    const child = join(checkouts, "retired-child")
    const source = members[1]!
    world.store.retireWorktree({
      path: child, thread: ThreadIdSchema.parse(randomUUID()), project: source.path, repoRoot: source.path,
      recorded: "child", head: source.base, base: source.base, at: Date.now(),
    })
    await kept()
    assert.match((await cold.items())[0]!.reason, /Another Thread needs/)
    world.store.forgetRetiredWorktree(child)
    assert.equal((await cold.items())[0]?.class, "now")
    keep = true
    await kept()
    keep = false
    await writeFile(settingsFile, "only here")
    await kept()
    assert.equal(await readFile(settingsFile, "utf8"), "only here")
    await rm(settingsFile)
    const extra = join(checkout, "services", "notes")
    await mkdir(extra)
    await kept()
    await rm(extra, { recursive: true })
    for (const text of ["{", projectCheckoutText("relative"), JSON.stringify({ project, notes: "mine" }) + "\n", " ".repeat(16_385)]) {
      await writeFile(marker, text)
      await kept()
    }
    await rm(marker)
    const original = join(root, "original-marker")
    await writeFile(original, projectCheckoutText(project))
    if (process.platform !== "win32") {
      await symlink(original, marker)
      await kept()
      await rm(marker)
      await symlink("missing", settingsFile)
      await kept()
      await rm(settingsFile)
      const away = join(root, "stored")
      await rename(join(checkout, "services"), away)
      await symlink(away, join(checkout, "services"))
      await kept()
      await rm(join(checkout, "services"))
      await rename(away, join(checkout, "services"))
    }
    await copyFile(original, marker)
    const app = members[0]!.path, api = members[1]!.path
    const tracked = join(app, "readme.md"), notes = join(app, "notes.md")
    const draft = join(api, "draft.txt")
    await writeFile(notes, "mine")
    await writeFile(draft, "first")
    await writeFile(tracked, "staged")
    await git.output(app, ["add", "readme.md"])
    await writeFile(tracked, "working")

    // The final check also works after Git moves a checkout. Losing its
    // in-memory proof (such as on restart) never licenses a second removal.
    const directory = await mkdtemp(join(root, "verify-"))
    const row = world.store.worktrees().find(each => each.path === app)!
    const captured = await service.coldCapture(row, directory)
    const moved = join(root, "moved")
    await git.output(row.repoRoot, ["worktree", "move", app, moved])
    const verify = (checkpoint: MoveCheckpoint) => verifyColdRepository(git, { ...row, path: moved }, directory, [], checkpoint)
    await verify(captured.checkpoint)
    await assert.rejects(verify({ ...captured.checkpoint }), /couldn't be checked/)
    await writeFile(join(moved, "notes.md"), "late")
    await assert.rejects(verify(captured.checkpoint), /changed/)
    await git.output(row.repoRoot, ["worktree", "move", moved, app])
    assert.equal(await readFile(notes, "utf8"), "late")
    await git.output(app, ["update-index", "--assume-unchanged", "readme.md"])
    await assert.rejects(service.coldCapture(row, directory), /couldn't be checked/)
    await git.output(app, ["update-index", "--no-assume-unchanged", "readme.md"])

    // A sent bundle whose reply was lost must not cause removal or a retry in this pass.
    account.afterSend = async () => { throw new Error("reply lost for " + settingsFile) }
    const outcome = (await cold.reclaim([item])).get(item.id)
    assert.equal(outcome, "The checkout could not be verified or retired.", "the error exposes no filename")
    assert.equal(account.sent, 1)
    assert.equal(await readFile(notes, "utf8"), "late")
    assert.deepEqual(world.store.retiredWorktrees(), [])

    account.afterSend = async () => { keep = true }
    assert.equal(await cold.run(), 0)
    assert.equal(account.sent, 2, "Keep all during the first upload prevents the second")
    keep = false
    const during = async (change: () => Promise<void>, upload = 2) => {
      const before = account.sent
      account.afterSend = async () => { if (account.sent === before + upload) await change() }
      assert.equal(await cold.run(), 0)
      assert.equal(account.sent, before + 2)
      assert.equal(world.store.worktrees().length, 2)
      assert.deepEqual(world.store.retiredWorktrees(), [])
      assert.deepEqual(await readdir(join(root, "group-scratch")), [])
    }
    await during(() => writeFile(settingsFile, "late"))
    assert.equal(await readFile(settingsFile, "utf8"), "late")
    await rm(settingsFile)
    await during(async () => { replaced = true })
    replaced = false
    await during(() => writeFile(tracked, "changed"))
    assert.equal(await readFile(tracked, "utf8"), "changed")
    await during(async () => { await git.output(app, ["add", "readme.md"]) })
    assert.equal(await git.output(app, ["show", ":readme.md"]), "changed")
    await writeFile(tracked, "unstaged again")
    await during(() => writeFile(notes, "edit"))
    const privateFile = join(api, "notes.md")
    await during(() => writeFile(privateFile, "new ignored file"))
    assert.equal(await readFile(privateFile, "utf8"), "new ignored file")
    await during(() => writeFile(draft, "later"), 1)
    await during(async () => { await commit(app, "committed during transfer") })
    assert.equal(await git.output(app, ["show", "HEAD:readme.md"]), "changed")
    // Keep one change staged, with a different version on disk.
    await writeFile(tracked, "new stage")
    await git.output(app, ["add", "readme.md"])
    await writeFile(tracked, "unstaged again")
    await during(async () => { await git.output(app, ["config", "--local", "test.revision", "2"]) })

    account.afterSend = undefined
    // A Fin's checkout made from another Thread's checkout names that one in its marker, not the project folder.
    const lead = projectCheckoutText(join(root, "group-worktrees", "lead"))
    await writeFile(marker, lead)
    // A marker that's no longer Mako's once the first repository has moved aside: the checkout is put back, marker and all.
    const output = git.output.bind(git)
    let swapped = false
    const moving = mock.method(git, "output", async (cwd: string, args: readonly string[], background?: boolean) => {
      const result = await output(cwd, args, background)
      if (!swapped && args[0] === "worktree" && args[1] === "move") {
        swapped = true
        await writeFile(marker, projectCheckoutText("relative"))
      }
      return result
    })
    assert.notEqual((await cold.reclaim([item])).get(item.id), true, "a marker changed during the move keeps the checkout")
    moving.mock.restore()
    assert.ok(swapped)
    assert.equal(await readFile(marker, "utf8"), projectCheckoutText("relative"), "and the changed marker stays")
    assert.equal(await git.output(app, ["rev-parse", "--show-toplevel"]), app, "with each repository back in place")
    assert.deepEqual(world.store.retiredWorktrees(), [])
    await writeFile(marker, lead)
    keepAtDelete = true
    assert.equal(await cold.run(), 0)
    assert.ok(keep, "the setting changed after Git moved the repositories aside")
    assert.equal(await readFile(tracked, "utf8"), "unstaged again")
    assert.equal(await git.output(app, ["show", ":readme.md"]), "new stage")
    assert.deepEqual(world.store.retiredWorktrees(), [])
    keepAtDelete = false
    keep = false
    assert.equal(await cold.run(), 1, "Mako's marker goes with the checkout whichever checkout it names")
    assert.equal(existsSync(checkout), false)
    assert.equal((await service.restoreRetired(checkout))?.kind, "restored")
    assert.equal(await git.output(app, ["show", ":readme.md"]), "new stage")
    assert.equal(await readFile(tracked, "utf8"), "unstaged again")
    assert.equal(await readFile(notes, "utf8"), "edit")
    assert.equal(await readFile(draft, "utf8"), "later")
    assert.equal(await readFile(privateFile, "utf8"), "new ignored file")
  } finally {
    await world.close()
  }
}

/** A checkout that fails every time waits like a blocked one, and the wait outlives the host. */
async function waitsOutliveRestarts() {
  const area = join(root, "restart")
  const retries = join(root, "restart-retries.json")
  const rows = Array.from({ length: 4 }, (_, index) => ({
    path: join(area, String(index)), thread: ThreadIdSchema.parse(randomUUID()),
    repoRoot: area, project: area, base: "a".repeat(40), branch: "topic", createdAt: 1,
  }))
  for (const row of rows) await mkdir(row.path, { recursive: true })
  const account = new FakeAccount()
  let now = DAY * 10, attempts = 0
  let unconfirmed = 0
  const host = () => new ColdWorktrees({
    checked: result => { unconfirmed += result.unconfirmed },
    root: area, scratch: join(root, "restart-scratch"), now: () => now, retries,
    worktrees: () => rows, settings: async () => ({ days: 7, kept: [] }),
    leadsOpenFins: () => false, quietAt: () => 1,
    title: () => undefined, using: async () => [], account: () => account, openFiles: async () => [],
    capture: async () => {
      attempts++
      throw new Error("private detail")
    },
    retire: async () => assert.fail("a failed capture cannot retire"),
  })
  let cold = host()
  for (let hour = 0; hour < 8; hour++) {
    await cold.run()
    now += DAY / 24
  }
  assert.equal(unconfirmed, attempts, "unexpected failures cannot be counted as safe holds")
  assert.equal(attempts, 16, "four failing checkouts run only at hours 0, 1, 3 and 7, not every hour")
  assert.doesNotMatch(await readFile(retries, "utf8"), /private detail/, "only the reason's slug is kept")
  // Each restart used to forget the waits, so the same oldest failing checkouts took every turn again.
  cold = host()
  await cold.run()
  assert.equal(attempts, 16, "a host started again keeps the waits")
  now += DAY / 3
  await cold.run()
  assert.equal(attempts, 20, "and tries again once the longest is over")
  await writeFile(retries, "{")
  cold = host()
  await cold.run()
  assert.equal(attempts, 24, "an unreadable file is no wait")
}

try {
  await mixedPass()
  await backgroundPass()
  await repeatedBlockers()
  await waitsOutliveRestarts()
  await projectCheckout()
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
    const service = new ThreadWorktreeService({ git, root: join(root, "mako"), threads: world.store })
    const account = new FakeAccount()
    service.followColdCheckpoints((sha256, file) => account.read(sha256, file))
    let quietAt: number | undefined = Date.now() - 10 * DAY, open: string[] = [], fins = false
    const kept: string[] = []
    const settings = { days: 7, kept, finishedFins: true }
    let keepDuringCapture = false
    const cold = new ColdWorktrees({
      root: join(root, "worktrees"), worktrees: () => world.store.worktrees(),
      settings: async () => ({ ...settings, kept: [...settings.kept] }),
      quietAt: () => quietAt, leadsOpenFins: () => fins, title: () => "Cold work",
      using: async () => [], openFiles: async () => open, account: () => account,
      capture: (row, folder) => {
        if (keepDuringCapture) settings.kept.push(worktree)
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
    account.unavailableWhy = "Saved worktrees fill their space on this Mac."
    assert.equal(await item(), undefined, "with no room for checkpoints there's no cold tier to list")
    const offPlan = { id: `cold:${worktree}`, store: "cold" as const, path: worktree, label: "Cold work", bytes: null, class: "now" as const, reason: "" }
    assert.equal((await cold.reclaim([offPlan])).get(offPlan.id), account.unavailableWhy, "nor does anything go if asked")
    assert.equal(existsSync(join(worktree, "notes.md")), true)
    account.unavailableWhy = undefined

    assert.equal(await cold.run(), 0, "an ignored install cannot be omitted from a retirement")
    assert.match(String((await cold.reclaim([(await item())!])).get(offPlan.id)), /omit ignored files/)
    assert.equal(await readFile(join(worktree, "node_modules", "pkg", "index.js"), "utf8"), "module.exports = 1\n")
    await rm(join(worktree, "node_modules"), { recursive: true })

    // The store doesn't confirm the bytes: nothing goes.
    account.lies = true
    const refused = await cold.reclaim([(await item())!])
    assert.match(String(refused.get(`cold:${worktree}`)), /isn't held whole/)
    assert.equal(await readFile(join(worktree, "app.ts"), "utf8"), "export const app = 2\n", "the worktree stays as it was")
    account.lies = false

    settings.finishedFins = false
    assert.equal((await item())?.class, "keep", "keeping finished Fins protects their checkouts")
    settings.finishedFins = true
    const sent = account.sent
    keepDuringCapture = true
    assert.equal(await cold.run(), 0)
    assert.equal(account.sent, sent, "a keep during capture prevents upload")
    assert.equal(existsSync(worktree), true, "a keep during capture wins over its earlier preview")
    assert.equal((await item())?.class, "keep")
    keepDuringCapture = false
    settings.kept.length = 0

    // The four oldest checkouts fail every capture. Later work must still get a turn.
    const rows = Array.from({ length: 6 }, (_, index) => ({
      ...world.store.worktrees()[0]!, path: join(root, "worktrees", String(index)),
    }))
    for (const row of rows) await mkdir(row.path)
    const attempts: string[] = []
    let looks = 0, clock = Date.now()
    const rounds = new ColdWorktrees({
      root: join(root, "worktrees"), now: () => clock, worktrees: () => rows, settings: async () => settings,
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
    assert.equal(attempts.length, 6, "a failed checkout waits an hour before its next try")
    clock += 3_600_000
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
    assert.ok(failed?.kind === "failed" && /couldn't be brought back/.test(failed.why), JSON.stringify(failed))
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
