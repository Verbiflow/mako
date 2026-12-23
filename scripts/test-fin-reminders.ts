import assert from "node:assert/strict"
import { createHash, randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { Tiktoken } from "js-tiktoken/lite"
import o200kBase from "js-tiktoken/ranks/o200k_base"
import { z } from "zod"
import { unwatchedWork } from "@mako/host/base/event-loop"
import type { AgentRefused } from "@mako/host/contracts/agents"
import { readFinReports } from "@mako/host/contracts/fin-reports"
import type { ReportAction } from "@mako/host/contracts/report-actions"
import { decodeRuntimeValue } from "@mako/host/contracts/runtime-value"
import { AgentAnswerSchema, declareAgentMethods, registerAgentTools } from "@mako/host/conversations/agent-tools"
import { HostMethods } from "@mako/host/transport/methods"
import { AgentsWorld } from "./lib/agents-world.ts"

const ContentSchema = z.tuple([z.object({ type: z.literal("text"), text: z.string() })])
const StatusActions = z.object({
  total: z.number(),
  oldest: z.object({ agents_read: z.object({ child: z.string(), report: z.string() }) }),
})
/**
 * A follow-up as `agents_read` says it to a model: what to do, on what, at which version, without the IDs the reader
 * asked by or the times (`agent-tool-compact.ts`); its disposition only once it isn't pending.
 */
const ActionReadSchema = z.object({
  report: z.string(),
  target: z.object({ ref: z.string(), version: z.string() }),
  action: z.string(),
  version: z.number(),
  ago: z.string(),
  disposition: z.looseObject({ kind: z.string() }).optional(),
})
type ActionRead = Omit<z.infer<typeof ActionReadSchema>, "ago">
const PageSchema = z.object({ items: z.array(ActionReadSchema), next: z.string().optional() })
/** What a read says of an action, without its age. */
const said = ({ report, target, action, version, disposition }: z.infer<typeof ActionReadSchema>): ActionRead => ({ report, target, action, version, ...(disposition && { disposition }) })
/** The same of an action as the store keeps it. */
const asRead = ({ report, target, action, version, disposition }: ReportAction): ActionRead => ({ report, target, action, version, ...(disposition.kind !== "pending" && { disposition }) })
const root = mkdtempSync(join(tmpdir(), "fin-reminders-"))
const encoder = new Tiktoken(o200kBase)
const measure = (kind: string, text: string) => {
  const size = { bytes: Buffer.byteLength(text), tokens: encoder.encode(text).length }
  console.log(kind, size)
  return size
}
function kept<T extends object>(value: T | AgentRefused): T {
  assert.ok(!("refused" in value), JSON.stringify(value))
  return value
}
const held = Promise.withResolvers<void>()
const world = new AgentsWorld({ root, policy: () => ({ rules: [], forLeads: "Verify the exact target." }), script: async turn => {
  if (turn.text.endsWith("Hold Apex")) {
    held.resolve()
    await turn.world.hold(turn.conversation)
  }
  return "ok"
} })
const client = new Client({ name: "reminders", version: "1" })
try {
  const apex = await world.apex("codex", "full")
  const child = "review"
  const fin = kept(await world.agents.start(apex.caller, { name: child, clientKey: child, harness: "claude", cwd: root, brief: { objective: "Return review results." } }))
  await world.settle(80)
  const caller = world.caller(fin.conversation!)
  const last = () => world.prompts.filter(p => p.conversation === apex.conversation).at(-1)!.text
  // The cards are the person's: what Mako shows for the prompt, never what its harness is sent.
  const lastShown = () => { const prompt = world.prompts.filter(p => p.conversation === apex.conversation).at(-1)!; return prompt.shown ?? prompt.text }
  const send = async (text: string) => {
    world.live.submit(apex.conversation, randomUUID(), text, [], undefined, undefined, undefined, { kind: "service", name: "auto-continue" })
    await world.settle(80)
    assert.ok(last().endsWith(text))
    return last()
  }
  const summary = (i: number) => `Review ${i} verified the proposed changes. The relevant tests pass and the follow-up needs a separate decision on the exact revision.`
  const report = async (i: number) => kept(await world.agents.report(caller, {
    clientKey: `review-${i}-${randomUUID()}`, status: "done", summary: summary(i),
    action: `Review the changes in proposal ${i} and record the disposition once the independent checks finish.`,
    followUp: { ref: `https://example.com/example/project/pull/${100 + i}`, version: createHash("sha1").update(String(i)).digest("hex") },
  }))
  world.say(apex.conversation, "Hold Apex")
  await held.promise
  const question = kept(await world.agents.report(caller, { status: "done", clientKey: "ask", summary: "A separate question.", question: "Which target should receive the next review?" }))
  const results = []
  for (let i = 0; i < 28; i++) results.push(await report(i))
  world.release(apex.conversation)
  await world.settle(100)
  const burst = last()
  const burstShown = lastShown()
  const cards = readFinReports(burstShown).reports
  assert.deepEqual(cards.map(card => card.report).sort(), [question, ...results].map(r => r.id).sort())
  const large = measure("28 actions and one question", burst)
  // Each report carries its action and the call that settles it, about 400 bytes: far less than the model call that
  // reading one back would take. This bounds what else a crowded wake says.
  assert.ok(large.bytes < 28_000 && large.tokens < 10_500)
  assert.equal(burst.match(/ · action /g)?.length, 8)
  assert.ok(burst.includes(results.at(-1)!.followUp!.target.version))
  const repeat = await send("Continue.")
  const size = measure("Unchanged", repeat)
  const methods = new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: value => value, breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork })
  declareAgentMethods(methods, () => world.agents)
  const server = new McpServer({ name: "mako", version: "1" })
  registerAgentTools(server, { caller: () => apex.caller, filled: () => ({ cwd: root }), invoke: async (channel, args) => AgentAnswerSchema.parse(decodeRuntimeValue(await methods.invoke(channel, args))) })
  const [host, agent] = InMemoryTransport.createLinkedPair()
  await server.connect(host)
  await client.connect(agent)
  const call = async (name: string, args: Parameters<Client["callTool"]>[0]["arguments"]) => {
    const result = await client.callTool({ name, arguments: args })
    const [{ text }] = ContentSchema.parse(result.content)
    assert.ok(!result.isError, text)
    return AgentAnswerSchema.parse(JSON.parse(text))
  }
  // The short reminder points to the oldest action, even though the wake describes the eight newest.
  const status = await call("agents_status", {})
  const actions = StatusActions.parse(status.actions)
  assert.equal(actions.total, 28)
  assert.deepEqual(actions.oldest.agents_read, { child: fin.child, report: results[0]!.id })
  const combined = measure("Unchanged reminder and compact status", repeat + "\n" + JSON.stringify(status))
  assert.match(repeat, /agents_status.*actions\.oldest\.agents_read/)
  const listed = await call("agents_list", {})
  const [source] = z.tuple([z.object({ child: z.string(), pendingActions: z.number(), pendingQuestions: z.number() })]).parse(listed.children)
  assert.deepEqual(source, { child: fin.child, pendingActions: 28, pendingQuestions: 1 })
  const recovered: ActionRead[] = []
  let afterAction: string | undefined
  do {
    const read = await call("agents_read", afterAction ? { child: source.child, afterAction } : actions.oldest.agents_read)
    const page = PageSchema.parse(read.actions)
    // The report asked by is the first of its page, and said there once, not again as its own follow-up.
    if (!afterAction) assert.ok(page.items[0]?.report === results[0]!.id && read.followUp === undefined, JSON.stringify(read.followUp))
    recovered.push(...page.items.map(said))
    afterAction = page.next
    assert.ok(recovered.length <= results.length)
  } while (afterAction)
  assert.deepEqual(recovered, results.map(result => asRead(result.followUp!)))
  const { report: id, target, version } = recovered[11]!
  await call("agents_settle", { to: child, report: id, version, target, disposition: { kind: "defer", reason: "Still waiting.", resume: "Review slot opens." }, clientKey: "defer" })
  const changed = await send("Continue.")
  assert.ok(measure("Deferred off-page action", changed).tokens < 400)
  const latest = await report(28)
  await world.settle(100)
  const wake = last()
  const wakeShown = lastShown()
  // Random IDs move this by some 40 tokens a run.
  assert.ok(measure("Next wake", wake).tokens < 700)
  assert.deepEqual(readFinReports(wakeShown).reports.map(card => card.report), [latest.id])
  const again = await send("Continue.")
  measure("Unchanged after wake", again)
  const read = await call("agents_read", { child, report: id })
  assert.deepEqual(ActionReadSchema.parse(read.followUp).target, target)
  const pending = z.object({ asks: z.array(z.object({ id: z.string() })) }).parse(read.pending)
  assert.deepEqual(pending.asks, [{ id: question.id }])
  assert.equal((await call("agents_answer", { to: child, ask: pending.asks[0]!.id, answer: "Park", clientKey: "park" })).ask, question.id)
  assert.equal(world.store.reportActionInbox(world.store.journalPlacement(apex.conversation)!.thread).total, 29)
  assert.ok(combined.bytes < 1500 && combined.tokens < 500)
  assert.ok(size.bytes < 600 && size.tokens < 150, "unchanged turns carry only a short reminder")
  assert.match(repeat, /28 pending/)
  assert.match(repeat, /fin:review.*you/)
  assert.match(repeat, /agents_read/)
  assert.ok(!repeat.includes(question.id) && !again.includes(latest.id))
  assert.ok(changed.includes(id) && changed.includes(target.version) && changed.includes("v2") && changed.includes("Review slot opens."))
  assert.ok(wake.includes(latest.followUp!.target.version) && !wake.includes(target.version))
  assert.equal(wake.split(summary(28)).length, 2, "the structured wake carries the summary just once")
} finally {
  await client.close()
  await world.close()
  rmSync(root, { recursive: true, force: true })
}
