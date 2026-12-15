import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Git } from "@mako/git"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { PROJECT_CHECKOUT_FILE, projectCheckoutText, retiredRef, type WorktreeRestored } from "@mako/host/contracts/thread-worktrees"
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

try {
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
    const service = new ThreadWorktreeService(git, join(root, "mako"), world.store)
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

    // A repository gone: nothing is half made, the record waits.
    await service.remove(members.app, "finished")
    await rm(repos.api, { recursive: true })
    const failed = await service.restoreRetired(checkout)
    assert.ok(failed?.kind === "failed" && /isn't a repository on this Mac anymore/.test(failed.why), JSON.stringify(failed))
    assert.equal(existsSync(checkout), false, "what was made of it is taken out again")
    assert.equal(world.store.retiredWorktrees().length, 1, "the record waits for the next try")
  } finally {
    await world.close()
  }
  console.log("whole checkouts: retired with every repository kept, unpushed commits pinned through branch deletion and GC, made again whole, nothing half made")
} finally {
  git.close()
  await rm(root, { recursive: true, force: true })
}
