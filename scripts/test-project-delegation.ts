import { z } from "zod"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { accessModeId } from "@mako/host/contracts/access"
import type { ApexActInput } from "@mako/host/contracts/apexes"
import { Apexes } from "@mako/host/conversations/apexes"
import { ProjectApexes } from "@mako/host/conversations/project-apex"
import { registerThreadTools, ThreadMoveAnswerSchema } from "@mako/host/conversations/thread-move-tool"
import { hostCallSchema } from "@mako/host/contracts/host-call-inputs"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { AgentsWorld } from "./lib/agents-world.ts"

const MessageText = z.string()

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
  const server = new McpServer({ name: "mako", version: "0" })
  let active = failed
  registerThreadTools(server, {
    caller: () => world.caller(draft.conversation),
    invoke: async (channel, args) => {
      assert.equal(channel, "mako:apex-act")
      const [actor, input] = hostCallSchema("mako:apex-act").parse(args)
      return ThreadMoveAnswerSchema.parse(await active.act(actor, input))
    },
  })
  const [ends, starts] = InMemoryTransport.createLinkedPair()
  await server.connect(starts)
  const client = new Client({ name: "test", version: "0" })
  await client.connect(ends)
  const inspect = async (input: ApexActInput) => {
    const result = await client.callTool({ name: "apex", arguments: { ...input } })
    assert.ok(Array.isArray(result.content))
    const message = MessageText.parse(result.content[0]?.text)
    return ThreadMoveAnswerSchema.parse(JSON.parse(message.replace(/^refused: [^\n]+\n/, "")))
  }
  const lost = { action: "coordinate", name: "Review", text: "Review statement", clientKey: "lost" } as const
  const uncertain = await inspect(lost)
  assert.ok("refused" in uncertain && uncertain.refused === "failed")
  const rows = world.live.listed().length
  active = apexes
  await world.settle()
  const empty = await inspect(lost)
  assert.equal(empty.status, "launched", JSON.stringify(empty))
  ThreadIdSchema.parse(empty.thread)
  assert.equal(world.live.listed().length, rows)
  assert.equal(world.prompts.length, beforeRefusal)
  const accepted = { ...lost, name: "Ledger", text: "Check the ledger", clientKey: "ledger" }
  const send = world.agents.sendProject.bind(world.agents)
  let request: string | undefined
  world.agents.sendProject = async (...args) => {
    const reply = await send(...args)
    if ("request" in reply) request = reply.request
    throw new Error("Lost acknowledgement")
  }
  assert.equal((await inspect(accepted)).refused, "failed")
  world.agents.sendProject = send
  assert.ok(request)
  const ledger = store.apexMessage(request)!
  await world.settle()
  assert.equal((await inspect(accepted)).request, request)
  assert.equal((await inspect({ ...accepted, text: "Different brief" })).refused, "invalid")
  world.archived.add(ledger.conversation)
  assert.equal((await inspect(accepted)).refused, "unavailable")
  world.archived.delete(ledger.conversation)
  const interrupted = { ...lost, name: "Totals", text: "Check monthly totals", clientKey: "totals" }
  const submit = world.live.submit.bind(world.live)
  world.live.submit = () => { throw new Error("Submission interrupted") }
  assert.ok((await inspect(interrupted)).refused)
  world.live.submit = submit
  const unknown = await inspect(interrupted)
  assert.equal(unknown.status, "unconfirmed", JSON.stringify(unknown))
  ThreadIdSchema.parse(unknown.thread)
  const create = { name: "Receipts", text: "Verify receipts", clientKey: "receipts" }
  const answers = await Promise.all([delegate(create), delegate(create)])
  assert.equal(answers.filter(row => "outcome" in row && row.outcome === "coordinated").length, 1)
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
  const prior = await delegate(create)
  assert.ok("outcome" in prior && prior.outcome === "handoff-status" && prior.status === "accepted")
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
  assert.ok("outcome" in repeated && repeated.outcome === "handoff-status" && repeated.status === "accepted", JSON.stringify(repeated))
  active = reopened
  const beforeInspection = world.prompts.length
  assert.deepEqual(await inspect(lost), empty)
  assert.deepEqual(await inspect(interrupted), unknown)
  const receipt = await inspect(accepted)
  assert.equal(receipt.status, "accepted")
  assert.equal(receipt.thread, ledger.thread)
  assert.equal(receipt.request, request)
  assert.equal((await inspect({ ...accepted, name: "Other" })).refused, "invalid")
  await client.close()
  await world.settle()
  assert.equal(world.prompts.length, beforeInspection)
  assert.equal(world.live.snapshot(ledger.conversation)?.requests.filter(row => row.id === request).length, 1)
  assert.equal(world.live.snapshot(conversation)?.requests.filter(request => request.text.includes("Verify receipts")).length, 1)
  console.log("Project work, ordinary Thread reuse and creation, nested Fin, dedupe, archive, stop and MCP receipt recovery across restart passed.")
} finally {
  await world.close()
  await rm(root, { recursive: true, force: true })
}
