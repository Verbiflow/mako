import assert from "node:assert/strict"
import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import type { ThreadPage } from "@mako/sessions"
import { reduceLiveUpdates } from "@mako/sessions/live-content"
import { mergedBase } from "@mako/host/conversations/stream-merging"
import type { ChatMessage } from "../src/lib/types.ts"
import { projectLive } from "../src/state/live-projection.ts"
import { liveUpdates, ownStore, PairSchema, PAIRS_FOLDER, storeReader } from "./decode-compare.ts"
import { readRecording } from "./native-decoding.ts"

// Every recorded pair of a harness's wire and its own store, as the host merges them once the store covers the turns:
// each message and call keeps the name it had live, so no row is drawn anew when the record lands. That holds for a
// harness whose record names a call otherwise (OpenCode streams `ses_…:call_1` and keeps `call_1`). Only a turn the
// record no longer holds loses its names: one the person rewound (Grok), and a failed one its harness drops (Devin).

const root = join(import.meta.dirname, "fixtures", "native-decoding")
const names = (messages: ChatMessage[]) => messages.flatMap((message) => [message.id, ...message.blocks.flatMap((block) => block.type === "toolCall" && block.id ? [block.id] : [])])
const lost: Record<string, string[]> = {}
const doubled = new Map<string, string[]>()
let pairs = 0
for (const harness of (await readdir(root, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name)) {
  const folder = join(root, harness, PAIRS_FOLDER)
  const kept = await readdir(folder).catch(() => [])
  for (const name of kept) {
    const pair = PairSchema.parse(JSON.parse(await readFile(join(folder, name, "pair.json"), "utf8")))
    const home = join(folder, name, "home")
    const thread = await storeReader(pair.harness, home).read(join(home, ownStore(pair)))
    if (!thread) continue
    const blocks = reduceLiveUpdates([], liveUpdates(pair.harness, await readRecording(join(folder, name, "capture.jsonl"))))
    const page: ThreadPage = { ref: { harness: pair.harness, nativeId: "native", path: join(home, ownStore(pair)), bytes: 1 }, entries: thread.entries, start: 0, total: thread.entries.length, hasEarlier: false, checkpoint: 1 }
    const merged = mergedBase(page, blocks, blocks.length, 0)
    if (merged.merge?.unaligned) continue
    pairs++
    const session = { status: "ready" as const, harness: pair.harness }
    const live = names(projectLive({ blocks, base: null, session }).messages)
    const covered = names(projectLive({ blocks, base: merged.base, baseCoveredBlocks: blocks.length, session }).messages)
    // Each live name kept is kept once, and where it was among the others kept: a name drawn twice, or one that moved
    // past another, is a row drawn anew.
    const twice = covered.filter((each, index) => covered.indexOf(each) !== index)
    if (twice.length) doubled.set(`${harness}/${name}`, twice)
    const gone: string[] = []
    let at = 0
    for (const each of live) {
      const found = covered.indexOf(each, at)
      if (found < 0) gone.push(each)
      else at = found + 1
    }
    if (gone.length) lost[`${harness}/${name}`] = gone
  }
}
const dropped = /^(?:grok\/rewound-(?:turn|past-marker)(?:@[\d.]+)?|devin\/server-error)$/
assert.ok(pairs >= 281, `every recorded pair merges (${pairs})`)
assert.deepEqual([...doubled], [], "no name is drawn twice")
assert.deepEqual(Object.keys(lost).filter((pair) => !dropped.test(pair)), [], "every name the record still holds is kept, in its order")
assert.ok(Object.keys(lost).every((pair) => lost[pair]!.every((name) => !name.includes(":"))), "a rewound or failed turn loses its messages, never a call it kept")
console.log(`merged pair names: ${pairs} recorded pairs keep each live name once their record covers them; only turns the record dropped lose theirs`)
