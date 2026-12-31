import assert from "node:assert/strict"
import { renderToStaticMarkup } from "react-dom/server"
import { applyLiveSnapshot, applyLiveBatch } from "../src/state/live-recovery"
import { acpStore, activeLiveAcp } from "../src/state/acp-state"
import { readingLive, receivingLive } from "../src/state/live-door"
import { failAroundTheDoor } from "./live-door-watch"
import { stagePrompt, removePendingPrompt } from "../src/state/acp-pending"
import { beginStart } from "../src/state/acp-start"
import { personNow } from "../src/state/screen-origin"
import { autoContinuePending, continueTurnPrompt, foldedPromptParts, promptDelivery, recoverableRequests, recoveriesByPlace, makoPrompts, queuedNotThePerson, savedMakoPrompt, turnStopLabel, turnStops, turnWords } from "../src/state/prompt-delivery"
import { foldedSeparator } from "@mako/host/contracts/live-conversations"
import { FROM_AGENTS, fromAgent, YOUR_LEAD } from "@mako/host/contracts/children"
import { pullWakeNote } from "@mako/host/contracts/pull-waits"
import { APEX_NOTE_PREFIX } from "@mako/host/contracts/apexes"
import { autoContinueCandidate, crashedChildTurn, savedContinuation } from "@mako/host/contracts/turn-continuation"
import { classifyProviderFailure, providerTextEvidence } from "@mako/host/contracts/provider-failure"
import { failureAfterRetry, GIVE_UP_MS, nextRetry } from "@mako/host/contracts/delivery-retry"
import { usageLimitWait, usageLimitSources } from "../src/state/usage-limit-wait"
import { withoutWaitingLimitNotes } from "../src/lib/exchanges"
import { ProducedNotice } from "../src/components/composer/composer-notices"
import { useLimitContinueNotice, useAccountLimitNotice } from "../src/components/composer/account-notice"
import { useFailureNotice } from "../src/components/viewer/failure-notice"
import { FailureRow } from "../src/components/transcript/failure-row"
import { useCopyLine } from "../src/components/composer/copy-notice"
import { PromptQueue } from "../src/components/composer/prompt-queue"
import { draftsStore } from "../src/state/drafts"
import { editStanding, queuedBody, queuedEditKey } from "../src/state/queued-edit"
import { projectLive } from "../src/state/live-projection"
import { agentActivity } from "../src/state/agent-activity"
import type { LiveSnapshot, LiveRequest } from "../src/lib/types"
import type { Entry } from "@mako/sessions/entries"
// What the window's own code writes of a conversation goes through the door (`receiveLive`), or the suite fails.
failAroundTheDoor(acpStore, receivingLive, readingLive)
/** The pencil, which these renders never press. */
const noEdit = async () => {}

const id = "11111111-1111-4111-8111-111111111111"
const request: LiveRequest = {
  id: "22222222-2222-4222-8222-222222222222",
  text: "Review the routing changes.",
  attachments: [],
  status: "queued",
}
const snapshot: LiveSnapshot = {
  session: {
    id,
    harness: "claude",
    cwd: "/disposable",
    connection: "connected",
    status: "ready",
    modes: [],
    currentMode: null,
    configOptions: [],
  },
  revision: 1,
  createdAt: 1,
  base: null,
  blocks: [],
  requests: [],
  permissions: [],
}
function current() {
  const live = activeLiveAcp(acpStore.get())
  assert.ok(live)
  return live
}
acpStore.set({ activeKey: id })
applyLiveSnapshot(snapshot)
{
  const previous = acpStore.get().conversations
  const live = current()
  const now = Date.now()
  function Notice() {
    const copy = useCopyLine()
    return <span>{copy?.line.description} {copy?.line.fix}</span>
  }
  const notice = (partial: boolean, draftOnly = false) => {
    const copy = partial ? { at: now - 180 * 60_000, partial: true as const } : { at: now }
    acpStore.set({ conversations: { ...previous, [id]: { ...live, elsewhere: "Studio", sessionId: draftOnly ? undefined : "session",
      copy, quietSince: now - 5 * 60_000, movedAt: now, quietWhy: "quit" } } })
    return renderToStaticMarkup(<Notice />)
  }
  assert.match(notice(true), /Earlier messages are on Studio.*seen 5m ago.*copy from 3h ago.*Open Mako on Studio/)
  assert.match(notice(true, true), /Earlier messages are on Studio.*Keep a draft/)
  assert.match(notice(false), /History is unavailable here.*queue text.*seen 5m ago/)
  assert.doesNotMatch(notice(false, true), /queue text|copy from/)
  acpStore.set({ conversations: previous })
}
stagePrompt(id, request)
const optimistic = current().projection?.messages[0]
assert.equal(
  optimistic?.blocks[0]?.type === "text"
    ? optimistic.blocks[0].text
    : undefined,
  request.text
)
assert.equal(promptDelivery(current()).queued.length, 0)
assert.equal(
  renderToStaticMarkup(<PromptQueue onEdit={noEdit} />),
  "",
  "An idle send has no queue UI before any host call"
)
applyLiveSnapshot({
  ...snapshot,
  revision: 2,
  session: { ...snapshot.session, status: "starting", connection: "starting" },
  requests: [request],
})
assert.equal(current().projection?.messages.length, 1)
assert.equal(current().projection?.messages[0]?.id, optimistic?.id)
assert.equal(current().pendingPrompts?.length, 0)
assert.equal(
  renderToStaticMarkup(<PromptQueue onEdit={noEdit} />),
  "",
  "Provider startup must not become a queued-message card"
)
applyLiveBatch({
  id,
  revision: 3,
  updates: [{ kind: "user", requestId: request.id, text: request.text }],
  requests: [{ ...request, status: "dispatching" }],
  session: { ...snapshot.session, status: "running" },
})
assert.equal(current().projection?.messages.length, 1)
assert.equal(
  current().projection?.messages[0]?.id,
  optimistic?.id,
  "Host acknowledgment preserves the message identity"
)
const second = {
  ...request,
  id: "33333333-3333-4333-8333-333333333333",
  text: "Also check keyboard navigation.",
}
stagePrompt(id, second)
assert.equal(
  current().projection?.messages.length,
  1,
  "A follow-up cannot split the active answer"
)
assert.equal(promptDelivery(current()).queued[0]?.id, second.id)
const queue = renderToStaticMarkup(<PromptQueue onEdit={noEdit} />)
assert.match(queue, /Up next/)
assert.match(queue, /Also check keyboard navigation/)
assert.match(queue, /Edit queued message/)
assert.match(queue, /Remove queued message/)
assert.doesNotMatch(queue, /<textarea/, "a queued message is edited in the composer, never in its row")
removePendingPrompt(id, second.id)
assert.equal(promptDelivery(current()).queued.length, 0)
assert.equal(
  current().projection?.messages.length,
  1,
  "A refused follow-up removes only its own optimistic row"
)
const starting = beginStart(personNow(), {
  harness: "claude",
  cwd: "/disposable",
  blocks: [{ type: "user", text: "First prompt", requestId: request.id }],
  hiddenUserPrompt: null,
})
assert.equal(
  starting.projection?.messages.length,
  1,
  "Fresh conversations show their prompt synchronously"
)
// Epochs: a batch numbered by another host generation is not merged onto
// state built by this one, whatever its revision says; a snapshot from the
// new epoch replaces the state outright and later batches follow it. Host
// starts as a host names them: a generation one past the last on one data root.
acpStore.set({ activeKey: id })
applyLiveSnapshot({ ...snapshot, revision: 3, epoch: "g1.promptroot.a", requests: [{ ...request, status: "dispatching" }] })
assert.equal(current().epoch, "g1.promptroot.a")
applyLiveBatch({
  id,
  revision: 4,
  epoch: "g2.promptroot.b",
  updates: [{ kind: "text", text: "from another host" }],
})
assert.equal(current().revision, 3, "a batch from another epoch is ignored, not merged")
assert.equal(current().epoch, "g1.promptroot.a")
applyLiveSnapshot({
  ...snapshot,
  revision: 1,
  epoch: "g2.promptroot.b",
  requests: [{ ...request, status: "uncertain", interruption: { reason: "host-crashed", at: 5 } }],
})
assert.equal(current().epoch, "g2.promptroot.b", "a snapshot from a new epoch replaces the state even at a lower revision")
assert.equal(current().revision, 1)
applyLiveBatch({ id, revision: 2, epoch: "g2.promptroot.b", updates: [{ kind: "text", text: "continues" }] })
assert.equal(current().revision, 2, "the new epoch's own batches apply")
applyLiveBatch({ id, revision: 3, updates: [{ kind: "text", text: "unstamped" }] })
assert.equal(current().revision, 3, "an unstamped batch (an older host) still applies by revision")

// Turn stops: the newest turn Mako cut short offers to be continued while the
// session is idle; a user's Stop and older turns do not.
const stopped: LiveRequest = { ...request, id: "44444444-4444-4444-8444-444444444444", status: "interrupted", interruption: { reason: "stopped", at: 1 } }
const quit: LiveRequest = { ...request, id: "55555555-5555-4555-8555-555555555555", status: "interrupted", interruption: { reason: "host-quit", at: 2 } }
const crashed: LiveRequest = { ...request, id: "66666666-6666-4666-8666-666666666666", status: "uncertain", interruption: { reason: "host-crashed", at: 3 } }
const legacy: LiveRequest = { ...request, id: "77777777-7777-4777-8777-777777777777", status: "interrupted" }
const unconfirmed: LiveRequest = { ...request, id: "88888888-8888-4888-8888-888888888888", status: "uncertain" }
{
  const stops = turnStops([stopped, quit, crashed], false)
  assert.deepEqual(stops.get(stopped.id), { reason: "stopped", continuable: false, automatic: false })
  assert.deepEqual(stops.get(quit.id), { reason: "host-quit", continuable: false, automatic: false }, "only the newest turn is continued")
  assert.deepEqual(stops.get(crashed.id), { reason: "host-crashed", continuable: true, automatic: false })
  assert.equal(turnStops([stopped, quit, crashed], true).get(crashed.id)?.continuable, false, "nothing is offered while a turn runs")
  assert.deepEqual(turnStops([quit], false).get(quit.id), { reason: "host-quit", continuable: true, automatic: false })
  assert.deepEqual(turnStops([stopped], false).get(stopped.id), { reason: "stopped", continuable: false, automatic: false }, "a user's Stop is not offered")
  assert.deepEqual(turnStops([legacy], false).get(legacy.id), { reason: "stopped", continuable: false, automatic: false }, "an older journal's interrupted request is a plain Stop")
  assert.equal(turnStops([unconfirmed], false).has(unconfirmed.id), false, "an unconfirmed delivery is not a stopped turn")
  assert.equal(turnStops([crashed, { ...request, status: "canceled" }], false).get(crashed.id)?.continuable, true, "a canceled request after it does not hide the offer")
  // A provider that ended the turn on its own dropped connection: continuable,
  // named for the provider, and its Continue prompt says what dropped.
  const dropped: LiveRequest = {
    ...request,
    id: "99999999-9999-4999-8999-999999999999",
    status: "interrupted",
    interruption: { reason: "connection-lost", at: 4 },
    failure: "network",
    error: "RetriableError: [canceled] http/2 stream closed with error code CANCEL (0x8)",
  }
  assert.deepEqual(turnStops([quit, dropped], false).get(dropped.id), { reason: "connection-lost", continuable: true, automatic: false })
  assert.equal(turnStopLabel("connection-lost", "Cursor"), "The connection to Cursor dropped")
  assert.equal(turnStopLabel("host-quit", "Cursor"), "Interrupted when Mako quit")
  assert.match(continueTurnPrompt("connection-lost", "mako"), /previous turn ended before you finished it.*Mako sent this on its own/)
  assert.match(continueTurnPrompt("host-quit", "person"), /Mako closed.*The person asked you to pick it up/)
  // A handoff names the background work it stopped, and a saved conversation still knows the words as Mako's.
  const stoppedWork = continueTurnPrompt("handed-off", "mako", ["npm run dev", `node -e "${"x".repeat(300)}"`, ...Array.from({ length: 8 }, (_, index) => `task ${index}`)])
  assert.match(stoppedWork, /stopped your work to hand this conversation.*stopped what you had left running in the background: `npm run dev`; `node -e "x+…`; .*; and 2 more\. Start again whatever of it you still need\. Mako sent this on its own/)
  assert.deepEqual(savedContinuation(stoppedWork), { reason: "handed-off", sender: "mako" })
  assert.equal(savedContinuation(stoppedWork.replace("Start again", "Do not start")), undefined, "words of anyone else's between Mako's aren't Mako's")
  assert.equal(savedMakoPrompt(stoppedWork), undefined, "a continuation opens no turn of its own: it goes on in the one it continues")
  assert.ok(!recoverableRequests({ requests: [dropped], blocks: [{ type: "user" as const, requestId: dropped.id, text: "", attachments: [] }] }).length, "a dropped turn on screen is the footer's, not the panel's")
  // While the host has scheduled its own continuation, the footer offers
  // nothing and the thread is still a working one; once Mako's continuation
  // is in the list, it is known as Mako's and the dropped turn is not newest.
  const scheduled: LiveRequest = { ...dropped, interruption: { reason: "connection-lost", at: 4, autoContinue: { at: 6_000 } } }
  assert.deepEqual(turnStops([quit, scheduled], false).get(scheduled.id), { reason: "connection-lost", continuable: false, automatic: true })
  assert.equal(autoContinuePending([quit, scheduled]), true)
  assert.equal(autoContinuePending([quit, dropped]), false)
  assert.equal(autoContinuePending(undefined), false)
  const continuation: LiveRequest = {
    ...request,
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    status: "dispatching",
    text: continueTurnPrompt("connection-lost", "mako"),
    continues: { requestId: dropped.id, reason: "connection-lost", auto: true },
  }
  assert.equal(makoPrompts([quit, dropped, continuation]).size, 0, "Mako's continuation opens no turn of its own; the transcript knows it by its words")
  const manual: LiveRequest = { ...continuation, id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", text: continueTurnPrompt("connection-lost", "person"), continues: { requestId: dropped.id, reason: "connection-lost", auto: false } }
  assert.equal(makoPrompts([manual]).size, 0, "nor does the person's Continue turn")
  // Lists that name a request by its words name a continuation by the turn it continued: its words are Mako's.
  const asked: LiveRequest = { ...dropped, displayText: "Run the  suite\nand fix what fails" }
  assert.equal(turnWords([quit, asked, continuation], continuation), "Run the suite and fix what fails", "Mako's names the turn it continues")
  const bare: LiveRequest = { ...manual, continues: undefined }
  assert.equal(turnWords([quit, asked, { ...request, status: "canceled" }, bare], bare), "Run the suite and fix what fails", "the person's, with no link, the newest turn before it")
  assert.equal(turnWords([asked, continuation, { ...manual, continues: undefined }], { ...manual, continues: undefined }), "Run the suite and fix what fails", "a continuation of a continuation, the turn they both go on")
  assert.equal(turnWords([manual], manual), "", "with no turn before it, no words of the person's to name it by")
  assert.equal(turnWords([quit, asked], asked), "Run the suite and fix what fails", "anything else, its own words")
  const moved: LiveRequest = { ...request, id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", actor: { kind: "service", name: "workspace" } }
  assert.deepEqual([...makoPrompts([moved])], [[moved.id, { kind: "moved" }]], "the note after an agent's move is Mako's")
  const waitNote = "Mako: your wait \"CI on #412\" ended when this Thread moved here. If you still need it, call wait again."
  const waited: LiveRequest = { ...request, id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", text: waitNote, actor: { kind: "service", name: "turn-wait" } }
  assert.deepEqual([...makoPrompts([waited])], [[waited.id, { kind: "wait", line: "Your wait \"CI on #412\" ended when this Thread moved here. If you still need it, call wait again." }]], "a wait's note a move carried is Mako's")
  assert.deepEqual(savedMakoPrompt("Mako: the wait \"CI\" is over.\n- #412 checks: passed"), { kind: "wait", line: "The wait \"CI\" is over.", detail: "- #412 checks: passed" }, "read back by its words")
  assert.equal(savedMakoPrompt("Mako: the waiting room is full"), undefined, "words that only begin like one are the person's")
  {
    // A message several went as (`foldQueued`) is drawn as its parts, each as who wrote it, live and saved alike.
    const at = Date.parse("2026-11-16T08:00:00Z")
    const apexSays = (words: string) => `${fromAgent(YOUR_LEAD)}\n${words}`
    const pullNote = pullWakeNote("acme/app#12", "https://git.example.com/acme/app/pull/12", { kind: "merged" })
    const waitWords = "Mako: the wait \"CI\" is over.\n- #412 checks: passed"
    const kinds = (text: string) => foldedPromptParts(text)?.map((part) => part.kind)
    // Mako's note folded into its Apex's message: the Apex's card, then Mako's line, never inside the card.
    const apexFirst = `${apexSays("Land #12.")}${foldedSeparator("mako", at)}${pullNote}`
    assert.deepEqual(kinds(apexFirst), ["agent", "pull"])
    const card = foldedPromptParts(apexFirst)![0]!
    assert.ok(card.kind === "agent" && !card.raw.includes("Mako: PR"), "the Apex's card holds its own words only")
    // A pull note carrying its Apex's messages: Mako's line, then the Apex's card, never the person's prompt.
    const pullFirst = `${pullNote}${foldedSeparator("agent", at)}${apexSays("Then the docs.")}${foldedSeparator("same", at + 1)}${apexSays("And the changelog.")}`
    assert.deepEqual(kinds(pullFirst), ["pull", "agent", "agent"])
    const carrier: LiveRequest = { ...request, id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", text: pullFirst, actor: { kind: "service", name: "pull-watch" }, joined: [{ id: "x", at }, { id: "y", at }] }
    assert.equal(makoPrompts([carrier]).get(carrier.id), undefined, "a carrier is drawn as its parts, not classed whole as Mako's")
    // A wait's note carrying its Apex's message: the wait's line with its own detail, then the Apex's card.
    const waitFirst = `${waitWords}${foldedSeparator("agent", at)}${apexSays("Merge it.")}`
    const parts = foldedPromptParts(waitFirst)!
    assert.deepEqual(parts.map((part) => part.kind), ["wait", "agent"])
    assert.ok(parts[0]!.kind === "wait" && parts[0]!.detail === "- #412 checks: passed", "the wait's detail is its own, not the Apex's words")
    assert.equal(foldedPromptParts(apexSays("Alone.")), undefined, "a message that went alone isn't split")
    // The person's message carrying the rest: their words as theirs, then the Apex's card, then Fins' news as its own.
    const news = `${FROM_AGENTS}\n1 finished:\n  • "schema" (Codex) done:\n    Done: the schema checked.`
    const personFirst = `Use staging.${foldedSeparator("agent", at)}${apexSays("Docs too.")}${foldedSeparator("fins", at + 1)}${news}`
    const inbox = foldedPromptParts(personFirst)!
    assert.deepEqual(inbox.map((part) => part.kind), ["person", "agent", "agent"])
    assert.ok(inbox[0]!.kind === "person" && inbox[0]!.text === "Use staging.", "the person's words alone, first, as theirs")
    assert.ok(inbox[2]!.kind === "agent" && inbox[2]!.raw.startsWith(FROM_AGENTS) && !inbox[2]!.raw.includes("Docs too."), "Fins' news drawn as its own, apart from the Apex's card")
    assert.deepEqual(inbox.map((part) => part.at), [undefined, at, at + 1], "each folded part at its own time")
  }
  assert.deepEqual(turnStops([dropped, continuation], true).get(dropped.id), { reason: "connection-lost", continuable: false, automatic: false })
  assert.equal(autoContinueCandidate([dropped]), dropped, "the newest dropped turn is Mako's to continue")
  assert.equal(autoContinueCandidate([dropped, continuation]), undefined, "a turn already continued is not continued again")
  const droppedAgain: LiveRequest = { ...continuation, status: "interrupted", interruption: { reason: "connection-lost", at: 8 } }
  assert.equal(autoContinueCandidate([dropped, droppedAgain]), undefined, "one attempt per turn: a continuation that drops is the user's")
  assert.equal(autoContinueCandidate([dropped, { ...request, status: "canceled" }]), dropped, "a canceled request after it does not change the candidate")
  assert.equal(autoContinueCandidate([dropped, { ...request, status: "queued" }]), undefined, "a queued prompt behind it is the user's next word")
  assert.equal(autoContinueCandidate([quit]), undefined, "only a dropped connection or an exited provider earns an automatic continuation")
  // With restart continuation on, both an intentional exit and a crash are candidates; Stop and Off still stand.
  const now = 10 * 60_000
  const cut = (id: string, at: number, continues?: string): LiveRequest => ({
    ...request, id, status: "interrupted", interruption: { reason: "host-quit", at },
    ...continues && { continues: { requestId: continues, reason: "host-quit" as const, auto: true } },
  })
  const quitAt = cut("11111111-1111-4111-8111-000000000001", now - 1_000)
  assert.equal(autoContinueCandidate([quitAt], true, now), quitAt, "a turn Mako's exit cut short is continued after the restart")
  const crashCandidate: LiveRequest = { ...quitAt, status: "uncertain", interruption: { reason: "host-crashed", at: now } }
  assert.equal(autoContinueCandidate([crashCandidate], true, now), crashCandidate, "a crash is eligible under the default-on restart contract")
  assert.equal(autoContinueCandidate([crashCandidate], false, now), undefined, "explicit Off does not admit crash recovery")
  assert.equal(autoContinueCandidate([{ ...crashCandidate, pause: "stop" }], true, now), undefined, "a person's Stop still prevents crash recovery")
  assert.equal(autoContinueCandidate([dropped], true, now), dropped, "the restart flag adds to the dropped turns, it doesn't replace them")
  const chain = [quitAt]
  for (let index = 2; index <= 4; index++) chain.push(cut(`11111111-1111-4111-8111-00000000000${index}`, now - 60_000 + index, chain.at(-1)!.id))
  assert.equal(autoContinueCandidate(chain.slice(0, 2), true, now), chain[1], "Mako's continuation cut by the next restart goes on")
  assert.equal(autoContinueCandidate(chain.slice(0, 3), true, now), chain[2], "and the next")
  assert.equal(autoContinueCandidate(chain, true, now), undefined, "three in a row in five minutes is the loop guard: the fourth is the person's")
  assert.equal(autoContinueCandidate(chain, true, now + 5 * 60_000), chain[3], "continuations cut longer ago than five minutes no longer count")
  assert.equal(autoContinueCandidate([dropped, { ...droppedAgain }], true, now), undefined, "a dropped continuation stays the person's after a restart too")
  assert.equal(autoContinueCandidate(chain.slice(0, 2), false, now), undefined, "without the restart, Mako's exit is the person's")
  // A Fin's turn a crash cut short is Mako's to continue: its Apex waits on it, nobody presses Continue turn.
  const crashedAt = (id: string, at: number, continues?: string): LiveRequest => ({
    ...cut(id, at), status: "uncertain", interruption: { reason: "host-crashed", at },
    ...continues && { continues: { requestId: continues, reason: "host-crashed" as const, auto: true } },
  })
  const crashedFin = crashedAt("22222222-2222-4222-8222-000000000001", now - 1_000)
  assert.equal(crashedChildTurn([crashedFin], now), crashedFin, "a Fin's turn a crash cut short is continued")
  assert.equal(crashedChildTurn([crashedFin, { ...request, status: "held" }], now), crashedFin, "a message the crash held behind it doesn't hide it")
  assert.equal(crashedChildTurn([{ ...crashedFin, pause: "stop" }], now), undefined, "a turn a Stop reached before the crash stays stopped")
  assert.equal(crashedChildTurn([quitAt], now), undefined, "Mako's exit is the restart setting's, not this")
  assert.equal(crashedChildTurn([crashedFin, { ...continuation, continues: { requestId: crashedFin.id, reason: "host-crashed", auto: true } }], now), undefined, "a turn already continued is not continued again")
  const crashes = [crashedFin]
  for (let index = 2; index <= 4; index++) crashes.push(crashedAt(`22222222-2222-4222-8222-00000000000${index}`, now - 60_000 + index, crashes.at(-1)!.id))
  assert.equal(crashedChildTurn(crashes.slice(0, 3), now), crashes[2], "a continuation the next crash cut goes on")
  assert.equal(crashedChildTurn(crashes, now), undefined, "three in a row in five minutes is the loop guard")
  const exited: LiveRequest = { ...dropped, interruption: { reason: "provider-exited", at: 4 }, failure: "unknown", error: "Cursor's SDK process exited (code 70)" }
  assert.equal(autoContinueCandidate([exited]), exited, "a turn whose provider process died is Mako's to continue")
  assert.equal(turnStopLabel("provider-exited", "Cursor"), "Cursor stopped unexpectedly")
  assert.match(continueTurnPrompt("provider-exited", "mako"), /process stopped.*restarted/)
  assert.deepEqual(turnStops([quit, exited], false).get(exited.id), { reason: "provider-exited", continuable: true, automatic: false })
  const droppedStream = "stream disconnected before completion: error sending request for url"
  assert.equal(classifyProviderFailure(droppedStream, undefined, providerTextEvidence(droppedStream)).kind, "network", "Codex's native dropped stream is a dropped connection")
  assert.equal(classifyProviderFailure(droppedStream).kind, "unknown", "unmarked host prose does not attest to a native connection loss")
}
// The recovery panel lists a stopped turn only when the transcript does not show it.
{
  const visible = { requests: [crashed, quit, unconfirmed, legacy], blocks: [{ type: "user" as const, requestId: crashed.id, text: "", attachments: [] }] }
  const listed = recoverableRequests(visible).map((item) => item.id)
  assert.ok(!listed.includes(crashed.id), "a crash-interrupted turn on screen is the footer's, not the panel's")
  assert.ok(listed.includes(quit.id) && listed.includes(legacy.id), "stopped turns with no turn on screen stay reviewable")
  assert.ok(listed.includes(unconfirmed.id), "an unconfirmed delivery is always reviewable")
  // After a host restart the native base shows the turn and no delivered
  // block carries its id; the retained window still names it.
  const restored = recoverableRequests({ requests: [crashed, quit], blocks: [], history: { earlierRequests: [crashed.id] } }).map((item) => item.id)
  assert.deepEqual(restored, [quit.id], "a turn the native history shows is on screen; one that never reached the transcript stays reviewable")
  const empty = { requests: [], get blocks(): Entry[] { throw new Error("An empty recovery must not scan transcript blocks") } }
  assert.deepEqual(recoverableRequests(empty), [], "main's lazy history lookup survives wait suppression")
  const places = recoveriesByPlace(empty)
  assert.equal(places.onTurns.size, 0)
  assert.deepEqual(places.apart, [])
}
// A dispatched request's prompt is the host's to show. A long turn leaves it
// on an unloaded page; nothing stands in for it, with or without a window
// that names earlier prompts, and later messages wait behind it.
{
  const running: LiveRequest = { ...request, status: "dispatching" }
  const next: LiveRequest = { ...request, id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", text: "Next message", status: "queued" }
  const retry = { id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", text: "Retry", attachments: [] }
  const work = [{ type: "text" as const, text: "Tool output far below the prompt" }]
  for (const history of [undefined, { earlierRequests: [] }]) {
    for (const status of ["running", "ready", "starting"] as const) {
      const delivery = promptDelivery({ session: { status }, blocks: work, history, requests: [running, next] })
      assert.equal(delivery.starting, null, `a dispatched prompt off the loaded page is not redrawn (${status})`)
      assert.deepEqual(delivery.queued.map((item) => item.id), [next.id], `a queued message waits behind the dispatched one (${status})`)
    }
    const failed = promptDelivery({ session: { status: "failed" }, blocks: work, history, requests: [running], pendingPrompts: [retry] })
    assert.equal(failed.starting, null, "a retry waits while a request is still dispatching")
    assert.deepEqual(failed.queued.map((item) => item.id), [retry.id])
  }
  const empty = promptDelivery({ session: { status: "running" }, blocks: [], requests: [{ ...running, text: "" }] })
  assert.equal(empty.starting, null, "an empty dispatched prompt the host did not transcribe is not drawn either")
  const idle = promptDelivery({ session: { status: "ready" }, blocks: work, requests: [{ ...running, status: "completed" }, next] })
  assert.equal(idle.starting?.id, next.id, "once nothing is dispatching, the next message is drawn ahead of its turn")
  const projected = projectLive({ session: { status: "running", harness: "cursor" }, blocks: [
    ...work, { type: "user", requestId: "steer", steeringFor: running.id, text: "Steer" },
  ], base: null, requests: [running, next] })
  assert.ok(!projected.messages.some((message) => message.id === `acp-request-${running.id}`),
    "a steer after an unloaded prompt does not redraw that prompt")
}

// A continuation goes on in the turn it continues, and the projection's tail keeps that turn whole as it streams.
{
  const none: LiveRequest[] = []
  const turn = (blocks: Entry[]) => ({ session: { status: "running" as const, harness: "claude" }, blocks, base: null, requests: none })
  const asked: Entry[] = [
    { type: "user", requestId: "q", text: "First question" }, { type: "text", id: "q1", text: "First answer." },
    { type: "user", requestId: "cut", text: "Run the suite" }, { type: "text", id: "c1", text: "Two fail." },
  ]
  const continued: Entry[] = [...asked, { type: "user", requestId: "go-on", text: continueTurnPrompt("provider-exited", "mako") }]
  const answered: Entry[] = [...continued, { type: "text", id: "g1", text: "Both pass." }]
  let view = projectLive(turn(asked))
  view = projectLive(turn(continued), view)
  view = projectLive(turn(answered), view)
  const turnsOf = (exchanges: typeof view.exchanges) => exchanges.map((exchange) => [exchange.id, exchange.response.length])
  assert.deepEqual(turnsOf(view.exchanges), [["acp-request-q", 1], ["acp-request-cut", 3]], "streamed: the earlier turn stays, and the continued one is one turn")
  assert.deepEqual(turnsOf(view.exchanges), turnsOf(projectLive(turn(answered)).exchanges), "the same as projecting it whole")
}

console.log(
  "Prompt delivery: immediate idle prompt, stable startup/ack identity, real follow-ups in one queue, scoped rejection, epoch-guarded batches and turn stops passed"
)

// Exercise the production send path with settings discovery deliberately unresolved.
// The outbox refuses to send a message it cannot store first.
const stored = new Map<string, string>()
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
  get length() { return stored.size },
  key: (index: number) => [...stored.keys()][index] ?? null,
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => { stored.set(key, value) },
  removeItem: (key: string) => { stored.delete(key) },
  clear: () => stored.clear(),
} satisfies Storage })
Object.defineProperty(globalThis, "window", { value: {}, configurable: true })
const { installMockBridge } = await import("../src/dev/mock-bridge")
const { providers } = await import("../src/state/providers")
const { getMako } = await import("../src/lib/bridge")
const { sendTo } = await import("../src/state/acp-queue")
const { mock } = await import("node:test")
const fixture = installMockBridge()
fixture.setLiveSnapshot(snapshot)
acpStore.set({ activeKey: id })
applyLiveSnapshot({ ...snapshot, revision: 20 })
fixture.setLiveSnapshot({ ...snapshot, revision: 20 })
const bridge = getMako()
const stopEvents = bridge.onEvent((event) => {
  if (event.type === "live-batch") applyLiveBatch(event.batch)
})
const gate = Promise.withResolvers<void>()
const load = providers.load
const delayed = mock.method(
  providers,
  "load",
  async (...args: Parameters<typeof load>) => {
    await gate.promise
    return load(...args)
  }
)
const sent = sendTo(id, "Visible before settings discovery completes")
const pendingBlock = current().projection?.messages.at(-1)?.blocks[0]
assert.equal(
  pendingBlock?.type === "text" ? pendingBlock.text : undefined,
  "Visible before settings discovery completes"
)
assert.equal(renderToStaticMarkup(<PromptQueue onEdit={noEdit} />), "")
const visibleId = current().projection?.messages.at(-1)?.id
assert.equal(
  await Promise.race([
    sent,
    new Promise((_, reject) =>
      setTimeout(
        () => reject(new Error("Sending waited for display-only discovery")),
        1000
      )
    ),
  ]),
  true
)
gate.resolve()
const discovery = delayed.mock.calls[0]
if (discovery) await discovery.result
assert.equal(await sent, true)
assert.equal(
  current().projection?.messages.filter((message) => message.role === "user")
    .length,
  1
)
assert.equal(
  current().projection?.messages.find((message) => message.role === "user")?.id,
  visibleId
)
delayed.mock.restore()
const cachedDiscovery = mock.method(providers, "load", async () => {
  throw new Error("Warm send must not discover models")
})
assert.equal(
  await sendTo(id, "Use the settings already shown in the composer"),
  true
)
assert.equal(cachedDiscovery.mock.callCount(), 0)
cachedDiscovery.mock.restore()
// Continue turn while a turn runs has nothing to pick up: Mako's words never queue behind it as the person's.
{
  const { continueTurn } = await import("../src/state/acp-queue")
  const prompted = mock.method(bridge, "livePrompt")
  applyLiveSnapshot({ ...snapshot, revision: 900, session: { ...snapshot.session, status: "running" } })
  const before = current().pendingPrompts?.length ?? 0
  assert.equal(await continueTurn(id, "provider-exited"), false, "nothing is sent while the turn runs")
  assert.equal(prompted.mock.callCount(), 0)
  assert.equal(current().pendingPrompts?.length ?? 0, before, "and nothing waits to be sent")
  applyLiveSnapshot({ ...snapshot, revision: 901, session: { ...snapshot.session, status: "ready" }, requests: [{ ...request, id: "44444444-4444-4444-8444-444444444444", status: "queued" }] })
  assert.equal(await continueTurn(id, "provider-exited"), false, "nor while a message waits to go")
  assert.equal(prompted.mock.callCount(), 0)
  prompted.mock.restore()
}
stopEvents()
Reflect.deleteProperty(globalThis, "window")
console.log(
  "Production send reaches the host before display discovery completes and reconciles the acknowledged message without duplicates"
)

// A resumed submission can be represented by a transfer rather than a prompt
// request. Its receipt (including refusal) must retire only its optimistic row.
// Each case on a host start of its own, as a host names them: a generation one past the last on one data root.
let promptStarts = 2
for (const kind of ["queued", "preparing", "failed", "uncertain"] as const) {
  const control = {
    activeBindingId: id, bindings: [], merges: [], transfers: [{
      input: { id: request.id, provider: "codex", text: request.text, attachments: [] },
      createdAt: 1,
      state: kind === "failed" || kind === "uncertain"
        ? { kind, error: "Session is held" } : { kind },
    }],
  }
  for (const viaBatch of [false, true]) {
    const epoch = `g${(promptStarts += 1)}.promptroot.${kind}`
    applyLiveSnapshot({ ...snapshot, revision: 1000, epoch, control: undefined })
    stagePrompt(id, request)
    const other = { ...request, id: "33333333-3333-4333-8333-333333333333" }
    stagePrompt(id, other)
    if (viaBatch) applyLiveBatch({ id, revision: 1001, epoch, updates: [], control })
    else applyLiveSnapshot({ ...snapshot, revision: 1001, epoch, control })
    assert.deepEqual(current().pendingPrompts?.map((prompt) => prompt.id), [other.id])
    assert.equal(current().control?.transfers[0]?.state.kind, kind)
    assert.ok(!current().projection?.messages.some((message) => message.id === request.id))
  }
}
console.log("PASS: transfer receipts clear Sending via snapshots and control-only batches without losing other drafts")

// Native history can cover retained local blocks. Snapshot and batch paths
// must agree, including when only coverage changes without a new live block.
acpStore.set({ activeKey: id, conversations: {} })
const coveredHistory = {
  ...snapshot, revision: 1,
  blocks: [{ type: "user" as const, requestId: "prior", text: "Old prompt" }],
  base: { ref: { path: "fixture", nativeId: "native", harness: "codex" }, start: 0, total: 2, hasEarlier: false,
    entries: [{ type: "user" as const, id: "u1", text: "Old prompt" }, { type: "user" as const, id: "u2", text: "Latest external prompt" }] },
}
applyLiveSnapshot(coveredHistory)
assert.equal(current().projection?.messages.length, 3)
applyLiveBatch({ id, revision: 2, updates: [], baseCoveredBlocks: 1 })
assert.equal(current().baseCoveredBlocks, 1)
assert.equal(current().projection?.messages.length, 2)
applyLiveSnapshot({ ...coveredHistory, revision: 3, baseCoveredBlocks: 1 })
assert.equal(current().projection?.messages.length, 2)
console.log("PASS: native coverage reaches renderer through snapshot and coverage-only batches")

// Back from away, a message waits for this Mac to hear its account: it's the one being sent, and once that's a wait,
// the activity says what it waits for rather than "Sending".
{
  const checking = { ...request, ownerCheck: { since: 1 } }
  const delivery = promptDelivery({ session: { status: "ready" }, blocks: [], requests: [checking] })
  assert.equal(delivery.starting?.ownerCheck?.since, 1, "the message being sent says it waits for the account")
  assert.deepEqual(agentActivity({ blocks: [], waiting: false, connecting: false, preparing: true }), { kind: "connecting", label: "Sending" })
  assert.deepEqual(agentActivity({ blocks: [], waiting: false, connecting: false, preparing: true, checkingOwner: true }), { kind: "connecting", label: "Checking with your account" })
}
console.log("PASS: a message waiting for this Mac to hear its account is the one being sent, and says so once it's a wait")

// The same gateway result used by the scratch host is a visible automatic wait, with no sign-in or Resume action.
{
  const outageId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
  const error = "Failed to authenticate. API Error: 403 <html><title>Temporary access check</title></html>"
  const failureEvidence = { kind: "provider-unavailable", source: "credential-current" } as const
  assert.equal(classifyProviderFailure(error, undefined, failureEvidence).kind, "provider-unavailable")
  const retry = nextRetry(undefined, "provider-unavailable", error, Date.now())!
  const failed: LiveRequest = { ...request, status: "failed", failure: "provider-unavailable", failureEvidence, error, retry }
  const continuation: LiveRequest = { ...second, status: "held", text: continueTurnPrompt("connection-lost", "mako"), retry, continues: { requestId: failed.id, reason: "connection-lost", auto: true } }
  acpStore.set({ activeKey: outageId })
  applyLiveSnapshot({ ...snapshot, revision: 1, session: { ...snapshot.session, id: outageId }, requests: [failed, continuation] })
  const pending = renderToStaticMarkup(<PromptQueue onEdit={noEdit} />)
  assert.match(pending, /data-queue-retry="provider-unavailable"/)
  assert.match(pending, /Sends again by itself at/)
  assert.match(pending, /service failed on its side/)
  const ended = renderToStaticMarkup(<FailureRow conversationId={outageId} request={failed} />)
  assert.match(ended, /Continues by itself/)
  assert.doesNotMatch(ended, /data-recovery-primary|Sign in|Continue turn/)
}
console.log("PASS: a gateway outage shows its automatic retry time and reason, without a sign-in or Resume button")

{
  const conversationId = "d6860000-0000-4000-8000-000000000001"
  const reset = Date.now() + 3_600_000
  const retry = nextRetry(undefined, "rate-limited", "Usage limit reached", Date.now(), reset)!
  const failed: LiveRequest = { ...request, status: "failed", failure: "rate-limited", error: retry.reason, retry }
  const continuation: LiveRequest = { ...second, status: "held", retry, continues: { requestId: failed.id, reason: "connection-lost", auto: true } }
  acpStore.set({ activeKey: conversationId })
  applyLiveSnapshot({ ...snapshot, revision: 1, session: { ...snapshot.session, id: conversationId }, requests: [failed, continuation],
    blocks: [{ type: "user", requestId: failed.id, text: failed.text }, { type: "event", label: "Rate limited", detail: "Reached your usage limit", limit: { resetsAt: reset } }] })
  const live = current()
  const queue = renderToStaticMarkup(<PromptQueue onEdit={noEdit} />)
  assert.equal(queue, "", "the automatic continuation isn't a second queue/status row")
  const status = renderToStaticMarkup(<ProducedNotice use={useLimitContinueNotice} />)
  assert.match(status, /Out until /, "the line says what's out and until when")
  assert.match(status, new RegExp(`data-usage-limit-wait="${retry.at}"`), "the line uses the host's actual due time")
  assert.doesNotMatch(status, /Resume|Send again|Not now/)
  assert.equal(renderToStaticMarkup(<ProducedNotice use={useFailureNotice} />), "", "the recovery pointer does not repeat the active wait")
  assert.equal(renderToStaticMarkup(<ProducedNotice use={useAccountLimitNotice} />), "", "account offers do not repeat the active wait")
  assert.deepEqual(recoverableRequests(live), [], "the exact carried failure has no duplicate recovery row")
  const waiting = usageLimitSources(live.requests!)
  assert.deepEqual([...waiting].sort(), [failed.id, continuation.id].sort())
  const projected = live.projection!.exchanges
  const filtered = withoutWaitingLimitNotes(projected, waiting)
  assert.equal(filtered.flatMap(exchange => exchange.system).length, 0, "the live limit marker gives way to the same quiet status")
  assert.ok(projected.some(exchange => exchange.system.some(note => note.message.note?.limit)), "native history remains intact")
  const sibling = { ...failed, id: "unrelated-failure", failure: "network" as const, retry: undefined }
  assert.deepEqual(recoverableRequests({ ...live, requests: [failed, continuation, sibling] }).map(r => r.id), [sibling.id], "only the exact wait's chain is collapsed")
  assert.equal(usageLimitWait([{ ...continuation, pause: "stop" }]), undefined, "Stop never promises an automatic send")
  assert.equal(usageLimitWait([{ ...continuation, signIn: { harness: "codex", account: "fixture", credential: "fixture", at: 0 } }]), undefined, "sign-in is not a timed send")
  assert.ok(recoverableRequests({ ...live, copy: { at: Date.now() } }).some(r => r.id === failed.id), "remote copies retain their own recovery and make no local send promise")
  const unsent = { ...failed, status: "held" as const }
  assert.equal(usageLimitWait([unsent])?.request.id, failed.id)
  assert.equal(usageLimitWait([{ ...unsent, editing: true }]), undefined)
  assert.equal(usageLimitWait([{ ...continuation, status: "completed" }]), undefined, "a completed wait clears the line")
}

{
  const conversationId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
  const error = "Failed to authenticate"
  const now = Date.now()
  const retry = { at: now - 1, attempt: 10, since: now - GIVE_UP_MS["provider-unavailable"], cause: "provider-unavailable" as const, reason: error }
  let revision = 0
  for (const evidence of [
    { kind: "permission", source: "provider-permission-error" },
    { kind: "provider-unavailable", source: "unconfirmed-auth" },
    { kind: "unknown", source: "provider-error" },
  ] as const) {
    const detail = evidence.kind === "unknown" ? 'API Error: 401 {"error":{"type":"some_new_error"}}' : error
    const ended: LiveRequest = { ...request, status: "failed", retry: undefined, error: detail, failureEvidence: evidence,
      failure: failureAfterRetry(classifyProviderFailure(detail, undefined, evidence).kind, evidence, retry, now) }
    acpStore.set({ activeKey: conversationId })
    applyLiveSnapshot({ ...snapshot, revision: ++revision, session: { ...snapshot.session, id: conversationId }, requests: [ended] })
    const markup = renderToStaticMarkup(<FailureRow conversationId={conversationId} request={ended} />)
    assert.doesNotMatch(markup, /Continues by itself|Send again|Send another copy|Start a new/)
    if (evidence.kind === "permission") {
      assert.equal(ended.failure, "permission")
      assert.match(markup, /Access refused/)
      assert.match(markup, /permission, scope or organisation access/)
      assert.doesNotMatch(markup, /Sign in|signed out/)
    } else if (evidence.kind === "unknown") {
      assert.equal(ended.failure, "auth")
      assert.match(markup, /Sign-in required/)
      assert.match(markup, /Sign in/)
    } else {
      assert.equal(ended.failure, "sign-in-check")
      assert.match(markup, /Check your sign-in/)
      assert.match(markup, /Sign in/)
      assert.doesNotMatch(markup, /signed out/)
    }
  }
}
console.log("PASS: explicit access refusal is immediate; exhausted ambiguous authentication offers a sign-in check without claiming sign-out")

{
  // Up next names a queued message that isn't the person's by who wrote it, in a line, never as raw headers.
  assert.equal(queuedNotThePerson(`${APEX_NOTE_PREFIX}fin:readme (“README overview”) joined your Shiver. The person moved it in with its history. Read it with agents_read.`), "README overview joined the Shiver")
  assert.equal(queuedNotThePerson(`${fromAgent(YOUR_LEAD)}\nCheck the schema first.\nThen the docs.`), "From the Thread that started it: Check the schema first.")
  assert.equal(queuedNotThePerson(`${fromAgent("schema")}\n\nDone with the migration.`), "From schema: Done with the migration.")
  assert.match(queuedNotThePerson(`${FROM_AGENTS}\n1 finished:\n  • "schema" (Codex) done:\n    Done: the schema checked.`) ?? "", /^From the Fins: 1 finished$/)
  assert.equal(queuedNotThePerson("Fix the flaky test please"), undefined, "the person's own words stay theirs")
  for (const text of [queuedNotThePerson(`${APEX_NOTE_PREFIX}fin:a (“A”) joined your Shiver.`), queuedNotThePerson(`${fromAgent(YOUR_LEAD)}\nHi`)]) assert.doesNotMatch(text ?? "", /\[mako ·/)
}
console.log("PASS: Up next names Mako's notes and agents' messages by who wrote them")

{
  // A queued message is edited in the composer (`queued-edit.ts`): its row stays, marked, and the rest of the queue
  // waits its turn to be edited; an unclaimed hold offers Resume; and where it stands is read from
  // the host's queue, so a save knows when it can only go as a new message.
  const conversationId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
  const ahead: LiveRequest = { ...second, id: "eeeeeeee-0000-4000-8000-000000000001", text: "Check the docs build" }
  const edited: LiveRequest = { ...second, id: "eeeeeeee-0000-4000-8000-000000000002", text: "Fix the retry boundary", status: "held", editing: true }
  const behind: LiveRequest = { ...second, id: "eeeeeeee-0000-4000-8000-000000000003", text: "Update the changelog" }
  const running: LiveRequest = { ...request, id: "eeeeeeee-0000-4000-8000-000000000004", status: "dispatching" }
  acpStore.set({ activeKey: conversationId })
  applyLiveSnapshot({ ...snapshot, revision: 1, session: { ...snapshot.session, id: conversationId, status: "running" }, requests: [running, ahead, edited, behind] })
  const elsewhere = renderToStaticMarkup(<PromptQueue onEdit={noEdit} />)
  assert.match(elsewhere, /Paused for editing/, "the hold has no editor identity")
  assert.doesNotMatch(elsewhere, /another device/)
  assert.match(elsewhere, /data-queued-action="resume"/, "and Resume lets it go as it was")
  assert.match(elsewhere, /Waits for the edit|After this turn/)
  const target = { kind: "live" as const, id: conversationId }
  const record = { key: `draft:${conversationId}`, target, requestId: edited.id, expectedText: edited.text, caret: 4 }
  draftsStore.set({ queueEdits: [record] })
  const here = renderToStaticMarkup(<PromptQueue onEdit={noEdit} />)
  assert.match(here, /data-queued-editing=""/, "the row being edited here is marked")
  assert.match(here, /data-queued-edit-mark/)
  assert.doesNotMatch(here, /Being edited on another device|data-queued-action="resume"/, "here, the composer's Save and Cancel are its actions")
  assert.match(here, /Save or cancel the message you(&#x27;|')re editing first/, "one edit at a time: the other pencils wait")
  assert.equal(queuedEditKey(record), `queue-edit:${conversationId}:${edited.id}`)
  assert.deepEqual(editStanding(record), { kind: "editing" })
  const heard = (status: LiveRequest["status"], extra: Partial<LiveRequest> = {}) => ({ live: [{ ...edited, status, editing: undefined, ...extra }], native: [] })
  assert.deepEqual(editStanding(record, heard("queued")), { kind: "editing" }, "resumed elsewhere, it's still this edit's")
  assert.deepEqual(editStanding(record, heard("dispatching")), { kind: "sent" })
  assert.deepEqual(editStanding(record, heard("completed")), { kind: "sent" })
  assert.deepEqual(editStanding(record, heard("canceled")), { kind: "removed" })
  assert.deepEqual(editStanding(record, heard("canceled", { joinedInto: ahead.id })), { kind: "sent" }, "gone with another message's turn, it was sent")
  assert.deepEqual(editStanding(record, heard("queued", { text: "Their words" })), { kind: "changed", text: "Their words" })
  assert.deepEqual(editStanding({ ...record, waiting: true }, { live: [{ ...edited, id: "replacement" }], native: [] }),
    { kind: "missing" }, "an identical replacement cannot inherit a waiting edit")
  assert.deepEqual(editStanding({ ...record, waiting: true }, heard("dispatching")), { kind: "missing" }, "reconnect cannot turn Save into a new send")
  assert.deepEqual(editStanding(record, { live: [], native: [] }), { kind: "editing" }, "not read yet: nothing to say")
  draftsStore.set({ queueEdits: [] })
  const appended = "Fix it [Attachment 1]\n---\n[Attachment 1] trace.png — image/png, 68 B. Saved at /fixture/trace.png; read it from there."
  assert.equal(queuedBody(appended), "Fix it [Attachment 1]", "the phone edits the words; what Mako appended goes as it was")
  assert.ok(appended.startsWith(queuedBody(appended)))
}
console.log("PASS: a queued message edited in the composer: its row marked, one edit at a time, unclaimed hold explained, where it stands read from the host")
