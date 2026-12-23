import assert from "node:assert/strict"
import { setTimeout as delay } from "node:timers/promises"
import type { Thread, ThreadPage, ThreadRef } from "@mako/sessions"
import type { LiveSnapshot, LiveSummary } from "@mako/host/contracts/live-conversations"
import { threadHistoryTools } from "@mako/host/conversations/thread-history"

/**
 * The history tool reads a resumed native session whole when the conversation's page holds only its latest turns, and
 * keeps it for the next call: a reader paging through it asks again within seconds. Kept for the host's life, four such
 * sessions held up to 256M characters, about 400 MB of heap. One no call has read for a while is let go.
 */
const path = "/Users/someone/native/session.jsonl"
const ref: ThreadRef = { harness: "test-alpha", nativeId: "native-1", path, title: "Earlier work", cwd: "/Users/someone/work", bytes: 10 }
const entries = Array.from({ length: 6 }, (_, n) => n % 2 ? { type: "text" as const, id: `t${n}`, text: `answer ${n}` } : { type: "user" as const, id: `u${n}`, text: `question ${n}` })
const whole: Thread = { ref, entries }
// The conversation's page: the record's last turn, the turns before it read from the record whole.
const base: ThreadPage = { ref, entries: entries.slice(4), start: 4, total: 6, hasEarlier: true, translator: "build-1" }
const id = "11111111-1111-4111-8111-111111111111"
const session: LiveSnapshot["session"] = { id, harness: "test-alpha", cwd: "/Users/someone/work", status: "ready", connection: "hibernated", modes: [], currentMode: null, configOptions: [], title: "Resumed" }
const snapshot: LiveSnapshot = { session, revision: 1, epoch: "e", createdAt: 1, base, blocks: [], permissions: [], requests: [] }
const summary: LiveSummary = { session, createdAt: 1, revision: 1 }

let opens = 0
const tools = threadHistoryTools({
  conversations: () => [summary],
  snapshot: async () => snapshot,
  store: () => null,
  catalog: {
    list: () => [ref],
    ref: (asked) => (asked === path ? ref : undefined),
    open: async () => {
      opens++
      return whole
    },
    entry: async () => null,
  },
  openedIdleMs: 200,
})
const read = () => tools.answer(id, { action: "read", turns: "1-3" })

assert.match(await read(), /question 0/, "the turns before the page come from the record read whole")
assert.equal(opens, 1)
await delay(100)
await read()
await delay(100)
await read()
assert.equal(opens, 1, "calls a little apart share one read of the record")
await delay(400)
await read()
assert.equal(opens, 2, "a record no call read for a while was let go, and is read again")
console.log("History opened records: kept between calls a little apart, let go once idle")
