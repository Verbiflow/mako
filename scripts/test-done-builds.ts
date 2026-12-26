import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { link, lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { Git } from "@mako/git"
import { CACHE_TAG_SIGNATURE, DONE_FREES_AFTER_MS, type DoneBuildsReport } from "@mako/host/contracts/done-builds"
import { ThreadIdSchema, type ThreadId } from "@mako/host/contracts/thread-identity"
import type { ReclaimOutcome } from "@mako/host/contracts/storage"
import { cacheQualifies, finishCutRemovals, removeCache } from "@mako/host/workspaces/build-caches"
import { DoneBuildOutput } from "@mako/host/workspaces/done-build-output"
import { TreeWalks } from "@mako/host/workspaces/tree-walks"

/*
 * Done Threads give back their build output (`workspaces/done-build-output.ts`): only tagged caches Git ignores by a
 * rule for the folder itself, in a Thread's own worktree and scratch, once Done ten minutes and idle. Everything here
 * is a temporary folder; nothing on the machine running it is touched.
 */
const root = await realpath(await mkdtemp(join(tmpdir(), "mako-done-builds-")))
const git = new Git()
const walks = new TreeWalks()
after(async () => {
  await walks.close()
  await rm(root, { recursive: true, force: true })
})

const MB = 1024 ** 2
const TAG = `${CACHE_TAG_SIGNATURE}\n# This file is a cache directory tag created by cargo.\n`
const LONG_AGO = Date.now() - 2 * DONE_FREES_AFTER_MS

/** A file of real blocks: zeros written, not a sparse length, since removal frees allocated bytes. */
async function bytes(path: string, size: number): Promise<void> {
  await writeFile(path, Buffer.alloc(size, 1))
}

/** A cache as Cargo leaves one: its tag, and a build's worth of output. */
async function cache(folder: string, size = 60 * MB, tag = TAG): Promise<void> {
  await mkdir(join(folder, "debug", "deps"), { recursive: true })
  await writeFile(join(folder, "CACHEDIR.TAG"), tag)
  await bytes(join(folder, "debug", "deps", "libmako.rlib"), size)
}

async function exists(path: string): Promise<boolean> {
  return lstat(path).then(() => true, () => false)
}

/** A repository of Rust sources and a model, committed, ignoring what `ignore` says. */
async function repository(name: string, ignore = "/target\n"): Promise<string> {
  const path = join(root, name)
  await mkdir(join(path, "src"), { recursive: true })
  await git.output(path, ["init", "-q", "-b", "main"])
  await git.output(path, ["config", "user.name", "Test"])
  await git.output(path, ["config", "user.email", "test@example.invalid"])
  await writeFile(join(path, ".gitignore"), ignore)
  await writeFile(join(path, "src", "main.rs"), "fn main() {}\n")
  await bytes(join(path, "scene.glb"), 1024)
  await git.output(path, ["add", "."])
  await git.output(path, ["commit", "-qm", "base"])
  return path
}

interface World {
  thread: ThreadId
  repositories?: string[]
  scratch?: string
  since?: number
  resting?: boolean
  quiet?: boolean
  starter?: ThreadId
  starterQuiet?: boolean
  using?: string[]
}

/** The pass over one Thread, with what it reads of Mako given here. */
function pass(world: World) {
  const outcomes: ReclaimOutcome[] = []
  const reports: DoneBuildsReport[] = []
  const done = new DoneBuildOutput({
    file: join(root, `${world.thread}-freed.json`),
    asideFile: join(root, `${world.thread}-aside.json`),
    git,
    walks,
    resting: () => world.resting === false ? [] : [{ thread: world.thread, since: world.since ?? LONG_AGO }],
    stillResting: () => world.resting !== false,
    places: () => ({ repositories: world.repositories ?? [], ...world.repositories?.[0] && { checkout: world.repositories[0] }, ...world.scratch && { scratch: world.scratch } }),
    quietAt: (thread) => (thread === world.thread ? world.quiet !== false : world.starterQuiet !== false) ? LONG_AGO : undefined,
    starter: () => world.starter,
    using: async () => world.using ?? [],
    openFiles: async () => [],
    title: () => "Rust port",
    changed: (report) => reports.push(report),
  })
  done.tellRemovals((outcome) => outcomes.push(outcome))
  return { done, outcomes, reports }
}

const id = () => ThreadIdSchema.parse(randomUUID())

test("Done frees a tagged target in a kept worktree with uncommitted work; sources, models and uncommitted files stay", async () => {
  const repo = await repository("dirty")
  await cache(join(repo, "target"))
  await writeFile(join(repo, "src", "main.rs"), "fn main() { println!(\"uncommitted\") }\n")
  await writeFile(join(repo, "src", "new.rs"), "pub fn untracked() {}\n")
  const thread = id()
  const { done, outcomes, reports } = pass({ thread, repositories: [repo] })
  const report = await done.run("done")
  assert.equal(await exists(join(repo, "target")), false, "the tagged, ignored target went")
  assert.equal(await readFile(join(repo, "src", "main.rs"), "utf8"), "fn main() { println!(\"uncommitted\") }\n", "the uncommitted change stays")
  assert.ok(await exists(join(repo, "src", "new.rs")), "an untracked source stays")
  assert.ok(await exists(join(repo, "scene.glb")), "the model stays")
  assert.deepEqual((await git.output(repo, ["status", "--porcelain"])).split("\n").map((line) => line.trim()).sort(), ["?? src/new.rs", "M src/main.rs"], "nothing but the work is left in Git's eyes, no folder aside")
  const freed = report.freed.find((entry) => entry.thread === thread)
  assert.ok(freed && freed.bytes >= 60 * MB, "what it freed is kept for the rail")
  assert.equal(outcomes.length, 1, "one line in Settings › Maintenance's recent removals")
  assert.equal(outcomes[0]!.trigger, "done")
  assert.deepEqual(outcomes[0]!.removed.map((item) => [item.store, item.path]), [["build-output", join(repo, "target")]])
  assert.equal(reports.length, 1, "windows hear the pass once")
})

test("Done frees a tagged cache in scratch with no repository, and the rest of scratch stays", async () => {
  const scratch = join(root, "scratch-plain")
  await cache(join(scratch, "rust", "target"))
  await mkdir(join(scratch, "renders"), { recursive: true })
  await bytes(join(scratch, "renders", "frame-0001.png"), 2 * MB)
  await bytes(join(scratch, "model.glb"), 2 * MB)
  await writeFile(join(scratch, "rust", "lib.rs"), "pub fn f() {}\n")
  const { done } = pass({ thread: id(), scratch })
  await done.run("done")
  assert.equal(await exists(join(scratch, "rust", "target")), false)
  for (const kept of ["renders/frame-0001.png", "model.glb", "rust/lib.rs"]) assert.ok(await exists(join(scratch, kept)), `${kept} stays`)
})

test("a clone in scratch is asked of Git: its ignored, tagged target goes and an untagged one stays", async () => {
  const scratch = join(root, "scratch-clone")
  await mkdir(scratch, { recursive: true })
  const clone = await repository("scratch-clone/app", "/target\n/out\n")
  await cache(join(clone, "target"))
  await mkdir(join(clone, "out"))
  await bytes(join(clone, "out", "big.bin"), 60 * MB)
  const { done } = pass({ thread: id(), scratch })
  await done.run("done")
  assert.equal(await exists(join(clone, "target")), false)
  assert.ok(await exists(join(clone, "out", "big.bin")), "ignored but untagged: kept")
})

test("untagged, not ignored, ignored only file by file, nested .git, under 50 MB, linked, hard-linked and mis-tagged folders are never removed", async () => {
  const repo = await repository("never", "/target\n/small\n/nested\n/linked\n/shared\n/badtag\n/bigtag\nby-files/*\n")
  // Ignored, big, but no tag.
  await mkdir(join(repo, "target"))
  await bytes(join(repo, "target", "out.bin"), 60 * MB)
  // Tagged but Git doesn't ignore it: an untracked folder of the person's.
  await cache(join(repo, "unignored"))
  // Tagged, and only its files are ignored: no rule names the folder.
  await cache(join(repo, "by-files"))
  // Tagged and ignored, but under 50 MB.
  await cache(join(repo, "small"), 10 * MB)
  // Tagged and ignored, but holds a repository.
  await cache(join(repo, "nested"))
  await mkdir(join(repo, "nested", "vendor", "dep", ".git"), { recursive: true })
  // A link to a tagged cache elsewhere: removing it would reach outside.
  const outside = join(root, "outside-cache")
  await cache(outside)
  await symlink(outside, join(repo, "linked"), "junction")
  // Every byte is a hard link to a file outside: removing it frees nothing.
  await mkdir(join(repo, "shared", "deps"), { recursive: true })
  await writeFile(join(repo, "shared", "CACHEDIR.TAG"), TAG)
  await bytes(join(root, "store.bin"), 60 * MB)
  await link(join(root, "store.bin"), join(repo, "shared", "deps", "store.bin"))
  // A tag that isn't one: the wrong signature, and one past 4 KB.
  await cache(join(repo, "badtag"), 60 * MB, `${CACHE_TAG_SIGNATURE.replace(/[0-9a-f]{32}$/, "0".repeat(32))}\n`)
  await cache(join(repo, "bigtag"), 60 * MB, `${CACHE_TAG_SIGNATURE}\n${"#".repeat(5000)}\n`)
  const { done, outcomes } = pass({ thread: id(), repositories: [repo] })
  await done.run("done")
  for (const kept of ["target/out.bin", "unignored/CACHEDIR.TAG", "by-files/CACHEDIR.TAG", "small/CACHEDIR.TAG", "nested/vendor/dep/.git", "linked", "shared/deps/store.bin", "badtag/CACHEDIR.TAG", "bigtag/CACHEDIR.TAG"])
    assert.ok(await exists(join(repo, kept)), `${kept} stays`)
  assert.ok(await exists(join(outside, "CACHEDIR.TAG")), "what the link points at stays")
  // Git lists a link as a file here; Windows Git lists a junction as a folder, which is then refused for being one.
  assert.deepEqual(await cacheQualifies(git, walks, { path: join(repo, "linked") }), { kept: "It's a link, or no longer there." })
  assert.equal(outcomes.length, 0, "nothing removed")
})

test("a running Thread's build output is held, and a Fin's while the Thread that started it works, until the person's Remove", async () => {
  const running = await repository("running")
  await cache(join(running, "target"))
  const working = pass({ thread: id(), repositories: [running], quiet: false })
  let report = await working.done.run("done")
  assert.ok(await exists(join(running, "target")), "a working Thread keeps its build output")
  assert.equal(report.held[0]?.hold, "working")
  assert.ok((report.held[0]?.bytes ?? 0) >= 60 * MB, "and says how much it holds")
  report = await working.done.run("person")
  assert.ok(await exists(join(running, "target")), "even the person's Remove leaves a working Thread's")

  const fin = await repository("fin")
  await cache(join(fin, "target"))
  const starter = id()
  const held = pass({ thread: id(), repositories: [fin], starter, starterQuiet: false })
  report = await held.done.run("done")
  assert.ok(await exists(join(fin, "target")), "a Fin's is held while the Thread that started it works")
  assert.equal(report.held[0]?.hold, "starter working")
  assert.ok(held.done.removableBytes() >= 60 * MB, "the low-disk warning can offer it")
  await held.done.run("person")
  assert.equal(await exists(join(fin, "target")), false, "the person's Remove lets it go")

  const busy = await repository("in-use")
  await cache(join(busy, "target"))
  const open = pass({ thread: id(), repositories: [busy], using: ["an open provider"] })
  report = await open.done.run("person")
  assert.ok(await exists(join(busy, "target")), "a checkout open in a provider keeps its build output")
  assert.equal(report.held[0]?.hold, "in use")
})

test("a Thread Done a moment ago keeps its build output until its ten minutes are up", async () => {
  const repo = await repository("just-done")
  await cache(join(repo, "target"))
  const world: World = { thread: id(), repositories: [repo], since: Date.now() }
  const { done } = pass(world)
  const report = await done.run("done")
  assert.ok(await exists(join(repo, "target")))
  assert.equal(report.held[0]?.hold, "just done")
  world.since = LONG_AGO
  await done.run("done")
  assert.equal(await exists(join(repo, "target")), false, "Done long enough: it goes")
})

test("reopening a Done Thread just works: its next build makes target again, which stays while it works and goes once it's Done again", async () => {
  const repo = await repository("reopened")
  await cache(join(repo, "target"))
  const world: World = { thread: id(), repositories: [repo] }
  const { done } = pass(world)
  await done.run("done")
  assert.equal(await exists(join(repo, "target")), false)
  // Its next turn ends Done (`doneEndsAtWork`) and builds: Cargo makes target and its tag again.
  world.resting = false
  world.quiet = false
  await cache(join(repo, "target"))
  assert.equal(await git.output(repo, ["status", "--porcelain"]), "", "the checkout is whole: nothing to restore, nothing missing")
  await done.run("done")
  assert.ok(await exists(join(repo, "target")), "a reopened Thread's new build output stays")
  // Done again, later: a new rest, looked at anew.
  Object.assign(world, { resting: true, quiet: true, since: LONG_AGO + 1 })
  await done.run("done")
  assert.equal(await exists(join(repo, "target")), false, "Done again: it goes again")
})

test("on a full disk a cache is renamed aside first, so it goes even when nothing can be written; a cut-short removal is finished", async () => {
  const repo = await repository("full-disk")
  await cache(join(repo, "target"))
  // Every write of Mako's own fails here, as each does with ENOSPC on a full disk: the note of the folder aside can't be written.
  const unwritable = join(root, "no-room", "aside.json")
  await writeFile(join(root, "no-room"), "a file where a folder would be")
  await removeCache(join(repo, "target"), unwritable)
  assert.equal(await exists(join(repo, "target")), false, "removed with nothing written first")
  assert.equal((await git.output(repo, ["status", "--porcelain"])), "", "and nothing left aside")

  // A removal a crash cut short: its folder aside, noted. The next pass finishes a tagged one by the name a removal
  // gives it, and nothing else, whatever the note says.
  const asideFile = join(root, "aside.json")
  const cut = join(repo, `.target.mako-removing-${randomUUID()}`)
  const mine = join(repo, `.untagged.mako-removing-${randomUUID()}`)
  const named = join(repo, "renamed-by-the-person")
  await cache(cut)
  await mkdir(mine)
  await cache(named)
  await writeFile(asideFile, JSON.stringify({ version: 1, aside: [cut, mine, named] }))
  await finishCutRemovals(asideFile)
  assert.equal(await exists(cut), false, "the tagged folder aside went")
  assert.ok(await exists(mine), "an untagged one stays")
  assert.ok(await exists(join(named, "CACHEDIR.TAG")), "a folder not named as one aside stays")
  assert.deepEqual(JSON.parse(await readFile(asideFile, "utf8")).aside, [mine, named], "the note keeps what's still there")
})
