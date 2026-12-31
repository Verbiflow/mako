import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { accessModeId } from "@mako/host/contracts/access"
import type { ApexActInput } from "@mako/host/contracts/apexes"
import { Apexes } from "@mako/host/conversations/apexes"
import { ProjectApexes } from "@mako/host/conversations/project-apex"
import { AgentsWorld } from "./lib/agents-world.ts"

const root = await mkdtemp(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "project-delegation-"))
const world = new AgentsWorld({ root, inStartedFolder: true, publicationOwner: "owner", script: () => "Checked." })
try {
  const store = world.store
  let owner = "owner"
  let signedIn = "one"
  const projects = new ProjectApexes({
    store: () => store, account: () => signedIn, publicationOwner: () => owner, project: folder => folder,
    archived: conversation => world.archived.has(conversation),
  })
  const apexes = new Apexes({
    projectApexes: projects, store: () => store, agents: () => world.agents, live: world.live,
    userRoot: join(root, "user"), emit: event => world.events.push(event),
    startLive: async (harness, folder, input) => { await world.live.start(harness, folder, input) },
  })
  const draft = await projects.lookup(root, signedIn)
  await projects.start(root, {
    conversationId: draft.conversation, projectApexAccount: signedIn, modeId: accessModeId("full"),
    initialRequest: { id: crypto.randomUUID(), text: "Summarize the plan", attachments: [] },
  }, async (options, check) => {
    await check()
    await world.live.start("codex", root, options)
  })
  await world.settle()
  assert.equal(world.prompts.length, 1)
  const caller = world.caller(draft.conversation)
  const delegate = (input: Omit<ApexActInput, "action">) => apexes.act(caller, { ...input, action: "coordinate" })
  const existing = await world.apex("codex", "full")
  const id = store.journalPlacement(existing.conversation)!.thread
  world.say(existing.conversation, "Original direct work")
  await world.settle()
  const task = { to: id, text: "Check invoices", clientKey: "invoices" }
  const sent = await delegate(task)
  assert.ok("outcome" in sent && sent.outcome === "coordinated", JSON.stringify(sent))
  assert.equal(sent.thread, id)
  await world.settle()
  assert.equal(world.prompts.filter(row => row.conversation === existing.conversation && row.text.includes("Check invoices")).length, 1)
  assert.equal(store.edges().of(id), undefined)
  assert.equal(store.apex(id), undefined)
  assert.equal(world.live.snapshot(existing.conversation)?.requests[0]?.text, "Original direct work")
  // Another key cannot silently substitute a new root for an invalid existing reference.
  assert.ok("refused" in await delegate({ ...task, to: "thread:", name: "Invoices", clientKey: "bad-target" }))
  const beforeRefusal = world.prompts.length
  signedIn = "another"
  owner = "another-owner"
  assert.ok("refused" in await delegate({ ...task, clientKey: "other-account" }))
  signedIn = "one"
  owner = "owner"
  const elsewhere = crypto.randomUUID()
  await world.live.start("codex", await mkdtemp(join(root, "foreign-")), { conversationId: elsewhere, modeId: accessModeId("full") })
  assert.ok("refused" in await delegate({ ...task, to: store.journalPlacement(elsewhere)!.thread, clientKey: "foreign" }))
  assert.ok("refused" in await delegate({ ...task, text: "Conflicting brief" }))
  assert.ok("refused" in await delegate({ ...task, to: undefined, name: "Reused key" }))
  assert.equal(world.prompts.length, beforeRefusal)
  // A lost reply after creation must not create a second coordinator or transfer the task.
  const failed = new Apexes({
    projectApexes: projects, store: () => store, agents: () => world.agents, live: world.live,
    userRoot: join(root, "user"), emit: event => world.events.push(event),
    startLive: async (harness, folder, input) => {
      await world.live.start(harness, folder, input)
      throw new Error("Lost reply")
    },
  })
  const lost = { action: "coordinate", name: "Review", text: "Review statement", clientKey: "lost" } as const
  const uncertain = await failed.act(caller, lost)
  assert.ok("refused" in uncertain && uncertain.refused === "failed")
  const rows = world.live.listed().length
  assert.ok("refused" in await apexes.act(caller, lost))
  assert.equal(world.live.listed().length, rows)
  assert.equal(world.prompts.length, beforeRefusal)
  const create = { name: "Receipts", text: "Verify receipts", clientKey: "receipts" }
  const answers = await Promise.all([delegate(create), delegate(create)])
  assert.equal(answers.filter(row => "refused" in row).length, 1)
  const started = answers.find(row => "outcome" in row && row.outcome === "coordinated")
  assert.ok(started && "outcome" in started && started.outcome === "coordinated", JSON.stringify(answers))
  await world.settle()
  const conversation = store.apexMessage(started.request)!.conversation
  assert.equal(store.edges().of(started.thread), undefined)
  assert.equal(store.apex(started.thread), undefined)
  const child = await world.agents.start(world.caller(conversation), {
    name: "proof", clientKey: "proof", cwd: root, harness: "codex", wake: "never", brief: { objective: "Verify tax independently." },
  })
  assert.ok("conversation" in child && child.conversation)
  await world.settle()
  assert.equal(store.edges().of(store.journalPlacement(child.conversation)!.thread)?.parent, started.thread)
  assert.ok("refused" in await delegate(create))
  assert.equal(world.prompts.filter(row => row.conversation === conversation && row.text.includes("Verify receipts")).length, 1)
  world.archived.add(existing.conversation)
  assert.ok("refused" in await delegate({ ...task, clientKey: "archive" }))
  world.archived.delete(existing.conversation)
  world.endWith(existing.conversation, { lastStop: "cancelled" })
  world.say(existing.conversation, "Stop here")
  await world.settle()
  const before = world.prompts.length
  assert.ok("refused" in await delegate({ ...task, clientKey: "stopped" }))
  assert.ok("refused" in await delegate({ ...task, to: store.journalPlacement(child.conversation)!.thread, clientKey: "fin" }))
  assert.ok("refused" in await apexes.act(existing.caller, { ...create, action: "coordinate" }))
  await world.settle()
  assert.equal(world.prompts.length, before)
  await world.restart()
  world.say(draft.conversation, "Check prior handoff receipt")
  await world.settle()
  const reopened = new Apexes({
    projectApexes: new ProjectApexes({ store: () => world.store, account: () => signedIn, publicationOwner: () => owner, project: folder => folder }),
    store: () => world.store, agents: () => world.agents, live: world.live,
    userRoot: join(root, "user"), emit: event => world.events.push(event),
    startLive: async () => assert.fail("A repeated handoff started another root"),
  })
  const stopped = await reopened.act(world.caller(draft.conversation), { ...task, to: started.thread, clientKey: "cold", action: "coordinate" })
  assert.ok("refused" in stopped, "a cold recipient cannot be woken by project selection")
  const repeated = await reopened.act(world.caller(draft.conversation), { ...create, action: "coordinate" })
  assert.ok("refused" in repeated && repeated.why.includes("already attempted"), JSON.stringify(repeated))
  assert.equal(world.live.snapshot(conversation)?.requests.filter(request => request.text.includes("Verify receipts")).length, 1)
  console.log("Direct project work, ordinary Thread reuse and creation, nested Fin, dedupe, archive and stop protections passed.")
} finally {
  await world.close()
  await rm(root, { recursive: true, force: true })
}
