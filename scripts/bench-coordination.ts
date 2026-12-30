import assert from "node:assert/strict"
import { frontDoorNote } from "@mako/host/contracts/agent-tools"
import { withoutFinReports } from "@mako/host/contracts/fin-reports"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { AgentWakes, digest, type Notice } from "@mako/host/conversations/agent-wakes"

// Compare identical host inputs. The driver echoes each ask once during dispatch, before the receipt returns.
// Count dispatch attempts separately from turns. A real driver may also deduplicate by request ID.
for (const count of [0, 4, 16]) {
  const roster = Array.from({ length: count }, (_, i) => ({
    name: `part-${i}`, harness: "fixture", topic: `Check component ${i}`, state: { kind: "working" as const },
  }))
  const notices = roster.map((fin, i): Notice => ({
    id: `notice:${i}`, label: fin.name, fin, from: "00000000-0000-4000-8000-000000000001",
    report: {
      id: `report:${i}`, child: ThreadIdSchema.parse(`00000000-0000-4000-8000-${String(i).padStart(12, "0")}`),
      status: "done", summary: `Verified ${i}.\n\n${"x".repeat(i % 4 === 0 ? 7500 : 120)}`, ownerGeneration: 1, at: 1,
    },
  }))
  let attempts = 0
  const delivered: string[] = []
  const wakes = new AgentWakes({
    ready: () => "steer", unsent: () => [], carried: () => false,
    admit: () => assert.fail("unexpected queued turn"), rewrite: () => false,
    assign: () => {}, unconfirmed: () => assert.fail("unexpected uncertainty"),
    delivered: ids => delivered.push(...ids), counts: () => "Working.",
    steer: () => {
      attempts += 1
      if (!echoed) {
        echoed = true
        wakes.notice("parent", current)
      }
      return Promise.resolve(true)
    },
  })
  let current: Notice
  let echoed = false
  for (const notice of notices) {
    current = { ...notice, report: { ...notice.report, status: "blocked", question: "Which version?", summary: "Waiting." } }
    echoed = false
    wakes.notice("parent", current)
    await Promise.resolve()
    wakes.notice("parent", current)
  }
  assert.equal(new Set(delivered).size, count)
  wakes.dispose()
  const render = () => frontDoorNote(roster, 2).join("\n") + (count ? withoutFinReports(digest(notices, "Done.")) : "")
  const text = render()
  for (const [i, fin] of roster.entries()) {
    assert.ok(text.includes(fin.name))
    assert.ok(text.includes(`Verified ${i}.`))
  }
  if (!count) assert.equal(text, "")
  const samples = Array.from({ length: 60 }, () => {
    const start = performance.now()
    render()
    return performance.now() - start
  }).slice(10).sort((a, b) => a - b)
  console.log(JSON.stringify({
    count, attempts, receipts: delivered.length, unique: new Set(delivered).size,
    exactPointers: text.split('agents_read {"child":').length - 1, bytes: Buffer.byteLength(text),
    medianRenderMs: samples[25], p95RenderMs: samples[47],
  }))
}
