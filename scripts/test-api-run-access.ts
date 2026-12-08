import assert from "node:assert/strict"
import { ACCESS_LADDER } from "@mako/host/contracts/agents"
import type { AccessTier } from "@mako/host/contracts/access"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import { planAutomationStart, type AutomationStartPorts } from "@mako/host/workspaces/automation-start"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { API_ACCESS_DEFAULT } from "@mako/protocol/public-api"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { apiRunUnreachable, ApiRunStartSchema, type ApiRunBound } from "@mako/protocol/device-runs"
import { ApiRunStarts, boundTreeOf, type ApiRunStartPorts } from "@mako/host/conversations/api-runs"
import type { LiveStartOptions } from "@mako/host/contracts/live-conversations"
import { ThreadStore } from "@mako/host/threads/store"
import { AutomationTool, type AutomationToolApi } from "@mako/host/conversations/automation-tool"
import { AgentAskGate } from "@mako/host/conversations/agent-ask-gate"

/**
 * A public API run asks for full access by default (`API_ACCESS_DEFAULT`, the person's decision of 2026-12-07), and a
 * cloud Thread's host starts it as it starts an automation's run (`planAutomationStart`, `childMode`): in each harness,
 * with every harness's real ladder as its live driver declares it, a default run lands in that harness's full mode, or
 * where it has none, in its widest, and the host says the tier it granted so the run can say it ran narrower.
 */

const providerHost = createHarnessHost(detachedHarnessContext(new NativeStores(false)))
const drivers = providerHost.harnesses.list().map((harness) => harness.provider).filter((provider) => providerHost.liveDrivers.get(provider))
assert.ok(drivers.length >= 6, `every harness Mako drives live is checked: ${drivers.join(", ")}`)

const ports: AutomationStartPorts = {
  harnesses: () => drivers,
  modes: (harness) => providerHost.liveDrivers.get(harness)?.modes,
  profile: async (harness) => ({ id: harness, label: harness, available: true, transport: "sdk", models: [] }),
  reading: () => ({ chosen: {}, used: {}, policy: { rules: [] }, onRunOut: "continue" }),
  label: (harness) => harness,
}

/** The widest tier a ladder offers, `deny` aside; a harness with no ladder takes Mako's own id for every tier. */
function widest(harness: string): AccessTier {
  const tiers = (providerHost.liveDrivers.get(harness)?.modes ?? []).flatMap((mode) => (mode.access && mode.access !== "deny" ? [mode.access] : []))
  return tiers.length ? tiers.reduce((top, tier) => (ACCESS_LADDER.indexOf(tier) > ACCESS_LADDER.indexOf(top) ? tier : top)) : "full"
}

const granted: string[] = []
for (const harness of drivers) {
  const planned = await planAutomationStart(ports, { cwd: "/work/app", start: { harness, access: API_ACCESS_DEFAULT }, title: "API run", conversationId: "c-1", requestId: "r-1", text: "Do it." })
  assert.equal(planned.harness, harness)
  assert.equal(planned.access, widest(harness), `${harness}: a default run takes its widest mode`)
  const mode = providerHost.liveDrivers.get(harness)?.modes?.find((each) => each.id === planned.options.modeId)
  if (mode?.access) assert.equal(mode.access, planned.access, `${harness}: the tier said is the mode's own`)
  granted.push(`${harness}=${planned.access}`)
}
for (const harness of ["claude", "codex", "cursor", "opencode"]) assert.ok(granted.includes(`${harness}=full`), `${harness} has a full mode, and a default API run gets it: ${granted.join(" ")}`)
console.log(`ok - a default API run's access, per harness: ${granted.join(" ")}`)

/**
 * A public API run on one of the person's devices (`mako:api-run-start`): refused unless the device's own record says
 * it accepts API runs, started once in a worktree of its checkout with the key's binding on its start, and a repeat (an
 * answer lost on its way back, asked again at once or later) answers the same run without a second start.
 */
{
  const bound: ApiRunBound = { key: "key-1", name: "CI", places: ["device:d-1"] }
  const conversationId = randomUUID()
  const launch = ApiRunStartSchema.parse({ remote: "git@github.com:acme/app.git", ref: "main", access: "full", conversationId, requestId: randomUUID(), text: "Fix the build.", title: "Fix the build", bound })
  let accepts = false
  const starts: Array<{ harness: string; folder: string; options: LiveStartOptions }> = []
  const bindings: Array<[string, ApiRunBound]> = []
  let running: ReturnType<ApiRunStartPorts["running"]>
  const device: ApiRunStartPorts = {
    self: async () => ({ name: "Studio", apiRuns: accepts }),
    checkout: async () => ({ folder: "/repos/app" }),
    plan: (input) => planAutomationStart({ ...ports, harnesses: () => ["claude"] }, input),
    start: async (harness, folder, options) => {
      await new Promise((resolve) => setTimeout(resolve, 20))
      starts.push({ harness, folder, options })
      running = { harness, modeId: options.modeId ?? "", access: "full", folder: "/repos/app/.worktrees/run" }
    },
    running: () => running,
    thread: () => (running ? "thread-1" : undefined),
    bind: (thread, kept) => void bindings.push([thread, kept]),
  }
  const api = new ApiRunStarts(device)
  await assert.rejects(api.start(launch), /^Error: Studio doesn't accept API runs: turn on Accept API runs for it in Settings › Devices\.$/, "a device that doesn't accept API runs starts nothing")
  assert.equal(starts.length, 0)
  assert.ok(!ApiRunStartSchema.safeParse({ ...launch, bound: { ...bound, extra: true } }).success, "a start with more than its shape is refused at the call")
  accepts = true
  const [first, again] = await Promise.all([api.start(launch), api.start(launch)])
  assert.deepEqual(first, again, "a repeat while the first starts waits on it")
  assert.deepEqual(first, { harness: "claude", modeId: first.modeId, access: "full", thread: "thread-1", folder: "/repos/app/.worktrees/run" })
  assert.deepEqual(await api.start(launch), first, "and a later repeat answers the run that started")
  assert.equal(starts.length, 1, "it started once")
  const options = starts[0]!.options
  assert.equal(starts[0]!.folder, "/repos/app")
  assert.equal(options.worktree, true, "in a worktree of the device's checkout, never in the checkout itself")
  assert.deepEqual(options.worktreeStart, { kind: "from", ref: "main" })
  assert.deepEqual(options.apiRun, bound, "its key's binding goes with its start, kept before its harness runs")
  assert.equal(options.conversationId, conversationId)
  assert.ok(bindings.length > 0, "the run's Thread is bound to its key")
  for (const [thread, kept] of bindings) assert.deepEqual([thread, kept], ["thread-1", bound])
  accepts = false
  await assert.rejects(api.start(launch), /doesn't accept API runs/, "a device that stopped accepting API runs answers nothing more")
  console.log("ok - an API run on a device: refused unless it accepts them, started once in a worktree, a repeat the same run")
}

/**
 * A start whose conversation is listed a moment after `live-start` answers, as a harness that's still launching is,
 * and before its harness's modes say its access: answered once it's listed, at the access its plan granted.
 */
{
  const bound: ApiRunBound = { key: "key-1", name: "CI", places: ["device:d-1"] }
  const launch = ApiRunStartSchema.parse({ remote: "https://github.com/acme/app", access: "auto", conversationId: randomUUID(), requestId: randomUUID(), text: "Fix the build.", title: "Fix the build", bound })
  let running: ReturnType<ApiRunStartPorts["running"]>
  let starts = 0
  const api = new ApiRunStarts({
    self: async () => ({ name: "Studio", apiRuns: true }),
    checkout: async () => ({ folder: "/repos/app" }),
    plan: (input) => planAutomationStart({ ...ports, harnesses: () => ["claude"] }, input),
    start: async (harness, _folder, options) => {
      starts += 1
      setTimeout(() => (running = { harness, modeId: options.modeId ?? "", folder: "/repos/app/.worktrees/run" }), 600)
    },
    running: () => running,
    thread: () => (running ? "thread-2" : undefined),
    bind: () => {},
  })
  const started = await api.start(launch)
  assert.equal(starts, 1)
  assert.equal(started.thread, "thread-2", "answered once its conversation is listed")
  assert.equal(started.access, "auto", "at the access its plan granted while its harness's modes aren't read yet")
  console.log("ok - an API run's start waits for its conversation to be listed, and says the access its plan granted")
}

/** A Thread's binding to its key: kept once, read through its leads, and one that can't be read binds it to nothing. */
{
  const root = mkdtempSync(join(tmpdir(), "mako-api-run-store-"))
  try {
    let clock = 1
    const path = join(root, "threads.sqlite")
    const store = new ThreadStore(path, { now: () => clock++ })
    const bound: ApiRunBound = { key: "key-1", name: "CI", places: ["cloud"] }
    store.keepApiRun("lead", bound)
    store.keepApiRun("lead", { key: "key-2", name: "wider", places: ["cloud", "device:d-1"] })
    assert.deepEqual(store.apiRun("lead"), bound, "the first binding stands")
    assert.equal(store.apiRun("other"), undefined)
    const tree = { apiRun: (thread: string) => store.apiRun(thread), ancestors: (thread: string) => (thread === "fin" ? ["mid", "lead"] : []) }
    assert.deepEqual(boundTreeOf(tree, "fin"), bound, "a Fin is bound by its nearest bound lead")
    assert.equal(boundTreeOf(tree, "other"), undefined, "the person's own tree is bound by nothing")
    store.close()
    const db = new DatabaseSync(path)
    db.prepare("UPDATE thread_api_runs SET record = ? WHERE thread_id = ?").run("{not json", "lead")
    db.close()
    const reopened = new ThreadStore(path, { now: () => clock++ })
    const unread = reopened.apiRun("lead")
    assert.ok(unread && unread.places.length === 0, "a binding that can't be read binds the Thread to no place, never to every place")
    assert.ok(apiRunUnreachable(unread, { kind: "cloud" }) && apiRunUnreachable(unread, { kind: "device", id: "d-1", name: "Studio", apiRuns: true }))
    reopened.close()
    assert.equal(apiRunUnreachable({ ...bound, places: ["device:d-1"] }, { kind: "device", id: "d-1", name: "Studio", apiRuns: true }), undefined)
    assert.match(apiRunUnreachable({ ...bound, places: ["device:d-1"] }, { kind: "device", id: "d-1", name: "Studio" }) ?? "", /Studio doesn't accept API runs/, "a device whose list says nothing of API runs doesn't accept them")
    console.log("ok - an API run's binding: kept once, read through a tree's leads, unreadable binds to nothing")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

/**
 * An API run reads the person's automations and changes none, at full access: run_now would start a Thread free of its
 * key, and a proposal would put the key's words in front of the person as an agent's own. The person's own call runs.
 */
{
  const touched: string[] = []
  const refuse = (what: string) => async (): Promise<never> => {
    touched.push(what)
    throw new Error(`${what} isn't stubbed`)
  }
  const automations: AutomationToolApi = {
    reading: async (project) => ({ project, automations: [], proposals: [], file: { exists: true } }),
    runs: () => [],
    runNow: refuse("runNow"),
    setEnabled: refuse("setEnabled"),
    save: refuse("save"),
    remove: refuse("remove"),
    propose: refuse("propose"),
    proposal: () => undefined,
    legacyLaunched: async () => false,
  }
  const gate = new AgentAskGate({ open: () => [], raise: () => {}, settle: () => undefined })
  const tool = new AutomationTool({ conversationOf: (session) => (session === "s-run" ? "run" : undefined), tier: () => "full", folderOf: () => "/work/app", automations: () => automations, gate, apiRun: (id) => (id === "run" ? { name: "CI" } : undefined) })
  const agent = { kind: "agent" as const, session: "s-run" }
  for (const input of [{ action: "run_now" as const, id: "nightly", clientKey: "r" }, { action: "create" as const, definition: { id: "x" }, clientKey: "c" }, { action: "disable" as const, id: "nightly", clientKey: "d" }, { action: "enable" as const, id: "nightly", clientKey: "e" }]) {
    const answer = await tool.act(agent, input)
    assert.equal("refused" in answer && answer.refused, "invalid", JSON.stringify(answer))
    assert.match("why" in answer ? answer.why : "", /API run \(key "CI"\): it reads the person's automations, but doesn't propose, change or run them/)
  }
  const listed = await tool.act(agent, { action: "list", clientKey: "l" })
  assert.equal("outcome" in listed && listed.outcome, "listed", "it still reads them")
  assert.deepEqual(touched, [], "nothing ran or changed")
  console.log("ok - an API run reads the person's automations and changes or runs none")
}
