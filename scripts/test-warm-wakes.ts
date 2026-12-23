import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createFakeGateway } from "@mako/protocol/fake-gateway"
import { SessionPublisher } from "@mako/host/conversations/session-report"
import { DirectWatchers } from "@mako/host/transport/direct-server"
import { SESSION_MEMORY_SCHEMA, SessionMemory } from "@mako/host/threads/session-memory"
import type { HostJobs, JobDemand } from "@mako/host/base/host-jobs"
import { DIGEST_WAITS, WAKE_COALESCE_MS, WAKES_PER_MINUTE } from "@mako/host/contracts/children"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import type { ThreadEnvironment } from "@mako/host/contracts/thread-environments"
import { AppKeySchema } from "@mako/host/contracts/thread-environments"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { PRIOR_COST } from "@mako/host/conversations/fin-capacity"
import { FinCapacity } from "@mako/host/conversations/fin-capacity-host"
import { FinCostModel } from "@mako/host/conversations/fin-cost"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { swapFreeOf, type MacReading } from "@mako/host/conversations/mac-capacity"
import { WARM_CEILING, WARM_FLOOR, WARM_MOST_BYTES, WARM_RELIEF_MS, warmLimit, type WarmReading } from "@mako/host/conversations/warm-limit"
import { ACCOUNT_WATCH_JOB, keepAccountsFresh, WARM_FIRST_LOOK_MS, WARM_LOOK_MS, WARM_WATCH_JOB, watchWarmProviders } from "@mako/host/conversations/warm-watch"
import { keychainUnchangedSince } from "@mako/host/harnesses/accounts-common"
import { CREDENTIAL_HOLD_MS, CREDENTIAL_REFRESH_FOR_MS, CREDENTIAL_REFRESH_MS, CredentialRevisions } from "@mako/host/harnesses/credential-revisions"
import type { AdmittedLiveDriver, ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"
import { AgentsWorld, type Script } from "./lib/agents-world.ts"

/**
 * Warm providers and early wakes (`npm run test:warm-wakes`), with fake hardware, readings, jobs and clocks:
 * - the number of idle providers kept warm, from a machine's memory and what a provider holds, by table;
 * - memory pressure lowering it to the floor, and the excess hibernating then, without a turn ending;
 * - a wake that starts as a message is on its way: `agents_send` to a sleeping Fin and a digest queued for a sleeping
 *   Apex, and none for a message that's refused or held;
 * - a wake inside the idle window starting with the Thread's values its launch read, and one past it reading again;
 * - a harness's own idle window (`idleWindow`, Cursor's two minutes): its providers rest that long, prewarm keeps one
 *   warm while the person types, and the first key after it hibernated wakes it.
 */
const GB = 1024 ** 3
const root = mkdtempSync(join(tmpdir(), "mako-warm-wakes-"))
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function until(what: string, done: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await pause(5)
  }
}

// ── The rule, by table: memory, what a provider holds, Fins at work, pressure.
function ruleTable(): void {
  const at = (memoryGb: number, more: Partial<WarmReading> = {}): WarmReading => ({ hardware: { cores: 10, memoryBytes: memoryGb * GB }, providerBytes: PRIOR_COST.memoryBytes, working: 0, ...more })
  const now = 60 * 60_000
  const table: [what: string, reading: WarmReading, expected: number][] = [
    ["8 GB at rest", at(8), 2],
    ["16 GB at rest", at(16), 2],
    ["36 GB at rest", at(36), 3],
    ["64 GB at rest", at(64), 3],
    ["128 GB at rest holds no more than the 3 GB either", at(128), 3],
    ["8 GB under pressure", at(8, { pressedAt: now }), 2],
    ["16 GB under pressure", at(16, { pressedAt: now }), 2],
    ["36 GB under pressure", at(36, { pressedAt: now }), 2],
    ["64 GB under pressure", at(64, { pressedAt: now }), 2],
    ["36 GB, pressure read four minutes ago", at(36, { pressedAt: now - 4 * 60_000 }), 2],
    ["36 GB, pressure last read five minutes ago", at(36, { pressedAt: now - WARM_RELIEF_MS }), 3],
    ["36 GB with 8 Fins at work", at(36, { working: 8 }), 3],
    ["36 GB with 17 Fins at work", at(36, { working: 17 }), 2],
    ["64 GB with 30 Fins at work", at(64, { working: 30 }), 3],
    ["16 GB, a provider measured at 0.4 GB", at(16, { providerBytes: 0.4 * GB }), 3],
    ["36 GB, a provider measured at 0.4 GB", at(36, { providerBytes: 0.4 * GB }), 7],
    ["64 GB, a provider measured at 0.3 GB stops at the ceiling", at(64, { providerBytes: 0.3 * GB }), WARM_CEILING],
    ["36 GB, a provider measured at 2 GB", at(36, { providerBytes: 2 * GB }), 2],
    ["64 GB, a provider measured at 2 GB", at(64, { providerBytes: 2 * GB }), 2],
    ["a headless 16 GB box keeps a smaller reserve", { ...at(16), hardware: { cores: 4, memoryBytes: 16 * GB, headless: true } }, 2],
    ["a machine with less memory than the reserve", at(2), WARM_FLOOR],
  ]
  for (const [what, reading, expected] of table) assert.equal(warmLimit(reading, now), expected, what)
  // What a full pool holds at most, counted at a provider's cost: past the floor, never more than 3 GB on any machine.
  for (const memoryGb of [8, 16, 36, 64, 128, 512]) {
    const limit = warmLimit(at(memoryGb), now)
    assert.ok(limit === WARM_FLOOR || limit * PRIOR_COST.memoryBytes <= WARM_MOST_BYTES, `${memoryGb} GB holds no more than 3 GB of idle providers`)
  }
  for (const memoryGb of [8, 16, 36, 64]) {
    const limit = warmLimit(at(memoryGb), now)
    console.log(`warm limit: ${memoryGb} GB at rest ${limit} (at most ${(limit * PRIOR_COST.memoryBytes / GB).toFixed(1)} GB at ${PRIOR_COST.memoryBytes / GB} GB each), under pressure ${warmLimit(at(memoryGb, { pressedAt: now }), now)}`)
  }
}

// ── Capacity's reading for the rule, and its word of memory pressure, from fake readings and a fake clock.
async function capacityReads(): Promise<void> {
  let now = 1_000_000
  let reading: MacReading = { cores: 14, memoryBytes: 36 * GB }
  const capacity = new FinCapacity({ read: async () => reading, costs: new FinCostModel(), hardware: () => ({ cores: 14, memoryBytes: 36 * GB }), now: () => now })
  let heard = 0
  capacity.subscribeMemoryPressure(() => { heard += 1 })
  assert.deepEqual(capacity.warm(), { hardware: { cores: 14, memoryBytes: 36 * GB }, providerBytes: PRIOR_COST.memoryBytes, working: 0 }, "unread, it's the machine at rest at the prior cost")
  assert.equal(warmLimit(capacity.warm(), now), 3)
  await capacity.look()
  assert.equal(heard, 0, "a calm reading says nothing")
  await capacity.observe(17, { claude: 17 })
  assert.equal(capacity.warm().working, 17, "the engine's look counts the Fins at work")
  assert.equal(warmLimit(capacity.warm(), now), 2)
  await capacity.observe(0, {})
  reading = { ...reading, memoryPressure: "warning" }
  await capacity.look()
  assert.equal(heard, 1, "a reading short of memory is heard as it's read, not once an average holds")
  assert.equal(warmLimit(capacity.warm(), now), WARM_FLOOR)
  reading = { cores: 14, memoryBytes: 36 * GB, swapFreeBytes: 100 * 1024 ** 2, diskFreeBytes: 4 * GB }
  now += 10_000
  await capacity.observe(0, {})
  assert.equal(heard, 2, "swap nearly gone with no disk left to grow it is memory pressure too, and the engine's look says so as well")
  assert.ok(capacity.atOnce() < 17, "an engine reading short of swap lowers the starts at once")
  reading = { cores: 14, memoryBytes: 36 * GB }
  now += WARM_RELIEF_MS - 1
  await capacity.look()
  assert.equal(warmLimit(capacity.warm(), now), WARM_FLOOR, "calm readings don't refill the pool until relief has held")
  now += 1
  assert.equal(warmLimit(capacity.warm(), now), 3, "and then it's the machine's own number again")
  assert.equal(heard, 2)
  console.log("capacity: the warm reading follows the engine's looks and its own, and pressure is heard at once")
}

/** A driver whose sessions are ready at once and whose turns end at once: every conversation it runs comes to rest warm. */
function restingDriver(owner: () => LiveConversations, folder: string, closed: string[], starts: { id: string; resume?: string; environment?: ThreadEnvironment }[]): ProviderLiveDriver {
  return {
    ...noCapabilities,
    approvalEvidence: { kind: "submission-only", reason: "Injected driver fixture" },
    launchEnvironment: { kind: "unavailable", reason: "Injected driver fixture" },
    nativeIdentity: { kind: "unavailable", reason: "Injected driver fixture" },
    nativeExclusion: NO_NATIVE_EXCLUSION,
    nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
    planning: { via: "setting", option: "plan", proposal: "Injected driver fixture", feedback: { kind: "next-message", reason: "Injected driver fixture" } },
    backgroundStop: { kind: "ends-with-turn", evidence: "Injected driver fixture" },
    turnRecovery: { kind: "manual", reason: "Injected driver fixture" },
    resume: fixtureResume(),
    provider: "test-provider",
    available: () => true,
    start: async (_cwd, options) => {
      starts.push({ id: options.conversationId, ...(options.resume && { resume: options.resume }), ...(options.threadEnvironment && { environment: options.threadEnvironment }) })
      return { id: options.conversationId, nativeId: options.conversationId, nativePath: join(folder, options.conversationId), harness: "test-provider", cwd: folder, status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [] }
    },
    prompt: async (id, _text, _attachments, _settings, dispatch) => {
      dispatch.report({ kind: "submitted", source: "transport-call" })
      const current = owner().snapshot(id)?.session
      assert.ok(current)
      owner().observe({ type: "live-session", session: { ...current, status: "running" } })
      owner().observe({ type: "live-session", session: { ...current, status: "ready" } })
    },
    permission: async () => {},
    cancel: async () => {},
    close: (id) => {
      closed.push(id)
    },
    setMode: async () => {},
  }
}

async function seeded(owner: LiveConversations, folder: string, id: string): Promise<void> {
  await owner.start("test-provider", folder, { conversationId: id, title: "A thread" })
  const request = randomUUID()
  owner.submit(id, request, "seed")
  await until("a seed turn", () => owner.snapshot(id)?.requests.some((asked) => asked.id === request && asked.status === "completed") === true)
}

// ── The pool follows the number as it's read at each decision; pressure lets the excess go at once.
async function pressureShrinksThePool(): Promise<void> {
  const folder = mkdtempSync(join(root, "pool-"))
  const closed: string[] = []
  let now = 5_000_000
  let pressedAt: number | undefined
  const kept: number[] = []
  const machine = (): WarmReading => ({ hardware: { cores: 14, memoryBytes: 36 * GB }, providerBytes: 0.75 * GB, working: 0, ...(pressedAt !== undefined && { pressedAt }) })
  let owner: LiveConversations
  const driver = restingDriver(() => owner, folder, closed, [])
  owner = new LiveConversations({
    appPath: folder, root: join(folder, "journals"), driver: () => driver, history: async () => null, emit: () => {},
    providerIdleMs: 60 * 60_000, now: () => now,
    warmLimit: () => warmLimit(machine(), now), warmKept: (count) => kept.push(count),
    resumeVerdict: async () => ({ kind: "resumable", record: "same" }),
  })
  const ids = Array.from({ length: 5 }, () => randomUUID())
  const connection = (id: string) => owner.snapshot(id)?.session.connection
  try {
    for (const id of ids) {
      await seeded(owner, folder, id)
      now += 1_000
    }
    await until("the fifth to push the oldest out", () => connection(ids[0]!) === "hibernated")
    assert.deepEqual(closed, [ids[0]], "a 36 GB machine keeps four idle providers of 0.75 GB, not two")
    assert.equal(owner.residency().warmLimit, 4, "Diagnostics says the number in force")
    assert.equal(owner.warmProviders(), 4)
    assert.equal(kept.at(-1), 4, "the host hears how many stay warm, to read memory while they're past the floor")

    // One of the four is asked something: `canHibernate` protects it, whatever the pool does.
    owner.observe({ type: "live-permission", request: { id: "ask-1", observationId: randomUUID(), sessionId: ids[4]!, title: "Run it?", options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }] } })
    assert.equal(owner.snapshot(ids[4]!)?.permissions.length, 1)
    assert.equal(owner.warmProviders(), 3)

    // Memory pressure is read. No turn ends: the excess goes at the reading.
    pressedAt = now
    owner.memoryPressed()
    await until("the excess to hibernate", () => connection(ids[1]!) === "hibernated")
    assert.deepEqual(closed, [ids[0], ids[1]], "only the longest idle one past the floor of two goes")
    assert.equal(connection(ids[2]!), "connected")
    assert.equal(connection(ids[3]!), "connected")
    assert.equal(connection(ids[4]!), "connected", "a provider waiting on an answer is never closed for the pool")
    assert.equal(owner.residency().warmLimit, WARM_FLOOR)
    assert.equal(kept.at(-1), 2)

    // Pressure still read later closes nothing more: the floor is kept.
    owner.memoryPressed()
    await pause(30)
    assert.equal(closed.length, 2)

    // After relief has held, the pool is the machine's own again.
    now += WARM_RELIEF_MS
    assert.equal(owner.residency().warmLimit, 4)
    console.log("pool: four warm on 36 GB, two under memory pressure at the reading, the asked one kept")
  } finally {
    await owner.stop()
  }
}

/** Jobs as the watch uses them: the one job's run and timing, and its demand, with nothing scheduled. */
function fakeJobs() {
  const jobs: { name: string; everyMs: number; run: () => void | Promise<void>; firstAfterMs?: number; needs: readonly JobDemand[] }[] = []
  const demands: JobDemand[] = []
  const every: HostJobs["every"] = (name, everyMs, run, options = {}) => {
    jobs.push({ name, everyMs, run, ...(options.firstAfterMs !== undefined && { firstAfterMs: options.firstAfterMs }), needs: options.needs ?? [] })
    return () => {}
  }
  const demand: HostJobs["demand"] = (name) => {
    const state = { on: false }
    const made: JobDemand = { name, get on() { return state.on }, set: (next) => { state.on = next }, onChange: () => () => {} }
    demands.push(made)
    return made
  }
  return { jobs, demands, every, demand }
}

// ── The watch: memory is read only while more than the floor are warm, and pressure reaches the conversations.
async function watchReadsWhilePastFloor(): Promise<void> {
  const fake = fakeJobs()
  let now = 9_000_000
  let looks = 0
  let warm = 0
  let pressed = 0
  let reading: MacReading = { cores: 14, memoryBytes: 36 * GB }
  const capacity = new FinCapacity({ read: async () => { looks += 1; return reading }, costs: new FinCostModel(), hardware: () => ({ cores: 14, memoryBytes: 36 * GB }), now: () => now })
  const wired = watchWarmProviders({ jobs: fake, capacity, live: () => ({ warmProviders: () => warm, memoryPressed: () => { pressed += 1 } }), now: () => now })
  assert.equal(fake.jobs.length, 1)
  const job = fake.jobs[0]!
  const demand = fake.demands[0]!
  assert.equal(job.name, WARM_WATCH_JOB)
  assert.deepEqual([job.everyMs, job.firstAfterMs], [WARM_LOOK_MS, WARM_FIRST_LOOK_MS])
  assert.deepEqual(job.needs, [demand], "the job holds no timer while its demand is off")
  assert.equal(demand.on, false)
  assert.equal(wired.warmLimit(), 3)
  wired.warmKept(2)
  assert.equal(demand.on, false, "at the floor nothing reads the machine")
  wired.warmKept(3)
  assert.equal(demand.on, true, "a third warm provider has memory read")
  warm = 3
  await job.run()
  assert.equal(looks, 1)
  assert.equal(pressed, 0)
  assert.equal(demand.on, true)
  reading = { ...reading, memoryPressure: "warning" }
  now += WARM_LOOK_MS
  await job.run()
  assert.equal(pressed, 1, "its reading of pressure reaches the conversations in the same run")
  assert.equal(wired.warmLimit(), WARM_FLOOR)
  warm = 2
  now += WARM_LOOK_MS
  await job.run()
  assert.equal(demand.on, false, "back at the floor, the job stops reading")
  assert.equal(looks, 3)
  console.log("watch: reads memory only past the floor, and says pressure at the reading")
}

// ── A Mac that has never swapped isn't out of swap: read as pressure, that held every such machine at the floor.
function unallocatedSwapIsNotPressure(): void {
  assert.equal(swapFreeOf("total = 0.00M  used = 0.00M  free = 0.00M  (encrypted)"), undefined, "no swap file made yet says nothing of free swap")
  assert.equal(swapFreeOf("total = 5120.00M  used = 4208.94M  free = 911.06M  (encrypted)"), 911.06 * 1024 ** 2)
  assert.equal(swapFreeOf("total = 2.00G  used = 1.90G  free = 100.00M"), 100 * 1024 ** 2, "a swap file nearly full is still read")
  assert.equal(swapFreeOf("total = 1024.00M  used = 1024.00M  free = 0.00M"), 0, "and one that's full reads as none free")
  assert.equal(swapFreeOf(""), undefined)
}

// ── The host's wiring, on a 36 GB Mac's readings: three stay warm through its looks, a fourth lets the oldest go, a
// look that fails changes nothing, and pressure lets the excess go at the reading.
async function threeStayWarmOnAHost(): Promise<void> {
  const folder = mkdtempSync(join(root, "host-"))
  const closed: string[] = []
  const fake = fakeJobs()
  let now = 3_000_000
  // What `MacCapacity` reads of a Mac with no swap file made, now that it says nothing of swap there.
  const calm: MacReading = { cores: 14, memoryBytes: 36 * GB, busyCores: 3, memoryPressure: "normal", diskFreeBytes: 100 * GB }
  let read: () => Promise<MacReading> = async () => calm
  const capacity = new FinCapacity({ read: () => read(), costs: new FinCostModel(), hardware: () => ({ cores: 14, memoryBytes: 36 * GB }), now: () => now })
  let owner: LiveConversations | undefined
  const wired = watchWarmProviders({ jobs: fake, capacity, live: () => owner, now: () => now })
  const live = new LiveConversations({
    ...wired,
    appPath: folder, root: join(folder, "journals"), driver: () => driver, history: async () => null, emit: () => {},
    providerIdleMs: 60 * 60_000, now: () => now,
    resumeVerdict: async () => ({ kind: "resumable", record: "same" }),
  })
  const driver = restingDriver(() => live, folder, closed, [])
  owner = live
  const job = fake.jobs[0]!
  const demand = fake.demands[0]!
  const ids = Array.from({ length: 4 }, () => randomUUID())
  const connection = (id: string) => live.snapshot(id)?.session.connection
  try {
    for (const id of ids.slice(0, 3)) {
      await seeded(live, folder, id)
      now += 1_000
    }
    await pause(50)
    assert.deepEqual(closed, [], "the third idle provider is kept, before any look at the machine")
    assert.equal(live.residency().warmLimit, 3)
    assert.equal(demand.on, true, "and has the machine's memory read from now on")
    await job.run()
    now += WARM_LOOK_MS
    await job.run()
    await pause(30)
    assert.deepEqual(closed, [], "calm looks leave all three warm")
    assert.equal(live.warmProviders(), 3)

    await seeded(live, folder, ids[3]!)
    await until("the fourth to push the oldest out", () => connection(ids[0]!) === "hibernated")
    assert.deepEqual(closed, [ids[0]])

    // A look that fails says nothing: the number stays the machine's own.
    read = async () => { throw new Error("sysctl failed") }
    now += WARM_LOOK_MS
    await job.run()
    await pause(30)
    assert.equal(closed.length, 1)
    assert.equal(live.residency().warmLimit, 3)

    // Swap nearly gone on a Mac that has a swap file: the excess goes at this reading.
    read = async () => ({ ...calm, swapFreeBytes: 50 * 1024 ** 2, diskFreeBytes: 4 * GB })
    now += WARM_LOOK_MS
    await job.run()
    await until("the excess to hibernate", () => connection(ids[1]!) === "hibernated")
    assert.deepEqual(closed, [ids[0], ids[1]])
    assert.equal(live.residency().warmLimit, WARM_FLOOR)
    assert.equal(connection(ids[2]!), "connected")
    assert.equal(connection(ids[3]!), "connected")
    console.log("host: three warm on a 36 GB Mac through its looks, the fourth lets the oldest go, pressure sheds at the reading")
  } finally {
    await live.stop()
  }
}

// ── A wake inside the idle window starts with what the launch read; past it, or in another title, it reads again.
async function wakeReusesLaunchValues(): Promise<void> {
  const folder = mkdtempSync(join(root, "kept-"))
  const closed: string[] = []
  const starts: { id: string; resume?: string; environment?: ThreadEnvironment }[] = []
  const reads: { title?: string; cwd?: string }[] = []
  const grants: string[] = []
  let verdicts = 0
  let now = 7_000_000
  const idleMs = 10 * 60_000
  const id = randomUUID()
  let owner: LiveConversations
  const driver = restingDriver(() => owner, folder, closed, starts)
  owner = new LiveConversations({
    appPath: folder, root: join(folder, "journals"), driver: () => driver, history: async () => null, emit: () => {},
    providerIdleMs: idleMs, providerWarmLimit: 8, now: () => now,
    tools: (binding) => {
      grants.push(binding)
      return undefined
    },
    threadEnvironment: async (_conversation, title, cwd) => {
      reads.push({ ...(title !== undefined && { title }), ...(cwd !== undefined && { cwd }) })
      return { app: AppKeySchema.parse(id), host: "kept.localhost", port: 4000 + reads.length, ports: 10, dataDir: join(folder, "data") }
    },
    resumeVerdict: async () => {
      verdicts += 1
      return { kind: "resumable", record: "same" }
    },
  })
  const connection = () => owner.snapshot(id)?.session.connection
  const asleep = async () => {
    assert.equal(owner.hibernateIfIdle(id), true)
    await until("it to hibernate", () => connection() === "hibernated")
  }
  const awake = async () => {
    assert.equal(owner.expect(id), "waking")
    await until("it to wake", () => connection() === "connected")
  }
  try {
    await seeded(owner, folder, id)
    assert.equal(reads.length, 1, "the launch reads the Thread's values")
    const launched = starts[0]!.environment
    assert.equal(launched?.port, 4001)

    // Closed 30 s into its idle window, as the pool's limit closes one: the wake starts with the launch's values.
    now += 30_000
    await asleep()
    now += 30_000
    await awake()
    assert.equal(reads.length, 1, "a wake inside the idle window reads nothing again")
    assert.equal(starts.length, 2)
    assert.equal(starts[1]!.resume, id, "it resumes the same native session")
    assert.equal(starts[1]!.environment, launched, "with the very values its launch read")
    assert.equal(verdicts, 1, "the resume verdict is still asked: another host may have taken the session meanwhile")
    assert.equal(grants.length, 2, "and its tools are granted again: hibernation revoked the launch's")

    // Woken again inside the next window, it still starts with them: a process never closed would have them too.
    now += 60_000
    await asleep()
    now += 8 * 60_000
    await awake()
    assert.equal(reads.length, 1)
    assert.equal(starts[2]!.environment, launched)

    // Past the window the old process would have ended, and its successor reads again.
    now += 1_000
    await asleep()
    now += idleMs
    await awake()
    assert.equal(reads.length, 2, "a wake past the idle window reads the Thread's values again")
    assert.equal(starts[3]!.environment?.port, 4002)
    assert.equal(verdicts, 3)

    // A new title is something the values are read for: the next wake reads, whenever it comes.
    now += 1_000
    const session = owner.snapshot(id)!.session
    owner.observe({ type: "live-session", session: { ...session, title: "Renamed" } })
    assert.equal(owner.snapshot(id)?.session.title, "Renamed")
    await asleep()
    now += 1_000
    await awake()
    assert.equal(reads.length, 3, "a changed title reads again")
    assert.deepEqual(reads[2], { title: "Renamed", cwd: folder })
    console.log(`kept: ${starts.length} starts read the Thread's values ${reads.length} times; the resume verdict ${verdicts} times and the tools ${grants.length} times, at every wake`)
  } finally {
    await owner.stop()
  }
}

// ── A harness that declares its own idle window rests warm that long, and no longer; prewarm keeps one warm while the
// person types, and the first key after it slept wakes it. A harness that declares none keeps the host's window.
async function harnessIdleWindow(): Promise<void> {
  const folder = mkdtempSync(join(root, "window-"))
  const closed: string[] = []
  const starts: { id: string; resume?: string; environment?: ThreadEnvironment }[] = []
  let owner: LiveConversations
  const lasting = restingDriver(() => owner, folder, closed, starts)
  const brief: ProviderLiveDriver = {
    ...lasting,
    provider: "brief-provider",
    idleWindow: { ms: 400, evidence: "Injected driver fixture" },
    start: async (cwd, options) => ({ ...(await lasting.start(cwd, options)), harness: "brief-provider" }),
  }
  owner = new LiveConversations({
    appPath: folder, root: join(folder, "journals"), driver: (provider) => (provider === "brief-provider" ? brief : lasting), history: async () => null, emit: () => {},
    providerWarmLimit: 8,
    resumeVerdict: async () => ({ kind: "resumable", record: "same" }),
  })
  const connection = (id: string) => owner.snapshot(id)?.session.connection
  const seed = async (provider: string, id: string) => {
    await owner.start(provider, folder, { conversationId: id, title: "A thread" })
    const request = randomUUID()
    owner.submit(id, request, "seed")
    await until("a seed turn", () => owner.snapshot(id)?.requests.some((asked) => asked.id === request && asked.status === "completed") === true)
  }
  const short = randomUUID()
  const long = randomUUID()
  try {
    await seed("test-provider", long)
    await seed("brief-provider", short)
    const residency = owner.residency()
    assert.equal(residency.idleMs, 10 * 60_000, "the host's window is still ten minutes")
    assert.deepEqual(residency.idleWindows, { "brief-provider": 400 }, "Diagnostics names the harness resting for a window of its own")
    // Typing for three windows: each signal restarts the window, as the composer's do every half minute.
    const typingUntil = Date.now() + 1_200
    while (Date.now() < typingUntil) {
      assert.equal(owner.prewarm(short), "kept-warm")
      await pause(150)
      assert.equal(connection(short), "connected", "a provider the person is writing to doesn't hibernate under the draft")
    }
    await until("the brief harness's provider to hibernate on its own window", () => connection(short) === "hibernated", 5_000)
    assert.deepEqual(closed, [short])
    assert.equal(connection(long), "connected", "the other harness keeps the host's window")
    // The first key after it slept wakes it, so its reopen overlaps the typing.
    assert.equal(owner.prewarm(short), "waking")
    await until("it to wake", () => connection(short) === "connected")
    assert.equal(starts.at(-1)?.resume, short, "it resumes its own native session")
    console.log("idle window: a harness's own window hibernates its provider after it, prewarm holds it while typing and wakes it after, another harness keeps ten minutes")
  } finally {
    await owner.stop()
  }
}

// ── A process its account stops working in (`renewBy`, Antigravity on Agent Platform): at rest, it's let go at its time
// rather than its window's end, and one whose turn ends past it at once; the next message wakes it in a new process.
async function processRenewal(): Promise<void> {
  const folder = mkdtempSync(join(root, "renewal-"))
  const closed: string[] = []
  const starts: { id: string; resume?: string; environment?: ThreadEnvironment }[] = []
  let owner: LiveConversations
  const lasting = restingDriver(() => owner, folder, closed, starts)
  let renewAt = Date.now() + 60 * 60_000
  const renewing: ProviderLiveDriver = {
    ...lasting,
    provider: "renewing-provider",
    renewBy: () => renewAt,
    start: async (cwd, options) => ({ ...(await lasting.start(cwd, options)), harness: "renewing-provider" }),
  }
  owner = new LiveConversations({
    appPath: folder, root: join(folder, "journals"), driver: (provider) => (provider === "renewing-provider" ? renewing : lasting), history: async () => null, emit: () => {},
    providerWarmLimit: 8,
    resumeVerdict: async () => ({ kind: "resumable", record: "same" }),
  })
  const connection = (id: string) => owner.snapshot(id)?.session.connection
  const turn = async (provider: string, id: string, start = true) => {
    if (start) await owner.start(provider, folder, { conversationId: id, title: "A thread" })
    const request = randomUUID()
    owner.submit(id, request, "a turn")
    await until("a turn", () => owner.snapshot(id)?.requests.some((asked) => asked.id === request && asked.status === "completed") === true)
  }
  const renewed = randomUUID()
  const other = randomUUID()
  try {
    await turn("test-provider", other)
    renewAt = Date.now() + 400
    await turn("renewing-provider", renewed)
    assert.equal(connection(renewed), "connected", "warm until its time")
    await until("the process to be let go at its time, its ten-minute window far off", () => connection(renewed) === "hibernated", 5_000)
    assert.deepEqual(closed, [renewed])
    assert.equal(connection(other), "connected", "a harness that runs on keeps its window")
    // Its next message wakes it in a new process; a turn that ends past its time lets it go at once.
    renewAt = Date.now() - 1
    await turn("renewing-provider", renewed, false)
    assert.equal(starts.at(-1)?.resume, renewed, "it woke on its own native session")
    await until("a process past its time to be let go as its turn ends", () => connection(renewed) === "hibernated", 2_000)
    assert.deepEqual(closed, [renewed, renewed])
    console.log("process renewal: a process its account stops working in is let go between turns at its time, and the next message wakes a new one")
  } finally {
    await owner.stop()
  }
}

// ── A held credential read kept standing while a conversation is warm, by a check that never reads the secret again.
async function heldReadsStayFresh(): Promise<void> {
  let now = 1_000
  const revisions = new CredentialRevisions(CREDENTIAL_HOLD_MS, () => now)
  let reads = 0
  let checks = 0
  let stored = "signed-in"
  let stands: () => Promise<boolean> = async () => true
  const read = async () => {
    reads += 1
    return stored
  }
  const readAts: number[] = []
  const ask = () => revisions.holder("claude")("keychain", read, (_value, readAt) => {
    checks += 1
    readAts.push(readAt)
    return stands()
  })
  const warm = new Set(["claude"])
  assert.equal(await ask(), "signed-in")
  assert.equal(reads, 1)
  now += CREDENTIAL_REFRESH_MS
  assert.equal(revisions.refresh(new Set(["devin"])), 0, "another harness's warm conversation checks nothing of this one's")
  assert.equal(revisions.refresh(warm), 1)
  await pause(0)
  assert.deepEqual([reads, checks, readAts[0]], [1, 1, 1_000], "the store is asked whether it still stands as read; the secret isn't read again")
  now += CREDENTIAL_REFRESH_MS
  assert.equal(await ask(), "signed-in")
  assert.equal(reads, 1, "five seconds after the read, a send finds it standing from the check and reads nothing")

  // What a send takes is never older than the hold: with no check since, the ask reads for itself.
  now += CREDENTIAL_HOLD_MS
  assert.equal(await ask(), "signed-in")
  assert.equal(reads, 2)

  // The store changed outside Mako: the check says so, the read is left to age out, and nothing checks it again.
  stored = "signed-out"
  stands = async () => false
  now += CREDENTIAL_REFRESH_MS
  assert.equal(revisions.refresh(warm), 1)
  await pause(0)
  assert.equal(revisions.refresh(warm), 0, "a read its store no longer vouches for isn't checked again")
  assert.equal(await ask(), "signed-in", "inside the hold the read still answers, as it would have with no check at all")
  now += CREDENTIAL_HOLD_MS
  assert.equal(await ask(), "signed-out", "and past it the send reads the change for itself")
  assert.equal(reads, 3)

  // A check that fails (a locked keychain, a `security` that won't run) is never begun again: no loop of asking.
  stands = async () => { throw new Error("security failed") }
  now += CREDENTIAL_REFRESH_MS
  const before = checks
  assert.equal(revisions.refresh(warm), 1)
  await pause(0)
  for (let tick = 0; tick < 5; tick++) {
    now += CREDENTIAL_REFRESH_MS
    assert.equal(revisions.refresh(warm), 0)
  }
  await pause(0)
  assert.equal(checks, before + 1, "one failed check, and none after it")
  assert.equal(await ask(), "signed-out")
  assert.equal(reads, 4, "the next send reads for itself, as every send did")

  // A check that hasn't answered (one waiting on the person) has no second begun beside it.
  let answer = (_current: boolean) => {}
  stands = () => new Promise<boolean>((resolve) => { answer = resolve })
  now += CREDENTIAL_HOLD_MS
  assert.equal(await ask(), "signed-out")
  const hanging = checks
  for (let tick = 0; tick < 4; tick++) {
    now += CREDENTIAL_REFRESH_MS
    assert.equal(revisions.refresh(warm), 1, "it still counts as being checked")
    await pause(0)
  }
  assert.equal(checks, hanging + 1, "four ticks, one check")
  answer(true)
  await pause(0)

  // A check that spans an account change made in Mako vouches for nothing.
  stands = () => new Promise<boolean>((resolve) => { answer = resolve })
  now += CREDENTIAL_HOLD_MS
  assert.equal(await ask(), "signed-out")
  now += CREDENTIAL_REFRESH_MS
  revisions.refresh(warm)
  await pause(0)
  revisions.forget("claude")
  stored = "another account"
  answer(true)
  await pause(0)
  assert.equal(await ask(), "another account", "a read from before the change never answers an ask after it")

  // Left unasked past the bound, nothing is checked for it.
  stands = async () => true
  const settled = checks
  now += CREDENTIAL_REFRESH_FOR_MS
  assert.equal(revisions.refresh(warm), 0, "a sign-in nothing has asked about for two minutes isn't checked")
  await pause(0)
  assert.equal(checks, settled)

  // A read whose adapter can't say whether its store stands is never checked, and only ages.
  assert.equal(await revisions.holder("codex")("plain", async () => "x"), "x")
  assert.equal(revisions.refresh(new Set(["codex"])), 0)

  // The Keychain's own answer, on a Mac, for an item that isn't there: attributes alone, and nothing of anyone's.
  if (process.platform === "darwin") {
    const absent = `mako-warm-wakes-absent-${randomUUID()}`
    assert.equal(await keychainUnchangedSince(absent, "nobody", false, Date.now()), true, "an item read as missing still stands while it's missing")
    assert.equal(await keychainUnchangedSince(absent, "nobody", true, Date.now()), false, "one read as there doesn't once it's gone")
  }

  // The job: on while a provider rests warm and something is held for its harness, off otherwise.
  const fake = fakeJobs()
  const asked: string[][] = []
  let held = 1
  let harnesses = new Set(["claude"])
  const wired = keepAccountsFresh({ jobs: fake, accounts: { refreshCredentials: (providers) => { asked.push([...providers]); return held } }, live: () => ({ warmHarnesses: () => harnesses }) })
  const job = fake.jobs[0]!
  const demand = fake.demands[0]!
  assert.deepEqual([job.name, job.everyMs, job.firstAfterMs], [ACCOUNT_WATCH_JOB, CREDENTIAL_REFRESH_MS, 0])
  assert.ok(CREDENTIAL_REFRESH_MS * 1.1 + 200 < CREDENTIAL_HOLD_MS, "a check lands inside the hold, the job's drift and the check's own time counted")
  assert.equal(demand.on, false, "with nothing warm the job holds no timer")
  wired.cameToRest()
  assert.equal(demand.on, true)
  await job.run()
  assert.deepEqual(asked, [["claude"]])
  assert.equal(demand.on, true)
  held = 0
  await job.run()
  assert.equal(demand.on, false, "a harness that holds no read is asked once and left alone")
  wired.cameToRest()
  held = 1
  harnesses = new Set()
  await job.run()
  assert.equal(demand.on, false, "and nothing is read once no provider is warm")
  assert.equal(asked.length, 2)
  console.log("accounts: a warm conversation's held read stands while its store vouches for it, by a check that never reads the secret; a failed or hanging check isn't repeated")
}

// ── A draft begun in a warm conversation has its account check begun, so a send soon after finds the read done.
async function prewarmBeginsTheAccountCheck(): Promise<void> {
  const folder = mkdtempSync(join(root, "ahead-"))
  const ahead: string[] = []
  let owner: LiveConversations
  const driver: AdmittedLiveDriver = { ...restingDriver(() => owner, folder, [], []), admitAhead: (id) => { ahead.push(id) } }
  owner = new LiveConversations({
    appPath: folder, root: join(folder, "journals"), driver: () => driver, history: async () => null, emit: () => {},
    providerIdleMs: 60 * 60_000, providerWarmLimit: 8,
    resumeVerdict: async () => ({ kind: "resumable", record: "same" }),
  })
  const id = randomUUID()
  try {
    await seeded(owner, folder, id)
    const sends = ahead.length
    assert.equal(owner.prewarm(id), "kept-warm")
    assert.deepEqual(ahead.slice(sends), [id], "typing into a warm conversation begins its account check, once a signal")
    assert.equal(owner.expect(id), "kept-warm")
    assert.equal(ahead.length, sends + 2, "as does an agent's message on its way to one")
    assert.equal(owner.snapshot(id)?.requests.length, 1, "and neither sends anything")
    assert.equal(owner.hibernateIfIdle(id), false, "typing guards the draft through the idle window")
    await owner.moves.pauseConversations([id])
    const asleep = ahead.length
    assert.equal(owner.prewarm(id), "waking")
    await until("it to wake", () => owner.snapshot(id)?.session.connection === "connected")
    assert.equal(ahead.length, asleep, "a sleeping one is woken instead: its launch reads the account itself")
    console.log("ahead: a prewarm of a warm conversation begins its account check; a wake leaves that to the launch")
  } finally {
    await owner.stop()
  }
}

// ── What `expect` leaves alone: a digest that's paused or held past its window, and one it knows nothing of.
async function expectRefusesWhatWontGo(): Promise<void> {
  const folder = mkdtempSync(join(root, "expect-"))
  const starts: { id: string; resume?: string }[] = []
  let owner: LiveConversations
  const driver = restingDriver(() => owner, folder, [], starts)
  owner = new LiveConversations({
    appPath: folder, root: join(folder, "journals"), driver: () => driver, history: async () => null, emit: () => {},
    providerIdleMs: 60 * 60_000, providerWarmLimit: 8,
    resumeVerdict: async () => ({ kind: "resumable", record: "same" }),
  })
  const sleeping = async () => {
    const id = randomUUID()
    await seeded(owner, folder, id)
    assert.equal(owner.hibernateIfIdle(id), true)
    await until("it to hibernate", () => owner.snapshot(id)?.session.connection === "hibernated")
    return id
  }
  const digest = { notices: [] }
  try {
    const paused = await sleeping()
    const first = randomUUID()
    owner.submit(paused, first, "news", [], undefined, undefined, undefined, undefined, { digest, pause: "stop" })
    assert.equal(owner.expect(paused, first), "unchanged", "a digest paused for a stopped Fin wakes nothing")

    const later = await sleeping()
    const second = randomUUID()
    owner.submit(later, second, "news", [], undefined, undefined, undefined, undefined, { digest, wake: { at: Date.now() + 60_000, after: DIGEST_WAITS } })
    assert.equal(owner.expect(later, second), "unchanged", "a digest held past its burst's window wakes nothing")
    assert.equal(owner.expect(later, randomUUID()), "unchanged", "nor does a request the conversation never took")

    const scheduled = await sleeping()
    const third = randomUUID()
    owner.submit(scheduled, third, "at three", [], undefined, undefined, undefined, undefined, { wake: { at: Date.now() + 60_000, after: randomUUID() } })
    assert.equal(owner.expect(scheduled, third), "unchanged", "a message the person scheduled isn't a digest's window")

    const archived = await sleeping()
    owner.setArchived(archived, true)
    assert.equal(owner.expect(archived), "unchanged", "an archived conversation is never woken, as prewarm refuses it")

    assert.equal(owner.expect(randomUUID()), "unchanged", "an unknown conversation is left alone")
    await pause(50)
    assert.equal(starts.filter((start) => start.resume).length, 0, "none of them started a process")

    const windowed = await sleeping()
    const fourth = randomUUID()
    owner.submit(windowed, fourth, "news", [], undefined, undefined, undefined, undefined, { digest, wake: { at: Date.now() + WAKE_COALESCE_MS, after: DIGEST_WAITS } })
    assert.equal(owner.expect(windowed, fourth), "waking", "a digest inside its window wakes its conversation now")
    await until("it to wake", () => owner.snapshot(windowed)?.session.connection === "connected")
    assert.equal(owner.snapshot(windowed)?.requests.find((asked) => asked.id === fourth)?.status, "held", "and sends nothing before its time")
    assert.equal(owner.expect(windowed, fourth), "kept-warm", "once warm, the same word only restarts its idle window")

    // The minute's budget: an Apex that took six digests in the last minute holds the seventh past its window, so
    // nothing wakes for it early. One that took five still wakes.
    const took = async (count: number) => {
      const id = randomUUID()
      await seeded(owner, folder, id)
      for (let sent = 0; sent < count; sent++) {
        const request = randomUUID()
        owner.submit(id, request, `news ${sent}`, [], undefined, undefined, undefined, undefined, { digest })
        await until("a digest's turn", () => owner.snapshot(id)?.requests.some((asked) => asked.id === request && asked.status === "completed") === true)
      }
      assert.equal(owner.snapshot(id)!.requests.filter((asked) => asked.digest?.sentAt !== undefined).length, count, "each digest is stamped as it's sent")
      await until("it to come to rest", () => owner.hibernateIfIdle(id) || owner.snapshot(id)?.session.connection === "hibernated")
      await until("it to hibernate", () => owner.snapshot(id)?.session.connection === "hibernated")
      const next = randomUUID()
      owner.submit(id, next, "more news", [], undefined, undefined, undefined, undefined, { digest, wake: { at: Date.now() + WAKE_COALESCE_MS, after: DIGEST_WAITS } })
      return owner.expect(id, next)
    }
    const resumed = () => starts.filter((start) => start.resume).length
    const beforeBudget = resumed()
    assert.equal(await took(WAKES_PER_MINUTE), "unchanged", "over the minute's budget, a digest wakes nothing early")
    await pause(50)
    assert.equal(resumed(), beforeBudget, "and no process started for it")
    assert.equal(await took(WAKES_PER_MINUTE - 1), "waking", "one under the budget wakes its conversation")
    console.log("expect: wakes for a digest in its window; none for one paused, held for later, scheduled, archived, unknown or over the minute's budget")
  } finally {
    await owner.stop()
  }
}

/** Why a conversation's provider stays up, as Diagnostics reads it. */
function holdOf(w: AgentsWorld, conversation: string): string | undefined {
  return w.live.residency().entries.find((entry) => entry.conversationId === conversation)?.hold
}

function entryOf(w: AgentsWorld, conversation: string): { state: string; hold?: string } | undefined {
  const entry = w.live.residency().entries.find((each) => each.conversationId === conversation)
  return entry && { state: entry.state, ...(entry.hold && { hold: entry.hold }) }
}

/** A world whose Apex has one Fin at rest, and a record of each `expect` and `submit` the engine makes, in order. */
async function family(options: { providerIdleMs?: number } = {}) {
  const gate = { open: () => {} }
  const script: Script = async (turn) => {
    if (turn.text.includes("Take your time")) await new Promise<void>((resolve) => { gate.open = resolve })
    return turn.text.includes("You're fin:") ? "Labels finished." : "ok"
  }
  const w = new AgentsWorld({ root: mkdtempSync(join(root, "world-")), script, ...(options.providerIdleMs !== undefined && { providerIdleMs: options.providerIdleMs }) })
  const apex = await w.apex("claude", "full")
  const started = await w.agents.start(apex.caller, { brief: { objective: "Label everything" }, name: "labels", harness: "claude", cwd: w.root, clientKey: "labels" })
  assert.ok(!("refused" in started), JSON.stringify(started))
  await until("its first turn", () => w.prompts.some((prompt) => prompt.text.includes("You're fin:")))
  await w.settle(40, 20_000)
  const fin = w.store.thread(ThreadIdSchema.parse(started.child!))!.sessions.flatMap((session) => w.store.conversationsOf(session))[0]!
  const calls: { what: "expect" | "submit"; conversation: string; request?: string; said?: string; at: number }[] = []
  const expect = w.live.expect.bind(w.live)
  const submit = w.live.submit.bind(w.live)
  w.live.expect = (id, request) => {
    const said = expect(id, request)
    calls.push({ what: "expect", conversation: id, ...(request !== undefined && { request }), said, at: Date.now() })
    return said
  }
  w.live.submit = (...args) => {
    calls.push({ what: "submit", conversation: args[0], request: args[1], at: Date.now() })
    return submit(...args)
  }
  const connection = (conversation: string) => w.live.snapshot(conversation)?.session.connection
  const sleep = async (conversation: string) => {
    await until("it to come to rest", () => w.live.hibernateIfIdle(conversation) || connection(conversation) === "hibernated")
    await until("it to hibernate", () => connection(conversation) === "hibernated")
  }
  const resumes = (conversation: string) => w.starts.filter((start) => start.conversation === conversation && start.resume).length
  return { w, apex, fin, calls, connection, sleep, resumes, gate }
}

// ── `agents_send` to a sleeping Fin starts its wake before the message is admitted; a refused one wakes nothing.
async function sendWakesASleepingFin(): Promise<void> {
  const f = await family()
  const { w } = f
  await f.sleep(f.fin)
  const sent = await w.agents.send(f.apex.caller, { to: "labels", text: "One more label", clientKey: randomUUID(), reply: "none" })
  assert.ok(!("refused" in sent), JSON.stringify(sent))
  const mine = f.calls.filter((call) => call.conversation === f.fin)
  assert.deepEqual(mine.map((call) => call.what), ["expect", "submit"], "the wake starts before the message is admitted")
  assert.equal(mine[0]!.said, "waking")
  // The wake is the message's own way in, never work ahead of it: the send answers as a turn starting, as it did
  // before any early wake, and the message is the first thing the woken Fin hears.
  assert.equal(sent.delivery, "turn", `a message to a Fin at rest starts its turn: ${sent.hears}`)
  assert.doesNotMatch(sent.hears, /current turn ends|hasn't started/)
  await until("the Fin to take it", () => w.prompts.some((prompt) => prompt.conversation === f.fin && prompt.text.includes("One more label")))
  assert.equal(f.resumes(f.fin), 1, "the early wake and the message share one launch")
  const since = w.prompts.filter((prompt) => prompt.conversation === f.fin).slice(1)
  assert.ok(since[0]!.text.includes("One more label"), "and the message goes first to the woken Fin")
  await w.settle()

  // Archived, the Fin's message is refused: nothing wakes for it.
  await f.sleep(f.fin)
  f.calls.length = 0
  w.archived.add(f.fin)
  const refused = await w.agents.send(f.apex.caller, { to: "labels", text: "And another", clientKey: randomUUID() })
  assert.ok("refused" in refused, "an archived Fin takes no message")
  await pause(50)
  assert.deepEqual(f.calls.filter((call) => call.conversation === f.fin), [], "a refused message neither expects nor submits")
  assert.equal(f.connection(f.fin), "hibernated")
  assert.equal(f.resumes(f.fin), 1, "and starts no process")
  w.archived.delete(f.fin)

  // At work, the Fin has a provider running: a message queued behind its turn expects nothing.
  const busy = await w.agents.send(f.apex.caller, { to: "labels", text: "Take your time", clientKey: randomUUID(), reply: "none" })
  assert.ok(!("refused" in busy), JSON.stringify(busy))
  await until("the Fin to be at work", () => w.prompts.some((prompt) => prompt.conversation === f.fin && prompt.text.includes("Take your time")))
  assert.equal(holdOf(w, f.apex.conversation), "idle", "a working Fin doesn't hold its Apex: it rests warm")
  assert.equal(holdOf(w, f.fin), "turn", "the Fin itself is active for its turn")
  f.calls.length = 0
  const behind = await w.agents.send(f.apex.caller, { to: "labels", text: "Then this", clientKey: randomUUID(), reply: "none" })
  assert.ok(!("refused" in behind), JSON.stringify(behind))
  assert.deepEqual(f.calls.filter((call) => call.conversation === f.fin).map((call) => call.what), ["submit"], "a Fin at work is sent to, not woken")
  f.gate.open()
  await until("the Fin to take what waited", () => w.prompts.some((prompt) => prompt.conversation === f.fin && prompt.text.includes("Then this")))
  await w.settle()
  console.log("send: a sleeping Fin wakes before its message is admitted, on one resume; an archived or working one isn't woken")
  await w.close()
}

// ── A Stop that crosses an `agents_send` after its early wake began: the message is held as the Stop decides, the wake
// sends nothing, and the provider it started retires on its idle window.
async function stopCrossesAnEarlyWake(): Promise<void> {
  const idleMs = 400
  const f = await family({ providerIdleMs: idleMs })
  const { w } = f
  await f.sleep(f.fin)
  f.calls.length = 0
  const before = w.prompts.length
  // The send runs to its first wait, which is past the early wake; the Stop then reaches it before it is admitted.
  const sending = w.agents.send(f.apex.caller, { to: "labels", text: "One last label", clientKey: randomUUID(), reply: "none" })
  const woke = f.calls.filter((call) => call.conversation === f.fin)
  assert.deepEqual(woke.map((call) => [call.what, call.said]), [["expect", "waking"]], "the early wake began before the Stop arrived")
  const stopping = w.agents.stop(f.apex.caller, { child: "labels", reason: "pausing" })
  const [sent, stopped] = await Promise.all([sending, stopping])
  assert.ok(!("refused" in stopped), JSON.stringify(stopped))
  assert.ok(!("refused" in sent), JSON.stringify(sent))
  assert.equal(sent.delivery, "queued")
  assert.match(sent.hears, /was stopped as this reached it: it waits, held/)
  const held = w.live.snapshot(f.fin)!.requests.find((request) => request.text.includes("One last label"))!
  assert.deepEqual([held.status, held.pause], ["held", "stop"], "the message waits under the Stop, as any message does")
  await until("the early wake to end", () => f.connection(f.fin) === "connected" || f.resumes(f.fin) === 1 && f.connection(f.fin) === "hibernated")
  assert.equal(f.resumes(f.fin), 1, "the wake that had begun ran once")
  await until("the woken provider to retire on its idle window", () => f.connection(f.fin) === "hibernated", idleMs * 20)
  assert.equal(w.prompts.slice(before).filter((prompt) => prompt.conversation === f.fin).length, 0, "nothing was sent to the stopped Fin: the wake sends nothing and the Stop holds the message")
  assert.equal(w.live.snapshot(f.fin)!.requests.find((request) => request.id === held.id)?.status, "held")
  assert.equal(f.resumes(f.fin), 1, "and nothing woke it again")
  console.log("stop: a Stop crossing a send after its early wake holds the message; the woken provider sent nothing and retired on its idle window")
  await w.close()
}

// ── A lone report wakes a sleeping Apex and goes at once; the next, within its window after that one went, is held
// for the rest of the window and wakes the Apex through it, going when the window ends.
async function digestWakesASleepingApex(): Promise<void> {
  const f = await family()
  const { w } = f
  const apex = f.apex.conversation
  const digestsSince = (before: number) => w.prompts.slice(before).filter((prompt) => prompt.conversation === apex)
  await f.sleep(apex)
  // Past the window after the digest its Fin's first turn sent, so the next report is a lone one.
  await pause(WAKE_COALESCE_MS + 100)
  f.calls.length = 0
  let before = w.prompts.length
  // The Fin works again and reports: its Apex, idle and asleep, is owed a digest, and hears it at once.
  const sent = await w.agents.send(f.apex.caller, { to: "labels", text: "Label the rest", clientKey: randomUUID() })
  assert.ok(!("refused" in sent), JSON.stringify(sent))
  await until("the first digest to go", () => digestsSince(before).length > 0)
  const lone = f.calls.find((call) => call.what === "submit" && call.conversation === apex)!
  const first = digestsSince(before)[0]!
  assert.ok(!f.calls.some((call) => call.what === "expect" && call.conversation === apex), "a lone report is held for no window to wake through")
  assert.ok(first.at - lone.at < 1_000, `a lone report goes at once (${first.at - lone.at} ms)`)
  assert.equal(f.resumes(apex), 1, "its own submit woke the Apex")
  // Right after it, asleep again: the next report is held until the window after the first went, and wakes it through it.
  await w.settle(40, 20_000)
  await f.sleep(apex)
  f.calls.length = 0
  before = w.prompts.length
  const again = await w.agents.send(f.apex.caller, { to: "labels", text: "Label the rest again", clientKey: randomUUID() })
  assert.ok(!("refused" in again), JSON.stringify(again))
  await until("the digest to be queued", () => f.calls.some((call) => call.what === "submit" && call.conversation === apex))
  const expected = f.calls.find((call) => call.what === "expect" && call.conversation === apex)
  const admitted = f.calls.find((call) => call.what === "submit" && call.conversation === apex)!
  assert.ok(expected, `the next digest, ${admitted.at - first.at} ms after the first went, is held for its window and wakes the Apex through it`)
  assert.equal(expected.request, admitted.request, "the wake is for the digest just queued")
  assert.ok(f.calls.indexOf(admitted) < f.calls.indexOf(expected), "and starts once the queue has taken it")
  assert.equal(expected.said, "waking")
  await until("the Apex to wake", () => f.connection(apex) === "connected")
  const wokeAt = Date.now()
  await until("the digest to go", () => digestsSince(before).length > 0)
  const digest = digestsSince(before)[0]!
  assert.ok(digest.at - first.at >= WAKE_COALESCE_MS - 100, `the digest waits out its window after the last one went (${digest.at - first.at} ms)`)
  assert.ok(wokeAt <= digest.at, `the provider was up ${digest.at - wokeAt} ms before the digest went`)
  assert.equal(f.resumes(apex), 2, "one resume serves the early wake and the digest")
  await w.settle()
  console.log(`digest: a lone report went ${first.at - lone.at} ms after it was queued; the next waited ${digest.at - first.at} ms after it, its Apex up ${digest.at - wokeAt} ms before it went`)
  await w.close()
}

// ── An Apex whose Fin works rests as any idle provider does: it hibernates on its idle window while the Fin works (a
// lead's CLI was once held up for hours this way), a window that starts showing it wakes it ahead, and the Fin's result
// finds it up. A window on an Apex with no Fin at work starts nothing.
async function apexRestsWhileItsFinWorks(): Promise<void> {
  const idleMs = 300
  const f = await family({ providerIdleMs: idleMs })
  const { w } = f
  const apex = f.apex.conversation
  try {
    const busy = await w.agents.send(f.apex.caller, { to: "labels", text: "Take your time", clientKey: randomUUID() })
    assert.ok(!("refused" in busy), JSON.stringify(busy))
    await until("the Fin to be at work", () => w.prompts.some((prompt) => prompt.conversation === f.fin && prompt.text.includes("Take your time")))
    await until("the Apex to hibernate on its idle window", () => f.connection(apex) === "hibernated", idleMs * 30)
    assert.equal(entryOf(w, f.fin)?.state, "active", "while its Fin still works")
    assert.equal(entryOf(w, apex)?.state, "hibernated")

    // The person comes back to the Apex: it wakes as the window shows it, before anything is sent.
    const resumed = f.resumes(apex)
    const back = Date.now()
    w.agents.threadWatched("desk", apex, true)
    await until("the Apex to wake", () => f.connection(apex) === "connected")
    const wokeMs = Date.now() - back
    assert.equal(f.resumes(apex), resumed + 1, "one resume")
    assert.deepEqual(entryOf(w, apex), { state: "protected", hold: "watched" }, "and it's held while watched")

    // The Fin finishes: its result goes at once to the watched Apex, which is up already.
    const before = w.prompts.length
    f.gate.open()
    await until("the result to reach the Apex", () => w.prompts.slice(before).some((prompt) => prompt.conversation === apex))
    assert.equal(f.resumes(apex), resumed + 1, "the result found it up: no second wake")
    await w.settle()

    // Nobody watching, no Fin at work: it hibernates, and a window on it then starts nothing.
    w.agents.threadWatched("desk", apex, false)
    await until("the Apex to hibernate again", () => f.connection(apex) === "hibernated", idleMs * 30)
    w.agents.threadWatched("desk", apex, true)
    await pause(100)
    assert.equal(f.connection(apex), "hibernated", "a viewer of an Apex with no Fin at work starts no provider")
    assert.equal(f.resumes(apex), resumed + 1)
    console.log(`fins at work: an Apex rests and hibernates while its Fin works; a window showing it woke it in ${wokeMs} ms, before its Fin's result, which found it up`)
  } finally {
    await w.close()
  }
}

async function readersAndQuestions(): Promise<void> {
  const { w, apex, fin } = await family()
  const id = apex.conversation
  try {
    assert.equal(w.live.session(id)?.connection, "connected")
    const warm = w.live.warmProviders()
    assert.ok(warm >= 1)
    assert.equal(holdOf(w, id), "idle", "a resting Apex is warm")
    w.agents.threadWatched("desk", id, true)
    w.agents.threadWatched("phone", id, true)
    assert.equal(w.live.warmProviders(), warm - 1)
    assert.deepEqual(entryOf(w, id), { state: "protected", hold: "watched" }, "a watched one is held, and says so")
    w.agents.threadWatched("desk", id, false)
    assert.equal(w.live.hibernateIfIdle(id), false)
    w.agents.threadWatched("phone", id, false)
    assert.equal(w.live.warmProviders(), warm)
    const question = await w.agents.report(w.caller(fin), { status: "done", summary: "The review needs a decision.", question: "Use the change?", clientKey: "retained" })
    assert.ok(!("refused" in question))
    await w.settle()
    assert.equal(w.live.session(id)?.status, "ready")
    // The Apex answers in a turn, and a turn starts on a message, which wakes it: the open question holds nothing.
    assert.equal(holdOf(w, id), "idle", "an ended Fin's unanswered question leaves its Apex at rest")
    assert.equal(w.live.hibernateIfIdle(id), true)
    console.log("attention: the last viewer leaving restores eligibility; an ended Fin's unanswered question leaves its Apex free to hibernate")
  } finally {
    await w.close()
  }
}

// Race each source of activity against the actual checkpoint and provider cleanup, with no network or paid launches.
async function idleRaces(): Promise<void> {
  const folder = mkdtempSync(join(root, "attention-"))
  const id = randomUUID()
  const closed: string[] = []
  const starts: { id: string; resume?: string }[] = []
  const link = await createFakeGateway().connectRuntime()
  const direct = new DirectWatchers<string>("d-" + randomUUID(), () => {}, () => 1)
  const publisher = new SessionPublisher({ rows: () => [], watchChanged: key => live.idleChanged(key) })
  publisher.linked({ link, served: { version: 28, live: () => true, sessions: () => true, ephemeral: () => true } })
  publisher.direct(direct)
  let busy = false
  let limit = 2
  let reads = 0
  let checkpoint: Promise<string | undefined> | undefined
  let onFlush: (() => void) | undefined
  let turns = 0
  const driver = restingDriver(() => live, folder, closed, starts)
  const prompt = driver.prompt
  driver.prompt = (...args) => { turns++; return prompt(...args) }
  const live = new LiveConversations({
    appPath: folder, root: join(folder, "journals"), driver: () => driver, history: async () => null, emit: () => onFlush?.(),
    watchedElsewhere: key => publisher.watching(key),
    workspaceBusy: () => busy, warmLimit: () => limit,
    checkpoint: async () => { reads++; return checkpoint ?? "current" },
    resumeVerdict: async () => ({ kind: "resumable", record: "same" }),
  })
  const race = async (during: () => void) => {
    const reading = Promise.withResolvers<string>()
    checkpoint = reading.promise
    const before = reads
    assert.equal(live.hibernateIfIdle(id), true)
    assert.equal(reads, before + 1)
    during()
    reading.resolve("obsolete")
    checkpoint = undefined
    await new Promise<void>(resolve => setImmediate(resolve))
    assert.equal(live.snapshot(id)?.session.connection, "connected")
    assert.notEqual(live.snapshot(id)?.control?.bindings[0]?.checkpoint, "obsolete")
    assert.deepEqual(closed, [])
    assert.equal(live.warmProviders(), 0)
  }
  try {
    await seeded(live, folder, id)
    await race(() => publisher.watch(link, [id]))
    publisher.watch(link, [])
    onFlush = () => publisher.watch(link, [id])
    checkpoint = Promise.resolve("on flush")
    assert.equal(live.hibernateIfIdle(id), true)
    await new Promise<void>(resolve => setImmediate(resolve))
    onFlush = undefined
    assert.equal(publisher.watching(id), true)
    assert.deepEqual(closed, [], "the checkpoint notification itself brought a reader")
    publisher.report(undefined)
    assert.equal(live.warmProviders(), 1, "a lost link holds no stale reader")
    checkpoint = Promise.resolve(undefined)
    assert.equal(live.hibernateIfIdle(id), true)
    await new Promise<void>(resolve => setImmediate(resolve))
    assert.deepEqual(closed, [], "without a checkpoint nothing closes")
    checkpoint = undefined
    await race(() => { direct.watch(id, "peer", 0) })
    direct.unwatch(id, "peer")
    assert.equal(direct.watches(id), true, "the replay tail remains")
    assert.equal(live.warmProviders(), 1, "a replay tail alone holds no provider")
    publisher.direct(undefined)
    await race(() => { busy = true })
    busy = false
    live.workspaceSettled()
    const input = Promise.withResolvers<void>()
    let pending: Promise<void> | undefined
    await race(() => { pending = live.admitInOrder(id, input.promise, () => {}) })
    input.resolve()
    await pending
    await until("admission to settle", () => live.warmProviders() === 1)
    const observationId = randomUUID()
    await race(() => live.observe({ type: "live-permission", request: { id: "ask", observationId, sessionId: id, title: "Continue?", options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }] } }))
    live.observe({ type: "live-permission-ended", id, requestId: "ask", observationId, source: "native-resolution" })
    await race(() => { live.prewarm(id) })
    limit = 0
    live.memoryPressed()
    assert.equal(live.hibernateIfIdle(id), false)
    assert.equal(starts.length, 1)
    assert.equal(turns, 1)
    const release = performance.now()
    live.submit(id, randomUUID(), "send the draft")
    await until("the draft to finish and the idle provider to retire", () => live.session(id)?.connection === "hibernated")
    const released = performance.now()
    assert.deepEqual(closed, [id])
    const quiet = reads
    for (let i = 0; i < 100; i++) live.memoryPressed()
    assert.equal(reads, quiet, "no checkpoint reads without a candidate")
    limit = 2
    const wake = performance.now()
    live.prewarm(id)
    live.prewarm(id)
    live.submit(id, randomUUID(), "once")
    await until("the next message", () => live.snapshot(id)?.requests.at(-1)?.status === "completed")
    assert.deepEqual(starts.map(start => start.resume), [undefined, id])
    assert.equal(turns, 3, "each message reached the same native session once")
    console.log(`idle races: 6 mid-read holds, reentrant attach, missing checkpoint, draft release in ${(released - release).toFixed(2)} ms including submit, 100 empty pressure events with 0 checkpoint reads, 1 shared resume and turn in ${(performance.now() - wake).toFixed(2)} ms (fixture driver)`)
  } finally {
    publisher.close()
    direct.close()
    await live.stop()
  }
}

// ── What rests lets its process go, and what works never does, looked at again each idle window. On one Mac a CLI that
// failed out of its turn (its account signed out) was read as a turn for a day, and a draft whose window was cleared
// under a hold that ended unheard sat "composing" with no timer: each held 170 MB for nothing.
async function restingHoldsLetGo(): Promise<void> {
  const idleMs = 100
  const folder = mkdtempSync(join(root, "resting-"))
  const closed: string[] = []
  const starts: { id: string; resume?: string }[] = []
  let busy = new Set<string>()
  let live: LiveConversations
  const driver = restingDriver(() => live, folder, closed, starts)
  live = new LiveConversations({
    appPath: folder, root: join(folder, "journals"), driver: () => driver, history: async () => null, emit: () => {},
    providerIdleMs: idleMs, providerWarmLimit: 8,
    workspaceBusy: (id) => busy.has(id),
    resumeVerdict: async () => ({ kind: "resumable", record: "same" }),
  })
  const connection = (id: string) => live.snapshot(id)?.session.connection
  const session = (id: string) => live.snapshot(id)!.session
  const [failed, unheard, asked, background, running] = Array.from({ length: 5 }, () => randomUUID())
  try {
    // Each is held as its seed turn ends, inside its first window.
    // Never: an open question, background work, a turn that runs. Held through many windows and their rechecks.
    await seeded(live, folder, asked)
    const observationId = randomUUID()
    live.observe({ type: "live-permission", request: { id: "ask", observationId, sessionId: asked, title: "Run it?", options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }] } })
    await seeded(live, folder, background)
    live.observe({ type: "live-session", session: { ...session(background), backgroundTasks: 1 } })
    await seeded(live, folder, running)
    live.observe({ type: "live-session", session: { ...session(running), status: "running" } })
    // Rests: a session that failed out of its turn, and one whose hold ends without word of it.
    await seeded(live, folder, failed)
    live.observe({ type: "live-session", session: { ...session(failed), status: "failed", error: "Signed out" } })
    await seeded(live, folder, unheard)
    busy = new Set([unheard])
    assert.equal(live.prewarm(unheard), "kept-warm", "the person writes to it while its checkout is busy")
    assert.equal(live.residency().entries.find(entry => entry.conversationId === unheard)?.hold, "composing")
    busy = new Set()
    await until("the failed one and the unheard hold's to hibernate", () => connection(failed) === "hibernated" && connection(unheard) === "hibernated", idleMs * 100)
    assert.deepEqual(new Set(closed), new Set([failed, unheard]))
    assert.equal(session(failed).status, "failed", "a failed one keeps its failure to show")
    assert.equal(session(failed).error, "Signed out")
    await pause(idleMs * 8)
    for (const id of [asked, background, running]) assert.equal(connection(id), "connected", "an open question, background work and a running turn are never let go")
    const holds = Object.fromEntries(live.residency().entries.map(entry => [entry.conversationId, entry.hold]))
    assert.deepEqual([holds[asked], holds[background], holds[running]], ["waiting-on-person", "background-tasks", "turn"])
    assert.equal(closed.length, 2)

    // Each lets go once its work ends.
    live.observe({ type: "live-permission-ended", id: asked, requestId: "ask", observationId, source: "native-resolution" })
    live.observe({ type: "live-session", session: { ...session(background), backgroundTasks: 0 } })
    live.observe({ type: "live-session", session: { ...session(running), status: "ready" } })
    await until("each to hibernate once its work ended", () => [asked, background, running].every(id => connection(id) === "hibernated"), idleMs * 100)
      .catch((error: unknown) => { throw new Error(`${String(error)}: ${JSON.stringify(live.residency().entries.map(entry => [entry.state, entry.hold]))}`) })

    // The failed one's next message wakes its own native session.
    const request = randomUUID()
    live.submit(failed, request, "again")
    await until("the failed one's message", () => live.snapshot(failed)?.requests.some(asked => asked.id === request && asked.status === "completed") === true)
    assert.equal(starts.filter(start => start.id === failed).at(-1)?.resume, failed, "it resumes its own native session")
    assert.equal(session(failed).status, "ready")
    console.log("resting: a failed session and a hold that ended unheard let go within two windows; an open question, background work and a turn held through eight")
  } finally {
    await live.stop()
  }
}

async function readOnlyLedger(): Promise<void> {
  const folder = mkdtempSync(join(root, "ledger-"))
  const path = join(folder, "memory.sqlite")
  const format = { writableBy: SESSION_MEMORY_SCHEMA + 1, readableBy: SESSION_MEMORY_SCHEMA }
  const host = { pid: 500, startedAt: 5, label: "fixture" }
  const newer = new SessionMemory(path, host, { format, writer: "1.0.0" })
  newer.close()
  const memory = new SessionMemory(path, host)
  const id = randomUUID()
  const driver = restingDriver(() => live, folder, [], [])
  const live = new LiveConversations({
    appPath: folder, root: join(folder, "journals"), driver: () => driver, history: async () => null, emit: () => {}, memory,
  })
  try {
    assert.ok(memory.resumeRefusal())
    await seeded(live, folder, id)
    assert.equal(live.hibernateIfIdle(id), false, "the host cannot reclaim this native session on a read-only ledger")
  } finally {
    await live.stop()
    memory.close()
  }
}

try {
  await idleRaces()
  await readOnlyLedger()
  await restingHoldsLetGo()
  await readersAndQuestions()
  await apexRestsWhileItsFinWorks()
  ruleTable()
  await capacityReads()
  unallocatedSwapIsNotPressure()
  await threeStayWarmOnAHost()
  await watchReadsWhilePastFloor()
  await pressureShrinksThePool()
  await wakeReusesLaunchValues()
  await harnessIdleWindow()
  await processRenewal()
  await heldReadsStayFresh()
  await prewarmBeginsTheAccountCheck()
  await expectRefusesWhatWontGo()
  await sendWakesASleepingFin()
  await stopCrossesAnEarlyWake()
  await digestWakesASleepingApex()
  console.log("warm wakes: ok")
} finally {
  rmSync(root, { recursive: true, force: true })
}
