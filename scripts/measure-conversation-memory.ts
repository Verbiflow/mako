import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { getHeapStatistics, writeHeapSnapshot } from "node:v8"
import { setTimeout as delay } from "node:timers/promises"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { CONVERSATION_MEMORY } from "@mako/host/conversations/live-records"
import { ContentWeights } from "@mako/host/contracts/residency"
import { isPaged, pagedWeight } from "@mako/host/conversations/paged-entries"

/**
 * What the host holds of each conversation it has in memory, measured on copies of journals:
 *
 *   npx tsx --tsconfig tsconfig.scripts.json --expose-gc scripts/measure-conversation-memory.ts <journal.sqlite>...
 *
 * Each journal is copied into a temporary root, read in as a window's read does, and left until the host's sweep has
 * paged what it's done with. Then the heap it holds beyond the heap before (after a full collection), and the weight
 * the residency budget gives each part: Mako's blocks, the history's entries, the requests and the control.
 * `--snapshot <file>` also writes a heap snapshot then, with the conversations still held.
 */
const gc = globalThis.gc
if (!gc) throw new Error("run with --expose-gc")
const journals = process.argv.slice(2).filter((arg) => arg.endsWith(".sqlite"))
const snapshotAt = process.argv.indexOf("--snapshot")
const snapshotFile = snapshotAt > 0 ? process.argv[snapshotAt + 1] : undefined
if (!journals.length) throw new Error("name one or more journals")

const root = mkdtempSync(join(tmpdir(), "mako-conversation-memory-"))
const conversations = join(root, "conversations")
mkdirSync(conversations)
const mb = (bytes: number) => Math.round((bytes / 1_048_576) * 10) / 10
const heap = async () => {
  for (let i = 0; i < 3; i++) {
    gc()
    await delay(50)
  }
  return getHeapStatistics().used_heap_size
}
const weights = new ContentWeights(pagedWeight)

try {
  for (const journal of journals) {
    copyFileSync(journal, join(conversations, basename(journal)))
    if (existsSync(`${journal}-wal`)) copyFileSync(`${journal}-wal`, join(conversations, `${basename(journal)}-wal`))
  }
  const live = new LiveConversations({ appPath: root, root: conversations, emit: () => {}, driver: () => undefined, history: async () => null })
  const before = await heap()
  for (const journal of journals) {
    const id = basename(journal, ".sqlite")
    const opened = performance.now()
    const snapshot = live.snapshot(id)
    if (!snapshot) {
      console.log(JSON.stringify({ id: id.slice(0, 8), read: "none" }))
      continue
    }
    const readMs = Math.round(performance.now() - opened)
    // The sweep pages each conversation's finished entries a while after it is read in (`CONVERSATION_MEMORY.sweepMs`).
    await delay(CONVERSATION_MEMORY.sweepMs + 5_000)
    const held = live.held(id)
    if (!held) {
      console.log(JSON.stringify({ id: id.slice(0, 8), readMs, held: "let go" }))
      continue
    }
    const entries = held.base?.entries ?? []
    console.log(JSON.stringify({
      id: id.slice(0, 8), readMs,
      blocks: held.blocks.length, blocksPaged: held.blocks.filter(isPaged).length, blocksMB: mb(weights.of({ blocks: held.blocks })),
      baseEntries: entries.length, basePaged: entries.filter(isPaged).length, baseMB: mb(weights.of({ blocks: [], base: held.base })),
      requests: held.requests.length, requestsPaged: held.requests.filter(isPaged).length, requestsMB: mb(weights.of({ blocks: [], requests: held.requests })),
      controlMB: mb(weights.of({ blocks: [], control: held.control })),
      jsonMB: { requests: mb(JSON.stringify(held.requests).length), control: mb(JSON.stringify(held.control ?? null).length) },
    }))
  }
  const after = await heap()
  console.log(JSON.stringify({ conversations: journals.length, heldMB: mb(after - before), weighedMB: mb(live.residency().memory?.bytes ?? 0) }))
  if (snapshotFile) writeHeapSnapshot(snapshotFile)
  await live.stop()
} finally {
  rmSync(root, { recursive: true, force: true })
}
