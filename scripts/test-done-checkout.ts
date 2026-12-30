import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises"
import { mock } from "node:test"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { FINISHED_CLOSE } from "@mako/host/contracts/agents"
import { Git } from "@mako/git"
import { ThreadStore } from "@mako/host/threads/store"
import { ThreadWorktreeService } from "@mako/host/workspaces/thread-worktrees"
import { WorktreeRetention } from "@mako/host/workspaces/worktree-retention"
import { coldHolding } from "@mako/host/workspaces/cold-removal"
import { checkoutRecovery, inspectDone } from "@mako/host/workspaces/done-checkout"
import { DoneRetirement } from "@mako/host/workspaces/done-retirement"

const root = await realpath(await mkdtemp(join(tmpdir(), "done-checkout-")))
const store = new ThreadStore(join(root, "threads.sqlite"))
try {
  const git = new Git()
  const project = join(root, "project"), managed = join(root, "worktrees"), path = join(managed, "example")
  await mkdir(project)
  await git.output(project, ["init", "-q", "-b", "main"])
  await git.output(project, ["config", "user.name", "Test"])
  await git.output(project, ["config", "user.email", "test@example.com"])
  await writeFile(join(project, ".gitignore"), "node_modules/\n")
  await git.output(project, ["add", "."])
  await git.output(project, ["commit", "-qm", "base"])
  const base = await git.output(project, ["rev-parse", "HEAD"])
  await git.output(project, ["worktree", "add", "-b", "example", path])
  const { thread } = store.registerJournal({ conversationId: randomUUID(), createdAt: 1, harness: "codex", bindings: [] }, { kind: "service", name: "migration" })
  store.attachWorktree({ path, thread, repoRoot: project, project, branch: "example", base })
  const worktrees = new ThreadWorktreeService({ git, root: managed, threads: store })
  let active = false, held = false, undo = false
  let atHold: (() => Promise<void>) | undefined
  let now = Date.now(), archived = false, online = true
  const retention = new WorktreeRetention({
    file: join(root, "worktree-retention.json"), root: managed, worktrees: () => store.worktrees(), finished: () => 1,
    now: () => now, closedFinished: () => true,
    using: async () => [], openFiles: async () => [], repository: (row, refresh) => worktrees.retirementRepository(row, refresh),
    fetch: async () => {}, remove: async () => assert.fail(),
  })
  const done = new DoneRetirement({
    root, current: id => store.markEntry(id),
    recovery: id => checkoutRecovery(store, managed, id),
    checkoutOwner: id => online ? store.markEntry(id) : undefined,
    inspect: (id, mark, review) => inspectDone({
      archived: () => archived,
      root, store, worktrees, retention,
      finished: () => active ? undefined : 1,
      settled: async () => {},
      using: async () => false,
      openFiles: async folder => {
        if (folder !== path) await atHold?.()
        if (undo && folder !== path) store.workStarted(thread)
        return held ? [join(folder, ".gitignore")] : []
      },
      allocated: async () => 4096,
    }, id, mark, review),
  })
  const preview = async () => (await done.preview([thread]))[0]!
  const approve = () => store.markThread({ operationId: randomUUID(), thread, actor: store.person(), change: { status: "done" }, humanDone: true })
  active = true
  assert.match((await preview()).reason, /active/)
  active = false
  held = true
  assert.match((await preview()).reason, /open/)
  held = false
  const install = join(path, "node_modules")
  await mkdir(install)
  await writeFile(join(install, "patch"), "unique")
  assert.match((await preview()).reason, /Ignored/)
  await done.heard([approve()])
  assert.equal(await readFile(join(install, "patch"), "utf8"), "unique")
  await rm(install, { recursive: true })
  assert.equal((await preview()).eligible, true, (await preview()).reason)
  const cleanup = (await preview()).cleanup
  assert.ok(cleanup?.state === "claimed")
  assert.equal(cleanup.checkout.state, "kept")
  assert.match(cleanup.checkout.reason, /Ignored/)
  await done.heard(store.doneRequests())
  assert.equal(store.worktrees().length, 1, "an old protected request never acts on changed files")
  const conversation = store.threadConversations([thread]).get(thread)![0]![0]!
  const wait = randomUUID()
  const arm = (id: string) => store.armTurnWait({ id, thread, conversation, description: "Pending", items: [], returnWhen: "any", createdAt: 1, endsBy: 2, met: {}, state: "armed" })
  arm(wait)
  assert.equal((await preview()).eligible, false)
  store.claimTurnWait(wait, { at: 3, why: "time", request: randomUUID(), text: "resuming" })
  assert.equal((await preview()).eligible, false, "a fired wait can still wake this Thread")
  await done.heard([approve()])
  assert.equal(store.worktrees().length, 1)
  store.markTurnWaitDelivered(wait, 4)
  assert.equal((await preview()).eligible, true, "a delivered wait no longer protects a settled checkout")
  const lateWait = randomUUID()
  atHold = async () => {
    arm(lateWait)
    store.claimTurnWait(lateWait, { at: 3, why: "time", request: randomUUID(), text: "resuming" })
  }
  await done.heard([approve()])
  atHold = undefined
  assert.equal(store.undeliveredTurnWaits().length, 1)
  assert.equal(store.worktrees().length, 1, "a late undelivered wake puts the checkout back")
  assert.equal(store.retiredWorktrees().length, 0)
  store.markTurnWaitDelivered(lateWait, 4)
  assert.equal((await preview()).eligible, true)
  const queued = { op: "start:pending:1", tree: thread, at: Date.now(), record: "{}" }
  store.queueSpawn(queued)
  assert.equal((await preview()).eligible, false, "a queued Fin has no edge yet")
  store.unqueueSpawn(queued.op)
  atHold = async () => store.queueSpawn({ ...queued, away: true })
  await done.heard([approve()])
  assert.equal(store.worktrees().length, 1)
  store.unqueueSpawn(queued.op)
  atHold = undefined
  undo = true
  await done.heard([approve()])
  assert.equal(store.worktrees().length, 1)
  assert.equal(store.retiredWorktrees().length, 0)
  assert.equal(await readFile(join(path, ".gitignore"), "utf8"), "node_modules/\n")
  undo = false
  let moved = false
  const execution = store.execution.bind(store)
  const changed = mock.method(store, "execution", (session: Parameters<ThreadStore["execution"]>[0]) => {
    const owner = execution(session)
    return moved && owner ? { ...owner, generation: owner.generation + 1 } : owner
  })
  atHold = async () => { moved = true }
  await done.heard([approve()])
  changed.mock.restore()
  assert.equal(moved, true)
  assert.equal(store.worktrees().length, 1, "a new local generation still invalidates approval")
  assert.equal(store.retiredWorktrees().length, 0)
  const data = join(root, "thread-data", thread)
  await mkdir(data, { recursive: true })
  const keep = join(data, ".keep")
  for (const stage of [1, 2]) {
    let checks = 0
    atHold = async () => {
      if (++checks === stage) await writeFile(keep, "keep")
    }
    await done.heard([approve()])
    assert.equal(await readFile(keep, "utf8"), "keep")
    assert.equal(store.worktrees().length, 1, "a late .keep protects the moved checkout")
    assert.equal(store.retiredWorktrees().length, 0)
    await rm(keep)
  }
  atHold = undefined
  const keepAll = () => retention.configure({ kind: "mode", mode: "preview", finishedFins: false })
  const allow = () => retention.configure({ kind: "mode", mode: "checkout", finishedFins: true })
  atHold = keepAll
  await done.heard([approve()])
  atHold = undefined
  assert.equal((await preview()).receipt?.state, "kept")
  assert.match((await preview()).reason, /retention settings/)
  assert.equal(store.worktrees().length, 1, "Keep all wins even after the move")
  assert.equal(store.retiredWorktrees().length, 0)
  await allow()
  await done.heard(store.doneRequests())
  assert.equal(store.worktrees().length, 1, "changing settings never repeats the request")
  const admin = await git.output(path, ["rev-parse", "--absolute-git-dir"])
  await git.output(project, ["config", "extensions.worktreeConfig", "true"])
  await git.output(path, ["config", "--worktree", "example.personal", "unique"])
  assert.equal((await preview()).eligible, false)
  await done.heard([approve()])
  assert.equal(await git.output(path, ["config", "--worktree", "example.personal"]), "unique")
  await rm(join(admin, "config.worktree"))
  const patch = join(admin, "personal.patch")
  for (const file of [patch, join(admin, "index.lock"), join(admin, "logs", "private")]) {
    await writeFile(file, "unique")
    assert.equal((await preview()).eligible, false)
    await rm(file)
  }
  await git.output(path, ["update-ref", "refs/worktree/private", base])
  assert.equal((await preview()).eligible, false)
  await git.output(path, ["update-ref", "-d", "refs/worktree/private"])
  assert.equal((await preview()).eligible, true)
  atHold = async () => writeFile(patch, "late change")
  await done.heard([approve()])
  assert.equal(store.worktrees().length, 1)
  assert.equal(await readFile(patch, "utf8"), "late change")
  await rm(patch)
  atHold = undefined
  await writeFile(join(path, "unique"), "only here")
  await git.output(path, ["add", "unique"])
  await git.output(path, ["commit", "-qm", "new tip"])
  const tip = await git.output(path, ["rev-parse", "HEAD"])
  await done.heard([approve()])
  assert.equal((await preview()).receipt?.state, "retired", JSON.stringify(await preview()))
  assert.equal(store.worktrees().length, 0)
  const pin = store.retiredWorktrees()[0]?.pinned
  assert.ok(pin)
  await git.output(project, ["branch", "-f", "example", base])
  assert.equal((await worktrees.restoreRetired(path))?.kind, "failed")
  assert.equal(await git.output(project, ["rev-parse", pin]), tip)
  assert.equal(store.retiredWorktrees()[0]?.head, tip)
  await git.output(project, ["branch", "-f", "example", tip])
  // Force a change after the initial branch check, as a checkout hook can.
  const output = git.output.bind(git)
  const changing = mock.method(git, "output", async (cwd: string, args: readonly string[], background?: boolean) => {
    const result = await output(cwd, args, background)
    if (cwd === path && args.includes("reset")) await output(path, ["reset", "--hard", base])
    return result
  })
  assert.equal((await worktrees.restoreRetired(path))?.kind, "failed")
  changing.mock.restore()
  assert.equal(store.retiredWorktrees()[0]?.head, tip)
  assert.equal(await git.output(project, ["rev-parse", pin]), tip)
  await git.output(project, ["worktree", "remove", path])
  await git.output(project, ["branch", "-f", "example", tip])
  assert.equal((await worktrees.restoreRetired(path))?.kind, "restored")
  assert.equal(await readFile(join(path, "unique"), "utf8"), "only here")
  assert.equal(await git.succeeds(project, ["show-ref", "--verify", "--quiet", pin]), false)
  assert.equal(await readFile(join(path, ".gitignore"), "utf8"), "node_modules/\n")
  // The restored checkout belongs to just one closed Fin. No Done request or scratch approval.
  store.workStarted(thread)
  const start = () => store.registerJournal({ conversationId: randomUUID(), createdAt: 1, harness: "fixture", bindings: [] }, { kind: "service", name: "migration" })
  const parent = start()
  const review = () => done.previewCheckout(thread, "desk")
  const confirm = (generation: string) => done.approveCheckout(thread, "desk", generation)
  assert.match((await review()).reason, /closed as finished/)
  for (let i = 0; i < 40; i++) {
    store.keepEdge({ child: i ? start().thread : thread, parent: parent.thread, parentSession: parent.session, name: "comparison-" + i,
      role: "worker", origin: "started", asked: { brief: { objective: "Test" } }, op: randomUUID(), startedBy: store.person(),
      createdAt: 1, closedAt: 2, closedReason: FINISHED_CLOSE })
  }
  assert.match((await review()).reason, /ancestor/i)
  archived = true
  assert.match((await review()).reason, /within/)
  now += 30 * 86_400_000
  const offer = async () => {
    const row = await review()
    assert.ok(row.generation, row.reason)
    return row.generation
  }
  const beforeKeep = await offer()
  await keepAll()
  assert.equal((await confirm(beforeKeep)).state, "kept")
  assert.equal((await review()).eligible, false)
  await allow()
  const denied = await offer()
  const lock = mock.method(worktrees, "verifyDone", async () => {
    throw new Error("git hash-object: access denied " + join(path, "private"))
  })
  const refused = await confirm(denied)
  assert.equal(refused.state, "kept")
  assert.match(refused.reason, /read access.*refresh/)
  assert.equal(JSON.stringify(refused).includes(path), false)
  assert.equal((await review()).reason, refused.reason)
  await assert.rejects(readFile(join(root, "done-retirement", "checkout-" + thread)), { code: "ENOENT" })
  lock.mock.restore()
  assert.match((await confirm(denied)).reason, /expired/)
  const deniedGit = await offer()
  const readFailure = mock.method(worktrees, "retirementRepository", async () => {
    throw new Error("cannot read " + join(path, "private"))
  })
  const blockedGit = await confirm(deniedGit)
  assert.equal(blockedGit.state, "kept")
  assert.match(blockedGit.reason, /read access/)
  assert.equal(JSON.stringify(blockedGit).includes(path), false)
  readFailure.mock.restore()
  const away = await offer()
  online = false
  assert.match((await confirm(away)).reason, /offline/)
  online = true
  assert.equal((await confirm(away)).state, "kept")
  const pending = await offer()
  const follow = mock.method(store, "pendingActionThreads", () => new Map([[parent.thread, { custody: 1, reported: new Map<string, number>() }]]))
  assert.match((await confirm(pending)).reason, /pending follow-up/)
  follow.mock.restore()
  const open = await offer()
  held = true
  assert.match((await confirm(open)).reason, /open/)
  held = false
  const resumed = await offer()
  archived = false
  assert.match((await confirm(resumed)).reason, /ancestor/i)
  archived = true
  const untracked = await offer()
  await writeFile(join(path, "local"), "unsaved")
  assert.equal((await confirm(untracked)).state, "kept")
  assert.equal(await readFile(join(path, "local"), "utf8"), "unsaved")
  await rm(join(path, "local"))
  const edited = await offer()
  await writeFile(join(path, "unique"), "late edit")
  assert.equal((await confirm(edited)).state, "kept")
  await writeFile(join(path, "unique"), "only here")
  await mkdir(join(path, "node_modules"))
  await writeFile(join(path, "node_modules", "private"), "ignored")
  assert.equal((await review()).eligible, false)
  await rm(join(path, "node_modules"), { recursive: true })
  const earlier = await offer()
  await git.output(path, ["commit", "--allow-empty", "-qm", "new head"])
  assert.match((await confirm(earlier)).reason, /changed/)
  const late = await offer()
  atHold = async () => writeFile(keep, "protect")
  assert.notEqual((await confirm(late)).state, "retired")
  atHold = undefined
  assert.equal(await readFile(join(path, "unique"), "utf8"), "only here")
  await rm(keep)
  const final = await offer()
  assert.equal((await done.approveCheckout(thread, "another window", final)).state, "kept")
  const [receipt, duplicate] = await Promise.all([confirm(final), confirm(final)])
  assert.equal(receipt.state, "retired", receipt.reason)
  assert.equal(duplicate.state, "kept")
  assert.equal(store.markEntry(thread)?.status, null)
  assert.equal(store.worktrees().length, 0)
  assert.equal((await worktrees.restoreRetired(path))?.kind, "restored")
  assert.equal(await readFile(join(path, "unique"), "utf8"), "only here")
  // Occupy the original path after Git moved the checkout, so rollback must leave the actual hold intact.
  const interrupted = await offer()
  const hold = coldHolding(path)
  atHold = async () => {
    assert.equal(await readFile(join(hold, "0", "unique"), "utf8"), "only here")
    await mkdir(path)
    await writeFile(join(path, "new"), "do not overwrite")
    throw new Error("Interrupted after the move " + join(path, "private"))
  }
  const uncertain = await confirm(interrupted)
  assert.equal(uncertain.state, "uncertain")
  assert.equal(uncertain.reason.includes(path), false)
  assert.equal(uncertain.recovery, hold)
  assert.equal(await readFile(join(path, "new"), "utf8"), "do not overwrite")
  assert.equal(await readFile(join(hold, "0", "unique"), "utf8"), "only here")
  assert.equal((await review()).recovery, hold)
  assert.equal((await review()).generation, undefined)
  assert.equal((await confirm(interrupted)).state, "kept")
  const stored = await readFile(join(root, "done-retirement", "checkout-" + thread, "result.json"), "utf8")
  assert.equal(stored.includes(".mako-retiring-"), false)
  await rm(join(root, "done-retirement", "checkout-" + thread, "result.json"))
  assert.equal((await review()).recovery, hold, "an interrupted receipt write leaves the restore record usable")
  assert.equal((await review()).generation, undefined)
  online = false
  assert.equal((await review()).recovery, undefined)
  online = true
  const movedHold = join(root, "elsewhere")
  await rename(hold, movedHold)
  const missing = await review()
  assert.equal(missing.recovery, undefined)
  assert.equal(missing.generation, undefined)
  assert.match(missing.reason, /partway/)
  await symlink(movedHold, hold, "junction")
  assert.equal((await review()).recovery, undefined)
  await done.close()
  retention.close()
  await worktrees.closeSummaries()
} finally {
  store.close()
  await rm(root, { recursive: true, force: true })
}
