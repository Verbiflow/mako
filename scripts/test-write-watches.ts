import assert from "node:assert/strict"
import { WriteWatches, type WritesReader } from "@mako/host/threads/write-watches"

/*
 * The Sessions agent runs watch for writes on the host's reader: one watch a path on the reader, however many runs ask,
 * each told of every write, and each watch gone on with to the next reader. A watch has no place in the file to go on
 * from: a run's follow went on from where the host's mirror said its Session ended, which was 0 for one the mirror
 * didn't list yet, and a large store a follow pages again whole ended and was followed again at every write.
 *
 *   npx tsx scripts/test-write-watches.ts
 */

/** A reader that keeps one watch a path, as the sync daemon does for each host. */
class Reader implements WritesReader {
  readonly live = new Set<string>()
  asked = 0
  watch(path: string): () => void {
    this.asked += 1
    this.live.add(path)
    return () => void this.live.delete(path)
  }
}

const watches = new WriteWatches()
const told: string[] = []

// A run that watches before any reader serves is watched once one does.
const first = watches.watch("/run.jsonl", () => told.push("first"))
const reader = new Reader()
watches.adopt(reader)
assert.deepEqual([...reader.live], ["/run.jsonl"], "a watch asked before a reader served is served by the first one")

// Two runs on one path: one watch on the reader, both told.
const second = watches.watch("/run.jsonl", () => told.push("second"))
assert.equal(reader.asked, 1, "a path is watched once on the reader")
watches.written("/run.jsonl")
assert.deepEqual(told, ["first", "second"], "each run is told of the write")
watches.written("/someone-else.jsonl")
assert.equal(told.length, 2, "a write to a Session no run watches tells nobody")

// The reader changes: the watch goes on from the new one, with nothing to go on from but its path.
const next = new Reader()
watches.adopt(next)
assert.deepEqual([...next.live], ["/run.jsonl"], "the next reader watches what the last one did")

// A stop is the run's own: the path stays watched while another run wants it, and a second stop does nothing.
first()
first()
assert.deepEqual([...next.live], ["/run.jsonl"], "another run still watches the path")
told.length = 0
watches.written("/run.jsonl")
assert.deepEqual(told, ["second"], "a stopped run is told no more")
second()
assert.equal(next.live.size, 0, "the last run's stop ends the reader's watch")

// The reader stopped: what is watched later waits for the next one.
watches.stop()
const later = watches.watch("/later.jsonl", () => {})
assert.equal(next.live.has("/later.jsonl"), false, "a stopped reader is asked nothing")
const third = new Reader()
watches.adopt(third)
assert.deepEqual([...third.live], ["/later.jsonl"])
later()
assert.equal(third.live.size, 0)

console.log("write watches: one a path on the reader, each run told and stopped alone, gone on with to the next reader")
