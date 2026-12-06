// A harness that bills in a unit of its own (Devin's credits and ACUs) has
// that spend carried in its unit, from the live wire, its store and Mako's
// journal to Settings › Usage, the composer's meter and agents_status, and
// never passed off as dollars: `cost` stays USD to every build that reads it.
// The billed-turns decode pair is Devin 3000.16.11 itself, run against a
// stand-in server that bills each reply 150 hundredths of a credit (1.50
// credits, as Devin's own `/session-stats` showed for it).
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { devinStoredBill, devinUsageReading } from "@mako/sessions/harnesses"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { usageWindow } from "@mako/host/contracts/automations-usage-updates"
import { conversationSpend, unitDollars, type TurnSpend } from "@mako/host/contracts/usage-ledger"
import { HarnessTurnSchema } from "@mako/host/conversations/live-journal"
import { conversationBuckets, spendOf } from "@mako/host/conversations/agent-status"
import { createDevinAcpSource } from "@mako/host/harnesses/devin/acp"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import { historyOnly, SessionUsage, spendBetween } from "@mako/host/harnesses/session-usage"
import { usageHarnesses } from "@mako/host/harnesses/usage-harnesses"
import { UsageLedger } from "@mako/host/usage/ledger"
import { usageSummary } from "@mako/host/usage/summary"
import { decoderFor, FIXTURE_ROOT, readRecording, replayed } from "./native-decoding.ts"

const nativeStores = new NativeStores(false)
const devin = createDevinAcpSource(nativeStores)
const providerHost = createHarnessHost(detachedHarnessContext(nativeStores))
const PAIR = join(FIXTURE_ROOT, "devin", "pairs", "billed-turns")

// ── Devin's readings ─────────────────────────────────────────────────────────
{
  // The root's repeat counts no tokens, and carries the session's bill in hundredths of a credit.
  assert.deepEqual(devinUsageReading({ "cognition.ai/inputTokens": 1_200, "cognition.ai/outputTokens": 40, "cognition.ai/totalCreditCost": 300, "cognition.ai/subagent_context": { parentAgentId: "root" } }),
    { of: "repeat", billed: { credits: 3, acus: 0 } })
  assert.deepEqual(devin.usageUpdate!({ "cognition.ai/inputTokens": 1, "cognition.ai/outputTokens": 1, "cognition.ai/totalCreditCost": 150, "cognition.ai/subagent_context": { parentAgentId: "root" } }),
    { of: "repeat", observations: [{ kind: "costTotal", amount: 1.5, currency: "credits" }] })
  // A seat billed in ACUs.
  assert.deepEqual(devin.usageUpdate!({ "cognition.ai/totalCreditCost": 0, "cognition.ai/totalAcuCost": 0.25, "cognition.ai/subagent_context": { parentAgentId: "root" } }),
    { of: "repeat", observations: [{ kind: "costTotal", amount: 0.25, currency: "ACUs" }] })
  // A seat billed by quota reports 0 of both: no charge, never $0.
  assert.deepEqual(devin.usageUpdate!({ "cognition.ai/inputTokens": 1, "cognition.ai/outputTokens": 1, "cognition.ai/totalCreditCost": 0, "cognition.ai/totalAcuCost": 0, "cognition.ai/subagent_context": { parentAgentId: "root" } }),
    { of: "repeat", observations: [] })
  assert.deepEqual(devin.usageUpdate!({ "cognition.ai/inputTokens": 1, "cognition.ai/outputTokens": 1, "cognition.ai/totalCreditCost": "a lot", "cognition.ai/subagent_context": { parentAgentId: "root" } }),
    { of: "repeat", observations: [] }, "a bill Mako can't read counts as none")
  // Its store keeps each call's committed bill beside its metrics.
  assert.deepEqual(devinStoredBill({ committed_credit_cost: 150, committed_acu_cost: undefined }), { credits: 1.5, acus: 0 })
  assert.equal(devinStoredBill({ committed_credit_cost: undefined, committed_acu_cost: undefined }), undefined)
  console.log("Devin: the bill on its readings and in its store, in credits or ACUs")
}

// ── The meter ────────────────────────────────────────────────────────────────
{
  const meter = new SessionUsage()
  // A resumed session restates its bill while it opens: history, which only marks where counting starts.
  assert.equal(meter.observe(...historyOnly([{ kind: "costTotal", amount: 4.5, currency: "credits" }])), undefined)
  assert.deepEqual(meter.observe({ kind: "costTotal", amount: 6, currency: "credits" })?.cost, { amount: 1.5, currency: "credits" }, "what the bill added since")
  assert.equal(meter.observe({ kind: "costTotal", amount: 6, currency: "credits" }), undefined, "a repeat adds nothing")
  assert.deepEqual(meter.observe({ kind: "costTotal", amount: 7.5, currency: "credits" })?.cost, { amount: 3, currency: "credits" })
  assert.equal(meter.observe({ kind: "costTotal", amount: 1, currency: "credits" }), undefined, "a total below the last started over: it marks, never subtracts")
  assert.deepEqual(meter.observe({ kind: "costTotal", amount: 2.5, currency: "credits" })?.cost, { amount: 4.5, currency: "credits" })

  // The billed-turns pair replayed as the live client reads it: 1.50 credits a reply, three replies.
  const recording = await readRecording(join(PAIR, "capture.jsonl"))
  const decoder = decoderFor("devin").open(recording.session)
  const costs: unknown[] = []
  for (const { decoded } of replayed(decoder, recording))
    for (const item of decoded) if (item.kind === "state" && item.patch.usage?.cost) costs.push(item.patch.usage.cost)
  assert.deepEqual(costs.at(-1), { amount: 4.5, currency: "credits" }, "the session's credits, in credits, the reopened session's restated bill not counted again")
  assert.deepEqual(costs[0], { amount: 1.5, currency: "credits" })
  console.log("meter: a running bill counts what it adds; one restated while the session opens counts nothing")
}

// ── Turns, the journal, and builds that know no units ────────────────────────
{
  const tokens = { input: 1_200, cacheRead: 0, cacheWrite: 0, output: 40 }
  const turn = spendBetween({ tokens, cost: { amount: 1.5, currency: "credits" } }, { tokens: { ...tokens, input: 2_400, output: 80 }, cost: { amount: 4.5, currency: "credits" } })
  assert.deepEqual(turn, { tokens, billed: { amount: 3, unit: "credits" } }, "credits measured as credits, and no USD cost")
  assert.equal(spendBetween(undefined, { cost: { amount: 2, currency: "credits" } }).cost, undefined, "a credit is never a dollar")
  assert.deepEqual(spendBetween({ cost: { amount: 9, currency: "credits" } }, { cost: { amount: 2, currency: "credits" } }).billed, { amount: 2, unit: "credits" }, "a meter that started over counts from zero")

  const spend: TurnSpend = { provider: "devin", model: "swe-2", at: 1, tokens, billed: { amount: 3, unit: "credits" } }
  const stored = HarnessTurnSchema.parse(JSON.parse(JSON.stringify({ id: "t", kind: "turn", spend })))
  assert.deepEqual(stored.spend.billed, { amount: 3, unit: "credits" }, "the journal keeps the unit")
  assert.equal(stored.spend.cost, undefined, "and puts nothing in `cost`, which every build reads as USD")
  const foreign = HarnessTurnSchema.parse({ id: "t", kind: "turn", spend: { ...spend, billed: { amount: 3, unit: "tokens of gratitude" } } })
  assert.equal(foreign.spend.billed, undefined, "a unit this build doesn't know drops the figure")
  assert.deepEqual(foreign.spend.tokens, tokens, "and keeps the turn")
  const older = HarnessTurnSchema.parse({ id: "t", kind: "turn", spend: { provider: "devin", at: 1, tokens } })
  assert.equal(older.spend.billed, undefined, "a turn written before units reads as it did")

  const sum = conversationSpend([
    { id: "a", text: "", attachments: [], status: "completed", spend },
    { id: "b", text: "", attachments: [], status: "completed", spend: { ...spend, at: 2, billed: { amount: 1.5, unit: "credits" } } },
  ])
  assert.deepEqual(sum.billed, { credits: 4.5 })
  assert.equal(sum.cost, undefined)
  assert.equal(unitDollars(sum.billed, {}), undefined, "no price, no dollars")
  assert.equal(unitDollars(sum.billed, { credits: 0.04 }), 0.18, "dollars only at the person's price")
  assert.equal(unitDollars({ credits: 1, ACUs: 1 }, { credits: 0.04 }), undefined, "a unit without a price leaves the sum in units")

  const route = () => "subscription" as const
  const buckets = conversationBuckets({ session: { id: "c", harness: "devin", cwd: "/", status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [] }, requests: [{ status: "completed", spend }, { status: "completed", spend: { ...spend, at: 2 } }] }, undefined, route, undefined, 3)!
  assert.deepEqual(spendOf([buckets]), [{ model: "swe-2", harness: "devin", route: "subscription", usd: 0, tokens: 2_480, unpriced: 2, billed: { credits: 6 } }], "agents_status carries the credits beside usd, which leaves them out")
  console.log("journal and agents_status: credits kept in their unit; older turns read as before")
}

// ── Settings › Usage: the store's bill, and a ledger older builds share ──────
{
  const scratch = await mkdtemp(join(tmpdir(), "mako-billed-units-"))
  try {
    const harnesses = usageHarnesses(providerHost)
    const path = join(scratch, "ledger.sqlite")
    const summarize = (ledger: UsageLedger) => usageSummary(harnesses, join(scratch, "no-mako-user"), join(PAIR, "home"), undefined, { now: Date.parse("2026-12-04T00:00:00Z"), env: {}, ledger })
    const ledger = new UsageLedger(path)
    const month = usageWindow(await summarize(ledger), "month")
    const source = month.sources.find((each) => each.source === "Devin")
    assert.deepEqual(source?.billed, { credits: 4.5 }, "three calls, 1.50 credits each, read from Devin's store once each")
    assert.deepEqual(month.total.billed, { credits: 4.5 })
    assert.equal(source?.reportedCost, 0, "and none of it as a harness's dollars")
    ledger.close()

    // A build from before units shares the ledger at the same version: it inserts by position and reads `events` alone.
    const db = new DatabaseSync(path)
    const version = Number(db.prepare("PRAGMA user_version").get()?.user_version)
    assert.equal(version, UsageLedger.VERSION, "no new version for an older build to drop the ledger over")
    db.prepare("INSERT INTO events VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run("Old:1", "Old", "s", Date.parse("2026-12-03T00:00:00Z"), "m", "/", 1, 1, 0, 0, 0, null, 0, 0, null, null, 0, "Old")
    const columns = db.prepare("SELECT * FROM events LIMIT 1").get()
    assert.ok(columns && !Object.keys(columns).some((column) => column.includes("bill")), "events keeps the columns an older build reads")
    db.close()
    const again = new UsageLedger(path)
    assert.deepEqual([...again.events(0)].find((event) => event.source === "Devin")?.billed, { amount: 1.5, unit: "credits" })
    assert.equal([...again.events(0)].find((event) => event.source === "Old")?.billed, undefined)
    again.close()

    // A ledger written before units has no bill table: its stores are read again, so calls already in it get theirs.
    const before = new DatabaseSync(path)
    before.exec("DROP TABLE billed")
    before.close()
    const upgraded = new UsageLedger(path)
    assert.equal(upgraded.storeCursor("Devin", join(PAIR, "home", ".local", "share", "devin", "cli", "sessions.db")), undefined, "the store is read from its start")
    assert.deepEqual(usageWindow(await summarize(upgraded), "month").total.billed, { credits: 4.5 })
    upgraded.close()
    console.log("Settings › Usage: Devin's credits from its store, in a ledger older builds still read")
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}
