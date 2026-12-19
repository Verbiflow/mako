import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { zstdDecompressSync } from "node:zlib"
import { currentVersions, versionChunks } from "@mako/protocol/records"
import { CopyReader } from "../dist/copy-reader.js"
import { FolderCopyStore } from "../dist/folder-copy-store.js"
import { ReadingCopies } from "../dist/reading-copies.js"
import { MemoryRemote } from "./memory-remote.mjs"

/**
 * A desktop opening an older Thread reads its copy a slice at a time and keeps what it read: opened again, only what
 * changed crosses; a newer version lets go of the chunks only the older one named; and a copy no one opened for the
 * window goes from the Mac.
 */

const DAY = 24 * 60 * 60 * 1000
const turn = (n) => ({ id: `e-${n}`, type: "text", text: Array.from({ length: 64 }, (_, part) => createHash("sha256").update(`${n}:${part}`).digest("hex")).join(" ") })

async function files(folder) {
  const found = []
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true }).catch(() => [])) if (entry.isFile()) found.push(entry.name)
  return found
}

test("a scan keeps what it read, reads only what changed when opened again, and lets go a window after the last open", async () => {
  const folder = await mkdtemp(join(tmpdir(), "mako-history-reads-"))
  try {
    const entries = Array.from({ length: 60 }, (_, n) => turn(n))
    let stamp = "n:1"
    const views = {
      view: async () => ({ view: { total: entries.length, translator: "t-1", json: async (start, end) => entries.slice(start, end).map((entry) => Buffer.from(JSON.stringify(entry))) }, ref: { harness: "claude", nativeId: "old-1", path: "/rail/old-1.jsonl" } }),
      stamp: () => stamp,
      translator: () => "t-1",
    }
    const remote = new MemoryRemote("gateway/d-a")
    remote.answersHead = true
    let ownerNow = 2_000_000
    const owner = new ReadingCopies(join(folder, "owner"), views, () => {}, { remote: () => remote, now: () => ownerNow })
    const scope = { sessions: [{ harness: "claude", nativeId: "old-1", path: "/rail/old-1.jsonl", thread: "t-1", busy: true, tier: "now" }], paused: false }
    owner.scope(scope)
    owner.link({ id: remote.id, base: "https://example.com", authorization: "fixture" })
    await owner.settled()

    let asked = 0
    const counted = { ...remote, head: (...args) => remote.head(...args), readChunks: async (hashes) => { asked += hashes.length; return remote.readChunks(hashes) } }
    let now = 1_000_000
    const kept = join(folder, "reads")
    const reader = () => new CopyReader({ remote: () => counted, decode: (frame) => zstdDecompressSync(frame), store: new FolderCopyStore(kept), keptFor: 7 * DAY, now: () => now })
    const newest = async () => {
      const page = await reader().scan("d-a", "claude", "old-1")
      let all = page.entries
      for (let next = page.next; next;) {
        const earlier = await reader().scan("d-a", "claude", "old-1", next)
        all = [...earlier.entries, ...all]
        next = earlier.next
      }
      return { first: page.entries, all }
    }

    const first = await newest()
    assert.equal(first.first.at(-1).id, "e-59", "the newest page first")
    assert.deepEqual(first.all.map((entry) => entry.id), entries.map((entry) => entry.id))
    const fetched = asked
    assert.ok(fetched > 0)

    now += DAY
    asked = 0
    await newest()
    assert.equal(asked, 0, "opened again unchanged: every chunk from this Mac")

    // The owner's next turn: the reopened copy fetches only the chunks that changed, and lets go of the ones it no longer names.
    entries.push(turn(60))
    stamp = "n:2"
    ownerNow += 10_000
    owner.scope(scope)
    await owner.settled()
    asked = 0
    const again = await newest()
    assert.equal(again.all.at(-1).id, "e-60")
    assert.ok(asked > 0 && asked < fetched, `only what changed crosses (${asked} of ${fetched})`)
    const head = await remote.head("claude", "old-1")
    const named = new Set(currentVersions(head.units[0].versions).flatMap(versionChunks))
    assert.deepEqual(new Set((await files(join(kept, "chunks")))), named, "the older version's chunks it alone named are gone")

    // A window after the last open, the copy goes from this Mac; one opened since stays.
    now += 7 * DAY + 1
    await reader().tidy()
    assert.deepEqual(await files(kept), [], "nothing kept a window after the last open")
    owner.stop()
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
