import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { testScratch } from "./lib/test-scratch.mjs"
import { AGENT_TOOLS, type AgentsStartInput } from "@mako/host/contracts/agent-tools"
import type { AgentRefused } from "@mako/host/contracts/agents"
import type { FinRequirement } from "@mako/host/contracts/fin-requirements"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { PULL_READ_FAILED_MS, type PullReading } from "@mako/host/contracts/pull-waits"
import { FINISHED_CLOSE_MS } from "@mako/host/conversations/fin-states"
import { agentToolSchema } from "@mako/host/conversations/agent-tools"
import { AgentsWorld, STARTABLE } from "./lib/agents-world.ts"

const revision = "a".repeat(40)
const other = "b".repeat(40)
const url = "https://github.com/example/repo/pull/14"
const commit = (fin: string) => ({ kind: "commit", fin, revision } as const)
const merge = (fin: string) => ({ kind: "merge", fin, url, head: revision } as const)
const startSchema = agentToolSchema(AGENT_TOOLS.find(tool => tool.verb === "start")!)
assert.deepEqual(startSchema.parse({ clientKey: "review", brief: { objective: "Review" }, requires: [commit("build")] }), { clientKey: "review", brief: { objective: "Review" }, requires: [commit("build")] })

function kept<T extends object>(result: T | AgentRefused): T {
  assert.ok(!("refused" in result), JSON.stringify(result))
  return result
}

const root = testScratch("mako-fin-requirements-")
let advance = 0
let reads = 0
let reading: PullReading | null = { state: "open", head: revision, checks: [], reviews: [], url }
let paused: Promise<PullReading | null> | undefined
let running = Promise.withResolvers<void>()
const world = new AgentsWorld({
  root, holdMs: 0, now: () => Date.now() + advance,
  readPull: async target => {
    assert.equal(target.repository, "example/repo")
    assert.equal(target.number, 14)
    reads++
    return paused ?? reading
  },
  script: async turn => {
    if (turn.text.includes("Await release")) {
      running.resolve()
      await turn.world.hold(turn.conversation)
    }
    return "Acknowledged."
  },
})
try {
  const apex = await world.apex("claude", "full")
  const start = (name: string, requires?: FinRequirement[], extra: Partial<AgentsStartInput> = {}) =>
    world.agents.start(apex.caller, { name, clientKey: name, cwd: root, harness: "claude", wake: "never", brief: { objective: name }, requires, ...extra })
  const launches = (name: string) => world.prompts.filter(p => p.text.includes(`You're fin:${name},`)).length
  const settle = () => world.settle(200, 15_000, "ignore")
  const count = (name: string, expected: number) => assert.equal(launches(name), expected, name)
  const producer = async (name: string, harness = "claude") => {
    running = Promise.withResolvers<void>()
    const fin = kept(await start(name, undefined, { harness, brief: { objective: "Await release" } }))
    assert.ok(fin.conversation)
    await running.promise
    return fin.conversation
  }
  const result = async (id: string, rev = revision) => {
    kept(await world.agents.report(world.caller(id), { status: "done", summary: `Claimed ${revision}`, clientKey: "result",
      artifacts: [{ kind: "commit", ref: rev }, { kind: "pull-request", ref: url }] }))
    world.release(id)
    await settle()
  }

  for (const harness of STARTABLE) {
    const name = "source-" + harness
    const id = await producer(name, harness)
    const use = "use-" + harness
    const need = [commit(name)]
    const [a, b] = await Promise.all([start(use, need), start(use, need)])
    assert.ok(kept(a).why?.includes(revision))
    assert.equal(kept(b).deduped, true)
    count(use, 0)
    await result(id)
    count(use, 1)
    assert.ok(kept(await start(use, need)).deduped)
  }
  console.log("commit artifacts and concurrent retries across", STARTABLE.length, "harnesses")

  const broken = await producer("broken")
  kept(await start("failed-source", [commit("broken")]))
  kept(await world.agents.report(world.caller(broken), { clientKey: "failed", status: "failed", summary: "No result." }))
  world.release(broken)
  await settle()
  count("failed-source", 0)
  assert.ok("refused" in await start("missed", [commit("broken")]))
  kept(await world.agents.report(world.caller(broken), { clientKey: "corrected", status: "done", summary: "Ready.", artifacts: [{ kind: "commit", ref: revision }] }))
  kept(await start("retried", [commit("broken")]))
  await settle()
  count("failed-source", 0)
  count("retried", 1)
  console.log("a corrected source requires a fresh start after terminal failure")

  const files = await producer("publish")
  const digest = "d".repeat(64)
  const file = { fin: "publish", kind: "file", ref: "summary.json", sha256: digest } as const
  kept(await start("exact-file", [file]))
  kept(await start("wrong-file", [{ ...file, ref: "previous.json" }]))
  kept(await world.agents.report(world.caller(files), { clientKey: "published", status: "done", summary: "Published.",
    artifacts: [{ kind: "file", ref: file.ref, sha256: digest }, { kind: "file", ref: "previous.json", sha256: "e".repeat(64) }] }))
  world.release(files)
  await settle()
  count("exact-file", 1)
  count("wrong-file", 0)
  console.log("digest and ref must come from the same file artifact")

  const id = await producer("build")
  const stranger = await world.apex("claude", "full")
  assert.ok("refused" in await world.agents.start(stranger.caller, { brief: { objective: "Wrong scope" }, clientKey: "foreign", cwd: root, requires: [commit(world.store.journalPlacement(id)!.thread)] }))
  assert.ok("refused" in await start("remote", [commit("build")], { place: "cloud" }))
  for (const invalid of [[commit("missing")], [commit("cycle")], [{ ...commit("build"), revision: "abc" }], [{ ...merge("build"), url: url + "?head=other" }], [merge("build"), { ...merge("build"), head: other }]]) {
    assert.ok("refused" in await start("cycle", invalid))
  }
  kept(await start("ordinary", undefined, { after: ["build"] }))
  kept(await start("wrong", [commit("build")]))
  assert.ok("refused" in await start("wrong", [{ ...commit("build"), revision: other }]), "a retry cannot change a gate")
  assert.ok("refused" in await start("future", [commit("wrong")]))
  await result(id, other)
  count("ordinary", 1)
  count("wrong", 0)
  assert.ok("refused" in await start("obsolete", [commit("build")]), "an impossible requirement is refused before queueing")
  const pull = [merge("build")]
  kept(await start("merged", pull))
  kept(await start("also", pull))
  assert.ok(kept(await world.agents.read(apex.caller, { child: "merged" })).text.includes("example/repo#14"))
  await world.agents.pulls.tick()
  assert.equal(reads, 1, "one GitHub reading serves both dependents")
  count("merged", 0)
  advance += FINISHED_CLOSE_MS + 60_000
  assert.ok(!(await world.agents.closeFinished()).includes(world.store.journalPlacement(id)!.thread), "waiting for evidence keeps the source open")
  await world.restart()
  reading = { ...reading, state: "merged" }
  await world.agents.pulls.tick()
  await settle()
  for (const use of ["merged", "also"]) count(use, 1)
  await world.restart()
  await world.agents.pulls.tick()
  await settle()
  for (const use of ["merged", "also"]) count(use, 1)
  count("wrong", 0)
  console.log("ordinary after, scope, revision mismatch, coalesced pull reads and restart")

  for (const [name, change] of [["stale", { head: other }], ["redirect", { url: url + "1" }], ["closed", { state: "closed" }], ["unknown", { head: undefined }]] as const) {
    reading = { state: "merged", url, head: revision, checks: [], reviews: [], ...change }
    kept(await start(name, pull))
    advance += 600_000
    await world.agents.pulls.tick()
    await settle()
    count(name, 0)
  }

  reading = null
  kept(await start("unreadable", pull))
  advance += 600_000
  await world.agents.pulls.tick()
  advance += PULL_READ_FAILED_MS + 1
  await world.agents.pulls.tick()
  await settle()
  count("unreadable", 0)
  assert.deepEqual(world.agents.pulls.keys(), [], "an exhausted read does not strand a watcher")
  const delayed = Promise.withResolvers<PullReading | null>()
  paused = delayed.promise
  kept(await start("cancel", pull))
  advance += 600_000
  const tick = world.agents.pulls.tick()
  kept(await world.agents.stop(apex.caller, { child: "cancel", reason: "Cancel the review" }))
  kept(await start("replacement", pull))
  delayed.resolve({ state: "merged", url, head: revision, checks: [], reviews: [] })
  await tick
  paused = undefined
  await settle()
  count("cancel", 0)
  count("replacement", 0)
  reading = { state: "merged", url, head: revision, checks: [], reviews: [] }
  advance += 600_000
  await world.agents.pulls.tick()
  await settle()
  count("replacement", 1)
  count("cancel", 0)
  console.log("wrong head, URL, closed, missing head and cancellation during read")

  const review = await producer("review")
  const ask = (key: string) => world.agents.report(world.caller(review), { clientKey: key, status: "done", decides: "person", summary: "Ready.", question: "Release?", options: [{ label: "Ship" }, { label: "Hold" }] })
  const first = kept(await ask("one"))
  const second = kept(await ask("two"))
  world.release(review)
  await settle()
  const choice = { kind: "decision", by: "person", fin: "review", report: first.id, option: "Ship" } as const
  assert.ok("refused" in await start("wrong-source", [{ ...choice, fin: "build" }]))
  assert.ok("refused" in await start("wrong-choice", [{ ...choice, option: "OK" }]))
  assert.ok("refused" in await start("wrong-actor", [{ ...choice, by: "apex" }]))
  kept(await start("ship", [choice, { ...commit("build"), revision: other }]))
  kept(await start("hold", [{ ...choice, option: "Hold" }]))
  const detail = kept(await world.agents.read(apex.caller, { child: "ship" }))
  assert.deepEqual(detail.requires?.[0], choice)
  assert.ok(detail.next?.includes("agents_stop"))
  const status = kept(await world.agents.status(apex.caller, { detail: true }))
  assert.ok(status.list.find(item => item.name === "ship")?.why?.includes("Ship"))
  const child = world.store.journalPlacement(review)!.thread
  const pick = (ask: string) => world.agents.respond(apex.conversation, { fin: child, ask, option: 0, request: randomUUID() })
  kept(await world.agents.direct(apex.conversation, { to: child, text: "Ship", request: randomUUID() }))
  await settle()
  kept(await pick(second.id))
  await settle()
  count("ship", 0)
  await world.restart()
  kept(await pick(first.id))
  await settle()
  count("ship", 1)
  count("hold", 0)
  await world.restart()
  await settle()
  count("ship", 1)
  count("hold", 0)
  console.log("only the delivered choice on the bound report can release a decision gate")

  const third = kept(await ask("three"))
  const pending = { ...choice, report: third.id }
  kept(await start("retired", [pending]))
  const fake = world.store.claimAnswer({ ask: third.id, child: ThreadIdSchema.parse(child), op: "claim", by: "person", choice: "Ship", answer: "Ship", text: "Ship", request: randomUUID(), at: Date.now() })
  assert.ok(fake.claimed)
  assert.ok(kept(await world.agents.read(apex.caller, { child: "retired" })).text.includes("Ship"), "a claim is not delivery")
  world.store.releaseAnswer(third.id, "claim")
  kept(await world.agents.report(world.caller(review), { status: "progress", clientKey: "supersede", summary: "Scope changed.", supersedes: [third.id] }))
  await settle()
  count("retired", 0)
  assert.ok("refused" in await start("superseded", [pending]))
  const last = kept(await ask("four"))
  kept(await start("different", [{ ...choice, report: last.id }]))
  kept(await world.agents.respond(apex.conversation, { fin: child, ask: last.id, answer: "Ship", request: randomUUID() }))
  await settle()
  count("different", 0)
  count("retired", 0)
  const key = kept(await world.agents.report(world.caller(review), { clientKey: "apex", status: "done", summary: "Review.", question: "Go?", options: [{ label: "Ship" }, { label: "Hold" }] }))
  kept(await start("chosen", [{ ...choice, report: key.id, by: "apex" }]))
  kept(await world.agents.answer(apex.caller, { to: "review", clientKey: "choose", ask: key.id, answer: "Ship" }))
  await settle()
  count("chosen", 1)
  count("different", 0)
  console.log("an unconfirmed claim, supersession and free-text reply never release work")
} finally {
  await world.close()
}
