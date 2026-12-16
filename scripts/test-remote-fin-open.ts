import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { finLocation } from "@mako/host/conversations/fin-location"
import { AgentsWorld } from "./lib/agents-world.ts"

test("the Fin roster names the Session of the conversation that asks", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "fin-opening-"))
  const world = new AgentsWorld({ root, script: (turn) => turn.text.endsWith("Stay open") ? turn.world.hold(turn.conversation).then(() => "Done") : "Finished" })
  t.after(async () => {
    await world.close()
    await rm(root, { recursive: true, force: true })
  })
  const apex = await world.apex("codex")
  world.say(apex.conversation, "Stay open")
  await t.waitFor(() => assert.ok(world.live.atWork(apex.conversation)))
  const started = await world.agents.start(apex.caller, { brief: { objective: "Review" }, harness: "claude", name: "review", clientKey: "review", cwd: root })
  assert.ok(!("refused" in started) && started.conversation && started.child)
  await t.waitFor(() => assert.equal(world.live.held(started.conversation!)?.requests[0]?.status, "completed"))
  const thread = ThreadIdSchema.parse(started.child)
  const tab = world.store.createSession({ operationId: randomUUID(), thread, actor: world.store.person() })
  const newer = randomUUID()
  await world.live.start("claude", root, { conversationId: newer, session: tab.session, initialRequest: { id: randomUUID(), text: "Check", attachments: [] } })
  await t.waitFor(() => assert.equal(world.live.held(newer)?.requests[0]?.status, "completed"))
  const answer = world.ask(newer, "Continue?")
  await t.waitFor(() => assert.ok(world.agents.personAsk(apex.conversation)))
  const location = finLocation(world.store.journalPlacement(apex.conversation)!, world.agents.roster(apex.conversation), thread)
  const ask = world.agents.personAsk(apex.conversation)!
  await world.agents.respond(apex.conversation, { fin: ask.fin, ask: ask.ask.id, request: randomUUID(), allow: true })
  await answer
  world.release(apex.conversation)
  assert.equal(location?.agent.child?.conversation, newer)
  assert.equal(location?.agent.child?.session, tab.session)
})

test("a newer parent tab can select a Fin whose journal names the tab that started it", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "fin-parent-"))
  const world = new AgentsWorld({ root, script: () => "Finished" })
  t.after(async () => {
    await world.close()
    await rm(root, { recursive: true, force: true })
  })
  const apex = await world.apex("codex")
  const original = world.store.journalPlacement(apex.conversation)!
  const started = await world.agents.start(apex.caller, { brief: { objective: "Review" }, harness: "claude", name: "review", clientKey: "review", cwd: root })
  assert.ok(!("refused" in started) && started.conversation && started.child)
  const tab = world.store.createSession({ operationId: randomUUID(), thread: original.thread, actor: world.store.person() })
  const newer = randomUUID()
  await world.live.start("codex", root, { conversationId: newer, session: tab.session })
  const parent = world.store.journalPlacement(newer)!
  const lookup = finLocation(parent, world.agents.roster(newer), started.child)
  const snapshot = world.live.snapshot(started.conversation)
  assert.equal(lookup?.parent.session, tab.session)
  assert.notEqual(tab.session, original.session)
  assert.equal(snapshot?.parent?.session, original.session)
  assert.equal(snapshot?.parent?.thread, lookup?.parent.thread)
  assert.equal(snapshot?.threadId, started.child)
  assert.equal(snapshot?.sessionId, lookup?.agent.child?.session)
  assert.equal(snapshot?.session.id, lookup?.agent.child?.conversation)
})
