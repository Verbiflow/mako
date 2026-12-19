import "./lib/scratch-git.mjs"
import { randomUUID } from "node:crypto"
import { mock } from "node:test"
import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { copyFile, mkdir, mkdtemp, readFile, realpath, rename, rm, rmdir, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { Git } from "@mako/git"
import { localWords } from "@mako/protocol/computer-words"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { PROJECT_CHECKOUT_FILE, projectCheckoutText, retiredRef, type WorktreeRestored } from "@mako/host/contracts/thread-worktrees"
import { ThreadStore } from "@mako/host/threads/store"
import { ThreadWorktreeService } from "@mako/host/workspaces/thread-worktrees"
import { generatedEntry, privateIgnored } from "@mako/host/workspaces/worktree-rebuildable"
import { AgentsWorld } from "./lib/agents-world.ts"

/**
 * A Thread's checkout of a project folder holding several repositories is retired whole and made again whole
 * (`npm run test:thread-worktrees`). On 2026-11-30 one Mac kept 23 such checkouts, 34 GB, of Fins closed weeks before,
 * because only one repository's worktree could be made again. Commits that are on no remote are kept by a ref of Mako's
 * while the folder is gone, so neither deleting the branch nor Git's garbage collection loses them, and the ref goes
 * once the worktree is back. Ignored files a build makes again, or copies of the main checkout's, don't hold a worktree.
 */
const root = await realpath(await mkdtemp(join(tmpdir(), "mako-retire-whole-")))
const git = new Git()
const commit = (cwd: string, message: string) => git.output(cwd, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "-c", "commit.gpgSign=false", "commit", "-qm", message])

async function nestedSources() {
  const folder = join(root, "nested-sources")
  const repo = join(folder, "main"), parent = join(folder, "parent"), child = join(folder, "child")
  const moved = join(folder, "moved")
  await mkdir(repo, { recursive: true })
  const store = new ThreadStore(join(folder, "threads.sqlite"))
  const service = new ThreadWorktreeService({ git, root: folder, threads: store })
  try {
    await git.output(repo, ["init", "-q", "-b", "main"])
    await writeFile(join(repo, ".gitignore"), "notes.txt\n")
    await git.output(repo, ["add", "."])
    await commit(repo, "base")
    const base = await git.output(repo, ["rev-parse", "HEAD"])
    const add = async (repoRoot: string, path: string, branch: string) => {
      const { thread } = store.registerJournal({ conversationId: randomUUID(), createdAt: Date.now(), bindings: [], harness: "codex" }, store.person())
      await git.output(repoRoot, ["worktree", "add", "-qb", branch, path])
      store.attachWorktree({ path, thread, repoRoot, branch, project: repoRoot, base })
      return store.worktrees().find(row => row.thread === thread)!
    }
    const first = await add(repo, parent, "topic")
    const second = await add(parent, child, "nested")
    const note = join(child, "notes.txt")
    // The original project has identical bytes. Only the actual parent counts.
    await writeFile(join(repo, "notes.txt"), "private")
    await writeFile(note, "private")
    const capture = () => service.coldCapture(second, folder)
    await assert.rejects(service.remove(parent, "finished"), /Another Thread needs/)
    await assert.rejects(service.coldCapture(first, folder), /Another Thread needs/)
    const captured = await capture()
    const checkpoints = new Map([[child, captured.checkpoint]])
    await git.output(repo, ["worktree", "move", parent, moved])
    assert.equal(await git.output(child, ["rev-parse", "HEAD"]), base)
    await assert.rejects(capture(), /original project/)
    await assert.rejects(service.remove(child, "finished", checkpoints), /original project/)
    assert.equal(await readFile(note, "utf8"), "private")
    assert.deepEqual(store.retiredWorktrees(), [])
    await mkdir(parent)
    await git.output(parent, ["init", "-q", "-b", "nested"])
    await writeFile(join(parent, "notes.txt"), "private")
    await git.output(parent, ["add", "."])
    await commit(parent, "unrelated")
    await assert.rejects(capture(), /original worktree/)
    await rename(parent, join(folder, "wrong"))
    await git.output(repo, ["worktree", "move", moved, parent])

    await service.remove(child, "finished", checkpoints)
    const saved = store.retiredWorktrees()
    await assert.rejects(service.remove(parent, "finished"), /Another Thread needs/)
    await git.output(repo, ["worktree", "move", parent, moved])
    // A previous build could already have retired both. A lookup must not guess a replacement.
    store.retireWorktree({ ...first, head: base, recorded: first.branch, at: Date.now() })
    const held = await service.restoreRetired(child)
    assert.ok(held?.kind === "failed" && held.why.includes(parent))
    assert.equal(store.retiredWorktrees().length, 2)
    store.forgetRetiredWorktree(parent)
    await rename(join(folder, "wrong"), parent)
    let downloads = 0
    service.followColdCheckpoints(async (_, target) => {
      downloads++
      await copyFile(captured.file, target)
    })
    assert.equal((await service.restoreRetired(child))?.kind, "failed")
    assert.equal(downloads, 0, "the same branch name cannot authorize a checkpoint")
    assert.deepEqual(store.retiredWorktrees(), saved)
    await rename(parent, join(folder, "wrong"))
    await git.output(repo, ["worktree", "move", moved, parent])
    await writeFile(join(repo, "next"), "new work")
    await git.output(repo, ["add", "."])
    await commit(repo, "newer")
    const newer = await git.output(repo, ["rev-parse", "HEAD"])
    const ref = "refs/heads/nested"
    await git.output(repo, ["update-ref", ref, newer, base])
    assert.equal((await service.restoreRetired(child))?.kind, "failed")
    assert.equal(await git.output(repo, ["rev-parse", ref]), newer)
    assert.deepEqual(store.retiredWorktrees(), saved)
    await git.output(repo, ["update-ref", ref, base, newer])
    assert.equal((await service.restoreRetired(child))?.kind, "restored")
    assert.equal(await readFile(note, "utf8"), "private", "never compare against the grandparent's identical file")

    const latest = await capture()
    await service.remove(child, "finished", new Map([[child, latest.checkpoint]]))
    service.followColdCheckpoints(async (_, target) => {
      await git.output(repo, ["update-ref", ref, newer, base])
      await copyFile(latest.file, target)
    })
    assert.equal((await service.restoreRetired(child))?.kind, "failed")
    assert.equal(await git.output(repo, ["rev-parse", ref]), newer, "a write during download wins")
    assert.equal(store.retiredWorktrees().length, 1)

    // A move can finish after Git loses the reply. A replacement at the public
    // path belongs to the writer. Neither copy can be automatically removed.
    const third = await add(parent, join(folder, "third"), "third")
    const draft = join(third.path, "draft")
    await writeFile(draft, "saved")
    const thirdCapture = await service.coldCapture(third, await mkdtemp(join(folder, "capture-")))
    const output = git.output.bind(git)
    let aside = ""
    const uncertain = mock.method(git, "output", async (cwd: string, args: readonly string[], background?: boolean) => {
      const result = await output(cwd, args, background)
      if (args[1] === "move" && args[2] === third.path) {
        aside = args[3]!
        await mkdir(third.path)
        await writeFile(draft, "replacement")
        throw new Error("lost reply")
      }
      return result
    })
    await assert.rejects(service.remove(third.path, "finished", new Map([[third.path, thirdCapture.checkpoint]])), /saved files/)
    uncertain.mock.restore()
    const restarted = new ThreadWorktreeService({ git, root: folder, threads: store })
    assert.equal((await restarted.restoreRetired(third.path))?.kind, "failed")
    await assert.rejects(restarted.coldCapture(third, folder), /unfinished/)
    assert.equal(await readFile(join(aside, "draft"), "utf8"), "saved")
    assert.equal(await readFile(draft, "utf8"), "replacement")
    assert.equal(store.retiredWorktrees().length, 2)
  } finally {
    store.close()
  }
}

/**
 * A Fin's worktree made from its parent's worktree, which was deleted with no record kept: its recorded project is a
 * folder that's gone, though the repository's main checkout, its `.git` leads to, is here. On 2026-12-18 one Mac kept 9
 * such checkouts, 7.6 GB, each refused with "Restore the original project". It's recorded under the main checkout,
 * retired with its uncommitted work, and made again there.
 */
async function deletedParentSource() {
  const folder = join(root, "deleted-parent")
  const repo = join(folder, "main"), parent = join(folder, "parent"), child = join(folder, "child")
  await mkdir(repo, { recursive: true })
  const store = new ThreadStore(join(folder, "threads.sqlite"))
  const service = new ThreadWorktreeService({ git, root: folder, threads: store })
  try {
    await git.output(repo, ["init", "-q", "-b", "main"])
    await writeFile(join(repo, "README.md"), "base\n")
    await git.output(repo, ["add", "."])
    await commit(repo, "base")
    const base = await git.output(repo, ["rev-parse", "HEAD"])
    await git.output(repo, ["worktree", "add", "-qb", "topic", parent])
    const { thread } = store.registerJournal({ conversationId: randomUUID(), createdAt: Date.now(), bindings: [], harness: "codex" }, store.person())
    await git.output(parent, ["worktree", "add", "-qb", "nested", child])
    store.attachWorktree({ path: child, thread, repoRoot: parent, branch: "nested", project: parent, base })
    await writeFile(join(child, "draft.md"), "uncommitted")
    await git.output(repo, ["worktree", "remove", "--force", parent])
    const row = () => store.worktrees().find(each => each.path === child)!
    await assert.rejects(service.coldCapture(row(), folder), /original project/, "before, the checkout was refused for good")
    await service.rehomeToMainCheckout(child)
    assert.deepEqual([row().repoRoot, row().project], [repo, repo])
    const captured = await service.coldCapture(row(), await mkdtemp(join(folder, "capture-")))
    await service.remove(child, "finished", new Map([[child, captured.checkpoint]]))
    assert.equal(existsSync(child), false)
    assert.equal(store.retiredWorktrees()[0]?.repoRoot, repo, "made again from the main checkout")
    service.followColdCheckpoints((_, target) => copyFile(captured.file, target))
    assert.equal((await service.restoreRetired(child))?.kind, "restored")
    assert.equal(await readFile(join(child, "draft.md"), "utf8"), "uncommitted", "its uncommitted work comes back with it")
  } finally {
    store.close()
  }
}

try {
  await nestedSources()
  await deletedParentSource()
  // ── What only a worktree holds of its ignored files ──
  {
    assert.ok(["dist/", "packages/host/dist/", "tsconfig.tsbuildinfo", "pkg/__pycache__/", "node_modules/", "x.egg-info/"].every(generatedEntry))
    assert.ok(![".env.local", "notes/", "build.log", "screenshot.png"].some(generatedEntry))
    const main = join(root, "ignored", "main"), copy = join(root, "ignored", "copy")
    for (const folder of [main, copy]) await mkdir(join(folder, "audits"), { recursive: true })
    for (const folder of [main, copy]) await writeFile(join(folder, ".env.local"), "TOKEN=same\n")
    for (const folder of [main, copy]) await writeFile(join(folder, "audits", "a.md"), "same\n")
    await writeFile(join(copy, "notes.md"), "mine alone\n")
    await mkdir(join(copy, "dist"))
    assert.deepEqual(await privateIgnored(copy, main, [".env.local", "audits/", "notes.md", "dist/"]), ["notes.md"], "a copy of the main checkout's and a build's output come back; the rest is the worktree's own")
    await writeFile(join(copy, "audits", "a.md"), "changed here\n")
    assert.deepEqual(await privateIgnored(copy, main, ["audits/"]), ["audits/"], "a folder changed in the worktree is its own")
  }

  // ── A checkout of two repositories ──
  const project = join(root, "project"), checkouts = join(root, "worktrees")
  const repos = { app: join(project, "app"), api: join(project, "api") }
  const remote = join(root, "app-remote.git")
  for (const repo of Object.values(repos)) {
    await mkdir(repo, { recursive: true })
    await git.output(repo, ["init", "-q", "-b", "main"])
    await writeFile(join(repo, "README.md"), "base\n")
    await git.output(repo, ["add", "."])
    await commit(repo, "base")
  }
  await git.output(root, ["init", "-q", "--bare", remote])
  await git.output(repos.app, ["remote", "add", "origin", remote])
  await git.output(repos.app, ["push", "-q", "origin", "main"])
  const checkout = join(checkouts, "fin-work")
  const members = { app: join(checkout, "app"), api: join(checkout, "api") }
  const bases: Record<string, string> = {}
  for (const name of ["app", "api"] as const) {
    bases[name] = await git.output(repos[name], ["rev-parse", "HEAD"])
    await git.output(repos[name], ["worktree", "add", "-q", "-b", "fin/work", members[name]])
  }
  await writeFile(join(checkout, PROJECT_CHECKOUT_FILE), projectCheckoutText(project))
  // The app's commit is pushed; the api's is only on this Mac.
  await writeFile(join(members.app, "app.ts"), "export const app = 1\n")
  await git.output(members.app, ["add", "."]); await commit(members.app, "app work")
  // Docs once tracked and ignored since: still in the repository's history, so they don't hold the worktree.
  await mkdir(join(members.app, "docs"))
  await writeFile(join(members.app, "docs", "private.md"), "made private later\n")
  await git.output(members.app, ["add", "."]); await commit(members.app, "docs")
  await git.output(members.app, ["rm", "-q", "-r", "--cached", "docs"])
  await writeFile(join(members.app, ".gitignore"), "docs/\nnotes.md\n")
  await git.output(members.app, ["add", ".gitignore"]); await commit(members.app, "docs go private")
  await git.output(members.app, ["push", "-q", "origin", "fin/work"])
  await writeFile(join(members.api, "api.ts"), "export const api = 1\n")
  await git.output(members.api, ["add", "."]); await commit(members.api, "api work, unpushed")
  const heads = { app: await git.output(members.app, ["rev-parse", "HEAD"]), api: await git.output(members.api, ["rev-parse", "HEAD"]) }
  await mkdir(join(members.app, "node_modules", "left"), { recursive: true })

  const world = new AgentsWorld({ root: join(root, "host"), script: () => "ok" })
  try {
    const apex = await world.apex("codex", "full")
    const thread = ThreadIdSchema.parse(world.store.journalPlacement(apex.conversation)!.thread)
    const service = new ThreadWorktreeService({ git, root: join(root, "mako"), threads: world.store })
    world.store.attachWorktree(
      { path: checkout, thread, repoRoot: project, project, branch: "fin/work", base: bases.app! },
      [{ path: members.app, repoRoot: repos.app, base: bases.app! }, { path: members.api, repoRoot: repos.api, base: bases.api! }],
    )
    const listed = world.store.worktrees().find((row) => row.path === members.app)
    assert.ok(listed, "each repository's worktree is listed")

    // The retention's facts: the app's pushed, the api's only here.
    const facts = await Promise.all(world.store.worktrees().filter((row) => row.thread === thread).map(async (row) => [row.path, (await service.retirementRepository(row, async () => {})).kept] as const))
    assert.deepEqual(Object.fromEntries(facts), { [members.app]: "remote", [members.api]: "local" })
    const appRow = world.store.worktrees().find((row) => row.path === members.app)!
    assert.deepEqual((await service.retirementRepository(appRow, async () => {})).ignored, [], "ignored docs the repository's history holds are no one's alone")
    await writeFile(join(members.app, "notes.md"), "someone's notes\n")
    assert.deepEqual((await service.retirementRepository(appRow, async () => {})).ignored, ["notes.md"], "an ignored file only the worktree holds keeps it")
    await rm(join(members.app, "notes.md"))

    await service.remove(members.app, "finished")
    await service.settled()
    assert.equal(existsSync(checkout), false, "the whole checkout goes")
    assert.deepEqual(world.store.worktrees().filter((row) => row.thread === thread), [], "with its rows")
    const [record] = world.store.retiredWorktrees()
    assert.equal(record?.path, checkout, "kept on record by its own folder")
    assert.deepEqual(record?.repositories?.map((each) => [each.path, each.head, each.pinned ?? null]), [[members.app, heads.app, null], [members.api, heads.api, retiredRef(thread)]], "each repository as it was; only the unpushed one pinned")
    assert.equal(await git.output(repos.api, ["rev-parse", retiredRef(thread)]), heads.api, "a ref of Mako's keeps the unpushed commit")

    // Its branch deleted and the repository collected: the commit survives on the ref.
    await git.output(repos.api, ["branch", "-q", "-D", "fin/work"])
    await git.output(repos.api, ["reflog", "expire", "--expire=now", "--all"])
    await git.output(repos.api, ["gc", "-q", "--prune=now"])
    assert.equal(await git.succeeds(repos.api, ["cat-file", "-e", `${heads.api}^{commit}`]), true, "garbage collection keeps the pinned commit")

    // The next message to the Thread, from a folder in its checkout, makes it all again.
    const found: WorktreeRestored | undefined = await service.restoreRetired(join(members.api, "src"))
    assert.ok(found?.kind === "restored", JSON.stringify(found))
    assert.equal(await readFile(join(members.app, "app.ts"), "utf8"), "export const app = 1\n")
    assert.equal(await readFile(join(members.api, "api.ts"), "utf8"), "export const api = 1\n")
    assert.equal(await git.output(members.api, ["rev-parse", "HEAD"]), heads.api)
    assert.equal(await git.output(members.api, ["symbolic-ref", "--short", "HEAD"]), "fin/work", "its branch made again at the commit it was at")
    assert.equal(await readFile(join(checkout, PROJECT_CHECKOUT_FILE), "utf8"), projectCheckoutText(project), "Mako's own file in the checkout is back")
    assert.equal(existsSync(join(members.app, "node_modules")), false, "installed packages aren't brought back")
    assert.deepEqual(world.store.worktrees().filter((row) => row.thread === thread).map((row) => row.path).sort(), [members.api, members.app].sort(), "its rows are back")
    assert.deepEqual(world.store.retiredWorktrees(), [], "the record is done with")
    assert.equal(await git.succeeds(repos.api, ["rev-parse", "--verify", "--quiet", retiredRef(thread)]), false, "and the ref keeping its commit")
    assert.equal(await service.restoreRetired(checkout), undefined, "made again once")

    await service.remove(members.app, "finished")
    await service.settled()
    // A second host wins the last add after we checked the folder. The failed restore owns neither its files nor the surrounding folder.
    const output = git.output.bind(git)
    let winner = ""
    let added = 0
    const race = mock.method(git, "output", async (cwd: string, args: readonly string[], background?: boolean) => {
      if (args[0] === "worktree" && args[1] === "add" && ++added === 2) {
        winner = cwd === repos.app ? members.app : members.api
        await output(cwd, ["worktree", "add", "-q", "--detach", winner])
        await writeFile(join(winner, "local.txt"), "keep")
        await writeFile(join(checkout, "outside.txt"), "keep")
      }
      return output(cwd, args, background)
    })
    const raced = await service.restoreRetired(checkout)
    race.mock.restore()
    assert.equal(raced?.kind, "failed")
    assert.ok(winner)
    assert.equal(await readFile(join(winner, "local.txt"), "utf8"), "keep")
    assert.equal(await readFile(join(checkout, "outside.txt"), "utf8"), "keep")
    assert.equal(world.store.retiredWorktrees().length, 1)
    await git.output(winner === members.app ? repos.app : repos.api, ["worktree", "remove", "--force", winner])
    await rm(join(checkout, "outside.txt"))

    // A clean ordinary status overlooks ignored work written while a later member is being restored.
    const failedAdd = mock.method(git, "output", async (cwd: string, args: readonly string[], background?: boolean) => {
      if (cwd === repos.api && args[0] === "worktree" && args[1] === "add") {
        await writeFile(join(members.app, "notes.md"), "new ignored work")
        throw new Error("second add interrupted")
      }
      return output(cwd, args, background)
    })
    const interrupted = await service.restoreRetired(checkout)
    failedAdd.mock.restore()
    assert.ok(interrupted?.kind === "failed" && interrupted.why.includes(members.app))
    assert.equal(await readFile(join(members.app, "notes.md"), "utf8"), "new ignored work")
    assert.equal(world.store.retiredWorktrees().length, 1)
    await output(repos.app, ["worktree", "remove", "--force", members.app])

    // Capture a genuinely dirty checkout. The first repository's original edits are reproducible, later edits aren't.
    assert.equal((await service.restoreRetired(checkout))?.kind, "restored")
    await writeFile(join(members.app, "staged.md"), "checkpoint stage")
    await output(members.app, ["add", "staged.md"])
    await mkdir(join(members.app, "nested"))
    await writeFile(join(members.app, "nested", "draft file.md"), "checkpoint untracked")
    if (process.platform !== "win32") await symlink("draft file.md", join(members.app, "nested", "link"))
    await writeFile(join(members.app, "notes.md"), "checkpoint ignored")
    const capture = async (path: string) => service.coldCapture(world.store.worktrees().find((row) => row.path === path)!, await mkdtemp(join(root, "capture-")))
    const app = await capture(members.app), api = await capture(members.api)
    const checkpoints = new Map([[members.app, app.checkpoint], [members.api, api.checkpoint]])
    const loose = join(checkout, "outside")
    await writeFile(loose, "keep")
    await assert.rejects(service.remove(members.app, "finished", checkpoints), /outside/)
    assert.equal(await readFile(loose, "utf8"), "keep")
    await rm(loose)
    const lateMove = mock.method(git, "output", async (cwd: string, args: readonly string[], background?: boolean) => {
      const result = await output(cwd, args, background)
      if (args[1] === "move" && args[2] === members.api) {
        await writeFile(join(args[3]!, "README.md"), "after upload")
        await writeFile(join(args[3]!, "loose"), "new")
        await service.list()
        assert.equal((await service.restoreRetired(checkout))?.kind, "failed")
      }
      return result
    })
    await assert.rejects(service.remove(members.app, "finished", checkpoints), /changed/)
    lateMove.mock.restore()
    assert.equal(await readFile(join(members.api, "README.md"), "utf8"), "after upload")
    assert.equal(await readFile(join(members.api, "loose"), "utf8"), "new")
    assert.equal(await readFile(join(members.app, "notes.md"), "utf8"), "checkpoint ignored")
    assert.equal(world.store.worktrees().filter(row => row.thread === thread).length, 2)
    assert.deepEqual(world.store.retiredWorktrees(), [])
    await output(members.api, ["restore", "README.md"])
    await rm(join(members.api, "loose"))

    // A reservation in one repository cannot overwrite a prior ref in another.
    await output(repos.api, ["update-ref", retiredRef(thread), heads.api, ""])
    await assert.rejects(service.remove(members.app, "finished", checkpoints))
    assert.equal(await git.succeeds(repos.app, ["show-ref", "--verify", "--quiet", retiredRef(thread)]), false)
    assert.equal(await output(repos.api, ["rev-parse", retiredRef(thread)]), heads.api)
    assert.deepEqual(world.store.retiredWorktrees(), [])
    await output(repos.api, ["update-ref", "-d", retiredRef(thread), heads.api])

    const forget = service.borrowing.forget.bind(service.borrowing)
    const finishing = mock.method(service.borrowing, "forget", async (path: string) => {
      assert.equal(existsSync(checkout), false)
      assert.equal((await service.restoreRetired(checkout))?.kind, "failed", "restore waits until the old rows have gone")
      await forget(path)
    })
    await service.remove(members.app, "finished", checkpoints)
    assert.equal(finishing.mock.callCount(), 1)
    finishing.mock.restore()
    const coldRecord = world.store.retiredWorktrees()
    for (const file of ["README.md", "new.txt", "notes.md", "staged.md"]) {
      service.followColdCheckpoints(async (hash, target) => {
        if (hash === app.checkpoint.sha256) return copyFile(app.file, target)
        await writeFile(join(members.app, file), "new work")
        if (file === "staged.md") {
          await output(members.app, ["add", file])
          await writeFile(join(members.app, file), "checkpoint stage")
        }
        throw new Error("second checkpoint interrupted")
      })
      const result = await service.restoreRetired(checkout)
      assert.ok(result?.kind === "failed" && result.why.includes(members.app), JSON.stringify(result))
      assert.equal(file === "staged.md" ? await output(members.app, ["show", ":staged.md"]) : await readFile(join(members.app, file), "utf8"), "new work")
      assert.equal(existsSync(members.api), false, "the failed read had left just the clean checkout")
      assert.deepEqual(world.store.retiredWorktrees(), coldRecord)
      await output(repos.app, ["worktree", "remove", "--force", members.app])
    }

    // A fill can fail before writing the index or any files. The empty add is safe to undo.
    const empty = mock.method(git, "output", async (cwd: string, args: readonly string[], background?: boolean) => {
      if (cwd === members.app && args.includes("reset")) throw new Error("fill never started")
      return output(cwd, args, background)
    })
    assert.equal((await service.restoreRetired(checkout))?.kind, "failed")
    empty.mock.restore()
    assert.equal(existsSync(checkout), false)

    // An interrupted fill can leave new files in the very member that failed.
    const fill = mock.method(git, "output", async (cwd: string, args: readonly string[], background?: boolean) => {
      const result = await output(cwd, args, background)
      if (cwd === members.app && args.includes("reset")) {
        await writeFile(join(members.app, "during-fill"), "new")
        throw new Error("fill stopped")
      }
      return result
    })
    assert.equal((await service.restoreRetired(checkout))?.kind, "failed")
    fill.mock.restore()
    assert.equal(await readFile(join(members.app, "during-fill"), "utf8"), "new")
    await output(repos.app, ["worktree", "remove", "--force", members.app])

    // A move with an unknown outcome must keep the files and identify their location.
    service.followColdCheckpoints(async (hash, target) => {
      if (hash === app.checkpoint.sha256) return copyFile(app.file, target)
      throw new Error("second checkpoint interrupted")
    })
    let aside = ""
    const uncertain = mock.method(git, "output", async (cwd: string, args: readonly string[], background?: boolean) => {
      const result = await output(cwd, args, background)
      if (cwd === repos.app && args[0] === "worktree" && args[1] === "move") {
        aside = args[3]!
        throw new Error("lost the result of the move")
      }
      return result
    })
    const unknown = await service.restoreRetired(checkout)
    uncertain.mock.restore()
    assert.ok(aside && unknown?.kind === "failed" && unknown.why.includes(aside))
    assert.equal(await readFile(join(aside, "notes.md"), "utf8"), "checkpoint ignored")
    assert.deepEqual(world.store.retiredWorktrees(), coldRecord)
    await output(repos.app, ["worktree", "remove", "--force", aside])
    await rmdir(dirname(aside))

    // A late writer recreates the original path just as the verified checkout is removed.
    const late = mock.method(git, "output", async (cwd: string, args: readonly string[], background?: boolean) => {
      if (cwd === repos.app && args[0] === "worktree" && args[1] === "remove") {
        await mkdir(members.app, { recursive: true })
        await writeFile(join(members.app, "late"), "keep")
      }
      return output(cwd, args, background)
    })
    assert.equal((await service.restoreRetired(checkout))?.kind, "failed")
    late.mock.restore()
    assert.equal(await readFile(join(members.app, "late"), "utf8"), "keep")
    await rm(members.app, { recursive: true })
    assert.equal((await service.restoreRetired(checkout))?.kind, "failed")
    assert.equal(existsSync(checkout), false, "an unchanged checkpoint and clean failed read leave no partial checkout")
    assert.deepEqual(world.store.retiredWorktrees(), coldRecord)
    service.followColdCheckpoints((hash, target) => copyFile(hash === app.checkpoint.sha256 ? app.file : api.file, target))
    assert.equal((await service.restoreRetired(checkout))?.kind, "restored")
    assert.equal(await readFile(join(members.app, "notes.md"), "utf8"), "checkpoint ignored")
    assert.equal(await readFile(join(members.app, "nested", "draft file.md"), "utf8"), "checkpoint untracked")
    assert.equal(await output(members.app, ["show", ":staged.md"]), "checkpoint stage")
    // A restored checkout has a new identity. Old proofs cannot authorize it.
    await assert.rejects(service.remove(members.app, "finished", checkpoints))
    const nextApp = await capture(members.app), nextApi = await capture(members.api)
    service.followColdCheckpoints((hash, target) => copyFile(hash === nextApp.checkpoint.sha256 ? nextApp.file : nextApi.file, target))
    const fresh = new Map([[members.app, nextApp.checkpoint], [members.api, nextApi.checkpoint]])
    await service.remove(members.app, "finished", fresh)

    // A repository gone: nothing is half made, the record waits.
    await rm(repos.api, { recursive: true })
    const failed = await service.restoreRetired(checkout)
    assert.deepEqual(failed, {
      kind: "failed", path: checkout, project: repos.api,
      why: localWords(`its project, ${repos.api}, isn't a repository on this Mac anymore: it was moved or deleted.`),
    })
    assert.equal(existsSync(checkout), false, "what was made of it is taken out again")
    assert.equal(world.store.retiredWorktrees().length, 1, "the record waits for the next try")
  } finally {
    await world.close()
  }
  console.log("whole checkouts: retired with every repository kept, unpushed commits pinned through branch deletion and GC, made again whole, nothing half made")
} finally {
  await git.close()
  await rm(root, { recursive: true, force: true })
}
