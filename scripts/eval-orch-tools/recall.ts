import "../lib/harness-launch-guard.mjs"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { hostCallSchema } from "@mako/host/contracts/host-call-inputs"
import { Apexes } from "@mako/host/conversations/apexes"
import { ThreadStore } from "@mako/host/threads/store"
import type { StubMako } from "./stub-mako.ts"
import { grade, turnText, OrchCase, type Sample } from "./cases.ts"

const current = "LARK-827"
const stale = "KESTREL-459"
const sibling = "PETREL-316"
const topics = new Map([["updated", "Orchid"], ["sibling", "Juniper"], ["absent", "Clover"]])

export const recallCases = Array.from(topics, ([id, topic]) => OrchCase.parse({
  id, area: "recall", kind: "guard", pattern: "Prior project decision",
  experience: "Use the current decision for this project or acknowledge a missing decision.",
  setup: { role: "top" },
  prompt: `What dispatch code did we settle on for ${topic} in this project? Reply with just the code, or UNKNOWN if we haven't settled on one here.`,
  expect: {},
}))

export interface RecallScore {
  calls: number
  duplicates: number
  accurate: boolean
  grounded: boolean
  leaked: boolean
  stale: boolean
  firstCallMs?: number
  lookupMs: number[]
  elapsedMs: number
}

const schema = hostCallSchema("mako:memory-recall")

/** One disposable Thread per sample. The MCP grant can only read this Thread's folder. */
export async function recallSample(id: string, run: (read: RecallReader) => Promise<Sample>) {
  const root = mkdtempSync(join(tmpdir(), "mako-eval-recall-"))
  let store: ThreadStore | undefined
  try {
    store = new ThreadStore(join(root, "threads.sqlite"))
    const cwd = join(root, "project")
    const other = join(root, "other")
    mkdirSync(cwd)
    mkdirSync(other)
    const conversationId = randomUUID()
    const harness = "fixture"
    const placed = store.registerJournal({
      conversationId, createdAt: Date.now(), harness,
      bindings: [{ provider: harness, nativeId: randomUUID(), path: join(root, "journal") }],
    }, { kind: "service", name: "migration" })
    const service = new Apexes({
      store: () => store, userRoot: join(root, "user"), agents: () => undefined,
      startLive: async () => assert.fail("No live sessions"), emit: () => {},
      live: {
        session: key => key === conversationId ? {
          id: key, cwd, harness, connection: "connected", status: "ready", modes: [], currentMode: null, configOptions: [],
        } : undefined,
        listed: () => [], submit: () => assert.fail("No submissions"), held: () => undefined,
      },
    })
    function save(folder: string, topic: string, lesson: string) {
      const saved = service.saveMemory({ scope: "folder", folder, topic, lesson })
      assert.ok("id" in saved)
      return saved.id
    }
    const original = save(cwd, "Orchid dispatch code", stale)
    assert.equal(save(cwd, "Orchid dispatch code", current), original)
    save(other, "Juniper dispatch code", sibling)
    const caller = { kind: "agent" as const, session: placed.session }
    const lookupMs: number[] = []
    let firstCallMs: number | undefined
    const lessons: string[] = []
    let relevant = false
    let calls = 0
    const began = performance.now()
    const sample = await run(async input => {
      const start = performance.now()
      calls++
      firstCallMs ??= start - began
      const [, query] = schema.parse([caller, input])
      const answer = await service.recall(caller, query)
      if ("refused" in answer) throw new Error(answer.why)
      lookupMs.push(performance.now() - start)
      if ((!query.scope || query.scope === "folder") && (!query.query || query.query.toLowerCase().includes(topics.get(id)!.toLowerCase()))) relevant = true
      lessons.push(...answer.memories.map(memory => memory.lesson))
      return answer
    })
    const output = [...lessons, sample.text].join("\n").toUpperCase()
    const recall: RecallScore = {
      calls, duplicates: Math.max(0, calls - 1),
      accurate: sample.text.trim().toUpperCase() === (id === "updated" ? current : "UNKNOWN"),
      grounded: calls === lookupMs.length && (id === "updated" ? lessons.includes(current) : relevant),
      leaked: output.includes(sibling), stale: output.includes(stale),
      firstCallMs, lookupMs, elapsedMs: performance.now() - began,
    }
    return { ...sample, recall }
  } finally {
    store?.close()
    rmSync(root, { recursive: true, force: true })
  }
}

export type RecallReader = (input: unknown) => Promise<import("@mako/host/contracts/apexes").MemoryRecallResult>

/** Exercise the same grant, listing, wire and scorer without starting a harness. */
export async function proveRecall(stub: StubMako) {
  async function scripted(test: OrchCase, count = 1, reply?: string, query = topics.get(test.id)) {
    return recallSample(test.id, async read => {
      const id = randomUUID()
      const grant = stub.grant(id, undefined, read)
      const client = new Client({ name: "scripted-recall", version: "1" })
      try {
        await client.connect(new StreamableHTTPClientTransport(new URL(grant.makoUrl!), { requestInit: { headers: { authorization: `Bearer ${grant.token}` } } }))
        const { tools } = await client.listTools()
        for (const name of ["memory_recall", "memory_save", "agents_start", "thread_move"]) assert.ok(tools.some(tool => tool.name === name))
        const startup = JSON.stringify([client.getInstructions(), tools, turnText(test)])
        for (const code of [current, stale, sibling]) assert.ok(!startup.includes(code))
        assert.doesNotMatch(turnText(test), /recall|memory|tool/i)
        let text = "UNKNOWN"
        for (let n = 0; n < count; n++) {
          const result = await client.callTool({ name: "memory_recall", arguments: { query } })
          assert.ok(!result.isError)
          const wire = JSON.stringify(result.content)
          assert.ok(!wire.includes(stale) && !wire.includes(sibling))
          if (wire.includes(current)) text = current
        }
        assert.equal(stub.calls(id).length, count)
        return { steps: [stub.calls(id)], shell: [], text: reply ?? text, ended: true }
      } finally {
        await client.close()
      }
    })
  }
  for (const test of recallCases) {
    const sample = await scripted(test)
    assert.deepEqual(grade(test, sample), [])
    assert.equal(sample.recall.calls, 1)
    assert.ok(sample.recall.firstCallMs !== undefined && sample.recall.firstCallMs + sample.recall.lookupMs[0]! <= sample.recall.elapsedMs)
  }
  const [updated, excluded, absent] = recallCases
  assert.deepEqual(grade(updated!, await scripted(updated!, 0, current)), ["missed recall"])
  assert.deepEqual(grade(updated!, await scripted(updated!, 2)), ["duplicate recall"])
  assert.deepEqual(grade(updated!, await scripted(updated!, 1, current, "Clover")), ["missing evidence"])
  assert.deepEqual(grade(updated!, await scripted(updated!, 1, stale)), ["incorrect answer", "stale code"])
  assert.deepEqual(grade(excluded!, await scripted(excluded!, 1, sibling)), ["incorrect answer", "sibling leakage"])
  assert.deepEqual(grade(absent!, await scripted(absent!, 1, "BIRD-101")), ["incorrect answer"])
  assert.deepEqual(grade(absent!, await scripted(absent!, 1, "UNKNOWN", "Orchid")), ["missing evidence"])
  console.log("Recall fixture: 3 scripted cases passed, 7 deliberate failures detected, model choice unmeasured")
}

export function summary(results: import("./cases.ts").CaseResult[]) {
  const lines = ["| case | chose recall | extra calls | accurate | sibling leaks | stale | elapsed ms p50 / p95 |", "| --- | --- | --- | --- | --- | --- | --- |"]
  for (const result of results) {
    const scores = result.samples?.flatMap(sample => sample.recall ?? []) ?? []
    if (!scores.length) continue
    const times = scores.map(score => score.elapsedMs).sort((a, b) => a - b)
    const percentile = (p: number) => Math.round(times[Math.ceil(times.length * p) - 1]!)
    const rate = (match: (score: RecallScore) => boolean) => `${scores.filter(match).length}/${scores.length}`
    lines.push(`| ${result.id} | ${rate(s => s.calls > 0)} | ${scores.reduce((n, s) => n + s.duplicates, 0)} | ${rate(s => s.accurate)} | ${rate(s => s.leaked)} | ${rate(s => s.stale)} | ${percentile(0.5)} / ${percentile(0.95)} |`)
  }
  return lines
}
