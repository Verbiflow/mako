import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, realpathSync, statSync, writeFileSync } from "node:fs"
import { createConnection } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { WatcherPort } from "@mako/host/attribution/watcher-port"
import { fileEventsHelper } from "@mako/host/workspaces/mac-file-events"
import { childBackend, SharedWatcherChild } from "@mako/host/workspaces/watch-backend"
import { WatchedTrees } from "@mako/host/workspaces/watched-trees"
import { WatchReadings } from "@mako/host/workspaces/watch-readings"
import { removeScratch } from "./lib/remove-scratch.mjs"

/*
 * The attribution writer's own line to the watcher child, over a real child: its watches and reads of history answered
 * there, taken up again when the child dies, handed back when none comes, and told to the host, which hears none of it
 * otherwise. macOS, where the host hands the port out (`core.ts`).
 */

const mac = process.platform === "darwin"
const skip = mac ? false : "the port is macOS's"

async function until(what: string, holds: () => boolean): Promise<void> {
  for (let waited = 0; !holds(); waited += 20) {
    assert.ok(waited < 60_000, what)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

interface Checkout { base: string; root: string; linked: string; git(cwd: string, ...args: string[]): void }
function checkout(): Checkout {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "mako-writer-port-test-")))
  const root = join(base, "repo")
  const linked = join(base, "linked")
  mkdirSync(join(root, "src"), { recursive: true })
  const git = (cwd: string, ...args: string[]) => void execFileSync("git", ["-c", "user.email=test@example.com", "-c", "user.name=Test", ...args], { cwd, stdio: "ignore" })
  git(root, "init", "-q", "-b", "main")
  git(root, "commit", "-q", "--allow-empty", "-m", "base")
  git(root, "worktree", "add", "-q", "-b", "side", linked)
  return { base, root, linked, git }
}

/** What a tree of the writer's was told, in order. */
function listener() {
  const paths = new Set<string>()
  const said: string[] = []
  return {
    paths, said,
    heard: { changed: (changed: string[]) => changed.forEach((path) => paths.add(path)), gone: () => said.push("gone"), dropped: (why: string) => said.push(why) },
    lost: () => said.push("lost"),
  }
}

test("a tree, a linked worktree's Git folder and the history are heard over the port, and the host is told of the tree", { skip }, async () => {
  const { base, root, linked, git } = checkout()
  const readings = new WatchReadings()
  const shared = new SharedWatcherChild()
  const trees = new WatchedTrees()
  const told: (readonly string[] | undefined)[] = []
  trees.follow((_root, paths) => told.push(paths))
  const backend = trees.over(childBackend(shared, readings))
  const port = await WatcherPort.open()
  assert.equal(statSync(dirname(port.at.address)).mode & 0o777, 0o700, "nobody else reaches the socket")
  const serving = backend.serve(port.at, () => ({ restarts: [] }))
  try {
    const tree = listener()
    const watching = port.tree(root, tree.heard, tree.lost)
    await watching.ready
    let moves = 0
    const head = port.head(linked, () => moves++, () => {})
    await head.ready
    writeFileSync(join(root, "src", "a.ts"), "1\n")
    mkdirSync(join(root, "node_modules", "left-pad"), { recursive: true })
    writeFileSync(join(root, "node_modules", "left-pad", "index.js"), "")
    writeFileSync(join(root, "src", "b.ts"), "1\n")
    await until("the edits are heard", () => tree.paths.has("src/b.ts"))
    assert.ok(tree.paths.has("src/a.ts"), "relative to the root")
    assert.equal([...tree.paths].some((path) => path.startsWith("node_modules")), false, "with a dependency folder left out as the host's watches leave it")
    git(linked, "commit", "-q", "--allow-empty", "-m", "side")
    await until("a commit in a linked worktree is heard", () => moves > 0)

    // Whoever follows files without a watch of their own (a worktree's summary) hears of these too.
    await until("the host is told", () => told.some((paths) => paths?.includes(join(root, "src", "b.ts"))))
    assert.equal(trees.covers(join(root, "src")), true)
    assert.equal(trees.covers(linked), false, "a Git folder's watch covers no files")
    assert.ok(readings.reading().roots.some((each) => each.root === root), "and its readings count the tree")

    if (fileEventsHelper()) {
      const history = port.history()
      assert.ok(history)
      const mark = await history.mark()
      writeFileSync(join(root, "src", "c.ts"), "1\n")
      const found = await history.since(mark, [root])
      assert.deepEqual([found.paths.includes(join(root, "src", "c.ts")), found.lost], [true, []])
      assert.ok(port.lagMs() !== undefined)
    }

    watching.close()
    head.close()
    await until("a watch let go is no longer covered", () => !trees.covers(root))
  } finally {
    port.close()
    serving.close()
    await removeScratch(base)
  }
  assert.equal(existsSync(port.at.address), false)
})

test("a child that dies comes back to the writer, whose watches hear that events were lost", { skip }, async () => {
  const { base, root } = checkout()
  const shared = new SharedWatcherChild()
  const trees = new WatchedTrees()
  const backend = trees.over(childBackend(shared))
  const port = await WatcherPort.open()
  // fseventsd started over a moment from now, as far as this child is told: nothing read across it is whole.
  const serving = backend.serve(port.at, () => ({ restarts: [Date.now() + 60_000] }))
  try {
    const tree = listener()
    await port.tree(root, tree.heard, tree.lost).ready
    if (fileEventsHelper()) {
      const history = port.history()!
      assert.deepEqual((await history.since(await history.mark(), [root])).lost, [root], "a read across a restart of fseventsd says it may miss some")
    }
    const first = shared.current
    first?.kill("SIGKILL")
    await until("the child ends", () => shared.current !== first)
    assert.equal(trees.covers(root), false, "nothing hears the root meanwhile")
    await until("the next child is heard", () => tree.said.includes("dropped"))
    writeFileSync(join(root, "src", "after.ts"), "1\n")
    await until("edits after it are heard", () => tree.paths.has("src/after.ts"))
    assert.equal(trees.covers(root), true)
    assert.deepEqual(tree.said, ["dropped"])
  } finally {
    port.close()
    serving.close()
    await removeScratch(base)
  }
})

test("a port no child answers hands its watches back, and a stranger is refused", { skip }, async () => {
  const port = await WatcherPort.open(300)
  try {
    const stranger = createConnection(port.at.address)
    stranger.write(`${JSON.stringify({ t: "hello", token: "0".repeat(64), history: true })}\n`)
    await new Promise((resolve) => stranger.once("close", resolve))
    assert.equal(port.history(), undefined)
    await assert.rejects(port.tree("/nowhere", listener().heard, () => {}).ready, /didn't connect/)

    // One heard, then left: its watch goes back to whoever asked.
    const { base, root } = checkout()
    const shared = new SharedWatcherChild()
    const serving = childBackend(shared).serve(port.at, () => ({ restarts: [] }))
    const tree = listener()
    try {
      let ready = false
      // The first connection takes as long as a child takes to start, past this port's 300 ms.
      for (let tries = 0; !ready && tries < 100; tries++) ready = await port.tree(root, tree.heard, tree.lost).ready.then(() => true, () => false)
      assert.ok(ready)
      serving.close()
      await until("the watch is handed back", () => tree.said.includes("lost"))
    } finally {
      serving.close()
      await removeScratch(base)
    }
  } finally {
    port.close()
  }
})
