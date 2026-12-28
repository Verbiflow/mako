import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { existsSync, lstatSync } from "node:fs"
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Git } from "@mako/git"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { worktreeCheckout } from "@mako/host/contracts/thread-worktrees"
import { ColdCheckpoints } from "@mako/host/workspaces/cold-checkpoint-store"
import { ColdWorktrees } from "@mako/host/workspaces/cold-worktrees"
import { ThreadWorktreeService } from "@mako/host/workspaces/thread-worktrees"
import { RecipeSchema } from "@mako/host/workspaces/thread-recipe"
import type { CheckoutSetup } from "@mako/host/workspaces/worktree-carry"
import type { Prepared } from "@mako/host/workspaces/thread-processes"
import { AgentsWorld } from "./lib/agents-world.ts"

/**
 * Quiet worktrees retire to a checkpoint on this Mac and come back fast (docs/storage.md, `ColdCheckpoints`).
 *
 * A Fin's worktree made from another Thread's worktree, whose source then went, retires once it's pointed at its
 * repository's own checkout: on 2026-12-18 one Mac's pass retired none of 27 candidates, 22 times refused as "Restore
 * the original project". Without the cloud plan a checkout retires to this Mac's store: uncommitted, untracked and
 * ignored files only it holds come back, installs and build output keep the checkout, and the main checkout's
 * packages are linked in again as a new worktree's are. A checkpoint that doesn't read back whole keeps the checkout.
 */
const root = await realpath(await mkdtemp(join(tmpdir(), "mako-retire-local-")))
const git = new Git()
const commit = (cwd: string, message: string) => git.output(cwd, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "-c", "commit.gpgSign=false", "commit", "-qm", message])
const DAY = 86_400_000
/** A restore of a small repository, checkpoint and links included; a real 2 GB worktree is measured in the PR. */
const RESTORE_BUDGET_MS = 5_000

const recipe = RecipeSchema.parse({ carry: [".env"], prepare: [{ command: "npm install", inputs: ["package-lock.json"], outputs: ["node_modules"], link: true }] })
const prepared = new Map<string, Prepared>()
const setup: CheckoutSetup = {
  recipe: async () => recipe,
  prepared: async (checkout) => prepared.get(checkout) ?? { done: {} },
  savePrepared: async (checkout, value) => { prepared.set(checkout, value) },
}

async function project(name: string): Promise<{ project: string; base: string }> {
  const at = join(root, name)
  await mkdir(join(at, "node_modules", "pkg"), { recursive: true })
  await git.output(at, ["init", "-q", "-b", "main"])
  await writeFile(join(at, ".gitignore"), "node_modules/\ndist/\n.env\n.env.local\n.cache/\n")
  await writeFile(join(at, "app.ts"), "export const app = 1\n")
  await writeFile(join(at, "package-lock.json"), "{}\n")
  await git.output(at, ["add", "."])
  await commit(at, "base")
  await writeFile(join(at, ".env"), "TOKEN=from-main\n")
  await writeFile(join(at, "node_modules", "pkg", "index.js"), "module.exports = 1\n")
  return { project: at, base: await git.output(at, ["rev-parse", "HEAD"]) }
}

function coldFor(world: AgentsWorld, service: ThreadWorktreeService, store: ColdCheckpoints, worktrees: string, reanchor = true) {
  return new ColdWorktrees({
    root: worktrees, scratch: join(root, "scratch"), account: () => store,
    worktrees: () => world.store.worktrees(), settings: async () => ({ days: 7, kept: [], finishedFins: true }),
    closedFinished: () => true, leadsOpenFins: () => false, quietAt: () => Date.now() - 10 * DAY, title: () => "Quiet",
    using: async () => [], openFiles: async () => [],
    capture: (row, folder) => service.coldCapture(row, folder),
    retire: async (path, checkpoints) => {
      const member = world.store.worktrees().find((row) => worktreeCheckout(row) === path)!
      await service.remove(member.path, "finished", checkpoints)
    },
    ...(reanchor && { reanchor: () => service.reanchorStranded() }),
  })
}

/** A Fin's worktree made from a parent's worktree retires once the parent is gone, from the repository's own checkout. */
async function strandedSource() {
  const { project: main, base } = await project("stranded")
  const worktrees = join(root, "stranded-worktrees")
  const parent = join(worktrees, "parent"), child = join(worktrees, "child")
  await git.output(main, ["worktree", "add", "-q", "-b", "apex/parent", parent])
  await git.output(parent, ["worktree", "add", "-q", "-b", "fin/child", child])
  await writeFile(join(child, "app.ts"), "export const app = 'child'\n")
  await git.output(main, ["worktree", "remove", "--force", parent])

  const world = new AgentsWorld({ root: join(root, "stranded-host"), script: () => "ok" })
  try {
    const apex = await world.apex("codex", "full")
    const thread = ThreadIdSchema.parse(world.store.journalPlacement(apex.conversation)!.thread)
    world.store.attachWorktree({ path: child, thread, repoRoot: parent, project: parent, branch: "fin/child", base })
    const service = new ThreadWorktreeService({ git, root: join(root, "stranded-mako"), threads: world.store })
    const store = new ColdCheckpoints(join(root, "stranded-held"), () => undefined)
    service.followColdCheckpoints((sha256, file) => store.read(sha256, file))

    const before = coldFor(world, service, store, worktrees, false)
    const [item] = await before.items()
    assert.equal((await before.reclaim([item!])).get(item!.id), "Restore the original project before retiring this checkout.", "the cause: its recorded source is gone")
    assert.equal(existsSync(child), true)

    // While a row still names the gone folder, it comes back with that checkout; nothing moves.
    const other = await world.apex("codex", "full")
    const owner = ThreadIdSchema.parse(world.store.journalPlacement(other.conversation)!.thread)
    world.store.attachWorktree({ path: parent, thread: owner, repoRoot: main, project: main, branch: "apex/parent", base })
    assert.equal(await service.reanchorStranded(), 0, "a source some row still names isn't stranded")
    world.store.detachWorktree(parent)

    assert.equal(await service.reanchorStranded(), 1)
    const [row] = world.store.worktrees()
    assert.equal(row?.repoRoot, main, "it goes on from the repository's own checkout")
    assert.equal(row?.project, main)
    assert.equal(await service.reanchorStranded(), 0, "once is enough")

    assert.equal(await coldFor(world, service, store, worktrees).run(), 1, "and retires like any other")
    assert.equal(existsSync(child), false)
    const back = await service.restoreRetired(child)
    assert.ok(back?.kind === "restored", JSON.stringify(back))
    assert.equal(await readFile(join(child, "app.ts"), "utf8"), "export const app = 'child'\n")
  } finally {
    await world.close()
  }
}

/** Without the cloud plan: retired to this Mac's store, read back first; restored whole, installs linked, within budget. */
async function localRoundTrip() {
  const { project: main, base } = await project("local")
  const worktrees = join(root, "local-worktrees"), worktree = join(worktrees, "quiet")
  await git.output(main, ["worktree", "add", "-q", "-b", "fin/quiet", worktree])
  await writeFile(join(worktree, "staged.ts"), "export const staged = 1\n")
  await git.output(worktree, ["add", "staged.ts"])
  await writeFile(join(worktree, "app.ts"), "export const app = 2\n")
  await writeFile(join(worktree, "untracked.ts"), "export const untracked = 1\n")
  await writeFile(join(worktree, ".env.local"), "ONLY_HERE=1\n")
  await writeFile(join(worktree, ".env"), "TOKEN=changed-here\n")
  await mkdir(join(worktree, ".cache"))
  await writeFile(join(worktree, ".cache", "long-run.bin"), "an hour of work\n")
  await mkdir(join(worktree, "node_modules", "pkg"), { recursive: true })
  await writeFile(join(worktree, "node_modules", "pkg", "index.js"), "module.exports = 1\n")
  await mkdir(join(worktree, "dist"))
  await writeFile(join(worktree, "dist", "app.js"), "built\n")

  const world = new AgentsWorld({ root: join(root, "local-host"), script: () => "ok" })
  try {
    const apex = await world.apex("codex", "full")
    const thread = ThreadIdSchema.parse(world.store.journalPlacement(apex.conversation)!.thread)
    world.store.attachWorktree({ path: worktree, thread, repoRoot: main, project: main, branch: "fin/quiet", base })
    const service = new ThreadWorktreeService({ git, root: join(root, "local-mako"), threads: world.store, setup })
    const held = join(root, "local-held")
    const store = new ColdCheckpoints(held, () => undefined)
    service.followColdCheckpoints((sha256, file) => store.read(sha256, file))

    for (const name of ["node_modules", "dist"]) {
      assert.equal(await coldFor(world, service, store, worktrees).run(), 0, name + " keeps the checkout")
      assert.equal(world.store.retiredWorktrees().length, 0)
      const file = name === "dist" ? "app.js" : "pkg/index.js"
      assert.equal(await readFile(join(worktree, name, file), "utf8"), name === "dist" ? "built\n" : "module.exports = 1\n")
      await rm(join(worktree, name), { recursive: true })
    }

    // A copy that doesn't read back whole never lets the checkout go.
    class Torn extends ColdCheckpoints {
      override async send(...args: Parameters<ColdCheckpoints["send"]>) {
        await super.send(...args)
        await writeFile(join(held, `${args[0].sha256}.bundle`), "torn")
      }
    }
    const corrupting = new Torn(held, () => undefined)
    assert.equal(await coldFor(world, service, corrupting, worktrees).run(), 0)
    assert.equal(await readFile(join(worktree, "app.ts"), "utf8"), "export const app = 2\n", "the checkout stays as it was")
    assert.equal(world.store.retiredWorktrees().length, 0)

    assert.equal(await coldFor(world, service, store, worktrees).run(), 1)
    assert.equal(existsSync(worktree), false, "the folder is gone")
    const [record] = world.store.retiredWorktrees()
    const sha256 = record?.checkpoint?.sha256
    assert.ok(sha256 && await store.heldBytes(sha256), "kept on this Mac, by its hash")
    const scratch = join(root, "scratch.bundle")
    await store.read(sha256, scratch)
    await writeFile(scratch, "changed")
    assert.ok(await store.heldBytes(sha256), "a write to the restore scratch file leaves the saved checkpoint intact")
    await assert.rejects(store.read(sha256, scratch), { code: "EEXIST" })
    assert.equal(await readFile(scratch, "utf8"), "changed")
    const [about] = (await store.held()).filter((each) => each.checkpoint.sha256 === sha256)
    assert.equal(about?.leftOut?.count, 0)

    const started = performance.now()
    const back = await service.restoreRetired(worktree)
    await service.settled()
    const tookMs = performance.now() - started
    assert.ok(back?.kind === "restored", JSON.stringify(back))
    assert.ok(tookMs < RESTORE_BUDGET_MS, `restored in ${Math.round(tookMs)} ms`)
    assert.equal(await git.output(worktree, ["diff", "--cached", "--name-only"]), "staged.ts", "what was staged is staged")
    assert.equal(await readFile(join(worktree, "app.ts"), "utf8"), "export const app = 2\n", "the unstaged change")
    assert.equal(await readFile(join(worktree, "untracked.ts"), "utf8"), "export const untracked = 1\n", "the untracked file")
    assert.equal(await readFile(join(worktree, ".env.local"), "utf8"), "ONLY_HERE=1\n", "the ignored file only it held")
    assert.equal(await readFile(join(worktree, ".env"), "utf8"), "TOKEN=changed-here\n", "an ignored .env comes back as it was, not as the main checkout's")
    assert.equal(await readFile(join(worktree, ".cache", "long-run.bin"), "utf8"), "an hour of work\n", "a cache that takes a long run to fill is kept")
    assert.equal(existsSync(join(worktree, "dist")), false, "build output is made again, not carried")
    assert.ok(lstatSync(join(worktree, "node_modules", "pkg")).isSymbolicLink(), "installed packages are linked from the main checkout, entry by entry")
    assert.match(back.note, /linked from the main checkout/)
    console.log(`  restore took ${Math.round(tookMs)} ms`)

    // Once it's back, the checkpoint no record names goes after its week, not before.
    assert.equal(await store.sweep(new Set()), 0)
    assert.equal((await readdir(held)).filter((name) => name.endsWith(".bundle")).length, 1)
    const later = new ColdCheckpoints(held, () => undefined, { now: () => Date.now() + 8 * DAY })
    assert.equal(await later.sweep(new Set()), 1)
    assert.equal((await later.totals()).count, 0)
  } finally {
    await world.close()
  }
}

try {
  await strandedSource()
  await localRoundTrip()
  console.log("retire locally: a stranded Fin's worktree retires; whole work kept on this Mac and back with its installs linked; nothing goes unverified")
} finally {
  git.close()
  await rm(root, { recursive: true, force: true })
}
