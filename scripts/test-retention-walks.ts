import assert from "node:assert/strict"
import { test } from "node:test"
import { OpenFileIndex } from "@mako/host/workspaces/open-file-index"

/**
 * The hourly retention passes keep the host's main thread free: whether a folder is open is a lookup in one sorted
 * snapshot, running apps are read once per look, a folder's newest write is read again only when it changed, and every
 * walk of a tree runs on the walk worker.
 */
test("an open-file index answers for a folder and what's beneath it, never a sibling sharing its name's start", () => {
  const index = new OpenFileIndex(["/data/b-c/file", "/data/b.txt", "/data/z", "/data/a/deep/file", "/data/exact"])
  assert.equal(index.holds("/data/a"), true, "something beneath it is open")
  assert.equal(index.holds("/data/a/deep"), true)
  assert.equal(index.holds("/data/exact"), true, "the path itself is open")
  assert.equal(index.holds("/data/b"), false, "b-c and b.txt sort between b and b/, and aren't in it")
  assert.equal(index.holds("/data/y"), false)
  assert.equal(new OpenFileIndex([]).holds("/data"), false)
})
