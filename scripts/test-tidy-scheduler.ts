import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { USER_AUTOMATIONS } from "@mako/host/contracts/automations"
import type { LiveSummary } from "@mako/host/contracts/live-conversations"
import { TIDY_REASONS } from "@mako/host/contracts/tidy"
import { LiveJournal, listJournal, storedRetirementState } from "@mako/host/conversations/live-journal"
import { auditSnapshot } from "./performance-audit-fixtures"
import { ThreadStore } from "@mako/host/threads/store"
import { tidyDecisions } from "@mako/host/threads/tidy"
import { wantsCloud } from "@mako/host/workspaces/automation-cloud"
import { TIDY_FINISHED_WORK } from "@mako/host/workspaces/automation-defaults"
import { AutomationStore } from "@mako/host/workspaces/automation-store"
import { Automations } from "@mako/host/workspaces/automations"
import { tidyReviewer } from "@mako/host/workspaces/tidy-finished-work"
import { UserAutomations } from "@mako/host/workspaces/user-automations"

const root = await mkdtemp(join(tmpdir(), "tidy-schedule-"))
const hour = 3_600_000
let clock = Date.UTC(2026, 11, 12)
let activity = clock - 72 * hour
let prior: "held" | "uncertain" | "completed" | "interrupted" = "completed"
let calls = 0
let launches = 0
const now = () => clock
const path = join(root, "threads.sqlite")
let store = new ThreadStore(path, { now })
try {
  const id = randomUUID()
  const { thread, session } = store.registerJournal({ conversationId: id, harness: "codex", createdAt: activity, bindings: [] }, { kind: "service", name: "migration" })
  const summary: LiveSummary = {
    session: { id, harness: "codex", status: "ready", connection: "connected", cwd: "/project", modes: [], configOptions: [], currentMode: null },
    threadId: thread, sessionId: session, createdAt: activity, revision: 1,
  }
  const automationStore = new AutomationStore(root)
  const sources = {
    threads: { get store() { return store }, archives: { hidden: () => new Set<string>() }, catalog: { activity: () => ({}) } },
    live: { summaries: () => [summary], lastMoved: () => activity, blocksArchive: () => false, requests: () => undefined, coldSettled: (conversation: string) => storedRetirementState(root, conversation)?.finished === true },
    automationStore, native: { list: () => [] }, emit: () => {},
  }
  const decisions = tidyDecisions(sources)
  const review = tidyReviewer({
    decisions, file: join(root, "review.json"), days: async () => 3, idle: () => true, excluded: () => false,
    read: async conversation => {
      const listed = listJournal(root, conversation)
      if (!("found" in listed) || !listed.found) return undefined
      return { requests: [
        { id: "first", status: prior, attachments: [], text: "Fix the build" },
        { id: "last", status: "completed", attachments: [], text: "Verify the change" },
      ] }
    },
    reply: () => "The import is fixed and the regression passed.",
    model: async report => ({
      id: "openai/gpt-5-mini",
      complete: async request => {
        calls++
        assert.match(request.prompt, /Fix the build/)
        assert.match(request.prompt, /Verify the change/)
        assert.match(request.prompt, /regression passed/)
        report({ input: 100, output: 20, cacheRead: 0, cacheWrite: 0 })
        return JSON.stringify({ verdicts: ["verified"] })
      },
    }),
  })
  const user = new UserAutomations(root, { timezone: () => "UTC", defaults: [TIDY_FINISHED_WORK] })
  const scheduler = new Automations({
    user, store: automationStore, tidyFinishedWork: review, now,
    scheduler: { start: () => () => {} }, emit: () => {}, openProjects: () => [],
    startThread: async () => { launches++; return {} },
    threadOf: () => ({ state: "unknown" }), stopThread: async () => {},
    runGate: async () => { throw Error("unexpected shell gate") },
    claims: () => { throw Error("unexpected cloud claim") },
    head: async () => undefined, tell: async () => {}, asks: { raise: () => "ask", settle: () => {} },
  })
  const automation = TIDY_FINISHED_WORK.id
  const view = (await scheduler.reading(USER_AUTOMATIONS)).automations[0]!
  assert.equal(view.local.enabled, false)
  assert.equal(wantsCloud(view.definition, true), false)
  await scheduler.setEnabled(USER_AUTOMATIONS, automation, true)
  async function advance(hours: number) {
    clock += hours * hour
    await scheduler.tick(clock)
    return store.markEntry(thread)?.tidy
  }
  assert.equal(sources.live.coldSettled(id), false)
  assert.equal(await advance(6), undefined)
  assert.equal(await advance(0), undefined)
  assert.equal(calls, 0)
  assert.equal(scheduler.runs(USER_AUTOMATIONS, automation).length, 1)
  assert.equal(scheduler.runs(USER_AUTOMATIONS, automation)[0]?.status, "gate-skipped")
  const snapshot = auditSnapshot(0)
  snapshot.session.id = id
  snapshot.session.status = "ready"
  snapshot.requests.push({ id: randomUUID(), text: "Fix the build", createdAt: activity, status: "completed", attachments: [] })
  const journal = new LiveJournal(root, id)
  journal.commit(snapshot)
  await journal.close()
  assert.equal(storedRetirementState(root, id)?.finished, true)
  const first = await advance(72)
  assert.ok(first)
  assert.equal((await advance(0))?.id, first.id)
  assert.equal(calls, 1)
  assert.equal(scheduler.runs(USER_AUTOMATIONS, automation).length, 2)
  assert.equal(first.notificationDelivery ?? "inbox", "inbox")
  assert.equal(first.reason, TIDY_REASONS[1])
  assert.equal(store.markEntry(thread)?.status, null)
  assert.equal(scheduler.runs(USER_AUTOMATIONS, automation)[0]?.usage?.tokens, 120)
  assert.equal((await advance(6))?.id, first.id)
  decisions.review(thread, { id: first.id, action: "dismiss" }, randomUUID())
  store.close()
  store = new ThreadStore(path, { now })
  assert.equal(await advance(24), undefined)
  assert.equal(calls, 1)
  activity = clock
  assert.equal(await advance(6), undefined)
  for (prior of ["held", "uncertain", "interrupted"] as const) {
    activity = clock
    assert.equal(await advance(30), undefined)
    assert.equal(calls, 1)
  }
  prior = "completed"
  activity = clock
  const next = await advance(30)
  assert.ok(next && next.id !== first.id)
  assert.equal(calls, 2)
  assert.equal(launches, 0)
  assert.equal(store.markEntry(thread)?.status, null)
  scheduler.stop()
  console.log("No cold evidence, no call. Settled journal, one catch-up proposal across repeated ticks. Dismissal survived restart. Held, uncertain and interrupted work skipped. New activity reviewed once. No Thread or cloud execution.")
} finally {
  store.close()
  await rm(root, { recursive: true, force: true })
}
