import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { chmod, link, lstat, mkdir, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { after, test } from "node:test"
import { Git } from "@mako/git"
import { CACHE_TAG_SIGNATURE, DONE_FREES_AFTER_MS, type DoneBuildsReport } from "@mako/host/contracts/done-builds"
import { ThreadIdSchema, type ThreadId } from "@mako/host/contracts/thread-identity"
import type { ReclaimOutcome } from "@mako/host/contracts/storage"
import { cacheQualifies, finishCutRemovals, folderIdentity, removeCache } from "@mako/host/workspaces/build-caches"
import { buildScriptRun } from "@mako/host/workspaces/build-script-output"
import { DoneBuildOutput } from "@mako/host/workspaces/done-build-output"
import { TreeWalks, type CacheWalk } from "@mako/host/workspaces/tree-walks"
import { testScratch } from "./lib/test-scratch.mjs"

/*
 * Done Threads give back their build output (`workspaces/done-build-output.ts`): only tagged caches Git ignores by a
 * rule for the folder itself, in a Thread's own worktree and scratch, once Done ten minutes and idle. Everything here
 * is a temporary folder; nothing on the machine running it is touched.
 */
const root = await realpath(testScratch("mako-done-builds-"))
const git = new Git()
const walks = new TreeWalks()
after(() => walks.close())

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
  /** The main checkout each repository is a linked worktree of, as Mako's worktree rows say. */
  main?: Record<string, string>
  openFiles?: string[]
  /** Runs as open files are read, the last wait before a rename. */
  onOpenFiles?: () => void
  /** Another Thread at work sharing the checkout, as Mako's rows say. */
  othersAtWork?: string
  /** Throws from the first read of who rests. */
  restingFails?: boolean
  /** Runs after each measurement of a cache, as the walk ends: what may change while it's slow. */
  measured?: (path: string, count: number) => Promise<void> | void
}

/** The pass over one Thread, with what it reads of Mako given here. */
function pass(world: World) {
  const outcomes: ReclaimOutcome[] = []
  const reports: DoneBuildsReport[] = []
  const measures = new Map<string, number>()
  const done = new DoneBuildOutput({
    file: join(root, `${world.thread}-freed.json`),
    asideFile: join(root, `${world.thread}-aside.json`),
    git,
    walks: {
      taggedFolders: (path, depth, limit) => walks.taggedFolders(path, depth, limit),
      cacheSize: async (path, limit, of) => {
        const size = await walks.cacheSize(path, limit, of)
        measures.set(path, (measures.get(path) ?? 0) + 1)
        await world.measured?.(path, measures.get(path)!)
        return size
      },
    },
    resting: () => {
      if (world.restingFails) { world.restingFails = false; throw new Error("the store couldn't be read") }
      return world.resting === false ? [] : [{ thread: world.thread, since: world.since ?? LONG_AGO }]
    },
    stillResting: () => world.resting !== false,
    places: async () => ({ repositories: (world.repositories ?? []).map((path) => ({ path, ...world.main?.[path] && { main: world.main[path] } })), ...world.repositories?.[0] && { checkout: world.repositories[0] }, ...world.scratch && { scratch: world.scratch } }),
    quietAt: (thread) => (thread === world.thread ? world.quiet !== false : world.starterQuiet !== false) ? LONG_AGO : undefined,
    starter: () => world.starter,
    using: async () => world.using ?? [],
    othersAtWork: () => world.othersAtWork,
    openFiles: async () => { world.onOpenFiles?.(); return world.openFiles ?? [] },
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
  const { report } = await done.run("done")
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
  let { report } = await working.done.run("done")
  assert.ok(await exists(join(running, "target")), "a working Thread keeps its build output")
  assert.equal(report.held[0]?.hold, "working")
  assert.ok((report.held[0]?.bytes ?? 0) >= 60 * MB, "and says how much it holds")
  ;({ report } = await working.done.run("person"))
  assert.ok(await exists(join(running, "target")), "even the person's Remove leaves a working Thread's")

  const fin = await repository("fin")
  await cache(join(fin, "target"))
  const starter = id()
  const held = pass({ thread: id(), repositories: [fin], starter, starterQuiet: false })
  ;({ report } = await held.done.run("done"))
  assert.ok(await exists(join(fin, "target")), "a Fin's is held while the Thread that started it works")
  assert.equal(report.held[0]?.hold, "starter working")
  assert.ok(held.done.removableBytes() >= 60 * MB, "the low-disk warning can offer it")
  await held.done.run("person")
  assert.equal(await exists(join(fin, "target")), false, "the person's Remove lets it go")

  const busy = await repository("in-use")
  await cache(join(busy, "target"))
  const open = pass({ thread: id(), repositories: [busy], using: ["an open provider"] })
  ;({ report } = await open.done.run("person"))
  assert.ok(await exists(join(busy, "target")), "a checkout open in a provider keeps its build output")
  assert.equal(report.held[0]?.hold, "in use")
})

test("a Thread Done a moment ago keeps its build output until its ten minutes are up", async () => {
  const repo = await repository("just-done")
  await cache(join(repo, "target"))
  const world: World = { thread: id(), repositories: [repo], since: Date.now() }
  const { done } = pass(world)
  const { report } = await done.run("done")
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
  await removeCache(join(repo, "target"), (await folderIdentity(join(repo, "target")))!, unwritable, walks, () => undefined)
  assert.equal(await exists(join(repo, "target")), false, "removed with nothing written first")
  assert.equal((await git.output(repo, ["status", "--porcelain"])), "", "and nothing left aside")

  // Removals a crash cut short: each folder aside noted with its identity. The next pass finishes only the very
  // folder a removal moved aside, by the name it gives and that identity, even with its tag already gone.
  const asideFile = join(root, "aside.json")
  const note = async (path: string) => ({ path, ...(await folderIdentity(path))! })
  const cut = join(repo, `.target.mako-removing-${randomUUID()}`)
  const untagged = join(repo, `.half.mako-removing-${randomUUID()}`)
  const replaced = join(repo, `.reused.mako-removing-${randomUUID()}`)
  const remade = join(repo, `.remade.mako-removing-${randomUUID()}`)
  const holding = join(repo, `.holding.mako-removing-${randomUUID()}`)
  const named = join(repo, "renamed-by-the-person")
  for (const folder of [cut, replaced, remade, holding, named]) await cache(folder)
  await mkdir(join(untagged, "debug"), { recursive: true })
  await mkdir(join(holding, "vendor", ".git"), { recursive: true })
  const records = [await note(cut), await note(untagged), await note(replaced), await note(remade), await note(holding), await note(named)]
  // The noted folder went; a folder made later by that name holds a clone of the person's.
  await rm(replaced, { recursive: true })
  await cache(replaced)
  await mkdir(join(replaced, "clone", ".git"), { recursive: true })
  // And one made by that name holding only the person's files.
  await rm(remade, { recursive: true })
  await mkdir(remade)
  await writeFile(join(remade, "notes.md"), "the person's\n")
  await writeFile(asideFile, JSON.stringify({ version: 1, aside: records }))
  await finishCutRemovals(asideFile, walks)
  assert.equal(await exists(cut), false, "the folder aside went")
  assert.equal(await exists(untagged), false, "one whose tag the cut-short removal took went too")
  assert.ok(await exists(join(replaced, "clone", ".git")), "a folder made in a noted one's place stays")
  assert.ok(await exists(join(remade, "notes.md")), "with a repository in it or not")
  assert.ok(await exists(join(holding, "vendor", ".git")), "one holding a repository stays")
  assert.ok(await exists(join(named, "CACHEDIR.TAG")), "a folder not named as one aside stays")
  assert.deepEqual(JSON.parse(await readFile(asideFile, "utf8")).aside, [], "and no note is kept of what stays")
})

test("what changes during the walk keeps the folder: a turn starting, the folder replaced, Git's rules changed, a file force-added", async () => {
  // Each change lands as the removal's own measurement ends, the slow step right before the folder would be moved aside.
  const started = await repository("starts-during-walk")
  await cache(join(started, "target"))
  const world: World = { thread: id(), repositories: [started], measured: (_path, count) => { if (count === 2) world.quiet = false } }
  const { done } = pass(world)
  const { report } = await done.run("done")
  assert.ok(await exists(join(started, "target", "CACHEDIR.TAG")), "a turn that started during the walk keeps it")
  assert.equal(report.held[0]?.hold, "working")

  const swapped = await repository("swapped-during-walk")
  await cache(join(swapped, "target"))
  await pass({ thread: id(), repositories: [swapped], measured: async (path, count) => {
    if (count !== 2) return
    await rename(path, join(swapped, "measured"))
    await cache(path)
    await writeFile(join(path, "new.txt"), "made after the walk\n")
  } }).done.run("done")
  assert.ok(await exists(join(swapped, "target", "new.txt")), "a folder put in the measured one's place stays")
  assert.ok(await exists(join(swapped, "measured", "CACHEDIR.TAG")), "and so does the one measured, under its new name")

  const unignored = await repository("unignored-during-walk")
  await cache(join(unignored, "target"))
  await pass({ thread: id(), repositories: [unignored], measured: async (_path, count) => { if (count === 2) await writeFile(join(unignored, ".gitignore"), "") } }).done.run("done")
  assert.ok(await exists(join(unignored, "target", "CACHEDIR.TAG")), "a rule taken out during the walk keeps it")

  const added = await repository("added-during-walk")
  await cache(join(added, "target"))
  await writeFile(join(added, "target", "keep.rs"), "pub fn kept() {}\n")
  await pass({ thread: id(), repositories: [added], measured: async (_path, count) => { if (count === 2) await git.output(added, ["add", "-f", "target/keep.rs"]) } }).done.run("done")
  assert.equal(await readFile(join(added, "target", "keep.rs"), "utf8"), "pub fn kept() {}\n", "a file force-added during the walk keeps it")
})

test("a worktree row's folder is freed only while it's a linked worktree of its main checkout, not a clone put in its place", async () => {
  const main = await repository("linked-main")
  const worktree = join(root, "linked-worktree")
  await git.output(main, ["worktree", "add", "-q", "-b", "thread", worktree])
  await cache(join(worktree, "target"))
  await pass({ thread: id(), repositories: [worktree], main: { [worktree]: main } }).done.run("done")
  assert.equal(await exists(join(worktree, "target")), false, "the linked worktree's target goes")

  // The row stays; its folder is now an ordinary clone with a tagged, ignored target of its own.
  const stale = join(root, "stale-worktree")
  await git.output(main, ["worktree", "add", "-q", "-b", "stale", stale])
  await git.output(main, ["worktree", "remove", "--force", stale])
  await git.output(root, ["clone", "-q", main, stale])
  await cache(join(stale, "target"))
  await pass({ thread: id(), repositories: [stale], main: { [stale]: main } }).done.run("done")
  assert.ok(await exists(join(stale, "target", "CACHEDIR.TAG")), "a clone in a worktree's place keeps its build output")
})

test("in scratch, a repository whose folder is spelled .GIT, or a folder that can't be read, keeps the cache", async () => {
  const scratch = join(root, "scratch-cased")
  await mkdir(scratch, { recursive: true })
  // A clone whose tagged target Git tracks: on a disk that ignores case, Git reads .GIT as its repository.
  const clone = await repository("scratch-cased/app", "")
  await cache(join(clone, "target"))
  await git.output(clone, ["add", "."])
  await git.output(clone, ["commit", "-qm", "tracked build"])
  await rename(join(clone, ".git"), join(clone, ".GIT"))
  await pass({ thread: id(), scratch }).done.run("done")
  assert.ok(await exists(join(clone, "target", "CACHEDIR.TAG")), "a tracked target under .GIT stays")

  const unreadable = join(root, "scratch-unreadable")
  await cache(join(unreadable, "tool", "target"))
  const locked = join(unreadable, "tool", "target", "locked")
  await mkdir(locked)
  await chmod(locked, 0o000)
  try {
    const { report } = await pass({ thread: id(), scratch: unreadable }).done.run("done")
    assert.ok(await exists(join(unreadable, "tool", "target", "CACHEDIR.TAG")), "a folder in it that can't be read could hide a repository: it stays")
    assert.equal(report.held.length, 0)
  } finally {
    await chmod(locked, 0o700)
  }
})

test("Maintenance hears Removing… only while a pass waits, what's held leaves out what went, and each pass says what it freed", async () => {
  const repo = await repository("passes")
  await cache(join(repo, "target"))
  await cache(join(repo, "out"))
  await writeFile(join(repo, ".gitignore"), "/target\n/out\n")
  await git.output(repo, ["commit", "-qam", "ignore out"])
  const world: World = { thread: id(), repositories: [repo], openFiles: [join(repo, "target", "debug", "deps", "libmako.rlib")] }
  const { done, reports } = pass(world)
  const [first, second] = await Promise.all([done.run("done"), done.run("done")])
  assert.deepEqual(reports.map((report) => report.freeing), [true, false], "the first pass's report says another waits; the last says none does")
  assert.equal((await done.report()).freeing, false)
  assert.equal(await exists(join(repo, "out")), false, "out went")
  assert.ok(await exists(join(repo, "target", "CACHEDIR.TAG")), "target, with a file open in it, stays")
  const held = first.report.held[0]
  assert.equal(held?.hold, "in use")
  assert.equal(held?.folders, 1, "what's held is only target")
  assert.ok(held && held.bytes >= 60 * MB && held.bytes < 120 * MB, "and its bytes leave out what went")
  assert.ok(first.freedBytes >= 60 * MB && first.freedBytes < 120 * MB, "the first pass freed out")
  assert.equal(second.freedBytes, 0, "the second, nothing new")

  world.openFiles = []
  const third = await done.run("person")
  assert.ok(third.freedBytes >= 60 * MB && third.freedBytes < 120 * MB, "a later pass says only what it freed, not the Thread's total")
  assert.ok((third.report.freed.find((entry) => entry.thread === world.thread)?.bytes ?? 0) >= 120 * MB, "while the rail's total counts both")
})

test("a cut-short removal is finished only for its own folder: not one swapped in during the walk, nor one from a disk without birth times", async () => {
  const repo = await repository("recovery-swaps")
  const asideFile = join(root, "recovery-swaps-aside.json")
  const swapped = join(repo, `.target.mako-removing-${randomUUID()}`)
  await cache(swapped)
  await writeFile(asideFile, JSON.stringify({ version: 1, aside: [{ path: swapped, ...(await folderIdentity(swapped))! }] }))
  // As the walk of the folder aside ends, it's moved away and a folder of the person's made by its name.
  await finishCutRemovals(asideFile, {
    taggedFolders: (path, depth, limit) => walks.taggedFolders(path, depth, limit),
    cacheSize: async (path, limit, of) => {
      const size = await walks.cacheSize(path, limit, of)
      await rename(path, join(repo, "moved-away"))
      await mkdir(path)
      await writeFile(join(path, "notes.md"), "the person's\n")
      return size
    },
  })
  assert.ok(await exists(join(swapped, "notes.md")), "the folder put in its place during the walk stays")

  // A disk that keeps no birth time: device and inode alone can name a folder made in a removed one's place.
  const undated = join(repo, `.undated.mako-removing-${randomUUID()}`)
  await cache(undated)
  const { born: _born, ...identity } = (await folderIdentity(undated))!
  await writeFile(asideFile, JSON.stringify({ version: 1, aside: [{ path: undated, ...identity }] }))
  await finishCutRemovals(asideFile, walks)
  assert.ok(await exists(join(undated, "CACHEDIR.TAG")), "without a birth time it's kept")
  assert.deepEqual(JSON.parse(await readFile(asideFile, "utf8")).aside, [], "and its note dropped")
})

test("a repository moved into a cache after it was measured, or one a failed read hides, keeps the cache", async () => {
  const scratch = join(root, "scratch-moved-in")
  const target = join(scratch, "tool", "target")
  await cache(target)
  const clone = await repository("moved-in-clone")
  await pass({ thread: id(), scratch, measured: async (path, count) => { if (path === target && count === 2) await rename(clone, join(target, "vendor")) } }).done.run("done")
  assert.ok(await exists(join(target, "vendor", ".git")), "the repository moved in after the last measurement stays")
  assert.ok(await exists(join(target, "CACHEDIR.TAG")), "and the cache is put back where it was")

  const hidden = join(root, "scratch-hidden")
  const vendor = join(hidden, "tool", "target", "vendor")
  await cache(join(hidden, "tool", "target"))
  await mkdir(join(vendor, "repo", ".git"), { recursive: true })
  // Readable but not searchable: its names list, but each can't be looked at, as with an I/O error.
  await chmod(vendor, 0o444)
  try {
    await pass({ thread: id(), scratch: hidden }).done.run("done")
  } finally {
    await chmod(vendor, 0o755)
  }
  assert.ok(await exists(join(vendor, "repo", ".git")), "a repository a failed read hid stays")
  assert.ok(await exists(join(hidden, "tool", "target", "CACHEDIR.TAG")), "and so does the cache")
})

test("another Thread sharing the checkout that starts while open files are read keeps the cache", async () => {
  const repo = await repository("shared-starts")
  await cache(join(repo, "target"))
  const world: World = { thread: id(), repositories: [repo] }
  world.onOpenFiles = () => { world.othersAtWork = "another Thread at work" }
  const { report } = await pass(world).done.run("done")
  assert.ok(await exists(join(repo, "target", "CACHEDIR.TAG")))
  assert.equal(report.held[0]?.hold, "in use")
})

test("a pass that fails doesn't stop the next, and Removing… ends with the last", async () => {
  const repo = await repository("failed-pass")
  await cache(join(repo, "target"))
  const world: World = { thread: id(), repositories: [repo], restingFails: true }
  const { done } = pass(world)
  const [first, second] = await Promise.allSettled([done.run("done"), done.run("done")])
  assert.equal(first.status, "rejected")
  assert.equal(second.status, "fulfilled", "the pass waiting behind it ran")
  assert.equal(await exists(join(repo, "target")), false)
  assert.equal((await done.report()).freeing, false)
})

test("a folder put in a cache's place while it's walked aside is left alone, not removed or moved", async () => {
  const repo = await repository("live-swap")
  const target = join(repo, "target")
  await cache(target)
  const asideFile = join(root, "live-swap-aside.json")
  let aside = ""
  // As the walk of the folder aside ends, it's moved away and a folder of the person's made by its name.
  const swapping = {
    taggedFolders: walks.taggedFolders.bind(walks),
    cacheSize: async (path: string, limit: number, of: CacheWalk) => {
      const size = await walks.cacheSize(path, limit, of)
      aside = path
      await rename(path, join(repo, "moved-away"))
      await mkdir(path)
      await writeFile(join(path, "notes.md"), "the person's\n")
      return size
    },
  }
  await assert.rejects(removeCache(target, (await folderIdentity(target))!, asideFile, swapping, () => undefined), /replaced while it was walked/)
  assert.ok(await exists(join(aside, "notes.md")), "the folder put in its place stays where it was put")
  assert.equal(await exists(target), false, "and isn't moved to the cache's old name")
  assert.ok(await exists(join(repo, "moved-away", "CACHEDIR.TAG")), "the cache that was moved away is untouched")
  assert.deepEqual(JSON.parse(await readFile(asideFile, "utf8").catch(() => '{"aside":[]}')).aside, [], "and no note names the folder there")
})

const PACKAGE = "manifold3d-sys-0123456789abcdef"
const RUN = join("release", "build", PACKAGE)

/** The run folder Cargo makes for a build script at `run` inside `target`: the files it writes there, and `out`. */
async function scriptRun(target: string, run = RUN): Promise<string> {
  const folder = join(target, run)
  await mkdir(join(folder, "out"), { recursive: true })
  for (const file of ["output", "stderr", "invoked.timestamp"]) await writeFile(join(folder, file), "")
  await writeFile(join(folder, "root-output"), join(folder, "out"))
  return join(folder, "out")
}

/** A repository the build scripts clone from. */
const upstream = await repository("build-script-upstream")

/** A build script's clone at `folder`, as `git clone` leaves one. */
async function clone(folder: string): Promise<void> {
  await mkdir(dirname(folder), { recursive: true })
  await git.output(dirname(folder), ["clone", "-q", upstream, basename(folder)])
}

/** A repository started at `folder`, which may already hold files. */
async function init(folder: string): Promise<void> {
  await mkdir(folder, { recursive: true })
  await git.output(folder, ["init", "-q", "-b", "main"])
}

/** Whether the disk the test runs on tells `a` from `A`, as Linux's do and Windows's and macOS's by default don't. */
const caseSensitive = await (async () => {
  const probe = join(root, "case-probe")
  await writeFile(probe, "")
  return !await exists(join(root, "CASE-PROBE"))
})()

test("a build script's output folder is [<triple>/]<profile>/build/<package>-<hash>/out, split at the disk's own separator, in any case", () => {
  const run = (relative: string, separator = "/") => buildScriptRun(relative, separator)?.join("/")
  const posix = `release/build/${PACKAGE}`
  assert.equal(run(`${posix}/out`), `${posix}/out`)
  assert.equal(run(`${posix}/out/manifold-src/extern/glm`), `${posix}/out`)
  assert.equal(run(`x86_64-unknown-linux-gnu/debug/build/${PACKAGE}/out/src`), `x86_64-unknown-linux-gnu/debug/build/${PACKAGE}/out`)
  assert.equal(run(`release\\build\\${PACKAGE}\\out\\manifold-src`, "\\"), `${posix}/out`, "Windows separators")
  assert.equal(run(`x86_64-pc-windows-msvc\\release\\build\\${PACKAGE}\\out`, "\\"), `x86_64-pc-windows-msvc/release/build/${PACKAGE}/out`)
  assert.equal(run(`Release\\BUILD\\${PACKAGE.toUpperCase()}\\Out\\src`, "\\"), `Release/BUILD/${PACKAGE.toUpperCase()}/Out`, "any case, as the disk spells it")
  for (const outside of [
    "",
    "release",
    "release/build",
    posix,
    `${posix}/src`,
    `${posix}/out-old`,
    `release/deps/${PACKAGE}/out`,
    `build/${PACKAGE}/out`,
    `a/b/release/build/${PACKAGE}/out`,
    "release/build/client/out",
    "release/build/manifold3d-sys-0123/out",
    "release/build/manifold3d-sys-0123456789abcdeg/out",
    `${posix}/out/../../../../vendor`,
    `release//build/${PACKAGE}/out`,
    `.git/build/${PACKAGE}/out`,
    `x86_64-unknown-linux-gnu/.git/build/${PACKAGE}/out`,
    // On POSIX `\` is part of a name: this is one folder, not a run folder's `out`.
    `release\\build\\${PACKAGE}\\out`,
  ]) assert.equal(run(outside), undefined, outside)
})

test("a target whose only repositories are build scripts' clones in their out folders is freed, in a worktree and in scratch", async () => {
  const repo = await repository("build-script-clone")
  const target = join(repo, "target")
  await cache(target)
  await clone(join(await scriptRun(target), "manifold-src"))
  const { done, outcomes } = pass({ thread: id(), repositories: [repo] })
  await done.run("done")
  assert.equal(await exists(target), false, "the target went, its build script's clone with it")
  assert.equal(outcomes.length, 1)
  assert.equal(await git.output(repo, ["status", "--porcelain"]), "", "and nothing of it is left aside")

  const scratch = join(root, "scratch-triple")
  const tripled = join(scratch, "tool", "target")
  await cache(tripled)
  await clone(join(await scriptRun(tripled, join("x86_64-unknown-linux-gnu", "debug", "build", PACKAGE)), "src"))
  await pass({ thread: id(), scratch }).done.run("done")
  assert.equal(await exists(tripled), false, "a clone in <triple>/debug/build/<package>/out doesn't keep it either")
})

test("a .git anywhere else in a target, outside a run folder Cargo made, a link or file, or tied to a checkout outside still keeps it", async () => {
  const elsewhere = join(root, "elsewhere-repository")
  await init(elsewhere)
  let outside = 0
  const cases = {
    "target/.git": (target) => init(target),
    "target/release/.git": (target) => init(join(target, "release")),
    "build/<package>/.git, beside out": async (target) => { await scriptRun(target); await init(join(target, RUN)) },
    "build/<package>/src/.git": async (target) => { await scriptRun(target); await init(join(target, RUN, "src")) },
    "deps/<package>/out/.git": (target) => clone(join(target, "release", "deps", PACKAGE, "out", "src")),
    "out without the files Cargo writes beside it": (target) => clone(join(target, "backup", "build", PACKAGE, "out", "work")),
    "a package folder without Cargo's hash": async (target) => clone(join(await scriptRun(target, join("release", "build", "client")), "work")),
    "a link named .git in out": async (target) => symlink(join(elsewhere, ".git"), join(await scriptRun(target), ".git"), "junction"),
    "a submodule's .git file in out": async (target) => {
      const source = join(await scriptRun(target), "src")
      await clone(source)
      await mkdir(join(source, ".git", "modules", "glm"), { recursive: true })
      await mkdir(join(source, "extern", "glm"), { recursive: true })
      await writeFile(join(source, "extern", "glm", ".git"), "gitdir: ../../.git/modules/glm\n")
    },
    "a .git file in out naming a repository through a link": async (target) => {
      const out = await scriptRun(target)
      await symlink(elsewhere, join(out, "bridge"), "junction")
      await mkdir(join(out, "src"))
      await writeFile(join(out, "src", ".git"), "gitdir: ../bridge/.git\n")
    },
    "a clone in out with a linked worktree outside": async (target) => {
      const source = join(await scriptRun(target), "src")
      await clone(source)
      await git.output(source, ["worktree", "add", "-q", "-b", `topic-${outside}`, join(root, `outside-worktree-${outside++}`)])
    },
    "a clone in out that is itself a linked worktree's Git folder": async (target) => {
      const source = join(await scriptRun(target), "src")
      await clone(source)
      await writeFile(join(source, ".git", "commondir"), `${join(elsewhere, ".git")}\n`)
    },
    // Where the disk tells them apart, `OUT` beside Cargo's `out` is someone else's folder, Cargo's files beside it or not.
    ...caseSensitive && {
      "an OUT beside Cargo's out on a case-sensitive disk": async (target) => { await scriptRun(target); await init(join(target, RUN, "OUT", "work")) },
    },
    ...process.platform !== "win32" && {
      "a POSIX folder whose one name spells a run folder's out": async (target) => {
        // Cargo's files where a split at `\` as well would look for them.
        await scriptRun(target)
        await clone(join(target, `release\\build\\${PACKAGE}\\out`, "work"))
      },
    },
  } satisfies Record<string, (target: string) => Promise<void>>
  let index = 0
  for (const [name, plant] of Object.entries(cases)) {
    const scratch = join(root, `scratch-kept-${index++}`)
    const target = join(scratch, "tool", "target")
    await cache(target)
    await plant(target)
    assert.deepEqual(await cacheQualifies(git, walks, { path: target }), { kept: "It holds a repository." }, name)
    await pass({ thread: id(), scratch }).done.run("done")
    assert.ok(await exists(join(target, "CACHEDIR.TAG")), `${name}: the cache stays`)
  }
  assert.ok(await exists(join(elsewhere, ".git", "HEAD")), "what a link or a .git file names stays")
  assert.ok(await exists(join(root, "outside-worktree-0", "src", "main.rs")), "and so does the linked worktree outside")
})

test("the walk of a folder renamed aside, and of one a cut-short removal left, passes over build scripts' clones only", async () => {
  const repo = await repository("aside-clone")
  const target = join(repo, "target")
  // Something changes in the folder aside as it's walked again, before the walk reads it.
  const changing = (change: (aside: string) => Promise<void>) => ({
    taggedFolders: walks.taggedFolders.bind(walks),
    cacheSize: async (path: string, limit: number, of: CacheWalk) => {
      await change(path)
      return walks.cacheSize(path, limit, of)
    },
  })
  const asideFile = join(root, "aside-clone.json")
  await cache(target)
  await scriptRun(target)
  await removeCache(target, (await folderIdentity(target))!, asideFile, changing((aside) => clone(join(aside, RUN, "out", "src"))), () => undefined)
  assert.equal(await exists(target), false, "a build script's clone made during the walk doesn't keep it")

  await cache(target)
  await scriptRun(target)
  await assert.rejects(removeCache(target, (await folderIdentity(target))!, asideFile, changing((aside) => clone(join(aside, "release", "vendor"))), () => undefined), /holds a repository now; it was put back/)
  assert.ok(await exists(join(target, "release", "vendor", ".git")), "a repository anywhere else keeps it, put back where it was")

  await rm(target, { recursive: true })
  await cache(target)
  await clone(join(await scriptRun(target), "src"))
  const addWorktree = async (aside: string) => { await git.output(join(aside, RUN, "out", "src"), ["worktree", "add", "-q", "-b", "aside-topic", join(root, "aside-worktree")]) }
  await assert.rejects(removeCache(target, (await folderIdentity(target))!, asideFile, changing(addWorktree), () => undefined), /holds a repository now; it was put back/)
  assert.ok(await exists(join(target, RUN, "out", "src", ".git", "worktrees")), "a clone tied to a worktree made during the walk keeps it")

  const cut = join(repo, `.target.mako-removing-${randomUUID()}`)
  const holding = join(repo, `.held.mako-removing-${randomUUID()}`)
  for (const folder of [cut, holding]) await cache(folder)
  await clone(join(await scriptRun(cut), "src"))
  await scriptRun(holding)
  await clone(join(holding, RUN, "src"))
  const note = async (path: string) => ({ path, ...(await folderIdentity(path))! })
  await writeFile(asideFile, JSON.stringify({ version: 1, aside: [await note(cut), await note(holding)] }))
  await finishCutRemovals(asideFile, walks)
  assert.equal(await exists(cut), false, "a cut-short removal holding only a build script's clone is finished")
  assert.ok(await exists(join(holding, RUN, "src", ".git")), "one holding a repository elsewhere stays")
})

test("a build script's clone is passed over only in a folder tagged as a cache: the same layout untagged keeps its folder", async () => {
  // As installed packages (node_modules) are: untagged, so a Cargo-shaped folder in them is no build's to take.
  const untagged = join(root, "untagged-layout")
  await clone(join(await scriptRun(untagged), "src"))
  await bytes(join(untagged, "big.bin"), 60 * MB)
  assert.equal((await walks.cacheSize(untagged, 100_000, { tagged: false })).nestedGit, true, "untagged, the clone is a repository")
  assert.equal((await walks.cacheSize(untagged, 100_000, { tagged: true })).nestedGit, false, "the walk itself is told, not left to guess")

  // A removal cut short after the tag went: the clone left in it keeps it, though everything else says it may go.
  const repo = await repository("untagged-cut")
  const cut = join(repo, `.target.mako-removing-${randomUUID()}`)
  await cache(cut)
  await clone(join(await scriptRun(cut), "src"))
  await rm(join(cut, "CACHEDIR.TAG"))
  const asideFile = join(root, "untagged-cut.json")
  await writeFile(asideFile, JSON.stringify({ version: 1, aside: [{ path: cut, ...(await folderIdentity(cut))! }] }))
  await finishCutRemovals(asideFile, walks)
  assert.ok(await exists(join(cut, RUN, "out", "src", ".git")), "the untagged folder aside stays, its clone with it")
})
