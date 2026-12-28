import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { chmod, link, lstat, mkdir, readFile, readdir, realpath, rename, rm, symlink, writeFile } from "node:fs/promises"
import { execFileSync } from "node:child_process"
import { basename, dirname, join } from "node:path"
import { after, test } from "node:test"
import { Git } from "@mako/git"
import { CACHE_TAG_SIGNATURE, DONE_FREES_AFTER_MS, type DoneBuildsReport } from "@mako/host/contracts/done-builds"
import { ThreadIdSchema, type ThreadId } from "@mako/host/contracts/thread-identity"
import type { ReclaimOutcome } from "@mako/host/contracts/storage"
import { cacheQualifies, finishCutRemovals, folderIdentity, removeCache } from "@mako/host/workspaces/build-caches"
import { buildScriptRun } from "@mako/host/workspaces/build-script-output"
import { DoneBuildOutput } from "@mako/host/workspaces/done-build-output"
import { restingThreads, type RestReadings } from "@mako/host/workspaces/resting-threads"
import type { ReportStatus } from "@mako/host/contracts/agents"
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

/** Installed packages as npm leaves them: a package's manifest and its code. */
async function install(folder: string, size = 60 * MB): Promise<void> {
  await mkdir(join(folder, "left-pad"), { recursive: true })
  await writeFile(join(folder, "left-pad", "package.json"), "{\"name\":\"left-pad\"}\n")
  await bytes(join(folder, "left-pad", "index.js"), size)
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
  /** Open files can't be read here, as on Windows. */
  noOpenFiles?: boolean
  /** Runs as open files are read, the last wait before a rename. */
  onOpenFiles?: () => void
  /** Another Thread at work sharing the checkout, as Mako's rows say. */
  othersAtWork?: string
  /** From which read of who else is at work (counting from 1) another Thread is: one starting mid-pass. */
  othersAtWorkFrom?: number
  /** Throws from the first read of who rests. */
  restingFails?: boolean
  /** Runs after each measurement of a cache, as the walk ends: what may change while it's slow. */
  measured?: (path: string, count: number) => Promise<void> | void
  /** Who rests, read as Mako reads its store (`restingThreads`), in place of `resting` and `since`. */
  readings?: RestReadings
}

/** The pass over one Thread, with what it reads of Mako given here. */
function pass(world: World) {
  const outcomes: ReclaimOutcome[] = []
  const reports: DoneBuildsReport[] = []
  const measures = new Map<string, number>()
  let othersRead = 0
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
    ...world.readings ? restingThreads(world.readings) : {
      resting: () => {
        if (world.restingFails) { world.restingFails = false; throw new Error("the store couldn't be read") }
        return world.resting === false ? [] : [{ thread: world.thread, since: world.since ?? LONG_AGO }]
      },
      stillResting: () => world.resting !== false,
    },
    places: async () => ({ repositories: (world.repositories ?? []).map((path) => ({ path, ...world.main?.[path] && { main: world.main[path] } })), ...world.repositories?.[0] && { checkout: world.repositories[0] }, ...world.scratch && { scratch: world.scratch } }),
    quietAt: (thread) => world.readings && thread === world.thread ? world.readings.quietAt(thread) : (thread === world.thread ? world.quiet !== false : world.starterQuiet !== false) ? LONG_AGO : undefined,
    starter: () => world.starter,
    using: async () => world.using ?? [],
    othersAtWork: () => ++othersRead >= (world.othersAtWorkFrom ?? Infinity) ? "another Thread at work" : world.othersAtWork,
    ...!world.noOpenFiles && { openFiles: async () => { world.onOpenFiles?.(); return world.openFiles ?? [] } },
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

test("a running Thread's build output is held, even from the person's Remove; a Fin marked Done goes while the Thread that started it works", async () => {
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
  // Done (the person's mark, its pull request merging) says the Fin's work is over. A Thread that started 100 Fins works
  // almost all the time, so waiting on it kept every one of their caches for good.
  const doneFin = pass({ thread: id(), repositories: [fin], starter: id(), starterQuiet: false })
  ;({ report } = await doneFin.done.run("done"))
  assert.equal(await exists(join(fin, "target")), false, "a Fin marked Done goes though the Thread that started it works")
  assert.equal(report.held.length, 0)

  // The starting Thread runs `cd <Fin's checkout> && node check.mjs`: between imports nothing in node_modules is open,
  // but the command's working folder is the checkout, and lsof says so.
  const visited = await repository("fin-visited", "/target\nnode_modules\n")
  await install(join(visited, "node_modules"))
  const cwd = pass({ thread: id(), repositories: [visited], starter: id(), starterQuiet: false, openFiles: [visited] })
  ;({ report } = await cwd.done.run("done"))
  assert.ok(await exists(join(visited, "node_modules")), "a command whose working folder is the checkout keeps its installs")
  assert.equal(report.held[0]?.hold, "in use")
  assert.equal(report.held[0]?.reason, "A process has its checkout open.")

  // Where open files can't be read (Windows), a Done Fin still waits on the Thread that started it.
  const blind = await repository("fin-blind")
  await cache(join(blind, "target"))
  const windows = pass({ thread: id(), repositories: [blind], starter: id(), starterQuiet: false, noOpenFiles: true })
  ;({ report } = await windows.done.run("done"))
  assert.ok(await exists(join(blind, "target")), "kept while the Thread that started it works")
  assert.equal(report.held[0]?.hold, "starter working")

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

/** A Fin with no Done mark, as its row and its reports read: finished long ago, its last report done, unless told otherwise. */
interface Fin {
  last?: ReportStatus
  /** When its row says it finished and went quiet; undefined while it works or isn't ended. */
  finishedAt?: number
  placed?: boolean
  archived?: boolean
}

function finReadings(thread: ThreadId, fin: Fin): RestReadings {
  return {
    doneMarks: () => [],
    doneAt: () => undefined,
    holders: async () => [thread],
    archived: () => fin.archived === true,
    quietAt: (each) => each === thread && fin.finishedAt !== undefined ? fin.finishedAt : undefined,
    fin: (each) => each === thread ? { placed: fin.placed === true } : undefined,
    lastReport: (each) => each === thread ? fin.last ?? "done" : undefined,
    finishedAt: (each) => each === thread ? fin.finishedAt : undefined,
  }
}

test("a finished Fin with no Done mark gives back its build output once it and the Thread that started it are idle", async () => {
  const repo = await repository("finished-fin", "/target\nnode_modules\n")
  await cache(join(repo, "target"))
  await install(join(repo, "node_modules"))
  const thread = id()
  const { done, outcomes } = pass({ thread, repositories: [repo], starter: id(), readings: finReadings(thread, { finishedAt: LONG_AGO }) })
  const { report, freedBytes } = await done.run("done")
  assert.equal(await exists(join(repo, "target")), false, "its tagged target goes")
  assert.equal(await exists(join(repo, "node_modules")), false, "and its checkout's installed packages")
  assert.ok(await exists(join(repo, "src", "main.rs")), "its sources stay")
  assert.ok(freedBytes >= 120 * MB)
  assert.equal(report.freed.find((entry) => entry.thread === thread)?.bytes, freedBytes, "counted in the same freed total Done's are")
  assert.match(outcomes[0]!.removed[0]!.reason, /^Its Fin finished; the next (build|install) makes it again\.$/)
})

test("a finished Fin keeps its build output while the Thread that started it works, and through its first ten minutes", async () => {
  const repo = await repository("fin-starter-working")
  await cache(join(repo, "target"))
  const thread = id()
  const fin: Fin = { finishedAt: LONG_AGO }
  const world: World = { thread, repositories: [repo], starter: id(), starterQuiet: false, readings: finReadings(thread, fin) }
  const { done } = pass(world)
  let { report } = await done.run("done")
  assert.ok(await exists(join(repo, "target")), "held while the Thread that started it works")
  assert.equal(report.held[0]?.hold, "starter working")
  assert.ok(done.removableBytes() >= 60 * MB, "the low-disk warning can offer it")

  world.starterQuiet = true
  fin.finishedAt = Date.now()
  ;({ report } = await done.run("done"))
  assert.ok(await exists(join(repo, "target")), "a Fin that finished a moment ago keeps it")
  assert.equal(report.held[0]?.hold, "just done")
  assert.equal(report.held[0]?.reason, "It finished a moment ago.", "in words that don't say it was marked Done")

  fin.finishedAt = LONG_AGO
  await done.run("done")
  assert.equal(await exists(join(repo, "target")), false, "finished long enough, with its starting Thread idle: it goes")
})

test("a Fin held because a file is open in its checkout stays held so when the Thread that started it works: Remove isn't offered bytes it can't free", async () => {
  const repo = await repository("fin-open-then-starter")
  await cache(join(repo, "target"))
  const thread = id()
  const world: World = { thread, repositories: [repo], starter: id(), starterQuiet: true, readings: finReadings(thread, { finishedAt: LONG_AGO }), openFiles: [join(repo, "target", "debug", "mako")] }
  const { done } = pass(world)
  let { report } = await done.run("done")
  assert.equal(report.held[0]?.hold, "in use", "a file open in it holds it")
  assert.equal(done.removableBytes(), 0)

  // The next pass knows without reading its folders that the Thread that started it works. That's true too, but the
  // file still open is why the person's Remove couldn't take it either.
  world.starterQuiet = false
  ;({ report } = await done.run("done"))
  assert.equal(report.held[0]?.hold, "in use", "the file still open keeps the hold its folders gave")
  assert.equal(report.held[0]?.reason, "A process has its checkout open.")
  assert.equal(done.removableBytes(), 0, "so Maintenance offers nothing to remove")

  // The file closes while the Thread that started it still works: what holds it now is what the person may waive.
  world.openFiles = []
  ;({ report } = await done.run("done"))
  assert.equal(report.held[0]?.hold, "starter working", "a hold that's over isn't kept")
  assert.ok(done.removableBytes() >= 60 * MB, "and Maintenance offers what Remove can free")

  // Once the Thread that started it is idle, it goes.
  world.starterQuiet = true
  ;({ report } = await done.run("done"))
  assert.equal(report.held.length, 0)
  assert.equal(await exists(join(repo, "target")), false)
})

test("the person's Remove takes a finished Fin's build output while the Thread that started it works", async () => {
  const repo = await repository("fin-starter-working-remove")
  await cache(join(repo, "target"))
  const thread = id()
  const { done } = pass({ thread, repositories: [repo], starter: id(), starterQuiet: false, readings: finReadings(thread, { finishedAt: LONG_AGO }) })
  await done.run("done")
  assert.ok(await exists(join(repo, "target")))
  await done.run("person")
  assert.equal(await exists(join(repo, "target")), false, "the person's Remove lets it go")
})

test("a finished Fin marked Done, or archived, doesn't wait on the Thread that started it", async () => {
  for (const how of ["done", "archived"] as const) {
    const repo = await repository(`fin-${how}-starter-working`)
    await cache(join(repo, "target"))
    const thread = id()
    const fin: Fin = { finishedAt: LONG_AGO, archived: how === "archived" }
    const readings: RestReadings = how === "done"
      ? { ...finReadings(thread, fin), doneMarks: () => [{ thread, at: LONG_AGO }], doneAt: (each) => each === thread ? LONG_AGO : undefined }
      : finReadings(thread, fin)
    const { done } = pass({ thread, repositories: [repo], starter: id(), starterQuiet: false, readings })
    const { report } = await done.run("done")
    assert.equal(await exists(join(repo, "target")), false, `${how}: it goes on Mako's own pass`)
    assert.equal(report.held.length, 0, `${how}: nothing held`)
  }
})

test("a Fin that hasn't finished keeps its build output: still at work, last report not done, sent back to work, or placed elsewhere", async () => {
  const cases: [string, Fin][] = [
    ["its row doesn't read as ended and quiet", { last: "done" }],
    ["its last report is progress", { last: "progress", finishedAt: LONG_AGO }],
    ["its last report is failed", { last: "failed", finishedAt: LONG_AGO }],
    ["its last report asks a question", { last: "needs-input", finishedAt: LONG_AGO }],
    ["it runs on another device", { placed: true, finishedAt: LONG_AGO }],
  ]
  for (const [why, fin] of cases) {
    const repo = await repository(`unfinished-${randomUUID().slice(0, 8)}`)
    await cache(join(repo, "target"))
    const thread = id()
    const { done } = pass({ thread, repositories: [repo], starter: id(), readings: finReadings(thread, fin) })
    const { report, freedBytes } = await done.run("person")
    assert.ok(await exists(join(repo, "target")), `kept: ${why}`)
    assert.equal(freedBytes, 0)
    assert.equal(report.held.length, 0, `nothing to offer the person either: ${why}`)
  }
})

test("a finished Fin picked up again just before the rename keeps its build output, and gives it back once it finishes again", async () => {
  const repo = await repository("fin-picked-up")
  await cache(join(repo, "target"))
  const thread = id()
  const fin: Fin = { finishedAt: LONG_AGO }
  const world: World = { thread, repositories: [repo], starter: id(), readings: finReadings(thread, fin), onOpenFiles: () => { fin.finishedAt = undefined } }
  const { done } = pass(world)
  const { report } = await done.run("done")
  assert.ok(await exists(join(repo, "target")), "a message reached it while its folders were read: nothing goes")
  assert.equal(report.held[0]?.hold, "working")

  world.onOpenFiles = undefined
  fin.finishedAt = LONG_AGO + 1
  await done.run("done")
  assert.equal(await exists(join(repo, "target")), false, "finished again, and idle ten minutes: it goes")
})

test("marking Done during a turn still finds build output written after the first pass", async () => {
  const repo = await repository("done-during-build")
  const world: World = { thread: id(), repositories: [repo], quiet: false }
  const { done } = pass(world)
  await done.run("done")
  await cache(join(repo, "target"))
  await writeFile(join(repo, "src", "main.rs"), "local edit")
  await writeFile(join(repo, "notes.txt"), "unsynced")
  await done.run("done")
  assert.ok(await exists(join(repo, "target")))
  world.quiet = true
  await done.run("done")
  assert.equal(await exists(join(repo, "target")), false)
  assert.equal(await readFile(join(repo, "src", "main.rs"), "utf8"), "local edit")
  assert.equal(await readFile(join(repo, "notes.txt"), "utf8"), "unsynced")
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
  // A file opens in target only once out is gone and target is measured again to go: anything open in the checkout
  // keeps every cache still there.
  const world: World = { thread: id(), repositories: [repo] }
  world.measured = (path, count) => { if (path === join(repo, "target") && count === 2) world.openFiles = [join(repo, "target", "debug", "deps", "libmako.rlib")] }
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
  world.measured = undefined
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

const HASH = "543f8d410b26a620"
/** Where Cargo's newer build-dir layout puts the same run: a package folder, then one per hash. */
const HASHED = join("release", "build", "manifold3d-sys", HASH)

/**
 * The run Cargo's newer build-dir layout makes for a build script at `run` inside `target`: `out`, and beside it `run`
 * with the files Cargo writes there (`files` to leave some out) and `fingerprint`.
 */
async function hashedRun(target: string, run = HASHED, files = ["root-output", "stdout", "stderr", "invoked.timestamp"]): Promise<string> {
  const folder = join(target, run)
  for (const name of ["out", "run", "fingerprint"]) await mkdir(join(folder, name), { recursive: true })
  for (const file of files) await writeFile(join(folder, "run", file), file === "root-output" ? join(folder, "out") : "")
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
  const run = (relative: string, separator = "/") => buildScriptRun(relative, separator)?.out.join("/")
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
    `${posix}/long-out`,
    // Names Cargo never gives a package: a run folder renamed by hand.
    "release/build/my crate.backup-0123456789abcdef/out",
    "release/build/-manifold3d-sys-0123456789abcdef/out",
  ]) assert.equal(run(outside), undefined, outside)
})

test("in Cargo's newer build-dir layout a build script's output folder is [<triple>/]<profile>/build/<package>/<hash>/out, its run's files in run beside it", () => {
  const posix = `release/build/manifold3d-sys/${HASH}`
  const run = (relative: string, separator = "/") => {
    const found = buildScriptRun(relative, separator)
    return found && { out: found.out.join("/"), cargoOut: found.cargoOut.join("/"), runFolder: found.runFolder.join("/"), runFiles: [...found.runFiles] }
  }
  const hashed = { cargoOut: `${posix}/out`, runFolder: `${posix}/run`, runFiles: ["root-output", "stdout"] }
  assert.deepEqual(run(`${posix}/out/manifold-src/.git`), { out: `${posix}/out`, ...hashed })
  assert.deepEqual(run(`${posix}/out`), { out: `${posix}/out`, ...hashed })
  assert.equal(run(`x86_64-pc-windows-msvc\\release\\build\\manifold3d-sys\\${HASH}\\out\\src`, "\\")?.runFolder, `x86_64-pc-windows-msvc/${posix}/run`, "Windows separators, under a triple")
  assert.deepEqual(run(`Release/BUILD/manifold3d-sys/${HASH.toUpperCase()}/OUT/src`), {
    out: `Release/BUILD/manifold3d-sys/${HASH.toUpperCase()}/OUT`,
    cargoOut: `Release/build/manifold3d-sys/${HASH.toUpperCase()}/out`,
    runFolder: `Release/build/manifold3d-sys/${HASH.toUpperCase()}/run`,
    runFiles: ["root-output", "stdout"],
  }, "any case as the disk spells it, and Cargo's spelling for the folders the caller checks")
  assert.deepEqual(run(`release/build/${PACKAGE}/out`), {
    out: `release/build/${PACKAGE}/out`,
    cargoOut: `release/build/${PACKAGE}/out`,
    runFolder: `release/build/${PACKAGE}`,
    runFiles: ["output", "root-output"],
  }, "the stable layout keeps its files beside out")
  for (const outside of [
    posix,
    `${posix}/run`,
    `${posix}/run/out`,
    `${posix}/fingerprint`,
    `${posix}/long-out/src`,
    `${posix}/out-old`,
    `release/build/manifold3d-sys/543f8d410b26a62/out`,
    `release/build/manifold3d-sys/543f8d410b26a62g/out`,
    `release/build/${HASH}/out`,
    `release/build/.git/${HASH}/out`,
    `release/build/manifold3d-sys/extra/${HASH}/out`,
    `a/b/release/build/manifold3d-sys/${HASH}/out`,
    `build/manifold3d-sys/${HASH}/out`,
    `release/deps/manifold3d-sys/${HASH}/out`,
    `release/build/my crate.backup/${HASH}/out`,
    `release/build/manifold3d-sys.old/${HASH}/out`,
    `release/build/-manifold3d-sys/${HASH}/out`,
  ]) assert.equal(run(outside), undefined, outside)
  assert.equal(run(`release/build/manifold3d_sys-2/${HASH}/out`)?.out, `release/build/manifold3d_sys-2/${HASH}/out`, "letters, digits, _ and - are Cargo's")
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

test("Cargo's newer build-dir layout frees too: a clone in build/<package>/<hash>/out, with run/root-output beside it", async () => {
  const repo = await repository("hashed-build-script-clone")
  const target = join(repo, "target")
  await cache(target)
  // As Cargo leaves it: a profile folder with its locks and no deps, and a package with runs of several hashes.
  await clone(join(await hashedRun(target), "manifold-src"))
  await clone(join(await hashedRun(target, join("release", "build", "manifold3d-sys", "0123456789abcdef")), "manifold-src"))
  for (const lock of [".cargo-artifact-lock", ".cargo-build-lock"]) await writeFile(join(target, "release", lock), "")
  await pass({ thread: id(), repositories: [repo] }).done.run("done")
  assert.equal(await exists(target), false, "the target went, its build scripts' clones with it")

  const scratch = join(root, "scratch-hashed-triple")
  const tripled = join(scratch, "tool", "target")
  await cache(tripled)
  await clone(join(await hashedRun(tripled, join("x86_64-pc-windows-msvc", "release", "build", "manifold3d-sys", HASH)), "src"))
  await pass({ thread: id(), scratch }).done.run("done")
  assert.equal(await exists(tripled), false, "nor under a target triple's folder")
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
    "a bare repository in out": async (target) => { await git.output(await scriptRun(target), ["init", "-q", "--bare", "mirror"]) },
    "a sibling of out whose name ends in out": async (target) => { await scriptRun(target); await clone(join(target, RUN, "long-out", "src")) },
    "newer layout: out with no run folder beside it": async (target) => {
      const out = join(target, HASHED, "out")
      await mkdir(out, { recursive: true })
      await clone(join(out, "src"))
    },
    "newer layout: run without root-output": async (target) => clone(join(await hashedRun(target, HASHED, ["stdout", "stderr", "invoked.timestamp"]), "src")),
    "newer layout: run without stdout": async (target) => clone(join(await hashedRun(target, HASHED, ["root-output", "stderr"]), "src")),
    "newer layout: root-output a folder, not a file": async (target) => {
      const out = await hashedRun(target, HASHED, ["stdout"])
      await mkdir(join(target, HASHED, "run", "root-output"))
      await clone(join(out, "src"))
    },
    "newer layout: run a link to a folder holding Cargo's files": async (target) => {
      const out = await hashedRun(target, HASHED, [])
      const files = join(root, `linked-run-${outside++}`)
      await mkdir(files)
      for (const file of ["root-output", "stdout"]) await writeFile(join(files, file), "")
      await rm(join(target, HASHED, "run"), { recursive: true })
      await symlink(files, join(target, HASHED, "run"), "junction")
      await clone(join(out, "src"))
    },
    "newer layout: a .git in run": async (target) => { await hashedRun(target); await init(join(target, HASHED, "run")) },
    "newer layout: a .git beside out": async (target) => { await hashedRun(target); await init(join(target, HASHED)) },
    "newer layout: a .git in the package folder": async (target) => { await hashedRun(target); await init(join(target, HASHED, "..")) },
    "newer layout: a sibling of out whose name ends in out": async (target) => { await hashedRun(target); await clone(join(target, HASHED, "long-out", "src")) },
    "newer layout: a package folder renamed to a name Cargo never gives, with Cargo's run files kept": async (target) => {
      await hashedRun(target)
      const renamed = join(target, "release", "build", "my crate.backup", HASH)
      await mkdir(dirname(renamed), { recursive: true })
      await rename(join(target, HASHED), renamed)
      await init(join(renamed, "out", "work"))
    },
    "a stable run folder renamed to a name Cargo never gives": async (target) => {
      await scriptRun(target)
      const renamed = join(target, "release", "build", `my crate.backup-${HASH}`)
      await rename(join(target, RUN), renamed)
      await init(join(renamed, "out", "work"))
    },
    "newer layout: a bare repository in out": async (target) => { await git.output(await hashedRun(target), ["init", "-q", "--bare", "mirror"]) },
    "a clone in out that is itself a linked worktree's Git folder": async (target) => {
      const source = join(await scriptRun(target), "src")
      await clone(source)
      await writeFile(join(source, ".git", "commondir"), `${join(elsewhere, ".git")}\n`)
    },
    // Where the disk tells them apart, `OUT` beside Cargo's `out` is someone else's folder, Cargo's files beside it or not.
    ...caseSensitive && {
      "an OUT beside Cargo's out on a case-sensitive disk": async (target) => { await scriptRun(target); await init(join(target, RUN, "OUT", "work")) },
      "newer layout: an OUT beside Cargo's out on a case-sensitive disk": async (target) => { await hashedRun(target); await init(join(target, HASHED, "OUT", "work")) },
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

  // Installed packages shaped as Cargo's newer layout: untagged, the clone keeps them, and Done leaves them.
  const installs = await repository("untagged-hashed-layout", "node_modules/\n")
  const modules = join(installs, "node_modules")
  await install(modules)
  await clone(join(await hashedRun(modules), "src"))
  assert.equal((await walks.cacheSize(modules, 100_000, { tagged: false })).nestedGit, true, "untagged, a clone in the newer layout is a repository")
  await pass({ thread: id(), repositories: [installs] }).done.run("done")
  assert.ok(await exists(join(modules, HASHED, "out", "src", ".git")), "the installed packages stay, the clone with them")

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

test("Done frees a checkout's ignored node_modules together, even with uncommitted work; sources and lockfile stay", async () => {
  const repo = await repository("installs", "node_modules/\n")
  await writeFile(join(repo, "package-lock.json"), "{}\n")
  await mkdir(join(repo, "packages", "a"), { recursive: true })
  await writeFile(join(repo, "packages", "a", "index.ts"), "export const a = 1\n")
  await git.output(repo, ["add", "."])
  await git.output(repo, ["commit", "-qm", "packages"])
  // Neither is 50 MB alone; the checkout's installs together are.
  await install(join(repo, "node_modules"), 30 * MB)
  await install(join(repo, "packages", "a", "node_modules"), 30 * MB)
  await writeFile(join(repo, "src", "main.rs"), "fn main() { println!(\"uncommitted\") }\n")
  await writeFile(join(repo, "src", "new.ts"), "export const untracked = 1\n")
  const thread = id()
  const { done, outcomes } = pass({ thread, repositories: [repo] })
  const { report } = await done.run("done")
  assert.equal(await exists(join(repo, "node_modules")), false, "the ignored install went")
  assert.equal(await exists(join(repo, "packages", "a", "node_modules")), false, "and the nested one with it")
  for (const kept of ["package-lock.json", "packages/a/index.ts", "src/new.ts", "scene.glb"]) assert.ok(await exists(join(repo, kept)), `${kept} stays`)
  assert.equal(await readFile(join(repo, "src", "main.rs"), "utf8"), "fn main() { println!(\"uncommitted\") }\n", "the uncommitted change stays")
  assert.deepEqual((await git.output(repo, ["status", "--porcelain"])).split("\n").map((line) => line.trim()).sort(), ["?? src/new.ts", "M src/main.rs"], "nothing but the work is left, no folder aside")
  assert.deepEqual(outcomes[0]?.removed.map((item) => [item.path, item.reason]).sort(), [
    [join(repo, "node_modules"), "Its Thread is Done; the next install makes it again."],
    [join(repo, "packages", "a", "node_modules"), "Its Thread is Done; the next install makes it again."],
  ])
  assert.ok((report.freed.find((entry) => entry.thread === thread)?.bytes ?? 0) >= 60 * MB)
})

test("node_modules not ignored, ignored file by file, linked, holding a .git, under 50 MB, in scratch outside a checkout, or a running Thread's, stays", async () => {
  const cases: [string, string, (repo: string) => Promise<void>][] = [
    ["unignored", "", (repo) => install(join(repo, "node_modules"))],
    ["by-files", "node_modules/*\n", (repo) => install(join(repo, "node_modules"))],
    // Git lists the whole folder when each file in it is ignored, though no rule names the folder.
    ["every-file", "*.js\n*.json\n", (repo) => install(join(repo, "node_modules"))],
    ["linked", "node_modules\n", async (repo) => {
      const outside = join(root, "outside-install")
      await install(outside)
      await symlink(outside, join(repo, "node_modules"), "junction")
    }],
    ["git-dep", "node_modules/\n", async (repo) => {
      await install(join(repo, "node_modules"))
      await mkdir(join(repo, "node_modules", "from-git", ".git"), { recursive: true })
    }],
    ["small", "node_modules/\n", (repo) => install(join(repo, "node_modules"), 10 * MB)],
  ]
  for (const [name, ignore, make] of cases) {
    const repo = await repository(`kept-install-${name}`, ignore)
    await make(repo)
    const { done, outcomes } = pass({ thread: id(), repositories: [repo] })
    await done.run("done")
    assert.ok(await exists(join(repo, "node_modules", "left-pad", "package.json")), `${name}: node_modules stays`)
    assert.equal(outcomes.length, 0, `${name}: nothing removed`)
  }
  assert.ok(await exists(join(root, "outside-install", "left-pad", "index.js")), "what the link points at stays")

  // One install of a checkout holding a repository keeps its others too: they go together or not at all.
  const grouped = await repository("kept-install-group", "node_modules/\n")
  await install(join(grouped, "node_modules"))
  await install(join(grouped, "web", "node_modules"))
  await mkdir(join(grouped, "web", "node_modules", "from-git", ".git"), { recursive: true })
  await pass({ thread: id(), repositories: [grouped] }).done.run("done")
  assert.ok(await exists(join(grouped, "node_modules", "left-pad", "index.js")), "the checkout's other install stays with it")

  const scratch = join(root, "scratch-install")
  await install(join(scratch, "tool", "node_modules"))
  await pass({ thread: id(), scratch }).done.run("done")
  assert.ok(await exists(join(scratch, "tool", "node_modules", "left-pad", "index.js")), "untagged packages outside any checkout stay")

  const running = await repository("kept-install-running", "node_modules/\n")
  await install(join(running, "node_modules"))
  const { report } = await pass({ thread: id(), repositories: [running], quiet: false }).done.run("person")
  assert.ok(await exists(join(running, "node_modules", "left-pad", "index.js")), "a running Thread's install stays, even on the person's Remove")
  assert.equal(report.held[0]?.hold, "working")
})

test("pnpm's virtual store counts as nothing toward 50 MB when its manifest says pnpm made it; a manifest through a link, or a pipe, isn't read", async () => {
  const pnpm = async (name: string, manifest?: (modules: string, text: string) => Promise<void>) => {
    const repo = await repository(name, "node_modules\n")
    const modules = join(repo, "node_modules")
    await install(join(modules, ".pnpm", "left-pad@1.3.0", "node_modules"))
    await install(modules, 1024)
    // The store it names is never looked at: on another disk or a network share, it's all one.
    const text = `layoutVersion: 5\nstoreDir: "//no-such-host/share/store"\nvirtualStoreDir: .pnpm\n`
    if (manifest) await manifest(modules, text)
    else await writeFile(join(modules, ".modules.yaml"), text)
    await pass({ thread: id(), repositories: [repo] }).done.run("done")
    return modules
  }
  const shared = await pnpm("pnpm-shared")
  assert.ok(await exists(join(shared, ".pnpm", "left-pad@1.3.0", "node_modules", "left-pad", "index.js")), "pnpm's packages share the store's blocks: too little to free")
  const plain = await pnpm("pnpm-no-manifest", async () => undefined)
  assert.equal(await exists(plain), false, "with no manifest the files are real bytes, and go")
  const linked = await pnpm("pnpm-linked-manifest", async (modules, text) => {
    await writeFile(join(root, "pnpm-linked-manifest.yaml"), text)
    await symlink(join(root, "pnpm-linked-manifest.yaml"), join(modules, ".modules.yaml"))
  })
  assert.equal(await exists(linked), false, "a manifest reached through a link isn't read: the files count, and go")
  const piped = await pnpm("pnpm-piped-manifest", async (modules) => { execFileSync("mkfifo", [join(modules, ".modules.yaml")]) })
  assert.equal(await exists(piped), false, "a pipe in the manifest's place doesn't stall the pass")
})

test("a bare repository, with no .git of its own, keeps the install or cache it's in", async () => {
  const repo = await repository("bare-in-install", "node_modules/\n/target\n")
  await install(join(repo, "node_modules"))
  await git.output(root, ["init", "-q", "--bare", join(repo, "node_modules", "local.git")])
  await bytes(join(repo, "node_modules", "unpublished.ts"), 1024)
  await cache(join(repo, "target"))
  await git.output(root, ["init", "-q", "--bare", join(repo, "target", "debug", "mirror")])
  const { done, outcomes } = pass({ thread: id(), repositories: [repo] })
  await done.run("done")
  assert.ok(await exists(join(repo, "node_modules", "local.git", "HEAD")), "the bare repository in node_modules stays")
  assert.ok(await exists(join(repo, "node_modules", "unpublished.ts")), "and the rest of that install")
  assert.ok(await exists(join(repo, "target", "debug", "mirror", "HEAD")), "a bare repository in a tagged target keeps it too")
  assert.equal(outcomes.length, 0)
})

test("a checkout's installs never go in part: a file open in one, one no longer ignored, or a hold before the last rename keeps them all", async () => {
  const two = async (name: string) => {
    const repo = await repository(name, "node_modules/\n")
    await install(join(repo, "node_modules"), 30 * MB)
    await install(join(repo, "web", "node_modules"), 30 * MB)
    return repo
  }
  const whole = async (repo: string, why: string) => {
    for (const folder of ["node_modules", "web/node_modules"]) assert.ok(await exists(join(repo, folder, "left-pad", "index.js")), `${why}: ${folder} stays`)
    assert.deepEqual((await git.output(repo, ["status", "--porcelain", "--ignored"])).split("\n").map((line) => line.trim()).filter((line) => line.includes("mako-removing")), [], `${why}: nothing left aside`)
  }
  const open = await two("group-open")
  const opened = await pass({ thread: id(), repositories: [open], openFiles: [join(open, "web", "node_modules", "left-pad", "index.js")] }).done.run("done")
  await whole(open, "a file open in the second")
  assert.equal(opened.report.held[0]?.hold, "in use")

  const unignored = await two("group-unignored")
  await pass({ thread: id(), repositories: [unignored], onOpenFiles: () => { execFileSync("git", ["-C", unignored, "add", "-f", "web/node_modules/left-pad/package.json"]) } }).done.run("done")
  await whole(unignored, "a file in the second force-added just before")

  // Reads of who else is at work: one as the pass starts, one per folder for the unit, then, per folder, one as it's
  // checked and one just before its rename: the sixth is the second folder's check, after the first was moved.
  const late = await two("group-late-hold")
  const held = await pass({ thread: id(), repositories: [late], othersAtWorkFrom: 6 }).done.run("done")
  await whole(late, "a hold just before the second rename puts the first back")
  assert.equal(held.report.held[0]?.hold, "in use")
})

test("a file force-added and edited in a checkout's second install while the first is walked aside is never lost", async () => {
  const repo = await repository("group-late-add", "node_modules/\n")
  await install(join(repo, "node_modules"), 30 * MB)
  await install(join(repo, "web", "node_modules"), 30 * MB)
  let tried = false
  await pass({ thread: id(), repositories: [repo], measured: async (path) => {
    if (tried || !path.includes("mako-removing") || path.includes(join("web", "."))) return
    tried = true
    // Once both are aside this finds nothing to add; before, it would make the folder tracked work.
    await git.output(repo, ["add", "-f", "web/node_modules/left-pad/package.json"]).catch(() => undefined)
    await writeFile(join(repo, "web", "node_modules", "left-pad", "package.json"), "{\"edited\":true}\n").catch(() => undefined)
  } }).done.run("done")
  assert.ok(tried, "the first folder was walked aside")
  const status = (await git.output(repo, ["status", "--porcelain"])).split("\n").filter(Boolean)
  assert.deepEqual(status.filter((line) => /^.D|^D/.test(line)), [], "no tracked file was deleted")
  const tracked = (await git.output(repo, ["ls-files", "web"])).trim()
  if (tracked) assert.equal(await readFile(join(repo, "web", "node_modules", "left-pad", "package.json"), "utf8"), "{\"edited\":true}\n", "a file Git took in keeps its edit")
})

test("a removal that fails part way keeps its note for the next pass and puts the checkout's other install back", async () => {
  const repo = await repository("group-remove-fails", "node_modules/\n")
  await install(join(repo, "node_modules"), 30 * MB)
  await install(join(repo, "web", "node_modules"), 30 * MB)
  let stuck = ""
  const world: World = { thread: id(), repositories: [repo], measured: async (path) => {
    if (stuck || !path.includes("mako-removing") || path.includes(join("web", "."))) return
    stuck = path
    // Its entries can't be removed now: as a disk error or a file locked on Windows would refuse them.
    await chmod(path, 0o555)
  } }
  const { done } = pass(world)
  let report: DoneBuildsReport
  try {
    ;({ report } = await done.run("done"))
  } finally {
    if (stuck) await chmod(stuck, 0o755)
  }
  assert.ok(stuck, "the first folder was walked aside")
  assert.equal(report.held[0]?.hold, "refused")
  assert.ok(await exists(join(repo, "web", "node_modules", "left-pad", "index.js")), "the other install was put back where it was")
  assert.deepEqual((await readdir(join(repo, "web"))).filter((name) => name.includes("mako-removing")), [], "nothing of it left aside")
  const noted = JSON.parse(await readFile(join(root, `${world.thread}-aside.json`), "utf8")).aside.map((entry: { path: string }) => entry.path)
  assert.deepEqual(noted, [stuck], "the folder cut short is noted, and only it")
  await finishCutRemovals(join(root, `${world.thread}-aside.json`), walks)
  assert.equal(await exists(stuck), false, "the next pass finishes it")
})

test("in installed packages a build script's clone keeps them, even where a package left a cache tag", async () => {
  const repo = await repository("install-cargo-layout", "node_modules/\n")
  const modules = join(repo, "node_modules")
  await install(modules)
  // A package that ships a Cargo target, tag and build script's clone included: in node_modules it's no build's to take.
  await writeFile(join(modules, "CACHEDIR.TAG"), TAG)
  await clone(join(await scriptRun(modules), "src"))
  const { done, outcomes } = pass({ thread: id(), repositories: [repo] })
  await done.run("done")
  assert.ok(await exists(join(modules, RUN, "out", "src", ".git")), "the clone in node_modules stays")
  assert.ok(await exists(join(modules, "left-pad", "index.js")), "and so does the install")
  assert.equal(outcomes.length, 0, "nothing removed")
})

test("a cut-short removal of installed packages keeps a build script's clone in them, tagged or not, as a record from before kinds says too", async () => {
  // Noted aside, then cut short; a clone was put in before the next pass. The note carries no kind, as older ones don't.
  const repo = await repository("install-cut", "node_modules/\n")
  const modules = join(repo, `.node_modules.mako-removing-${randomUUID()}`)
  const target = join(repo, `.target.mako-removing-${randomUUID()}`)
  for (const folder of [modules, target]) {
    await install(folder)
    await writeFile(join(folder, "CACHEDIR.TAG"), TAG)
    await clone(join(await scriptRun(folder), "src"))
  }
  const asideFile = join(root, "install-cut.json")
  const note = async (path: string) => ({ path, ...(await folderIdentity(path))! })
  await writeFile(asideFile, JSON.stringify({ version: 1, aside: [await note(modules), await note(target)] }))
  await finishCutRemovals(asideFile, walks)
  assert.ok(await exists(join(modules, RUN, "out", "src", ".git")), "the installed packages aside stay, the clone with them")
  assert.equal(await exists(target), false, "a tagged cache aside with the same layout is finished")
})
