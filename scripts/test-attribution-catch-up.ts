import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { Git } from "@mako/git"
import { FakeClock, FakeEventSource } from "@mako/protocol/attribution-conformance"
import { gitRepository, nodeFileSystem } from "@mako/host/attribution/ports"
import { LaptopTracker } from "@mako/host/attribution/tracker"
import { removeScratch } from "./lib/remove-scratch.mjs"

/*
 * Lost events are caught up on by a rescan: a look at every file of the checkout, which reads only the changed ones.
 * Real files in a scratch repository and a scripted clock.
 */

const runner = new Git()

async function world(over: { walking?: () => Promise<void> } = {}) {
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
  const events = new FakeEventSource()
  const said: string[] = []
  const disk = nodeFileSystem()
  const tracker = await LaptopTracker.open(
    { fs: { ...disk, walk: async (path, skip) => (await over.walking?.(), disk.walk(path, skip)) }, events, clock, storage: join(base, "journal"), device: "catch-up" },
    { repository: async (path) => gitRepository(runner, path), log: (message) => said.push(message) },
  )
  await tracker.track({ id: "repo", path: repo, kind: "workspace" })
  const write = (path: string, text: string, how: "heard" | "lost" = "heard") => {
    writeFileSync(join(repo, path), text)
    if (how === "heard") events.changed(join(repo, path))
  }
  const until = async (what: string, holds: () => boolean) => {
    for (let waited = 0; !holds(); waited += 5) {
      assert.ok(waited < 10_000, what)
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
  }
  const count = (message: string) => said.filter((each) => each === message).length
  const close = async () => {
    await tracker.close()
    await removeScratch(base)
  }
  return { repo, git, clock, events, tracker, write, until, count, close }
}

test("events lost are found by looking at the checkout, and name nobody for certain", async () => {
  const w = await world()
  const before = w.tracker.changes(0).length
  w.write("b.ts", "export const b = 2\n", "lost")
  w.write("new.ts", "export const fresh = 1\n", "lost")
  rmSync(join(w.repo, "c.ts"))
  w.clock.advance(500)
  w.events.restore()
  await w.tracker.settled()
  const found = w.tracker.changes(0).slice(before)
  assert.deepEqual(found.map(({ path, kind }) => [path, kind]).sort(), [["b.ts", "modify"], ["c.ts", "delete"], ["new.ts", "create"]])
  assert.ok(found.every((change) => change.observed === "rescan" && change.author.certainty !== "exact"))
  assert.equal(w.count("rescan"), 1)
  await w.close()
})

test("a commit made while events were lost becomes the base", async () => {
  const w = await world()
  w.write("b.ts", "export const b = 3\n", "lost")
  w.git("add", "-A")
  w.git("commit", "-q", "-m", "while deaf")
  w.events.restore()
  await w.tracker.settled()
  assert.equal(w.tracker.rootStates().get("repo")?.files.size, 0, "everything is committed")
  await w.close()
})

test("events lost while the checkout is looked at are caught up on after it", async () => {
  let walking = async () => {}
  const w = await world({ walking: () => walking() })
  let go = () => {}
  let looking = false
  walking = () => new Promise((resolve) => { looking = true; go = resolve })
  w.write("b.ts", "export const b = 8\n", "lost")
  w.events.restore()
  await w.until("the checkout is being looked at", () => looking)
  walking = async () => {}
  w.events.restore()
  go()
  await w.until("the first look is done", () => w.count("rescan") === 1)
  // Past the first look, so only the second finds it.
  w.write("c.ts", "export const c = 8\n", "lost")
  await w.tracker.settled()
  assert.equal(w.count("rescan"), 2)
  assert.deepEqual(w.tracker.changes(0).slice(-2).map((change) => change.path), ["b.ts", "c.ts"])
  await w.close()
})
