import assert from "node:assert/strict"
import { appendFile, mkdir, mkdtemp, open, readFile, rename, rm, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { zstdCompressSync } from "node:zlib"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import { usageWindow, type UsageSummary, type UsageWindow } from "@mako/host/contracts/automations-usage-updates"
import { usageSummary, type UsageHarness } from "@mako/host/usage/summary"
import { usageHarnesses } from "@mako/host/harnesses/usage-harnesses"
import { UsageLedger } from "@mako/host/usage/ledger"
import { digestOf } from "@mako/host/usage/account-digest"
import { placeTotals, usageWindowSince } from "@mako/protocol/account-usage"
import { discover, readAppended } from "@mako/host/usage/scan"
import { estimateUsageCost, priceEstimate } from "@mako/host/usage/pricing"
import { OWN_PRICE_TABLE, OwnPricesSchema, ownEstimate, type OwnPrices } from "@mako/host/contracts/own-prices"
import { conversationSpend } from "@mako/host/contracts/usage-ledger"
import { readPreference } from "@mako/host/contracts/preferences"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { SqliteLocalAgentStore } from "@cursor/sdk/sqlite"

const nativeStores = new NativeStores(false)

const providerHost = createHarnessHost(detachedHarnessContext(nativeStores))

// Fable 5.1 and Fable 5 share list prices but not cache reads, and the
// per-turn cache read is the token class an agent session is made of.
const cacheRead = { input: 0, output: 0, cacheRead: 1_000_000, cacheWrite: 0 }
assert.equal(estimateUsageCost("claude-fable-5-1[1m]", cacheRead), 0.25)
assert.equal(estimateUsageCost("claude-fable-5", cacheRead), 1)
assert.equal(estimateUsageCost("claude-5-fable-low", cacheRead), 1)

const near = (actual: number | null, expected: number, message?: string) =>
  assert.ok(actual !== null && Math.abs(actual - expected) < 1e-9, `${message ?? "cost"}: ${actual} != ${expected}`)
const million = (counts: Partial<{ input: number; output: number; cacheRead: number; cacheWrite: number; cacheWrite1h: number }>) =>
  ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, ...counts })
near(estimateUsageCost("claude-opus-5-5", million({ input: 1e6, output: 1e6 })), 24)
near(estimateUsageCost("claude-sonnet-5", million({ cacheWrite: 1e6, cacheWrite1h: 4e5 })), 3.1, "an hour's cache write is 2x input, five minutes' 1.25x")
near(estimateUsageCost("claude-sonnet-5-max", million({ cacheRead: 1e6 })), 0.2, "an effort suffix is the same model")
near(estimateUsageCost("gpt-6.1-sol", million({ input: 1e5, cacheRead: 1e5, output: 1e5 })), 1.21)
near(estimateUsageCost("gpt-6.1-sol", million({ input: 1e5, cacheRead: 2e5, output: 1e5 })), 0.4 + 0.04 + 1.5, "past 272K input the whole call is long-context")
near(estimateUsageCost("gpt-6.1-sol", { ...million({ input: 1e5, cacheRead: 2e5, output: 1e5 }), summed: true }), 1.22, "a turn's sum is not one long call")
near(estimateUsageCost("gpt-6-astra", million({ input: 1e5 })), 1)
near(estimateUsageCost("gpt-6-luna", million({ output: 1e6 })), 0.5)

/** The fixtures' records are from August 20, 2026; the summaries run five days later. */
const AUGUST_25 = Date.parse("2026-08-25T12:00:00.000Z")

const root = await mkdtemp(join(tmpdir(), "mako-usage-"))
/** The user root the built-in runtime's old sessions were kept in. */
const userRoot = join(root, "built-in")
const sessionsRoot = join(userRoot, "sessions")
const homeRoot = join(root, "home")

try {
  const builtInRows = [
    JSON.stringify({
      type: "session",
      id: "built-1",
      cwd: "/work/reported",
    }),
    JSON.stringify({
      type: "message",
      id: "built-turn-1",
      timestamp: "2026-08-20T10:00:00.000Z",
      message: {
        model: "private-model",
        usage: {
          input: 100,
          output: 20,
          cacheRead: 30,
          cacheWrite: 10,
          cost: { total: 0.123 },
        },
      },
    }),
  ]
  await putJsonl(join(sessionsRoot, "project-a", "original.jsonl"), builtInRows)
  await putJsonl(join(sessionsRoot, "project-a", "copy.jsonl"), builtInRows)

  const streamedClaudeTurn = claudeTurn(
    "claude-1",
    "msg-1",
    "req-1",
    "row-2",
    "claude-sonnet-4-6",
    2,
    15,
    100,
    20
  )
  await putJsonl(join(homeRoot, ".claude", "projects", "repo", "original.jsonl"), [
    claudeTurn(
      "claude-1",
      "msg-1",
      "req-1",
      "row-1",
      "claude-sonnet-4-6",
      2,
      10,
      100,
      20
    ),
    streamedClaudeTurn,
  ])
  await putJsonl(join(homeRoot, ".claude", "projects", "repo", "fork.jsonl"), [
    streamedClaudeTurn.replace('"claude-1"', '"claude-fork"'),
    claudeTurn(
      "claude-fork",
      "msg-2",
      "req-2",
      "row-3",
      "unpriced-model",
      7,
      3,
      0,
      0
    ),
  ])

  const firstCodex = codexUsage(
    "2026-08-20T12:00:01.000Z",
    rawCodex(100, 40, 10, 20),
    rawCodex(100, 40, 10, 20)
  )
  const secondCodex = codexUsage(
    "2026-08-20T12:00:02.000Z",
    rawCodex(160, 60, 15, 30),
    rawCodex(60, 20, 5, 10)
  )
  const repeatedSnapshot = codexUsage(
    "2026-08-20T12:00:03.000Z",
    rawCodex(160, 60, 15, 30),
    rawCodex(60, 20, 5, 10)
  )
  const codexPrefix = [
    JSON.stringify({
      type: "session_meta",
      payload: { id: "codex-1", cwd: "/work/codex" },
    }),
    JSON.stringify({
      type: "turn_context",
      payload: { cwd: "/work/codex", model: "gpt-5" },
    }),
    firstCodex,
    secondCodex,
    repeatedSnapshot,
  ]
  await putJsonl(
    join(homeRoot, ".codex", "sessions", "2026", "08", "20", "original.jsonl"),
    codexPrefix
  )
  await putJsonl(
    join(homeRoot, ".codex", "sessions", "2026", "08", "20", "fork.jsonl"),
    [
      codexPrefix[0].replace('"codex-1"', '"codex-fork"'),
      ...codexPrefix.slice(1),
      codexUsage(
        "2026-08-20T12:00:04.000Z",
        rawCodex(190, 70, 15, 35),
        rawCodex(30, 10, 0, 5)
      ),
    ]
  )
  await putOpenCodeDatabases(homeRoot)

  const summary = await usageSummary(usageHarnesses(providerHost), userRoot, homeRoot, undefined, { now: AUGUST_25 })

  assert.equal(month(summary).total.messages, 11)
  assert.equal(month(summary).sessions, 9)
  assert.equal(month(summary).total.input, 243)
  assert.equal(month(summary).total.output, 97)
  assert.equal(month(summary).total.cacheRead, 213)
  assert.equal(month(summary).total.cacheWrite, 49)
  assert.equal(month(summary).total.reportedCost, 0.393)
  assert.ok(Math.abs((month(summary).total.estimatedCost ?? 0) - 0.000958875) < 1e-12)
  assert.equal(month(summary).total.pricedTokens, 585)
  assert.equal(month(summary).total.unpricedTokens, 17)
  assert.deepEqual(
    month(summary).sources.map((source) => source.source).sort(),
    ["Claude Code", "Codex", "Mako", "OpenCode"]
  )

  const claude = month(summary).sources.find((source) => source.source === "Claude Code")
  assert.equal(claude?.messages, 2)
  assert.equal(claude?.output, 18)
  const codex = month(summary).sources.find((source) => source.source === "Codex")
  assert.equal(codex?.messages, 3)
  assert.equal(codex?.input, 105)
  assert.equal(codex?.cacheRead, 70)
  assert.equal(codex?.cacheWrite, 15)
  const openCode = month(summary).sources.find((source) => source.source === "OpenCode")
  assert.equal(openCode?.messages, 5)
  assert.equal(openCode?.input, 29)
  assert.equal(openCode?.output, 24)
  assert.equal(openCode?.cacheRead, 13)
  assert.equal(openCode?.cacheWrite, 4)
  assert.equal(openCode?.reportedCost, 0.27)
  assert.ok(Math.abs((openCode?.estimatedCost ?? 0) - 0.000114125) < 1e-12)
  assert.equal(openCode?.pricedTokens, 63)
  assert.equal(openCode?.unpricedTokens, 7)
  assert.equal(
    month(summary).projects.find((project) => project.cwd === "/work/opencode-current")
      ?.messages,
    3
  )
  assert.equal(
    month(summary).projects.find((project) => project.cwd === "/work/opencode-legacy")
      ?.messages,
    1
  )
  assert.equal(
    month(summary).projects.find((project) => project.cwd === "/work/opencode-v2")
      ?.messages,
    1
  )

  console.log("Local usage scanner fixtures passed")

  const grokHome = join(root, "grok-home")
  const grokSession = join(grokHome, ".grok", "sessions", encodeURIComponent("/work/grok"), "grok-1")
  type GrokModelUsage = { inputTokens: number; outputTokens: number; cachedReadTokens?: number; cacheCreationTokens?: number; costUsdTicks?: number }
  const turn = (id: string, timestamp: number, modelUsage: Record<string, GrokModelUsage>) => JSON.stringify({
    timestamp,
    method: "_x.ai/session/update",
    params: { sessionId: "grok-1", update: { sessionUpdate: "turn_completed", prompt_id: id, usage: { inputTokens: 1, modelUsage } } },
  })
  await putJsonl(join(grokSession, "updates.jsonl"), [
    turn("p1", 1_787_000_000, {
      "grok-build": { inputTokens: 1_000, outputTokens: 50, cachedReadTokens: 800, cacheCreationTokens: 100, costUsdTicks: 250_000_000 },
      "grok-fast": { inputTokens: 40, outputTokens: 10, cachedReadTokens: 0, cacheCreationTokens: 0, costUsdTicks: 10_000_000 },
    }),
    turn("p1", 1_787_000_000, {
      "grok-build": { inputTokens: 1_000, outputTokens: 50, cachedReadTokens: 800, cacheCreationTokens: 100, costUsdTicks: 250_000_000 },
    }),
    JSON.stringify({ method: "_x.ai/session/update", params: { sessionId: "grok-1", update: { sessionUpdate: "agent_message_chunk" } } }),
  ])
  await putJsonl(join(grokSession, "chat_history.jsonl"), [turn("p2", 1_787_000_100, { "grok-build": { inputTokens: 9_999, outputTokens: 1 } })])
  // A subagent's usage is already in its parent's turn.
  const grokChild = join(grokHome, ".grok", "sessions", encodeURIComponent("/work/grok"), "grok-child")
  await putJsonl(join(grokChild, "updates.jsonl"), [turn("c1", 1_787_000_050, { "grok-build": { inputTokens: 5_000, outputTokens: 5 } })])
  await writeFile(join(grokChild, "summary.json"), JSON.stringify({ info: { id: "grok-child" }, session_kind: "subagent_fork" }))
  // A path too long for a folder name is a slug-hash folder with the path in `.cwd`.
  const hashed = join(grokHome, ".grok", "sessions", "workspace-0123456789abcdef")
  await putJsonl(join(hashed, "grok-2", "updates.jsonl"), [turn("p3", 1_787_000_200, { "grok-build": { inputTokens: 10, outputTokens: 0 } })])
  await writeFile(join(hashed, ".cwd"), "/a/very/long/workspace\n")
  const grokSummary = await usageSummary(usageHarnesses(providerHost), join(root, "no-mako-user"), grokHome, undefined, { now: AUGUST_25 })
  const grok = month(grokSummary).sources.find((source) => source.source === "Grok Build")
  assert.equal(grok?.messages, 3, "one event per model per turn; a repeated turn, other files and subagents add nothing")
  assert.equal(grok?.input, 150, "cached input is counted apart from fresh input")
  assert.equal(grok?.cacheRead, 800)
  assert.equal(grok?.cacheWrite, 100)
  assert.equal(grok?.output, 60)
  assert.ok(Math.abs((grok?.reportedCost ?? 0) - 0.026) < 1e-12, "cost ticks are ten-billionths of a dollar")
  assert.deepEqual(month(grokSummary).projects.map((project) => project.cwd).sort(), ["/a/very/long/workspace", "/work/grok"])
  assert.deepEqual(month(grokSummary).models.map((model) => model.model).sort(), ["grok-build", "grok-fast"])
  console.log("Grok usage: per-model turn totals, cache apart from input, cost from ticks, subagents once, project from the store path or its .cwd")

  await cursorUsage(join(root, "cursor-home"))
  await antigravityUsage(join(root, "antigravity-home"))

  await keptLedger(join(root, "ledger"))
  await ninetyDays(join(root, "ninety-days"))
  await savingsAndSplit(join(root, "savings"))
  await ownPrices(join(root, "own-prices"))
  await invalidLedgerState(join(root, "invalid-ledger"))
} finally {
  await rm(root, { recursive: true, force: true })
}

/** A corrupt file cursor is reported without hiding other files or advancing past unread calls. */
/**
 * Cursor's usage from the SDK's own index, written through the SDK's own
 * store API: Mako's state root and a store another `@cursor/sdk` program
 * kept under the SDK's default root. A run's `usage` counts once whether it
 * finished or failed; a run still going has none until it ends, and a read
 * after that picks it up.
 */
async function cursorUsage(homeRoot: string): Promise<void> {
  const at = (iso: string) => Date.parse(iso)
  const usage = (input: number, cacheRead: number, cacheWrite: number, output: number) =>
    ({ inputTokens: input, cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite, outputTokens: output, totalTokens: input + output })
  const write = async (stateRoot: string, cwd: string, agentId: string, runs: { runId: string; status: "finished" | "error" | "running"; when: string; usage?: ReturnType<typeof usage> }[]) => {
    const store = await SqliteLocalAgentStore.open({ workspaceRef: cwd, stateRoot })
    try {
      const now = at(runs[0]!.when)
      if (!await store.agents.get({ agentId })) await store.agents.create({ agent: { agentId, cwd, status: "idle", createdAt: now, updatedAt: now } })
      for (const [index, run] of runs.entries()) {
        const document = {
          runId: run.runId, agentId, turnNumber: index + 1, status: run.status, model: { id: "composer-2.5" },
          createdAt: at(run.when), updatedAt: at(run.when), ...run.status !== "running" && { endedAt: at(run.when) }, ...run.usage && { usage: run.usage },
        }
        const existing = await store.runs.get({ agentId, runId: run.runId })
        if (existing) await store.runs.update({ run: { ...document, turnNumber: existing.turnNumber, createdAt: existing.createdAt } })
        else await store.runs.create({ run: document })
      }
    } finally {
      await store.dispose()
    }
  }
  const mako = join(homeRoot, ".mako", "cursor-sdk")
  const elsewhere = join(homeRoot, ".cursor", "projects", "work-cursor-script", "sdk-agent-store", "0123456789abcdef0123456789abcdef")
  await write(mako, "/work/cursor", "cursor-agent-1", [
    { runId: "run-finished", status: "finished", when: "2026-08-20T10:00:00.000Z", usage: usage(1_000, 800, 100, 50) },
    { runId: "run-failed", status: "error", when: "2026-08-20T10:05:00.000Z", usage: usage(200, 0, 0, 5) },
    { runId: "run-going", status: "running", when: "2026-08-20T10:10:00.000Z" },
    { runId: "run-old", status: "finished", when: "2026-06-01T10:00:00.000Z", usage: usage(9_000, 0, 0, 9) },
  ])
  await write(elsewhere, "/work/cursor-elsewhere", "cursor-agent-2", [
    { runId: "run-script", status: "finished", when: "2026-08-21T09:00:00.000Z", usage: usage(300, 100, 0, 20) },
  ])
  const ledger = new UsageLedger(join(homeRoot, "ledger.sqlite"))
  try {
    const read = async () => month(await usageSummary(usageHarnesses(providerHost), join(homeRoot, ".mako"), homeRoot, undefined, { now: AUGUST_25, ledger })).sources.find((source) => source.source === "Cursor")
    const first = await read()
    assert.equal(first?.messages, 3, "a finished run, a failed run that kept its usage, and another program's run; neither the running nor the month-old run")
    assert.equal(first?.input, 500, "Cursor's input includes what the cache supplied, which is counted apart")
    assert.equal(first?.cacheRead, 900)
    assert.equal(first?.cacheWrite, 100)
    assert.equal(first?.output, 75)
    // The running run ends and the finished one is written again: one new event, none twice.
    await write(mako, "/work/cursor", "cursor-agent-1", [
      { runId: "run-going", status: "finished", when: "2026-08-22T10:00:00.000Z", usage: usage(60, 40, 0, 7) },
      { runId: "run-finished", status: "finished", when: "2026-08-22T10:01:00.000Z", usage: usage(1_000, 800, 100, 50) },
    ])
    const second = await read()
    assert.equal(second?.messages, 4, "the run that ended since is read on the next pass, and a rewritten run counts once")
    assert.equal(second?.input, 520)
    assert.equal(second?.output, 82)
  } finally {
    ledger.close()
  }
  // An isolated host's user root holds its own agents: the home's `.mako/cursor-sdk` isn't its, while another program's store under `~/.cursor` is still read.
  const isolated = new UsageLedger(join(homeRoot, "isolated-ledger.sqlite"))
  try {
    const own = month(await usageSummary(usageHarnesses(providerHost), join(homeRoot, "isolated-data"), homeRoot, undefined, { now: AUGUST_25, ledger: isolated })).sources.find((source) => source.source === "Cursor")
    assert.equal(own?.messages, 1, "only the other program's run: the person's state root is not an isolated host's")
  } finally {
    isolated.close()
  }
  // SDK 1.5.7 names a program's default store by the SHA-256 of its workspace, where older builds used the MD5.
  const sha256 = join(homeRoot, ".cursor", "projects", "work-cursor-newer", "sdk-agent-store", "0123456789abcdef".repeat(4))
  await write(sha256, "/work/cursor-newer", "cursor-agent-3", [
    { runId: "run-newer-sdk", status: "finished", when: "2026-08-21T11:00:00.000Z", usage: usage(40, 10, 0, 4) },
  ])
  const newer = new UsageLedger(join(homeRoot, "newer-ledger.sqlite"))
  try {
    const both = month(await usageSummary(usageHarnesses(providerHost), join(homeRoot, "isolated-data"), homeRoot, undefined, { now: AUGUST_25, ledger: newer })).sources.find((source) => source.source === "Cursor")
    assert.equal(both?.messages, 2, "a store named by the workspace's SHA-256 is read as one named by its MD5")
  } finally {
    newer.close()
  }
  console.log("Cursor usage: each run's usage from the SDK's index, in Mako's state root and another program's store (MD5- or SHA-256-named), cache apart from input, a run counted once and read again only when it changes")
}

/**
 * Antigravity's usage from each conversation's database: a step's metadata
 * and its generation's row name one call by the same id and count once, a
 * retry is a call of its own, and a database untouched in the window is not
 * read. The rows are protobuf, written here field by field.
 */
async function antigravityUsage(homeRoot: string): Promise<void> {
  const varint = (value: number) => {
    const bytes: number[] = []
    for (; value > 127; value = Math.floor(value / 128)) bytes.push((value % 128) | 128)
    return [...bytes, value]
  }
  // A varint field, a text field and a message field, each as its tag and value.
  const count = (number: number, value: number) => [...varint(number * 8), ...varint(value)]
  const bytes = (number: number, value: Uint8Array) => [...varint(number * 8 + 2), ...varint(value.length), ...value]
  const text = (number: number, value: string) => bytes(number, new TextEncoder().encode(value))
  const message = (...fields: number[][]): Uint8Array => Uint8Array.from(fields.flat())
  const seconds = (iso: string) => message(count(1, Date.parse(iso) / 1000))
  const model = bytes(24, message(text(12, "gemini-3.1-pro")))
  const call1 = message(text(11, "call-1"), count(2, 1_000), count(5, 800), count(4, 100), count(3, 50))
  const call2 = message(text(11, "call-2"), count(2, 40), count(3, 10))
  const retry = message(text(11, "call-2-retry"), count(2, 5), count(9, 3), count(10, 2))
  const write = (path: string, cwd: string, steps: (Uint8Array | null)[], generations: Uint8Array[]) => {
    const db = new DatabaseSync(path)
    db.exec("CREATE TABLE steps (idx integer PRIMARY KEY, step_type integer NOT NULL DEFAULT 0, metadata blob, step_payload blob); CREATE TABLE gen_metadata (idx integer PRIMARY KEY, data blob)")
    steps.forEach((metadata, idx) => db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, 15, ?)").run(idx, metadata))
    generations.forEach((data, idx) => db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(idx, data))
    db.close()
    const summaries = new DatabaseSync(join(dirname(dirname(path)), "conversation_summaries.db"))
    summaries.exec("CREATE TABLE IF NOT EXISTS conversation_summaries (conversation_id text PRIMARY KEY, title text NOT NULL DEFAULT '', preview text NOT NULL DEFAULT '', step_count integer NOT NULL DEFAULT 0, last_modified_time datetime NOT NULL, workspace_uris text NOT NULL)")
    summaries.prepare("INSERT INTO conversation_summaries VALUES (?, 'Usage', '', ?, '2026-08-20T10:00:00Z', ?)").run(basename(path, ".db"), steps.length, JSON.stringify([`file://${cwd}`]))
    summaries.close()
  }
  const conversations = join(homeRoot, ".gemini", "antigravity-acp", "conversations")
  await mkdir(conversations, { recursive: true })
  write(join(conversations, "0b5c2c66-6a43-4c47-9d1b-3f1f2a6e8a01.db"), "/work/agy", [
    null,
    // Antigravity's own step names no model; its generation does.
    message(bytes(9, call1), bytes(8, seconds("2026-08-20T10:00:00Z"))),
    message(bytes(9, call2), model, bytes(8, seconds("2026-08-20T10:01:00Z")), bytes(28, message(bytes(2, retry)))),
  ], [message(bytes(1, message(bytes(4, call1), text(19, "gemini-3.1-pro"), bytes(9, message(bytes(4, seconds("2026-08-20T10:00:00Z")))))))])
  const old = join(conversations, "5d0e3f2a-1b2c-4d3e-8f4a-5b6c7d8e9f00.db")
  write(old, "/work/agy-old", [message(bytes(9, message(text(11, "call-old"), count(2, 9_000), count(3, 9))), bytes(8, seconds("2026-06-01T10:00:00Z")))], [])
  const june = new Date("2026-06-01T10:00:00Z")
  await utimes(old, june, june)
  const summary = month(await usageSummary(usageHarnesses(providerHost), join(homeRoot, ".mako"), homeRoot, undefined, { now: AUGUST_25 }))
  const antigravity = summary.sources.find((source) => source.source === "Antigravity")
  assert.equal(antigravity?.messages, 3, "a call its step and generation both record counts once; a retry is a call; a database untouched since June is not read")
  assert.equal(antigravity?.input, 1_045, "input the cache didn't supply")
  assert.equal(antigravity?.cacheRead, 800)
  assert.deepEqual(antigravity?.cacheCoverage, { reads: 1, writes: 1, input: 1_900 })
  assert.equal(antigravity?.cacheWrite, 100)
  assert.equal(antigravity?.output, 65, "a retry that gives reasoning and reply apart counts both")
  assert.ok(summary.projects.some((project) => project.cwd === "/work/agy"), "the project is the conversation's workspace")
  assert.equal(summary.models.find((model) => model.source === "Antigravity" && model.model === "gemini-3.1-pro")?.messages, 3, "a call whose step names no model takes its generation's")
  assert.ok(!summary.models.some((model) => model.model === "unknown"))
  console.log("Antigravity usage: each call from its conversation's database once, retries apart, cache apart from input, project from its summary, model from its generation")
}

async function invalidLedgerState(root: string): Promise<void> {
  const home = join(root, "home")
  const sessions = join(home, ".codex", "sessions")
  await mkdir(sessions, { recursive: true })
  const now = Date.now()
  const at = (offset: number) => new Date(now - 60_000 + offset).toISOString()
  const damaged = join(sessions, "damaged.jsonl")
  await putJsonl(damaged, [
    JSON.stringify({ type: "session_meta", payload: { id: "damaged", cwd: "/work/cursor" } }),
    JSON.stringify({ type: "turn_context", payload: { model: "gpt-6.1-sol" } }),
    codexUsage(at(0), rawCodex(10, 0, 0, 1), rawCodex(10, 0, 0, 1)),
  ])
  const path = join(root, "ledger.sqlite")
  const ledger = new UsageLedger(path)
  const db = new DatabaseSync(path)
  const harnesses = usageHarnesses(providerHost).filter((harness) => harness.provider === "codex")
  const summarize = () => usageSummary(harnesses, join(root, "no-mako-user"), home, undefined, { now, ledger })
  try {
    assert.equal(month(await summarize()).total.input, 10)
    const saved = db.prepare("SELECT state, offset FROM files WHERE source = 'Codex'").get()
    assert.ok(saved)
    const update = db.prepare("UPDATE files SET state = ? WHERE source = 'Codex' AND offset = ?")
    for (const state of ["{", JSON.stringify({ session: "damaged", cwd: "/work/cursor", model: "gpt-6.1-sol", previous: { input: "wrong", output: 1, cacheRead: 0, cacheWrite: 0 } })]) {
      update.run(state, saved.offset)
      assert.equal((await summarize()).truncated, true, "an unchanged file's invalid cursor is still reported")
    }
    await appendFile(damaged, `${codexUsage(at(1), rawCodex(20, 0, 0, 2), rawCodex(10, 0, 0, 1))}\n`)
    await putJsonl(join(sessions, "valid.jsonl"), [codexUsage(at(2), rawCodex(7, 0, 0, 1), rawCodex(7, 0, 0, 1))])
    for (const state of ["{", "null"]) {
      update.run(state, saved.offset)
      const summary = await summarize()
      assert.equal(summary.truncated, true)
      assert.equal(month(summary).total.input, 17, "another file is counted while the damaged file stays unread")
    }
    update.run(saved.state, saved.offset)
    const repaired = await summarize()
    assert.equal(repaired.truncated, false)
    assert.equal(month(repaired).total.input, 27, "repair continues from the held cursor and counts the pending call once")
    assert.equal(month(await summarize()).total.input, 27)
    console.log("Usage cursor validation: malformed JSON and invalid reader state stay unread; other files continue; repaired state resumes once")
  } finally {
    db.close()
    ledger.close()
  }
}

/** The longest window, which every fixture's calls fall in. */
function month(summary: UsageSummary): UsageWindow {
  return usageWindow(summary, "month")
}

/**
 * Summaries over one kept ledger: each rollout is read from where its last
 * read stopped, wherever it has moved; each window is exactly the days it
 * charts; and anything in it left unread is said, every time.
 */
async function keptLedger(root: string): Promise<void> {
  const home = join(root, "home")
  const now = Date.now()
  const today = new Date(now).setUTCHours(0, 0, 0, 0)
  // The month starts at midnight on this machine's clock, 29 days before today's.
  const first = new Date(now)
  first.setHours(0, 0, 0, 0)
  first.setDate(first.getDate() - 29)
  const since = first.getTime()
  const at = (ms: number) => new Date(ms).toISOString()
  const sessions = join(home, ".codex", "sessions")
  await mkdir(sessions, { recursive: true })
  const ledger = new UsageLedger(join(root, "ledger.sqlite"))
  const summarize = () => usageSummary(usageHarnesses(providerHost), join(root, "no-mako-user"), home, undefined, { now, ledger })
  const codexOf = (summary: UsageSummary) => {
    const codex = month(summary).sources.find((source) => source.source === "Codex")
    return { messages: codex?.messages ?? 0, input: codex?.input ?? 0, cacheRead: codex?.cacheRead ?? 0, output: codex?.output ?? 0 }
  }
  const prefix = (id: string) => [
    JSON.stringify({ type: "session_meta", payload: { id, cwd: "/work/ledger" } }),
    JSON.stringify({ type: "turn_context", payload: { cwd: "/work/ledger", model: "gpt-6.1-sol" } }),
  ]
  const toolOutput = (bytes: number) =>
    JSON.stringify({ type: "response_item", payload: { type: "function_call_output", output: "x".repeat(bytes) } })

  try {
    // A 40 MB tool output between two calls: past the old 32 MB cut, read whole now.
    const rollout = join(sessions, "rollout-a.jsonl")
    await putJsonl(rollout, [
      ...prefix("codex-a"),
      codexUsage(at(today + 60_000), rawCodex(1_000, 800, 0, 50), rawCodex(1_000, 800, 0, 50)),
      toolOutput(40 * 1024 * 1024),
      codexUsage(at(today + 120_000), rawCodex(2_100, 1_800, 0, 90), rawCodex(1_100, 1_000, 0, 40)),
    ])
    let summary = await summarize()
    assert.deepEqual(codexOf(summary), { messages: 2, input: 300, cacheRead: 1_800, output: 90 })
    assert.equal(summary.truncated, false)
    assert.ok(Math.abs((month(summary).total.estimatedCost ?? 0) - 0.00168) < 1e-12, "gpt-6.1-sol is priced")
    assert.equal(month(summary).sessions, 1)

    // A call still being written is left for the next read, then counted once.
    const third = codexUsage(at(today + 180_000), rawCodex(2_600, 2_200, 0, 100), rawCodex(500, 400, 0, 10))
    await appendFile(rollout, third.slice(0, 40))
    assert.deepEqual(codexOf(await summarize()), { messages: 2, input: 300, cacheRead: 1_800, output: 90 })
    await appendFile(rollout, `${third.slice(40)}\n`)
    assert.deepEqual(codexOf(await summarize()), { messages: 3, input: 400, cacheRead: 2_200, output: 100 })

    // What was read is not read again: a change before the cursor goes unseen, the call after it counts.
    const written = await readFile(rollout, "utf8")
    const handle = await open(rollout, "r+")
    await handle.write('"input_tokens":9000', Buffer.byteLength(written.slice(0, written.indexOf('"input_tokens":1000'))))
    await handle.close()
    await appendFile(rollout, `${codexUsage(at(today + 240_000), rawCodex(2_700, 2_200, 0, 101), rawCodex(100, 0, 0, 1))}\n`)
    assert.deepEqual(codexOf(await summarize()), { messages: 4, input: 500, cacheRead: 2_200, output: 101 })

    // A call a millisecond before the window's first day is out; one at its first instant is in.
    await putJsonl(join(sessions, "rollout-edge.jsonl"), [
      ...prefix("codex-edge"),
      codexUsage(at(since - 1), rawCodex(5_000, 0, 0, 0), rawCodex(5_000, 0, 0, 0)),
      codexUsage(at(since), rawCodex(5_007, 0, 0, 0), rawCodex(7, 0, 0, 0)),
    ])
    summary = await summarize()
    assert.deepEqual(codexOf(summary), { messages: 5, input: 507, cacheRead: 2_200, output: 101 })
    const days = month(summary).periods
    assert.equal(days.length, 30)
    assert.equal(days[0]?.start, since, "the chart starts where the total does")
    assert.equal(days[0]?.sources.Codex?.tokens, 7, "the window's first instant is its first day's")
    const sum = (window: UsageWindow) => window.periods.reduce((total, period) => total + period.total.tokens, 0)
    for (const window of summary.windows) {
      const total = window.total.input + window.total.output + window.total.cacheRead + window.total.cacheWrite
      assert.equal(sum(window), total, `the ${window.id} chart adds up to its total`)
      assert.equal(window.sources.reduce((count, source) => count + source.sessions, 0), window.sessions, `the ${window.id} sessions by source add up`)
    }
    assert.deepEqual(summary.windows.map((window) => [window.id, window.resolution, window.periods.length]), [["day", "hour", 24], ["week", "day", 7], ["month", "day", 30], ["quarter", "day", 90]])
    assert.equal(usageWindow(summary, "quarter").sources.find((source) => source.source === "Codex")?.messages, 6, "the 90 days keep the call the month leaves out")

    // A rollout Codex archives is the same calls, and keeps its reader's state when it grows there.
    const archived = join(home, ".codex", "archived_sessions")
    await mkdir(archived, { recursive: true })
    await putJsonl(join(sessions, "rollout-b.jsonl"), [...prefix("codex-b"), codexUsage(at(today + 300_000), rawCodex(30, 0, 0, 3), rawCodex(30, 0, 0, 3))])
    const before = codexOf(await summarize())
    assert.equal(before.messages, 6)
    await rename(join(sessions, "rollout-b.jsonl"), join(archived, "rollout-b.jsonl"))
    await appendFile(join(archived, "rollout-b.jsonl"), `${codexUsage(at(today + 360_000), rawCodex(40, 0, 0, 4), rawCodex(10, 0, 0, 1))}\n`)
    summary = await summarize()
    assert.deepEqual(codexOf(summary), { ...before, messages: 7, input: before.input + 10, output: before.output + 1 })
    assert.equal(month(summary).sessions, 3)

    // A line too long to hold is skipped without a word when it cannot hold usage, and said when it can.
    await putJsonl(join(sessions, "rollout-c.jsonl"), [
      ...prefix("codex-c"),
      toolOutput(65 * 1024 * 1024),
      codexUsage(at(today + 420_000), rawCodex(20, 0, 0, 2), rawCodex(20, 0, 0, 2)),
    ])
    summary = await summarize()
    assert.equal(summary.truncated, false)
    assert.equal(codexOf(summary).messages, 8)
    const huge = JSON.stringify({ type: "event_msg", payload: { type: "token_count", padding: "x".repeat(65 * 1024 * 1024) } })
    await appendFile(join(sessions, "rollout-c.jsonl"), `${huge}\n`)
    assert.equal((await summarize()).truncated, true)
    assert.equal((await summarize()).truncated, true, "still said once the cursor is past it")

    // A harness with no usage store of its own is counted from what Mako's journals measured,
    // read again when the journal's write-ahead log changes, before any checkpoint. Every
    // harness Mako ships reads its own store now, so a stand-in declares none.
    assert.deepEqual(usageHarnesses(providerHost).filter((candidate) => !candidate.history).map(({ provider }) => provider), [], "every harness reads its own store")
    const harness: UsageHarness = { provider: "fixture-harness", label: "Fixture harness" }
    const harnesses = [...usageHarnesses(providerHost), harness]
    const conversations = join(root, "conversations")
    await mkdir(conversations, { recursive: true })
    const journal = new DatabaseSync(join(conversations, "conversation-1.sqlite"))
    journal.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE metadata (id INTEGER PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE requests (id TEXT PRIMARY KEY, value TEXT NOT NULL);
    `)
    journal.prepare("INSERT INTO metadata VALUES (1, ?)").run(JSON.stringify({ session: { cwd: "/work/recorded" } }))
    const request = journal.prepare("INSERT INTO requests VALUES (?, ?)")
    const spend = (id: string, ms: number, tokens: { input: number; cacheRead: number; cacheWrite: number; output: number }) =>
      request.run(id, JSON.stringify({ id, spend: { provider: harness.provider, model: "gpt-6.1-sol", at: ms, tokens } }))
    spend("request-1", today + 60_000, { input: 100_000, cacheRead: 200_000, cacheWrite: 0, output: 100_000 })
    spend("request-old", since - 1, { input: 9_999, cacheRead: 0, cacheWrite: 0, output: 0 })
    const recordedSummary = (summary: UsageSummary) => month(summary).sources.find((source) => source.source === harness.label)
    const withJournals = () => usageSummary(harnesses, join(root, "no-mako-user"), home, conversations, { now, ledger })
    let recorded = recordedSummary(await withJournals())
    assert.equal(recorded?.messages, 1)
    near(recorded?.estimatedCost ?? null, 1.22, "a request's spend is a turn's sum")
    spend("request-2", today + 120_000, { input: 10, cacheRead: 0, cacheWrite: 0, output: 0 })
    recorded = recordedSummary(await withJournals())
    assert.equal(recorded?.messages, 2)
    assert.equal(recorded?.input, 100_010)
    journal.close()

    // A needle split across two 4 MB reads, in a line longer than one read, is still found.
    const seam = join(root, "seam.jsonl")
    const straddling = JSON.stringify({ padding: "y".repeat(4 * 1024 * 1024 - 26), type: "token_count" })
    assert.equal(straddling.indexOf('"token_count"'), 4 * 1024 * 1024 - 5)
    await writeFile(seam, `${straddling}\n{"other":1}\n`)
    const seen: number[] = []
    const read = await readAppended(seam, 0, { needles: ['"token_count"'] }, (line) => seen.push(line.length))
    assert.deepEqual(seen, [straddling.length])
    assert.deepEqual(read, { end: straddling.length + 13, oversized: 0 })

    // Screened by its head, a line is found by where its record names its type: a head cut by a read's end still
    // counts, and a needle past the head is not the record's.
    const headed = join(root, "headed.jsonl")
    const named = (type: string, padding: number) => JSON.stringify({ timestamp: "t", type, payload: "p".repeat(padding) })
    const filler = "f".repeat(4 * 1024 * 1024 - 20)
    const cut = named("token_count", 10)
    const long = named("token_count", 5 * 1024 * 1024)
    const mention = JSON.stringify({ timestamp: "t", type: "response_item", payload: { text: "m".repeat(300), kind: "token_count" } })
    await writeFile(headed, [filler, cut, long, mention, named("token_count", 0)].join("\n") + "\n")
    const headSeen: number[] = []
    await readAppended(headed, 0, { needles: ['"token_count"'], within: 64 }, (line) => headSeen.push(line.length))
    assert.deepEqual(headSeen, [cut.length, long.length, named("token_count", 0).length], "a head across two reads and a line longer than one are found whole; a mention further in is not")
    const everywhere: number[] = []
    await readAppended(headed, 0, { needles: ['"token_count"'] }, (line) => everywhere.push(line.length))
    assert.equal(everywhere.length, 4, "without a head the mention is a match too")

    // Codex compresses a rollout untouched for a week in place: it is found once, sized and read in plain bytes.
    const zipped = join(root, "zipped")
    await mkdir(zipped)
    const lines = [named("token_count", 10), mention, named("token_count", 20)].map((line) => `${line}\n`).join("")
    await writeFile(join(zipped, "rollout-a.jsonl.zst"), zstdCompressSync(Buffer.from(lines)))
    await writeFile(join(zipped, "rollout-b.jsonl"), lines)
    await writeFile(join(zipped, "rollout-b.jsonl.zst"), zstdCompressSync(Buffer.from("stale\n")))
    const found = await discover([zipped], 0)
    assert.deepEqual(found.map((file) => [basename(file.path), file.size]).sort(), [["rollout-a.jsonl.zst", lines.length], ["rollout-b.jsonl", lines.length]], "each rollout once, the plain file when both are there")
    const from = named("token_count", 10).length + 1
    const plainSeen: number[] = []
    const zippedSeen: number[] = []
    const plainRead = await readAppended(join(zipped, "rollout-b.jsonl"), from, { needles: ['"token_count"'] }, (line) => plainSeen.push(line.length))
    const zippedRead = await readAppended(join(zipped, "rollout-a.jsonl.zst"), from, { needles: ['"token_count"'] }, (line) => zippedSeen.push(line.length))
    assert.deepEqual(zippedSeen, plainSeen, "a compressed rollout reads from an offset as its plain one")
    assert.deepEqual(zippedRead, plainRead)
    console.log("Kept ledger: appended bytes only, moved rollouts counted once, exact window, long lines whole or reported")
  } finally {
    ledger.close()
  }
}

/**
 * The ledger keeps 90 days. One that kept 30 (written before, or cut back by a build from before since) keeps its
 * events, a deleted file's among them, and reads every file again once, getting back the calls its window dropped. The
 * account's digest says the last 31 days by the hour and the 61 before by the day, each at the place's local midnight.
 */
async function ninetyDays(root: string): Promise<void> {
  const home = join(root, "home")
  const now = Date.now()
  const midnight = (daysBack: number) => {
    const day = new Date(now)
    day.setHours(0, 0, 0, 0)
    day.setDate(day.getDate() - daysBack)
    return day.getTime()
  }
  const at = (ms: number) => new Date(ms).toISOString()
  const sessions = join(home, ".codex", "sessions")
  await mkdir(sessions, { recursive: true })
  const path = join(root, "ledger.sqlite")
  const summarize = (ledger: UsageLedger) => usageSummary(usageHarnesses(providerHost), join(root, "no-mako-user"), home, undefined, { now, ledger, env: {} })
  const codex = (summary: UsageSummary, id: "month" | "quarter") => usageWindow(summary, id).sources.find((source) => source.source === "Codex")?.messages ?? 0
  const prefix = (id: string) => [
    JSON.stringify({ type: "session_meta", payload: { id, cwd: "/work/ninety" } }),
    JSON.stringify({ type: "turn_context", payload: { cwd: "/work/ninety", model: "gpt-6.1-sol" } }),
  ]
  // One rollout with a call today and two of 60 and 80 days ago; one written today, then deleted, with a call 45 days ago.
  await putJsonl(join(sessions, "rollout-long.jsonl"), [
    ...prefix("long"),
    codexUsage(at(midnight(80) + 3_600_000), rawCodex(100, 0, 0, 10), rawCodex(100, 0, 0, 10)),
    codexUsage(at(midnight(60) + 7_200_000), rawCodex(300, 0, 0, 30), rawCodex(200, 0, 0, 20)),
    codexUsage(at(now - 60_000), rawCodex(600, 0, 0, 60), rawCodex(300, 0, 0, 30)),
  ])
  await putJsonl(join(sessions, "rollout-gone.jsonl"), [...prefix("gone"), codexUsage(at(midnight(45) + 3_600_000), rawCodex(40, 0, 0, 4), rawCodex(40, 0, 0, 4))])

  let ledger = new UsageLedger(path)
  let summary = await summarize(ledger)
  assert.deepEqual([codex(summary, "month"), codex(summary, "quarter")], [1, 4], "the month has today's call, the 90 days all four")
  const quarter = usageWindow(summary, "quarter")
  assert.equal(quarter.periods.length, 90)
  assert.equal(quarter.periods[0]?.start, midnight(89), "the 90 days start at midnight 89 days before today's")
  assert.equal(quarter.periods.find((period) => period.start === midnight(80))?.sources.Codex?.tokens, 110)

  // The digest: the call today by its hour, the older ones each as its day's row at the place's midnight.
  const digest = digestOf(summary, [], "Studio Mac", now)
  const rows = digest.hours.map(([hour, , tokens]) => [hour, tokens])
  assert.deepEqual(rows, [[midnight(80) / 3_600_000, 110], [midnight(60) / 3_600_000, 220], [midnight(45) / 3_600_000, 44], [Math.floor((now - 60_000) / 3_600_000), 330]])
  const answer = { places: [{ id: "studio", kind: "device" as const, digest }] }
  assert.equal(placeTotals(answer, usageWindowSince("quarter", now), now + 1)[0]?.calls, 4, "the account's 90 days count the day rows")
  assert.equal(placeTotals(answer, usageWindowSince("month", now), now + 1)[0]?.calls, 1, "its 30 days leave them out")
  ledger.close()

  // A build from before keeps 30 days and drops the rest when it summarizes: the trigger left in the ledger notes it.
  await rm(join(sessions, "rollout-gone.jsonl"))
  const older = new DatabaseSync(path)
  older.prepare("DELETE FROM events WHERE at < ?").run(midnight(29))
  assert.equal(Number(older.prepare("SELECT days FROM kept").get()?.days), 0, "the cut is noted")
  older.close()
  ledger = new UsageLedger(path)
  summary = await summarize(ledger)
  assert.equal(codex(summary, "quarter"), 3, "the calls of the file still there come back; the deleted file's call went with the older build's cut")
  ledger.close()

  // A ledger from before the 90 days has no table of them: its events stay, a deleted file's too, and every file is read again.
  await putJsonl(join(sessions, "rollout-gone.jsonl"), [...prefix("gone"), codexUsage(at(midnight(45) + 3_600_000), rawCodex(40, 0, 0, 4), rawCodex(40, 0, 0, 4))])
  ledger = new UsageLedger(path)
  assert.equal(codex(await summarize(ledger), "quarter"), 4)
  ledger.close()
  await rm(join(sessions, "rollout-gone.jsonl"))
  const before = new DatabaseSync(path)
  before.exec("DROP TRIGGER kept_cut; DROP TABLE kept")
  const cursors = Number(before.prepare("SELECT count(*) AS count FROM files").get()?.count)
  assert.ok(cursors > 0)
  before.close()
  ledger = new UsageLedger(path)
  const reopened = new DatabaseSync(path)
  assert.equal(Number(reopened.prepare("SELECT count(*) AS count FROM files").get()?.count), 0, "every file is read again")
  assert.equal(Number(reopened.prepare("SELECT days FROM kept").get()?.days), 90, "once")
  reopened.close()
  summary = await summarize(ledger)
  assert.equal(codex(summary, "quarter"), 4, "nothing counted twice, and the deleted file's call kept")
  const settled = new DatabaseSync(path)
  const read = Number(settled.prepare("SELECT count(*) AS count FROM files").get()?.count)
  settled.close()
  ledger.close()
  ledger = new UsageLedger(path)
  const again = new DatabaseSync(path)
  assert.equal(Number(again.prepare("SELECT count(*) AS count FROM files").get()?.count), read, "a ledger that holds 90 days keeps its cursors")
  again.close()
  ledger.close()
  console.log("Ninety days: the ledger keeps them, one from before reads its files again once and keeps its events, an older build's cut is noted and mended, and the digest says days past the month")
}

/**
 * What the cache saved and the cost by type: each cache read at its model's input rate less its cache read rate, at
 * list prices; each call's cost shared out by what its types cost at list prices, scaled to the cost it counts as (a
 * harness's own, or Mako's estimate); a model with no list price splits nothing and saves nothing. A model's own
 * periods sum to its row.
 */
async function savingsAndSplit(root: string): Promise<void> {
  await mkdir(root, { recursive: true })
  const now = Date.now()
  const ledger = new UsageLedger(join(root, "ledger.sqlite"))
  const at = (ms: number) => new Date(ms).toISOString()
  const event = (key: string, model: string, ms: number, counts: { input: number; cacheRead: number; cacheWrite: number; output: number }, extra: { reportedCost?: number } = {}) =>
    ({ key, source: "Bench", session: "s", timestamp: at(ms), model, cwd: "/work/savings", ...counts, ...extra })
  ledger.advanceStore("Bench", "one", 1, [
    // List: 0.4 input + 0.2 cache read + 0.2 output = 0.8; the harness said 1.00, so each part is 1.25x. Saved: 1M x (4 - 0.2).
    event("a", "claude-opus-5-5", now - 60_000, { input: 100_000, cacheRead: 1_000_000, cacheWrite: 0, output: 10_000 }, { reportedCost: 1 }),
    // Mako's estimate, a day before, under the long-context line: 0.02 input + 0.02 cache read + 0.01 output; saved 200K x (2 - 0.1).
    event("b", "gpt-6.1-sol", now - 86_400_000, { input: 10_000, cacheRead: 200_000, cacheWrite: 0, output: 1_000 }),
    // A harness's price for a model no list names: no split, nothing saved.
    event("c", "swe-1.6", now - 120_000, { input: 50_000, cacheRead: 500_000, cacheWrite: 0, output: 5_000 }, { reportedCost: 0.3 }),
  ])
  const summary = await usageSummary([], join(root, "no-mako-user"), join(root, "home"), undefined, { now, ledger, env: {} })
  const month = usageWindow(summary, "month")
  near(month.total.cacheSavings ?? null, 3.8 + 0.38, "the cache saved its reads' input rate less their own")
  near(month.total.cost, 1 + 0.05 + 0.3)
  const split = month.total.typeCost
  assert.ok(split)
  near(split.input, 0.5 + 0.02, "input, scaled to the harness's own price and Mako's estimate")
  near(split.cacheRead, 0.25 + 0.02)
  near(split.output, 0.25 + 0.01)
  near(split.cacheWrite, 0)
  near(month.total.cost - (split.input + split.cacheRead + split.cacheWrite + split.output), 0.3, "the unlisted model's cost stays unsplit")
  const opus = month.models.find((model) => model.model === "claude-opus-5-5")
  near(opus?.cacheSavings ?? null, 3.8, "each model says its own")
  near(month.models.find((model) => model.model === "swe-1.6")?.cacheSavings ?? null, 0)
  for (const model of month.models) {
    const periods = model.periods ?? []
    assert.ok(periods.length > 0, `${model.model} has periods`)
    assert.ok(Math.abs(periods.reduce((sum, [, cost]) => sum + cost, 0) - model.cost) < 1e-6 * periods.length, `${model.model}'s periods add up to its cost, each to a millionth`)
    assert.equal(periods.reduce((sum, [, , , tokens]) => sum + tokens, 0), model.input + model.output + model.cacheRead + model.cacheWrite)
    for (const [index] of periods) assert.ok(index >= 0 && index < month.periods.length)
  }
  const gpt = month.models.find((model) => model.model === "gpt-6.1-sol")
  assert.equal(gpt?.periods?.length, 1)
  assert.equal(month.periods[gpt?.periods?.[0]?.[0] ?? -1]?.sources.Bench?.tokens !== undefined, true, "its period is the day it spent in")
  ledger.close()
  console.log("Savings and split: the cache's savings at list prices, each call's cost by type scaled to the cost it counts as, an unlisted model unsplit, and each model's own periods")
}

/**
 * The person's own prices for models no list names (`usage.prices`): a model they priced costs its tokens at their
 * rates, or at the listed model they named, wherever a cost is worked out (the summary, the account's digest, the
 * composer's popover), marked as theirs; a listed model keeps its list price; nothing kept in a record changes.
 */
async function ownPrices(root: string): Promise<void> {
  await mkdir(root, { recursive: true })
  const prices: OwnPrices = { "swe-1.6": { input: 2, output: 8 }, "grok-build": { as: "claude-sonnet-5" }, "claude-opus-5-5": { input: 0, output: 0 } }
  assert.deepEqual(OwnPricesSchema.parse(prices), prices)
  assert.deepEqual(readPreference("usage.prices", prices), prices, "the preference reads them")
  assert.equal(readPreference("usage.prices", { "swe-1.6": { input: -1, output: 2 } }), undefined, "a price below zero isn't one")
  assert.equal(readPreference("usage.prices", { "swe-1.6": { as: "x", input: 1 } }), undefined, "a price is rates or a model, never both")

  const tokens = { input: 1_000_000, output: 100_000, cacheRead: 2_000_000, cacheWrite: 0 }
  const own = priceEstimate("swe-1.6", tokens, Date.now(), prices)
  // A cache read with no rate of its own is priced as input: (1M + 2M) x $2 + 0.1M x $8.
  near(own?.amount ?? null, 6.8, "its own rates, a cache read as input")
  assert.equal(own?.table, OWN_PRICE_TABLE)
  near(estimateUsageCost("grok-build", tokens, Date.now(), prices), estimateUsageCost("claude-sonnet-5", tokens) ?? -1, "the listed model's price it was given")
  near(estimateUsageCost("claude-opus-5-5", tokens, Date.now(), prices), estimateUsageCost("claude-opus-5-5", tokens) ?? -1, "a listed model keeps its list price")
  assert.equal(priceEstimate("swe-1.6", tokens), null, "without the person's prices it has none")
  assert.equal(priceEstimate("swe-1.6", { ...tokens, fast: true }, Date.now(), prices)?.amount, own?.amount, "own rates are what a fast call costs too")
  assert.equal(ownEstimate("claude-opus-5-5", tokens, prices), undefined, "the popover prices only what no list names")
  near(ownEstimate("swe-1.6", tokens, prices)?.amount ?? null, 6.8)

  // The summary and the digest, from the same ledger, with and without them.
  const now = Date.now()
  const ledger = new UsageLedger(join(root, "ledger.sqlite"))
  ledger.advanceStore("Another harness", "one", 1, [
    { key: "d", source: "Another harness", session: "s", timestamp: new Date(now - 60_000).toISOString(), model: "swe-1.6", cwd: "/work/own", ...tokens },
    { key: "c", source: "Another harness", session: "s", timestamp: new Date(now - 120_000).toISOString(), model: "claude-opus-5-5", cwd: "/work/own", input: 100_000, output: 0, cacheRead: 0, cacheWrite: 0 },
  ])
  const read = (with_?: OwnPrices) => usageSummary([], join(root, "no-mako-user"), join(root, "home"), undefined, { now, ledger, env: {}, ...with_ && { prices: with_ } })
  const plain = usageWindow(await read(), "month")
  assert.equal(plain.total.unpricedTokens, 3_100_000)
  assert.equal(plain.total.ownCost, undefined)
  const priced = await read(prices)
  const month = usageWindow(priced, "month")
  near(month.total.ownCost ?? null, 6.8, "the part at the person's price, said apart")
  near(month.total.cost, 6.8 + 0.4)
  near(month.total.estimatedCost ?? null, 6.8 + 0.4)
  assert.equal(month.total.unpricedTokens, 0)
  assert.deepEqual(month.priceTables, plain.priceTables, "the person's price is no list's table")
  const swe = month.models.find((model) => model.model === "swe-1.6")
  near(swe?.ownCost ?? null, 6.8)
  near(swe?.typeCost?.input ?? null, 2, "split at their rates")
  near(swe?.cacheSavings ?? null, 0, "a cache read at input's rate saves nothing")
  assert.equal(month.models.find((model) => model.model === "claude-opus-5-5")?.ownCost, undefined)
  const digest = digestOf(priced, [], "Studio Mac", now)
  near(digest.hours.reduce((sum, row) => sum + row[3], 0), 7.2, "the account's digest says the same cost")
  near(digest.hours.reduce((sum, row) => sum + row[4], 0), 7.2, "as an estimate")
  ledger.close()

  // The composer's popover: a turn its record left unpriced, at the person's price; a recorded estimate stays.
  const at = now - 60_000
  const spend = conversationSpend(
    [
      { id: "r1", text: "", attachments: [], status: "completed", spend: { provider: "another", model: "swe-1.6", at, tokens } },
      { id: "r2", text: "", attachments: [], status: "completed", spend: { provider: "another", model: "claude-opus-5-5", at: at + 1, tokens, estimate: { amount: 1, currency: "USD", table: "listed" } } },
    ],
    undefined,
    "another",
    { price: (model, counts, when) => ownEstimate(model, counts, prices, when) }
  )
  near(spend.estimate?.amount ?? null, 7.8)
  assert.deepEqual(spend.estimate?.tables, [OWN_PRICE_TABLE, "listed"])
  assert.equal(spend.unpriced, 0)
  assert.equal(conversationSpend([{ id: "r1", text: "", attachments: [], status: "completed", spend: { provider: "another", model: "swe-1.6", at, tokens } }]).unpriced, 1)
  console.log("Own prices: a model no list names costs the person's rates or a listed model's, in the summary, the digest and the popover, marked as theirs; a listed model keeps its list price")
}

async function putOpenCodeDatabases(homeRoot: string): Promise<void> {
  const root = join(homeRoot, ".local", "share", "opencode")
  await mkdir(root, { recursive: true })
  const created = Date.parse("2026-08-20T13:00:00.000Z")

  const legacy = new DatabaseSync(join(root, "opencode.db"))
  legacy.exec(`
    CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT NOT NULL);
    CREATE TABLE session (
      id TEXT PRIMARY KEY,
      project_id TEXT,
      directory TEXT,
      model TEXT,
      time_created INTEGER NOT NULL,
      time_updated INTEGER NOT NULL
    );
    CREATE TABLE message (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      time_created INTEGER NOT NULL,
      time_updated INTEGER NOT NULL,
      data TEXT NOT NULL
    );
    CREATE TABLE session_v2 (
      id TEXT PRIMARY KEY,
      project_id TEXT,
      directory TEXT,
      model TEXT,
      time_created INTEGER NOT NULL,
      time_updated INTEGER NOT NULL
    );
    CREATE TABLE session_message (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      type TEXT NOT NULL,
      seq INTEGER NOT NULL,
      time_created INTEGER NOT NULL,
      time_updated INTEGER NOT NULL,
      data TEXT NOT NULL
    );
  `)
  legacy.prepare("INSERT INTO project (id, worktree) VALUES (?, ?)").run(
    "project-legacy",
    "/work/opencode-legacy"
  )
  const legacySession = legacy.prepare(
    "INSERT INTO session (id, project_id, directory, model, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?)"
  )
  legacySession.run(
    "oc-shared",
    "project-legacy",
    "/work/opencode-legacy",
    null,
    created,
    created
  )
  legacySession.run(
    "oc-legacy",
    "project-legacy",
    "/work/opencode-legacy",
    null,
    created,
    created
  )
  const legacyMessage = legacy.prepare(
    "INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)"
  )
  legacyMessage.run(
    "msg-duplicate",
    "oc-shared",
    created,
    created,
    openCodeLegacyMessage("private-provider", "private-model", 11, 5, 3, 7, 2, 0.25)
  )
  legacyMessage.run(
    "msg-legacy-only",
    "oc-legacy",
    created + 1,
    created + 1,
    openCodeLegacyMessage("anthropic", "claude-sonnet-4-6", 5, 2, 1, 2, 1, 0.02)
  )
  const v2Session = legacy.prepare(
    "INSERT INTO session_v2 (id, project_id, directory, model, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?)"
  )
  v2Session.run(
    "oc-v2",
    "project-legacy",
    "/work/opencode-v2",
    JSON.stringify({ id: "gpt-5", providerID: "openai" }),
    created,
    created
  )
  v2Session.run(
    "oc-shared",
    "project-legacy",
    "/work/opencode-shadow",
    null,
    created,
    created
  )
  const v2Message = legacy.prepare(
    "INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, 'assistant', ?, ?, ?, ?)"
  )
  v2Message.run(
    "msg-v2-only",
    "oc-v2",
    1,
    created + 2,
    created + 2,
    openCodeCurrentMessage("gateway", "v2-test", 1, 0, 0, 0, 0)
  )
  v2Message.run(
    "msg-v2-shadow",
    "oc-shared",
    1,
    created + 3,
    created + 3,
    openCodeCurrentMessage("private-provider", "private-model", 999, 999, 999, 999, 999)
  )
  legacy.close()

  const current = new DatabaseSync(join(root, "opencode-next.db"))
  current.exec(`
    CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT NOT NULL);
    CREATE TABLE session (
      id TEXT PRIMARY KEY,
      project_id TEXT,
      directory TEXT NOT NULL,
      model TEXT,
      time_created INTEGER NOT NULL,
      time_updated INTEGER NOT NULL
    );
    CREATE TABLE session_message (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      type TEXT NOT NULL,
      seq INTEGER NOT NULL,
      time_created INTEGER NOT NULL,
      time_updated INTEGER NOT NULL,
      data TEXT NOT NULL
    );
  `)
  current.prepare("INSERT INTO project (id, worktree) VALUES (?, ?)").run(
    "project-current",
    "/work/opencode-current"
  )
  const currentSession = current.prepare(
    "INSERT INTO session (id, project_id, directory, model, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?)"
  )
  currentSession.run(
    "oc-shared",
    "project-current",
    "/work/opencode-current",
    null,
    created,
    created
  )
  currentSession.run(
    "oc-next",
    "project-current",
    "/work/opencode-current",
    JSON.stringify({ id: "gpt-5", providerID: "openai" }),
    created,
    created
  )
  const currentMessage = current.prepare(
    "INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, 'assistant', ?, ?, ?, ?)"
  )
  currentMessage.run(
    "msg-duplicate",
    "oc-shared",
    1,
    created,
    created,
    openCodeCurrentMessage("private-provider", "private-model", 11, 5, 3, 7, 2, 0.25)
  )
  currentMessage.run(
    "msg-next-priced",
    "oc-next",
    1,
    created + 1,
    created + 1,
    openCodeCurrentMessage("openai", "gpt-5", 10, 4, 6, 3, 1)
  )
  currentMessage.run(
    "msg-next-unpriced",
    "oc-next",
    2,
    created + 2,
    created + 2,
    openCodeCurrentMessage("gateway", "gpt-5", 2, 1, 2, 1, 0)
  )
  current.close()
}

function openCodeLegacyMessage(
  providerID: string,
  modelID: string,
  input: number,
  output: number,
  reasoning: number,
  cacheRead: number,
  cacheWrite: number,
  cost: number
): string {
  return JSON.stringify({
    role: "assistant",
    providerID,
    modelID,
    path: { cwd: "/work/opencode-legacy" },
    time: { created: Date.parse("2026-08-20T13:00:00.000Z") },
    cost,
    tokens: {
      input,
      output,
      reasoning,
      cache: { read: cacheRead, write: cacheWrite },
    },
  })
}

function openCodeCurrentMessage(
  providerID: string,
  id: string,
  input: number,
  output: number,
  reasoning: number,
  cacheRead: number,
  cacheWrite: number,
  cost?: number
): string {
  return JSON.stringify({
    agent: "build",
    model: { providerID, id },
    content: [],
    time: { created: Date.parse("2026-08-20T13:00:00.000Z") },
    cost,
    tokens: {
      input,
      output,
      reasoning,
      cache: { read: cacheRead, write: cacheWrite },
    },
  })
}

async function putJsonl(path: string, rows: string[]): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, `${rows.join("\n")}\n`)
}

function claudeTurn(
  sessionId: string,
  messageId: string,
  requestId: string,
  uuid: string,
  model: string,
  input: number,
  output: number,
  cacheRead: number,
  cacheWrite: number
): string {
  return JSON.stringify({
    type: "assistant",
    sessionId,
    requestId,
    uuid,
    timestamp: "2026-08-20T11:00:00.000Z",
    cwd: "/work/claude",
    message: {
      id: messageId,
      model,
      usage: {
        input_tokens: input,
        output_tokens: output,
        cache_read_input_tokens: cacheRead,
        cache_creation_input_tokens: cacheWrite,
      },
    },
  })
}

interface CodexTokens {
  input_tokens: number
  cached_input_tokens: number
  cache_write_input_tokens: number
  output_tokens: number
  total_tokens: number
}

function rawCodex(
  input: number,
  cacheRead: number,
  cacheWrite: number,
  output: number
): CodexTokens {
  return {
    input_tokens: input,
    cached_input_tokens: cacheRead,
    cache_write_input_tokens: cacheWrite,
    output_tokens: output,
    total_tokens: input + output,
  }
}

function codexUsage(
  timestamp: string,
  total: CodexTokens,
  last: CodexTokens
): string {
  return JSON.stringify({
    timestamp,
    type: "event_msg",
    payload: {
      type: "token_count",
      info: {
        total_token_usage: total,
        last_token_usage: last,
      },
    },
  })
}
