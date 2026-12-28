import assert from "node:assert/strict"
import { mock } from "node:test"
import { isDeepStrictEqual } from "node:util"
import { auditSnapshot, auditId } from "./performance-audit-fixtures"
import { projectLive, type LiveProjection } from "../src/state/live-projection"
import { reconcileMessages, sameExact } from "../src/lib/reconcile"
import type { Block, ChatMessage, MessageOrigin, OriginEntry } from "../src/lib/types"
import type { Entry } from "@mako/sessions/entries"
import {
  reduceLiveUpdates,
  mergeLiveUpdates,
  type LiveUpdate,
} from "@mako/sessions/live-content"

let snapshot = auditSnapshot(1000)
const oldText = snapshot.blocks[2]
assert.ok(oldText?.type === "text")
const value = oldText.text
let historicalReads = 0
Object.defineProperty(oldText, "text", {
  get() {
    historicalReads++
    return value
  },
  enumerable: true,
})
let projection = projectLive(snapshot)
const firstMessage = projection.messages[0]
const firstFiles = projection.files
snapshot = {
  ...snapshot,
  blocks: reduceLiveUpdates(snapshot.blocks, [
    { kind: "text", id: "text-999", text: " tail" },
  ]),
}
historicalReads = 0
projection = projectLive(snapshot, projection)
assert.equal(
  historicalReads,
  0,
  "A tail update must not read settled historical text"
)
assert.equal(projection.messages[0], firstMessage)
assert.equal(
  projection.files,
  firstFiles,
  "Prose must not invalidate tool-derived context"
)
assert.deepEqual(projection, projectLive(snapshot))
const edits: LiveUpdate[][] = [
  [
    {
      kind: "text",
      id: "text-999",
      text: "same-length rewrite",
      replace: true,
    },
  ],
  [{ kind: "thinking", id: "thought", text: "Think" }],
  [
    {
      kind: "tool",
      id: "fresh",
      title: "Read",
      toolKind: "read",
      status: "running",
      input: '{"path":"src/fresh.ts"}',
    },
  ],
  [
    {
      kind: "tool-update",
      id: "fresh",
      output: "content",
      status: "completed",
    },
  ],
  [{ kind: "plan", entries: [{ content: "Check", status: "pending" }] }],
  [
    { kind: "user", requestId: auditId(1001), text: "Next" },
    { kind: "text", id: "next", text: "Answer" },
  ],
  [
    {
      kind: "user",
      requestId: auditId(1002),
      steeringFor: auditId(1001),
      text: "Steer",
    },
  ],
  [{ kind: "text", id: "next", text: " continued" }],
  [
    {
      kind: "user",
      requestId: auditId(1003),
      steeringFor: auditId(1),
      text: "Historical steer",
    },
  ],
  [{ kind: "proposed-plan", id: "proposal", status: "drafting", text: "Plan" }],
  [{ kind: "provider-turn", reason: 'Background command "Sleep" completed (exit code 0)' }],
  [{ kind: "thinking", id: "provider-thought", text: "Read the output" }],
  [{ kind: "tool", id: "fresh", title: "Read", status: "running" }],
  [{ kind: "tool-update", id: "fresh", status: "completed", output: "BG-DONE" }],
  [{ kind: "text", id: "provider-answer", text: "It printed BG-DONE." }],
  [
    { kind: "user", requestId: auditId(1004), text: "After the provider turn" },
    { kind: "text", id: "after", text: "Answer" },
  ],
]
for (const updates of edits) {
  snapshot = {
    ...snapshot,
    blocks: reduceLiveUpdates(snapshot.blocks, updates),
  }
  projection = projectLive(snapshot, projection)
  assert.deepEqual(projection, projectLive(snapshot))
}
snapshot = {
  ...snapshot,
  blocks: snapshot.blocks.slice(0, 90),
  base: {
    ref: { harness: "fixture", nativeId: "base", path: "/base" },
    start: 0,
    total: 2,
    hasEarlier: false,
    entries: [
      { type: "user", id: "u1", text: "Base prompt" },
      { type: "text", id: "a1", text: "Base reply" },
    ],
  },
}
projection = projectLive(snapshot, projection)
assert.deepEqual(projection, projectLive(snapshot))
snapshot = { ...snapshot, session: { ...snapshot.session, status: "ready" } }
projection = projectLive(snapshot, projection)
assert.deepEqual(projection, projectLive(snapshot))
const sequence: LiveUpdate[] = [
  { kind: "text", id: "a", text: "before" },
  { kind: "text", id: "a", text: "replaced", replace: true },
  { kind: "text", id: "a", text: " tail" },
  { kind: "tool", id: "t", title: "Read", status: "running" },
  { kind: "tool-update", id: "t", input: "input", status: "running" },
  { kind: "tool-update", id: "t", output: "output", input: undefined },
  { kind: "tool-update", id: "t", status: "completed" },
]
const coalesced: LiveUpdate[] = []
for (const update of sequence) {
  const merged = mergeLiveUpdates(coalesced.at(-1), update)
  if (merged) coalesced[coalesced.length - 1] = merged
  else coalesced.push(update)
}
assert.deepEqual(
  reduceLiveUpdates([], coalesced),
  reduceLiveUpdates([], sequence)
)

// What a turn's start, its end and its settled changes move (a request's status, the session's) is the tail's: none of
// it reads a settled turn again, and each projection is what one made from nothing would be.
{
  let held = auditSnapshot(400)
  const reads = watchReads(held.blocks.slice(0, -3))
  let drawn = projectLive(held)
  const settled = drawn.messages.slice(0, -2)
  const turns = drawn.exchanges.slice(0, -1)
  const steps: ((snapshot: typeof held) => typeof held)[] = [
    (snapshot) => ({ ...snapshot, requests: snapshot.requests.map((request, index) => index === snapshot.requests.length - 1 ? { ...request, status: "completed" as const } : request) }),
    (snapshot) => ({ ...snapshot, session: { ...snapshot.session, status: "ready" as const } }),
    (snapshot) => ({ ...snapshot, requests: [...snapshot.requests, { id: auditId(5000), text: "Next", attachments: [], status: "dispatching" as const }],
      session: { ...snapshot.session, status: "running" as const },
      blocks: reduceLiveUpdates(snapshot.blocks, [{ kind: "user", requestId: auditId(5000), text: "Next" }, { kind: "text", id: "next-answer", text: "Answer" }]) }),
    (snapshot) => ({ ...snapshot, requests: snapshot.requests.map((request) => request.id === auditId(5000) ? { ...request, status: "completed" as const } : request),
      session: { ...snapshot.session, status: "ready" as const } }),
  ]
  for (const [index, step] of steps.entries()) {
    held = step(held)
    reads.count = 0
    const before = drawn
    drawn = projectLive(held, drawn)
    assert.equal(reads.count, 0, `Step ${index}: a change of the newest request or of the status reads no settled turn`)
    assert.ok(settled.every((message, at) => drawn.messages[at] === message), `Step ${index}: settled messages are the objects they were`)
    assert.ok(turns.every((exchange, at) => drawn.exchanges[at] === exchange), `Step ${index}: settled turns are the objects they were`)
    assert.deepEqual(drawn, projectLive(held), `Step ${index}: the tail's projection is the whole one`)
    if (index === 0) assert.equal(drawn, before, "A request's status alone draws nothing again")
  }
  assert.equal(drawn.messages.at(-1)?.streaming, undefined, "The last reply stops streaming with its turn")
  // A request that becomes the name of a prompt in the saved history changes that prompt: read whole, and still right.
  const ref = { harness: "fixture", nativeId: "base", path: "/base" }
  let based = { ...auditSnapshot(3), base: { ref, start: 0, total: 2, hasEarlier: false,
    entries: [{ type: "user" as const, id: "u1", text: "Base prompt" }, { type: "text" as const, id: "a1", text: "Base reply" }] } }
  let named = projectLive(based)
  based = { ...based, requests: based.requests.map((request, index) => index === 2 ? { ...request, status: "completed" as const } : request) }
  const quiet = watchReads(based.base.entries)
  named = projectLive(based, named)
  assert.equal(quiet.count, 0, "With a saved history, a request's status still reads none of it")
  assert.deepEqual(named, projectLive(based))
  const receipt = { attemptId: auditId(9001), bindingId: "binding" }
  based = { ...based, requests: [{ id: auditId(9000), text: "Base prompt", attachments: [], status: "completed" as const,
    nativePrompt: { provider: "fixture", nativeId: "base", path: "/base", messageId: "u1", ...receipt },
    nativeDelivery: { ...receipt, ownerEpoch: "fixture", evidence: { kind: "accepted" as const, source: "native-echo" as const, referenceId: "u1" } } }, ...based.requests] }
  named = projectLive(based, named)
  assert.equal(named.messages[0]?.requestId, auditId(9000), "A request that names a saved prompt is read into it")
  assert.deepEqual(named, projectLive(based))
}

// Read whole against what it held, a conversation whose entries are the objects they were serializes nothing to say so.
{
  const held = auditSnapshot(300)
  for (const [index, block] of held.blocks.entries())
    if (block.type === "tool" && index % 2) block.details = [{ type: "plan", entries: [{ content: `Step ${index}`, status: "pending" }] }]
  const before = projectLive(held)
  const edited = { ...held, blocks: held.blocks.map((block, index) => index === 2 && block.type === "text" ? { ...block, text: `${block.text} edited` } : block) }
  const serialized = mock.method(JSON, "stringify")
  let after: ReturnType<typeof projectLive>
  let calls: number
  try {
    after = projectLive(edited, before)
    calls = serialized.mock.callCount()
  } finally { serialized.mock.restore() }
  assert.equal(calls, 0, "Entries that are the same objects are compared by identity, never serialized")
  assert.notEqual(after.messages[1], before.messages[1], "The edited reply is new")
  assert.equal(after.messages[1]?.blocks[0], before.messages[1]?.blocks[0], "An edited reply keeps the call it didn't change")
  assert.ok(after.messages.every((message, index) => index === 1 || message === before.messages[index]), "Every other message is the object it was")
  assert.ok(after.exchanges.every((exchange, index) => index === 0 || exchange === before.exchanges[index]), "Every other turn is the object it was")
  // Entries read again (a snapshot's) are new objects saying the same: compared by what they say, and kept.
  const reread = { ...held, blocks: structuredClone(held.blocks) }
  const again = projectLive(reread, before)
  assert.ok(again.messages.every((message, index) => message === before.messages[index]), "A conversation read again keeps every message")
  assert.equal(again.exchanges.length, before.exchanges.length)
  assert.ok(again.exchanges.every((exchange, index) => exchange === before.exchanges[index]), "A conversation read again keeps every turn")
}

/*
 * Reuse compares every field. Each pin changes one field of one block, with ids, times, output and every other field
 * the same, projects a step at a time up to just before the change and then over it, and compares the result with a
 * fresh projection of the last input, on all four of its fields, by deep-strict equality and by their JSON. Every
 * failing pin is named before the run stops, so a run on code that misses several says which.
 */
type ProjectionInput = Parameters<typeof projectLive>[0]
const misses: string[] = []

function pin(name: string, holds: boolean): void {
  if (!holds) misses.push(name)
}

function asFresh(name: string, projection: LiveProjection, input: ProjectionInput): void {
  const fresh = projectLive(structuredClone(input))
  for (const field of ["messages", "exchanges", "plan", "files"] as const) {
    pin(`${name}: ${field} as fresh`, isDeepStrictEqual(projection[field], fresh[field]))
    pin(`${name}: ${field}'s JSON as fresh`, JSON.stringify(projection[field]) === JSON.stringify(fresh[field]))
  }
}

function changing(blocks: Entry[], last: Entry): [ProjectionInput, ProjectionInput] {
  const input = (shown: Entry[]): ProjectionInput => ({
    blocks: shown,
    base: null,
    history: { token: "view", blockStart: 0, blockEnd: shown.length, turnStart: 0, earlierRequests: [], before: null },
    session: { status: "ready", harness: "codex" },
  })
  return [input(blocks), input([...blocks.slice(0, -1), last])]
}

function overChange(name: string, blocks: Entry[], last: Entry): void {
  const [before, after] = changing(blocks, last)
  assert.ok(!isDeepStrictEqual(projectLive(before).messages, projectLive(after).messages), `${name}: the change is drawn`)
  asFresh(name, projectLive(after, projectLive(before)), after)
}

const prompt: Entry = { type: "user", requestId: "r-field", text: "Look" }
const lead: Entry = { type: "text", id: "lead", text: "Looking." }
const read: Extract<Entry, { type: "tool" }> = { type: "tool", id: "call", title: "Read a.ts", name: "read_file", toolKind: "read", status: "completed", input: '{"path":"/tmp/a.ts"}', output: "export const a = 1", at: 10, endedAt: 20 }
const command: Extract<Entry, { type: "tool" }> = {
  type: "tool", id: "run", title: "Run ls", toolKind: "execute", status: "completed", input: '{"command":"ls"}', output: "a.ts", at: 10, endedAt: 20,
  effects: [{ kind: "command", command: "ls", cwd: "/tmp/a", exitCode: 0 }],
}

// A reply grows after a call in the same turn. Its stream can gain frames with each word.
{
  let reads = 0
  const call = {
    ...read,
    get output() {
      reads++
      return read.output
    },
  }
  const words: Entry = { ...lead, stream: { file: "frames", ranges: [[0, 1]] } }
  const [before, after] = changing([prompt, call, words], {
    ...words, text: "Reading.", stream: { file: "frames", ranges: [[0, 2]] },
  })
  const first = projectLive(before)
  reads = 0
  const continued = projectLive(after, first)
  assert.equal(reads, 0, "Changing the last words must not read an earlier call's output again")
  assert.equal(continued.messages.at(-1)?.blocks[0], first.messages.at(-1)?.blocks[0])
  asFresh("stream ranges while writing", continued, after)
  asFresh("the previous projection stays intact", first, before)

  overChange("first frames arrive with text", [prompt, call, lead], { ...words, text: "Framed." })
  overChange("text loses its origin", [prompt, call, words], { ...lead, text: "Unframed." })
  overChange("a phase changes with text", [prompt, call, words], { ...words, text: "Done.", phase: "final_answer" })

  const changed = { ...after, blocks: [prompt, { ...read, output: "updated" }, { ...words, text: "Done." }] }
  const recovered = projectLive(changed, continued)
  asFresh("a snapshot changes a tool and the last words together", recovered, changed)
  const more = { ...changed, blocks: reduceLiveUpdates(changed.blocks, [{ kind: "text", text: " More." }]) }
  asFresh("the reply goes on after recovery", projectLive(more, recovered), more)
}

{
  // A call its harness names only by its words: they say what it is.
  const titled: Extract<Entry, { type: "tool" }> = { type: "tool", id: "titled", title: "Fetch the release notes", status: "completed", output: "notes", at: 10, endedAt: 20 }
  const [before, after] = changing([prompt, lead, titled], { ...titled, title: "Fetch the changelog" })
  const calls = [before, after].map((input) => projectLive(input).messages.flatMap((message) => message.blocks.flatMap((block) => (block.type === "toolCall" ? [block] : []))))
  assert.ok(calls[0]![0]!.name === calls[1]![0]!.name && !isDeepStrictEqual(calls[0]![0]!.tool, calls[1]![0]!.tool), "the title pin changes `tool` alone")
  overChange("a call's title (tool)", [prompt, lead, titled], { ...titled, title: "Fetch the changelog" })
}
{
  // read_file names the call whatever ACP's kind says, so only `kind` changes.
  const [before, after] = changing([prompt, lead, read], { ...read, toolKind: "edit" })
  const tools = [before, after].map((input) => projectLive(input).messages.flatMap((message) => message.blocks.flatMap((block) => (block.type === "toolCall" ? [block] : []))))
  assert.ok(isDeepStrictEqual(tools[0]![0]!.tool, tools[1]![0]!.tool) && tools[0]![0]!.kind !== tools[1]![0]!.kind, "the kind pin changes `kind` alone")
  overChange("a call's kind (kind)", [prompt, lead, read], { ...read, toolKind: "edit" })
}
overChange("a write naming sample.png (media)", [prompt, lead, read], { ...read, effects: [{ kind: "write", path: "/tmp/sample.png" }] })
overChange("where the rest of a trimmed output is (rest)", [prompt, lead, read], { ...read, historyRest: { index: 2, length: 4096 } })
overChange("a command's folder (cwd)", [prompt, lead, command], { ...command, effects: [{ kind: "command", command: "ls", cwd: "/tmp/b", exitCode: 0 }] })
overChange("a command's exit (exitCode)", [prompt, lead, command], { ...command, effects: [{ kind: "command", command: "ls", cwd: "/tmp/a", exitCode: 1 }] })
{
  const event: Entry = { type: "event", id: "event", label: "Compacted the conversation", body: "Kept the last 20 turns." }
  overChange("an event's amended body (note)", [prompt, lead, event], { ...event, body: "Kept the last 12 turns." })
}
{
  const answer: Entry = { type: "text", id: "answer", text: "Done.", phase: "commentary" }
  overChange("a text's phase (phase)", [prompt, lead, answer], { ...answer, phase: "final_answer" })
}

// Controls, which held before as well: a new order of a call's keys, a change deep in a result's details.
{
  const limited: Extract<Entry, { type: "tool" }> = { ...read, input: '{"path":"/tmp/a.ts","limit":2}' }
  overChange("a call's keys in a new order", [prompt, lead, limited], { ...limited, input: '{"limit":2,"path":"/tmp/a.ts"}' })
}
{
  const detailed: Extract<Entry, { type: "tool" }> = { ...read, details: [{ type: "location", path: "/tmp/a.ts", line: 1 }] }
  overChange("a change deep in a result's details", [prompt, lead, detailed], { ...detailed, details: [{ type: "location", path: "/tmp/a.ts", line: 2 }] })
}

{
  // A message that changed in one block of two keeps the other, and the projection is the rebuilt list: one message
  // reused, one made again, neither list handed back whole.
  const media = (path: string): ChatMessage => ({
    id: "reply",
    role: "assistant",
    blocks: [
      { type: "text", text: "Wrote it." },
      { type: "toolResult", id: "1:call", name: "write", text: "", media: [{ key: path, kind: "image", evidence: "wrote", callId: "call", path }] },
    ],
  })
  const question: ChatMessage = { id: "question", role: "user", blocks: [{ type: "text", text: "Draw it" }] }
  const previous = [question, media("/tmp/old.png")]
  const next = [structuredClone(question), media("/tmp/sample.png")]
  const out = reconcileMessages(previous, next)
  pin("partial reuse: the rebuilt list", out !== previous && out !== next)
  pin("partial reuse: the unchanged message reused", out[0] === previous[0])
  pin("partial reuse: the changed message made again", out[1] !== previous[1] && out[1]?.blocks[1] === next[1]!.blocks[1])
  pin("partial reuse: its unchanged block kept", out[1]?.blocks[0] === previous[1]!.blocks[0])
}

// What `sameExact` tells apart that JSON doesn't, and what both do. No drawn value carries a key set to nothing where
// its fresh draw leaves the key out (a drawing sets the same keys for the same entry), so presence is pinned here.
pin("sameExact: a key set to nothing isn't one left out", !sameExact<object>({}, { a: undefined }))
pin("sameExact: 0 and -0 differ", !sameExact(0, -0) && !sameExact({ exitCode: 0 }, { exitCode: -0 }))
pin("sameExact: keys in a new order differ", !sameExact({ a: 1, b: 2 }, { b: 2, a: 1 }))
pin("sameExact: a change deep inside differs", !sameExact({ a: [{ b: 1 }] }, { a: [{ b: 2 }] }))
pin("sameExact: the same value read again is the same", sameExact({ a: [{ b: 1 }], c: "d" }, { a: [{ b: 1 }], c: "d" }))
pin("sameExact: an array isn't an object with its keys", !sameExact<object>(["x"], { 0: "x" }))

/*
 * Every field, one at a time. A table per type reuse compares, with one edit for each of its fields: a field added to
 * the type fails to compile here until it has a case, as it does in reconcile's tables until it says how it's compared.
 * Each edit changes that field alone, of a message holding one block of every kind, beside a message that stays. The
 * edit must stop the message's reuse, keep every block it didn't touch, and give what the new message says. A field
 * that reuse can't tell apart without another field telling first is named as left out (`Same`), with why.
 */
type Edits<Value, Same extends keyof Value = never> = { [Key in Exclude<keyof Required<Value>, Same>]-?: (value: Value) => Value }
type Change = (message: ChatMessage) => ChatMessage
type BlockOf<Type extends Block["type"]> = Extract<Block, { type: Type }>
const isOf = <Type extends Block["type"]>(type: Type) => (block: Block): block is BlockOf<Type> => block.type === type

const entryEdits = {
  id: (entry) => ({ ...entry, id: "o2" }),
  type: (entry) => ({ ...entry, type: "tool" }),
  label: (entry) => ({ ...entry, label: "Edit" }),
  record: (entry) => ({ ...entry, record: { file: "f", ranges: [[0, 2]] } }),
  stream: (entry) => ({ ...entry, stream: { file: "g", ranges: [[0, 2]] } }),
  at: (entry) => ({ ...entry, at: { kind: "live", index: 2 } }),
} satisfies Edits<OriginEntry>
const originEdits = {
  path: (origin) => ({ ...origin, path: "/records/other.jsonl" }),
  entries: (origin) => ({ ...origin, entries: [...origin.entries, { type: "text" }] }),
} satisfies Edits<MessageOrigin>
// Each kind of block leaves out `type`: `sameBlock` matches the kind before its table runs.
const planEdits = {
  id: (block) => ({ ...block, id: "plan-2" }),
  text: (block) => ({ ...block, text: "Step two" }),
  status: (block) => ({ ...block, status: "proposed" }),
  truncated: (block) => ({ ...block, truncated: true }),
} satisfies Edits<BlockOf<"proposed-plan">, "type">
const textEdits = {
  text: (block) => ({ ...block, text: "Hello again" }),
  phase: (block) => ({ ...block, phase: "final_answer" }),
} satisfies Edits<BlockOf<"text">, "type">
const thinkingEdits = {
  thinking: (block) => ({ ...block, thinking: "Thinking again" }),
} satisfies Edits<BlockOf<"thinking">, "type">
const attachmentEdits = {
  id: (block) => ({ ...block, id: "image-2" }),
  name: (block) => ({ ...block, name: "b.png" }),
  mimeType: (block) => ({ ...block, mimeType: "image/jpeg" }),
  source: (block) => ({ ...block, source: { kind: "file", path: "/tmp/b.png" } }),
} satisfies Edits<BlockOf<"attachment">, "type">
const callEdits = {
  id: (block) => ({ ...block, id: "2:call" }),
  name: (block) => ({ ...block, name: "edit" }),
  kind: (block) => ({ ...block, kind: "edit" }),
  tool: (block) => ({ ...block, tool: { kind: "read", name: "read_file", label: "Read b.ts" } }),
  arguments: (block) => ({ ...block, arguments: { path: "/tmp/b.ts" } }),
  at: (block) => ({ ...block, at: 11 }),
} satisfies Edits<BlockOf<"toolCall">, "type">
const resultEdits = {
  id: (block) => ({ ...block, id: "2:call" }),
  name: (block) => ({ ...block, name: "edit" }),
  text: (block) => ({ ...block, text: "export const a = 2" }),
  isError: (block) => ({ ...block, isError: true }),
  isCanceled: (block) => ({ ...block, isCanceled: true }),
  isCutOff: (block) => ({ ...block, isCutOff: true }),
  exitCode: (block) => ({ ...block, exitCode: 1 }),
  cwd: (block) => ({ ...block, cwd: "/tmp/b" }),
  streaming: (block) => ({ ...block, streaming: false }),
  endedAt: (block) => ({ ...block, endedAt: 21 }),
  attachments: (block) => ({ ...block, attachments: [{ type: "attachment", name: "c.png", mimeType: "image/png", source: { kind: "url", url: "https://example.com/c.png" } }] }),
  details: (block) => ({ ...block, details: [{ type: "location", path: "/tmp/a.ts", line: 2 }] }),
  media: (block) => ({ ...block, media: [{ key: "/tmp/b.png", kind: "image", evidence: "wrote", callId: "call", path: "/tmp/b.png" }] }),
  rest: (block) => ({ ...block, rest: { length: 4096, entry: "saved-2" } }),
} satisfies Edits<BlockOf<"toolResult">, "type">
const blocks: Block[] = [
  { type: "proposed-plan", id: "plan", text: "Step one", status: "drafting", truncated: false },
  { type: "text", text: "Hello", phase: "commentary" },
  { type: "thinking", thinking: "Thinking" },
  { type: "attachment", id: "image", name: "a.png", mimeType: "image/png", source: { kind: "file", path: "/tmp/a.png" } },
  { type: "toolCall", id: "1:call", name: "read", kind: "read", tool: { kind: "read", name: "read_file", label: "Read a.ts" }, arguments: { path: "/tmp/a.ts" }, at: 10 },
  {
    type: "toolResult", id: "1:call", name: "read", text: "export const a = 1", isError: false, isCanceled: false, isCutOff: false, exitCode: 0, cwd: "/tmp/a",
    streaming: true, endedAt: 20, attachments: [], details: [{ type: "location", path: "/tmp/a.ts", line: 1 }],
    media: [{ key: "/tmp/a.png", kind: "image", evidence: "wrote", callId: "call", path: "/tmp/a.png" }], rest: { length: 4096, entry: "saved-1" },
  },
]
const message: ChatMessage = {
  id: "reply", role: "assistant", requestId: "r", steeringFor: "s", timestamp: 1, model: "model-a", provider: "codex", error: "Stopped",
  failure: "auth", toolName: "read", toolCallId: "call", isError: false, streaming: false, opensTurn: false,
  anchor: { index: 1, id: "a" }, note: { label: "Compacted the conversation", body: "Kept the last 20 turns." },
  origin: { path: "/records/rollout.jsonl", entries: [{ id: "o", type: "text", label: "Read", record: { file: "f", ranges: [[0, 1]] }, stream: { file: "g", ranges: [[0, 1]] }, at: { kind: "live", index: 1 } }] },
  blocks,
}
const originOf = (edit: (origin: MessageOrigin) => MessageOrigin): Change => (held) => ({ ...held, origin: held.origin && edit(held.origin) })
// A message leaves out `id`: it's matched by its id, so another id is another message.
const messageEdits = {
  role: (held) => ({ ...held, role: "user" }),
  requestId: (held) => ({ ...held, requestId: "r2" }),
  steeringFor: (held) => ({ ...held, steeringFor: "s2" }),
  timestamp: (held) => ({ ...held, timestamp: 2 }),
  model: (held) => ({ ...held, model: "model-b" }),
  provider: (held) => ({ ...held, provider: "claude" }),
  error: (held) => ({ ...held, error: "Failed" }),
  failure: (held) => ({ ...held, failure: "network" }),
  toolName: (held) => ({ ...held, toolName: "edit" }),
  toolCallId: (held) => ({ ...held, toolCallId: "call-2" }),
  isError: (held) => ({ ...held, isError: true }),
  streaming: (held) => ({ ...held, streaming: true }),
  anchor: (held) => ({ ...held, anchor: { index: 2, id: "a" } }),
  opensTurn: (held) => ({ ...held, opensTurn: true }),
  note: (held) => ({ ...held, note: { label: "Compacted the conversation", body: "Kept the last 12 turns." } }),
  origin: (held) => ({ ...held, origin: undefined }),
  blocks: (held) => ({ ...held, blocks: [...held.blocks, { type: "text", text: "More" }] }),
} satisfies Edits<ChatMessage, "id">
const tables: [string, Record<string, Change>][] = [["message", messageEdits]]
for (const [key, edit] of Object.entries(originEdits)) tables.push(["origin", { [key]: originOf(edit) }])
for (const [key, edit] of Object.entries(entryEdits))
  tables.push(["origin entry", { [key]: originOf((origin) => ({ ...origin, entries: origin.entries.map((entry, index) => (index === 0 ? edit(entry) : entry)) })) }])
/** A table of one kind of block's edits as edits of the message holding that block at `at`. */
function blockEdits<Type extends Block["type"]>(type: Type, edits: Record<string, (block: BlockOf<Type>) => BlockOf<Type>>): [string, Record<string, Change>] {
  const of = isOf(type)
  const at = blocks.findIndex(of)
  const changes: Record<string, Change> = {}
  for (const [key, edit] of Object.entries(edits))
    changes[key] = (held) => ({ ...held, blocks: held.blocks.map((block, index) => (index === at && of(block) ? edit(block) : block)) })
  return [type, changes]
}
tables.push(blockEdits("proposed-plan", planEdits), blockEdits("text", textEdits), blockEdits("thinking", thinkingEdits),
  blockEdits("attachment", attachmentEdits), blockEdits("toolCall", callEdits), blockEdits("toolResult", resultEdits))
let edited = 0
for (const [table, edits] of tables)
  for (const [key, edit] of Object.entries(edits)) {
    const held = structuredClone(message)
    const next = edit(structuredClone(message))
    const name = `${table} ${key}`
    assert.ok(!isDeepStrictEqual(held, next), `${name}: the edit changes the message`)
    // Beside a message that stays, as a reply grows below its prompt: the list is rebuilt, and with it what's kept.
    const prompt: ChatMessage = { id: "prompt", role: "user", blocks: [{ type: "text", text: "Look" }] }
    const [, out] = reconcileMessages([prompt, held], [structuredClone(prompt), next])
    pin(`${name}: changed alone, it stops the message's reuse`, out !== held)
    pin(`${name}: changed alone, the message says what the new one does`, isDeepStrictEqual(out, next))
    // A block the edit didn't touch is the one held, whichever block it touched.
    const untouched = next.blocks.flatMap((block, index) => (isDeepStrictEqual(block, held.blocks[index]) ? [index] : []))
    pin(`${name}: the blocks it didn't touch are kept`, out !== undefined && out.blocks.length === next.blocks.length && untouched.every((index) => out.blocks[index] === held.blocks[index]))
    edited++
  }
console.log(`reuse: ${edited} fields, each changed alone, stop it`)
{
  const held = structuredClone(message)
  pin("every field: the same message read again is reused", reconcileMessages([held], [structuredClone(message)])[0] === held)
}

assert.deepEqual(misses, [], `Reuse kept what a fresh projection changed:\n${misses.join("\n")}`)

/** Counts every read of these entries' kind, which any conversion of them makes first. */
function watchReads(entries: readonly { type: string }[]) {
  const reads = { count: 0 }
  for (const entry of entries) {
    const type = entry.type
    Object.defineProperty(entry, "type", { get() { reads.count += 1; return type }, enumerable: true, configurable: true })
  }
  return reads
}

console.log(
  "Incremental projection preserves full-oracle output, history identity, tool IDs, plans, steering, base history, truncation and completion"
)
