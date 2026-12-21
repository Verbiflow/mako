// The person's waiting line (`turn-wait-line.tsx`): its words with the time a wait runs to, each item ticked off as
// it's met, and Stop waiting its only action. Drawn through the production component.
import assert from "node:assert/strict"
import { renderToStaticMarkup } from "react-dom/server"
import { TurnWaitLineView, WaitLine } from "../src/components/viewer/turn-wait-line"
import { acpStore, type LiveAcpConversation } from "../src/state/acp"
import { waitLineWords, waitUntilWords } from "../src/state/turn-wait-line"
import { turnWaitLine, type TurnWaitLine } from "@mako/host/contracts/turn-waits"

const zone = "America/Los_Angeles"
// Mon 2026-11-16 10:00 in Los Angeles.
const now = Date.parse("2026-11-16T18:00:00Z")
assert.equal(waitUntilWords(Date.parse("2026-11-16T23:30:00Z"), now, "en-US", zone), "until 3:30 PM", "today: the time alone")
assert.equal(waitUntilWords(Date.parse("2026-11-17T17:00:00Z"), now, "en-US", zone), "until Tue 9:00 AM", "within the week: its weekday")
assert.equal(waitUntilWords(Date.parse("2026-11-23T17:00:00Z"), now, "en-US", zone), "until Nov 23, 9:00 AM", "beyond: its date")
assert.equal(waitLineWords({ description: "Waiting for CI on #412", endsBy: Date.parse("2026-11-17T17:00:00Z") }, now, "en-US", zone), "Waiting for CI on #412 · until Tue 9:00 AM")
assert.equal(waitLineWords({ description: "Waiting for CI on #412" }, now), "Waiting for CI on #412", "no time, no until")

const line: TurnWaitLine = {
  wait: "w1",
  description: "Waiting for CI on #412",
  items: [{ words: "acme/app#412 checks", met: true }, { words: "fin:docs", met: false }],
  returnWhen: "all",
}
const drawn = renderToStaticMarkup(<WaitLine conversation="c1" line={line} />)
assert.match(drawn, /data-turn-wait-line/)
assert.match(drawn, /Waiting for CI on #412/)
assert.match(drawn, /data-turn-wait-item="met"[^>]*>.*acme\/app#412 checks/, "a met item is ticked off")
assert.match(drawn, /data-turn-wait-item="pending"[^>]*>.*fin:docs/, "one still pending isn't")
assert.match(drawn, /Wakes when all are met/)
assert.equal(drawn.match(/<button/g)?.length, 1, "one action")
assert.match(drawn, /data-turn-wait-stop[^>]*>Stop waiting</, "Stop waiting")
// A command and a condition, in the person's words: what runs, where, and what has to pass.
const scripted = turnWaitLine({
  id: "w3", thread: "t1", conversation: "c1", description: "Waiting for the build", returnWhen: "any", createdAt: now, met: {}, state: "armed",
  items: [
    { kind: "process", job: "j1", command: "npm run build", device: "Studio PC" },
    { kind: "condition", script: "curl -sf https://example.com/health", said: "curl -sf https://example.com/health", every: 5 },
  ],
})
assert.deepEqual(scripted?.items.map((item) => item.words), ["npm run build on Studio PC", "until “curl -sf https://example.com/health” passes"])
assert.match(renderToStaticMarkup(<WaitLine conversation="c1" line={scripted!} />), /Stop waiting<[^]*npm run build on Studio PC[^]*until “curl/)
const timeOnly = renderToStaticMarkup(<WaitLine conversation="c1" line={{ wait: "w2", description: "Waiting overnight", items: [], returnWhen: "any", endsBy: now + 3600_000 }} />)
assert.doesNotMatch(timeOnly, /data-turn-wait-item/, "a wait on a time alone lists nothing")
assert.match(timeOnly, /Waiting overnight · until /)
// The transcript's end draws the line while the live conversation's agent waits, and none once the host's next
// snapshot says the wait ended (fired, moved, or the person's Stop waiting).
const LIVE = "31111111-1111-4111-8111-111111111111"
const live: LiveAcpConversation = {
  key: LIVE, draftKey: LIVE, kind: "live", harness: "claude", cwd: "/disposable", blocks: [], queued: [], hiddenUserPrompt: null,
  createdAt: 1, updatedAt: 1, permission: null, sending: false, canceling: false,
  control: { activeBindingId: LIVE, bindings: [], merges: [], transfers: [], actions: [] },
  session: { id: LIVE, harness: "claude", cwd: "/disposable", connection: "connected", status: "ready", modes: [], currentMode: null, configOptions: [] },
}
acpStore.set({ activeKey: LIVE, conversations: { [LIVE]: { ...live, turnWait: line } } })
assert.match(renderToStaticMarkup(<TurnWaitLineView />), /data-turn-wait-line[^]*Waiting for CI on #412/, "an armed wait draws its line")
acpStore.set({ activeKey: LIVE, conversations: { [LIVE]: live } })
assert.equal(renderToStaticMarkup(<TurnWaitLineView />), "", "no wait, no line: it clears by itself")
process.stdout.write("turn wait line: words and its time, items ticked off as met, Stop waiting its one action, gone with the wait\n")
