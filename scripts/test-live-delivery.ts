/**
 * How the host delivers a batch: whatever a harness sends, a receiver
 * holding the same blocks reaches the host's result from the delivered
 * updates, a call's growing input or output travels as its new end, and
 * storage appends it too.
 */
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { changedEntryStart, continues, deliverLiveUpdates, liveUpdateWeight, mergeLiveUpdates, reduceLiveUpdates, type LiveUpdate } from "@mako/sessions/live-content"
import { changesSession, requestsAfter, requestsDelta, sessionAfter, sessionDelta, sharedFields, sharedSession, type LiveRequest } from "@mako/host/contracts/live-conversations"
import { LiveJournal } from "@mako/host/conversations/live-journal"
import type { ModelOption } from "@mako/sessions/settings"
import { auditSnapshot } from "./performance-audit-fixtures"
import type { Entry } from "@mako/sessions/entries"

const opened: Entry[] = reduceLiveUpdates([], [
  { kind: "user", text: "Run the suite" },
  { kind: "tool", id: "call", title: "Run tests", status: "in_progress", input: "", output: "" },
])

/** Updates as the host sends them, batch by batch, with what each batch costs to send. */
function stream(batches: LiveUpdate[][], from = opened) {
  let host = from
  let receiver = from
  let sent = 0
  for (const batch of batches) {
    const delivery = deliverLiveUpdates(host, batch)
    host = delivery.blocks
    receiver = reduceLiveUpdates(receiver, delivery.updates)
    assert.deepEqual(receiver, host, "A receiver reaches the host's blocks from what was delivered")
    sent += delivery.updates.reduce((sum, update) => sum + JSON.stringify(update).length, 0)
  }
  return { blocks: host, sent }
}

function tool(blocks: Entry[]): Extract<Entry, { type: "tool" }> {
  const block = blocks.find((candidate) => candidate.type === "tool")
  assert.ok(block?.type === "tool")
  return block
}

const chunk = "x".repeat(255) + "\n"
const chunks = Array.from({ length: 64 }, (_, index) => `${index}`.padStart(4, "0") + chunk)
const total = chunks.join("")

// Every way a harness reports a growing call reaches the same block for about what was new.
const reports = {
  "native output deltas (Codex, Cursor)": chunks.map((text) => [{ kind: "tool-update", id: "call", outputAppend: text }]),
  "whole output sent again (ACP, OpenCode)": chunks.map((_, index) => [{
    kind: "tool-update", id: "call", status: "in_progress", title: "Run tests",
    output: chunks.slice(0, index + 1).join(""),
  }]),
  "native input deltas (Claude)": chunks.map((text) => [{ kind: "tool-update", id: "call", inputAppend: text }]),
  "whole input sent again": chunks.map((_, index) => [{ kind: "tool-update", id: "call", input: chunks.slice(0, index + 1).join("") }]),
} satisfies Record<string, LiveUpdate[][]>
for (const [report, batches] of Object.entries(reports)) {
  const { blocks, sent } = stream(batches)
  const field = report.includes("input") ? tool(blocks).input : tool(blocks).output
  assert.equal(field, total, report)
  assert.ok(sent < total.length * 1.25, `${report}: ${sent} characters sent for ${total.length} new`)
}

// A field sent again unchanged does not travel.
{
  const delivery = deliverLiveUpdates(reduceLiveUpdates(opened, [{ kind: "tool-update", id: "call", input: "{\"a\":1}", output: "done" }]), [
    { kind: "tool-update", id: "call", input: "{\"a\":1}", output: "done", status: "completed" },
  ])
  assert.deepEqual(delivery.updates, [{ kind: "tool-update", id: "call", status: "completed" }])
}

// Output that no longer continues the block's is sent whole.
{
  const before = reduceLiveUpdates(opened, [{ kind: "tool-update", id: "call", output: "first attempt" }])
  const delivery = deliverLiveUpdates(before, [{ kind: "tool-update", id: "call", output: "second attempt" }])
  assert.deepEqual(delivery.updates, [{ kind: "tool-update", id: "call", output: "second attempt" }])
  assert.equal(delivery.grown.size, 0)
}

// Streamed output is kept whole, however long, and a whole value travels as sent.
{
  const long = "y".repeat(256 * 1024)
  const streamed = stream([[{ kind: "tool-update", id: "call", outputAppend: long }], [{ kind: "tool-update", id: "call", outputAppend: "end" }]])
  assert.equal(tool(streamed.blocks).output, long + "end")
  const whole = deliverLiveUpdates(opened, [{ kind: "tool-update", id: "call", output: long + "end" }])
  assert.equal(tool(whole.blocks).output, long + "end")
  assert.equal(whole.updates[0]?.kind === "tool-update" && whole.updates[0].outputAppend, long + "end", "a whole value that continues the output travels as its new end")
}

// A value continues another only when it begins with all of it.
{
  const cases: [string, string, boolean][] = [
    ["abc", "", true], ["abc", "ab", true], ["abc", "abc", true], ["ab", "abc", false], ["abd", "abc", false],
    ["x".repeat(4_000) + "y", "x".repeat(4_000), true], ["x".repeat(3_999) + "zx", "x".repeat(4_000), false],
  ]
  for (const [text, start, expected] of cases) {
    assert.equal(continues(text, start), expected, `${text.slice(-4)} continues ${start.slice(-4)}`)
    assert.equal(continues(text, start), text.startsWith(start))
  }
}

// What a reduction changed is read from the blocks it began with, and from no other.
{
  let blocks = opened
  for (const batch of reports["whole output sent again (ACP, OpenCode)"]) {
    const previous = blocks
    blocks = deliverLiveUpdates(blocks, batch).blocks
    assert.equal(changedEntryStart(previous, blocks), 1, "the call is the first block it changed")
  }
  const other = reduceLiveUpdates([], [{ kind: "user", text: "Run the suite" }])
  assert.equal(changedEntryStart(other, blocks), 0, "blocks it didn't begin with are compared as they are")
  assert.equal(changedEntryStart(blocks, blocks), blocks.length)
}

// Merging two updates is applying them in turn, for every mix of whole values and appends.
{
  let seed = 7
  const random = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31
  const pick = <T,>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!
  const fields = (): Partial<Extract<LiveUpdate, { kind: "tool-update" }>> => {
    const value = () => pick(["a", "bc", "", "z".repeat(32 * 1024 - 1), "w".repeat(32 * 1024 + 5)])
    const out: Partial<Extract<LiveUpdate, { kind: "tool-update" }>> = {}
    if (random() < 0.4) out.input = value()
    if (random() < 0.4) out.inputAppend = value()
    if (random() < 0.4) out.output = value()
    if (random() < 0.5) out.outputAppend = value()
    if (random() < 0.2) out.status = pick(["in_progress", "completed"])
    return out
  }
  for (let round = 0; round < 2_000; round++) {
    const first: LiveUpdate = { kind: "tool-update", id: "call", ...fields() }
    const second: LiveUpdate = { kind: "tool-update", id: "call", ...fields() }
    const merged = mergeLiveUpdates(first, second)
    assert.ok(merged)
    const start = reduceLiveUpdates(opened, [{ kind: "tool-update", id: "call", ...fields() }])
    assert.deepEqual(reduceLiveUpdates(start, [merged]), reduceLiveUpdates(start, [first, second]), `round ${round}`)
    const delivered = deliverLiveUpdates(start, [first, second])
    assert.deepEqual(reduceLiveUpdates(start, delivered.updates), delivered.blocks, `round ${round} delivered`)
    assert.deepEqual(delivered.blocks, reduceLiveUpdates(start, [first, second]), `round ${round} reduced`)
  }
}

// A message's record landing on what streamed (Codex's whole message, once it ends) travels as nothing but its frames.
{
  const file = "mako-streams:codex/a.jsonl"
  const words = Array.from({ length: 150 }, (_, index) => `w${index} `)
  const streamed = words.map((word, index): LiveUpdate[] => [{ kind: "text", id: "msg", text: word, stream: { file, ranges: [[index * 10, index * 10 + 10]] } }])
  const landed: LiveUpdate = { kind: "text", id: "msg", text: words.join(""), replace: true, stream: { file, ranges: [[1_600, 1_700]] } }
  const { blocks, sent } = stream([...streamed, [landed]], [])
  const host = deliverLiveUpdates(reduceLiveUpdates([], streamed.flat()), [landed])
  assert.deepEqual(host.updates, [{ kind: "text", id: "msg", text: "", stream: landed.stream }], "The whole text it already holds doesn't go again")
  assert.deepEqual(blocks, [{ type: "text", id: "msg", text: words.join(""), stream: { file, ranges: [[0, 1_500], [1_600, 1_700]] } }])
  assert.ok(sent < streamed.flat().reduce((sum, update) => sum + JSON.stringify(update).length, 0) + 120, "Landing costs its frames alone")
  const amended = deliverLiveUpdates(blocks, [{ ...landed, text: `${words.join("")}and more` }]).updates
  assert.deepEqual(amended, [{ kind: "text", id: "msg", text: "and more", stream: landed.stream }], "Text that continues it goes as its new end")
  const rewritten = deliverLiveUpdates(blocks, [{ ...landed, text: "Something else" }]).updates
  assert.equal(rewritten[0]?.kind === "text" && rewritten[0].replace, true, "Text that doesn't continue it goes whole")
  stream([[{ kind: "thinking", text: "Look" }], [{ kind: "thinking", text: "Look closer", replace: true }], [{ kind: "thinking", text: "Elsewhere", replace: true }]], [])
}

// The weight follows what an update carries without serializing it.
{
  const text: LiveUpdate = { kind: "text", text: "a".repeat(10_000) }
  assert.ok(Math.abs(liveUpdateWeight(text) - JSON.stringify(text).length) < 64)
  const call: LiveUpdate = { kind: "tool-update", id: "call", outputAppend: "b".repeat(20_000), details: [{ type: "diff", path: "/a", oldText: "c".repeat(500), newText: "d".repeat(500) }] }
  assert.ok(Math.abs(liveUpdateWeight(call) - JSON.stringify(call).length) < 128)
}

// A batch carries the requests that changed; the receiver rebuilds the rest in order.
{
  const [first, second, third] = auditSnapshot(3).requests
  assert.ok(first && second && third)
  const running = { ...second, status: "dispatching" as const }
  const cases: [LiveRequest[], LiveRequest[]][] = [
    [[first, second], [first, running]],
    [[first, second], [first, running, third]],
    [[first], [first, second, third]],
    [[first, second, third], [first, third]],
    [[first, second], [second, first]],
    [[], [first]],
  ]
  for (const [previous, next] of cases) {
    const delta = requestsDelta(previous, next)
    assert.deepEqual(requestsAfter(previous, delta), next)
    if (delta.requestChanges) assert.ok(!delta.requestChanges.includes(first) || !previous.includes(first), "an unchanged request stays home")
  }
  assert.deepEqual(requestsDelta([first, second], [first, running]), { requestChanges: [running] })
  const same = [first]
  assert.deepEqual(requestsDelta(same, same), {})
  assert.equal(requestsAfter(same, {}), undefined)
}

// A value a batch carries whole goes only when its content changed: a control or request built anew, equal, stays home.
{
  const held = { ...auditSnapshot(3), control: { activeBindingId: "binding", bindings: [], transfers: [], merges: [], actions: [] } }
  // SAFETY: a JSON round trip keeps a snapshot's shape and drops only undefined fields, as code that rebuilds one does.
  const rebuilt = JSON.parse(JSON.stringify(held)) as typeof held
  const shared = sharedFields(held, rebuilt)
  assert.equal(shared.control, held.control, "An equal control keeps its identity")
  assert.equal(shared.requests, held.requests, "Equal requests keep the list's identity")
  assert.deepEqual(requestsDelta(held.requests, shared.requests), {}, "and none travels")
  const running = { ...rebuilt.requests[1]!, status: "dispatching" as const }
  const moved = sharedFields(held, { ...rebuilt, requests: [rebuilt.requests[0]!, running, rebuilt.requests[2]!] })
  assert.equal(moved.requests[0], held.requests[0])
  assert.deepEqual(requestsDelta(held.requests, moved.requests), { requestChanges: [running] }, "Only the request that changed travels")
  assert.equal(sharedFields(held, held), held)
  const control = { ...held.control!, activeBindingId: "another" }
  assert.equal(sharedFields(held, { ...held, control }).control, control, "A changed control travels")
}

// A session travels as the fields that changed: a harness's commands and models go once.
{
  const commands = Array.from({ length: 300 }, (_, index) => ({ name: `skill-${index}`, description: "x".repeat(200) }))
  const held = { ...auditSnapshot(1).session, status: "ready" as const, commands, nativeRunId: undefined, error: "earlier" }
  // SAFETY: a JSON round trip of a session keeps its shape and drops only undefined fields, as a report from a child process does.
  const reported = JSON.parse(JSON.stringify({ ...held, status: "running", nativeRunId: "run-1", error: undefined })) as typeof held
  const shared = sharedSession(held, reported)
  assert.equal(shared.commands, held.commands, "Commands reported again, equal in content, keep their identity")
  const delta = sessionDelta(held, shared)
  assert.deepEqual(delta, { sessionChanges: { status: "running", nativeRunId: "run-1" }, sessionCleared: ["error"] })
  // SAFETY: the delta is JSON by construction; the round trip is the web host's transport.
  const received = JSON.parse(JSON.stringify(delta)) as typeof delta
  assert.deepEqual(sessionAfter(held, received), JSON.parse(JSON.stringify(shared)), "The receiver rebuilds the session the host holds")
  assert.ok(changesSession(received) && !changesSession({}))
  assert.equal(sessionAfter(held, {}), held)
  assert.deepEqual(sessionDelta(held, held), {})
  const renamed = sharedSession(held, { ...reported, commands: commands.slice(1) })
  assert.notEqual(renamed.commands, held.commands, "A changed list travels")
}

// Choosing a mode moves one value in a harness's option list; the list stays home.
{
  const values = Array.from({ length: 400 }, (_, index) => ({ value: `model-${index}`, label: `Model ${index}`, description: "x".repeat(300) }))
  const configOptions: ModelOption[] = [
    { id: "mode", label: "Mode", kind: "select", current: "accept-edits", values: [{ value: "accept-edits", label: "Accept edits" }, { value: "bypass", label: "Bypass" }] },
    { id: "model", label: "Model", kind: "select", current: "model-1", values },
    { id: "fast", label: "Fast", kind: "boolean", current: false },
  ]
  const held = { ...auditSnapshot(1).session, status: "ready" as const, configOptions }
  // SAFETY: a JSON round trip of a session keeps its shape, as a report from a child process does.
  const moved = JSON.parse(JSON.stringify({ ...held, configOptions: [{ ...configOptions[0]!, current: "bypass" }, configOptions[1]!, { id: "fast", label: "Fast", kind: "boolean" }] })) as typeof held
  const delta = sessionDelta(held, sharedSession(held, moved))
  assert.deepEqual(delta, { configCurrents: { mode: "bypass", fast: null } }, "Only the values that moved travel")
  assert.ok(JSON.stringify(delta).length < 100, "The list's choices are not resent")
  // SAFETY: the delta is JSON by construction; the round trip is the web host's transport.
  const received = JSON.parse(JSON.stringify(delta)) as typeof delta
  assert.ok(changesSession(received))
  assert.deepEqual(sessionAfter(held, received), JSON.parse(JSON.stringify(moved)), "The receiver applies them to the list it holds")
  const relisted = { ...held, configOptions: [configOptions[0]!, { ...configOptions[1]!, values: values.slice(1) }, configOptions[2]!] }
  assert.deepEqual(sessionDelta(held, relisted), { sessionChanges: { configOptions: relisted.configOptions } }, "A list whose choices changed travels whole")
  const first = { ...held, configOptions: [] }
  assert.deepEqual(sessionDelta(first, held), { sessionChanges: { configOptions } }, "The first list travels whole")
  // SAFETY: reversing an option's own entries keeps its keys and values, only their order.
  const reordered = { ...held, configOptions: configOptions.map((option) => Object.fromEntries(Object.entries(option).reverse())) as ModelOption[] }
  assert.equal(sharedSession(reordered, held).configOptions, reordered.configOptions, "A list restored with its keys in another order is the same list")
}

// Storage appends what a call gained and reopens to the same blocks.
const stored = (blocks: Entry[]): Entry[] => JSON.parse(JSON.stringify(blocks))
const root = await mkdtemp(join(tmpdir(), "mako-live-delivery-"))
try {
  let snapshot = { ...auditSnapshot(1), blocks: opened }
  const written = snapshot.revision
  let journal = new LiveJournal(root, snapshot.session.id)
  journal.commit(snapshot)
  for (const batch of [...reports["native output deltas (Codex, Cursor)"], ...reports["native input deltas (Claude)"].slice(0, 8)]) {
    const delivery = deliverLiveUpdates(snapshot.blocks, batch)
    const previous = snapshot
    snapshot = { ...snapshot, revision: snapshot.revision + 1, blocks: delivery.blocks }
    journal.commit(snapshot, previous, delivery.grown)
  }
  const raw = new DatabaseSync(join(root, `${snapshot.session.id}.sqlite`), { readOnly: true })
  try {
    const row = raw.prepare("SELECT count(*) AS count, sum(length(value)) AS bytes FROM block_appends").get()
    assert.ok(row && Number(row.count) > 0 && Number(row.bytes) < total.length * 1.5,
      "A growing call stores its new end, not its whole output again")
    const metadata = raw.prepare("SELECT value FROM metadata WHERE id=1").get()
    assert.equal(JSON.parse(String(metadata?.value)).revision, written, "A streamed flush leaves the session's metadata row as it was written")
  } finally {
    raw.close()
  }
  journal.close()
  journal = new LiveJournal(root, snapshot.session.id)
  assert.deepEqual(journal.read()?.blocks, stored(snapshot.blocks), "Appended calls reopen as they were")
  assert.equal(journal.read()?.revision, snapshot.revision, "and at the last flush's revision")
  assert.equal(journal.summary()?.revision, snapshot.revision)
  const settled = { ...snapshot, revision: snapshot.revision + 1, session: { ...snapshot.session, status: "ready" as const } }
  journal.commit(settled, snapshot)
  journal.close()
  journal = new LiveJournal(root, snapshot.session.id)
  assert.deepEqual(journal.read()?.blocks, stored(snapshot.blocks), "A settled turn folds appends into whole blocks")
  journal.close()
} finally {
  await rm(root, { recursive: true, force: true })
}

{
  // A batch that withdraws blocks in several retracts, between which it adds one, names each it withdrew of the blocks
  // it began with where it began: a retract finds a block where the ones before it moved it.
  const said = reduceLiveUpdates([], [{ kind: "user", text: "Say five things" }, ...[1, 2, 3, 4, 5].map((n): LiveUpdate => ({ kind: "text", id: `t${n}`, text: `Thing ${n}` }))])
  const delivery = deliverLiveUpdates(said, [
    { kind: "retract", ids: ["t3"] },
    { kind: "text", id: "n1", text: "Another thing" },
    { kind: "retract", ids: ["t1", "n1"] },
    { kind: "retract", ids: ["t5"] },
  ])
  assert.deepEqual(delivery.withdrawn, [1, 3, 5], "a batch names the blocks it began with that it withdrew, where they began")
  assert.deepEqual(delivery.blocks.map((block) => block.type === "text" ? block.id : block.type), ["user", "t2", "t4"])
  assert.deepEqual(deliverLiveUpdates(said, [{ kind: "text", id: "n1", text: "Another thing" }, { kind: "retract", ids: ["n1"] }]).withdrawn, [],
    "and none it added")
  // Next to one withdrawn before it, a block moved into that one's place: it began one further on.
  assert.deepEqual(deliverLiveUpdates(said, [{ kind: "retract", ids: ["t2"] }, { kind: "retract", ids: ["t3"] }]).withdrawn, [2, 3],
    "two retracts of blocks side by side name both where they began")
}

console.log("Live delivery: every harness's growing calls travel and persist as their new end, and receivers match the host")
