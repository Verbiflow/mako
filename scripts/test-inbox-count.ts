/**
 * The Inbox's one count: the page's "N need you" and the rail's Inbox count are `inboxCount`, which takes the Inbox's
 * asks and the Apex plan lines waiting on the person, the two lists the page shows under Needs you. A plan's to-do
 * once went uncounted in the rail while the page listed it, so the page said 6 and the rail 4.
 */
import assert from "node:assert/strict"
import type { ApexEntry } from "@mako/host/contracts/apexes"
import { planAsksOf } from "@/state/apexes"
import { inboxCount, inboxModel, type InboxAsk, type InboxModel } from "@/state/inbox"
import { finDefaultsStore } from "@/state/fin-defaults"
import { threadsStore } from "@/state/thread-store"
import { setupStore } from "@/state/setup"
import { acpStore } from "@/state/acp"
import type { AcpState, LiveAcpConversation } from "@/state/acp-state"
import type { LiveRequest } from "@/lib/types"

const apex: ApexEntry = { thread: "0b9c7f1e-4a3d-4c55-9a51-7d2f3e8c1a20", name: "Mobile polish", handle: "mobile-polish", createdAt: 0, from: "new", by: "person" }
const plan = `# Mobile polish

## Now

- [ ] fin:sheet sheet motion on iPad

## Waiting on you

- [ ] Merge the phone case once it's green
- [x] Pick the icon
- [ ] Which group gets the 0.9 build? [Internal | Beta testers]

## Blocked
`

const waiting = (key: string): InboxAsk => ({ kind: "waiting", key, title: key, harness: "codex", question: "Waiting for you", since: 0, open: { kind: "conversation", key } })
const model: InboxModel = { asks: [waiting("a"), waiting("b"), waiting("c"), waiting("d")], toRead: [] }

const plans = planAsksOf([apex], { [apex.thread]: plan })
assert.deepEqual(
  plans.map((ask) => ask.text),
  ["Merge the phone case once it's green", "Which group gets the 0.9 build? [Internal | Beta testers]"],
  "the plan's open lines under Waiting on you, its done line left out"
)
assert.equal(inboxCount(model, plans), 6, "four asks and two plan lines need the person, on the page and in the rail")
assert.equal(inboxCount(model, []), 4, "an Apex whose plan isn't read yet adds nothing")
assert.equal(inboxCount({ asks: [], toRead: [] }, plans), 2, "plan lines alone still count")
assert.equal(planAsksOf([apex], {}).length, 0, "no plan, no lines")

// A Thread of its own held by its plan's limit, under Ask me: the host raises no notice for one with no Fins, so the
// Inbox says it; under Wait for the reset it waits quietly; a short throttle never needs the person.
{
  const until = Date.now() + 3_600_000
  const held = (limit: "plan" | "throttle"): LiveRequest => ({ id: "11111111-1111-4111-8111-111111111111", text: "Keep going.", attachments: [], status: "held", retry: { at: until, until, attempt: 1, since: 0, cause: "rate-limited", reason: "usage limit", limit } })
  // SAFETY: a window's state reduced to the one conversation the Inbox reads here.
  const state = (limit: "plan" | "throttle"): AcpState => ({ ...acpStore.get(), activeKey: null, conversations: { solo: { kind: "live", key: "solo", harness: "claude", title: "Solo", updatedAt: 0, session: { connection: "connected", status: "ready" }, requests: [held(limit)] } as LiveAcpConversation } })
  const read = (limit: "plan" | "throttle") => inboxModel(state(limit), threadsStore.get(), setupStore.get()).asks.filter((ask) => ask.key === "limit:solo")
  assert.equal(read("plan").length, 1, "under Ask me, the held Thread needs the person")
  assert.match(read("plan")[0]!.question, /^Its account is out until .+: continue on another, or wait$/)
  assert.equal(read("throttle").length, 0, "a throttle clears by itself")
  // SAFETY: the reading reduced to the choice the Inbox reads.
  finDefaultsStore.set({ reading: { onRunOut: "wait" } as never })
  assert.equal(read("plan").length, 0, "under Wait for the reset it waits quietly")
}

console.log("PASS: the Inbox's count is its asks and the Apex plan lines waiting on the person, and a Thread held by its limit under Ask me")
