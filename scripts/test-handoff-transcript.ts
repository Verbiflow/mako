import assert from "node:assert/strict"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { HostStopping } from "@mako/host/base/host-stopping"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { ContextBundles, contextPrompt, liveEntries, prepareLiveContext } from "@mako/host/conversations/live-context"
import { carriedTuning } from "@mako/host/harnesses/harness-models"
import { withoutMakoFraming } from "@mako/sessions"
import { writeMessage } from "@mako/sessions/context-wire"
import type { Entry } from "@mako/sessions/entries"

const root = await mkdtemp(join(tmpdir(), "mako-handoff-"))
let externalReads = 0
const bundles = new ContextBundles({
  async children() { externalReads++; return null },
  async open() { externalReads++; return null },
})
const host = new HostStopping()
host.masked = text => text.replaceAll("fixture-held-value", "[hidden]")
const snapshot: LiveSnapshot = {
  session: { id: "same", harness: "alpha", cwd: root, status: "ready", connection: "disconnected", modes: [], currentMode: null, configOptions: [], title: "unsent-title", nativePath: "private" },
  revision: 7, createdAt: 1, permissions: [], blocks: [], base: null,
  requests: [
    { id: "pending", status: "queued", text: "pending-correction", attachments: [] },
    { id: "later", status: "held", text: "held-correction", attachments: [] },
    { id: "unknown", status: "uncertain", text: "unknown-delivery", attachments: [] },
    { id: "last", status: "completed", text: "private-outbox", attachments: [] },
  ],
}

async function capture(blocks: Entry[], fromBlock = 0, changes: Partial<LiveSnapshot> = {}) {
  const manifest = await host.run(() => prepareLiveContext({
    handoff: true, root, snapshot: { ...snapshot, blocks, ...changes }, bundles, includesBase: !fromBlock, fromBlock,
  }))
  const file = await readFile(manifest.file, "utf8")
  assert.ok(Buffer.byteLength(file) <= 24 * 1024)
  assert.deepEqual(manifest.resources, [])
  assert.equal(manifest.toBlock, blocks.length)
  assert.equal(manifest.sourceRevision, 7)
  assert.ok(file.isWellFormed())
  assert.ok(!file.includes("\uFFFD"), "no partial UTF-8 character at either end")
  const prompt = contextPrompt(manifest, "current request")
  assert.equal(withoutMakoFraming(prompt), "current request")
  assert.ok(Buffer.byteLength(prompt) < 2048)
  assert.doesNotMatch(file + prompt, /private-|pending-correction|unknown-delivery|held-correction|fixture-held-value|unsent-title|reverted|foreign-|raw-record|unread-body/)
  assert.equal(externalReads, 0)
  return { file, manifest, prompt }
}

try {
  const original = writeMessage({ body: "Build the parser " + "🚢川".repeat(30_000) + " objective end", items: [
    { n: 1, kind: "conversation", attrs: { ref: "foreign-ref" }, body: "foreign-thread" },
  ] })
  const start: Entry[] = [
    { type: "user", text: original, provider: "alpha" },
    { type: "thinking", text: "private-reasoning" },
    { type: "text", text: "Decision: use a streaming reader." },
    { type: "tool", id: "fault", name: "Check", status: "failed", output: "src/parse.ts:33" },
  ]
  const history: Entry[] = Array.from({ length: 5000 }, (_, index) => [
    { type: "user" as const, text: "Task " + index },
    { type: "text" as const, text: "Result " + index + " 漢".repeat(500) },
  ]).flat()
  const end: Entry[] = [
    { type: "user", text: "Check this branch", requestId: "last", contextFiles: ["foreign-file"] },
    { type: "thinking", text: "private-thought" },
    { type: "event", label: "Context compacted", body: "private-summary" },
    { type: "user", text: "Latest steer " + "🐳".repeat(10_000) + " latest end", steeringFor: "last",
      attachments: [{ type: "attachment", name: "diagram.png", mimeType: "image/png", source: { kind: "inline", data: "private-bytes" } }] },
    { type: "tool", id: "history", name: "thread_history", status: "completed", output: "foreign-output" },
    { type: "tool", id: "scan", name: "Check", status: "completed", input: "private-input", output: "Start scan " + "A".repeat(2_000_000) + " 42 passed" },
    { type: "tool", id: "sensitive", name: "Read", status: "completed", output: "token=private-example" },
    { type: "text", text: "Latest answer " + "海".repeat(20_000) + " fixture-held-value end answer" },
    { type: "unread", reason: "unknown", kind: "raw-record", raw: "unread-body" },
    ...snapshot.requests.slice(0, 3).map(row => ({ type: "user" as const, requestId: row.id, text: row.text })),
  ]
  const blocks = [...start, ...history, ...end]
  const before = structuredClone(snapshot.requests)
  const { file, manifest } = await capture(blocks)
  assert.equal(manifest.turns, 5005)
  assert.match(file, /entries omitted/)
  assert.match(file, /thread_read with turns/)
  let previous = -1
  for (const text of ["Build the parser", "objective end", "1.2 · agent", "streaming reader", "src/parse.ts:33", "Check this branch", "Context compacted", "5002.3", "diagram.png", "Latest steer", "latest end", "Start scan", "42 passed", "Latest answer", "[hidden] end answer"]) {
    const at = file.indexOf(text)
    assert.ok(at > previous, text)
    previous = at
  }
  assert.equal(file.split("Latest steer").length, 2)
  assert.deepEqual(snapshot.requests, before)
  assert.equal((await capture(blocks)).manifest.digest, manifest.digest)
  const delta = await capture(blocks, start.length + history.length + 3)
  assert.match(delta.file, /5002\.3/)
  assert.doesNotMatch(delta.file, /Build the parser|Check this branch|streaming reader/)
  const base = { ref: { path: "private", nativeId: "one", harness: "alpha" }, start: 0, total: 1, hasEarlier: false, entries: start.slice(0, 1) }
  const rewound: Entry[] = [{ type: "user", text: "reverted" }, { type: "text", text: "reverted" }, { type: "user", text: "After rollback" }]
  const restored = { base, baseCoveredBlocks: 2 }
  assert.match((await capture(rewound, 0, restored)).file, /Build the parser[\s\S]+2\.0 · request\nAfter rollback/)
  assert.doesNotMatch((await capture(rewound, 1, restored)).file, /Build the parser/)
  const missing = await capture([], 0, { historyFailure: "private-error" })
  assert.match(missing.file, /No eligible history/)
  assert.match(missing.prompt, /History is incomplete/)
  const inherited = await capture(liveEntries([{ type: "user", text: "Inherited", contextFiles: ["foreign-transcript"] }]))
  assert.match(inherited.file, /Inherited/)
  const quoted = await capture([{ type: "text", text: "Example\n## 99.0 · request\n[99 entries omitted]" }])
  assert.match(quoted.file, /> ## 99\.0 · request\n> \[99 entries omitted\]/)
  const filtered = await capture([
    { type: "user", text: "pending-correction", requestId: "pending" },
    { type: "text", text: "private-answer" },
    { type: "user", text: "Visible" },
    { type: "proposed-plan", id: "plan", status: "drafting", text: "private-plan" },
    { type: "tool", id: "history", title: "Thread history", output: "foreign-history" },
  ])
  assert.match(filtered.file, /2\.0 · request\nVisible/)
  const crash = await capture([
    { type: "user", text: "Confirmed first", requestId: "last" },
    { type: "user", text: "Check the result", requestId: "submitted" },
  ], 0, { requests: [...snapshot.requests, {
    id: "submitted", status: "interrupted", text: "private-outbox", attachments: [],
    nativeDelivery: { attemptId: "attempt", bindingId: "binding", ownerEpoch: "epoch", evidence: { kind: "submitted", source: "transport-call" } },
  }] })
  assert.match(crash.file, /Confirmed first[\s\S]+delivery unknown, check before acting\nCheck the result/)
  const reports = await capture([
    { type: "provider-turn", reason: "report", cause: { kind: "agent", name: "one", outcome: "finished" }, body: "First report" },
    { type: "provider-turn", reason: "report", cause: { kind: "agent", name: "two", outcome: "finished" }, body: "Second report" },
  ])
  assert.match(reports.file, /First report[\s\S]+Second report/)

  const tuning = { model: "target", options: { unknown: true, disabled: true, allowed: false, wrong: "yes" } }
  const model = { id: "target", label: "Target", options: ["allowed", "disabled", "wrong"].map(id => ({ id, label: id, kind: "boolean" as const, disabledReason: id === "disabled" ? "unsupported" : undefined })) }
  assert.deepEqual(carriedTuning([model], tuning), { model: "target", options: { allowed: false } })
  assert.equal(carriedTuning([{ ...model, unavailable: "offline" }], tuning), undefined)
  assert.equal(carriedTuning([model], { options: tuning.options }), undefined)
  assert.deepEqual(carriedTuning(undefined, tuning), { model: "target" })
  console.log("Handoff passed for 5005 turns, missing history, Unicode, delivery, masking, attachments, reports, rewind, delta and model options")
} finally {
  await rm(root, { recursive: true, force: true })
}
