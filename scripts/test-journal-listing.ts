import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { LiveJournal } from "@mako/host/conversations/live-journal"
import { listJournals } from "@mako/host/conversations/live-records"
import { listJournalsAhead } from "@mako/host/conversations/load"

/**
 * A host starting lists every saved journal on worker threads while it loads its modules (`listJournalsAhead`): the
 * same listing the conversations read on the host's own thread (`listJournals`), a journal that can't be read said as
 * one, and whatever the listers left out read there.
 */
const root = mkdtempSync(join(tmpdir(), "mako-journal-listing-"))
const journals = join(root, "conversations")
const id = (n: number) => `00000000-0000-4000-9000-${n.toString(16).padStart(12, "0")}`

function snapshotOf(conversation: string, n: number): LiveSnapshot {
  const status = n % 3 === 0 ? "running" : "ready"
  return {
    session: { id: conversation, harness: n % 2 ? "codex" : "claude", nativeId: `native-${n}`, cwd: root, title: `Conversation ${n}`, status, connection: "disconnected", modes: [], currentMode: null, configOptions: [] },
    revision: 1, createdAt: 1_000 + n, base: null, blocks: [{ type: "text", id: `t-${n}`, text: `Reply ${n}` }], permissions: [],
    requests: [{ id: `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`, text: "Ask", attachments: [], status: n % 4 === 0 ? "queued" : "completed", createdAt: 1_000 + n }],
  }
}

try {
  for (let n = 1; n <= 90; n += 1) {
    const journal = new LiveJournal(journals, id(n))
    journal.commit(snapshotOf(id(n), n))
    await journal.close()
  }
  // One that can't be read: listed as an error, by both.
  writeFileSync(join(journals, `${id(91)}.sqlite`), "not a database")

  const onLoop = await listJournals(journals)
  const ahead = await listJournalsAhead(journals)
  assert.equal(ahead.size, 91, "the listers list every journal")
  assert.deepEqual(new Map([...ahead].sort()), new Map([...onLoop].filter(([key]) => ahead.has(key)).sort()), "as the host's thread lists them")
  assert.ok(onLoop.get(id(91)) && "error" in onLoop.get(id(91))!, "a journal that can't be read is said as one")
  const found = onLoop.get(id(4))
  assert.ok(found && "found" in found && found.found?.unsettled, "a queued message is in the listing")

  // What the listers left out is read on the host's thread; what they listed is taken as it is.
  const partial = new Map([...ahead].filter(([key]) => key !== id(7)))
  const completed = await listJournals(journals, partial)
  assert.deepEqual(new Map([...completed].sort()), new Map([...onLoop].sort()))
  console.log(`journal listing: ${ahead.size} journals listed on worker threads as the host's thread lists them, one left out read there`)
} finally {
  rmSync(root, { recursive: true, force: true })
}
