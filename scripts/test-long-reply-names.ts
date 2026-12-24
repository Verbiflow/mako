import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ThreadPage } from "@mako/sessions"
import { replyOpened, type Entry } from "@mako/sessions/entries"
import { HistoryVersions, PAGE_ITEMS, historyCapture, historyPage, historyRange } from "@mako/host/contracts/history-pages"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { begunAt, type LiveHistoryCursor } from "@mako/host/contracts/live-history"
import { ColdJournal, LiveJournal, buildTurnIndex, coldScan } from "@mako/host/conversations/live-journal"
import { replyRowOf } from "@mako/host/conversations/reply-index"
import { DatabaseSync } from "node:sqlite"
import type { ChatMessage } from "../src/lib/types.ts"
import { prependLiveHistory } from "../src/state/live-history.ts"
import { projectLive } from "../src/state/live-projection.ts"

// A desk holds the newest page of a conversation and pages back as its reader scrolls, so two desks often begin at
// different blocks. A reply longer than a page (a long turn's live blocks, which name no model, are one reply) is
// named by the block that opened it, which a desk holding only its later pages doesn't have: the host says where it
// opened (`LiveHistoryWindow.replyOpened`), and every desk names it alike (the sync scorecard's owner and watcher).

const harness = "codex"
const session = { status: "ready" as const, harness }
const names = (messages: ChatMessage[]) => messages.map((message) => message.id)
const requestId = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`

/**
 * A short turn, then one long reply: thinking, calls and words, none naming its model, ended by the next prompt. With
 * `retries`, a provider's retries that ended now and then, which draw nothing and leave the reply open; with `endsAt`,
 * the words of that step carry the turn's usage, which ends the reply there, and the next step opens another; with
 * `markedAt`, a marker before that step's thinking ends the reply, and the thinking opens the next; with `namedAt`, that
 * step's thinking names its model, which opens a reply there whatever drew before it.
 */
function longTurn(steps: number, options: { retries?: boolean; endsAt?: number; markedAt?: number; namedAt?: number } = {}): Entry[] {
  const blocks: Entry[] = [
    { type: "user", id: "u-0", text: "Ask 0", requestId: requestId(0) },
    { type: "text", id: "t-0", text: "Short answer." },
    { type: "user", id: "u-1", text: "Ask 1", requestId: requestId(1) },
  ]
  for (let step = 0; step < steps; step++) {
    if (step === options.markedAt) blocks.push({ type: "event", id: `marker-${step}`, label: "Context compacted" })
    blocks.push({ type: "thinking", id: `th-${step}`, text: `Thinking ${step}`, ...step === options.namedAt && { model: "gpt-test" } })
    if (options.retries && step % 11 === 7) blocks.push({ type: "event", id: `retry-${step}`, label: "Retrying", retries: { count: 1, outcome: "recovered" } })
    blocks.push({ type: "tool", id: `call-${step}`, name: "Bash", status: "completed", input: JSON.stringify({ command: `ls ${step}` }), output: "ok" })
    // An unread record line draws nothing and leaves the reply open: a page may begin at one.
    if (step % 37 === 5) blocks.push({ type: "unread", id: `unread-${step}`, kind: "fixture", reason: "unknown" })
    blocks.push({ type: "text", id: `t-${step}`, text: `Step ${step} done.`, ...step === options.endsAt && { usage: { input: 1, output: 1 } } })
  }
  return blocks
}

function snapshotOf(id: string, blocks: Entry[], base: LiveSnapshot["base"] = null, baseCoveredBlocks?: number): LiveSnapshot {
  return {
    session: { id, harness, nativeId: `native-${id}`, cwd: "/tmp", connection: "connected", status: "ready", modes: [], currentMode: null, configOptions: [] },
    revision: 1, createdAt: 1, base, blocks, permissions: [], ...baseCoveredBlocks !== undefined && { baseCoveredBlocks },
    requests: [0, 1].map((n) => ({ id: requestId(n), text: `Ask ${n}`, attachments: [], status: "completed" as const, createdAt: 1 })),
  }
}

const versions = new HistoryVersions()

/**
 * `blocks` read by an owner's desk, which holds them from the first page, and by a watcher's, which holds the newest page
 * and pages back, or begins at any block: every desk names each reply alike. Then the same pages read cold, where the
 * journal lies. `opened` is where the newest page's reply opened.
 */
function pagesAgree(label: string, blocks: Entry[], opened: number) {
  const conversation = "00000000-0000-4000-9000-0000000000a1"
  const snapshot = snapshotOf(conversation, blocks)
  // The owner's desk holds all of it, read from the first page; the reply is one message, named by its first block.
  const owner = projectLive({ ...historyCapture("view", snapshot, versions, { blocks: 0, base: 0 }), session })
  const reply = owner.messages.filter((message) => message.role === "assistant").at(-1)!
  assert.equal(reply.id, `acp-assistant-${opened}`, `${label}: the long reply is named by the block that opened it`)
  const ownerNames = new Set(names(owner.messages))

  // A watcher holds the newest page, which begins inside the reply.
  let watcher = historyCapture("view", snapshot, versions)
  assert.ok(watcher.history!.blockStart > opened, `${label}: the newest page begins inside the long reply`)
  assert.equal(watcher.history!.replyOpened, opened, `${label}: the host says where that reply opened`)
  assert.deepEqual(names(projectLive({ ...watcher, session }).messages), [reply.id], `${label}: the watcher names the reply as the owner does`)

  // Paging back, the window begins on each page in turn, inside the reply or at its start: always the same name.
  let pages = 0
  while (watcher.history!.before) {
    const page = historyPage("view", snapshot, watcher.history!.before, versions)
    watcher = prependLiveHistory(watcher, page)
    const drawn = names(projectLive({ ...watcher, session }).messages)
    assert.ok(drawn.every((id) => ownerNames.has(id)), `${label}, page ${pages}: every message is named as the owner names it`)
    assert.ok(drawn.includes(reply.id), `${label}, page ${pages}: the reply keeps its name`)
    pages++
  }
  assert.ok(pages >= 4, `${label}: the reply spans several pages`)
  assert.deepEqual(names(projectLive({ ...watcher, session }).messages), names(owner.messages), `${label}: paged back to the start, the watcher holds what the owner does`)

  // A window read from a block inside the reply (a window that let earlier pages go, read again from where it begins).
  for (const from of [opened + 1, Math.floor((opened + blocks.length) / 2), blocks.length - 3]) {
    const read = historyCapture("view", snapshot, versions, { blocks: from, base: 0 })
    const drawn = names(projectLive({ ...read, session }).messages)
    assert.ok(drawn.every((id) => ownerNames.has(id)), `${label}: a window read from block ${from} names each message as the owner does: ${drawn.slice(0, 3)}`)
  }

  // A page that begins at a block drawing nothing, inside the reply, names the reply the same.
  const unread = blocks.findLastIndex((block) => block.type === "unread")
  const fromUnread = historyRange("view", snapshot, { blocks: unread, base: 0 }, { blocks: blocks.length, base: 0 }, versions)
  assert.equal(fromUnread.history.blockStart, unread)
  assert.equal(projectLive({ ...snapshot, blocks: fromUnread.blocks, history: fromUnread.history, session }).messages[0]!.id, reply.id, `${label}: read from the first block that draws`)

  // The same pages read cold, where the journal lies: the same reply openers, read from its rows.
  const root = mkdtempSync(join(tmpdir(), "mako-long-reply-"))
  try {
    const journal = new LiveJournal(root, conversation)
    journal.commit(snapshot)
    journal.close()
    const cold = ColdJournal.open(root, conversation)
    assert.ok(cold, "the journal opens cold")
    try {
      let before: LiveHistoryCursor | null = { blocks: blocks.length, base: 0 }
      while (before) {
        const warm = historyPage("view", snapshot, before, versions)
        const read = historyPage("view", { ...cold.snapshot, blocks: [] }, before, versions, cold)
        assert.equal(read.history.replyOpened, warm.history.replyOpened, `${label}: cold page at ${before.blocks} says where its reply opened`)
        before = read.history.before
      }
      // A page read again, from the rows the first read kept.
      assert.equal(cold.replyOpened(blocks.length - 1, 0), opened)
      assert.equal(cold.replyOpened(unread, 0), undefined, "a block drawing nothing draws in no reply")
      const short = blocks.findIndex((block) => block.id === "t-0")
      assert.equal(cold.replyOpened(short, 0), short, "a reply opened by its own block")
    } finally {
      cold.close()
    }
    // Read as a window's first read reads it: the long reply's rows in steps, stopping between them, then the page at once.
    const stepped = ColdJournal.open(root, conversation)!
    try {
      const steps = stepped.repliesOpenedSteps(blocks.length - PAGE_ITEMS, blocks.length, 0)
      let stops = 0
      while (!steps.next().done) stops++
      assert.ok(stops > 0, "a reply longer than a step is read in steps")
      const page = historyPage("view", { ...stepped.snapshot, blocks: [] }, { blocks: blocks.length, base: 0 }, versions, stepped)
      assert.equal(page.history.replyOpened, opened, `${label}: and the page reads where it opened from what the steps read`)
    } finally {
      stepped.close()
    }
    // Its indexes built from a walk, as a reader thread builds them at its first cold open: where each block's reply
    // opened is looked up from the reply index's few lines, and is where the rows and memory say, from any block.
    const db = new DatabaseSync(join(root, `${conversation}.sqlite`))
    try {
      db.exec("BEGIN")
      const scan = coldScan(db)
      db.exec("COMMIT")
      assert.ok(buildTurnIndex(db, scan), "the walk builds the indexes")
      assert.ok(scan.replies.length < 100, `${label}: the reply index holds a few lines (${scan.replies.length}) of ${blocks.length} blocks`)
      // A host and its writer's thread keep the index line by line as they write each block: the same lines.
      const written = blocks.flatMap((block, id) => {
        const row = replyRowOf(block)
        return row ? [{ id, type: row[0], model: row[1], usage: row[2], retries: row[3] }] : []
      })
      assert.deepEqual(written, scan.replies, `${label}: a writer's lines are the walk's`)
    } finally {
      db.close()
    }
    const indexed = ColdJournal.open(root, conversation)!
    try {
      for (const from of [0, 2, Math.floor(blocks.length / 2)])
        for (let index = 0; index < blocks.length; index++)
          assert.equal(indexed.replyOpened(index, from), replyOpened((at) => blocks[at], index, from), `${label}: the indexed opener of block ${index} from ${from}`)
      let before: LiveHistoryCursor | null = { blocks: blocks.length, base: 0 }
      while (before) {
        const read = historyPage("view", { ...indexed.snapshot, blocks: [] }, before, versions, indexed)
        assert.equal(read.history.replyOpened, historyPage("view", snapshot, before, versions).history.replyOpened)
        before = read.history.before
      }
    } finally {
      indexed.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

pagesAgree("a long reply", longTurn(400), 3)
// A provider's retries inside the reply leave it open, on every desk and in the journal's rows.
pagesAgree("retries inside it", longTurn(400, { retries: true }), 3)
// The turn's usage ends a reply: the one after it opens on the next block, and no page reads back past it.
const ended = longTurn(400, { endsAt: 60 })
pagesAgree("a reply ended inside the turn", ended, ended.findIndex((block) => block.id === "th-61"))
// A marker ends the reply before it, and one naming its model opens another, each with plain blocks on either side.
const marked = longTurn(400, { markedAt: 40 })
pagesAgree("a reply a marker ended", marked, marked.findIndex((block) => block.id === "th-40"))
const named = longTurn(400, { namedAt: 50 })
pagesAgree("a reply opened by naming its model", named, named.findIndex((block) => block.id === "th-50"))
// A marker in the turn before: the prompt between it and the long reply is the nearer line, and ends the walk back.
const afterMarker = longTurn(400)
afterMarker.splice(1, 0, { type: "event", id: "note-first", label: "Context compacted" })
pagesAgree("a long reply after a turn with a marker", afterMarker, afterMarker.findIndex((block) => block.id === "th-0"))

// A watcher on the newest page of a turn still running, which begins inside its long reply: each batch redraws only
// the tail (`projectLive` with the projection before), and the reply keeps the name the page gave it.
{
  const blocks = longTurn(400)
  const running = { status: "running" as const, harness }
  const watcher = historyCapture("view", { ...snapshotOf("streaming", blocks), session: { ...snapshotOf("streaming", blocks).session, status: "running" } }, versions)
  let projection = projectLive({ ...watcher, session: running })
  assert.deepEqual(names(projection.messages), ["acp-assistant-3"])
  let held = watcher.blocks
  for (let step = 0; step < 3; step++) {
    held = [...held, { type: "text", id: `streamed-${step}`, text: `Streamed ${step}.` }]
    projection = projectLive({ ...watcher, blocks: held, history: { ...watcher.history!, blockEnd: watcher.history!.blockStart + held.length }, session: running }, projection)
    assert.deepEqual(names(projection.messages), ["acp-assistant-3"], `batch ${step}: the streaming reply keeps its name`)
  }
}

// A window that pages back takes the place each page says its first reply opened, and nothing of the one it held before
// (`begunAt`): a page whose first block opens its own reply says none.
{
  const window = { token: "view", blockStart: 900, blockEnd: 1_000, turnStart: 2, earlierRequests: [], before: { blocks: 800, base: 0 },
    replyOpened: 3, baseReplyOpened: { at: 1, id: "opener" } }
  const begun = begunAt(window, { blockStart: 800, turnStart: 2, before: { blocks: 700, base: 0 } })
  assert.equal(begun.replyOpened, undefined, "a page that opens its own reply keeps no opener from the window before")
  assert.equal(begun.baseReplyOpened, undefined)
  assert.equal(begun.blockEnd, 1_000, "the window still ends where it did")
  assert.equal(begunAt(window, { blockStart: 800, turnStart: 2, before: null, replyOpened: 5 }).replyOpened, 5)
}

// A base page beginning inside a reply of the record: named by the record's entry that opened it.
const recordEntries: Entry[] = [
  { type: "user", id: "r-u", text: "Ask 0" },
  { type: "thinking", id: "r-th", text: "Thinking", model: "gpt-fixture" },
  ...Array.from({ length: 300 }, (_, n): Entry => n % 2
    ? { type: "text", id: `r-t-${n}`, text: `Recorded step ${n}.` }
    : { type: "tool", id: `r-call-${n}`, name: "Bash", status: "completed", input: "{}", output: "ok" }),
]
const page: ThreadPage = { ref: { harness, nativeId: "native-record", path: "/tmp/record.jsonl" }, entries: recordEntries, start: 0, total: recordEntries.length, hasEarlier: false }
const recorded = snapshotOf("recorded", [], page, 0)
const ownerBase = projectLive({ ...historyCapture("view", recorded, versions, { blocks: 0, base: 0 }), session })
assert.equal(ownerBase.messages.at(-1)!.id, "native-assistant-r-th", "the record's reply is named by its opener's id")
let watcherBase = historyCapture("view", recorded, versions)
assert.ok(watcherBase.base!.start > 1, "the newest base page begins inside the reply")
assert.deepEqual(watcherBase.history!.baseReplyOpened, { at: 1, id: "r-th" })
assert.equal(projectLive({ ...watcherBase, session }).messages[0]!.id, "native-assistant-r-th", "the watcher names it alike")
while (watcherBase.history!.before) {
  watcherBase = prependLiveHistory(watcherBase, historyPage("view", recorded, watcherBase.history!.before, versions))
  assert.ok(names(projectLive({ ...watcherBase, session }).messages).includes("native-assistant-r-th"))
}
assert.deepEqual(names(projectLive({ ...watcherBase, session }).messages), names(ownerBase.messages))

console.log("long reply names: ok")
