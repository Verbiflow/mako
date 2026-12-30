import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { Git } from "@mako/git"
import { CloudFollow } from "@mako/host/conversations/cloud-follow"
import { CloudWorktrees } from "@mako/host/conversations/cloud-worktrees"
import { answeredElsewhere, argsThere, namesFolder } from "@mako/host/workspaces/elsewhere"

/**
 * A window on a Thread moved to the cloud from Windows names its folder as `C:\…`, and the machine holds the checkout
 * at `/home/mako/repos/…`: the calls that name the folder (its app, its checkout's refresh, its board) go with the
 * machine's path, from the move that took it there. Paths say their own style, so this runs on any computer.
 */

const folder = "C:\\Users\\someone\\Größe 1\\app"
const there = "/home/mako/repos/octocat/hello-world"

test("a call that names the folder names the machine's, and nothing else changes", () => {
  for (const channel of ["mako:thread-app-start", "mako:thread-app", "mako:checkout-refresh-run"]) {
    assert.ok(namesFolder(channel, [folder], folder), channel)
    assert.deepEqual(argsThere(channel, [folder, { reason: "start" }], folder, there), [there, { reason: "start" }], channel)
  }
  const board = [{ folders: [folder], refresh: true }]
  assert.ok(namesFolder("mako:project-board", board, folder))
  assert.deepEqual(argsThere("mako:project-board", board, folder, there), [{ folders: [there], refresh: true }])
  // Git and files name nothing of the folder: the machine answers them in its own.
  assert.ok(answeredElsewhere("mako:git-status", [], folder))
  assert.ok(!namesFolder("mako:git-status", [], folder))
  assert.deepEqual(argsThere("mako:git-commit", ["a message"], folder, there), ["a message"])
  // Another folder's app is this Mac's, and a Thread whose machine has its path keeps it.
  assert.ok(!namesFolder("mako:thread-app-start", ["C:\\Users\\someone\\other"], folder))
  assert.deepEqual(argsThere("mako:thread-app-start", [folder], folder, folder), [folder])
})

test("the machine's folder comes from the move that took the Thread there", async () => {
  const root = mkdtempSync(join(tmpdir(), "mako-elsewhere-folder-"))
  try {
    const moves = join(root, "moves")
    mkdirSync(moves)
    const plan = (cloudThread: string, at: string, phase: string) => JSON.stringify({
      move: randomUUID(), thread: randomUUID(), asked: randomUUID(), cloudThread, folder: at, repository: { url: "https://github.com/octocat/Hello-World" },
      sessions: [{ session: randomUUID(), conversationId: randomUUID(), harness: "opencode", nativeId: "n-1", path: "/opencode/n-1.json" }],
      phase, began: 1, timings: {},
    })
    writeFileSync(join(moves, "windows.json"), plan("t-aaaaaaaaaaaaaaa1", folder, "started"))
    writeFileSync(join(moves, "mac.json"), plan("t-aaaaaaaaaaaaaaa2", "/Users/someone/app", "started"))
    writeFileSync(join(moves, "back.json"), plan("t-aaaaaaaaaaaaaaa3", folder, "kept-here"))
    const follow = new CloudFollow({
      folder: join(root, "follow"),
      moves,
      git: new Git(),
      readCheckpoint: async () => assert.fail("nothing is laid"),
      callThread: async () => assert.fail("the machine isn't asked"),
      returning: () => false,
      worktrees: new CloudWorktrees(() => []),
      stopped: () => assert.fail("nothing follows"),
    })
    assert.equal(await follow.there("t-aaaaaaaaaaaaaaa1", folder), there)
    assert.equal(await follow.there("t-aaaaaaaaaaaaaaa1", `${folder}\\web`), `${there}/web`)
    assert.equal(await follow.there("t-aaaaaaaaaaaaaaa1", "C:\\Users\\someone\\other"), undefined, "a folder outside its checkout")
    assert.equal(await follow.there("t-aaaaaaaaaaaaaaa2", "/Users/someone/app"), "/Users/someone/app", "a Mac's folder is the machine's")
    assert.equal(await follow.there("t-aaaaaaaaaaaaaaa3", folder), undefined, "a move kept here")
    assert.equal(await follow.there("t-aaaaaaaaaaaaaaa4", folder), undefined, "a Thread no move took there")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
