import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { mock } from "node:test"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { compactAnswer } from "@mako/host/conversations/agent-tool-compact"
import { selectReports } from "@mako/host/conversations/select-reports"
import { finTranscript } from "@mako/host/conversations/fin-transcript"
import { readWithArtifacts } from "@mako/host/conversations/report-artifacts"
import type { Entry } from "@mako/sessions/entries"
import { AgentsWorld, type Script } from "./lib/agents-world.ts"

/**
 * `agents_read`'s outcome view and search (`npm run test:agents-doors`): `view: "outcome"` is a Fin's latest result and
 * how it stands, without the progress it reported after it or a transcript; `search` finds words in its whole history
 * through `thread_history`'s search of its Thread, a page at a time. Its transcript says what each call did, a cut
 * keeps the end that matters and says so, and a follow-up is said once.
 */
{
  const ran = (command: string, status = "completed"): Entry => ({ type: "tool", id: command, name: "Bash", input: JSON.stringify({ command }), status })
  const text = finTranscript([
    { type: "user", text: "Fix the cache." },
    ...Array.from({ length: 9 }, (_, index) => ran(`step ${index}`)),
    { type: "thinking", text: "Hm." },
    ran("npm test", "failed"),
    { type: "text", text: "One test fails." },
    { type: "tool", id: "read", name: "Read", input: JSON.stringify({ file_path: "/work/src/cache.ts" }), status: "completed" },
  ], "claude")
  const lines = text.split("\n")
  assert.equal(lines.length, 4, text)
  assert.equal(lines[0], "user: Fix the cache.")
  assert.match(lines[1]!, /^did: 4 earlier calls · .*step 4.* · .*npm test.*\(failed\)$/, "a run of calls is one line: the newest, what each did, and what failed")
  assert.equal(lines[2], "agent: One test fails.")
  assert.match(lines[3]!, /^did: .*cache\.ts/)

  const long = Array.from({ length: 200 }, (_, index) => `Line ${index} of the report.`).join("\n")
  const report = readWithArtifacts(long, [], 1_000, "start")
  assert.ok(report.truncated && report.text.length <= 1_000)
  assert.ok(report.text.startsWith("Line 0 of the report.") && /\n\[\d+ characters cut here\. .*maxChars/.test(report.text), "a report keeps its start, where its result is, and says it was cut")
  const newest = readWithArtifacts(long, [], 1_000, "end")
  assert.ok(newest.text.length <= 1_000 && newest.text.endsWith("Line 199 of the report.") && /^\[\d+ characters cut here.*\]\nLine \d+ of/.test(newest.text), "a transcript keeps its newest words, from the start of a line")
  assert.equal(readWithArtifacts("Short.", [], 1_000, "start").text, "Short.")

  const now = 1_800_000_000_000
  const action = { report: "report:a", child: "fin", parent: "lead", owner: "lead", target: { ref: "pr", version: "sha" }, action: "Merge it.", version: 1, at: now - 60_000, updatedAt: now - 60_000, disposition: { kind: "pending" } }
  const question = "Merge it now, or after the release?"
  const said = compactAnswer("agents_read", {
    child: "fin", name: "cache", state: { kind: "ended", outcome: "done", decision: { question, on: "lead", ask: { kind: "report", id: "report:a" } } },
    actions: { items: [action, { ...action, report: "report:b", owner: "other", disposition: { kind: "dispatch" } }], total: 2 }, followUp: action,
    pending: { asks: [{ id: "report:a", question, on: "lead" }] }, text: `done:\nReady.\nQuestion: ${question}`,
  }, now)
  assert.deepEqual(said["actions"], { items: [
    { report: "report:a", target: action.target, action: "Merge it.", version: 1, ago: "1m" },
    { report: "report:b", target: action.target, action: "Merge it.", version: 1, owner: "other", disposition: { kind: "dispatch" }, ago: "1m" },
  ], total: 2 }, "what settling one takes, and who holds it only where it isn't the reader")
  assert.ok(!("followUp" in said), "the follow-up in the list isn't said twice")
  assert.ok("followUp" in compactAnswer("agents_read", { child: "fin", followUp: action }, now), "one no list holds is")
}

const root = mkdtempSync(join(tmpdir(), "mako-agents-read-views-"))
const evidence = (letter: string) => [{ kind: "file" as const, ref: "/tmp/cache.txt", sha256: letter.repeat(64) }]
const script: Script = async (turn) => {
  if (turn.text.includes("Fix the cache")) {
    await turn.world.agents.report(turn.caller, { status: "done", summary: "Fixed the cache key: it dropped the tenant.", artifacts: evidence("a"), clientKey: "fixed" })
    return "The tenant id now goes into the cache key, so two tenants never share an entry."
  }
  // Its next piece of work: progress reported, the turn still running.
  if (turn.text.includes("Tidy the docs")) {
    await turn.world.agents.report(turn.caller, { status: "progress", summary: "Now tidying the docs around it.", artifacts: evidence("b"), clientKey: "docs" })
    return turn.world.hold(turn.conversation).then(() => "Docs tidied.")
  }
  if (turn.text.includes("Long work")) return turn.world.hold(turn.conversation).then(() => "Held.")
  return "ok"
}
const world = new AgentsWorld({ root, script })
try {
  const apex = await world.apex("claude", "full")
  const cache = await world.agents.start(apex.caller, { brief: { objective: "Fix the cache key." }, name: "cache", harness: "codex", cwd: world.root, clientKey: "cache" })
  assert.ok(!("refused" in cache), JSON.stringify(cache))
  await world.settle(300, 20_000, "ignore")
  const sent = await world.agents.send(apex.caller, { to: "cache", text: "Tidy the docs around it.", clientKey: "docs" })
  assert.ok(!("refused" in sent), JSON.stringify(sent))
  const tidying = Date.now() + 20_000
  while (!world.store.reportsOf(cache.child!).some((each) => each.summary.includes("tidying"))) {
    assert.ok(Date.now() < tidying, "its progress on the docs")
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  // One still at work, its turn held: it has no result yet.
  const slow = await world.agents.start(apex.caller, { brief: { objective: "Long work: the migration." }, name: "slow", harness: "codex", cwd: world.root, clientKey: "slow" })
  assert.ok(!("refused" in slow) && slow.conversation, JSON.stringify(slow))
  const deadline = Date.now() + 20_000
  while (world.live.session(slow.conversation!)?.status !== "running") {
    assert.ok(Date.now() < deadline, "the slow Fin's turn to run")
    await new Promise((resolve) => setTimeout(resolve, 20))
  }

  const report = await world.agents.read(apex.caller, { child: "cache" })
  assert.ok(!("refused" in report) && report.text.includes("tidying the docs"), `the report view is its last report: ${JSON.stringify(report)}`)
  const outcome = await world.agents.read(apex.caller, { child: "cache", view: "outcome" })
  assert.ok(!("refused" in outcome), JSON.stringify(outcome))
  assert.ok(outcome.text.startsWith("Currently working.\ndone:") && outcome.text.includes("dropped the tenant"), `the outcome shows current work above the previous result: ${outcome.text}`)
  assert.ok(!outcome.text.includes("tidying the docs"), "without the progress after it")
  assert.ok(report.text.includes("b".repeat(64)) && !report.text.includes("a".repeat(64)))
  assert.ok(outcome.text.includes("a".repeat(64)) && !outcome.text.includes("b".repeat(64)), "the same path can name distinct versions")
  const sibling = await world.agents.read(world.caller(slow.conversation), { child: cache.child! })
  assert.ok(!("refused" in sibling) && sibling.text.includes("a".repeat(64)) && !JSON.stringify(sibling).includes("b".repeat(64)), "another Fin of its lead reads its last result, not the progress after it")
  const pried = await world.agents.read(world.caller(slow.conversation), { child: cache.child!, view: "transcript" })
  assert.ok("refused" in pried && !JSON.stringify(pried).includes("tenant"), "nor its transcript")
  const other = await world.apex("claude", "full")
  const stranger = await world.agents.start(other.caller, { brief: { objective: "Long work: elsewhere." }, name: "stranger", harness: "codex", cwd: world.root, clientKey: "stranger" })
  assert.ok(!("refused" in stranger) && stranger.conversation, JSON.stringify(stranger))
  for (const caller of [other.caller, world.caller(stranger.conversation)]) {
    const outside = await world.agents.read(caller, { child: cache.child! })
    assert.ok("refused" in outside && !/tenant|(a{64})|(b{64})/.test(JSON.stringify(outside)), "another lead and its Fins read nothing of it")
  }
  const stored = world.store.reportsOf(cache.child!)[0]!
  const pair = { child: cache.child!, report: stored.id }
  const input = { ...pair, select: { also: [{ child: slow.child!, report: stored.id }, { child: stranger.child!, report: stored.id }] } }
  const batch = world.agents.selectReports(apex.caller, input)
  assert.ok("results" in batch && "status" in batch.results[0]! && "refused" in batch.results[1]! && "refused" in batch.results[2]!)
  for (const caller of [other.caller, world.caller(slow.conversation!)]) {
    const unauthorized = world.agents.selectReports(caller, { ...pair, select: {} })
    assert.ok("results" in unauthorized && "refused" in unauthorized.results[0]! && !JSON.stringify(unauthorized).includes("tenant"))
  }
  const edge = world.store.edges().of(pair.child)!
  const remote = selectReports(input, () => ({ ...edge, placed: { target: { kind: "cloud", thread: "t-0123456789abcdef" } } }), {
    reportOf: () => assert.fail("A placed Fin cannot be read from a local record"),
  })
  assert.ok("results" in remote && remote.results.every(row => "refused" in row && row.refused === "unsupported"))
  const wide = selectReports({ ...pair, maxChars: 2048, select: { also: Array.from({ length: 7 }, () => pair) } }, () => edge, {
    reportOf: () => ({ ...stored, summary: "界".repeat(3000) }),
  })
  assert.ok("results" in wide && wide.nextIndex === wide.results.length && wide.results.length > 0 && Buffer.byteLength(JSON.stringify(wide)) < 24100)
  let revision = 0
  const version = mock.method(world.store, "version", () => String(++revision))
  const stale = world.agents.selectReports(apex.caller, input)
  version.mock.restore()
  assert.ok("refused" in stale && stale.refused === "stale-owner" && !JSON.stringify(stale).includes("tenant"))
  const none = await world.agents.read(apex.caller, { child: "slow", view: "outcome" })
  assert.ok(!("refused" in none) && none.text.startsWith("No result yet. It is working"), `a Fin with no result says so: ${JSON.stringify(none)}`)

  const found = await world.agents.read(apex.caller, { child: "cache", search: "tenant id" })
  assert.ok(!("refused" in found), JSON.stringify(found))
  assert.match(found.text, /^1 hit for "tenant id"/, found.text)
  assert.ok(found.text.includes("cache key"), "the hit's line shows the words around it")
  const missed = await world.agents.read(apex.caller, { child: "cache", search: "zebra" })
  assert.ok(!("refused" in missed) && missed.text.startsWith('No match for "zebra"'), JSON.stringify(missed))
  const mixed = await world.agents.read(apex.caller, { child: "cache", search: "tenant", view: "transcript" })
  assert.ok("refused" in mixed && mixed.refused === "conflict", "search reads only the history: no view beside it")
  const empty = await world.agents.read(apex.caller, { child: "cache", search: "  " })
  assert.ok("refused" in empty && empty.refused === "conflict", "and needs words")
  console.log("agents_read: outcome is the latest result without later progress; search finds words in a Fin's whole history")
  world.release(slow.conversation!)
  world.release(stranger.conversation!)
  world.release(cache.conversation!)
} finally {
  await world.close()
  rmSync(root, { recursive: true, force: true })
}
