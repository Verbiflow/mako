/**
 * A long conversation's history page holds paged entries (`paged-entries.ts`), so it never goes whole in a batch
 * (`carriesBase`): its change went as the notice that the history changed, and every window on every device read its
 * whole window again. A read of the record while the conversation is idle (a window opening it, another device's
 * offline copy taking its newest page within 10 s of a turn's end) moved the page by the turn the record gained, so each
 * such read cost every watcher its window: 2.4 to 3.3 MB of a watcher's reads in a two-round scorecard run on one
 * computer (`docs/hot-path.md`).
 *
 * Now a reader of page patches (`BASE_PATCH_LIVE_FORM`: the host's own windows, a direct route) hears what changed of the
 * page in the notice's place, and reads it back to exactly the page after; a reader of an older form still hears the
 * notice. Where what changed reaches back into paged entries, the notice goes to every reader, as before, and nothing
 * paged is read back to write it; a direct watcher hears it too where the patch is over the size every line keeps to.
 */
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ThreadPage } from "@mako/sessions"
import type { Entry } from "@mako/sessions/entries"
import { BASE_PATCH_LIVE_FORM, COMPACT_LIVE_FORM, ROSTER_LIVE_FORM } from "@mako/protocol/live-form"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { isPaged } from "@mako/host/conversations/paged-entries"
import { expandLiveBatch, type CompactLiveBatch } from "@mako/host/contracts/live-conversations"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import { encodeRuntimeEvent, payloadFor } from "@mako/host/contracts/runtime-value"
import { directPatchedLine, directRosteredLine, gatewayCompactLine, gatewayEventLine } from "@mako/host/transport/gateway"
import { DirectWatchers } from "@mako/host/transport/direct-server"
import { MAX_EVENT_BYTES } from "@mako/protocol"


/** A turn as the harness's record reads back. */
const turn = (at: number): Entry[] => [
  { type: "user", id: `user-${at}`, text: `Look at part ${at} of the plan and say what's left.` },
  { type: "text", id: `answer-${at}`, text: `Part ${at} is done but for its tests. ${"Each step is written out here. ".repeat(6)}` },
]

const root = mkdtempSync(join(tmpdir(), "mako-paged-page-patch-"))
try {
  const id = randomUUID()
  let entries: Entry[] = Array.from({ length: 40 }, (_, at) => turn(at)).flat()
  let bytes = 1
  const events: HostEvent[] = []
  const owner = new LiveConversations({
    root, appPath: root, driver: () => undefined, emit: (event) => events.push(event),
    // Each read of the record makes its entries anew, as a decoder does.
    history: async (_path, before = entries.length) => {
      const start = Math.max(0, before - 200)
      return { ref: { harness: "codex", nativeId: "fixture", path: "fixture.jsonl", bytes }, entries: structuredClone(entries.slice(start, before)), start,
        total: entries.length, hasEarlier: start > 0, checkpoint: bytes, translator: "fixture" }
    },
  })
  await owner.capture(id, "fixture.jsonl")
  const refresh = async (turns: number) => {
    entries = [...entries, ...Array.from({ length: turns }, (_, at) => turn(entries.length / 2 + at)).flat()]
    bytes += 1
    const from = events.length
    await owner.refreshedSnapshot(id)
    return events.slice(from).filter((event): event is Extract<HostEvent, { type: "live-batch" }> => event.type === "live-batch" && event.batch.id === id)
  }
  // A turn the record gained since: the page is written, then every entry of it paged at once, as a long conversation's
  // are once a sweep has passed over them. A turn's new entries aren't paged as its batch is written.
  process.env.MAKO_PAGING_CHECK = "1"
  await refresh(1)
  delete process.env.MAKO_PAGING_CHECK
  const held = owner.snapshot(id)!.base!
  assert.ok(held.entries.length === 82 && held.entries.every(isPaged), "the page the readers hold is paged, as a long conversation's is")
  // What a reader of the page holds: the page as it was sent, every field of every entry.
  const reader: ThreadPage = JSON.parse(JSON.stringify(held))

  /** What a reader of live form `reads` is sent of the one batch `sent` holds. */
  const heard = (sent: Extract<HostEvent, { type: "live-batch" }>[], reads: typeof BASE_PATCH_LIVE_FORM | typeof ROSTER_LIVE_FORM | typeof COMPACT_LIVE_FORM): CompactLiveBatch => {
    assert.equal(sent.length, 1, "the refresh writes one batch")
    // SAFETY: `payloadFor` answers a live batch event's line in the form asked, which every form writes as `{ batch }`.
    return (JSON.parse(payloadFor(encodeRuntimeEvent(sent[0]!), reads)!) as { batch: CompactLiveBatch }).batch
  }

  // Another turn the record gained, read while the conversation is idle.
  const moved = await refresh(1)
  const page = owner.snapshot(id)!.base!
  assert.equal(page.entries.length, 84)
  assert.equal(moved[0]?.batch.base, undefined, "a paged page never goes whole")
  assert.equal(moved[0]?.batch.historyChanged, true, "a reader of the whole page hears that the history changed")
  assert.equal(heard(moved, ROSTER_LIVE_FORM).historyChanged, true, "and so does a reader of rosters")
  const patched = heard(moved, BASE_PATCH_LIVE_FORM)
  assert.equal(patched.historyChanged, undefined, "a reader of page patches isn't told to read it again")
  assert.ok(patched.basePatch, "it hears what changed of the page")
  assert.deepEqual(patched.basePatch.entries, turn(41), "the turn the record gained, and nothing it held")
  const expanded = expandLiveBatch(patched, { blocks: [], base: reader })
  assert.equal(expanded.unread, false)
  assert.deepEqual(expanded.batch.base, JSON.parse(JSON.stringify(page)), "read against the page it holds, it's the page after exactly")

  // A turn too long for any line the host sends (a whole file read back, say): its patch would carry the turn in full,
  // so a direct watcher isn't sent it and hears the notice instead, in the next form it reads. With it, a roster change
  // as large (an Apex's many agents gone at once): its form is over the size too, so it isn't sent either.
  const long = (at: number): Entry[] => [{ type: "user", id: `user-${at}`, text: "Read the whole log back." },
    { type: "text", id: `answer-${at}`, text: "Every line of the log. ".repeat(Math.ceil(MAX_EVENT_BYTES / 20)) }]
  entries = [...entries, ...long(entries.length / 2)]
  const grown = await refresh(0)
  assert.ok(heard(grown, BASE_PATCH_LIVE_FORM).basePatch, "the patch is written")
  const gone = Array.from({ length: 2_000 }, (_, at) => `agent-${at}-${"x".repeat(400)}`)
  const grownCompact = grown[0]!.compact
  assert.ok(grownCompact, "the batch has a compact form, which the roster's is written from")
  const sentLong = encodeRuntimeEvent({ ...grown[0]!, rostered: { ...grownCompact, rosterPatch: { gone, seal: 1 } } })
  assert.ok(Buffer.byteLength(sentLong.patched!) > MAX_EVENT_BYTES, "and is over the size every other line keeps to")
  assert.ok(Buffer.byteLength(sentLong.rostered!) > MAX_EVENT_BYTES, "as is the roster's form")
  assert.equal(directPatchedLine(sentLong), undefined, "a direct watcher isn't sent a patch over that size")
  assert.equal(directRosteredLine(sentLong), undefined, "nor a roster's form over it")
  // As the host's publisher hands it to its direct watchers (`SessionPublisher.event`), to one that reads page patches.
  const delivered: string[] = []
  const direct = new DirectWatchers<string>("direct-test", (_watcher, frame) => void (frame.type === "event" && delivered.push(frame.event.event.text)), () => BASE_PATCH_LIVE_FORM, () => 1_000)
  direct.watch(id, "watcher", 0)
  const forms = { compact: gatewayCompactLine(sentLong), rostered: directRosteredLine(sentLong), patched: directPatchedLine(sentLong) }
  const whole = gatewayEventLine("event", sentLong)
  assert.ok(whole.fit !== "too-large", "its whole line, the notice that the history changed, goes")
  direct.live(id, whole.text, { n: 1, ...Object.fromEntries(Object.entries(forms).filter(([, text]) => text !== undefined)) })
  direct.close()
  assert.equal(delivered.length, 1)
  // SAFETY: a live batch event's line in any form is written as `{ batch }`.
  const told = (JSON.parse(delivered[0]!) as { batch: CompactLiveBatch }).batch
  assert.equal(told.basePatch, undefined, "it isn't sent the patch")
  assert.equal(told.rosterPatch, undefined, "nor the roster's form")
  assert.equal(told.historyChanged, true, "it's told to read the conversation again, in the next form it reads")

  // An entry the page held rewritten far back (a session decoded again): what changed reaches into paged entries, which
  // aren't read back to be compared or sent, so every reader hears the notice and reads the conversation again.
  const rewrittenAnswer: Entry = { type: "text", id: "answer-1", text: "Rewritten when the record was decoded again." }
  entries = entries.map((entry, at) => at === 3 ? rewrittenAnswer : entry)
  const rewritten = await refresh(0)
  assert.equal(rewritten[0]?.batch.historyChanged, true)
  assert.equal(heard(rewritten, BASE_PATCH_LIVE_FORM).basePatch, undefined, "no patch reaches back into paged entries")
  assert.equal(heard(rewritten, BASE_PATCH_LIVE_FORM).historyChanged, true, "a reader of page patches reads it again too")
  await owner.stop()
  console.log("paged page patch: a paged history page's change goes to readers of page patches as what changed, read back exactly; one reaching into paged entries, or over a line's size to a direct watcher, is still read again")
} finally {
  rmSync(root, { recursive: true, force: true })
}
