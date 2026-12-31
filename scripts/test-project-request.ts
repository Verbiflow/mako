import { accessModeId } from "@mako/host/contracts/access"
import assert from "node:assert/strict"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ProjectCoordination } from "@mako/host/contracts/project-coordination"
import { projectBrief } from "../src/lib/project-request.ts"
import { ProjectApexes } from "@mako/host/conversations/project-apex"
import { AgentsWorld } from "./lib/agents-world.ts"

const root = await mkdtemp(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "project-request-"))
const world = new AgentsWorld({ root, script: () => "Verified." })
try {
  let account = "one"
  const bindings = () => new ProjectApexes({
    store: () => world.store,
    account: () => account,
    project: folder => folder,
    archived: conversation => world.archived.has(conversation),
  })
  const projects = bindings()
  const draft = await projects.lookup(root, account)
  assert.equal(draft.thread, undefined)
  assert.deepEqual(await bindings().lookup(root + "/.", account), draft)
  assert.equal(world.prompts.length, 0)
  const options = { conversationId: draft.conversation, projectApexAccount: account, modeId: accessModeId("full"),
    initialRequest: { id: crypto.randomUUID(), text: "Check totals", attachments: [] } }
  const launch = (inputOptions = options) => projects.start(root, inputOptions, async (input, check) => {
    await Promise.resolve()
    await check()
    await world.live.start("codex", root, input)
  })
  const outcomes = await Promise.allSettled([launch(), launch({ ...options, initialRequest: { ...options.initialRequest, id: crypto.randomUUID(), text: "Review receipts" } })])
  assert.deepEqual(outcomes.map(row => row.status).sort(), ["fulfilled", "rejected"])
  await world.settle()
  const target = await bindings().lookup(root, account)
  assert.ok(target.thread)
  const thread = target.thread
  assert.ok(world.store.apex(thread))
  assert.equal(world.prompts.length, 1)
  const acceptedText = outcomes[0]?.status === "fulfilled" ? "Check totals" : "Review receipts"
  const rejectedText = acceptedText === "Check totals" ? "Review receipts" : "Check totals"
  assert.ok(world.prompts[0]?.text.includes(acceptedText))
  assert.ok(!world.prompts[0]?.text.includes(rejectedText))
  await assert.rejects(launch(), /Open the project/)
  await world.restart()
  assert.deepEqual(await bindings().lookup(root, account), target)
  await assert.rejects(launch(), /Open the project/)
  const savedRequests = world.live.snapshot(target.conversation)?.requests
  assert.deepEqual(savedRequests?.map(row => row.text), [acceptedText])
  const ordinary = await world.apex("codex")
  assert.notEqual(ordinary.conversation, target.conversation)
  assert.deepEqual(await bindings().lookup(root, account), target)
  world.archived.add(target.conversation)
  await assert.rejects(projects.lookup(root, account), /original Thread/)
  world.archived.delete(target.conversation)
  account = "two"
  await assert.rejects(projects.lookup(root, "one"), /Open the project/)
  assert.notEqual((await projects.lookup(root, account)).conversation, target.conversation)
  account = "one"
  const second = await mkdtemp(join(root, "other-"))
  const other = await projects.lookup(second, account)
  assert.notEqual(other.conversation, target.conversation)
  const startOther = { ...options, conversationId: other.conversation }
  await assert.rejects(projects.start(second, startOther, async (_input, check) => {
    account = "two"
    await check()
  }), /Open the project/)
  account = "one"
  assert.deepEqual(await projects.lookup(second, account), other)
  await assert.rejects(projects.lookup(join(second, "missing"), account), /Reconnect/)
  const lead = { conversation: target.conversation, caller: world.caller(target.conversation) }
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
  const task = "Check src/invoices/totals.ts"
  const solo = projectBrief(task, record, "", true)
  assert.match(solo, /Work solo/)
  assert.doesNotMatch(solo, /Round once/)
  world.say(target.conversation, solo)
  await world.settle()
  assert.deepEqual(world.prompts.map(row => row.conversation), [lead.conversation, lead.conversation])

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
  assert.equal(world.prompts.length, 4)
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
  const next = world.store.createSession({ operationId: crypto.randomUUID(), thread: world.store.journalPlacement(target.conversation)!.thread, actor: world.store.person() })
  const conversation = crypto.randomUUID()
  await world.live.start("codex", root, { conversationId: conversation, session: next.session })
  assert.deepEqual(await bindings().lookup(root, account), { thread, conversation, first: target.conversation })
  // Lose the response after the journal was accepted. A fresh host must not start it again.
  const lost = { ...startOther, initialRequest: { id: crypto.randomUUID(), text: "Confirm source", attachments: [] } }
  await assert.rejects(projects.start(second, lost, async (input, check) => {
    await check()
    await world.live.start("codex", second, input)
    throw new Error("Lost response")
  }), /Lost response/)
  await world.settle()
  const accepted = await bindings().lookup(second, account)
  assert.ok(accepted.thread)
  assert.equal(accepted.conversation, lost.conversationId)
  assert.equal(world.prompts.filter(prompt => prompt.conversation === accepted.conversation).length, 1)
  await assert.rejects(bindings().start(second, lost, async () => assert.fail("Repeated an uncertain start")), /Open the project/)
  assert.ok("released" in world.apexes.demote(accepted.thread))
  await assert.rejects(projects.lookup(second, account), /original Thread/)
  await assert.rejects(bindings().start(second, lost, async () => assert.fail("Recreated a former Apex")), /Open the project/)
  console.log("Persistent project Apex, concurrent first send, restart, account isolation, solo, two scripted Fins, deduplicated correction and selective handoff passed.")
} finally {
  await world.close()
  await rm(root, { recursive: true, force: true })
}
