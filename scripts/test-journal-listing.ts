import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { deserialize, serialize } from "node:v8"
import { z } from "zod"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { LiveJournal } from "@mako/host/conversations/live-journal"
import { listJournals } from "@mako/host/conversations/live-records"
import { listJournalsAhead } from "@mako/host/conversations/load"
import { journalStamp } from "@mako/host/conversations/journal-files"

/**
 * A host starting lists every saved journal on worker threads while it loads its modules (`listJournalsAhead`): the
 * same listing the conversations read on the host's own thread (`listJournals`), a journal that can't be read said as
 * one, and whatever the listers left out read there. Kept between starts, a journal whose files haven't changed is taken
 * from the last start's listing without being opened; one written since, or a listing another build kept, is read again.
 */
/** The listings a start keeps (`journal-listings.v8`): the build that kept them and each journal's stamp and listing. */
const KeptFile = z.object({ build: z.string(), journals: z.array(z.tuple([z.string(), z.string(), z.unknown()])) })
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

  // Kept: the first start lists every journal and keeps what it read; the next takes the same listings from the file.
  const kept = { file: join(root, "journal-listings.v8"), build: "build-1" }
  assert.deepEqual(new Map([...await listJournalsAhead(journals, kept)].sort()), new Map([...ahead].sort()), "a start with nothing kept lists every journal")
  // A start keeps its listings after it answers: staged beside the file, then put in its place.
  const settled = async () => {
    for (let tries = 0; (!existsSync(kept.file) || existsSync(`${kept.file}.${process.pid}`)) && tries < 500; tries += 1) await delay(10)
    await delay(20)
  }
  // A listing no journal holds, planted as the kept one of id(2).
  const planted = { found: { planted: true } }
  const plant = async () => {
    await settled()
    writeFileSync(kept.file, serialize({ build: "build-1", journals: [[id(2), journalStamp(journals, id(2)), planted]] }))
  }
  const keptFile = async () => {
    await settled()
    return KeptFile.parse(deserialize(readFileSync(kept.file)))
  }
  const first = await keptFile()
  assert.equal(first.journals.length, 90, "every journal read is kept, and the one that couldn't be read isn't")
  assert.deepEqual(new Map([...await listJournalsAhead(journals, kept)].sort()), new Map([...onLoop].sort()), "kept listings are taken as they were read, undefined keys included")

  // A kept listing is taken without opening its journal: one planted for an unchanged journal is what's listed.
  await plant()
  assert.deepEqual((await listJournalsAhead(journals, kept)).get(id(2)), planted, "an unchanged journal's kept listing is taken")
  // A read leaves an empty log beside the journal, which changes nothing it holds.
  await plant()
  writeFileSync(join(journals, `${id(2)}.sqlite-wal`), "")
  assert.deepEqual((await listJournalsAhead(journals, kept)).get(id(2)), planted, "an empty log doesn't make a journal look written")
  rmSync(join(journals, `${id(2)}.sqlite-wal`))
  await plant()
  assert.notDeepEqual((await listJournalsAhead(journals, { ...kept, build: "build-2" })).get(id(2)), planted, "another build's listings are never taken")
  await plant()
  const written = new LiveJournal(journals, id(2))
  written.commit({ ...snapshotOf(id(2), 2), revision: 2, session: { ...snapshotOf(id(2), 2).session, title: "Renamed" } })
  await written.close()
  const relisted = (await listJournalsAhead(journals, kept)).get(id(2))
  assert.ok(relisted && "found" in relisted && relisted.found?.session.title === "Renamed", "a journal written since is read again")
  await settled()
  console.log(`journal listing: ${ahead.size} journals listed on worker threads as the host's thread lists them, one left out read there; kept listings taken for unchanged journals of the same build only`)
} finally {
  rmSync(root, { recursive: true, force: true })
}
