import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { stampFile } from "./lib/file-stamp.ts"
import { tmpdir } from "node:os"
import { setFlagsFromString } from "node:v8"
import { runInNewContext } from "node:vm"
import { join } from "node:path"
import { test } from "node:test"
import { Git } from "@mako/git"
import type { ActivityMark, Attribution, MakoWrite, ReportedCall, ReportedEffect, TrackerFileSystem } from "@mako/protocol"
import { FakeClock, FakeEventSource, FakeFileSystem } from "@mako/protocol/attribution-conformance"
import type { ChildSource } from "@mako/sessions"
import { atOnce, inSlices, StepsStopped } from "@mako/sessions/slices"
import type { Entry } from "@mako/sessions/entries"
import { Backfill } from "@mako/host/attribution/backfill"
import { ChildCalls } from "@mako/host/attribution/child-calls"
import { outsideFolders } from "@mako/host/attribution/index"
import { gitRepository, nodeFileSystem, watcherEvents } from "@mako/host/attribution/ports"
import { readOnlyCommand } from "@mako/host/attribution/read-only"
import { untrackable } from "@mako/host/attribution/paths"
import { ranTexts, SCRIPT_LIMIT } from "@mako/host/attribution/scripts"
import { countingTurn, fileGroups, partition, readingTurnChain, shares, side, storedView, turnChain, turnChanges, type JournalView } from "@mako/host/attribution/queries"
import { LaptopTracker } from "@mako/host/attribution/tracker"
import { JournalStore } from "@mako/host/attribution/journal-store"
import { JournalReader } from "@mako/host/attribution/journal-reader"
import { contentRef } from "@mako/host/attribution/content"
import { attribute, Evidence, reaches } from "@mako/host/attribution/evidence"
import { removeScratch } from "./lib/remove-scratch.mjs"

/*
 * Shapes of failures found by replaying real concurrent sessions through the
 * tracker (the attribution evaluation, October 12). Each case is synthetic:
 * the same shape on a scratch repository, never a copy of anyone's work.
 *
 * A case the tracker gets wrong today is a `todo`: it runs and reports, and
 * doesn't fail the suite. Drop the `todo` once the tracker handles it.
 */

const runner = new Git()

/** A scratch project folder holding one repository, and a tracker over it on a scripted clock. */
async function world(
  files: Record<string, string>,
  options: {
    submodule?: boolean
    uncertain?: (sessions: ReadonlySet<string>) => void
    outsider?: (path: string, root: string) => string | undefined
    fs?: TrackerFileSystem
    log?: (message: string, facts: Readonly<Record<string, string | number | boolean>>) => void
    deliveryLagMs?: () => number
    sleepAfterMs?: number
   
    storage?: string
  } = {},
) {
  const project = realpathSync(mkdtempSync(join(tmpdir(), "mako-attribution-regression-")))
  const repo = join(project, "repo")
  mkdirSync(repo)
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
  git(repo, "init", "-q", "-b", "main")
  git(repo, "config", "user.email", "test@example.com")
  git(repo, "config", "user.name", "Test")
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(repo, path, ".."), { recursive: true })
    writeFileSync(join(repo, path), text)
  }
  if (options.submodule) {
    const library = join(project, "library")
    mkdirSync(library)
    git(library, "init", "-q", "-b", "main")
    git(library, "config", "user.email", "test@example.com")
    git(library, "config", "user.name", "Test")
    writeFileSync(join(library, "lib.ts"), "export const lib = 1\n")
    git(library, "add", "-A")
    git(library, "commit", "-q", "-m", "library")
    git(repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", library, "vendor/library")
  }
  git(repo, "add", "-A")
  git(repo, "commit", "-q", "-m", "base")
  const clock = new FakeClock(Date.now())
  const events = new FakeEventSource()
  const storage = options.storage ?? mkdtempSync(join(tmpdir(), "mako-attribution-regression-journal-"))
  const open = () => LaptopTracker.open(
    { fs: options.fs ?? nodeFileSystem(), events, clock, storage, device: "regression" },
    { repository: async (path) => gitRepository(runner, path), uncertain: options.uncertain, outsider: options.outsider, log: options.log, deliveryLagMs: options.deliveryLagMs, sleepAfterMs: options.sleepAfterMs },
  )
  const tracker = await open()
  await tracker.track({ id: "repo", path: repo, kind: "workspace" })
  const view: JournalView = { store: tracker.store, roots: () => tracker.rootStates().values(), author: (seq) => tracker.authorOf(seq) }
  const write = (path: string, text: string) => {
    const absolute = join(repo, path)
    mkdirSync(join(absolute, ".."), { recursive: true })
    writeFileSync(absolute, text)
    stampFile(absolute, clock.now())
    events.changed(absolute)
  }
  const mark = (kind: ActivityMark["kind"], thread: string, id: string, edge: "start" | "end", extra: Partial<ActivityMark> = {}) =>
    tracker.activity({ kind, id, edge, at: clock.now(), thread, session: `${thread}-session`, checkout: project, cwd: project, ...extra })
  const report = (thread: string, call: string, effects: ReportedEffect[], startedAt: number) =>
    tracker.reported({ thread, session: `${thread}-session`, call, status: "completed", startedAt, endedAt: clock.now(), checkout: project, effects })
  const last = () => tracker.changes(0).at(-1)!
  return { project, repo, storage, clock, events, tracker, view, write, mark, report, last, open }
}

const certainty = (author: Attribution) => ("author" in author ? `${author.certainty}:${author.author.thread}` : author.certainty)

test("a command run at a repository's root names none of its files by its folder alone", async () => {
  // Two Threads work in a project folder of several repositories. T1's shell
  // is in the repository (after a `cd`) and runs a read-only command; T2
  // rewrites a file there with a script whose target nobody named.
  const w = await world({ "src/a.ts": "export const a = 1\n" })
  w.mark("turn", "T1", "t1", "start")
  w.mark("turn", "T2", "t2", "start")
  w.clock.advance(1_000)
  const started = w.clock.now()
  w.mark("call", "T1", "c1", "start")
  w.mark("call", "T2", "c2", "start")
  w.clock.advance(100)
  w.write("src/a.ts", "export const a = 2\n")
  await w.tracker.settled()
  w.clock.advance(100)
  w.report("T1", "c1", [{ kind: "command", command: "grep -n error /tmp/build.log", cwd: w.repo, named: ["/tmp/build.log"] }], started)
  w.mark("call", "T1", "c1", "end")
  w.mark("call", "T2", "c2", "end")
  await w.tracker.settled()
  assert.notEqual(certainty(w.last().author), "named:T1", "a folder holding the whole repository names none of its files")
  assert.equal(w.last().author.certainty, "ambiguous")
  // A move of T1 takes nothing it didn't write.
  assert.deepEqual(partition(w.view, w.project, "T1").files, [])
  await w.tracker.close()
})

test("a commit made while the watch lost events moves the base once the loss is heard", async () => {
  // A degraded fseventsd delivers nothing for a while; meanwhile the person
  // commits. The rescan that follows sees no file differ from its stat, so
  // only a HEAD check finds the commit.
  const w = await world({ "src/a.ts": "export const a = 1\n" })
  w.write("src/a.ts", "export const a = 2\n")
  await w.tracker.settled()
  w.events.drop()
  execFileSync("git", ["commit", "-q", "-am", "while deaf"], { cwd: w.repo })
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: w.repo, encoding: "utf8" }).trim()
  w.events.restore()
  await w.tracker.settled()
  assert.equal(w.tracker.rootStates().get("repo")?.root.head, head)
  assert.equal(w.tracker.rootStates().get("repo")?.files.size, 0, "nothing is uncommitted")
  await w.tracker.close()
})

test("a change an agent's reported edit already explained doesn't name the next writer of that file", async () => {
  // T1 edits a file with a reported, proven edit; one second after the call
  // ends, the person appends a line to the same file in their editor.
  const w = await world({ "notes.md": "# Notes\n\nfirst\n" })
  w.mark("turn", "T1", "t1", "start")
  w.clock.advance(500)
  const started = w.clock.now()
  w.mark("call", "T1", "c1", "start")
  w.clock.advance(100)
  w.write("notes.md", "# Notes\n\nfirst, edited\n")
  await w.tracker.settled()
  w.report("T1", "c1", [{ kind: "modify", path: join(w.repo, "notes.md"), edits: [{ old: "first\n", new: "first, edited\n" }] }], started)
  w.mark("call", "T1", "c1", "end")
  await w.tracker.settled()
  assert.equal(certainty(w.last().author), "exact:T1")
  w.clock.advance(1_000)
  w.write("notes.md", "# Notes\n\nfirst, edited\nthe person's line\n")
  await w.tracker.settled()
  const author = w.last().author
  assert.ok(author.certainty !== "named" && author.certainty !== "exact", `the person's line is not T1's own: ${JSON.stringify(author)}`)
  // So a move of T1 leaves the person's line in the checkout.
  const moved = partition(w.view, w.project, "T1").files.find((file) => file.path === "notes.md")
  assert.ok(!(moved?.thread.kind === "text" && moved.thread.text.includes("the person's line")))
  await w.tracker.close()
})

test("an edit where no running Thread's checkout holds the path is the person's", async () => {
  const w = await world({ "README.md": "# App\n" })
  // T1 is running, but in another checkout entirely.
  const elsewhere = { thread: "T1", session: "T1-session", checkout: "/elsewhere/other-project", cwd: "/elsewhere/other-project" }
  w.tracker.activity({ kind: "turn", id: "t1", edge: "start", at: w.clock.now(), ...elsewhere })
  w.tracker.activity({ kind: "call", id: "c1", edge: "start", at: w.clock.now(), turn: "t1", ...elsewhere })
  w.clock.advance(1_000)
  w.write("README.md", "# App\n\nUsage: run it.\n")
  await w.tracker.settled()
  assert.deepEqual(w.last().author, { certainty: "person", via: "no-activity" })
  await w.tracker.close()
})

test("a Thread from another checkout whose call went into this repository stays a candidate", async () => {
  const w = await world({ "README.md": "# App\n" })
  const elsewhere = { thread: "T1", session: "T1-session", checkout: "/elsewhere/other-project", cwd: "/elsewhere/other-project" }
  w.tracker.activity({ kind: "turn", id: "t1", edge: "start", at: w.clock.now(), ...elsewhere })
  // `cd ../repo && npm run docs`: the call's folder is this repository, which names none of its files.
  w.tracker.activity({ kind: "call", id: "c1", edge: "start", at: w.clock.now(), turn: "t1", ...elsewhere, cwd: w.repo })
  w.clock.advance(1_000)
  w.write("README.md", "# App\n\nUsage: run it.\n")
  await w.tracker.settled()
  const author = w.last().author
  assert.equal(author.certainty, "ambiguous")
  assert.ok(author.certainty === "ambiguous" && author.reason === "outside-checkout" && author.candidates.some((candidate) => candidate.thread === "T1"))
  await w.tracker.close()
})

test("an agent another app runs in the checkout leaves timing unable to name a Thread", async () => {
  // Another Mako on this device (or a harness in a terminal) runs an agent in
  // this repository while this Mako's T1 works there too: this journal hears
  // only T1, so timing alone would hand T1 the other agent's edit.
  let working = true
  const w = await world({ "src/a.ts": "export const a = 1\n", "README.md": "# App\n" }, { outsider: (path, root) => (working && path.startsWith(root) ? "claude session 4f2a9c1e, outside this Mako" : undefined) })
  w.mark("turn", "T1", "t1", "start")
  w.clock.advance(500)
  const started = w.clock.now()
  w.mark("call", "T1", "c1", "start")
  w.clock.advance(100)
  w.write("README.md", "# App\n\nUsage: run it.\n")
  await w.tracker.settled()
  const unclaimed = w.last().author
  assert.ok(unclaimed.certainty === "ambiguous" && unclaimed.reason === "outside-mako" && unclaimed.candidates.some((candidate) => candidate.thread === "T1"), JSON.stringify(unclaimed))
  assert.deepEqual(partition(w.view, w.project, "T1").files, [], "a move of T1 leaves the other agent's edit")
  // T1's own reported edit is still proven, outside agent or not.
  w.clock.advance(100)
  w.write("src/a.ts", "export const a = 2\n")
  await w.tracker.settled()
  w.report("T1", "c1", [{ kind: "modify", path: join(w.repo, "src/a.ts"), edits: [{ old: "a = 1", new: "a = 2" }] }], started)
  w.mark("call", "T1", "c1", "end")
  w.mark("turn", "T1", "t1", "end")
  await w.tracker.settled()
  assert.equal(certainty(w.last().author), "exact:T1")
  // With no Thread of this Mako running, the edit isn't taken for the person's either.
  w.clock.advance(60_000)
  w.write("README.md", "# App\n\nUsage: run it.\nAgain.\n")
  await w.tracker.settled()
  assert.deepEqual(w.last().author, { certainty: "ambiguous", candidates: [], reason: "outside-mako" })
  // Once the other agent stops, quiet is the person again.
  working = false
  w.clock.advance(1_000)
  w.write("README.md", "# App\n")
  await w.tracker.settled()
  assert.deepEqual(w.last().author, { certainty: "person", via: "no-activity" })
  await w.tracker.close()
})

test("the folders of agents outside this Mako are the running sessions', never home or the root", () => {
  const home = "/Users/someone"
  const sessions = [
    { harness: "claude", nativeId: "4f2a9c1e-aaaa", path: "/s/1.jsonl", cwd: "/work/app", worktrees: [{ path: "/work/app-wt" }] },
    { harness: "codex", nativeId: "77b0d2aa-bbbb", path: "/s/2.jsonl", cwd: home },
    { harness: "codex", nativeId: "9c1d0e2f-cccc", path: "/s/3.jsonl", cwd: "/work/idle" },
    { harness: "grok", nativeId: "0a1b2c3d-dddd", path: "/s/4.jsonl", cwd: "/" },
  ]
  const running = { "/s/1.jsonl": { status: "active" }, "/s/2.jsonl": { status: "active" }, "/s/3.jsonl": { status: "open" }, "/s/4.jsonl": { status: "active" } }
  assert.deepEqual(outsideFolders(sessions, running, home), [
    { folder: "/work/app", why: "claude session 4f2a9c1e, outside this Mako" },
    { folder: "/work/app-wt", why: "claude session 4f2a9c1e, outside this Mako" },
  ])
  assert.deepEqual(outsideFolders(sessions, {}, home), [])
})

test("a reported create over a file that exists, with the content written, is exact", async () => {
  const w = await world({ "src/b.ts": "export const b = 1\n" })
  w.mark("turn", "T1", "t1", "start")
  w.clock.advance(500)
  const started = w.clock.now()
  w.mark("call", "T1", "c1", "start")
  w.clock.advance(100)
  w.write("src/b.ts", "export const b = 2\n")
  await w.tracker.settled()
  w.report("T1", "c1", [{ kind: "create", path: join(w.repo, "src/b.ts"), content: "export const b = 2\n" }], started)
  w.mark("call", "T1", "c1", "end")
  await w.tracker.settled()
  assert.equal(certainty(w.last().author), "exact:T1")
  await w.tracker.close()
})

test("a file the harness only saw change during a command proves timing, not authorship", async () => {
  // T1 runs a script whose body names no file. While it runs, the person saves
  // the README; the harness lists that save among the files that changed
  // during the command, with the exact hunk.
  const w = await world({ "README.md": "# App\n", "src/d.ts": "export const d = 1\n" })
  w.mark("turn", "T1", "t1", "start")
  w.clock.advance(500)
  let started = w.clock.now()
  w.mark("call", "T1", "c1", "start")
  w.clock.advance(100)
  w.write("README.md", "# App\n\nUsage: run it.\n")
  await w.tracker.settled()
  w.report("T1", "c1", [
    { kind: "command", command: "node - <<'EOF'\nconsole.log(1)\nEOF", cwd: w.repo },
    { kind: "modify", path: join(w.repo, "README.md"), patch: "@@ -1,1 +1,3 @@\n # App\n+\n+Usage: run it.\n", seen: true },
  ], started)
  w.mark("call", "T1", "c1", "end")
  await w.tracker.settled()
  assert.equal(certainty(w.last().author), "window:T1", "only T1 was running, so the window names it; nothing proves it wrote the file")
  // A command that names the file it rewrote is still named.
  w.clock.advance(5_000)
  started = w.clock.now()
  w.mark("call", "T1", "c2", "start")
  w.clock.advance(100)
  w.write("src/d.ts", "export const d = 2\n")
  await w.tracker.settled()
  w.report("T1", "c2", [
    { kind: "command", command: "sed -i '' 's/1/2/' src/d.ts", cwd: w.repo, named: [join(w.repo, "src/d.ts")] },
    { kind: "modify", path: join(w.repo, "src/d.ts"), patch: "@@ -1,1 +1,1 @@\n-export const d = 1\n+export const d = 2\n", seen: true },
  ], started)
  w.mark("call", "T1", "c2", "end")
  await w.tracker.settled()
  assert.equal(certainty(w.last().author), "named:T1")
  await w.tracker.close()
})

test("a formatter that rewrote thousands of other lines keeps another Thread's untouched lines theirs", async () => {
  const size = 6_000
  const base = Array.from({ length: size }, (_, i) => `const v${i} = "${i}"\n`).join("")
  const w = await world({ "big.ts": base })
  w.mark("turn", "T1", "t1", "start")
  w.mark("turn", "T2", "t2", "start")
  w.clock.advance(500)
  // T1 changes three lines in the middle.
  const t1Lines = [2_999, 3_000, 3_001]
  const afterT1 = base.split("\n").map((line, i) => (t1Lines.includes(i) ? `const v${i} = "edited by T1"` : line)).join("\n")
  let started = w.clock.now()
  w.mark("call", "T1", "c1", "start")
  w.clock.advance(100)
  w.write("big.ts", afterT1)
  await w.tracker.settled()
  w.report("T1", "c1", [{ kind: "modify", path: join(w.repo, "big.ts"), edits: t1Lines.map((i) => ({ old: `const v${i} = "${i}"`, new: `const v${i} = "edited by T1"` })) }], started)
  w.mark("call", "T1", "c1", "end")
  await w.tracker.settled()
  // T2 runs a formatter: single quotes on every other line, none of T1's lines.
  w.clock.advance(5_000)
  started = w.clock.now()
  w.mark("call", "T2", "c2", "start")
  w.clock.advance(100)
  const formatted = afterT1.split("\n").map((line, i) => (i % 2 === 0 && !t1Lines.includes(i) ? line.replaceAll('"', "'") : line)).join("\n")
  w.write("big.ts", formatted)
  await w.tracker.settled()
  w.report("T2", "c2", [{ kind: "command", command: "npx prettier --write big.ts", cwd: w.repo, named: [join(w.repo, "big.ts")] }], started)
  w.mark("call", "T2", "c2", "end")
  await w.tracker.settled()
  const runs = w.tracker.blame("repo", "big.ts")!
  const writer = (line: number) => runs.find((run) => line >= run.start && line < run.start + run.length)?.author
  for (const line of t1Lines) assert.equal(writer(line) && certainty(writer(line)!), "exact:T1", `line ${line + 1} is still T1's`)
  await w.tracker.close()
})

for (const dirty of [false, true])
  test(`lines a commit took and a later commit dropped, still on disk, stay their writer's (${dirty ? "file changed since" : "file clean"})`, async () => {
    // T1 adds a repeated key in three places; a commit takes them. A later
    // commit is made from content without them (staged elsewhere), and the
    // working tree keeps them: they are uncommitted again, and T1's.
    const base = Array.from({ length: 40 }, (_, i) => (i % 10 === 9 ? "    }\n" : `    "field_${i}": ${i},\n`)).join("")
    const w = await world({ "api.py": base })
    const git = (...args: string[]) => execFileSync("git", args, { cwd: w.repo, encoding: "utf8", input: args.includes("--stdin") ? base : undefined }).trim()
    const key = `    "approval_input_id": None,\n`
    const lines = base.split(/(?<=\n)/)
    const withKeys = lines.flatMap((line, i) => (i % 10 === 8 ? [line, key] : [line])).join("")
    w.mark("turn", "T1", "t1", "start")
    w.clock.advance(500)
    const started = w.clock.now()
    w.mark("call", "T1", "c1", "start")
    w.clock.advance(100)
    w.write("api.py", withKeys)
    await w.tracker.settled()
    w.report("T1", "c1", [{ kind: "write", path: join(w.repo, "api.py"), content: withKeys }], started)
    w.mark("call", "T1", "c1", "end")
    w.mark("turn", "T1", "t1", "end")
    await w.tracker.settled()
    w.clock.advance(15_000)
    w.tracker.sweep()
    const settle = async () => {
      w.clock.advance(1_000)
      w.events.changed(join(w.repo, ".git/index"))
      await w.tracker.settled()
    }
    git("commit", "-q", "-am", "keys")
    await settle()
    let onDisk = withKeys
    if (dirty) {
      onDisk = withKeys.replace(`"field_0": 0`, `"field_0": 100`)
      w.write("api.py", onDisk)
      await w.tracker.settled()
      assert.equal(w.last().author.certainty, "person")
    }
    const oid = git("hash-object", "-w", "--stdin")
    git("update-index", "--cacheinfo", `100644,${oid},api.py`)
    git("commit", "-q", "-m", "without the keys")
    await settle()
    const runs = w.tracker.blame("repo", "api.py")!
    const text = onDisk.split(/(?<=\n)/)
    const ofKey = text.flatMap((line, i) => (line === key ? [i] : []))
    assert.equal(ofKey.length, 4)
    for (const line of ofKey) {
      const author = runs.find((run) => line >= run.start && line < run.start + run.length)?.author
      assert.equal(author && certainty(author), "exact:T1", `line ${line + 1} is T1's again`)
    }
    const moved = partition(w.view, w.project, "T1").files.find((file) => file.path === "api.py")
    assert.ok(moved?.thread.kind === "text", "a move of T1 takes the file")
    assert.equal(moved.thread.text, withKeys, "with T1's keys on the new base, and not the person's line")
    await w.tracker.close()
  })

test("a Thread's last lines a commit didn't take stay its own after a rewrite, though the base had copies of them", async () => {
  // The base ends with two copies of a key. T1 rewrites the file: copies up
  // front, and its last lines, two more copies, at the end. A commit takes the
  // rewrite but not those last lines. Every copy reads alike, so the diff is
  // free to say the base's copies are the trailing ones.
  const key = `    "approval_input_id": None,\n`
  const base = `head\nold 1\nold 2\n${key}${key}tail\n`
  const rewrite = `head\nnew 1\n${key}${key}new 2\nnew 3\n${key}${key}tail\n`
  const committed = `head\nnew 1\n${key}${key}new 2\nnew 3\ntail\n`
  const w = await world({ "api.py": base })
  w.mark("turn", "T1", "t1", "start")
  w.clock.advance(500)
  const started = w.clock.now()
  w.mark("call", "T1", "c1", "start")
  w.clock.advance(100)
  w.write("api.py", rewrite)
  await w.tracker.settled()
  w.report("T1", "c1", [{ kind: "write", path: join(w.repo, "api.py"), content: rewrite }], started)
  w.mark("call", "T1", "c1", "end")
  w.mark("turn", "T1", "t1", "end")
  await w.tracker.settled()
  w.clock.advance(15_000)
  w.tracker.sweep()
  const git = (...args: string[]) => execFileSync("git", args, { cwd: w.repo, encoding: "utf8", input: args.includes("--stdin") ? committed : undefined }).trim()
  git("update-index", "--cacheinfo", `100644,${git("hash-object", "-w", "--stdin")},api.py`)
  git("commit", "-q", "-m", "most of the rewrite")
  w.clock.advance(1_000)
  w.events.changed(join(w.repo, ".git/index"))
  await w.tracker.settled()
  const runs = w.tracker.blame("repo", "api.py")!
  for (const line of [6, 7]) {
    const author = runs.find((run) => line >= run.start && line < run.start + run.length)?.author
    assert.equal(author && certainty(author), "exact:T1", `line ${line + 1}, uncommitted, is T1's`)
  }
  const moved = partition(w.view, w.project, "T1").files.find((file) => file.path === "api.py")
  assert.ok(moved?.thread.kind === "text" && moved.thread.text === rewrite, "a move of T1 takes its last lines")
  await w.tracker.close()
})

test("a new file keeps its writer's lines through a commit that leaves it out, and through the commit that takes most of it", async () => {
  // T1 creates a file Git doesn't track yet. Someone commits other work, so
  // HEAD moves without the file. Later a commit takes the file without its
  // last line.
  const created = `def first():\n    return 1\n\ndef second():\n    return 2\n`
  const committed = `def first():\n    return 1\n\ndef second():\n`
  const w = await world({ "other.ts": "export const other = 1\n" })
  w.mark("turn", "T1", "t1", "start")
  w.clock.advance(500)
  const started = w.clock.now()
  w.mark("call", "T1", "c1", "start")
  w.clock.advance(100)
  w.write("schemas.py", created)
  await w.tracker.settled()
  w.report("T1", "c1", [{ kind: "write", path: join(w.repo, "schemas.py"), content: created }], started)
  w.mark("call", "T1", "c1", "end")
  w.mark("turn", "T1", "t1", "end")
  await w.tracker.settled()
  w.clock.advance(15_000)
  w.tracker.sweep()
  const git = (...args: string[]) => execFileSync("git", args, { cwd: w.repo, encoding: "utf8", input: args.includes("--stdin") ? committed : undefined }).trim()
  const settle = async () => {
    w.clock.advance(1_000)
    w.events.changed(join(w.repo, ".git/index"))
    await w.tracker.settled()
  }
  writeFileSync(join(w.repo, "other.ts"), "export const other = 2\n")
  git("commit", "-q", "-am", "other work")
  await settle()
  const all = (label: string) => {
    const runs = w.tracker.blame("repo", "schemas.py")!
    const lines = created.split(/(?<=\n)/).length
    for (let line = 0; line < lines; line++) {
      const author = runs.find((run) => line >= run.start && line < run.start + run.length)?.author
      assert.equal(author && certainty(author), "exact:T1", `${label}: line ${line + 1} is T1's`)
    }
  }
  all("after a commit without the file")
  const whole = partition(w.view, w.project, "T1").files.find((file) => file.path === "schemas.py")
  assert.equal(whole?.move, "whole", "a move of T1 takes the new file a commit of other work left out")
  git("update-index", "--add", "--cacheinfo", `100644,${git("hash-object", "-w", "--stdin")},schemas.py`)
  git("commit", "-q", "-m", "most of schemas.py")
  await settle()
  const runs = w.tracker.blame("repo", "schemas.py")!
  const last = runs.find((run) => 4 >= run.start && 4 < run.start + run.length)
  assert.equal(last?.author && certainty(last.author), "exact:T1", "the line the commit left out is T1's")
  const moved = partition(w.view, w.project, "T1").files.find((file) => file.path === "schemas.py")
  assert.ok(moved?.thread.kind === "text" && moved.thread.text === created, "a move of T1 takes the line the commit left out")
  await w.tracker.close()
})

/**
 * Child agents' records as the catalog serves them: each child's transcript,
 * read by its harness's reader, with the time it last changed.
 */
function childRecords(harness: string, cwd: string) {
  const kids = new Map<string, { parent: string; entries: Entry[]; updatedAt: string }>()
  let listings = 0
  const source: ChildSource = {
    async children(path) {
      listings++
      const mine = [...kids].filter(([, kid]) => kid.parent === path)
      return { parent: { harness, nativeId: "parent", path }, children: mine.map(([nativeId, kid]) => ({ nativeId, path: `/records/${nativeId}.jsonl`, state: { kind: "complete" as const }, updatedAt: kid.updatedAt })) }
    },
    async open(path) {
      const nativeId = path.slice("/records/".length, -".jsonl".length)
      const kid = kids.get(nativeId)
      return kid ? { ref: { harness, nativeId, path, cwd }, entries: kid.entries } : null
    },
  }
  /** T1's child's edit, written to its record at `at`, finished by the next entry at `until`. */
  const edit = (child: string, call: string, at: number, until: number, file: string, old: string, replacement: string, name = "Edit") => {
    const kid = kids.get(child) ?? { parent: "/records/T1-parent.jsonl", entries: [], updatedAt: "" }
    const input = name === "StrReplace" ? { path: file, old_string: old, new_string: replacement } : { file_path: file, old_string: old, new_string: replacement }
    const entry: Entry = { type: "tool", id: call, name, status: "completed", input: JSON.stringify(input), output: "ok" }
    // An untimed entry, as a harness that writes no time leaves it.
    if (at) entry.at = at
    kid.entries.push(entry)
    if (until) kid.entries.push({ type: "text", id: `${call}-done`, at: until, text: "done" })
    kid.updatedAt = new Date(until || Date.now()).toISOString()
    kids.set(child, kid)
  }
  return { source, edit, listings: () => listings }
}

/** A world whose tracker reads child agents' records, the way the host wires it. */
async function followedWorld(files: Record<string, string>, harness = "claude") {
  let children: ChildCalls | undefined
  const w = await world(files, { uncertain: (sessions) => children?.uncertain(sessions) })
  const records = childRecords(harness, w.repo)
  children = new ChildCalls({
    records: records.source,
    reported: (call) => w.tracker.reported(call),
    reconcile: (calls) => w.tracker.reconcile(calls),
    hold: () => w.tracker.hold(),
    unsure: () => w.tracker.unsure(),
    now: () => w.clock.now(),
  })
  const mark = (kind: ActivityMark["kind"], thread: string, id: string, edge: "start" | "end") => {
    const at = w.clock.now()
    const fields = { kind, id, edge, at, thread, session: `${thread}-session`, checkout: w.project, cwd: w.project, record: `/records/${thread}-parent.jsonl` }
    w.tracker.activity(fields)
    children!.marked(fields)
  }
  /** Until the follower has read what it was asked to, and the tracker has journaled what that changed. */
  const read = async () => {
    do await new Promise((resolve) => setTimeout(resolve, 10))
    while (!children!.idle())
    await w.tracker.settled()
  }
  return { ...w, records, children, mark, read }
}

test("a background agent's edit while its parent is idle is the parent Thread's, exactly", async () => {
  // T1's turn ended, leaving a background agent running. It edits a file;
  // nothing in T1's live wire reports the call, only the agent's record.
  const w = await followedWorld({ "src/e.ts": "export const e = 1\n" })
  w.mark("turn", "T1", "t1", "start")
  w.mark("background", "T1", "agent-1", "start")
  w.clock.advance(500)
  w.mark("turn", "T1", "t1", "end")
  w.clock.advance(2_000)
  const at = w.clock.now()
  w.records.edit("agent-1", "toolu_1", at, at + 50, join(w.repo, "src/e.ts"), "export const e = 1", "export const e = 2")
  w.write("src/e.ts", "export const e = 2\n")
  await w.tracker.settled()
  await w.read()
  assert.equal(certainty(w.last().author), "exact:T1", `the agent's own record proves it: ${JSON.stringify(w.last().author)}`)
  const author = w.last().author
  assert.ok("author" in author && author.author.call === "agent-1/toolu_1", "the call is the child's, under the parent Session")
  w.children.close()
  await w.tracker.close()
})

test("a foreground subagent's edit during its parent's call is the subagent's call, exactly", async () => {
  // Two Threads run; T1's Task call is in flight while its subagent edits.
  const w = await followedWorld({ "src/f.ts": "export const f = 1\n" })
  w.mark("turn", "T1", "t1", "start")
  w.mark("turn", "T2", "t2", "start")
  w.mark("call", "T1", "task", "start")
  w.mark("call", "T2", "c2", "start")
  w.clock.advance(1_000)
  const at = w.clock.now()
  w.records.edit("sub-1", "toolu_2", at, at + 20, join(w.repo, "src/f.ts"), "export const f = 1", "export const f = 2")
  w.write("src/f.ts", "export const f = 2\n")
  await w.tracker.settled()
  assert.equal(w.last().author.certainty, "ambiguous", "two Threads were running")
  await w.read()
  assert.equal(certainty(w.last().author), "exact:T1")
  assert.ok(partition(w.view, w.project, "T1").files.some((file) => file.path === "src/f.ts"), "a move of T1 takes it without asking")
  w.children.close()
  await w.tracker.close()
})

test("a child's record read after its change settled still names the change by its content", async () => {
  const w = await followedWorld({ "src/g.ts": "export const g = 1\n" })
  w.mark("turn", "T1", "t1", "start")
  w.mark("background", "T1", "agent-2", "start")
  w.clock.advance(1_000)
  const at = w.clock.now()
  w.write("src/g.ts", "export const g = 2\n")
  await w.tracker.settled()
  // The record isn't written yet when the change is heard; the change settles uncertain.
  await w.read()
  w.clock.advance(15_000)
  w.tracker.sweep()
  assert.equal(certainty(w.tracker.changes(0).at(-1)!.author), "window:T1")
  w.records.edit("agent-2", "toolu_3", at, at + 30, join(w.repo, "src/g.ts"), "export const g = 1", "export const g = 2")
  w.mark("background", "T1", "agent-2", "end")
  await w.read()
  assert.equal(certainty(w.tracker.changes(0).find((entry) => entry.path === "src/g.ts")!.author), "exact:T1")
  w.children.close()
  await w.tracker.close()
})

test("a Cursor subagent's edit, whose record keeps no times, is proven by its content alone", async () => {
  const w = await followedWorld({ "src/h.ts": "export const h = 1\n" }, "cursor")
  w.mark("turn", "T1", "t1", "start")
  w.mark("turn", "T2", "t2", "start")
  w.clock.advance(1_000)
  w.records.edit("cursor-sub", "tool_1", 0, 0, join(w.repo, "src/h.ts"), "export const h = 1", "export const h = 2", "StrReplace")
  w.write("src/h.ts", "export const h = 2\n")
  await w.tracker.settled()
  await w.read()
  assert.equal(certainty(w.last().author), "exact:T1")
  w.children.close()
  await w.tracker.close()
})

test("an ignored file is kept only when a Thread's own write named it, never a tool's cache or a secret", async () => {
  // `scratch/` and `.cache/` are ignored; a tool marked `.cache/` as its own.
  const w = await world({ ".gitignore": "scratch/\n.cache/\n.env.local\ngen/\n", ".cache/CACHEDIR.TAG": "Signature: 8a477f597d28d172789f06886806bc55\n" })
  w.mark("turn", "T1", "t1", "start")
  w.clock.advance(500)
  const started = w.clock.now()
  w.mark("call", "T1", "c1", "start")
  w.clock.advance(100)
  const probe = "console.log('probe')\n"
  w.write("scratch/probe.mts", probe)
  w.write(".cache/notes.txt", "kept by the tool\n")
  w.write(".env.local", "TOKEN=x\n")
  await w.tracker.settled()
  w.report("T1", "c1", [
    { kind: "create", path: join(w.repo, "scratch/probe.mts"), content: probe },
    { kind: "create", path: join(w.repo, ".cache/notes.txt"), content: "kept by the tool\n" },
    { kind: "create", path: join(w.repo, ".env.local"), content: "TOKEN=x\n" },
  ], started)
  w.mark("call", "T1", "c1", "end")
  // A build writes its output; no write names a file of it.
  w.mark("call", "T1", "c2", "start")
  const built = w.clock.now()
  w.clock.advance(100)
  w.write("gen/bundle.js", "bundle\n")
  await w.tracker.settled()
  w.report("T1", "c2", [{ kind: "command", command: "npm run build" }], built)
  w.mark("call", "T1", "c2", "end")
  w.mark("turn", "T1", "t1", "end")
  await w.tracker.settled()
  w.clock.advance(1_000)
  await w.tracker.settled()
  const kept = w.tracker.changes(0).map((entry) => entry.path)
  assert.deepEqual(kept, ["scratch/probe.mts"], "only the scratch file T1 wrote by name is journaled")
  const author = w.tracker.blame("repo", "scratch/probe.mts")?.[0]?.author
  assert.equal(author && certainty(author), "exact:T1")
  const moved = partition(w.view, w.project, "T1").files.map((file) => file.path)
  assert.deepEqual(moved, ["scratch/probe.mts"], "a move of T1 takes it")
  await w.tracker.close()
})

test("what Git ignores is never read, by a rescan after lost events or by the live watch, until Git stops ignoring it", async () => {
  // `ref/` holds reference clones Git ignores; an overloaded fseventsd keeps losing events.
  const files = nodeFileSystem()
  const read: string[] = []
  const fs: TrackerFileSystem = { ...files, stat: (path) => (read.push(path), files.stat(path)) }
  const w = await world({ ".gitignore": "ref/\n", "src/a.ts": "export const a = 1\n" }, { fs })
  for (let index = 0; index < 200; index++) {
    mkdirSync(join(w.repo, `ref/clone-${index % 4}/src`), { recursive: true })
    writeFileSync(join(w.repo, `ref/clone-${index % 4}/src/f${index}.ts`), "x\n")
  }
  const inRef = () => read.filter((path) => path.includes("/ref/"))
  w.events.drop()
  w.write("src/a.ts", "export const a = 2\n")
  w.events.restore()
  await w.tracker.settled()
  assert.equal(w.last().path, "src/a.ts", "the rescan finds the change the watch missed")
  assert.deepEqual(inRef(), [], "the rescan never looks inside the ignored folder")
  w.write("ref/clone-0/src/new.ts", "y\n")
  await w.tracker.settled()
  assert.deepEqual(inRef(), [], "nor does a write there the watch heard")
  // Once `.gitignore` no longer names it, a file there is a file like any other.
  w.write(".gitignore", "")
  w.write("ref/clone-0/src/new.ts", "z\n")
  await w.tracker.settled()
  assert.ok(w.tracker.changes(0).some((entry) => entry.path === "ref/clone-0/src/new.ts"), "a file Git stopped ignoring is journaled")
  await w.tracker.close()
})

test("what a rescan finds after a long gap is put on a Thread only by when its file was written", async () => {
  // Seen on a person's Mac: events were lost for 14 hours, and the rescan put a hundred screenshots, there
  // for days in a folder Git ignored until a commit named them, on the one 76-second call running at its end.
  const w = await world({ ".gitignore": "shots/\n", "src/a.ts": "export const a = 1\n" })
  const image = (text: string) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00]), Buffer.from(text)])
  mkdirSync(join(w.repo, "shots"))
  writeFileSync(join(w.repo, "shots/old.png"), image("days old"))
  utimesSync(join(w.repo, "shots/old.png"), (w.clock.now() - 3 * 24 * 3_600_000) / 1000, (w.clock.now() - 3 * 24 * 3_600_000) / 1000)
  w.write("src/a.ts", "export const a = 2\n")
  await w.tracker.settled()
  w.events.drop()
  w.clock.advance(5 * 60_000)
  // Nothing runs when this one is written.
  writeFileSync(join(w.repo, "shots/new.png"), image("mid-gap"))
  stampFile(join(w.repo, "shots/new.png"), w.clock.now())
  w.clock.advance(5 * 60_000)
  w.mark("turn", "T1", "t1", "start")
  w.mark("call", "T1", "c1", "start", { turn: "t1" })
  w.clock.advance(1_000)
  w.write(".gitignore", "")
  w.write("src/b.ts", "export const b = 1\n")
  w.clock.advance(1_000)
  w.events.restore()
  await w.tracker.settled()
  const found = new Map(w.tracker.changes(0).filter((entry) => entry.observed === "rescan").map((entry) => [entry.path, entry.author]))
  assert.deepEqual(found.get("shots/old.png"), { certainty: "ambiguous", candidates: [], reason: "lost-events" }, "content older than the gap names nobody")
  assert.deepEqual(found.get("shots/new.png"), { certainty: "person", via: "no-activity" }, "nothing ran when it was written")
  assert.equal(found.get("src/b.ts")?.certainty, "window", "written while the call ran, it might be the call's")
  const divided = shares(w.view, w.project, "T1")
  assert.deepEqual(divided.thread.files, [], "worktree_status counts none of it as T1's for sure")
  assert.ok(divided.uncertain.files.includes(join(w.repo, "src/b.ts")), "the change made while it ran only might be T1's")
  assert.deepEqual(partition(w.view, w.project, "T1").files, [], "a move of T1 takes none of it unless the person brings it")
  w.mark("call", "T1", "c1", "end", { turn: "t1" })
  w.mark("turn", "T1", "t1", "end")
  await w.tracker.close()
})

test("a file a commit took before the journal read it is clean on the next start, not a change of whoever ran", async () => {
  // The person's journal held 75 committed screenshots as created after lost events, by an Apex's call: an
  // older build's HEAD check never read files it had no row for, and only another HEAD move would clear them.
  const w = await world({ "shots/a.png": "\u0089PNG\u0000 committed\n", "src/a.ts": "export const a = 1\n" })
  await w.tracker.close()
  const ref = contentRef(Buffer.from("\u0089PNG\u0000 committed\n"))
  const stale = JournalStore.open(join(w.storage, "journal.sqlite"), { device: "regression" })
  const row = stale.stats("repo").get("shots/a.png")!
  stale.saveStat("repo", "shots/a.png", { ...row, ref })
  const at = w.clock.now()
  const gap = stale.openGap("repo", at - 14 * 3_600_000, "dropped")
  stale.closeGap(gap, at)
  const seq = stale.insertEntry({
    at, changedAt: at, root: "repo", path: "shots/a.png", kind: "create", before: null, after: ref, size: 21, text: false, stored: false, observed: "rescan", gap,
    author: { certainty: "window", author: { thread: "T1", session: "T1-session", call: "c1" }, during: "call", reached: "folder" }, settled: true,
  })
  stale.saveFile({ root: "repo", path: "shots/a.png", base: null, baseSeq: seq - 1, current: ref, text: false, map: [] })
  assert.ok(shares(storedView(stale), w.project, "T1").uncertain.files.includes(join(w.repo, "shots/a.png")), "as the person's journal stood")
  stale.close()
  const reopened = await LaptopTracker.open({ fs: nodeFileSystem(), events: new FakeEventSource(), clock: w.clock, storage: w.storage, device: "regression" }, { repository: async (path) => gitRepository(runner, path) })
  // The status that reads the checkout asks for it, which reads its time away.
  await reopened.track({ id: "repo", path: w.repo, kind: "workspace" })
  await reopened.settled()
  const view: JournalView = { store: reopened.store, roots: () => reopened.rootStates().values(), author: (entry) => reopened.authorOf(entry) }
  assert.equal(reopened.rootStates().get("repo")?.files.has("shots/a.png"), false, "HEAD has it as it is: it's clean")
  const divided = shares(view, w.project, "T1")
  assert.deepEqual([divided.thread.files, divided.uncertain.files], [[], []], "worktree_status lists it nowhere")
  await reopened.close()
})

test("losses heard while a rescan waits are its own, and while they keep coming each next rescan waits longer", async () => {
  const rescans: number[] = []
  const w = await world({ "src/a.ts": "export const a = 1\n" }, { log: (message) => message === "rescan" && rescans.push(Date.now()) })
  for (let index = 0; index < 10; index++) w.events.restore()
  await w.tracker.settled()
  assert.equal(rescans.length, 1, "ten losses heard at once cost one rescan")
  // Another loss right after: the next rescan keeps its spacing instead of starting at once.
  w.events.restore()
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.equal(rescans.length, 1, "a loss right after a rescan waits")
  for (let index = 0; index < 10; index++) w.events.restore()
  await w.tracker.settled()
  assert.equal(rescans.length, 2, "the losses it waited through are its own")
  // After a quiet while a loss is rescanned at once.
  w.clock.advance(20 * 60_000)
  w.events.restore()
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.equal(rescans.length, 3)
  await w.tracker.close()
})

test("while losses keep coming, a root is rescanned at most every ten minutes, and Diagnostics says so", async () => {
  // An fseventsd that's behind says events were lost every minute or so, all day: each rescan walked and stat-ed every file.
  const rescans: number[] = []
  const w = await world({ "src/a.ts": "export const a = 1\n" }, { log: (message) => message === "rescan" && rescans.push(Date.now()) })
  for (let index = 0; index < 10; index++) {
    w.events.restore()
    await w.tracker.settled()
  }
  assert.equal(rescans.length, 10)
  w.clock.advance(2 * 60_000)
  w.events.restore()
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.equal(rescans.length, 10, "a loss two minutes after the last rescan waits")
  const reading = w.tracker.rescanReading()
  assert.deepEqual(reading.backedOff, [{ root: w.repo, everyMs: 10 * 60_000 }])
  assert.equal(reading.lastHour, 10)
  assert.equal(reading.lossesLastHour, 11)
  await w.tracker.close()
})

test("a turn's count journals what was heard and never forces or waits on a rescan for lost events", async () => {
  // On 2026-11-12 the person's host lost events in worktrees of 7,754 and 5,300 files every minute or so. Each turn's end
  // asked the journal to settle, which rescanned every such root at once with no rest between them and waited until
  // none was left: the shared journal's caller gave up after 15 s about once a minute, and the walks held the host's loop.
  const rescans: number[] = []
  const w = await world({ "src/a.ts": "export const a = 1\n" }, { log: (message) => message === "rescan" && rescans.push(Date.now()) })
  w.events.restore()
  await w.tracker.settled()
  assert.equal(rescans.length, 1)
  // Another loss right after: its rescan waits out its spacing.
  w.events.restore()
  w.clock.advance(1_000)
  w.write("src/a.ts", "export const a = 2\n")
  await w.tracker.settled({ rescans: false })
  assert.equal(rescans.length, 1, "a turn's count leaves the rescan waiting")
  assert.equal(w.last().path, "src/a.ts", "what the watch heard is journaled")
  assert.equal(w.last().observed, "event")
  // A rescan running now isn't waited for.
  w.clock.advance(20 * 60_000)
  let release: (() => void) | undefined
  const walk = nodeFileSystem().walk
  let held = false
  const slow: TrackerFileSystem = {
    ...nodeFileSystem(),
    walk: async (root, skip) => {
      if (held) await new Promise<void>((resolve) => (release = resolve))
      return walk(root, skip)
    },
  }
  const v = await world({ "src/b.ts": "export const b = 1\n" }, { fs: slow })
  await v.tracker.settled()
  held = true
  v.events.restore()
  // Wait for the rescan to reach its walk rather than guessing how long a slow runner takes to start it.
  for (const until = performance.now() + 10_000; !release && performance.now() < until; ) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.ok(release, "the rescan is walking")
  const started = performance.now()
  await v.tracker.settled({ rescans: false })
  assert.ok(performance.now() - started < 1_000, "a turn's count doesn't wait for a rescan under way")
  held = false
  release!()
  await v.tracker.settled()
  await v.tracker.close()
  await w.tracker.close()
})

test("a file back at its commit keeps no copy in the stat cache, and a root going to sleep lets go of one it kept", async () => {
  // On the person's journal 117,730 stat rows pinned contents HEAD already had, 154 MB of blobs collection never dropped.
  const HOUR = 3_600_000
  const w = await world({ "src/a.ts": "export const a = 1\n", "src/b.ts": "export const b = 1\n" }, { sleepAfterMs: HOUR })
  const row = (path: string) => w.tracker.rootStates().get("repo")!.stats.get(path)
  const stored = (path: string) => w.tracker.store.stats("repo").get(path)
  w.write("src/a.ts", "export const a = 2\n")
  await w.tracker.settled()
  assert.ok(row("src/a.ts")?.ref, "an uncommitted file's content is the stat cache's")
  w.clock.advance(1_000)
  w.write("src/a.ts", "export const a = 1\n")
  await w.tracker.settled()
  assert.equal(row("src/a.ts")?.ref, null, "back at its commit, Git keeps its content")
  assert.equal(stored("src/a.ts")?.ref, null)
  // A row an earlier build pinned to HEAD's content, as the next start reads it back.
  w.tracker.store.saveStat("repo", "src/b.ts", { ...row("src/b.ts")!, ref: contentRef(new TextEncoder().encode("export const b = 1\n")) })
  await w.tracker.close()
  const again = await w.open()
  await again.track({ id: "repo", path: w.repo, kind: "workspace" })
  await again.settled()
  assert.ok(again.store.stats("repo").get("src/b.ts")?.ref, "the pinned row came back")
  w.clock.advance(2 * HOUR)
  assert.deepEqual(await again.sleepIdle(), [w.repo])
  assert.equal(again.store.stats("repo").get("src/b.ts")?.ref, null, "a root going to sleep lets go of a copy of HEAD's content")
  // What changes next is still measured from HEAD's content.
  w.clock.advance(1_000)
  await again.track({ id: "repo", path: w.repo, kind: "workspace" })
  await again.settled()
  w.clock.advance(1_000)
  w.write("src/b.ts", "export const b = 2\n")
  await again.settled()
  const last = again.changes(0).at(-1)!
  assert.equal(last.path, "src/b.ts")
  assert.equal(last.kind, "modify", "a change to a clean file reads its before from HEAD")
  assert.deepEqual(last.lines, { added: 1, removed: 1 })
  await again.close()
})

test("a quiet root sleeps, and what changed while it slept is attributed when a turn wakes it, as after a restart", async () => {
  // On 2026-11-12 the person's tracker held 154 roots' stat caches, a million rows, most of them finished Threads'
  // worktrees. A root asleep lets its cache go and stays tracked: its wake reads what changed as a restart does.
  const HOUR = 3_600_000
  const asleep = await world({ "src/a.ts": "export const a = 1\n" }, { sleepAfterMs: HOUR })
  const roots = () => [...asleep.tracker.rootStates().values()]
  asleep.clock.advance(2 * HOUR)
  assert.deepEqual(await asleep.tracker.sleepIdle(), [asleep.repo])
  assert.ok(asleep.tracker.asleep(asleep.repo))
  assert.equal(roots()[0]!.stats.size, 0, "its stat cache went")
  assert.deepEqual(asleep.tracker.blame("repo", "src/a.ts"), [], "a clean file still reads as known")
  // The person edits it while it sleeps; nothing hears it.
  asleep.clock.advance(1_000)
  asleep.write("src/a.ts", "export const a = 2\n")
  asleep.write("src/b.ts", "export const b = 1\n")
  await asleep.tracker.settled()
  assert.equal(asleep.tracker.changes(0).length, 0)
  // A turn there wakes it.
  await asleep.tracker.track({ id: "repo", path: asleep.repo, kind: "workspace" })
  await asleep.tracker.settled()
  assert.ok(!asleep.tracker.asleep(asleep.repo))
  assert.ok(roots()[0]!.stats.size > 0, "its stat cache came back")
  const woken = new Map(asleep.tracker.changes(0).map((entry) => [entry.path, certainty(entry.author)]))
  assert.deepEqual([...woken.keys()].sort(), ["src/a.ts", "src/b.ts"], "both changes it slept through are journaled")
  await asleep.tracker.close()

  // The same, the host stopped instead of the root asleep: the answers are the same.
  const restarted = await world({ "src/a.ts": "export const a = 1\n" }, { sleepAfterMs: 1_000 * HOUR })
  restarted.clock.advance(2 * HOUR)
  await restarted.tracker.close()
  restarted.clock.advance(1_000)
  restarted.write("src/a.ts", "export const a = 2\n")
  restarted.write("src/b.ts", "export const b = 1\n")
  const reopened = await restarted.open()
  await reopened.settled()
  assert.equal(reopened.asleep(restarted.repo), true, "a start wakes no root: it reads none of their files")
  assert.equal(reopened.rootStates().get("repo")?.stats.size, 0, "nor its stat cache")
  assert.deepEqual(reopened.changes(0), [], "what changed while the host was away waits for the root to be asked for")
  await reopened.track({ id: "repo", path: restarted.repo, kind: "workspace" })
  await reopened.settled()
  assert.deepEqual(new Map(reopened.changes(0).map((entry) => [entry.path, certainty(entry.author)])), woken)
  await reopened.close()
})

test("a turn that starts on a root while it's falling asleep keeps it awake, and what changed then is found", async () => {
  // pr-review on #620: \`sleep\` closes the watch, then waits for the root's queue. A \`track\` in that wait found the
  // root awake and returned; the sleep then went ahead, and the turn's edits went unheard until the next wake.
  const HOUR = 3_600_000
  const w = await world({ "src/a.ts": "export const a = 1\n" }, { sleepAfterMs: HOUR })
  // The watch's close is where the sleep's wait begins: a turn starts there and writes, unheard.
  let closing: (() => void) | undefined
  const watch = w.events.watch.bind(w.events)
  w.events.watch = async (root, listener) => {
    const handle = await watch(root, listener)
    return {
      close: () => {
        handle.close()
        const once = closing
        closing = undefined
        once?.()
      },
    }
  }
  await w.tracker.untrack("repo")
  await w.tracker.track({ id: "repo", path: w.repo, kind: "workspace" })
  await w.tracker.settled()
  w.clock.advance(2 * HOUR)
  let tracked: Promise<void> | undefined
  closing = () => {
    tracked = w.tracker.track({ id: "repo", path: w.repo, kind: "workspace" })
    w.clock.advance(1_000)
    w.write("src/a.ts", "export const a = 2\n")
  }
  assert.deepEqual(await w.tracker.sleepIdle(), [], "it doesn't sleep")
  await tracked
  assert.ok(!w.tracker.asleep(w.repo))
  await w.tracker.settled()
  assert.deepEqual(w.tracker.changes(0).map((entry) => entry.path), ["src/a.ts"], "the write made while the watch was closed is found")
  // Its watch is open again: the next write is heard as it lands.
  w.clock.advance(1_000)
  w.write("src/b.ts", "export const b = 1\n")
  await w.tracker.settled({ rescans: false })
  assert.equal(w.last().path, "src/b.ts")
  assert.equal(w.last().observed, "event")
  await w.tracker.close()
})

test("a root a Thread works in or around never sleeps", async () => {
  const HOUR = 3_600_000
  const w = await world({ "src/a.ts": "export const a = 1\n" }, { sleepAfterMs: HOUR })
  w.clock.advance(2 * HOUR)
  w.mark("turn", "T1", "t1", "start")
  assert.deepEqual(await w.tracker.sleepIdle(), [])
  assert.ok(!w.tracker.asleep(w.repo))
  await w.tracker.close()
})

test("a root unseen longer than a root stays awake starts asleep, and a turn there wakes it", async () => {
  const HOUR = 3_600_000
  const w = await world({ "src/a.ts": "export const a = 1\n" }, { sleepAfterMs: HOUR })
  await w.tracker.close()
  w.clock.advance(2 * HOUR)
  w.write("src/a.ts", "export const a = 2\n")
  const reopened = await w.open()
  await reopened.settled()
  assert.ok(reopened.asleep(w.repo), "it starts asleep")
  assert.equal([...reopened.rootStates().values()][0]!.stats.size, 0, "with no stat cache read")
  assert.equal(reopened.changes(0).length, 0)
  await reopened.track({ id: "repo", path: w.repo, kind: "workspace" })
  await reopened.settled()
  assert.ok(!reopened.asleep(w.repo))
  assert.deepEqual(reopened.changes(0).map((entry) => entry.path), ["src/a.ts"], "what changed while the host was away is journaled on waking")
  await reopened.close()
})

test("a root asleep whose folder went is let go when it wakes or the host opens", async () => {
  const HOUR = 3_600_000
  const w = await world({ "src/a.ts": "export const a = 1\n" }, { sleepAfterMs: HOUR })
  await w.tracker.close()
  w.clock.advance(2 * HOUR)
  removeScratch(w.repo)
  const reopened = await w.open()
  await reopened.settled()
  assert.equal(reopened.rootStates().size, 0)
  assert.ok(!reopened.store.roots().some((root) => root.active))
  await reopened.close()
})

test("a watch polling because delivery went quiet is rescanned once, when it listens again", async () => {
  const heard: string[] = []
  let says: ((why: "dropped" | "polling" | "listening") => void) | undefined
  const events = watcherEvents((_root, _changed, _gone, dropped) => {
    says = dropped
    return { ready: Promise.resolve(), close() {} }
  })
  await events.watch("/checkout", { changed: () => {}, lost: (reason) => heard.push(reason), heard: () => heard.push("heard") })
  says!("polling")
  says!("listening")
  says!("dropped")
  assert.deepEqual(heard, ["muted", "heard", "dropped"])
})

test("rescans of different roots take turns, each next one resting while it's been the disk's, and `settled` cuts the rest short", async () => {
  const files = nodeFileSystem()
  const walks: { start: number; end: number }[] = []
  let walking = 0
  let most = 0
  const fs: TrackerFileSystem = {
    ...files,
    walk: async (path, skip) => {
      walking++
      most = Math.max(most, walking)
      const walk = { start: Date.now(), end: 0 }
      try {
        await new Promise((resolve) => setTimeout(resolve, 60))
        return await files.walk(path, skip)
      } finally {
        walking--
        walk.end = Date.now()
        walks.push(walk)
      }
    },
  }
  const w = await world({ "src/a.ts": "export const a = 1\n" }, { fs })
  const other = join(w.project, "other")
  mkdirSync(other)
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: other })
  await w.tracker.track({ id: "other", path: other, kind: "workspace" })
  await w.tracker.settled()
  walks.length = 0
  w.events.restore()
  for (const deadline = Date.now() + 10_000; walks.length < 2; await new Promise((resolve) => setTimeout(resolve, 20))) assert.ok(Date.now() < deadline, "both roots are rescanned")
  assert.equal(most, 1, "one root's walk at a time")
  const [first, second] = walks.sort((a, b) => a.start - b.start)
  assert.ok(second!.start - first!.end >= 15 * (first!.end - first!.start), `the second waited out a rest (${second!.start - first!.end} ms after a ${first!.end - first!.start} ms walk)`)
  walks.length = 0
  w.events.restore()
  await w.tracker.settled()
  assert.equal(walks.length, 2)
  const [settledFirst, settledSecond] = walks.sort((a, b) => a.start - b.start)
  const walked = settledFirst!.end - settledFirst!.start
  assert.ok(settledSecond!.start - settledFirst!.end < 15 * walked, `settled rescans both without resting between them (${settledSecond!.start - settledFirst!.end} ms after a ${walked} ms walk)`)
  await w.tracker.close()
})

test("a write heard as late as the watcher now delivers is dated by when it was written, and stays its call's", async () => {
  const w = await world({ "a.ts": "export const a = 1\n" }, { deliveryLagMs: () => 20_000 })
  w.mark("turn", "T1", "t1", "start")
  w.mark("call", "T1", "c1", "start", { turn: "t1" })
  w.clock.advance(500)
  const path = join(w.repo, "a.ts")
  writeFileSync(path, "export const a = 2\n")
  stampFile(path, w.clock.now())
  const written = w.clock.now()
  w.clock.advance(500)
  w.mark("call", "T1", "c1", "end", { turn: "t1" })
  w.mark("turn", "T1", "t1", "end")
  // A degraded fseventsd delivers in batches: heard 16 s after the turn ended.
  w.clock.advance(16_000)
  w.events.changed(path)
  await w.tracker.settled()
  assert.ok(Math.abs(w.last().changedAt - written) <= 1, `dated when it was written (${w.last().changedAt - written} ms off)`)
  assert.match(certainty(w.last().author), /^(exact|window):T1$/)
  await w.tracker.close()
})

test("a root idle past retention is let go though its lost events aren't rescanned yet", async () => {
  // Losses every few minutes kept a gap open on every root nearly always, so no idle root was ever let go.
  const w = await world({ "a.ts": "export const a = 1\n" })
  await w.tracker.settled()
  w.clock.advance(15 * 86_400_000)
  w.events.restore()
  await w.tracker.settled()
  w.events.restore()
  w.clock.advance(1_000)
  assert.deepEqual(await w.tracker.letGoIdle(), [w.repo])
  // An open gap reads as ending where it began.
  assert.ok(w.tracker.gaps().every((gap) => gap.to > gap.from), "its gap is closed: nothing is tracked there to lose")
  await w.tracker.close()
})

test("a deletion a commit of other work didn't take still goes with the Thread that deleted the file", async () => {
  const w = await world({ "old.ts": "export const old = 1\n", "other.ts": "export const other = 1\n" })
  w.mark("turn", "T1", "t1", "start")
  w.clock.advance(500)
  const started = w.clock.now()
  w.mark("call", "T1", "c1", "start")
  w.clock.advance(100)
  rmSync(join(w.repo, "old.ts"))
  w.events.changed(join(w.repo, "old.ts"))
  await w.tracker.settled()
  w.report("T1", "c1", [{ kind: "delete", path: join(w.repo, "old.ts") }], started)
  w.mark("call", "T1", "c1", "end")
  w.mark("turn", "T1", "t1", "end")
  await w.tracker.settled()
  w.clock.advance(15_000)
  w.tracker.sweep()
  writeFileSync(join(w.repo, "other.ts"), "export const other = 2\n")
  execFileSync("git", ["commit", "-q", "-m", "other work", "other.ts"], { cwd: w.repo })
  w.clock.advance(1_000)
  w.events.changed(join(w.repo, ".git/index"))
  await w.tracker.settled()
  const gone = partition(w.view, w.project, "T1").files.find((file) => file.path === "old.ts")
  assert.ok(gone?.move === "whole" && gone.thread.kind === "absent", `a move of T1 takes its deletion: ${JSON.stringify(gone)}`)
  await w.tracker.close()
})

test("a root idle past retention is let go, never one a Thread worked in or anyone changed lately, and a turn there tracks it again", async () => {
  const DAY = 86_400_000
  const w = await world({ "a.ts": "export const a = 1\n" })
  w.mark("turn", "T1", "t1", "start")
  w.write("a.ts", "export const a = 2\n")
  await w.tracker.settled()
  w.mark("turn", "T1", "t1", "end")
  w.clock.advance(15_000)
  w.tracker.sweep()
  w.clock.advance(13 * DAY)
  assert.deepEqual(await w.tracker.letGoIdle(), [], "changed 13 days ago")
  // A turn with no change in the project folder around it keeps it, though the last change is past retention.
  w.clock.advance(2 * DAY)
  w.mark("turn", "T2", "t2", "start")
  w.clock.advance(1_000)
  w.mark("turn", "T2", "t2", "end")
  assert.deepEqual(await w.tracker.letGoIdle(), [], "a Thread worked around it today")
  w.clock.advance(15 * DAY)
  const entries = w.tracker.changes(0).length
  assert.deepEqual(await w.tracker.letGoIdle(), [w.repo], "nobody used it for longer than retention")
  assert.equal(w.tracker.rootStates().size, 0)
  w.write("a.ts", "export const a = 3\n")
  await w.tracker.settled()
  assert.equal(w.tracker.changes(0).length, entries, "nothing is heard there any more")
  // The next turn there tracks it again, from a fresh baseline: what changed meanwhile was before tracking.
  await w.tracker.track({ id: "repo", path: w.repo, kind: "workspace" })
  await w.tracker.settled()
  w.mark("turn", "T1", "t3", "start")
  w.clock.advance(500)
  const started = w.clock.now()
  w.mark("call", "T1", "c1", "start")
  w.write("a.ts", "export const a = 4\n")
  await w.tracker.settled()
  w.report("T1", "c1", [{ kind: "modify", path: join(w.repo, "a.ts"), edits: [{ old: "export const a = 3\n", new: "export const a = 4\n" }] }], started)
  w.mark("call", "T1", "c1", "end")
  w.mark("turn", "T1", "t3", "end")
  await w.tracker.settled()
  assert.equal(certainty(w.last().author), "exact:T1", "and attributes as before")
  await w.tracker.close()
})

test("the journal opens before its roots catch up, and a turn while one catches up is still heard and named", async () => {
  const project = realpathSync(mkdtempSync(join(tmpdir(), "mako-attribution-resume-")))
  const repo = join(project, "repo")
  mkdirSync(repo)
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
  git("init", "-q", "-b", "main")
  git("config", "user.email", "test@example.com")
  git("config", "user.name", "Test")
  writeFileSync(join(repo, "a.ts"), "export const a = 1\n")
  git("add", "-A")
  git("commit", "-q", "-m", "base")
  const clock = new FakeClock(Date.now())
  const storage = mkdtempSync(join(tmpdir(), "mako-attribution-resume-journal-"))
  const options = { repository: async (path: string) => gitRepository(runner, path) }
  const first = await LaptopTracker.open({ fs: nodeFileSystem(), events: new FakeEventSource(), clock, storage, device: "regression" }, options)
  await first.track({ id: "repo", path: repo, kind: "workspace" })
  await first.close()
  // The next host looks at every file of the checkout slowly, as on one of a hundred thousand.
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  const files = nodeFileSystem()
  const slow: TrackerFileSystem = { ...files, walk: async (path, skip) => (await held, files.walk(path, skip)) }
  const events = new FakeEventSource()
  const opening = LaptopTracker.open({ fs: slow, events, clock, storage, device: "regression" }, options)
  const tracker = await Promise.race([opening, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 2_000))])
  assert.ok(tracker, "open doesn't wait for a root to catch up")
  // A turn edits the file while its root still catches up; a second track of the root waits for the resume rather than watching twice.
  const thread = { thread: "T1", session: "T1-session", checkout: project, cwd: project }
  clock.advance(1_000)
  tracker.activity({ kind: "turn", id: "t1", edge: "start", at: clock.now(), ...thread })
  const started = clock.now()
  tracker.activity({ kind: "call", id: "c1", edge: "start", at: started, ...thread })
  writeFileSync(join(repo, "a.ts"), "export const a = 2\n")
  stampFile(join(repo, "a.ts"), clock.now())
  events.changed(join(repo, "a.ts"))
  clock.advance(100)
  tracker.reported({ thread: "T1", session: "T1-session", call: "c1", status: "completed", startedAt: started, endedAt: clock.now(), checkout: project, effects: [{ kind: "modify", path: join(repo, "a.ts"), edits: [{ old: "export const a = 1\n", new: "export const a = 2\n" }] }] })
  tracker.activity({ kind: "call", id: "c1", edge: "end", at: clock.now(), ...thread })
  tracker.activity({ kind: "turn", id: "t1", edge: "end", at: clock.now(), ...thread })
  const tracked = tracker.track({ id: "repo", path: repo, kind: "workspace" })
  let settled = false
  void tracker.settled().then(() => { settled = true })
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(settled, false, "settled waits for the root to catch up")
  release()
  await tracked
  await tracker.settled()
  const changes = tracker.changes(0).filter((entry) => entry.path === "a.ts")
  assert.equal(changes.length, 1, "journaled once")
  assert.match(certainty(changes[0]!.author), /^(exact|window):T1$/, "and given to the Thread whose call made it")
  await tracker.close()
  removeScratch(project)
  removeScratch(storage)
})

test("lines there before tracking are given to the session whose record wrote them, and only those", async () => {
  // A session outside Mako (a terminal Claude Code, since imported) wrote a
  // function into the file; the person typed a note into it too. Mako starts
  // tracking afterwards: all of it is "before tracking".
  const base = "export const a = 1\n"
  const fn = "export function total(items: number[]): number {\n  return items.reduce((sum, item) => sum + item, 0)\n}\n"
  const note = "// remember to ask about rounding\n"
  const project = realpathSync(mkdtempSync(join(tmpdir(), "mako-attribution-backfill-")))
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: project })
  writeFileSync(join(project, "math.ts"), base)
  execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=T", "commit", "-q", "--allow-empty", "-m", "empty"], { cwd: project })
  execFileSync("git", ["add", "-A"], { cwd: project })
  execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=T", "commit", "-q", "-m", "base"], { cwd: project })
  writeFileSync(join(project, "math.ts"), `${base}${note}${fn}`)
  const clock = new FakeClock(Date.now())
  const tracker = await LaptopTracker.open({ fs: nodeFileSystem(), events: new FakeEventSource(), clock, storage: mkdtempSync(join(tmpdir(), "mako-backfill-journal-")), device: "regression" }, { repository: async (path) => gitRepository(runner, path) })
  await tracker.track({ id: "repo", path: project, kind: "workspace" })
  await tracker.settled()
  const writer = (line: number) => {
    const run = tracker.blame("repo", "math.ts")!.find((item) => line >= item.start && line < item.start + item.length)
    return run?.author ? certainty(run.author) : "base"
  }
  assert.equal(writer(2), "ambiguous")
  const found = await tracker.reconcile([{
    thread: "T9", session: "T9-session", call: "toolu_old", status: "completed", startedAt: clock.now() - 3_600_000, endedAt: clock.now() - 3_599_000,
    effects: [{ kind: "modify", path: join(project, "math.ts"), edits: [{ old: "export const a = 1\n", new: `export const a = 1\n${fn}` }] }],
  }])
  assert.equal(found.lines, 3)
  for (const line of [2, 3, 4]) assert.equal(writer(line), "named:T9", `line ${line + 1}, the function, is the session's`)
  assert.equal(writer(1), "ambiguous", "the person's note stays nobody's")
  assert.equal(writer(0), "base")
  // Reading the same record again changes nothing.
  assert.deepEqual(await tracker.reconcile([{ thread: "T9", session: "T9-session", call: "toolu_old", status: "completed", effects: [{ kind: "modify", path: join(project, "math.ts"), edits: [{ old: "export const a = 1\n", new: `export const a = 1\n${fn}` }] }] }]), { entries: 0, lines: 0 })
  await tracker.close()
})

test("backfill opens only sessions that worked in the checkout, their child agents too, and only again once they move", async () => {
  const fn = "export function double(value: number): number {\n  return value * 2\n}\n"
  const helper = "export const HELPER_NAME = \"written by a subagent\"\n"
  const w = await world({ "lib.ts": "export const base = 0\n" })
  w.write("lib.ts", `export const base = 0\n${fn}${helper}`)
  await w.tracker.settled()
  w.clock.advance(15_000)
  w.tracker.sweep()
  assert.deepEqual(w.last().author, { certainty: "person", via: "no-activity" }, "nothing ran in Mako: a terminal session wrote it")
  const opened: string[] = []
  const records = new Map<string, Entry[]>([
    ["/sessions/terminal.jsonl", [{ type: "tool", id: "toolu_t", at: w.clock.now() - 20_000, name: "Edit", status: "completed", input: JSON.stringify({ file_path: join(w.repo, "lib.ts"), old_string: "export const base = 0\n", new_string: `export const base = 0\n${fn}` }), output: "ok" }]],
    ["/sessions/terminal-child.jsonl", [{ type: "tool", id: "toolu_c", at: w.clock.now() - 18_000, name: "Edit", status: "completed", input: JSON.stringify({ file_path: join(w.repo, "lib.ts"), old_string: fn, new_string: `${fn}${helper}` }), output: "ok" }]],
    ["/sessions/elsewhere.jsonl", []],
    ["/sessions/unplaced.jsonl", []],
  ])
  const source: ChildSource = {
    async children(path) {
      return { parent: { harness: "claude", nativeId: "p", path }, children: path === "/sessions/terminal.jsonl" ? [{ nativeId: "agent-x", path: "/sessions/terminal-child.jsonl", state: { kind: "complete" as const } }] : [] }
    },
    async open(path) {
      opened.push(path)
      const entries = records.get(path)
      return entries ? { ref: { harness: "claude", nativeId: path, path, cwd: w.repo }, entries } : null
    },
  }
  const updatedAt = new Date(w.clock.now()).toISOString()
  const sessions = [
    { harness: "claude", nativeId: "terminal", path: "/sessions/terminal.jsonl", cwd: join(w.repo, "src"), updatedAt, threadId: "T7", sessionId: "T7-session" },
    { harness: "claude", nativeId: "elsewhere", path: "/sessions/elsewhere.jsonl", cwd: "/somewhere/else", updatedAt, threadId: "T8", sessionId: "T8-session" },
    { harness: "claude", nativeId: "unplaced", path: "/sessions/unplaced.jsonl", cwd: w.repo, updatedAt },
  ]
  const backfill = new Backfill({ sessions: () => sessions, records: source, unsure: () => w.tracker.unsureFiles(), reconcile: (calls) => w.tracker.reconcile(calls), now: () => w.clock.now() })
  const first = await backfill.run()
  assert.equal(first.sessions, 1, "only the session that worked in the checkout and has a Thread")
  assert.deepEqual(opened.sort(), ["/sessions/terminal-child.jsonl", "/sessions/terminal.jsonl"])
  assert.equal(first.lines, 4)
  const runs = w.tracker.blame("repo", "lib.ts")!
  const writer = (line: number) => certainty(runs.find((run) => line >= run.start && line < run.start + run.length)!.author!)
  for (const line of [1, 2, 3, 4]) assert.equal(writer(line), "named:T7", `line ${line + 1} is the terminal session's`)
  const moved = partition(w.view, w.project, "T7").files.find((file) => file.path === "lib.ts")
  assert.ok(moved?.thread.kind === "text" && moved.thread.text.includes(helper), "a move of its Thread takes them without asking")
  // Nothing moved since: the next pass opens nothing.
  opened.length = 0
  assert.equal((await backfill.run()).sessions, 0)
  assert.equal(opened.length, 0, "nothing is opened again")
  // The unplaced session is imported (it gets a Thread): the next pass reads it.
  Object.assign(sessions[2]!, { threadId: "T9", sessionId: "T9-session" })
  w.write("lib.ts", `export const base = 0\n${fn}${helper}// a person's note\n`)
  await w.tracker.settled()
  w.clock.advance(15_000)
  w.tracker.sweep()
  await backfill.run()
  assert.ok(opened.includes("/sessions/unplaced.jsonl"))
  await w.tracker.close()
})

test("content read back never takes a change from a Thread a call proved, nor from the person's editor", async () => {
  const w = await world({ "src/i.ts": "export const i = 1\n" })
  w.mark("turn", "T2", "t2", "start")
  w.clock.advance(500)
  const started = w.clock.now()
  w.mark("call", "T2", "c2", "start")
  w.clock.advance(100)
  w.write("src/i.ts", "export const i = 2\n")
  await w.tracker.settled()
  w.report("T2", "c2", [{ kind: "modify", path: join(w.repo, "src/i.ts"), edits: [{ old: "1", new: "2" }] }], started)
  w.mark("call", "T2", "c2", "end")
  await w.tracker.settled()
  w.clock.advance(15_000)
  w.tracker.sweep()
  assert.equal(certainty(w.last().author), "exact:T2")
  const found = await w.tracker.reconcile([{ thread: "T1", session: "T1-session", call: "other", status: "completed", effects: [{ kind: "modify", path: join(w.repo, "src/i.ts"), edits: [{ old: "export const i = 1", new: "export const i = 2" }] }] }])
  assert.deepEqual(found, { entries: 0, lines: 0 })
  assert.equal(certainty(w.last().author), "exact:T2")
  await w.tracker.close()
})

test("a call that only reads doesn't claim the person's save while it runs, nor name the file it searched", async () => {
  const w = await world({ "src/j.ts": "export const j = 1\n" })
  w.mark("turn", "T1", "t1", "start")
  w.clock.advance(500)
  let started = w.clock.now()
  w.mark("call", "T1", "c1", "start", { readOnly: true, label: "rg", named: [join(w.repo, "src/j.ts")] })
  w.clock.advance(100)
  w.write("src/j.ts", "export const j = 2\n")
  await w.tracker.settled()
  w.report("T1", "c1", [{ kind: "command", command: "rg -n 'const j' src/j.ts", cwd: w.repo, named: [join(w.repo, "src/j.ts")] }], started)
  w.mark("call", "T1", "c1", "end")
  await w.tracker.settled()
  const author = w.last().author
  assert.ok(author.certainty === "window" && author.during === "turn", `the turn was running, not a call that writes: ${JSON.stringify(author)}`)
  // The same save during a command that may write stays on the call.
  w.clock.advance(5_000)
  started = w.clock.now()
  w.mark("call", "T1", "c2", "start")
  w.clock.advance(100)
  w.write("src/j.ts", "export const j = 3\n")
  await w.tracker.settled()
  w.report("T1", "c2", [{ kind: "command", command: "npm run codegen", cwd: w.repo }], started)
  w.mark("call", "T1", "c2", "end")
  await w.tracker.settled()
  const next = w.last().author
  assert.ok(next.certainty === "window" && next.during === "call", JSON.stringify(next))
  await w.tracker.close()
})

test("a save while the agent's dev server runs, minutes into a long command, or just after a call isn't taken without asking", async () => {
  const w = await world({ "src/s.ts": "export const s = 1\n", "src/t.ts": "export const t = 1\n", "src/u.ts": "export const u = 1\n" })
  const taken = () => partition(w.view, w.project, "T1").files.map((file) => file.path).sort()
  // A dev server T1 left running after its turn: the person saves while it runs.
  w.mark("turn", "T1", "t1", "start")
  w.mark("background", "T1", "dev", "start", { label: "npm run dev", standing: true })
  w.mark("turn", "T1", "t1", "end")
  w.clock.advance(30_000)
  w.write("src/s.ts", "export const s = 2\n")
  await w.tracker.settled()
  const server = w.last().author
  assert.ok(server.certainty === "window" && server.during === "background" && server.standing, JSON.stringify(server))
  w.clock.advance(5_000)
  w.mark("background", "T1", "dev", "end")
  w.clock.advance(5_000)
  // Three minutes into a build: the person saves.
  w.mark("turn", "T1", "t2", "start")
  w.mark("call", "T1", "build", "start")
  w.clock.advance(180_000)
  w.write("src/t.ts", "export const t = 2\n")
  await w.tracker.settled()
  const long = w.last().author
  assert.ok(long.certainty === "window" && long.during === "call" && long.standing, JSON.stringify(long))
  // A second into the same kind of call, run in the file's folder, the change is the call's.
  w.clock.advance(5_000)
  w.mark("call", "T1", "build", "end")
  w.clock.advance(5_000)
  w.mark("call", "T1", "gen", "start", { cwd: join(w.repo, "src") })
  w.clock.advance(1_000)
  w.write("src/u.ts", "export const u = 2\n")
  await w.tracker.settled()
  const short = w.last().author
  assert.ok(short.certainty === "window" && short.during === "call" && !short.standing && !short.trailing && short.reached === "folder", JSON.stringify(short))
  w.mark("call", "T1", "gen", "end")
  w.mark("turn", "T1", "t2", "end")
  w.clock.advance(15_000)
  w.tracker.sweep()
  assert.deepEqual(taken(), ["src/u.ts"], "only the short call's change goes with T1 unasked; the rest wait for Bring")
  await w.tracker.close()
})

test("in a project folder of several repositories, a Thread counts for a change only through work in that repository", async () => {
  // Both Threads work from the project folder. T1 generates fixtures in `repo`;
  // T2 runs scripts in `backend`. Neither names a file.
  const w = await world({ "fixtures/a.json": "{}\n", "src/s.ts": "export const s = 1\n" })
  const backend = join(w.project, "backend")
  mkdirSync(backend)
  const git = (...args: string[]) => execFileSync("git", args, { cwd: backend, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
  git("init", "-q", "-b", "main")
  git("config", "user.email", "test@example.com")
  git("config", "user.name", "Test")
  writeFileSync(join(backend, "app.py"), "x = 1\n")
  git("add", "-A")
  git("commit", "-q", "-m", "base")
  await w.tracker.track({ id: "backend", path: backend, kind: "workspace" })
  const writeBackend = (text: string) => {
    const absolute = join(backend, "app.py")
    writeFileSync(absolute, text)
    stampFile(absolute, w.clock.now())
    w.events.changed(absolute)
  }
  w.mark("turn", "T1", "t1", "start")
  w.mark("turn", "T2", "t2", "start")
  w.clock.advance(500)
  const started = w.clock.now()
  w.mark("call", "T1", "gen", "start", { cwd: w.repo })
  w.mark("call", "T2", "py", "start", { cwd: backend })
  w.clock.advance(200)
  w.write("fixtures/a.json", "{\"a\":1}\n")
  writeBackend("x = 2\n")
  await w.tracker.settled()
  w.report("T1", "gen", [{ kind: "command", command: "npx tsx scripts/fixtures.ts", cwd: w.repo }], started)
  w.report("T2", "py", [{ kind: "command", command: "python3 - <<'EOF'\nprint(1)\nEOF", cwd: backend }], started)
  await w.tracker.settled()
  const of = (root: string, path: string) => w.tracker.blame(root, path)?.[0]?.author
  const fixture = of("repo", "fixtures/a.json")
  const app = of("backend", "app.py")
  assert.equal(fixture && certainty(fixture), "window:T1", `T2's work was all in another repository: ${JSON.stringify(fixture)}`)
  assert.equal(app && certainty(app), "window:T2", JSON.stringify(app))

  // Once T2 runs a command in `repo` too, a change there is either one's.
  w.mark("call", "T2", "py2", "start", { cwd: w.repo })
  w.clock.advance(200)
  w.write("src/s.ts", "export const s = 2\n")
  await w.tracker.settled()
  const both = of("repo", "src/s.ts")
  assert.equal(both?.certainty, "ambiguous", JSON.stringify(both))
  w.mark("call", "T1", "gen", "end")
  w.mark("call", "T2", "py", "end")
  w.mark("call", "T2", "py2", "end")
  await w.tracker.close()
})

test("a script whose text holds the lines it wrote names the change by its content, though it names no path", async () => {
  const w = await world({ "src/k.ts": "export const k = 1\n" })
  w.mark("turn", "T1", "t1", "start")
  w.mark("turn", "T2", "t2", "start")
  w.clock.advance(500)
  const started = w.clock.now()
  w.mark("call", "T1", "c1", "start")
  w.mark("call", "T2", "c2", "start")
  w.clock.advance(100)
  const added = "export function greet(name: string): string {\n  return `hello, ${name}`\n}\n"
  w.write("src/k.ts", `export const k = 1\n${added}`)
  await w.tracker.settled()
  const script = `python3 - <<'EOF'\nimport pathlib, glob\nfor p in glob.glob("src/*.ts"):\n    f = pathlib.Path(p)\n    f.write_text(f.read_text() + '''${added}''')\nEOF`
  w.report("T1", "c1", [{ kind: "command", command: script, cwd: w.repo }], started)
  w.report("T2", "c2", [{ kind: "command", command: "npm test", cwd: w.repo }], started)
  w.mark("call", "T1", "c1", "end")
  w.mark("call", "T2", "c2", "end")
  await w.tracker.settled()
  const author = w.last().author
  assert.equal(certainty(author), "named:T1", JSON.stringify(author))
  assert.ok(author.certainty === "named" && author.by === "content")
  await w.tracker.close()
})

test("command lines that only read, and ones that may write", () => {
  const reads = ["git status --short", "git log --oneline -5 && git diff HEAD~1 --stat", "rg -n foo src | head -20", "ls -la; pwd", "cat package.json | jq .scripts", "sed -n 1,40p src/a.ts", "find . -name '*.ts' -newer x", "LC_ALL=C sort file.txt | uniq -c", "git branch --show-current", "cd packages/host && rg -l attribute 2>/dev/null", "git stash list", "git stash show -p stash@{0}", "uniq -c counts.txt", "xxd image.png", "tree -L 2", "sed -n '/where/p' notes.md", "git diff --stat"]
  const writes = ["git stash", "git checkout -- src/a.ts", "sed -i '' 's/a/b/' x.ts", "echo hi > notes.md", "cat a >> b", "find . -name '*.orig' -delete", "npm test", "python3 - <<'EOF'\nprint(1)\nEOF", "rg foo | xargs sed -i 's/a/b/'", "cat $(git ls-files)", "prettier --write .", "git branch -D old", "awk '{print > \"out\"}' in", "sort -o out in", "uniq a b", "xxd a b", "tree -o out", "git diff --output=patch.diff", "git log --output=log.txt", "sed 'w out' in", "sed -n '/x/w out' in", "sed 's/a/b/w out' in"]
  for (const command of reads) assert.ok(readOnlyCommand(command), `reads: ${command}`)
  for (const command of writes) assert.ok(!readOnlyCommand(command), `may write: ${command}`)
})

test("a change inside a submodule doesn't lose the other changes heard with it", async () => {
  const w = await world({ "src/c.ts": "export const c = 1\n" }, { submodule: true })
  w.mark("turn", "T1", "t1", "start")
  w.clock.advance(500)
  // One burst: a new file in the repository and a new file inside the submodule.
  w.write("src/new.ts", "export const n = 1\n")
  w.write("vendor/library/extra.ts", "export const extra = 1\n")
  await w.tracker.settled()
  const paths = w.tracker.changes(0).map((entry) => entry.path)
  assert.ok(paths.includes("src/new.ts"), `the repository's own change is journaled: ${JSON.stringify(paths)}`)
  await w.tracker.close()
})

/*
 * A turn's own command writes, the person's save during a turn, and two
 * Threads in one checkout, as a Codex turn showed them: one command at the
 * repository's root drew a page, its stylesheet and a picture, a second took
 * a screenshot, and the turn read "3 maybe yours" though the person touched
 * nothing. The page and the stylesheet were redirect targets, which name
 * them; the picture's name was only in the heredoc's script and the
 * screenshot's in an option's value, which the parsed command leaves out.
 */
test("files a command's own text spells out are its turn's; a new file it doesn't spell stays unsure", async () => {
  const w = await world({ "README.md": "# Tides\n" })
  const make = (path: string, bytes: string | Uint8Array) => {
    const absolute = join(w.repo, path)
    writeFileSync(absolute, bytes)
    stampFile(absolute, w.clock.now())
    w.events.changed(absolute)
  }
  // As the live stream reports a call: under its turn.
  const report = (call: string, command: string, startedAt: number, named?: string[]) =>
    w.tracker.reported({ thread: "T1", session: "T1-session", turn: "t1", call, status: "completed", startedAt, endedAt: w.clock.now(), checkout: w.project, effects: [{ kind: "command", command, cwd: w.repo, ...named && { named } }] })
  const png = (tail: number[]) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...tail])
  const draw = [
    "cat > tides.html <<'EOF'\n<!doctype html>\n<link rel=stylesheet href=tides.css>\n<img src=tide.png>\nEOF",
    "cat > tides.css <<'EOF'\nbody { font: 16px serif }\nEOF",
    "python3 - <<'PY'\nimport matplotlib.pyplot as plt\nplt.plot([1, 3, 2])\nplt.savefig('tide.png', dpi=80)\nPY",
  ].join("\n")
  w.mark("turn", "T1", "t1", "start")
  w.clock.advance(800)
  const started = w.clock.now()
  w.mark("call", "T1", "c1", "start", { turn: "t1", cwd: w.repo, label: "cat > tides.html" })
  w.clock.advance(300)
  make("tides.html", "<!doctype html>\n<link rel=stylesheet href=tides.css>\n<img src=tide.png>\n")
  make("tides.css", "body { font: 16px serif }\n")
  make("tide.png", png([0, 0, 0, 13]))
  // The person, meanwhile, starts a note of their own beside them.
  make("notes.md", "ask about the harbour\n")
  await w.tracker.settled()
  w.clock.advance(200)
  report("c1", draw, started, [join(w.repo, "tides.html"), join(w.repo, "tides.css")])
  w.mark("call", "T1", "c1", "end", { turn: "t1", cwd: w.repo })
  w.clock.advance(1_500)
  const shot = w.clock.now()
  w.mark("call", "T1", "c2", "start", { turn: "t1", cwd: w.repo, label: "chrome --headless" })
  w.clock.advance(900)
  make("shot.png", png([1, 2, 3, 4]))
  await w.tracker.settled()
  report("c2", `"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless --screenshot=shot.png --window-size=800,600 "file://$PWD/tides.html"`, shot)
  w.mark("call", "T1", "c2", "end", { turn: "t1", cwd: w.repo })
  w.mark("turn", "T1", "t1", "end")
  await w.tracker.settled()
  w.clock.advance(15_000)
  w.tracker.sweep()
  const author = (path: string) => w.tracker.changes(0).filter((entry) => entry.path === path).at(-1)!.author
  // The redirect targets the parsed command names; the others only its text spells.
  for (const [path, by] of [["tides.html", "target"], ["tides.css", "target"], ["tide.png", "command"], ["shot.png", "command"]] as const) {
    const found = author(path)
    assert.ok(found.certainty === "named" && found.author.thread === "T1" && found.by === by, `${path}: ${JSON.stringify(found)}`)
  }
  const note = author("notes.md")
  assert.ok(note.certainty === "window" && note.reached === undefined, JSON.stringify(note))
  assert.equal(side(note, "T1"), "uncertain", "a new file the command didn't spell is as much a save of the person's")
  const turn = turnChanges(w.view, "T1", "t1")
  assert.deepEqual([turn.own.files, turn.maybe.files], [4, 1], "the line: four files the turn's, one not sure whose")
  await w.tracker.close()
})

test("the person's save during a turn stays unsure: a file that was there, or a new one while no call runs", async () => {
  const w = await world({ "config.txt": "retries = 2\n" })
  w.mark("turn", "T1", "t1", "start")
  w.clock.advance(500)
  w.mark("call", "T1", "c1", "start", { turn: "t1", cwd: w.repo, label: "npm test" })
  w.clock.advance(1_000)
  // The person saves a file they had open while the agent's command runs at the root.
  w.write("config.txt", "retries = 3\n")
  await w.tracker.settled()
  const saved = w.last().author
  assert.ok(saved.certainty === "window" && saved.during === "call" && saved.reached === undefined, JSON.stringify(saved))
  assert.equal(side(saved, "T1"), "uncertain", "changing a file that was there is a save as much as a command's write")
  w.mark("call", "T1", "c1", "end", { turn: "t1", cwd: w.repo })
  // Between calls, while the model writes its next one, the person makes a new note.
  w.clock.advance(5_000)
  w.write("notes.md", "call the harbour\n")
  await w.tracker.settled()
  const note = w.last().author
  assert.ok(note.certainty === "window" && note.during === "turn", JSON.stringify(note))
  assert.equal(side(note, "T1"), "uncertain", "no call ran to make it")
  w.mark("turn", "T1", "t1", "end")
  w.clock.advance(15_000)
  w.tracker.sweep()
  const turn = turnChanges(w.view, "T1", "t1")
  assert.deepEqual([turn.own.files, turn.maybe.files], [0, 2])
  await w.tracker.close()
})

test("two Threads in one checkout: a file made while both work there is neither's for sure", async () => {
  const w = await world({ "src/a.ts": "export const a = 1\n" })
  const inRepo = { cwd: w.repo, checkout: w.repo }
  w.mark("turn", "T1", "t1", "start", inRepo)
  w.mark("turn", "T2", "t2", "start", inRepo)
  w.clock.advance(500)
  w.mark("call", "T1", "c1", "start", { turn: "t1", ...inRepo })
  w.clock.advance(400)
  w.write("out.json", "{\"made\": true}\n")
  await w.tracker.settled()
  const author = w.last().author
  assert.ok(author.certainty === "ambiguous" && author.reason === "several-threads", JSON.stringify(author))
  assert.deepEqual([side(author, "T1"), side(author, "T2")], ["uncertain", "uncertain"])
  w.mark("call", "T1", "c1", "end", { turn: "t1", ...inRepo })
  w.mark("turn", "T2", "t2", "end", inRepo)
  // A third Thread works from the project folder above the repository, with no work in it yet: timing gives T1 the file, but not for sure.
  w.clock.advance(5_000)
  w.mark("turn", "T3", "t3", "start")
  w.clock.advance(1_000)
  w.mark("call", "T1", "c2", "start", { turn: "t1", ...inRepo })
  w.clock.advance(400)
  w.write("out2.json", "{}\n")
  await w.tracker.settled()
  const shared = w.last().author
  assert.ok(shared.certainty === "window" && shared.reached === undefined, JSON.stringify(shared))
  assert.equal(side(shared, "T1"), "uncertain", "another Thread works where the file is")
  w.mark("call", "T1", "c2", "end", { turn: "t1", ...inRepo })
  await w.tracker.close()
})

/*
 * A turn that writes a script and then runs it, as agents most often make
 * files: `python3 draw.py` draws `tide.png`, named only inside `draw.py`, so
 * the turn read "not sure whose" for its own picture. What a command runs
 * (the script, a package script, a Makefile's rules) is read as it was when
 * the command started, and names files as the command's own text does.
 *
 * The file system stamps a file's status change with the real clock, so
 * these worlds run their scripted clock a minute ahead of it: every file
 * written before a command started reads as written before it.
 */
const AHEAD_MS = 60_000
const png = (tail: number[]) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...tail])

async function scripted(files: Record<string, string>) {
  const w = await world(files)
  w.clock.advance(AHEAD_MS)
  const inRepo = { cwd: w.repo, checkout: w.repo }
  /** A file written now, at an absolute path or one in the repository. */
  const make = (path: string, content: string | Uint8Array) => {
    const absolute = path.startsWith("/") ? path : join(w.repo, path)
    mkdirSync(join(absolute, ".."), { recursive: true })
    writeFileSync(absolute, content)
    stampFile(absolute, w.clock.now())
    w.events.changed(absolute)
  }
  /** One call of `thread`'s turn: it starts, `act` writes as it runs, then its effects are reported and it ends. */
  const call = async (thread: string, id: string, effects: ReportedEffect[], act: () => void) => {
    const turn = `${thread}-turn`
    w.mark("call", thread, id, "start", { turn, ...inRepo })
    const started = w.clock.now()
    w.clock.advance(300)
    act()
    await w.tracker.settled()
    w.clock.advance(200)
    w.tracker.reported({ thread, session: `${thread}-session`, turn, call: id, status: "completed", startedAt: started, endedAt: w.clock.now(), checkout: w.repo, effects })
    w.mark("call", thread, id, "end", { turn, ...inRepo })
    await w.tracker.settled()
    w.clock.advance(1_000)
  }
  const wrote = (thread: string, id: string, path: string, content: string) => call(thread, id, [{ kind: "create", path: join(w.repo, path), content }], () => make(path, content))
  const ran = (thread: string, id: string, command: string, act: () => void, cwd = w.repo) => call(thread, id, [{ kind: "command", command, cwd }], act)
  const turn = (thread: string, edge: "start" | "end") => w.mark("turn", thread, `${thread}-turn`, edge, inRepo)
  const author = (path: string) => w.tracker.changes(0).filter((entry) => entry.path === path).at(-1)!.author
  const byCommand = (path: string, thread = "T1") => {
    const found = author(path)
    assert.ok(found.certainty === "named" && found.author.thread === thread && found.by === "command", `${path}: ${JSON.stringify(found)}`)
  }
  const finish = () => {
    w.clock.advance(15_000)
    w.tracker.sweep()
  }
  return { ...w, make, wrote, ran, turn, author, byCommand, finish }
}

const DRAW = 'import matplotlib.pyplot as plt\nplt.plot([1, 3, 2])\nplt.savefig("tide.png", dpi=80)\nwith open("results/summary.txt", "w") as f:\n    f.write("high 3\\n")\n'

test("a script the turn wrote and ran names the files its text spells; a file it doesn't spell stays unsure", async () => {
  const w = await scripted({ "README.md": "# Tides\n" })
  w.turn("T1", "start")
  w.clock.advance(500)
  await w.wrote("T1", "c1", "draw.py", DRAW)
  await w.ran("T1", "c2", "python3 draw.py", () => {
    w.make("tide.png", png([0, 0, 0, 13]))
    w.make("results/summary.txt", "high 3\n")
    // The person, meanwhile, starts a note of their own beside them.
    w.make("notes.md", "ask about the harbour\n")
  })
  w.turn("T1", "end")
  w.finish()
  w.byCommand("tide.png")
  w.byCommand("results/summary.txt")
  const note = w.author("notes.md")
  assert.ok(note.certainty === "window" && note.reached === undefined, JSON.stringify(note))
  assert.equal(side(note, "T1"), "uncertain", "a new file the script doesn't spell is as much a save of the person's")
  const turn = turnChanges(w.view, "T1", "T1-turn")
  assert.deepEqual([turn.own.files, turn.maybe.files], [3, 1], "the line: the script and the two files it drew, and the note not sure whose")
  await w.tracker.close()
})

test("the person's saves of a file the script names, before and after the command ran it, stay theirs", async () => {
  const w = await scripted({ "README.md": "# Tides\n" })
  // Before the turn: the person's own picture.
  w.make("tide.png", png([9, 9, 9, 9]))
  await w.tracker.settled()
  assert.deepEqual(w.author("tide.png"), { certainty: "person", via: "no-activity" })
  w.clock.advance(2_000)
  w.turn("T1", "start")
  w.clock.advance(500)
  await w.wrote("T1", "c1", "draw.py", DRAW)
  // Between the calls, while the model writes its next one, the person saves it again.
  w.make("tide.png", png([8, 8, 8, 8]))
  await w.tracker.settled()
  const between = w.author("tide.png")
  assert.equal(side(between, "T1"), "uncertain", `no call ran to make it: ${JSON.stringify(between)}`)
  w.clock.advance(1_000)
  await w.ran("T1", "c2", "python3 draw.py", () => w.make("tide.png", png([0, 0, 0, 13])))
  w.byCommand("tide.png")
  w.turn("T1", "end")
  // After the turn, the person draws over it.
  w.clock.advance(5_000)
  w.make("tide.png", png([7, 7, 7, 7]))
  await w.tracker.settled()
  assert.deepEqual(w.author("tide.png"), { certainty: "person", via: "no-activity" })
  w.finish()
  await w.tracker.close()
})

test("npm run resolves the package's script and the script file it runs, which the turn didn't write", async () => {
  const pkg = JSON.stringify({ name: "tides", scripts: { pregen: "mkdir -p public", gen: "node scripts/gen.mjs", postgen: "touch public/stamp.txt" } }, null, 2)
  const gen = 'import { writeFileSync } from "node:fs"\nwriteFileSync("public/feed.json", JSON.stringify({ high: 3 }))\n'
  const plot = 'from pathlib import Path\nhere = Path(__file__).parent\n(here / "charts/tide.svg").write_text("<svg/>")\n'
  const w = await scripted({ "package.json": pkg, "scripts/gen.mjs": gen, "tools/plot.py": plot })
  w.turn("T1", "start")
  w.clock.advance(500)
  await w.ran("T1", "c1", "npm run gen", () => {
    w.make("public/feed.json", '{"high":3}')
    w.make("public/stamp.txt", "")
  })
  // Named by the script the package script runs, and by the package script itself.
  w.byCommand("public/feed.json")
  w.byCommand("public/stamp.txt")
  // A script in the repository, its output named from the script's own folder.
  await w.ran("T1", "c2", "python3 tools/plot.py", () => w.make("tools/charts/tide.svg", "<svg/>"))
  w.byCommand("tools/charts/tide.svg")
  w.turn("T1", "end")
  w.finish()
  await w.tracker.close()
})

test("make follows the goal's rules and the scripts their recipes run", async () => {
  const makefile = "OUT = site\n\n.PHONY: docs clean\n\ndocs: docs/index.html\n\tcp docs/index.html $(OUT)/index.html\n\tcp docs/index.html site/latest.html\n\ndocs/index.html: tools/build_docs.py\n\t@python3 tools/build_docs.py\n\nclean:\n\trm -f stale.html\n"
  const builder = 'open("docs/index.html", "w").write("<h1>Tides</h1>")\nopen("docs/search.json", "w").write("[]")\n'
  const w = await scripted({ Makefile: makefile, "tools/build_docs.py": builder })
  w.turn("T1", "start")
  w.clock.advance(500)
  await w.ran("T1", "c1", "make docs", () => {
    w.make("docs/index.html", "<h1>Tides</h1>\n")
    w.make("docs/search.json", "[]")
    w.make("site/latest.html", "<h1>Tides</h1>\n")
    w.make("site/index.html", "<h1>Tides</h1>\n")
    w.make("stale.html", "old\n")
  })
  // Named by a recipe, and by the script a prerequisite's recipe runs.
  w.byCommand("site/latest.html")
  w.byCommand("docs/search.json")
  // Built from a variable, and named only by a rule the goal doesn't reach.
  for (const path of ["site/index.html", "stale.html"]) assert.equal(side(w.author(path), "T1"), "uncertain", `${path}: ${JSON.stringify(w.author(path))}`)
  w.turn("T1", "end")
  w.finish()
  await w.tracker.close()
})

test("a script edited before the command runs as edited; one edited while it runs names nothing", async () => {
  const w = await scripted({ "README.md": "# Tides\n" })
  w.turn("T1", "start")
  w.clock.advance(500)
  await w.wrote("T1", "c1", "draw.py", DRAW)
  // The person changes what the script draws before the agent runs it.
  w.make("draw.py", DRAW.replace("tide.png", "harbour.png"))
  await w.tracker.settled()
  w.clock.advance(1_000)
  await w.ran("T1", "c2", "python3 draw.py", () => w.make("harbour.png", png([1, 1, 1, 1])))
  w.byCommand("harbour.png")
  // Run again, the person edits it while it runs: what ran can't be known, so its text names nothing.
  await w.ran("T1", "c3", "python3 draw.py", () => {
    w.make("draw.py", DRAW.replace("tide.png", "wind.png"))
    w.make("wind.png", png([2, 2, 2, 2]))
  })
  const wind = w.author("wind.png")
  assert.ok(wind.certainty === "window", JSON.stringify(wind))
  assert.equal(side(wind, "T1"), "uncertain")
  w.turn("T1", "end")
  w.finish()
  await w.tracker.close()
})

test("two Threads in one checkout: a script names its own Thread's files, and a file both Threads' scripts name is neither's for sure", async () => {
  const w = await scripted({ "README.md": "# Tides\n", "render.mjs": 'import { writeFileSync } from "node:fs"\nwriteFileSync("tide.png", "")\nwriteFileSync("render.log", "ok")\n' })
  w.turn("T1", "start")
  w.turn("T2", "start")
  w.clock.advance(500)
  await w.wrote("T1", "c1", "draw.py", DRAW)
  // T2's long test run is running the whole time T1's script draws.
  w.mark("call", "T2", "d1", "start", { turn: "T2-turn", cwd: w.repo, checkout: w.repo })
  const testing = w.clock.now()
  w.clock.advance(200)
  await w.ran("T1", "c2", "python3 draw.py", () => {
    w.make("results/summary.txt", "high 3\n")
    w.make("out.json", "{}\n")
  })
  w.tracker.reported({ thread: "T2", session: "T2-session", turn: "T2-turn", call: "d1", status: "completed", startedAt: testing, endedAt: w.clock.now(), checkout: w.repo, effects: [{ kind: "command", command: "npm test", cwd: w.repo }] })
  w.mark("call", "T2", "d1", "end", { turn: "T2-turn", cwd: w.repo, checkout: w.repo })
  await w.tracker.settled()
  w.byCommand("results/summary.txt")
  const neither = w.author("out.json")
  assert.ok(neither.certainty === "ambiguous" && neither.reason === "several-threads", JSON.stringify(neither))
  // Both Threads run a script that draws tide.png at once.
  w.mark("call", "T2", "d2", "start", { turn: "T2-turn", cwd: w.repo, checkout: w.repo })
  const rendering = w.clock.now()
  w.clock.advance(100)
  await w.ran("T1", "c3", "python3 draw.py", () => w.make("tide.png", png([3, 3, 3, 3])))
  w.tracker.reported({ thread: "T2", session: "T2-session", turn: "T2-turn", call: "d2", status: "completed", startedAt: rendering, endedAt: w.clock.now(), checkout: w.repo, effects: [{ kind: "command", command: "node render.mjs", cwd: w.repo }] })
  w.mark("call", "T2", "d2", "end", { turn: "T2-turn", cwd: w.repo, checkout: w.repo })
  await w.tracker.settled()
  const both = w.author("tide.png")
  assert.ok(both.certainty === "ambiguous" && both.reason === "several-threads", JSON.stringify(both))
  assert.deepEqual([side(both, "T1"), side(both, "T2")], ["uncertain", "uncertain"])
  w.turn("T1", "end")
  w.turn("T2", "end")
  w.finish()
  await w.tracker.close()
})

/*
 * As a Codex turn ran it in a packaged build: one code cell wrote draw.py
 * and ran it within 90 ms, and the run's start was heard after its
 * pictures were written. A start is heard up to `LEAD_MS` late, so a script
 * written in those moments counts only as the session's own call's write.
 */
test("a script written just before the run counts when the session's own call wrote it, and a chmod in the same command moves no content", async () => {
  const w = await scripted({ "README.md": "# Tides\n" })
  const at = (id: string, edge: "start" | "end") => w.mark("call", "T1", id, edge, { turn: "T1-turn", cwd: w.repo, checkout: w.repo })
  const report = (id: string, started: number, effects: ReportedEffect[]) =>
    w.tracker.reported({ thread: "T1", session: "T1-session", turn: "T1-turn", call: id, status: "completed", startedAt: started, endedAt: w.clock.now(), checkout: w.repo, effects })
  w.turn("T1", "start")
  w.clock.advance(500)
  at("c1", "start")
  let started = w.clock.now()
  w.clock.advance(10)
  w.make("draw.py", DRAW)
  await w.tracker.settled()
  w.clock.advance(10)
  report("c1", started, [{ kind: "create", path: join(w.repo, "draw.py"), content: DRAW }])
  at("c1", "end")
  w.clock.advance(30)
  // The run started before its start was heard: its picture lands before that.
  w.make("tide.png", png([5, 5, 5, 5]))
  w.clock.advance(30)
  at("c2", "start")
  started = w.clock.now()
  await w.tracker.settled()
  w.clock.advance(20)
  report("c2", started, [{ kind: "command", command: "python3 draw.py", cwd: w.repo }])
  at("c2", "end")
  await w.tracker.settled()
  w.byCommand("tide.png")
  // The person saves the script in those moments instead: nothing says which version ran.
  w.clock.advance(5_000)
  w.make("draw.py", DRAW.replace("tide.png", "wind.png"))
  w.clock.advance(40)
  at("c3", "start")
  started = w.clock.now()
  w.clock.advance(20)
  w.make("wind.png", png([6, 6, 6, 6]))
  await w.tracker.settled()
  report("c3", started, [{ kind: "command", command: "python3 draw.py", cwd: w.repo }])
  at("c3", "end")
  await w.tracker.settled()
  assert.equal(w.author("wind.png").certainty, "window", JSON.stringify(w.author("wind.png")))
  // A shell script made executable in the command that runs it.
  w.clock.advance(5_000)
  await w.wrote("T1", "c4", "gen.sh", "#!/bin/sh\necho 'high 3' > results/high.txt\n")
  await w.ran("T1", "c5", "chmod +x gen.sh && ./gen.sh", () => {
    chmodSync(join(w.repo, "gen.sh"), 0o755)
    w.events.changed(join(w.repo, "gen.sh"))
    w.make("results/high.txt", "high 3\n")
  })
  w.byCommand("results/high.txt")
  w.turn("T1", "end")
  w.finish()
  await w.tracker.close()
})

test("a script that builds its files' names, or globs them, names none of them", async () => {
  const dynamic = 'import matplotlib.pyplot as plt\nfor name in ["tide", "wind"]:\n    plt.savefig(f"{name}.png")\nimport glob, os\nfor old in glob.glob("charts/*.svg"):\n    os.utime(old)\n'
  const w = await scripted({ "README.md": "# Tides\n", "charts/a.svg": "<svg/>\n" })
  w.turn("T1", "start")
  w.clock.advance(500)
  await w.wrote("T1", "c1", "plot.py", dynamic)
  await w.ran("T1", "c2", "python3 plot.py", () => {
    w.make("tide.png", png([4, 4, 4, 4]))
    w.make("charts/a.svg", "<svg>2</svg>\n")
  })
  for (const path of ["tide.png", "charts/a.svg"]) {
    const found = w.author(path)
    assert.ok(found.certainty === "window", `${path}: ${JSON.stringify(found)}`)
  }
  assert.equal(side(w.author("tide.png"), "T1"), "uncertain")
  w.turn("T1", "end")
  w.finish()
  await w.tracker.close()
})

test("a script too large to be one the turn wrote names nothing", async () => {
  const w = await scripted({ "README.md": "# Tides\n" })
  const big = `${"# a long generated table\n".repeat(SCRIPT_LIMIT / 24)}open("tide.txt", "w").write("3")\n`
  w.turn("T1", "start")
  w.clock.advance(500)
  await w.wrote("T1", "c1", "big.py", big)
  await w.ran("T1", "c2", "python3 big.py", () => w.make("tide.txt", "3"))
  assert.equal(w.author("tide.txt").certainty, "window", JSON.stringify(w.author("tide.txt")))
  w.turn("T1", "end")
  w.finish()
  await w.tracker.close()
})

test("what a command ran: a package script found up the tree, the scripts it leads to as far as three runs, Make's goal, and a program's first line", async () => {
  const files = new Map(Object.entries({
    "/p/package.json": JSON.stringify({ scripts: { pregen: "echo pre", gen: "bash tools/gen.sh", postgen: "echo post" } }),
    "/p/tools/gen.sh": "#!/bin/sh\nbash tools/more.sh\n",
    "/p/tools/more.sh": "python3 tools/draw.py\n",
    "/p/tools/draw.py": "savefig('tide.png')\n",
    "/p/run.sh": "#!/usr/bin/env bash\nnode deep.mjs\n",
    "/p/deep.mjs": "writeFileSync('deep.txt', '')\n",
    "/p/notes": "not a script\n",
    "/p/Makefile": "all: tide\n\ntide:\n\t@python3 tools/draw.py\n\nclean:\n\trm -f tide.png\n",
  }))
  const read = async (path: string) => files.get(path) ?? null
  const texts = (found: Awaited<ReturnType<typeof ranTexts>>) => found.map((item) => [item.text.split("\n")[0], item.folders])
  assert.deepEqual(texts(await ranTexts("cd sub && npm run gen", "/p", read)), [
    ["echo pre", ["/p"]],
    ["bash tools/gen.sh", ["/p"]],
    ["echo post", ["/p"]],
    ["#!/bin/sh", ["/p/tools", "/p"]],
    ["python3 tools/draw.py", ["/p/tools", "/p"]],
  ], "npm's pre and post scripts, then the shell scripts the script leads to, and no further than three runs")
  assert.deepEqual(texts(await ranTexts("pnpm gen", "/p", read)).map(([text]) => text), ["bash tools/gen.sh", "#!/bin/sh", "python3 tools/draw.py"], "pnpm runs no pre or post script")
  assert.deepEqual(texts(await ranTexts("./run.sh && ./notes", "/p", read)), [["#!/usr/bin/env bash", ["/p"]], ["writeFileSync('deep.txt', '')", ["/p"]]], "a program by its path is a script by its first line")
  assert.deepEqual(texts(await ranTexts("make", "/p", read)), [["all: tide", ["/p"]], ["savefig('tide.png')", ["/p/tools", "/p"]]], "Make's first goal and the rules it reaches, not the others")
  assert.deepEqual(await ranTexts("npm run gen", "/p/sub", async (path) => (path === "/p/sub/package.json" ? undefined : read(path))), [], "a package.json that can't be read as it was stops the search")
})

test("a script outside the checkout counts only as it was when the command started: one moved into place while it runs names nothing", async () => {
  const clock = new FakeClock(1_800_000_000_000)
  const events = new FakeEventSource()
  const fs = new FakeFileSystem(clock, events)
  const tracker = await LaptopTracker.open({ fs, events, clock, storage: mkdtempSync(join(tmpdir(), "mako-attribution-scripts-")), device: "scripts" }, {})
  fs.write("/w/README.md", "# Tides\n")
  await tracker.track({ id: "w", path: "/w", kind: "attached" })
  const draw = (target: string) => `import matplotlib.pyplot as plt\nplt.savefig("/w/${target}")\n`
  const run = async (id: string, act: () => void) => {
    tracker.activity({ kind: "call", id, edge: "start", at: clock.now(), thread: "T1", session: "T1-session", turn: "t1", cwd: "/w", checkout: "/w" })
    const started = clock.now()
    clock.advance(300)
    act()
    await tracker.settled()
    clock.advance(200)
    tracker.reported({ thread: "T1", session: "T1-session", turn: "t1", call: id, status: "completed", startedAt: started, endedAt: clock.now(), checkout: "/w", effects: [{ kind: "command", command: "python3 /tmp/draw.py", cwd: "/w" }] })
    tracker.activity({ kind: "call", id, edge: "end", at: clock.now(), thread: "T1", session: "T1-session", turn: "t1", cwd: "/w", checkout: "/w" })
    await tracker.settled()
    clock.advance(1_000)
  }
  const author = (path: string) => tracker.changes(0).filter((entry) => entry.path === path).at(-1)!.author
  tracker.activity({ kind: "turn", id: "t1", edge: "start", at: clock.now(), thread: "T1", session: "T1-session", cwd: "/w", checkout: "/w" })
  clock.advance(500)
  fs.write("/tmp/draw.py", draw("tide.png"))
  fs.write("/tmp/draft.py", draw("wind.png"))
  clock.advance(1_000)
  await run("c1", () => fs.write("/w/tide.png", "png 1"))
  const tide = author("tide.png")
  assert.ok(tide.certainty === "named" && tide.by === "command", JSON.stringify(tide))
  // The draft is moved over the script while it runs: its text is old, but it was put there after the command began.
  await run("c2", () => {
    fs.rename("/tmp/draft.py", "/tmp/draw.py")
    fs.write("/w/wind.png", "png 2")
  })
  const wind = author("wind.png")
  assert.ok(wind.certainty === "window", JSON.stringify(wind))
  await tracker.close()
})

test("an attribution backlog yields to I/O and takes evidence arriving during its pass", async () => {
  const clock = new FakeClock(), events = new FakeEventSource(), fs = new FakeFileSystem(clock, events)
  const storage = mkdtempSync(join(tmpdir(), "mako-attribution-backlog-"))
  const tracker = await LaptopTracker.open({ fs, events, clock, storage, device: "backlog" })
  const release = tracker.hold()
  let timer: ReturnType<typeof setInterval> | undefined
  try {
    fs.write("/w/base", "base\n")
    await tracker.track({ id: "root", path: "/w", kind: "workspace" })
    for (let i = 0; i < 1500; i++) tracker.reported({
      thread: "old", session: "old", call: `old-${i}`, status: "completed",
      startedAt: clock.now() - 5000, endedAt: clock.now() - 4000, effects: [],
    })
    clock.advance(100)
    for (let i = 0; i < 800; i++) fs.write(`/w/file-${i}.txt`, `change ${i}\n`)
    await tracker.settled()
    const changedAt = clock.now()
    clock.advance(20_000)
    let ticks = 0
    timer = setInterval(() => { ticks++; tracker.sweep() }, 1)
    tracker.reported({ thread: "writer", session: "writer", call: "first", status: "completed", startedAt: changedAt, endedAt: changedAt, effects: [] })
    await new Promise<void>((resolve) => setImmediate(resolve))
    tracker.reported({ thread: "writer", session: "writer", call: "late", status: "completed", startedAt: changedAt, endedAt: changedAt,
      effects: [{ kind: "write", path: "/w/file-0.txt", content: "change 0\n" }] })
    release()
    await tracker.settled()
    assert.ok(ticks > 1, `timers ran ${ticks} times while the backlog was attributed`)
    const entry = tracker.changes(0).find((entry) => entry.path === "file-0.txt")!
    assert.ok(entry)
    const author = tracker.authorOf(entry.seq)
    assert.ok(author?.certainty === "exact" && author.author.thread === "writer", JSON.stringify(author))
  } finally {
    clearInterval(timer)
    release()
    await tracker.close()
    removeScratch(storage)
  }
})

test("cached attribution spans follow late marks, exact bounds and pruning", () => {
  const evidence = new Evidence()
  const fields = { session: "session", thread: "thread" }
  const turn = evidence.mark({ ...fields, kind: "turn", id: "turn", edge: "start", at: 100 })
  const interval = evidence.mark({ ...fields, kind: "call", id: "call", edge: "start", at: 110 })
  assert.deepEqual(evidence.span(turn), { start: 100, end: null })
  assert.deepEqual(evidence.span(interval), { start: 110, end: null })
  const report = { ...fields, call: "call", status: "running" as const, effects: [] }
  evidence.report(report)
  assert.deepEqual(evidence.callSpan(report), { start: 110, end: null })
  evidence.mark({ ...fields, kind: "call", id: "call", edge: "end", at: 150 })
  assert.deepEqual(evidence.callSpan(report), { start: 110, end: 150 })
  evidence.report({ ...report, status: "completed", exact: { start: 120, end: 140 } })
  assert.deepEqual(evidence.span(interval), { start: 120, end: 150, exact: true })
  assert.deepEqual(evidence.span(turn), { start: 100, end: null, exact: true })
  evidence.prune(10_000)
  assert.deepEqual(evidence.span(turn), { start: 100, end: null })
})

/**
 * The longest the event loop went without a turn while `work` ran, in
 * milliseconds of this thread's own CPU time, wall time when that's less: a
 * busy machine running something else meanwhile, or the collector's helper
 * threads, aren't our slice.
 */
async function longestSlice(work: () => Promise<void>): Promise<number> {
  const cpu = () => {
    const used = process.threadCpuUsage()
    return (used.user + used.system) / 1000
  }
  let last = performance.now(), lastCpu = cpu(), longest = 0, running = true
  const measure = () => {
    const now = performance.now(), nowCpu = cpu()
    longest = Math.max(longest, Math.min(now - last, nowCpu - lastCpu))
    last = now
    lastCpu = nowCpu
  }
  const tick = () => {
    measure()
    if (running) setImmediate(tick)
  }
  setImmediate(tick)
  try {
    await work()
  } finally {
    running = false
    measure()
  }
  return longest
}

/** A full collection, so what the test's setup left behind isn't collected inside a slice it measures. */
const collect: () => void = (() => {
  setFlagsFromString("--expose-gc")
  return runInNewContext("gc")
})()

/** What `calibrate` takes on the Mac the slice budget was set on. */
const CALIBRATION_MS = 12
/**
 * A fixed piece of work like attribution's (strings, maps, small objects),
 * in milliseconds: the best of several runs, so the budget scales with the
 * machine the test runs on.
 */
function calibrate(): number {
  let best = Infinity
  for (let run = 0; run < 7; run++) {
    const begun = performance.now()
    const spans = new Map<string, { start: number; end: number }>()
    let length = 0
    for (let i = 0; i < 60_000; i++) {
      const key = `s${i % 20}\u0000c${i}`
      spans.set(key, { start: i, end: i + 1 })
      length += JSON.stringify(spans.get(key)).length
    }
    assert.ok(length > 0)
    best = Math.min(best, performance.now() - begun)
  }
  return best
}

/** A file system answering on the event loop's next turn, as the disk does, rather than all at once as memory can. */
function onTheLoop(fs: FakeFileSystem): TrackerFileSystem {
  const later = <T>(value: Promise<T>) => value.then((found) => new Promise<T>((resolve) => setImmediate(() => resolve(found))))
  return { stat: (path) => later(fs.stat(path)), read: (path) => later(fs.read(path)), walk: (root, skip) => later(fs.walk(root, skip)) }
}

test("no attribution slice blocks the event loop long on a 1,500-change backlog against 6,000 records", async () => {
  const clock = new FakeClock(), events = new FakeEventSource(), fs = new FakeFileSystem(clock, events)
  const storage = mkdtempSync(join(tmpdir(), "mako-attribution-slice-"))
  const tracker = await LaptopTracker.open({ fs: onTheLoop(fs), events, clock, storage, device: "slice" })
  const release = tracker.hold()
  // 50 ms on the Mac the budget was set on, up to four times that on a slower one: a stall of seconds fails anywhere.
  const scale = () => Math.min(4, Math.max(1, calibrate() / CALIBRATION_MS))
  const before = scale()
  const sessions = 20
  try {
    fs.write("/w/base", "base\n")
    await tracker.track({ id: "root", path: "/w", kind: "workspace" })
    const start = clock.now()
    for (let s = 0; s < sessions; s++)
      tracker.activity({ kind: "turn", id: `turn-${s}`, edge: "start", at: start, thread: `t${s}`, session: `s${s}`, checkout: "/w", cwd: "/w" })
    for (let i = 0; i < 6000 - sessions; i++) {
      const at = start + 10 + i
      tracker.reported({
        thread: `t${i % sessions}`, session: `s${i % sessions}`, turn: `turn-${i % sessions}`, call: `c${i}`, status: "completed", startedAt: at, endedAt: at + 1,
        exact: { start: at, end: at + 1 }, checkout: "/w", effects: [{ kind: "command", command: `npm test -- pkg-${i % 50}/spec.ts`, cwd: "/w" }],
      })
    }
    // What each command ran is read once its report comes: the setup's own reads, done before anything is measured.
    await tracker.settled()
    clock.advance(10_000)
    // The watcher hears a burst in a few batches; the writes themselves are the test's own work.
    for (let i = 0; i < 1500; i++) fs.write(`/w/pkg-${i % 50}/file-${i}.txt`, `change ${i}\n`)
    collect()
    const backlog = await longestSlice(() => tracker.settled())
    const changedAt = clock.now()
    clock.advance(1000)
    collect()
    const evidence = await longestSlice(async () => {
      for (let i = 0; i < 50; i++) {
        tracker.reported({ thread: "t0", session: "s0", turn: "turn-0", call: `late-${i}`, status: "completed", startedAt: changedAt, endedAt: changedAt + 1,
          exact: { start: changedAt, end: changedAt + 1 }, effects: i === 49 ? [{ kind: "write", path: "/w/pkg-0/file-0.txt", content: "change 0\n" }] : [] })
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
      await tracker.settled()
    })
    const entry = tracker.changes(0).find((item) => item.path === "pkg-0/file-0.txt")
    assert.ok(entry)
    const author = tracker.authorOf(entry.seq)
    assert.ok(author?.certainty === "exact" && author.author.thread === "t0", JSON.stringify(author))
    // Once nothing can reach them, the whole backlog settles.
    clock.advance(60_000)
    release()
    const last = tracker.changes(0, 5000).at(-1)!.seq
    collect()
    const settling = await longestSlice(async () => {
      tracker.sweep()
      // Changes settle in seq order: the last one settles last.
      for (let turns = 0; !tracker.store.entry(last)?.settled && turns < 100_000; turns++) await new Promise<void>((resolve) => setImmediate(resolve))
    })
    assert.equal(tracker.store.entries(0, 5000).filter((item) => !item.settled).length, 0)
    const budget = 50 * Math.min(before, scale())
    console.log(`longest slice: journaling ${backlog.toFixed(1)} ms, attributing again ${evidence.toFixed(1)} ms, settling ${settling.toFixed(1)} ms; budget ${budget.toFixed(1)} ms`)
    assert.ok(backlog < budget, `journaling the backlog blocked the event loop for ${backlog.toFixed(1)} ms, over ${budget.toFixed(1)}`)
    assert.ok(evidence < budget, `attributing the backlog again blocked the event loop for ${evidence.toFixed(1)} ms, over ${budget.toFixed(1)}`)
    assert.ok(settling < budget, `settling the backlog blocked the event loop for ${settling.toFixed(1)} ms, over ${budget.toFixed(1)}`)
  } finally {
    release()
    await tracker.close()
    removeScratch(storage)
  }
})

test("build output and copies of it never reach attribution, though Git doesn't ignore them", async () => {
  // A Fin's worktree holds a copy of an old build beside the new one. Its
  // `.gitignore` names `dist`, never `dist-old`: hundreds of files the
  // watcher hears and a rescan finds, none of them anyone's work.
  const w = await world({ "src/a.ts": "export const a = 1\n", ".gitignore": "dist\n" })
  const output = ["dist-old/index.js", "packages/host/dist-old/index.js", "build.bak/app.js", "dist (2)/index.js", "node_modules copy/p/index.js", ".turbo/cache/x.log", "pkg/__pycache__/m.pyc", "dist_2/index.js"]
  w.mark("turn", "T1", "t1", "start")
  for (const path of output) w.write(path, "built\n")
  w.write("src/dist-old.ts", "export const old = 1\n")
  w.write("src/a.ts", "export const a = 2\n")
  await w.tracker.settled()
  const journaled = () => new Set(w.tracker.changes(0).map((entry) => entry.path))
  assert.deepEqual([...journaled()].sort(), ["src/a.ts", "src/dist-old.ts"])
  // Nor does a rescan after lost events walk into them.
  w.events.drop()
  for (const path of output) w.write(path, "built again\n")
  w.events.restore()
  await w.tracker.settled()
  assert.deepEqual([...journaled()].sort(), ["src/a.ts", "src/dist-old.ts"])
  assert.ok(output.every((path) => untrackable(path, false)))
  assert.ok(!untrackable("dist-old/index.js", true), "a file Git tracks is tracked wherever it is")
  assert.ok(["src/dist-old.ts", "distance/a.ts", "build-tools/run.ts", "outline/a.md"].every((path) => !untrackable(path, false)))
  await w.tracker.close()
})

test("a mark for a different path leaves a named writer alone, but a competing call can still share the file", () => {
  const evidence = new Evidence()
  const change = { path: "/w/src/a", kind: "modify" as const, changedAt: 1000, root: "/w" }
  const mark = (session: string, path: string) => evidence.mark({
    session, thread: session, id: "edit", kind: "call", edge: "start", at: 950, checkout: "/w", named: [path],
  })
  mark("one", change.path)
  const author = attribute(change, evidence)
  assert.equal(author.certainty, "named")
  evidence.takeReaches()
  mark("two", "/w/src/b")
  const other = evidence.takeReaches()
  assert.ok(!other.some((reach) => reaches(reach, change, author)))
  assert.ok(other.some((reach) => reaches(reach, change, null)))
  mark("two", "/w/src")
  assert.ok(evidence.takeReaches().some((reach) => reaches(reach, change, author)))
  assert.equal(attribute(change, evidence).certainty, "ambiguous")
})

test("a report on another path leaves a named writer alone until the call changes its target", () => {
  const evidence = new Evidence()
  const change = { path: "/w/a", kind: "modify" as const, changedAt: 1000 }
  evidence.mark({ session: "one", thread: "one", kind: "call", id: "first", edge: "start", at: 900, named: [change.path] })
  const author = attribute(change, evidence)
  assert.equal(author.certainty, "named")
  evidence.takeReaches()
  const report = (effect: ReportedEffect) => {
    evidence.report({ session: "two", thread: "two", call: "second", startedAt: 950, status: "running", effects: [effect] })
    return evidence.takeReaches()
  }
  const other = report({ kind: "modify", path: "/w/b" })
  assert.ok(!other.some((reach) => reaches(reach, change, author)))
  assert.ok(other.some((reach) => reaches(reach, change, null)))
  assert.ok(report({ kind: "modify", path: change.path }).some((reach) => reaches(reach, change, author)))
  assert.equal(attribute(change, evidence).certainty, "ambiguous")
  assert.ok(report({ kind: "modify", path: "/w/b" }).some((reach) => reaches(reach, change, author)))
  assert.deepEqual(attribute(change, evidence), author)
  assert.ok(report({ kind: "command", command: "python3 generate.py" }).some((reach) => reaches(reach, change, author)))
})

test("a proven write still sees a second writer and both sides of a competing rename", () => {
  const evidence = new Evidence()
  const change = { path: "/w/b", from: "/w/a", kind: "rename" as const, changedAt: 1000 }
  const report = (session: string, effect: ReportedEffect) =>
    evidence.report({ session, thread: session, call: "move", startedAt: 950, status: "completed", effects: [effect] })
  const move = { kind: "rename" as const, from: "/w/a", to: "/w/b" }
  evidence.report({ session: "one", thread: "one", call: "move", startedAt: 950, status: "running", effects: [move] })
  assert.equal(attribute(change, evidence).certainty, "ambiguous")
  report("one", move)
  const author = attribute(change, evidence)
  assert.equal(author.certainty, "exact")
  evidence.takeReaches()
  report("two", { kind: "modify", path: "/w/c" })
  assert.ok(!evidence.takeReaches().some((reach) => reaches(reach, change, author)))
  report("two", { kind: "rename", from: "/w/a", to: "/w/c" })
  assert.ok(evidence.takeReaches().some((reach) => reaches(reach, change, author)))
  report("two", move)
  assert.ok(evidence.takeReaches().some((reach) => reaches(reach, change, author)))
  assert.equal(attribute(change, evidence).certainty, "ambiguous")
})

test("a late mark can time a reported write even when the mark names another file", () => {
  const evidence = new Evidence()
  const change = { path: "/w/a", kind: "modify" as const, changedAt: 1000, after: "written" }
  evidence.mark({ session: "one", thread: "one", kind: "call", id: "first", edge: "start", at: 900, named: [change.path] })
  evidence.report({ session: "two", thread: "two", call: "second", status: "completed", effects: [{ kind: "write", path: change.path, content: "written" }] })
  const author = attribute(change, evidence)
  assert.equal(author.certainty, "named")
  evidence.takeReaches()
  evidence.mark({ session: "two", thread: "two", kind: "call", id: "second", edge: "start", at: 950, named: ["/w/b"] })
  assert.ok(evidence.takeReaches().some((reach) => reaches(reach, change, author)))
  assert.equal(attribute(change, evidence).certainty, "exact")
})

test("attributing again only what new evidence reaches gives every change the author attributing all of them would", () => {
  // Random sessions mark turns, calls and background work, report effects
  // (exact bounds, detached work, refusals), run scripts and Mako writes;
  // after each, the changes its reach takes in are attributed again, as the
  // tracker does. Every change must then stand where a full pass puts it,
  // and where one puts it that reads every span afresh, so no cached span
  // is stale either.
  let seed = 7
  const random = () => ((seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31) / 2 ** 31)
  const pick = <T,>(items: readonly T[]) => items[Math.floor(random() * items.length)]!
  const paths = ["/w/a.ts", "/w/src/b.ts", "/w/src/c.ts", "/w/lib/d.ts", "/v/e.ts"]
  for (let trial = 0; trial < 150; trial++) {
    const evidence = new Evidence()
    const fresh = new Evidence(undefined, { cached: false })
    const both = (act: (each: Evidence) => void) => [evidence, fresh].forEach(act)
    const sessions = ["s0", "s1", "s2"]
    const changes: { change: Parameters<typeof attribute>[0]; author: Attribution }[] = []
    const open: { session: string; kind: "turn" | "call" | "background"; id: string }[] = []
    const writes: [ReturnType<Evidence["makoStart"]>, ReturnType<Evidence["makoStart"]>][] = []
    let now = 1_000_000
    let ids = 0
    const proved = (item: (typeof changes)[number]) => {
      const author = item.author
      if (author.certainty === "exact") both((each) => each.proved(author.author, item.change.path, item.change.changedAt))
    }
    for (let step = 0; step < 60; step++) {
      now += Math.floor(random() * 4_000)
      const session = pick(sessions)
      const thread = `t-${session}`
      const roll = random()
      if (roll < 0.25) {
        const path = pick(paths)
        const change: (typeof changes)[number]["change"] = { path, kind: "modify", changedAt: now - Math.floor(random() * 3_000), root: path.startsWith("/w") ? "/w" : "/v", before: "a\n", after: `a\n${step}\n` }
        if (random() < 0.15) change.heard = now
        if (random() < 0.1) change.lost = { from: now - 20_000, to: now }
        const item = { change, author: attribute(change, evidence) }
        changes.push(item)
        proved(item)
      } else if (roll < 0.5) {
        const ending = open.length && random() < 0.5 ? open.splice(Math.floor(random() * open.length), 1)[0]! : undefined
        const kind = ending?.kind ?? pick(["turn", "call", "call", "background"] as const)
        const id = ending?.id ?? `${kind}-${ids++}`
        const at = now - Math.floor(random() * 2_000)
        const named = random() < 0.4 ? [pick(paths)] : undefined
        const mark: ActivityMark = { kind, id, edge: ending ? "end" : "start", at, thread, session: ending?.session ?? session, turn: kind === "turn" ? undefined : "turn-x", checkout: "/w", cwd: pick(["/w", "/w/src", "/v"]), named, ...(random() < 0.1 && { readOnly: true as const }) }
        both((each) => each.mark(mark))
        if (!ending) open.push({ session, kind, id })
      } else if (roll < 0.8) {
        const call = random() < 0.5 && ids ? `call-${Math.floor(random() * ids)}` : `call-${ids++}`
        const start = now - Math.floor(random() * 6_000)
        const end = start + Math.floor(random() * 3_000)
        const target = pick(paths)
        const choices: ReportedEffect[][] = [
          [],
          [{ kind: "write", path: target, content: `a\n${Math.floor(random() * 60)}\n` }],
          [{ kind: "modify", path: target }],
          [{ kind: "command", command: `node gen.js ${target}`, cwd: "/w" }],
          [{ kind: "read", path: target }],
        ]
        const effects = pick(choices)
        const exact = random() < 0.5 ? { start, end, ...(random() < 0.1 && { detached: true as const }) } : undefined
        const report: ReportedCall = { thread, session, call, status: pick(["completed", "completed", "running", "refused"] as const), startedAt: start, ...(random() < 0.8 && { endedAt: end }), ...(exact && { exact }), checkout: "/w", effects }
        both((each) => each.report(report))
        if (random() < 0.2) {
          const ran = [{ text: `writeFileSync("${pick(paths)}")`, folders: ["/w"] }]
          both((each) => each.ran(session, call, ran))
        }
      } else if (roll < 0.9) {
        const write: MakoWrite = { kind: pick(["git", "editor"] as const), operation: "git stash pop", paths: [pick(["/w", "/w/src", "/v"])] }
        const at = now - Math.floor(random() * 1_000)
        writes.push([evidence.makoStart(write, at), fresh.makoStart(write, at)])
      } else if (writes.length) {
        const [own, other] = writes.splice(Math.floor(random() * writes.length), 1)[0]!
        evidence.makoEnd(own, now)
        fresh.makoEnd(other, now)
      }
      // A pass, rounds until no reach is left, as the tracker runs it.
      fresh.takeReaches()
      for (let reach = evidence.takeReaches(); reach.length; reach = evidence.takeReaches())
        for (const item of changes) {
          if (!reach.some((each) => reaches(each, item.change, item.author))) continue
          item.author = attribute(item.change, evidence)
          proved(item)
        }
      for (const [index, item] of changes.entries()) {
        const full = attribute(item.change, fresh)
        assert.deepEqual(attribute(item.change, evidence), full, `trial ${trial}, step ${step}: a cached span for change ${index} on ${item.change.path} is stale`)
        assert.deepEqual(item.author, full, `trial ${trial}, step ${step}: change ${index} on ${item.change.path} at ${item.change.changedAt} is stale`)
      }
    }
  }
})

test("counting a long renamed file chain yields between bounded indexed reads", async () => {
  const folder = mkdtempSync(join(tmpdir(), "mako-turn-chain-"))
  const store = JournalStore.open(join(folder, "journal.sqlite"), { device: "turn-chain" })
  try {
    const started = 1_800_000_000_000
    store.saveRoot({ id: "root", path: "/work", kind: "workspace", repository: false, head: null, seenAt: started, trackedAt: started, active: true })
    const refs = ["first\n", "second\n"].map((text) => {
      const bytes = Buffer.from(text)
      const ref = contentRef(bytes)
      store.putBlob(ref, bytes, started)
      return ref
    })
    const own: Attribution = { certainty: "exact", author: { thread: "T", session: "S", turn: "turn" }, effect: "modify" }
    const other: Attribution = { certainty: "exact", author: { thread: "other", session: "other", turn: "other" }, effect: "modify" }
    let path = "a.txt"
    const append = (index: number) => {
      const from = index > 0 && index % 31 === 0 ? path : undefined
      if (from) path = path === "a.txt" ? "b.txt" : path === "b.txt" ? "c.txt" : "a.txt"
      return store.insertEntry({ at: started + index, changedAt: started + index, root: "root", path, ...(from && { from }), kind: from ? "rename" : "modify",
        before: refs[index % 2]!, after: refs[(index + 1) % 2]!, text: true, added: 1, removed: 1, stored: true, observed: "event", author: from || index % 7 ? own : other, settled: true })
    }
    store.transaction(() => {
      for (let index = 0; index < 2_048; index++) append(index)
      store.saveActivity({ kind: "turn", id: "turn", session: "S", thread: "T", turn: "turn", checkout: "/work", named: [], start: started, end: started + 2_048 })
    })
    const view = storedView(store)
    const withoutMaps = (entries: ReturnType<typeof turnChain>) => entries.map(({ map: _map, ...entry }) => entry)
    for (const group of fileGroups(store.entriesOfTurn("T", "turn")).values())
      assert.deepEqual(withoutMaps(atOnce(readingTurnChain(view, group))), withoutMaps(turnChain(view, group)), "paged rename merge matches the original whole-chain read in all metadata and order")
    const expected = turnChanges(view, "T", "turn", "settled", 0)
    const reader = new JournalReader(store.path)
    try {
      assert.deepEqual({ ...await reader.countTurn("T", "turn", "settled"), at: 0 }, expected, "the read worker preserves the full 2,048-entry renamed-chain count")
    } finally { await reader.close() }
    const pages: number[] = []
    const readPage = store.chainPage.bind(store)
    store.chainPage = (...args) => {
      const page = readPage(...args)
      pages.push(page.length)
      return page
    }
    store.chain = () => { throw new Error("the count must not read a whole file chain between yields") }
    const steps = countingTurn(view, "T", "turn", "settled", 0)
    assert.equal(steps.next().done, false)
    append(2_048)
    assert.deepEqual(atOnce(steps), expected, "the original through bound, renamed paths, other writers and final line counts are unchanged")
    assert.ok(pages.length > 3, "each path's long chain is paged")
    assert.ok(Math.max(...pages) <= 256, "no native query returns more than one bounded page")
    const first = countingTurn(view, "T", "turn", "settled", 0)
    const second = countingTurn(view, "T", "turn", "settled", 0)
    assert.equal(first.next().done, false)
    assert.equal(second.next().done, false)
    assert.deepEqual(atOnce(first), atOnce(second), "concurrent counts share no live SQLite iterator")
    const stopping = inSlices(countingTurn(view, "T", "turn", "settled", 0), 0, () => store.closed)
    await new Promise((resolve) => setImmediate(resolve))
    store.close()
    await assert.rejects(stopping, StepsStopped, "closing between slices cancels before another SQL read")
  } finally {
    if (!store.closed) store.close()
    removeScratch(folder)
  }
})

for (const timing of ["early", "late"]) test(`unproven writes stay in the checkout when the report is ${timing}`, async (t) => {
  const w = await world({ gone: "old\n", mixed: "base\n", failed: "initial\n", kept: "start\n" })
  t.after(async () => {
    await w.tracker.close()
    removeScratch(w.project)
    removeScratch(w.storage)
  })
  const path = (name: string) => join(w.repo, name)
  w.mark("turn", "T1", "t1", "start")
  w.clock.advance(500)
  const startedAt = w.clock.now()
  w.mark("call", "T1", "partial", "start", { turn: "t1", named: [path("gone"), path("failed"), path("kept")] })
  w.mark("call", "T1", "write", "start", { turn: "t1", named: [path("mixed")] })
  w.clock.advance(100)
  const common = "A distinctive line that the failed call and the human edit have in common.\n"
  const partial: ReportedCall = {
    thread: "T1", session: "T1-session", turn: "t1", call: "partial", status: "failed", startedAt, endedAt: w.clock.now(),
    effects: [
      { kind: "delete", path: path("gone") },
      { kind: "write", path: path("failed"), content: common + "wanted\n" },
      { kind: "write", path: path("kept"), content: "agent\n" },
    ],
  }
  const report = () => {
    w.tracker.reported(partial)
    w.report("T1", "write", [{ kind: "write", path: path("mixed"), content: "agent\n" }], startedAt)
  }
  if (timing === "early") report()
  rmSync(path("gone"))
  w.events.changed(path("gone"))
  w.write("failed", common + "human\n")
  w.write("kept", "agent\n")
  w.write("mixed", "agent\n")
  w.write("mixed", "agent\nhuman\n")
  await w.tracker.settled()
  if (timing === "late") report()
  for (const call of ["partial", "write"]) w.mark("call", "T1", call, "end")
  w.mark("turn", "T1", "t1", "end")
  await w.tracker.settled()
  const check = (view: JournalView) => {
    const plan = partition(view, w.project, "T1")
    assert.deepEqual(plan.files.map(file => file.path), ["kept"])
    assert.deepEqual([...new Set(plan.uncertain.map(item => item.path))].sort(), ["failed", "gone", "mixed"])
    const turn = turnChanges(view, "T1", "t1")
    assert.deepEqual([turn.own.files, turn.maybe.files], [1, 3])
  }
  check(w.view)
  w.clock.advance(15_000)
  w.tracker.sweep()
  await w.tracker.close()
  const reopened = await w.open()
  try {
    await reopened.track({ id: "repo", path: w.repo, kind: "workspace" })
    await reopened.settled()
    check(storedView(reopened.store))
    assert.deepEqual(await reopened.reconcile([partial]), { entries: 0, lines: 0 })
    check(storedView(reopened.store))
  } finally {
    await reopened.close()
  }
})

test("unproven deletes need matching hook hashes and editor saves outrank competing reports", () => {
  const evidence = new Evidence()
  const path = "/work/old"
  const before = contentRef(Buffer.from("old body"))
  const change = { path, kind: "delete", changedAt: 20, refs: { before, after: null } } as const
  const report: ReportedCall = {
    thread: "T1", session: "S1", call: "c1", status: "failed", startedAt: 10, endedAt: 20,
    effects: [{ kind: "delete", path }],
    exact: { start: 10, end: 20, files: [{ path, before, after: before }] },
  }
  evidence.report(report)
  assert.equal(certainty(attribute(change, evidence)), "ambiguous")
  const proven = { ...report, exact: { start: 10, end: 20, files: [{ path, before, after: null }] } }
  evidence.report(proven)
  assert.equal(certainty(attribute(change, evidence)), "exact:T1")
  evidence.report({ ...proven, thread: "T2", session: "S2" })
  assert.equal(certainty(attribute(change, evidence)), "ambiguous")
  evidence.makoStart({ kind: "editor", paths: [path], operation: "remove" }, 20)
  assert.deepEqual(attribute(change, evidence), { certainty: "person", via: "editor" })
})

test("duplicate bodies need unique file identities to pair renames", async (t) => {
  const clock = new FakeClock()
  const events = new FakeEventSource()
  const fs = new FakeFileSystem(clock, events)
  const storage = mkdtempSync(join(tmpdir(), "mako-attribution-renames-"))
  const tracker = await LaptopTracker.open({ fs, events, clock, storage, device: "renames" })
  t.after(async () => {
    await tracker.close()
    removeScratch(storage)
  })
  fs.write("/w/base", "base\n")
  await tracker.track({ id: "repo", path: "/w", kind: "workspace" })
  for (const name of ["one", "two", "three", "four"]) fs.write(`/w/${name}`, "same\n")
  fs.write("/w/edit", "first\nsecond\nthird\n")
  fs.write("/w/reused", "old contents\n")
  await tracker.settled()
  clock.advance(500)
  fs.rename("/w/one", "/w/first")
  fs.rename("/w/two", "/w/second")
  // Copies have different file IDs. There is no way to choose between their two sources.
  fs.write("/w/fourth", "same\n")
  fs.write("/w/third", "same\n")
  fs.remove("/w/three")
  fs.remove("/w/four")
  fs.rename("/w/edit", "/w/edited")
  fs.write("/w/edited", "first\nsecond\nchanged\n")
  // A file ID that reappears with unrelated contents could have been reused.
  fs.rename("/w/reused", "/w/unrelated")
  fs.write("/w/unrelated", "new contents\n")
  await tracker.settled()
  const moves = tracker.changes(0).filter(entry => entry.kind === "rename")
  assert.deepEqual(moves.map(entry => [entry.from, entry.path]).sort(), [["edit", "edited"], ["one", "first"], ["two", "second"]])
})

test("a failed call cannot own a nearby save by timing and a reported write cannot own a deletion", () => {
  const evidence = new Evidence()
  const call = { session: "S1", thread: "T1", checkout: "/w", call: "c1", startedAt: 100 }
  const path = "/w/src/a"
  evidence.mark({ kind: "call", id: call.call, session: call.session, thread: call.thread, checkout: call.checkout, edge: "start", at: 100 })
  evidence.report({ ...call, status: "failed", effects: [{ kind: "write", path, content: "wanted" }] })
  const nearby = attribute({ kind: "modify", root: "/w", path: "/w/src/b", after: "person", changedAt: 100 }, evidence)
  assert.equal(side(nearby, call.thread), "uncertain")
  evidence.report({ ...call, status: "completed", effects: [{ kind: "write", path, content: "wanted" }] })
  const deleted = attribute({ kind: "delete", path, after: null, changedAt: 100 }, evidence)
  assert.equal(side(deleted, call.thread), "uncertain")
})

test("missing folders share one cache walk and keep deletions in observation order", async (t) => {
  const clock = new FakeClock()
  const events = new FakeEventSource()
  // Deliver only the folder notifications and explicit leaves below.
  const fs = new FakeFileSystem(clock, new FakeEventSource())
  const storage = mkdtempSync(join(tmpdir(), "mako-missing-folders-"))
  const tracker = await LaptopTracker.open({ fs, events, clock, storage, device: "folders" }, {})
  t.after(async () => {
    await tracker.close()
    removeScratch(storage)
  })
  const paths = ["a/first", "a/sub/one", "a/sub/two", "ab/other", "A/other", "middle"]
  for (const path of paths) fs.write(`/w/${path}`, path)
  await tracker.track({ id: "w", path: "/w", kind: "attached" })
  const stats = tracker.rootStates().get("w")!.stats
  const walks = t.mock.method(stats, "keys")
  for (const path of paths) fs.remove(`/w/${path}`)
  for (const path of ["a\\sub", "middle", "a", "a/sub/one", "absent"]) events.changed(`/w/${path}`)
  await tracker.settled()
  const changes = tracker.changes(0)
  assert.deepEqual(changes.map((change) => change.path), ["a/sub/one", "a/sub/two", "middle", "a/first"])
  assert.ok(changes.every((change) => change.author.certainty === "person"))
  assert.equal(walks.mock.callCount(), 1)
})
