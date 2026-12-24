import assert from "node:assert/strict"
import type { Entry } from "@mako/sessions"
import { ReaderFollows, type FollowReader } from "@mako/host/threads/reader-follows"

/*
 * The host follows each Session once on the reader serving it, whoever asks: the viewer and agent runs alike
 * (`ReaderFollows`). The sync daemon keeps one follow a path for each host, so when a Fin a run followed was opened in
 * the viewer and closed again, the viewer's end ended the run's follow too.
 *
 *   npx tsx scripts/test-reader-follows.ts
 */

/** A reader as the sync daemon is one: one follow a path, the last asked in place of any before. */
class OnePerPath implements FollowReader {
  readonly following = new Map<string, number>()
  readonly asked: string[] = []
  follow(path: string, fromByte: number): () => void {
    this.asked.push(`follow ${path} ${fromByte}`)
    this.following.set(path, fromByte)
    return () => {
      this.asked.push(`unfollow ${path}`)
      this.following.delete(path)
    }
  }
}

const sent: string[] = []
const entry: Entry = { type: "text", id: "1", text: "hello" }
const follows = new ReaderFollows({
  entries: (path, entries) => sent.push(`entries ${path} ${entries.length}`),
  reset: (path) => sent.push(`reset ${path}`),
  bytes: () => 40,
})

// Asked before any reader serves: followed once one does, from the row's end.
const stopEarly = follows.followWrites("/early.jsonl")
const reader = new OnePerPath()
follows.adopt(reader)
assert.deepEqual([...reader.following], [["/early.jsonl", 40]], "a run's follow asked before a reader served is followed once one does")
stopEarly()
assert.equal(reader.following.size, 0)

// A run follows a Fin's Session; the viewer opens it, then closes it: the run's follow goes on.
const stopRun = follows.followWrites("/fin.jsonl")
assert.equal(reader.following.get("/fin.jsonl"), 40, "a run's follow starts where the row ends")
follows.followViewer("/fin.jsonl", 10)
assert.equal(reader.following.get("/fin.jsonl"), 10, "the viewer's follow starts where the viewer's page ends")
follows.entries("/fin.jsonl", [entry], false)
assert.deepEqual(sent.splice(0), ["entries /fin.jsonl 1"], "the viewer's Session's entries go to the desk")
follows.unfollowViewer()
assert.ok(reader.following.has("/fin.jsonl"), "the viewer closing it leaves the run's follow")
follows.entries("/fin.jsonl", [entry], false)
assert.deepEqual(sent.splice(0), [], "and its entries go nowhere then")

// The viewer opens another Session: the one before is let go only once no run follows it.
follows.followViewer("/other.jsonl", 0)
follows.followViewer("/third.jsonl", 0)
assert.ok(!reader.following.has("/other.jsonl"), "a Session only the viewer followed is let go when it moves on")
assert.ok(reader.following.has("/fin.jsonl"))

// Two runs on one path: the second's stop leaves the first's follow.
const stopSecond = follows.followWrites("/fin.jsonl")
stopSecond()
stopSecond()
assert.ok(reader.following.has("/fin.jsonl"), "one run stopping, twice, leaves another's follow")

// The reader ends a follow for a whole read: the viewer pages again, a run's goes on from the row's end.
follows.followViewer("/fin.jsonl", 12)
follows.ended("/fin.jsonl")
assert.deepEqual(sent.splice(0), ["reset /fin.jsonl"], "the viewer is told to page again")
assert.equal(reader.following.get("/fin.jsonl"), 40, "the run's follow is taken up again from the row's end")

// A new reader serves: the viewer pages again from it, and the runs' follows are followed there.
const next = new OnePerPath()
follows.adopt(next)
assert.deepEqual(sent.splice(0), ["reset /fin.jsonl"], "the viewer pages again on the new reader")
assert.deepEqual([...next.following], [["/fin.jsonl", 40]], "the run's follow moves to the new reader")

// The last run stopping while the viewer still has it leaves the viewer's; the viewer closing then lets it go.
stopRun()
assert.ok(next.following.has("/fin.jsonl"), "the viewer's follow outlives the run's")
follows.unfollowViewer()
assert.equal(next.following.size, 0, "nothing follows it, so nothing is followed")

follows.stop()
console.log("reader follows: one follow a path for the viewer and the runs; neither's end ends the other's; a new reader takes them up")
