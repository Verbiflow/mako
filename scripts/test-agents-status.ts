import assert from "node:assert/strict"
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { mock } from "node:test"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { Tiktoken } from "js-tiktoken/lite"
import o200kBase from "js-tiktoken/ranks/o200k_base"
import { unwatchedWork } from "@mako/host/base/event-loop"
import type { HarnessStanding } from "@mako/host/contracts/account-usage"
import { AGENT_TOOL_ROLES, STATUS_LISTED, STATUS_SPEND_BASIS, type AgentsStartInput, type AgentsStatusInput } from "@mako/host/contracts/agent-tools"
import { edgeStopped, type AgentRefused, type ChildState } from "@mako/host/contracts/agents"
import type { LiveRequest } from "@mako/host/contracts/live-conversations"
import type { LiveSessionState, TokenCounts } from "@mako/host/contracts/providers-acp"
import { decodeRuntimeValue } from "@mako/host/contracts/runtime-value"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { conversationBuckets, harnessRow, spendOf, statusAnswer, threadSpendOf, type SpendBucket, type StatusFacts, type StatusFinFacts } from "@mako/host/conversations/agent-status"
import { AgentAnswerSchema, declareAgentMethods, registerAgentTools } from "@mako/host/conversations/agent-tools"
import { StartQueue } from "@mako/host/conversations/start-queue"
import { startConversationMcp } from "@mako/host/tools/conversation-mcp"
import { claudeFailureEvidence } from "@mako/host/harnesses/claude/failure-evidence"
import { HostMethods } from "@mako/host/transport/methods"
import { z } from "zod"
import { claudeSdkOptions } from "@mako/host/harnesses/claude/sdk-options"
import { ProviderLaunchTrace } from "@mako/host/harnesses/provider-launch"
import { LiveJournal } from "@mako/host/conversations/live-journal"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import { HarnessProfiles } from "@mako/host/harnesses/harness-profiles"
import { ProviderProfileCache } from "@mako/host/harnesses/provider-profile-cache"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { recordedCatalog } from "./model-catalogs.ts"
import { AgentsWorld, type WorldAccount } from "./lib/agents-world.ts"

/**
 * `agents_status` (`npm run test:agents-status`): an Apex's work in one read, from what the host holds.
 *
 * The answer's parts on their own: counts that agree with every surface but for a Fin waiting out a usage limit, which
 * is queued; why each queued Fin waits; a compact list of what isn't idle or done, every Fin with `detail`; spend by
 * model and billing route from turns' measured spend, a harness's own totals, or Mako's price, and a conversation
 * memory doesn't hold counted unread rather than read in; each harness's room from its account's last reading.
 *
 * Then an Apex on the scripted model with Fins in every state (one needing the person, two at work, one queued for a
 * slot, one starting after another, one waiting out its harness's limit, one failed, one done) calls it through the
 * `mako` server, as its harness would, and reads the right counts and spend; the answer's size is held.
 */
const encoder = new Tiktoken(o200kBase)
/** A tool's answer as the MCP client reads it: its text. */
const ToolText = z.array(z.looseObject({ type: z.literal("text"), text: z.string() })).min(1)
/** What the door said, as far as it's compared with the engine's own answer. */
const DoorStatus = z.looseObject({ fins: z.record(z.string(), z.number()), list: z.array(z.looseObject({ name: z.string() })) })
const tokensOf = (text: string) => encoder.encode(text).length
const NOW = Date.UTC(2026, 11, 2, 18)
const MINUTE = 60_000

function kept<T extends object>(value: T | AgentRefused): T {
  assert.ok(!("refused" in value), JSON.stringify(value))
  return value
}

// Exercise the model's JSON separately from the engine. Hold its facts fixed while timing MCP round trips.
const unconfirmed = "Last known working. The last check could not confirm this Fin. List it again to check its owner without waking it."
const report = "6d02cbbc-4934-4083-a1b5-53bc640bdd8a"
const child = "59856b4b-3417-42c2-8779-1cda1c028999"
const owner = ThreadIdSchema.parse("f0710776-4d38-4eb9-a290-1a5ce344076b")
const large: StatusFacts = {
  fins: Array.from({ length: 122 }, (_, i) => ({
    name: `verify-release-${i}`, harness: "codex", runsOn: "GPT · Extra high · Fast", startedAt: NOW - (i + 20) * MINUTE,
    state: i < 11 ? { kind: "working" } : i === 11 ? { kind: "idle" } : { kind: "ended", outcome: "done" },
    ...(i < 5 && { unconfirmed, where: "cloud" }),
    report: { status: "done", at: NOW - 15 * MINUTE, line: "Previous checks passed. " + "More details in the review. ".repeat(5) },
    prs: [{ number: 400 + i, repository: "example/app", state: "reported", url: `https://github.com/example/app/pull/${400 + i}` }],
    spent: { usd: 0.25, tokens: 20_000 },
  })),
  room: { tree: { running: 11 }, here: { working: 6, of: 8 }, machines: { running: 0, of: 5 }, cloud: { runs: ["codex", "claude"], not: ["cursor"] } },
  actions: { total: 28, oldest: { owner, report, version: 3, agents_read: { child, report } } },
  harnesses: [
    { harness: "codex", working: 6, account: "fixture@example.com", route: "subscription", left: 14, window: "5h", resets: "in 1h", read: "2m ago" },
    { harness: "claude", working: 0, account: "fixture@example.com", route: "subscription", left: 0, out: true, window: "7d", resets: "in 1d" },
  ],
  spend: {
    threads: 118, unread: 5,
    models: [
      { harness: "codex", model: "gpt", route: "subscription", usd: 29, tokens: 2_320_000 },
      { harness: "claude", model: "opus", route: "api", usd: 0.5, tokens: 10_000 },
      { harness: "devin", model: "swe", route: "subscription", usd: 0, tokens: 900, unpriced: 1, billed: { credits: 2 } },
    ],
    byRole: [{ role: "worker", fins: 117, usd: 29, tokens: 2_320_900 }, { role: "apex", fins: 1, usd: 0.5, tokens: 10_000 }],
  },
  context: { used: 95_000, compactsAt: 160_000, left: 41 },
}
const small: StatusFacts = {
  fins: [
    { name: "check", harness: "codex", startedAt: NOW, state: { kind: "blocked", on: "lead", question: "Which release?" } },
    { name: "build", harness: "codex", startedAt: NOW, state: { kind: "ended", outcome: "failed", reason: "Outcome unknown" }, report: { status: "failed", line: "Outcome unknown. Do not retry.", at: NOW } },
  ],
  room: { tree: { running: 1 } }, spend: { threads: 3, unread: 0, models: [] }, harnesses: [],
}
const StatusArgs = z.object({ detail: z.boolean().optional() })
const ToolResult = z.object({ content: ToolText, isError: z.boolean().optional() })
for (const role of AGENT_TOOL_ROLES) {
  const server = new McpServer({ name: "mako", version: "1" })
  const client = new Client({ name: role, version: "1" })
  const [a, b] = InMemoryTransport.createLinkedPair()
  const snapshot = (facts: StatusFacts) => ({ compact: statusAnswer(facts, false, NOW), full: statusAnswer(facts, true, NOW) })
  let answers = snapshot(large)
  registerAgentTools(server, {
    caller: () => ({ kind: "agent", session: "fixture" }), filled: () => ({}),
    invoke: async (_, args) => AgentAnswerSchema.parse(StatusArgs.parse(args[1]).detail ? answers.full : answers.compact),
  }, role)
  await server.connect(a)
  await client.connect(b)
  try {
    const call = async (detail: boolean) => {
      const result = ToolResult.parse(await client.callTool({ name: "agents_status", arguments: detail ? { detail } : {} }))
      assert.ok(!result.isError)
      return result.content[0]!.text
    }
    if (role === "thread") {
      for (const facts of [small, large]) {
        answers = snapshot(facts)
        for (const detail of [false, true]) {
          const text = await call(detail)
          const samples = []
          for (let i = 0; i < 60; i++) {
            const start = performance.now()
            await call(detail)
            if (i >= 10) samples.push(performance.now() - start)
          }
          samples.sort((x, y) => x - y)
          console.log(`MCP ${facts.fins.length} Fins detail=${detail}: ${Buffer.byteLength(text)} bytes, ${tokensOf(text)} o200k_base, p50 ${samples[24]!.toFixed(3)} ms, p95 ${samples[47]!.toFixed(3)} ms`)
        }
      }
    }
    answers = snapshot(large)
    const compact = await call(false)
    const full = await call(true)
    const answer = DoorStatus.parse(JSON.parse(compact))
    assert.ok(!compact.includes("@example.com") && !full.includes("@example.com"), "MCP never sends account labels")
    assert.deepEqual(answer.fins, { total: 122, needs: 0, working: 6, queued: 0, idle: 1, failed: 0, done: 110, unconfirmed: 5 })
    assert.equal(answer.more, 111)
    assert.equal(answer.list.filter(row => row.state === "unconfirmed").length, 5)
    assert.equal(answer.unconfirmedWhy, unconfirmed)
    assert.equal(compact.split(unconfirmed).length, 2)
    assert.doesNotMatch(compact, /Previous checks|byRole|"prs"|Extra high/)
    assert.deepEqual(answer.actions, large.actions)
    assert.deepEqual(answer.room, large.room)
    assert.deepEqual(answer.context, large.context)
    assert.deepEqual(answer.harnesses, large.harnesses.map(({ account: _account, ...room }) => room))
    assert.deepEqual(answer.spend, { models: large.spend.models, threads: 118, unread: 5, usd: 29.5, basis: "API prices, excludes billed units" })
    assert.deepEqual(JSON.parse(full), { ...answers.full, harnesses: answer.harnesses })
    assert.ok(tokensOf(compact) < 750 && Buffer.byteLength(compact) < 2400)
    assert.deepEqual(answers, snapshot(large), "the model view never edits the host answer")
    answers.compact.list[0]!.why = "Owner unavailable"
    const mixed = DoorStatus.parse(JSON.parse(await call(false)))
    assert.equal(mixed.unconfirmedWhy, undefined)
    assert.equal(mixed.list[0]!.why, "Owner unavailable")
    assert.equal(mixed.list[1]!.why, unconfirmed)
    // Fins whose cloud machines sleep share one reason too, given once beside the list rather than on every row.
    const asleep = "Its cloud machine is asleep, so it runs no turn now. It was last known working."
    answers = snapshot({ ...large, fins: large.fins.map(fin => fin.unconfirmed ? { ...fin, unconfirmed: undefined, asleep } : fin) })
    const sleeping = await call(false)
    const slept = DoorStatus.parse(JSON.parse(sleeping))
    assert.equal(slept.list.filter(row => row.state === "asleep").length, 5)
    assert.equal(slept.asleepWhy, asleep)
    assert.equal(sleeping.split(asleep).length, 2)
    assert.doesNotMatch(sleeping, /Previous checks/)
    answers = snapshot(small)
    const brief = await call(false)
    assert.ok(tokensOf(brief) < 150)
    assert.match(brief, /Which release/)
    assert.match(brief, /Outcome unknown. Do not retry/)
    const delegated = { total: 1, oldest: { report, owner, version: 2, agents_read: { child: owner, view: "actions" as const } } }
    answers = snapshot({ ...small, fins: [], actions: delegated })
    const own = DoorStatus.parse(JSON.parse(await call(false)))
    assert.equal(own.fins.total, 0)
    assert.deepEqual(own.actions, delegated, "a custodian reads only its own assignments")
  } finally {
    await client.close()
    await server.close()
  }
}

// The Thread's outer result budget also applies after registration, on HTTP and on SDK grants.
{
  const folder = mkdtempSync(join(tmpdir(), "mako-status-"))
  const refusal = { refused: "access", why: "This Thread can't inspect another tree." }
  const unknown = "The owner could not confirm the outcome. Do not retry."
  const full = statusAnswer(large, true, NOW)
  const children = full.list.map(row => ({ name: row.name, state: { kind: "working" }, note: "🧪".repeat(160) }))
  const reading = { child, name: "check", unconfirmed, state: { kind: "working" }, text: "Cached report. ".repeat(2500) }
  const codes: (string | undefined)[] = []
  let mode: "ok" | "denied" | "failed" = "ok"
  const endpoint = await startConversationMcp({ authorizeAgent() {} }, async () => null, [
    (server, session) => registerAgentTools(server, {
      caller: () => ({ kind: "agent", session: session() }), filled: () => ({}),
      invoke: async channel => {
        if (mode === "denied") return refusal
        if (mode === "failed") throw new Error(unknown)
        if (channel === "mako:agents-list") return { children }
        if (channel === "mako:agents-read") return reading
        return AgentAnswerSchema.parse(full)
      },
    }, "lead"),
  ], undefined, undefined, conversation => conversation === "http" ? folder : undefined, undefined, {
    heard: call => codes.push(call.code), harnessOf: () => "fixture",
  })
  const http = new Client({ name: "http", version: "1" })
  const sdk = new Client({ name: "sdk", version: "1" })
  try {
    const grant = endpoint.mint("binding", "http")
    await http.connect(new StreamableHTTPClientTransport(new URL(grant.makoUrl!), { requestInit: { headers: { Authorization: `Bearer ${grant.token}` } } }))
    const [a, b] = InMemoryTransport.createLinkedPair()
    await (await endpoint.mint("local", "sdk").makoServer!()).connect(a)
    await sdk.connect(b)
    const read = async (client: Client, name = "agents_status") => {
      const result = ToolResult.parse(await client.callTool({ name, arguments: name === "agents_status" ? { detail: true } : name === "agents_read" ? { child } : {} }))
      assert.equal(!!result.isError, mode !== "ok")
      const text = result.content[0]!.text
      assert.ok(text.length < 2000, `${name} overflow should be a short, complete JSON object (${text.length})`)
      return AgentAnswerSchema.parse(JSON.parse(text))
    }
    const overflow = z.object({ overflow: z.object({ file: z.string(), chars: z.number() }) })
    for (const name of ["agents_status", "agents_list", "agents_read"]) {
      const result = await read(http, name)
      if (name === "agents_read") {
        assert.equal(result.unconfirmed, unconfirmed)
        assert.equal(result.truncated, true)
        assert.ok(!readdirSync(join(folder, "tool-output")).some(file => file.startsWith(name)))
        assert.deepEqual(await read(sdk, name), result)
        continue
      }
      const { file, chars } = overflow.parse(result).overflow
      assert.ok(file.startsWith(join(folder, "tool-output", name)))
      const saved = readFileSync(file, "utf8")
      assert.equal(chars, saved.length)
      if (name === "agents_status") {
        assert.deepEqual(result.fins, full.fins)
        assert.deepEqual(result.actions, full.actions)
        assert.deepEqual(result.spend, { usd: 29.5, threads: 118, unread: 5, basis: STATUS_SPEND_BASIS })
        assert.deepEqual(DoorStatus.parse(JSON.parse(saved)).list, full.list)
        assert.ok(!saved.includes("@example.com"))
      } else {
        assert.deepEqual(JSON.parse(saved), { children })
      }
      const missing = await read(sdk, name)
      assert.match(z.object({ unkept: z.string() }).parse(missing.overflow).unkept, /no scratch/)
    }
    mode = "denied"
    assert.deepEqual(await read(http), refusal)
    assert.equal(codes.at(-1), refusal.refused)
    mode = "failed"
    assert.deepEqual(await read(sdk), { error: unknown })
    assert.equal(codes.at(-1), "failed")
  } finally {
    await Promise.all([http.close(), sdk.close()])
    endpoint.close()
    rmSync(folder, { recursive: true, force: true })
  }
}

// ── The answer's parts ──
{
  const fin = (name: string, state: ChildState, extra: Partial<StatusFinFacts> = {}): StatusFinFacts => ({ name, state, harness: "Claude", runsOn: "Opus 5.5", startedAt: NOW - 30 * MINUTE, ...extra })
  const facts: StatusFinFacts[] = [
    fin("decide", { kind: "ended", outcome: "done", decision: { question: "Merge #12?", on: "person" } }, { report: { status: "done", line: "Opened #12.", at: NOW - 5 * MINUTE }, prs: [{ repository: "acme/app", number: 12, url: "https://github.com/acme/app/pull/12", state: "open" }] }),
    fin("build", { kind: "working", step: "Running npm test" }, { quietSince: NOW - 20 * MINUTE }),
    fin("asks-apex", { kind: "blocked", question: "Which branch?", on: "lead" }),
    fin("slot", { kind: "queued", reason: "place-full", ahead: 1 }),
    fin("after", { kind: "queued", reason: "place-full", ahead: 0, after: ["build"] }),
    fin("device", { kind: "queued", reason: "device-offline", ahead: 0 }, { where: "device:studio" }),
    fin("held", { kind: "queued", reason: "place-full", ahead: 0, held: "build" }),
    fin("limited", { kind: "working", step: "Waiting for Claude's usage limit to reset" }, { limit: "Claude's usage limit resets 1:00 PM PST" }),
    fin("broke", { kind: "ended", outcome: "failed", reason: "npm test failed: 3 suites" }),
    fin("rests", { kind: "idle" }),
    ...Array.from({ length: 5 }, (_, index) => fin(`done-${index}`, { kind: "ended", outcome: "done" }, { spent: { usd: 0.5, tokens: 1000 } })),
  ]
  const spend = { models: [], threads: 3, unread: 0 }
  const compact = statusAnswer({ fins: facts, room: { tree: { running: 2 } }, spend, harnesses: [] }, false, NOW)
  assert.deepEqual(compact.fins, { total: 15, needs: 1, working: 2, queued: 5, idle: 1, failed: 1, done: 5 }, "every Fin counted once, a limit's wait as queued")
  assert.deepEqual(compact.waits, { slot: 1, after: 1, device: 1, held: 1, limit: 1 }, "each queued Fin by why it waits")
  assert.deepEqual(compact.list.map((row) => row.name), ["decide", "build", "asks-apex", "slot", "after", "device", "held", "limited", "broke"], "what needs someone first, then work, waits and failures; idle and done ones are counted")
  assert.equal(compact.more, 6)
  const row = (name: string) => compact.list.find((each) => each.name === name)!
  assert.deepEqual(row("decide"), { name: "decide", state: "needs", why: "the person decides: Merge #12?", on: "Claude · Opus 5.5", age: "30m", report: "done 5m ago: Opened #12.", prs: ["#12"] })
  assert.equal(row("build").quiet, "20m", "working with nothing to show")
  assert.equal(row("asks-apex").state, "working", "a question its Apex answers is still work, for the person")
  assert.match(row("asks-apex").why!, /^asks you: Which branch\?/)
  assert.equal(row("limited").wait, "limit")
  assert.equal(row("limited").why, "Claude's usage limit resets 1:00 PM PST")
  assert.equal(row("device").where, "device:studio")
  assert.match(row("after").why!, /Starts after build/)
  assert.equal(row("broke").why, "npm test failed: 3 suites")
  assert.equal(compact.spend.basis, STATUS_SPEND_BASIS)
  assert.equal("usd" in row("decide"), false, "a compact row carries no spend")

  const detail = statusAnswer({ fins: facts, room: { tree: { running: 2 } }, spend, harnesses: [] }, true, NOW)
  assert.equal(detail.list.length, 15, "detail names every Fin")
  assert.equal(detail.more, undefined)
  assert.deepEqual(detail.list.find((each) => each.name === "decide")!.prs, ["#12 https://github.com/acme/app/pull/12"], "with its PR's link")
  assert.equal(detail.list.find((each) => each.name === "done-0")!.usd, 0.5)

  const many = Array.from({ length: 20 }, (_, index) => fin(`w-${index}`, { kind: "working" }))
  const capped = statusAnswer({ fins: many, room: { tree: { running: 20 } }, spend, harnesses: [] }, false, NOW)
  assert.equal(capped.list.length, STATUS_LISTED)
  assert.equal(capped.more, 20 - STATUS_LISTED)
  console.log("parts: counts, waits, the compact list and detail")
}

// ── Spend: measured turns, a running turn, a harness's own totals, Mako's price, and what memory doesn't hold ──
{
  const tokens = (input: number, output: number): TokenCounts => ({ input, output, cacheRead: 0, cacheWrite: 0 })
  const session = (harness: string, extra: Partial<LiveSessionState> = {}): LiveSessionState => ({ id: "c", harness, cwd: "/", status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [], settings: { model: `${harness}-model` }, ...extra })
  const request = (spend: NonNullable<LiveRequest["spend"]>): Pick<LiveRequest, "status" | "spend"> => ({ status: "completed", spend })
  const held: Parameters<typeof conversationBuckets>[0] = {
    session: session("claude", { usage: { tokens: tokens(4_000, 600) } }),
    requests: [
      request({ provider: "claude", model: "opus", at: 1, tokens: tokens(1_000, 100), cost: 1.25 }),
      request({ provider: "claude", model: "opus", at: 2, tokens: tokens(1_000, 100), estimate: { amount: 0.5, currency: "USD", table: "2026-11-29" } }),
      request({ provider: "codex", model: "gpt", at: 3, tokens: tokens(2_000, 200) }),
      // Running now: what the meter read since it was sent.
      { status: "dispatching", usageFrom: { tokens: tokens(4_000, 400) } },
    ],
  }
  const price = (model: string | undefined, counted: TokenCounts) => (model === "gpt" ? (counted.input + counted.output) / 10_000 : undefined)
  const route = (harness: string) => (harness === "claude" ? "subscription" as const : "api" as const)
  const buckets = conversationBuckets(held, undefined, route, price, NOW)!
  const models = spendOf([buckets])
  assert.deepEqual(models, [
    { model: "opus", harness: "claude", route: "subscription", usd: 1.75, tokens: 2_200 },
    { model: "gpt", harness: "codex", route: "api", usd: 0.22, tokens: 2_200 },
    { model: "claude-model", harness: "claude", route: "subscription", tokens: 200, usd: 0, unpriced: 1 },
  ], "each turn's cost or estimate, the codex turn priced by Mako, the running turn's 200 tokens unpriced")
  const native = conversationBuckets(undefined, session("claude", { usage: { native: { tokens: tokens(10_000, 1_000), cost: 3 } } }), route, price, NOW)!
  assert.deepEqual(spendOf([native]), [{ model: "claude-model", harness: "claude", route: "subscription", usd: 3, tokens: 11_000 }], "out of memory: its harness's own totals")
  assert.equal(conversationBuckets(undefined, session("codex", { usage: { tokens: tokens(5, 5) } }), route, price, NOW), undefined, "out of memory and no totals: unread, never read in")
  assert.deepEqual(spendOf([buckets, native]).find((each) => each.model === "claude-model"), { model: "claude-model", harness: "claude", route: "subscription", usd: 3, tokens: 11_200, unpriced: 1 }, "two conversations' spend on one model, summed")
  console.log("spend: by model and route, from memory only")
}

// ── A Thread's spend with its Fins', for the composer meter's popover ──
{
  const bucket = (model: string, harness: string, usd: number, tokens: number, extra: Partial<SpendBucket> = {}): SpendBucket => ({ model, harness, route: "subscription", usd, tokens, unpriced: 0, ...extra })
  const lead = { thread: "t-lead", name: "lead" }
  const scout = { thread: "t-scout", name: "scout" }
  const spend = threadSpendOf([
    { buckets: [bucket("opus", "claude", 2, 1_000)], whole: true },
    { fin: lead, buckets: [bucket("opus", "claude", 1, 500)], whole: true },
    // Fins of Fins: two under the lead, one of them with nothing measured yet, and one out of memory.
    { fin: lead, under: true, buckets: [bucket("gpt", "codex", 0.5, 2_000, { estimated: 1 })], whole: true },
    { fin: lead, under: true, buckets: [], whole: true },
    { fin: lead, under: true, buckets: [], whole: false },
    { fin: scout, buckets: [bucket("gpt", "codex", 3, 4_000, { estimated: 2, billed: { credits: 1.5 } })], whole: true },
    // Placed on another device: its spend isn't here.
    { fin: { thread: "t-away", name: "away" }, buckets: [], whole: false },
  ])
  assert.deepEqual(spend.own, { usd: 2, tokens: 1_000 }, "the Thread's own conversations")
  assert.deepEqual(spend.fins, [
    { name: "scout", under: 0, usd: 3, tokens: 4_000, estimated: true, billed: { credits: 1.5 } },
    { name: "lead", under: 1, usd: 1.5, tokens: 2_500, estimated: true },
  ], "each Fin with the Fins under it, most spent first; one that spent nothing is no row")
  assert.equal(spend.usd, 6.5)
  assert.equal(spend.tokens, 7_500)
  assert.equal(spend.estimated, true, "some of it is Mako's estimate")
  assert.deepEqual(spend.billed, { credits: 1.5 })
  assert.deepEqual(spend.models.map((model) => [model.model, model.usd, model.tokens, model.estimated]), [["gpt", 3.5, 6_000, true], ["opus", 3, 1_500, undefined]], "everything by model, Fins of Fins included, marked where Mako priced it")
  assert.equal(spend.unread, 2, "the Fin out of memory and the one placed elsewhere, counted rather than read in")
  assert.equal(threadSpendOf([{ buckets: [bucket("opus", "claude", 1, 10)], whole: true }]).estimated, undefined, "the harness's own cost alone is no estimate")
  console.log("thread spend: its own, by Fin with Fins under them, by model, unread counted")
}

// ── A harness's room ──
{
  const standing: HarnessStanding = { account: "me@example.com", route: "subscription", usage: { status: "ok", readAt: NOW - 4 * MINUTE, windows: [{ usedPercent: 62, windowMinutes: 300, resetsAt: NOW + 2 * 60 * MINUTE }, { usedPercent: 40, windowMinutes: 7 * 1440, resetsAt: NOW + 3 * 1440 * MINUTE }] } }
  const row = harnessRow("Claude", standing, 2, NOW)
  assert.equal(row.left, 38, "of the window that runs out first")
  assert.equal(row.window, "5h")
  assert.equal(row.read, "4m ago")
  assert.ok(row.resets, "when it resets")
  assert.equal(row.out, undefined)
  const spent = harnessRow("Codex", { route: "subscription", usage: { status: "ok", windows: [{ usedPercent: 100, windowMinutes: 7 * 1440, resetsAt: NOW + MINUTE, scope: "Opus" }] } }, 0, NOW)
  // A model's own cap spent leaves the account's other models room: the row says the cap, and not that the harness is out.
  assert.deepEqual([spent.left, spent.window, spent.out], [0, "7d Opus", undefined])
  const out = harnessRow("Codex", { route: "subscription", usage: { status: "ok", windows: [{ usedPercent: 100, windowMinutes: 7 * 1440, resetsAt: NOW + MINUTE }] } }, 0, NOW)
  assert.deepEqual([out.left, out.window, out.out], [0, "7d", true], "the account's own window spent is the harness out")
  assert.deepEqual(harnessRow("Cursor", { route: "unknown" }, 1, NOW), { harness: "Cursor", route: "unknown", working: 1 }, "nothing read here yet: no room said")
  console.log("room: the binding window, its reset and how old the reading is")
}

// ── An Apex on the scripted model calls it through its `mako` server ──
async function parentTools(host: AgentsWorld, parent: Awaited<ReturnType<AgentsWorld["apex"]>>) {
  const methods = new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: (value) => value, breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork })
  declareAgentMethods(methods, () => host.agents)
  const server = new McpServer({ name: "mako", version: "1.0.0" })
  registerAgentTools(server, { invoke: async (channel, args) => AgentAnswerSchema.parse(decodeRuntimeValue(await methods.invoke(channel, args))), caller: () => parent.caller, filled: () => ({ cwd: host.root }) }, "lead")
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair()
  await server.connect(serverSide)
  const client = new Client({ name: "apex", version: "1.0.0" })
  await client.connect(clientSide)
  return client
}

const root = mkdtempSync(join(tmpdir(), "mako-agents-status-"))
const LIMIT = "You've hit your usage limit"
const RESET = Date.now() + 3 * 60 * MINUTE
const claudeAccounts: WorldAccount[] = [{ name: "personal" }]
const codexAccounts: WorldAccount[] = [{ name: "default" }]
const held = { claude: claudeAccounts, codex: codexAccounts }
let spendLimit!: () => void
const limitReached = new Promise<void>((resolve) => (spendLimit = resolve))
const CATALOGS = { claude: [{ id: "claude-opus", label: "Opus", options: [] }], codex: [{ id: "codex-gpt", label: "GPT", options: [] }] }
// The cloud is open to Fins but its spend ceiling is reached, so no start here goes there: its machines are only read.
const notHere = async (): Promise<never> => { throw new Error("no cloud start in this test") }
const world = new AgentsWorld({
  root,
  finLimit: () => 2,
  cloudFins: { harnesses: notHere, capture: notHere, reserve: notHere, start: notHere, cancel: notHere },
  cloudLimits: () => ({ atOnce: 3, running: 3, dailySpendCents: 500, spentTodayCents: 500, reservedTodayCents: 0 }),
  later: () => () => {},
  catalogs: CATALOGS,
  defaults: { claude: { model: "claude-opus" }, codex: { model: "codex-gpt" } },
  accounts: held,
  selected: { claude: "personal" },
  runOut: () => "wait",
  // Every turn's meter: a Claude turn reports its own cost, a Codex one tokens alone, which Mako prices.
  spend: (turn) => turn.harness === "claude"
    ? { tokens: { input: 10_000, output: 1_000, cacheRead: 0, cacheWrite: 0 }, cost: 0.4, ...(!turn.text.includes("You're fin:") && { used: 50_000, size: 200_000 }) }
    : { tokens: { input: 20_000, output: 2_000, cacheRead: 0, cacheWrite: 0 } },
  price: (model, tokens) => (model === "codex-gpt" ? (tokens.input + tokens.output) / 100_000 : undefined),
  standing: async (harness) => harness === "claude"
    ? { account: "me@example.com", route: "subscription", usage: { status: "ok", readAt: Date.now() - MINUTE, windows: [{ usedPercent: 62, windowMinutes: 300, resetsAt: Date.now() + 2 * 60 * MINUTE }] } }
    : { account: "an API key", route: "api" },
  script: async (turn) => {
    const fin = /You're fin:(\S+?),/.exec(turn.text)?.[1]
    if (!fin) return "ok"
    const report = (input: Parameters<AgentsWorld["agents"]["report"]>[1]) => turn.world.agents.report(turn.caller, input)
    switch (fin) {
      case "done":
        await report({ status: "done", summary: "Shipped the parser fix.", artifacts: [{ kind: "pull-request", ref: "https://github.com/acme/app/pull/41" }], clientKey: "done" })
        return "Done."
      case "decide":
        await report({ status: "done", summary: "Both layouts work.", question: "Which layout ships?", options: [{ label: "Grid" }, { label: "List" }], decides: "person", clientKey: "decide" })
        return "Done."
      case "broke":
        await report({ status: "failed", summary: "The migration can't run: the table is locked.", clientKey: "broke" })
        return "Failed."
      case "limited":
        if (turn.world.prompts.filter((prompt) => prompt.conversation === turn.conversation).length > 1) return "Done."
        await limitReached
        turn.world.endWith(turn.conversation, { limit: { resetsAt: RESET }, fail: LIMIT })
        return "Partial."
      default:
        // busy-1, busy-2: at work until the test ends.
        await turn.world.hold(turn.conversation)
        return "Cut."
    }
  },
})
const until = async (what: string, check: () => boolean, timeoutMs = 15_000) => {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}
try {
  const apex = await world.apex("claude", "full", { model: "claude-opus" })
  world.say(apex.conversation, "Plan the release.")
  await until("the Apex's first turn", () => world.live.snapshot(apex.conversation)?.requests.some((request) => request.spend) === true)
  const started = new Map<string, { child?: string; conversation?: string }>()
  const start = async (name: string, harness: string, extra: Pick<AgentsStartInput, "queue" | "after"> = {}) => {
    const answer = kept(await world.agents.start(apex.caller, { brief: { objective: `Do ${name}` }, harness, name, clientKey: name, cwd: root, ...extra }))
    started.set(name, answer)
    return answer
  }
  for (const name of ["done", "decide", "broke"]) await start(name, "codex")
  const reported = () => world.store.latestReports()
  await until("three results", () => ["done", "decide", "broke"].every((name) => [...reported().keys()].some((child) => child === started.get(name)?.child)))
  await world.settle(200)
  await start("limited", "claude")
  held.claude[0]!.spentUntil = RESET
  spendLimit()
  await until("the limit's hold", () => world.store.limitNotices().length > 0, 15_000)
  await start("busy-1", "codex")
  await start("busy-2", "codex")
  const atWork = (name: string) => world.live.session(started.get(name)!.conversation!)?.status === "running"
  await until("the two at work", () => atWork("busy-1") && atWork("busy-2"))
  // Two at once on this device (the limited one holds none): the third waits for a slot, and one starts after busy-1.
  await start("waits", "codex", { queue: true })
  await start("next", "codex", { after: ["busy-1"] })

  const client = await parentTools(world, apex)
  const call = async (args: AgentsStatusInput) => {
    const answer = await client.callTool({ name: "agents_status", arguments: { ...args } })
    const text = ToolText.parse(answer.content)[0]!.text
    assert.ok(!answer.isError, text)
    return { text, door: DoorStatus.parse(JSON.parse(text)) }
  }
  assert.ok((await client.listTools()).tools.some((tool) => tool.name === "agents_status"), "the Apex's server lists it")

  const compact = await call({})
  // The door's text is the engine's answer: read again here, nothing having moved, it counts and names the same.
  const status = kept(await world.agents.status(apex.caller, {}))
  assert.deepEqual(compact.door.fins, { ...status.fins }, "the door says what the engine answers")
  assert.deepEqual(compact.door.list.map((each) => each.name), status.list.map((each) => each.name))
  console.log(compact.text)
  assert.deepEqual(status.fins, { total: 8, needs: 1, working: 2, queued: 3, idle: 0, failed: 1, done: 1 }, "every Fin where it stands")
  assert.deepEqual(status.waits, { limit: 1, slot: 1, after: 1 }, "why the queued ones wait")
  const row = (name: string) => status.list.find((each) => each.name === name)
  assert.equal(row("decide")?.state, "needs")
  assert.match(row("decide")!.why!, /Which layout ships\?/)
  assert.equal(row("limited")?.state, "queued")
  assert.match(row("limited")!.why!, /Claude's usage limit resets/)
  assert.equal(row("waits")?.wait, "slot")
  assert.equal(row("next")?.wait, "after")
  assert.equal(row("broke")?.state, "failed")
  assert.equal(row("done"), undefined, "a done Fin is counted, not named")
  assert.equal(status.more, 1)
  assert.equal(row("busy-1")?.on, "codex · GPT")
  assert.deepEqual(status.room, { tree: { running: 2 }, here: { working: 2, of: 2 }, machines: { running: 3, of: 3 } }, "the account's machines as its last reading says them")
  // Spend: the Apex's and the limited Fin's Claude turns at $0.40 each, as Claude reported; each Codex turn's 22,000 tokens at Mako's price.
  const claude = status.spend.models.find((each) => each.harness === "claude")!
  const codex = status.spend.models.find((each) => each.harness === "codex")!
  const turnsOn = (harness: string) => world.live.listed().reduce((sum, summary) => sum + (world.live.held(summary.session.id)?.requests.filter((request) => request.spend?.provider === harness).length ?? 0), 0)
  const claudeTurns = turnsOn("claude")
  const codexTurns = turnsOn("codex")
  assert.ok(claudeTurns >= 2 && codexTurns >= 3, `turns measured: ${claudeTurns} on Claude, ${codexTurns} on Codex`)
  assert.deepEqual({ ...claude }, { model: "claude-opus", harness: "claude", route: "subscription", usd: Math.round(claudeTurns * 4000) / 10_000, tokens: claudeTurns * 11_000 }, "Claude's own cost, on the subscription")
  assert.deepEqual({ ...codex }, { model: "codex-gpt", harness: "codex", route: "api", usd: Math.round(codexTurns * 2200) / 10_000, tokens: codexTurns * 22_000 }, "Codex's tokens at Mako's price, on the API key")
  assert.equal(status.spend.usd, Math.round((claude.usd + codex.usd) * 10_000) / 10_000)
  assert.equal(status.spend.unread, undefined, "every Thread of the Shiver is in memory here")
  const claudeRoom = status.harnesses.find((each) => each.harness === "claude")!
  assert.deepEqual([claudeRoom.left, claudeRoom.window, claudeRoom.route, claudeRoom.account], [38, "5h", "subscription", "me@example.com"])
  assert.equal(status.harnesses.find((each) => each.harness === "codex")?.working, 2, "two Fins at work on Codex")
  assert.equal(claudeRoom.working, 0, "the one waiting out Claude's limit isn't at work")
  assert.deepEqual(status.context, { used: 50_000 }, "the Apex's own context, with no word of what's left before a compaction nobody has seen")
  assert.ok(status.next, "Fins at work: their reports wake it")

  // The composer meter's popover reads the same spend for the Apex's Thread: by model as agents_status sums it, by Fin.
  const withFins = (await world.agents.threadSpend(apex.conversation))!
  assert.ok(withFins, "a Thread with Fins has its spend with theirs")
  const byModel = (models: readonly { harness: string; model: string; route: string; usd: number; tokens: number }[]) => models.map((model) => [model.harness, model.model, model.route, model.usd, model.tokens])
  assert.deepEqual(byModel(withFins.models), byModel(status.spend.models), "by model, the Shiver's spend as agents_status says it")
  assert.equal(withFins.usd, status.spend.usd)
  assert.equal(withFins.unread, 0)
  assert.ok(withFins.own.usd > 0 && withFins.fins.length >= 4, `the Apex's own turns and its Fins': ${withFins.fins.map((fin) => fin.name).join(", ")}`)
  assert.equal(Math.round((withFins.own.usd + withFins.fins.reduce((sum, fin) => sum + fin.usd, 0)) * 10_000) / 10_000, withFins.usd, "its own and its Fins' add up to the total")
  assert.equal(withFins.estimated, true, "Codex's turns are priced by Mako")
  assert.equal(await world.agents.threadSpend(started.get("broke")!.conversation!), null, "a Fin with no Fins of its own: the popover says its own spend alone")

  const detail = await call({ detail: true })
  assert.equal(detail.door.list.length, 8)
  const done = kept(await world.agents.status(apex.caller, { detail: true })).list.find((each) => each.name === "done")!
  assert.ok(done.prs?.[0]?.endsWith("https://github.com/acme/app/pull/41"))
  assert.ok((done.usd ?? 0) > 0, "with what each spent")

  // Even if a queued placeholder repeats a name, the first row keeps its spend.
  const heldFor = StartQueue.prototype.heldFor
  const queued = mock.method(StartQueue.prototype, "heldFor", function (this: StartQueue, thread: string) {
    return heldFor.call(this, thread).map(entry => ({ ...entry, placeholder: { ...entry.placeholder, name: "done" } }))
  })
  const repeated = kept(await world.agents.status(apex.caller, { detail: true }))
  queued.mock.restore()
  const matches = repeated.list.filter(each => each.name === "done")
  assert.ok(matches.length > 1)
  assert.equal(matches.find(each => each.prs?.length)?.usd, done.usd)
  assert.equal(matches.filter(each => each.usd !== undefined).length, 1)
  assert.deepEqual(repeated.spend, status.spend)

  const compactTokens = tokensOf(compact.text)
  const detailTokens = tokensOf(detail.text)
  console.log(`size: compact ${compact.text.length} characters, ${compactTokens} tokens; detail ${detail.text.length} characters, ${detailTokens} tokens (8 Fins)`)
  assert.ok(compactTokens < 900, `a compact status of 8 Fins is ${compactTokens} tokens`)

  // A Fin's own status: no Fins of its own, its own spend and room.
  const finCaller = world.caller(started.get("broke")!.conversation!)
  const own = kept(await world.agents.status(finCaller, {}))
  assert.equal(own.fins.total, 0)
  assert.equal(own.list.length, 0)
  assert.equal(compact.door.actions, undefined)
  const source = started.get("done")!
  const action = kept(await world.agents.report(world.caller(source.conversation!), {
    clientKey: "review", status: "done", summary: "Draft ready.", action: "Review the draft.", followUp: { ref: "draft", version: "3" },
  }))
  const pending = await call({})
  assert.ok(!pending.door.list.some(row => row.name === "done"), "the action is independent of the activity rows")
  assert.equal(pending.door.next, undefined, "review is still owed even while other Fins are working")
  assert.deepEqual(pending.door.actions, {
    total: 1,
    oldest: { report: action.id, owner: action.followUp!.owner, version: 1, agents_read: { child: source.child, report: action.id } },
  })
  assert.deepEqual((await call({ detail: true })).door.actions, pending.door.actions)
  console.log("an Apex on the scripted model reads its Fins, spend and room through its mako server")
  await client.close()
} finally {
  for (const conversation of world.live.listed().map((summary) => summary.session.id)) world.release(conversation)
  await world.close()
  rmSync(root, { recursive: true, force: true })
}

// Both logins still exist. A plan refusal is visible to a Claude parent even in compact MCP output.
const recoveryRoot = mkdtempSync(join(tmpdir(), "mako-account-status-"))
// Only account lookup and discovery are scripted. Resolve launch IDs with the installed harness and its recorded catalog.
const models = recordedCatalog("claude")!.models
const host = createHarnessHost(detachedHarnessContext(new NativeStores(false), recoveryRoot))
const profiles = new HarnessProfiles(host, new ProviderProfileCache(join(recoveryRoot, "profiles.json")))
const loader = host.profiles.get("claude")!
mock.method(host.accounts, "deviceAccountReady", async (_id: string, name: string) => name === "default")
mock.method(host.accounts, "launch", async () => ({ env: { HOME: recoveryRoot }, account: { name: "default" } }))
mock.method(loader, "cacheKey", () => "fixture")
if (loader.signIn) mock.method(loader.signIn, "stamp", async () => "fixture")
delete loader.runtimeStamp
const discover = async () => ({ id: "claude", label: "Claude", available: true, transport: "sdk" as const, models })
mock.method(loader, "load", discover)
loader.loadForSend = discover
const tuning = { model: "claude-opus-5-6", options: { fast: false } }
const repair = new AgentsWorld({
  profiles,
  resumeInSlices: true,
  budget: { started: 52 },
  root: recoveryRoot,
  catalogs: { claude: models },
  defaults: { claude: tuning },
  accounts: { claude: [{ name: "default" }, { name: "team" }] },
  selected: { claude: "default" },
  script: turn => {
    if (turn.text.includes("You're fin:denied"))
      turn.world.endWith(turn.conversation, { fail: "Your subscription does not allow access to this organization." })
    if (turn.text.includes("New instruction") || turn.text.includes("You're fin:closed")) {
      const fail = 'API Error: 403 {"error":{"type":"oauth_org_not_allowed"}}'
      turn.world.endWith(turn.conversation, { fail, failureEvidence: claudeFailureEvidence(fail, undefined) })
    }
    return "Done."
  },
})
try {
  const parent = await repair.apex("claude", "auto")
  const client = await parentTools(repair, parent)
  const tool = async (name: string, args: Record<string, string>) => {
    const result = ToolResult.parse(await client.callTool({ name, arguments: args }))
    const text = result.content[0]!.text
    assert.ok(!result.isError, text)
    return text
  }
  const offered = (await client.listTools()).tools.find(item => item.name === "agents_move")
  assert.ok(offered?.inputSchema.properties?.account)
  const start = async (name: string) => kept(await repair.agents.start(parent.caller, {
    name, harness: "claude", account: "team", clientKey: name, cwd: recoveryRoot, brief: { objective: name },
  }))
  const other = await start("other")
  await repair.settle()
  kept(await repair.agents.stop(parent.caller, { child: "other", reason: "Pause" }))
  const denied = await start("denied")
  const id = denied.conversation!
  await until("subscription refusal", () => repair.live.session(id)?.status === "failed")
  await repair.settle()
  const check = { child: denied.child!, harness: "claude" }
  const status = DoorStatus.parse(JSON.parse(await tool("agents_status", {})))
  const row = status.list.find(item => item.name === "denied")
  assert.ok(String(row?.why).includes("agents_move " + JSON.stringify(check)), JSON.stringify(row))
  const preview = await tool("agents_move", check)
  assert.match(preview, /default .*active.*team .*pinned/)
  const choice = { ...check, account: "default" }
  const reply = z.object({ moved: z.array(z.object({ hears: z.string() })) }).parse(JSON.parse(preview))
  assert.ok(reply.moved[0]!.hears.includes("agents_move " + JSON.stringify(choice)))
  assert.equal(repair.live.pinnedAccount(id, "claude"), "team")
  const turns = () => repair.prompts.filter(prompt => prompt.conversation === id)
  assert.equal(turns().length, 1)
  assert.match(await tool("agents_send", { to: denied.child!, text: "New instruction" }), /agents_move/)
  await repair.settle()
  assert.equal(repair.live.pinnedAccount(id, "claude"), "team")
  assert.equal(turns().length, 2)
  assert.equal(repair.live.session(id)?.failureEvidence?.kind, "permission")
  assert.match(await tool("agents_status", {}), /agents_move/)
  const closed = await start("closed")
  await repair.settle()
  kept(await repair.agents.stop(parent.caller, { child: "closed", reason: "Pause" }))
  const stopped = repair.store.edges().of(closed.child!)?.closedAt
  assert.ok(stopped)
  await repair.settle()
  for (let i = 0; i < 49; i++) await start("sibling-" + i)
  await repair.settle()
  // The picker omits a disabled fast switch. Restored native settings can still
  // explicitly say fast is off, with no effort, on both session and binding.
  const children = [denied, closed]
  const sessions = children.map(child => repair.store.journalPlacement(child.conversation!)!.session)
  const prompts = repair.prompts.length
  const launches = repair.launches.length
  await repair.close()
  const saved = children.map((child, index) => {
    const journal = new LiveJournal(join(recoveryRoot, "journals"), child.conversation!)
    const before = journal.read()!
    const control = before.control!
    const binding = control.bindings.find(item => item.id === control.activeBindingId)!
    assert.ok(binding.nativeId)
    assert.equal(binding.account, "team")
    assert.equal(binding.approvedLogin, undefined)
    assert.equal(before.session.lastStop, "failed")
    assert.equal(before.session.failureEvidence?.kind, "permission")
    assert.equal(before.requests.at(-1)?.status, "failed")
    assert.equal(binding.tuning?.model, tuning.model)
    const requests: LiveRequest[] = child === closed ? [
      { id: crypto.randomUUID(), status: "uncertain", text: "Unconfirmed", attachments: [], createdAt: before.createdAt },
      { id: crypto.randomUUID(), status: "held", pause: "stop", text: "Paused", tuning, attachments: [], createdAt: before.createdAt },
      ...before.requests,
    ] : before.requests
    journal.commit({
      ...before, revision: before.revision + 1, requests,
      control: { ...control, bindings: control.bindings.map(item => item === binding ? { ...item, tuning } : item) },
      session: { ...before.session, settings: tuning, status: child === closed ? "closed" : "failed" },
    }, before)
    journal.close()
    return { child, binding, requests, sessionId: sessions[index] }
  })
  repair.open()
  await repair.resumed
  const target = { account: "default" }
  const resolve = (model: string, effort = "high") =>
    profiles.resolveLaunch("claude", recoveryRoot, { model, options: { effort } }, { ...target, exactModel: model })
  assert.equal((await profiles.resolveLaunch("claude", recoveryRoot, tuning, target))?.model, "opus")
  assert.deepEqual(await profiles.resolveLaunch("claude", recoveryRoot, tuning, { ...target, exactModel: tuning.model }), tuning)
  assert.deepEqual(await resolve(tuning.model), { model: tuning.model, options: { effort: "high" } })
  assert.equal((await resolve(tuning.model + "[1m]"))?.model, tuning.model + "[1m]")
  await assert.rejects(resolve(tuning.model, "invalid"), /not supported/)
  await assert.rejects(resolve("withdrawn"), /unavailable/)
  // Without support for native IDs, a different launch ID still refuses the move.
  assert.ok(loader.nativeModelIds)
  delete loader.nativeModelIds
  const refused = await repair.agents.move(parent.caller, { ...choice, clientKey: crypto.randomUUID() })
  assert.ok("refused" in refused && refused.refused === "conflict" && /different model/.test(refused.why))
  assert.equal(repair.live.pinnedAccount(id, "claude"), "team")
  loader.nativeModelIds = true
  for (const child of children) {
    const conversation = child.conversation!
    const control = repair.live.snapshot(conversation)!.control!
    assert.deepEqual(control.bindings.find(item => item.id === control.activeBindingId)?.tuning, tuning)
    if (repair.live.loaded(conversation)) repair.live["records"].release(conversation)
    assert.equal(repair.live.loaded(conversation), false)
    assert.equal(repair.live.stopMark(conversation), 0)
    assert.equal(repair.live.pinnedAccount(conversation, "claude"), "team")
    assert.deepEqual(repair.live.session(conversation)?.settings, tuning)
    const args = { harness: "claude", account: "default", child: child === closed ? "closed" : "denied", clientKey: crypto.randomUUID() }
    assert.match(await tool("agents_move", args), /"state":"moved"/)
    assert.equal(repair.live.stopMark(conversation), 0)
    assert.equal(repair.live.pinnedAccount(conversation, "claude"), "default")
  }
  await repair.restart()
  for (const { child, binding, requests, sessionId } of saved) {
    const snapshot = repair.live.snapshot(child.conversation!)!
    assert.equal(snapshot.threadId, child.child)
    assert.equal(snapshot.sessionId, sessionId)
    assert.equal(snapshot.control?.activeBindingId, binding.id)
    const active = snapshot.control?.bindings.find(item => item.id === binding.id)
    assert.equal(active?.nativeId, binding.nativeId)
    assert.equal(active?.account, "default")
    assert.equal(active?.accountFrom, "team")
    assert.deepEqual(active?.tuning, tuning)
    assert.deepEqual(snapshot.session.settings, tuning)
    assert.deepEqual(snapshot.requests, requests)
  }
  assert.equal(repair.store.edges().of(closed.child!)?.closedAt, stopped)
  assert.equal(repair.prompts.length, prompts)
  assert.equal(repair.launches.length, launches)
  assert.doesNotMatch(await tool("agents_status", {}), /agents_move/)
  assert.doesNotMatch(await tool("agents_send", { to: denied.child!, text: "Fresh task" }), /agents_move/)
  await repair.settle()
  assert.equal(turns().length, 3)
  assert.match(turns()[2]!.text, /Fresh task/)
  assert.deepEqual(repair.launches.slice(launches).filter(item => item.conversation !== parent.conversation), [{
    account: "default", harness: "claude", conversation: id, resume: saved[0]!.binding.nativeId,
  }])
  const resumed = repair.starts.filter(item => item.conversation === id).at(-1)!
  assert.deepEqual(resumed.tuning, tuning)
  // Translate the captured launch without opening an SDK session.
  const { options } = await claudeSdkOptions(recoveryRoot, {
    conversationId: id, resume: resumed.resume, tuning: resumed.tuning,
    mcpSnapshot: async () => ({ cwd: recoveryRoot, generatedAt: Date.now(), servers: [], providers: [] }),
    accountLaunch: { env: { HOME: recoveryRoot }, account: { name: "default" }, selection: { kind: "unavailable" } },
  }, new ProviderLaunchTrace({ provider: "claude", conversation: id }))
  assert.equal(options.resume, saved[0]!.binding.nativeId)
  assert.equal(options.model, tuning.model)
  assert.equal(options.effort, undefined)
  assert.deepEqual(z.object({ fastMode: z.boolean() }).parse(options.settings), { fastMode: false })
  assert.deepEqual(repair.live.snapshot(closed.conversation!)?.requests, saved[1]!.requests)
  assert.equal(repair.prompts.filter(item => item.conversation === closed.conversation).length, 1)
  assert.ok(edgeStopped(repair.store.edges().of(other.child!)))
  assert.equal(repair.live.pinnedAccount(other.conversation!, "claude"), "team")
  assert.equal(repair.prompts.filter(item => item.conversation === other.conversation).length, 1)
  console.log("Claude parent moved failed and closed Fins through MCP. Two restarts kept model, IDs, stopped and uncertain rows. One fresh prompt resumed on default with claude-opus-5-6, fast=false and no effort.")
  await client.close()
} finally {
  await profiles.stop()
  mock.restoreAll()
  await repair.close()
  rmSync(recoveryRoot, { recursive: true, force: true })
}
