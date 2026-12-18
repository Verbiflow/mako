import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mock } from "node:test"
import { reviewedTarget, unwrapReviewed, type AgentRefused, type AgentsDirectInput, type AgentsRespondInput } from "@mako/host/contracts/agents"
import { HostCallInputs } from "@mako/host/contracts/host-call-inputs"
import { acpStore } from "@/state/acp-state"
import { applyLiveBatch, listLive } from "@/state/live-recovery"
import { currentAudience, keepAnswers, readAnswers, recoverAnswers, sameDrafts, sendAnswers, sendNote, type Draft } from "@/state/shiver-conversation"
import { AgentsWorld } from "./lib/agents-world.ts"
import { testScratch } from "./lib/test-scratch.mjs"

function kept<T extends object>(value: T | AgentRefused): T {
  assert.ok(!("refused" in value), JSON.stringify(value))
  return value
}

// Drive the desk's staged sender through the generated host inputs into the real answer ledger and queue.
const root = testScratch("shiver-requirements-")
const world = new AgentsWorld({ root, holdMs: 0, script: async () => "Acknowledged." })
try {
  const { conversation, caller } = await world.apex("codex", "full")
  const thread = world.store.journalPlacement(conversation)!.thread
  const scope = { conversation, thread }
  const start = async (name: string, report?: string) => kept(await world.agents.start(caller, {
    name, cwd: root, harness: "claude", wake: "never", clientKey: name, brief: { objective: name },
    ...(report && { requires: [{ kind: "decision", fin: "review", report, option: "Ship", by: "person" }] }),
  }))
  const settle = () => world.settle(150, 15_000, "ignore")
  const launches = (name: string) => world.prompts.filter(prompt => prompt.text.includes(`You're fin:${name},`)).length
  const review = await start("review")
  await settle()
  const fin = review.child!
  const ask = async (name: string) => {
    const report = kept(await world.agents.report(world.caller(review.conversation!), {
      clientKey: name, status: "done", summary: "Ready.", question: "Release?", decides: "person",
      options: [{ label: "Ship" }, { label: "Hold" }],
    }))
    await start(name, report.id)
    return report.id
  }
  const selected = await ask("selected")
  const canceled = await ask("canceled")
  const text = await ask("typed")
  const stale = await ask("stale")
  const conflict = await ask("conflict")
  const delayed = await ask("delayed")
  const removed = await ask("removed")
  const stamp = await ask("stamp")
  await settle()

  const inputs = new HostCallInputs()
  const calls: AgentsRespondInput[] = []
  const first = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const bridge = {
    agentsDirect: (id: string, input: AgentsDirectInput) => world.agents.direct(...inputs.of("mako:agents-direct").parse([id, input])),
    agentsRespond: async (id: string, wire: AgentsRespondInput) => {
      calls.push(wire)
      const result = await world.agents.respond(...inputs.of("mako:agents-respond").parse([id, wire]))
      if (unwrapReviewed(wire).ask === selected) {
        first.resolve()
        await resume.promise
        throw new Error("Lost the receipt after delivery")
      }
      return result
    },
  }
  Object.defineProperty(globalThis, "window", { value: { mako: bridge }, configurable: true })
  const saved = new Map<string, string>()
  let writable = true
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (!writable) throw new Error("Quota exceeded")
      saved.set(key, value)
    },
  } })
  acpStore.set({ activeKey: null, conversations: {}, threadSessions: {} })
  const { session, createdAt } = world.live.snapshot(conversation)!
  listLive([{ session, createdAt, threadId: thread, revision: 1 }])
  let revision = 1
  const refresh = () => {
    const agents = [...world.agents.roster(conversation)]
    applyLiveBatch({ id: conversation, revision: ++revision, updates: [], nativeAgents: { agents, limited: false } })
    return currentAudience(scope)!
  }
  const initial = refresh()
  const draft = (id: string): Draft => {
    const question = [...initial.decisions.values()].find(item => item.id === id)
    assert.ok(question)
    return { ...question, words: "Ship", ...(id !== text && { option: 0 }) }
  }
  const send = (items: Draft[], signal = new AbortController().signal) => {
    assert.ok(keepAnswers(scope, items, readAnswers(scope)))
    const restored = readAnswers(scope)
    return sendAnswers(scope, restored, restored, signal)
  }
  const note = { text: "Ship", recipients: [initial.people.get(fin)!] }
  assert.equal((await sendNote(scope, note, new AbortController().signal)).accepted.size, 1)
  await settle()
  assert.equal(refresh().decisions.size, 8)
  const wire = { fin, ask: reviewedTarget(selected), request: randomUUID(), option: 0 }
  assert.ok("refused" in await world.agents.respond(conversation, wire), "a host dropping the staged flag cannot answer")
  const other = await world.apex("codex", "full")
  assert.ok("refused" in await world.agents.respond(other.conversation, { ...wire, staged: true }))
  const group = [draft(selected), draft(canceled)]
  assert.ok(keepAnswers(scope, group))
  writable = false
  assert.equal((await sendAnswers(scope, group, group, new AbortController().signal)).accepted, 0)
  assert.equal(calls.length, 0)
  writable = true
  recoverAnswers(scope)
  assert.equal(launches("selected"), 0)

  const stop = new AbortController()
  const pending = send(group, stop.signal)
  await first.promise
  await settle()
  assert.ok(world.store.answerOf(selected)?.delivered)
  assert.equal(launches("selected"), 1, "the host released the start before the desk learned the outcome")
  assert.ok(readAnswers(scope).every(item => item.attempt))
  stop.abort()
  resume.resolve()
  const lost = await pending
  assert.equal(lost.accepted, 0)
  assert.ok(lost.left.find(item => item.id === selected)?.uncertain)
  assert.ok(sameDrafts(lost.left.filter(item => item.id === canceled), [draft(canceled)]))
  const reopened = readAnswers(scope)
  await sendAnswers(scope, reopened, reopened, new AbortController().signal)
  assert.equal(calls.length, 1)
  assert.ok(kept(await world.agents.respond(conversation, calls[0]!)).deduped)
  assert.ok("refused" in await world.agents.respond(conversation, { ...wire, staged: true }))

  kept(await world.agents.report(world.caller(review.conversation!), {
    status: "progress", summary: "Withdrawn.", clientKey: "withdraw", supersedes: [stale],
  }))
  kept(await world.agents.respond(conversation, { fin, ask: conflict, option: 1, request: randomUUID() }))
  const partial = await send([draft(text), draft(stale), draft(conflict)])
  assert.equal(partial.accepted, 1)
  assert.deepEqual(partial.left.map(item => item.id), [stale, conflict])
  assert.equal(world.store.answerOf(text)?.choice, undefined)

  // Another window removes the second marker while the first call awaits its receipt.
  const sending = send([draft(delayed), draft(removed)])
  const markers = readAnswers(scope)
  assert.ok(keepAnswers(scope, markers.filter(item => item.id !== removed), markers))
  assert.equal((await sending).accepted, 1)
  assert.equal(world.store.answerOf(removed), undefined)
  recoverAnswers(scope, true)
  await settle()
  assert.equal(launches("delayed"), 1)

  const failure = mock.method(world.store, "markAnswerDelivered", () => { throw new Error("Disk unavailable") })
  assert.equal((await send([draft(stamp)])).accepted, 1)
  failure.mock.restore()
  await settle()
  assert.equal(world.store.answerOf(stamp)?.delivered, undefined)
  assert.equal(launches("stamp"), 0, "the desk receipt cannot replace the host delivery stamp")
  for (let i = 0; i < 2; i++) {
    await world.restart()
    await settle()
    assert.ok(world.store.answerOf(stamp)?.delivered)
    for (const name of ["stamp", "delayed", "selected"]) assert.equal(launches(name), 1, name)
    for (const name of ["typed", "stale", "conflict", "canceled", "removed"]) assert.equal(launches(name), 0, name)
    assert.deepEqual([...refresh().decisions.values()].map(item => item.id).sort(), [canceled, removed].sort())
  }
  console.log("Shiver choices, conflicts, cancellation, competing edits and both receipt failures survived two restarts")
} finally {
  await world.close()
}
