import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Git, type RunOptions } from "@mako/git"
import type { WatchEvent } from "@mako/host/contracts/watcher-child"
import { BURST_EVENTS, LiveHistory } from "@mako/host/workspaces/live-history"
import { childBackend, type WatchBackend, type WatchListener } from "@mako/host/workspaces/watch-backend"
import { WorkspaceSnapshots } from "@mako/host/workspaces/snapshots"
import { runCases } from "./lib/cases.ts"

/**
 * Turns' checkpoints follow on from the last one where the system keeps no journal of file changes (Linux, every cloud
 * machine), from what the host's live watches heard (`LiveHistory`). A root reads as lost, and its turn captures whole,
 * whenever its watch may have missed something: not yet live at the mark, events dropped, a silence, a restart, a burst
 * anywhere in the watcher child (parcel's inotify backend drops a kernel queue overflow without a word), or more
 * paths than it keeps. The first cases drive it through a scripted backend; the last through the host's own watcher
 * child, on whatever this platform watches with (inotify on Linux), with the turns' checkpoints following on.
 */

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "mako-live-history-test-")))
const repository = (name: string, ignored = ""): string => {
  const cwd = join(scratch, name)
  mkdirSync(cwd)
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" })
  git("init", "-q", "-b", "main")
  git("config", "user.email", "test@localhost")
  git("config", "user.name", "Test")
  writeFileSync(join(cwd, "a.txt"), "a\n")
  if (ignored) {
    writeFileSync(join(cwd, ".gitignore"), `${ignored}/\n`)
    mkdirSync(join(cwd, ignored))
    writeFileSync(join(cwd, ignored, "x.js"), "x\n")
  }
  git("add", ".")
  git("commit", "-qm", "first")
  return cwd
}

/**
 * A backend the cases play: every watch is held with its listener, live at once. The history's own sentinel folder is
 * read for what appears in it (a write there is what a read waits for), so a read finds what came before it.
 */
function scripted() {
  const watches: Array<{ root: string; ignore: readonly string[]; listener: WatchListener; closed: boolean }> = []
  const backend: WatchBackend = async (root, ignore, listener) => {
    const held = { root, ignore, listener, closed: false }
    watches.push(held)
    // The history's sentinel folder, read every 5 ms: each file that appears there is heard once.
    const seen = new Set<string>()
    const sentinel = root.startsWith(scratch) ? undefined : setInterval(() => {
      for (const name of readdirSync(root)) {
        if (seen.has(name) || held.closed) continue
        seen.add(name)
        listener.events([{ type: "create", path: join(root, name) }])
      }
    }, 5)
    return { unsubscribe: async () => { held.closed = true; clearInterval(sentinel) } }
  }
  const of = (root: string) => watches.filter((each) => each.root === root && !each.closed)
  return { backend, watches, of }
}

/** Until `ready` holds, a watch's subscription having to wait for Git's listing of ignored folders first. */
const until = async (ready: () => boolean, what: string) => {
  for (const deadline = Date.now() + 5_000; !ready(); await new Promise((resolve) => setTimeout(resolve, 5)))
    if (Date.now() > deadline) throw new Error(`never: ${what}`)
}
const event = (path: string): WatchEvent => ({ type: "update", path })

/** A live watch names what changed after the mark, and leaves Git-ignored folders and .git unwatched. */
async function namesWhatChanged(): Promise<void> {
  const cwd = repository("named", "node_modules")
  const { backend, of } = scripted()
  const history = new LiveHistory(new Git())
  history.over(backend)
  history.follow([cwd])
  await until(() => of(cwd).length === 1, "the root is watched")
  const [held] = of(cwd)
  assert.ok(held, "the root is watched")
  assert.ok(held.ignore.includes(join(cwd, ".git")), ".git isn't watched")
  assert.ok(held.ignore.includes(join(cwd, "node_modules")), "a Git-ignored folder isn't watched")
  held.listener.events([event(join(cwd, "before.txt"))])
  const mark = await history.mark()
  held.listener.events([event(join(cwd, "a.txt")), event(join(cwd, "a.txt"))])
  const read = await history.since(mark, [cwd], { exclude: [join(cwd, ".git")] })
  assert.deepEqual(read.lost, [])
  assert.deepEqual(read.paths, [join(cwd, "a.txt")], "only what came after the mark, once")
  await history.close()
}

/** A root not watched at the mark is lost, and watched from then on. */
async function lateRootIsLost(): Promise<void> {
  const cwd = repository("late")
  const { backend, of } = scripted()
  const history = new LiveHistory(new Git())
  history.over(backend)
  const mark = await history.mark()
  const read = await history.since(mark, [cwd])
  assert.deepEqual(read.lost, [cwd], "nothing was heard of it before")
  await until(() => of(cwd).length === 1, "a read of it starts its watch")
  const later = await history.mark()
  assert.deepEqual((await history.since(later, [cwd])).lost, [], "a mark after its watch is live is trusted")
  await history.close()
}

/** Dropped events, a restart and a silence each make every mark before them lost. */
async function dropsAreLost(): Promise<void> {
  const cwd = repository("drops")
  const { backend, of } = scripted()
  const history = new LiveHistory(new Git())
  history.over(backend)
  history.follow([cwd])
  await until(() => of(cwd).length === 1, "the root is watched")
  const [held] = of(cwd)
  for (const [what, act] of [
    ["dropped", () => held!.listener.dropped("kernel")],
    ["restarted", () => held!.listener.dropped("restarted")],
    ["muted", () => held!.listener.muted(true)],
  ] as const) {
    const mark = await history.mark()
    act()
    assert.deepEqual((await history.since(mark, [cwd])).lost, [cwd], `${what}: lost`)
  }
  const whileMuted = await history.mark()
  assert.deepEqual((await history.since(whileMuted, [cwd])).lost, [cwd], "a silent watch is lost while it's silent")
  held!.listener.muted(false)
  const after = await history.mark()
  assert.deepEqual((await history.since(after, [cwd])).lost, [], "heard again, a later mark is trusted")
  await history.close()
}

/** A burst on any watch in the child is lost for every root: an inotify overflow drops events unsaid. */
async function burstAnywhereIsLost(): Promise<void> {
  const cwd = repository("burst")
  const { backend, of } = scripted()
  const history = new LiveHistory(new Git())
  const shared = history.over(backend)
  history.follow([cwd])
  await until(() => of(cwd).length === 1, "the root is watched")
  const elsewhere = join(scratch, "elsewhere")
  mkdirSync(elsewhere)
  const other: WatchListener = { events: () => {}, dropped: () => {}, gone: () => {}, muted: () => {} }
  await shared(elsewhere, [], other)
  const [held] = of(elsewhere)
  const mark = await history.mark()
  held!.listener.events(Array.from({ length: BURST_EVENTS - 1 }, (_, at) => event(join(elsewhere, `f${at}`))))
  assert.deepEqual((await history.since(mark, [cwd])).lost, [], "a delivery under the burst size isn't one")
  held!.listener.events(Array.from({ length: BURST_EVENTS }, (_, at) => event(join(elsewhere, `f${at}`))))
  assert.deepEqual((await history.since(mark, [cwd])).lost, [cwd], "another watch's burst makes this root lost")
  await history.close()
}

/** A burst on the root itself is lost, and the root is watched again with its ignored folders read afresh. */
async function ownBurstWatchesAgain(): Promise<void> {
  const cwd = repository("install")
  const { backend, of, watches } = scripted()
  const history = new LiveHistory(new Git())
  history.over(backend)
  history.follow([cwd])
  await until(() => of(cwd).length === 1, "the root is watched")
  const mark = await history.mark()
  // An install: a dependency folder appears, Git ignores it, and its files arrive all at once.
  writeFileSync(join(cwd, ".gitignore"), "vendor/\n")
  mkdirSync(join(cwd, "vendor"))
  of(cwd)[0]!.listener.events(Array.from({ length: BURST_EVENTS }, (_, at) => event(join(cwd, "vendor", `f${at}`))))
  assert.deepEqual((await history.since(mark, [cwd])).lost, [cwd])
  await until(() => watches.filter((each) => each.root === cwd).length === 2 && of(cwd).length === 1, "it's watched again")
  const rewatched = of(cwd)
  assert.equal(rewatched.length, 1, "one watch stands")
  assert.equal(watches.filter((each) => each.root === cwd).length, 2, "it was watched again")
  assert.ok(rewatched[0]!.ignore.includes(join(cwd, "vendor")), "the new ignored folder isn't watched")
  const after = await history.mark()
  rewatched[0]!.listener.events([event(join(cwd, "a.txt"))])
  assert.deepEqual(await history.since(after, [cwd]), { paths: [join(cwd, "a.txt")], lost: [], ignored: [] })
  await history.close()
}

/** A burst that changes nothing Git ignores keeps its watch, and Git is asked again at most once a minute. */
async function burstKeepsItsWatch(): Promise<void> {
  const cwd = repository("steady", "node_modules")
  const { backend, of, watches } = scripted()
  const runner = new Git()
  let listings = 0
  const run = runner.run.bind(runner)
  runner.run = (options: RunOptions) => {
    if (options.args.includes("--ignored")) listings += 1
    return run(options)
  }
  const history = new LiveHistory(runner)
  history.over(backend)
  history.follow([cwd])
  await until(() => of(cwd).length === 1, "the root is watched")
  const burst = () => of(cwd)[0]!.listener.events(Array.from({ length: BURST_EVENTS }, (_, at) => event(join(cwd, `log-${at}`))))
  // A program writing hundreds of files at once, over and over, as a host's own data folder would.
  for (let round = 0; round < 20; round++) burst()
  await until(() => listings === 2, "Git is asked once after the bursts")
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(listings, 2, "once at the watch, once after the bursts: not once a burst")
  assert.equal(watches.filter((each) => each.root === cwd).length, 1, "nothing Git ignores changed, so the watch stands")
  const mark = await history.mark()
  of(cwd)[0]!.listener.events([event(join(cwd, "a.txt"))])
  assert.deepEqual((await history.since(mark, [cwd])).paths, [join(cwd, "a.txt")], "and still hears")
  await history.close()
}

/** More paths than it keeps makes an older mark lost, never a shorter list. */
async function tooManyPathsIsLost(): Promise<void> {
  const cwd = repository("many")
  const { backend, of } = scripted()
  const history = new LiveHistory(new Git())
  history.over(backend)
  history.follow([cwd])
  await until(() => of(cwd).length === 1, "the root is watched")
  const mark = await history.mark()
  const [held] = of(cwd)
  // Under the burst size each, as a long turn's edits come.
  for (let batch = 0; batch < 9; batch++) held!.listener.events(Array.from({ length: 500 }, (_, at) => event(join(cwd, `p${batch}-${at}`))))
  assert.deepEqual((await history.since(mark, [cwd])).lost, [cwd], "4,500 paths: past what it keeps")
  const recent = await history.mark()
  held!.listener.events([event(join(cwd, "a.txt"))])
  assert.deepEqual((await history.since(recent, [cwd])).paths, [join(cwd, "a.txt")], "a recent mark still reads")
  await history.close()
}

/** A read waits for what happened before it: unheard, it fails and the turn captures whole. */
async function unheardReadFails(): Promise<void> {
  const cwd = repository("deaf")
  const deaf: WatchBackend = async () => ({ unsubscribe: async () => {} })
  const history = new LiveHistory(new Git())
  history.over(deaf)
  history.follow([cwd])
  await assert.rejects(history.since(await history.mark(), [cwd]), /didn't catch up/)
  await history.close()
}

/**
 * Turns' checkpoints follow on from the host's own watches: through its watcher child where the history is the one
 * the host keeps (Linux, inotify), and elsewhere through the scripted backend, told what changed.
 */
async function turnsFollowOn(): Promise<void> {
  const cwd = repository("turns", "node_modules")
  const linux = process.platform === "linux"
  const script = scripted()
  const told = (...paths: string[]) => {
    if (!linux) for (const held of script.of(cwd)) held.listener.events(paths.map((path) => event(join(cwd, path))))
  }
  const commands: (readonly string[])[] = []
  const runner = new Git()
  const run = runner.run.bind(runner)
  runner.run = (options: RunOptions) => {
    commands.push(options.args)
    return run(options)
  }
  const history = new LiveHistory(runner)
  history.over(linux ? childBackend() : script.backend)
  const store = new WorkspaceSnapshots(runner, join(scratch, "store"))
  store.followHistory(history)
  /** A turn, and the Git commands its start ran: what its agent waited for. */
  const turn = async () => {
    const id = randomUUID()
    const at = commands.length
    const before = await store.beginRun(id, cwd)
    const started = commands.slice(at)
    const after = await store.endRun(id)
    return { before, after, started }
  }
  // A whole capture lists the working tree (untracked files, changed ones); one that follows on adds the paths heard.
  const whole = (started: (readonly string[])[]) => started.some((args) => args.includes("diff-files") || (args.includes("ls-files") && args.includes("--others")))
  try {
    assert.ok(whole((await turn()).started), "the first turn reads the whole tree")
    // The first turn starts the watch; once it's live, a turn's end is a mark it covers.
    if (linux) await new Promise((resolve) => setTimeout(resolve, 500))
    else await until(() => script.of(cwd).length === 1, "the root is watched")
    const live = await turn()
    const quiet = await turn()
    assert.equal(quiet.before.id, live.after.id, "a turn after a quiet wait starts from the last checkpoint")
    writeFileSync(join(cwd, "a.txt"), "edited\n")
    writeFileSync(join(cwd, "node_modules", "x.js"), "ignored\n")
    told("a.txt")
    const edited = await turn()
    assert.notEqual(edited.before.id, quiet.after.id, "a change heard is captured")
    assert.ok(!whole(edited.started), "from the paths heard, not the whole tree")
    assert.ok(edited.started.some((args) => args.includes("--pathspec-from-file=-")), "the paths heard are added")
  } finally {
    await history.close()
  }
}

await runCases([namesWhatChanged, lateRootIsLost, dropsAreLost, burstAnywhereIsLost, ownBurstWatchesAgain, burstKeepsItsWatch, tooManyPathsIsLost, unheardReadFails, turnsFollowOn])

rmSync(scratch, { recursive: true, force: true })
