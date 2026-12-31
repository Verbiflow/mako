import assert from "node:assert/strict"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ProjectCoordination } from "@mako/host/contracts/project-coordination"
import { projectBrief, projectDestination, projectOwners } from "../src/lib/project-request.ts"
import { AgentsWorld } from "./lib/agents-world.ts"

const root = await mkdtemp(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "project-request-"))
const world = new AgentsWorld({ root, script: () => "Verified." })
try {
  const lead = await world.apex("codex", "full")
  const thread = world.store.journalPlacement(lead.conversation)!.thread
  const owner = { thread, name: "Billing", handle: "billing-1234", conversation: lead.conversation, createdAt: 1, from: "new", by: "person" } as const
  const stamp = { ownerThreadId: thread, updatedAt: 1 }
  const record: ProjectCoordination = {
    projectId: "store", version: 4, threads: [{ threadId: thread, title: "Billing" }, { threadId: "child", parentThreadId: thread, title: "Invoices" }],
    claims: [{ id: "invoices", ownerThreadId: "child", updatedAt: 1, path: "src/invoices" }],
    decisions: [
      { ...stamp, id: "round", version: 2, summary: "Round once per invoice", evidenceIds: ["check", "check"] },
      { ...stamp, id: "other", version: 1, summary: "Unrelated work", evidenceIds: [] },
    ],
    evidence: [
      { ...stamp, id: "check", source: "invoice test", revision: "abcd123", summary: "Three fractional items lost a cent" },
      { ...stamp, id: "private", source: "unrelated", revision: "def456", summary: "Omit this" },
    ],
  }
  const owners = projectOwners(record, [owner, { ...owner, thread: "outside" }], new Set([thread, "outside"]))
  assert.deepEqual(owners, [owner])
  const clear = { level: "clear", to: thread, why: "Billing" } as const
  assert.equal(projectDestination(record, "Check totals", owners, clear).owner?.thread, thread)
  assert.equal(projectDestination(record, "Check totals", owners, { ...clear, to: "outside" }).owner, undefined)
  assert.equal(projectDestination(record, "Check totals", owners, { ...clear, level: "likely" }).owner, undefined)
  const task = "Check src/invoices/totals.ts"
  assert.equal(projectDestination(record, task, [], clear).owner, undefined)
  const conflict = { ...record, claims: [...record.claims, { ...stamp, id: "docs", path: "docs", ownerThreadId: "outside" }] }
  assert.equal(projectDestination(conflict, task + " docs/readme.md", owners, clear).conflict, true)
  assert.equal(projectDestination(record, "Check src/invoices2/test", owners).owner, undefined)
  const target = projectDestination(record, task, owners).owner
  assert.ok(target)
  const solo = projectBrief(task, record, "", true)
  assert.match(solo, /Work solo/)
  assert.doesNotMatch(solo, /Round once/)
  world.say(target.conversation, solo)
  await world.settle()
  assert.deepEqual(world.prompts.map(row => row.conversation), [lead.conversation])

  // A scripted coordinator follows the brief through the real Fin APIs. No provider or live profile.
  const brief = projectBrief("Verify totals and receipts", record, "round", false)
  assert.match(brief, /at most two Fins/)
  assert.equal(brief.match(/abcd123/g)?.length, 1)
  assert.doesNotMatch(brief, /Unrelated|Omit this/)
  const start = (name: string) => world.agents.start(lead.caller, {
    name, clientKey: name, cwd: root, harness: "codex", wake: "never", brief: { objective: "Check " + name + " independently.", packet: { decisions: [record.decisions[0]!.summary] } },
  })
  const totals = await start("totals")
  assert.ok("conversation" in totals && totals.conversation)
  await start("receipts")
  await world.settle()
  assert.equal(world.prompts.length, 3)
  const notes = await readFile(join(root, "user", "apexes", thread, "NOTES.md"), "utf8")
  assert.equal(notes.match(/Round once per invoice/g)?.length, 1)
  assert.doesNotMatch(notes, /Unrelated|Omit this/)
  const correction = { to: "fin:totals", text: "Recheck cents", clientKey: "correction", reply: "none" } as const
  await world.agents.send(lead.caller, correction)
  const repeated = await world.agents.send(lead.caller, correction)
  assert.ok("deduped" in repeated && repeated.deduped)
  await world.settle()
  assert.equal(world.prompts.filter(row => row.conversation === totals.conversation && row.text.includes("Recheck cents")).length, 1)
  const fresh = await world.apex("claude")
  world.say(fresh.conversation, brief)
  await world.settle()
  const received = world.prompts.find(row => row.conversation === fresh.conversation)?.text ?? ""
  assert.match(received, /Verify totals and receipts/)
  assert.match(received, /Round once per invoice/)
  assert.match(received, /abcd123/)
  assert.doesNotMatch(received, /Recheck cents|Unrelated|Omit this/)
  console.log("Project routing, solo, two scripted Fins, deduplicated correction and selective handoff passed.")
} finally {
  await world.close()
  await rm(root, { recursive: true, force: true })
}
