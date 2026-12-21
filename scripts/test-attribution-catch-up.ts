import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { Git } from "@mako/git"
import type { HistorySince } from "@mako/protocol"
import { FakeClock, FakeEventSource } from "@mako/protocol/attribution-conformance"
import { gitRepository, nodeFileSystem } from "@mako/host/attribution/ports"
import { LaptopTracker } from "@mako/host/attribution/tracker"
import { removeScratch } from "./lib/remove-scratch.mjs"

/*
 * Lost events are caught up on from the system's history since the last position everything before was heard, at the
 * cost of what changed in a minute or two. A rescan, which looks at every file of the checkout, is for a history that
 * can't say. Real files in a scratch repository, a scripted clock, and a history the test writes.
 */

const runner = new Git()

/** Live events that can go missing while the history keeps them. */
class Events extends FakeEventSource {
  readonly reads: { mark: string; paths: string[] }[] = []
  readonly held: string[] = []
  marks = 0
  /** What the history answers: everything, or that it lost some too. */
  complete = true
  /** Lets a read wait, to lose events while it runs. */
  before: () => Promise<void> = async () => {}
  override async mark(): Promise<string | null> {
    return String(++this.marks)
  }
  override async since(mark: string): Promise<HistorySince | null> {
    await this.before()
    const paths = [...new Set(this.held)]
    this.reads.push({ mark, paths })
    return { paths, complete: this.complete, ignored: [] }
  }
}

async function world(over: { walked?: () => void; deliveryLagMs?: () => number } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "mako-attribution-catch-up-")))
  const repo = join(base, "repo")
  mkdirSync(repo)
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
  git("init", "-q", "-b", "main")
  git("config", "user.email", "test@example.com")
  git("config", "user.name", "Test")
  for (const name of ["a", "b", "c"]) writeFileSync(join(repo, `${name}.ts`), `export const ${name} = 1\n`)
  git("add", "-A")
  git("commit", "-q", "-m", "base")
  const clock = new FakeClock(Date.now())
  const events = new Events()
  const said: string[] = []
  const disk = nodeFileSystem()
  const open = () => LaptopTracker.open(
    { fs: { ...disk, walk: (path, skip) => { over.walked?.(); return disk.walk(path, skip) } }, events, clock, storage: join(base, "journal"), device: "catch-up" },
    { repository: async (path) => gitRepository(runner, path), log: (message) => said.push(message), markEveryMs: 10, deliveryLagMs: over.deliveryLagMs },
  )
  const tracker = await open()
  await tracker.track({ id: "repo", path: repo, kind: "workspace" })
  const write = (path: string, text: string, how: "heard" | "lost" = "heard") => {
    writeFileSync(join(repo, path), text)
    events.held.push(join(repo, path))
    if (how === "heard") events.changed(join(repo, path))
  }
  const until = async (what: string, holds: () => boolean) => {
    for (let waited = 0; !holds(); waited += 5) {
      assert.ok(waited < 10_000, what)
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
  }
  /** A position taken after everything so far, and old enough to be sure of; what the history held before it is let go. */
  const settledMark = async () => {
    write("a.ts", `export const a = ${clock.now()}\n`)
    await tracker.settled()
    const taken = events.marks
    await until("a position is taken after a change", () => events.marks > taken)
    await new Promise((resolve) => setTimeout(resolve, 5))
    clock.advance(61_000)
    events.held.length = 0
    return String(events.marks)
  }
  const count = (message: string) => said.filter((each) => each === message).length
  const close = async () => {
    await tracker.close()
    await removeScratch(base)
  }
  return { base, repo, git, clock, events, tracker, write, until, settledMark, count, close, open }
}

test("events lost are found in the history, with no walk of the checkout", async () => {
  let walks = 0
  const w = await world({ walked: () => walks++ })
  await w.settledMark()
  const before = w.tracker.changes(0).length
  const walked = walks
  w.write("b.ts", "export const b = 2\n", "lost")
  w.write("new.ts", "export const fresh = 1\n", "lost")
  rmSync(join(w.repo, "c.ts"))
  w.events.held.push(join(w.repo, "c.ts"))
  w.clock.advance(500)
  w.events.restore()
  await w.tracker.settled()
  assert.deepEqual(w.tracker.changes(0).slice(before).map(({ path, kind }) => [path, kind]).sort(), [["b.ts", "modify"], ["c.ts", "delete"], ["new.ts", "create"]])
  assert.equal(walks, walked, "nothing was walked")
  assert.deepEqual([w.count("rescan"), w.count("caught up from history")], [0, 1])
  assert.equal(w.events.reads.length, 1)
  // What was lost is still found in a gap: it names nobody a rescan wouldn't have.
  assert.ok(w.tracker.changes(0).slice(before).every((change) => change.author.certainty !== "exact"))
  await w.close()
})

test("a commit made while events were lost becomes the base, as after a rescan", async () => {
  const w = await world()
  await w.settledMark()
  w.write("b.ts", "export const b = 3\n", "lost")
  w.git("add", "-A")
  w.git("commit", "-q", "-m", "while deaf")
  w.events.restore()
  await w.tracker.settled()
  assert.equal(w.count("rescan"), 0)
  assert.equal(w.tracker.rootStates().get("repo")?.files.size, 0, "everything is committed")
  await w.close()
})

test("a history that lost events too, a position too old, or none old enough is a rescan", async () => {
  const lag = { ms: 0 }
  const w = await world({ deliveryLagMs: () => lag.ms })
  w.write("b.ts", "export const b = 4\n", "lost")
  w.events.restore()
  await w.tracker.settled()
  assert.deepEqual([w.events.reads.length, w.count("rescan")], [0, 1], "no position is old enough yet")

  await w.settledMark()
  w.events.complete = false
  w.write("b.ts", "export const b = 5\n", "lost")
  w.events.restore()
  await w.tracker.settled()
  assert.deepEqual([w.events.reads.length, w.count("rescan")], [1, 2])
  w.events.complete = true

  await w.settledMark()
  lag.ms = 10 * 60_000
  w.write("b.ts", "export const b = 6\n", "lost")
  w.events.restore()
  await w.tracker.settled()
  assert.deepEqual([w.events.reads.length, w.count("rescan")], [1, 3], "events ten minutes late may not have arrived before it")
  lag.ms = 0

  await w.settledMark()
  w.clock.advance(20 * 60_000)
  w.write("b.ts", "export const b = 7\n", "lost")
  w.events.restore()
  await w.tracker.settled()
  assert.deepEqual([w.events.reads.length, w.count("rescan")], [1, 4])
  assert.equal(w.tracker.rootStates().get("repo")?.files.has("b.ts"), true)
  await w.close()
})

test("events lost while the history is read are caught up on after it", async () => {
  const w = await world()
  await w.settledMark()
  w.write("b.ts", "export const b = 8\n", "lost")
  let go = () => {}
  let reading = false
  w.events.before = () => new Promise((resolve) => { reading = true; go = resolve })
  w.events.restore()
  await w.until("the history is being read", () => reading)
  const paths = [...w.events.held]
  w.events.before = async () => {}
  w.events.restore()
  // This one happened after the first read's answer.
  go()
  await w.until("the first read is done", () => w.count("caught up from history") === 1)
  assert.deepEqual(w.events.reads[0]?.paths, paths)
  w.write("c.ts", "export const c = 8\n", "lost")
  await w.tracker.settled()
  assert.equal(w.count("rescan"), 0)
  assert.equal(w.events.reads.length, 2)
  assert.deepEqual(w.tracker.changes(0).slice(-2).map((change) => change.path), ["b.ts", "c.ts"])
  await w.close()
})

test("a root with lost events not found yet keeps the position its next start reads from", async () => {
  const w = await world()
  await w.settledMark()
  const root = () => w.tracker.rootStates().get("repo")!.root
  w.write("a.ts", "export const a = 9\n")
  await w.tracker.settled()
  await w.until("a position is saved", () => root().mark !== "1")
  // Two losses in a row: the second waits out its spacing, and so does what it hid.
  w.events.restore()
  await w.tracker.settled()
  w.events.restore()
  const kept = root().mark
  w.write("b.ts", "export const b = 9\n", "lost")
  w.events.changed(join(w.repo, "a.ts"))
  const taken = w.events.marks
  w.clock.advance(100)
  await w.until("later positions are taken", () => w.events.marks > taken + 2)
  assert.equal(root().mark, kept)
  await w.tracker.settled()
  w.clock.advance(61_000)
  await w.until("found, it moves on", () => root().mark !== kept)
  await w.close()
})

