import assert from "node:assert/strict"
import { spawn, type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { syncBuiltinESMExports } from "node:module"
import os from "node:os"
import { join } from "node:path"
import { mock } from "node:test"
import { HarnessAccounts, type AccountLaunch } from "@mako/host/harnesses/accounts"
import { AccountRoot } from "@mako/host/harnesses/accounts-common"
import { CREDENTIAL_HOLD_MS, CredentialRevisions, unheld } from "@mako/host/harnesses/credential-revisions"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import { createProviderHost } from "@mako/host/harnesses/host"
import { withExecutionAdmission } from "@mako/host/harnesses/execution-admission"
import { ProviderProcessOutlivedError } from "@mako/host/harnesses/provider-process"
import type { ProviderLiveDriver, ProviderStartOptions } from "@mako/host/harnesses/live-driver"
import type { PromptDispatch } from "@mako/host/harnesses/prompt-dispatch"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import { claudeSdkOptions } from "@mako/host/harnesses/claude/sdk-options"
import { traceProviderLaunch } from "@mako/host/harnesses/provider-launch"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { LiveJournal } from "@mako/host/conversations/live-journal"
import { setTimeout as delay } from "node:timers/promises"
import { NativeStores } from "@mako/sessions/read-only-sqlite"

const nativeStores = new NativeStores(false)

const providerHost = createHarnessHost(detachedHarnessContext(nativeStores))

const startOptions = (conversationId: string): ProviderStartOptions => ({ conversationId, emit: () => {} })

const root = await mkdtemp(join(os.tmpdir(), "mako-execution-admission-"))
mock.method(os, "homedir", () => root)
syncBuiltinESMExports()
const launch = (name: string): AccountLaunch => ({ env: { FIXTURE_IDENTITY: name }, account: { name, dir: join(root, name) }, selection: { kind: "selectable", name } })
const state = (provider: string, id: string): LiveSessionState => ({ harness: provider, id, cwd: root, nativeId: "fixture-native", connection: "connected", status: "ready", modes: [], currentMode: null, configOptions: [] })
const evidence: string[] = []
const identityChecks = { principal: async () => undefined, mismatch: (principal: string, expected: string) => new Error(`signed in as ${principal}, not ${expected}`), observeUsage: () => {} }
const dispatch = (): PromptDispatch => ({ operationId: randomUUID(), attemptId: randomUUID(), report: value => evidence.push(value.kind) })
/** A real process standing for a provider's, which a close couldn't prove gone, until `exit` ends it. */
const children: ChildProcess[] = []
const fakeChild = () => {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" })
  children.push(child)
  return child
}
const exit = (child: ChildProcess) => { child.kill("SIGKILL") }
const outlived = (child: ChildProcess) => new ProviderProcessOutlivedError(child)
try {
  // Real registry/account facade and actual private selection files, in an
  // isolated home. No native service or real account is changed.
  const provider = "future-admission-fixture"
  let revision = "private-fixture-revision"
  let rotateDuringPreparation = false
  const host = createProviderHost({ userRoot: join(root, ".mako") })
  const { accounts } = host
  const removeAccount = host.accountCapabilities.register({
    provider, mode: "selectable", label: provider, loginCommand: "fixture", listAccounts: async () => [],
    accountEnv: async (name, base) => {
      if (rotateDuringPreparation) revision = "private-fixture-rotated-during-preparation"
      return { ...base, FIXTURE_IDENTITY: name ?? "default" }
    },
    selectedAccount: name => ({ name: name ?? "default", dir: join(root, name ?? "default") }),
    credentialRevision: async () => revision, accountUsage: async () => ({ status: "unavailable" }),
    captureAccount: async () => {}, removeAccount: async () => ({}),
  })
  const prototype = providerHost.liveDrivers.list()[0]!
  const identities: string[] = []
  let running = false
  let approvals = 0
  let stops = 0
  let closes = 0
  host.liveDrivers.register({
    ...prototype, provider,
    steering: { kind: "supported", lands: "step", hears: "next step", via: "fixture", steer: async () => {
      identities.push("steer")
      return { kind: "accepted" }
    } },
    start: async (_cwd, options) => {
      assert.ok(options.accountLaunch, "registry prepares the launch before reaching the adapter")
      identities.push(options.accountLaunch.env.FIXTURE_IDENTITY!)
      assert.equal(options.accountLaunch.account.name, options.accountLaunch.env.FIXTURE_IDENTITY)
      // Native transport configuration cannot mutate the retained snapshot.
      options.accountLaunch.env.FIXTURE_IDENTITY = "transport-local-change"
      options.accountLaunch.account.name = "transport-local-account"
      if (options.accountLaunch.selection.kind === "selectable") options.accountLaunch.selection.name = "transport-local-selection"
      if (options.accountLaunch.credential) options.accountLaunch.credential.revision = "transport-local-revision"
      running = true
      return state(provider, options.conversationId)
    },
    prompt: async () => { assert.equal(running, true); identities.push("prompt") },
    permission: async () => { approvals++ }, cancel: async () => { stops++ }, close: async () => { closes++; running = false },
  })
  const guarded = host.liveDrivers.get(provider)!
  await accounts.select(provider, "one")
  const first = await accounts.launch(provider, {})
  await guarded.start(root, startOptions("binding"))
  await guarded.prompt("binding", "first", [], undefined, dispatch())
  await accounts.select(provider, "two")
  await assert.rejects(accounts.assertLaunch(provider, first), /selected account changed/)
  await assert.rejects(guarded.prompt("binding", "must not spend", [], undefined, dispatch()), /selected account changed/)
  assert.ok(guarded.steering.kind === "supported")
  await assert.rejects(guarded.steering.steer("binding", { id: "later", expectedRunId: "running", text: "follow up", attachments: [] }), /selected account changed/)
  assert.deepEqual(identities, ["one", "prompt"], "a warm process cannot spend after the selection changes")
  assert.equal(evidence.at(-1), "not-accepted", "this is definite preflight refusal, not uncertain native delivery")
  assert.equal(running, true, "switching accounts never cancels admitted work")
  await guarded.permission("binding", "existing", { kind: "choice", optionId: "allow" }, { assertCurrent: () => {}, report: () => {} })
  await guarded.cancel("binding")
  assert.equal(approvals, 1)
  assert.equal(stops, 1)
  await Promise.all([guarded.close("binding"), guarded.close("binding")])
  assert.equal(closes, 1, "completed startup closes once, shared by concurrent callers")
  await guarded.start(root, startOptions("binding"))
  assert.equal(identities.at(-1), "two", "an explicit reopen uses the new global account")
  await guarded.close("binding")
  await guarded.start(root, startOptions("rotation"))
  const beforeRotation = identities.length
  revision = "private-fixture-rotated"
  await assert.rejects(guarded.prompt("rotation", "same account, new credentials", [], undefined, dispatch()), /credentials changed/)
  assert.equal(identities.length, beforeRotation, "same-name rotation refuses a stale warm process before native input")
  assert.equal(evidence.at(-1), "not-accepted")
  await guarded.close("rotation")
  rotateDuringPreparation = true
  await assert.rejects(guarded.start(root, startOptions("preparation-rotation")), /credentials changed/)
  assert.equal(identities.length, beforeRotation, "credentials changing during preparation cannot reach native startup")
  rotateDuringPreparation = false
  await accounts.select(provider, null)
  await assert.rejects(accounts.assertLaunch(provider, await Promise.resolve(first)), /selected account changed/)
  const measured = performance.now()
  await guarded.start(root, startOptions("measured"))
  for (let input = 0; input < 500; input++) await guarded.prompt("measured", "input", [], undefined, dispatch())
  await guarded.close("measured")
  console.log(JSON.stringify({ scope: "Shared admission with real isolated selection files; simulated transport, not native streaming", inputs: 500, elapsedMs: Math.round((performance.now() - measured) * 100) / 100 }))

  const id = randomUUID()
  const journals = join(root, "journals")
  await accounts.select(provider, "one")
  const owner = new LiveConversations({ root: journals, appPath: root, driver: () => guarded, history: async () => null, emit: () => {} })
  try {
    await owner.start(provider, root, { conversationId: id })
    const readyDeadline = performance.now() + 5_000
    while (owner.snapshot(id)?.session.status !== "ready") {
      assert.ok(performance.now() < readyDeadline, "Production owner did not finish native startup")
      await delay(5)
    }
    await accounts.select(provider, "two")
    const request = randomUUID()
    const sentBefore = identities.length
    owner.submit(id, request, "preserve this unsent prompt")
    const deadline = performance.now() + 5_000
    while (owner.snapshot(id)?.requests[0]?.status !== "failed") {
      assert.ok(performance.now() < deadline, JSON.stringify({ message: "Production dispatch did not record its refusal", session: owner.snapshot(id)?.session.status, requests: owner.snapshot(id)?.requests.map(item => ({ status: item.status, delivery: item.nativeDelivery?.evidence.kind, error: item.error })) }))
      await delay(5)
    }
    const saved = new LiveJournal(journals, id)
    try {
      const receipt = saved.read()?.requests[0]
      assert.equal(receipt?.nativeDelivery?.evidence.kind, "not-accepted")
      assert.equal(receipt?.text, "preserve this unsent prompt")
      assert.ok(!JSON.stringify(saved.read()).includes("FIXTURE_IDENTITY"), "private launch environment never reaches the journal")
    } finally { saved.close() }
    owner.submit(id, request, "preserve this unsent prompt")
    await delay(5)
    assert.equal(identities.length, sentBefore, "same operation receipt cannot replay a refused prompt")
    await owner.close(id)
  } finally { await owner.stop() }
  removeAccount()

  // Every current descriptor and a future descriptor run identical startup
  // and owner-fencing cases. These are transport simulations, not native passes.
  for (const original of [...providerHost.liveDrivers.list(), { ...prototype, provider: "future-fixture" }]) {
    assert.equal(original.launchEnvironment.kind, "prepared")
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let selected = "one"
    let prompts = 0
    let closed = false
    const driver: ProviderLiveDriver = {
      ...original,
      start: async (_cwd, options) => { started.resolve(); await release.promise; closed = false; return state(original.provider, options.conversationId) },
      close: async () => { closed = true }, prompt: async () => { prompts++ },
    }
    const account = {
      ...identityChecks,
      resolve: async () => launch(selected),
      assertCurrent: async (_provider: string, previous: AccountLaunch) => { if (previous.account.name !== selected) throw new Error("selected account changed") },
    }
    const openingGuard = withExecutionAdmission(driver, account)
    const opening = openingGuard.start(root, startOptions("startup"))
    const rejected = assert.rejects(opening, /closing/)
    await started.promise
    const closing = openingGuard.close("startup")
    await assert.rejects(openingGuard.start(root, startOptions("startup")), /execution owner/)
    release.resolve()
    await Promise.all([rejected, closing])
    assert.equal(closed, true, `${original.provider}: late startup is actually closed`)
    await assert.rejects(openingGuard.prompt("startup", "cancelled", [], undefined, dispatch()), /owner is unavailable/)
    assert.equal(prompts, 0)
    const changing = Promise.withResolvers<void>()
    const began = Promise.withResolvers<void>()
    const changingGuard = withExecutionAdmission({ ...driver, start: async (_cwd, options) => { began.resolve(); await changing.promise; return state(original.provider, options.conversationId) } }, account)
    const changingStart = changingGuard.start(root, startOptions("changed"))
    const changingRejected = assert.rejects(changingStart, /account changed/)
    await began.promise
    selected = "two"
    changing.resolve()
    await changingRejected
    assert.equal(closed, true)
  }

  // A close wins while the asynchronous selection check is pending. A late
  // verifier cannot authorize input on a retired owner or its replacement.
  let check = Promise.resolve()
  let sent = 0
  let cleanupFails = false
  let raceStarts = 0
  let raceChild = fakeChild()
  const race = withExecutionAdmission({ ...prototype, provider: "race-fixture",
    start: async (_cwd, options) => { raceStarts++; return state("race-fixture", options.conversationId) },
    prompt: async () => { sent++ }, close: async () => { if (cleanupFails) throw outlived(raceChild) },
  }, { ...identityChecks, resolve: async () => launch("one"), assertCurrent: async () => check })
  await race.start(root, startOptions("race"))
  const pending = Promise.withResolvers<void>()
  check = pending.promise
  const input = race.prompt("race", "late", [], undefined, dispatch())
  const refused = assert.rejects(input, /closing|owner changed/)
  await race.close("race")
  pending.resolve()
  await refused
  assert.equal(sent, 0)
  check = Promise.resolve()
  await race.start(root, startOptions("race"))
  cleanupFails = true
  await assert.rejects(async () => race.close("race"), /still running after Mako tried to end it/)
  assert.ok(race.lingering?.("race"), "admission keeps that the binding's process may still be alive")
  await assert.rejects(race.prompt("race", "unsafe retry", [], undefined, dispatch()), /closing/)
  // A start of the binding isn't refused for it: it closes that process again at once and waits, starting nothing
  // beside it, until a close confirms it gone. Its exit is enough; no caller has to ask again.
  const startsBefore = raceStarts
  let restarted = false
  const restart = race.start(root, startOptions("race")).then(() => { restarted = true })
  await delay(10)
  assert.deepEqual([restarted, raceStarts], [false, startsBefore], "nothing starts while the process may still be alive")
  cleanupFails = false
  exit(raceChild)
  await restart
  assert.equal(raceStarts, startsBefore + 1, "and the start goes once it's gone")
  assert.equal(race.lingering?.("race"), undefined)
  // A Close of the binding turns away a start still waiting for its earlier process.
  raceChild = fakeChild()
  cleanupFails = true
  await assert.rejects(async () => race.close("race"), /still running/)
  const turnedAway = assert.rejects(race.start(root, startOptions("race")), /closed before its earlier process finished closing/)
  await delay(5)
  cleanupFails = false
  await race.close("race")
  await turnedAway
  assert.equal(raceStarts, startsBefore + 1, "nothing started for the start turned away")
  // Nothing has to ask at all: a process whose close failed is closed again once it exits, and its binding is free.
  await race.start(root, startOptions("race"))
  raceChild = fakeChild()
  cleanupFails = true
  await assert.rejects(async () => race.close("race"), /still running/)
  const gone = race.lingering?.("race")
  assert.ok(gone)
  cleanupFails = false
  exit(raceChild)
  await gone
  assert.equal(race.lingering?.("race"), undefined, "the binding healed by itself")
  await race.start(root, startOptions("race"))
  await race.close("race")

  // A message waiting for its checkpoint has its admission's reads begun meanwhile (`admitAhead`): they decide nothing
  // and never throw, and the prompt's own admission, made as it goes, still refuses what it finds.
  {
    let checks = 0
    let current = true
    let delivered = 0
    /** Resolved by the next account check, so nothing here waits on the clock. */
    let checked: PromiseWithResolvers<void> | undefined
    const ahead = withExecutionAdmission({ ...prototype, provider: "ahead-fixture",
      start: async (_cwd, options) => state("ahead-fixture", options.conversationId),
      prompt: async () => { delivered++ }, close: async () => {},
    }, { ...identityChecks, resolve: async () => launch("one"), assertCurrent: async () => { checks++; checked?.resolve(); if (!current) throw new Error("The selected account changed.") } })
    await ahead.start(root, startOptions("ahead"))
    const started = checks
    checked = Promise.withResolvers<void>()
    ahead.admitAhead?.("ahead")
    await checked.promise
    assert.equal(checks, started + 1, "the account is read while the message still waits")
    assert.equal(delivered, 0, "and nothing is sent by it")
    await ahead.prompt("ahead", "goes", [], undefined, dispatch())
    assert.equal(delivered, 1)
    current = false
    const before = evidence.length
    checked = Promise.withResolvers<void>()
    ahead.admitAhead?.("ahead")
    ahead.admitAhead?.("never-started")
    await checked.promise
    // Past the turn its refusal settles in.
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(evidence.length, before, "a read ahead that finds the account changed reports nothing: no prompt was refused yet")
    await assert.rejects(ahead.prompt("ahead", "refused", [], undefined, dispatch()), /account changed/, "the prompt's own admission still refuses")
    assert.equal(delivered, 1)
    await ahead.close("ahead")
  }

  // An early cancellation failure must still drain and close a late startup.
  // Keep the binding reserved until an explicit successful cleanup retry.
  const lateStart = Promise.withResolvers<void>()
  const lateStarted = Promise.withResolvers<void>()
  let lateAlive = false
  let lateCloses = 0
  const late = withExecutionAdmission({ ...prototype, provider: "late-cleanup-fixture",
    start: async (_cwd, options) => { lateStarted.resolve(); await lateStart.promise; lateAlive = true; return state("late-cleanup-fixture", options.conversationId) },
    close: async () => { if (++lateCloses === 1) throw new Error("early cancellation failed"); lateAlive = false },
  }, { ...identityChecks, resolve: async () => launch("one"), assertCurrent: async () => {} })
  const lateOpening = late.start(root, startOptions("late"))
  const lateRejected = assert.rejects(lateOpening, /closing/)
  await lateStarted.promise
  const lateClosing = Promise.resolve(late.close("late"))
  const cleanupRejected = assert.rejects(lateClosing, /early cancellation failed/)
  await delay(5)
  assert.equal(lateCloses, 1)
  await assert.rejects(late.start(root, startOptions("late")), /execution owner/)
  lateStart.resolve()
  await Promise.all([lateRejected, cleanupRejected])
  assert.equal(lateAlive, false, "early cancellation errors cannot leave a late process alive")
  assert.equal(lateCloses, 2)
  // The owner kept for that early failure is closed again before the next start of its binding, which then goes.
  await late.start(root, startOptions("late"))
  assert.equal(lateCloses, 3)
  await late.close("late")

  // A failed native handshake can leave a process alive. Failed cleanup must
  // retain the startup owner, just like failure while closing a ready process.
  let orphanAlive = false
  let orphanCleanupFails = true
  let orphanStarts = 0
  const orphanChild = fakeChild()
  const orphan = withExecutionAdmission({ ...prototype, provider: "failed-handshake-fixture",
    start: async () => { assert.equal(orphanAlive, false, "nothing starts beside a process that may still be alive"); orphanStarts++; orphanAlive = true; throw new Error("native handshake failed") },
    close: async () => { if (orphanCleanupFails) throw outlived(orphanChild); orphanAlive = false },
  }, { ...identityChecks, resolve: async () => launch("one"), assertCurrent: async () => {} })
  await assert.rejects(orphan.start(root, startOptions("orphan")), /native handshake failed/)
  let orphanSettled = false
  const orphanAgain = orphan.start(root, startOptions("orphan")).finally(() => { orphanSettled = true })
  await delay(10)
  assert.deepEqual([orphanSettled, orphanStarts, orphanAlive], [false, 1, true], "a second start waits for the first process")
  orphanCleanupFails = false
  exit(orphanChild)
  await assert.rejects(orphanAgain, /native handshake failed/)
  assert.equal(orphanStarts, 2, "and goes once it's gone")
  assert.equal(orphanAlive, false)

  // The launch account stays held exactly while its owner exists: through a
  // ready session, released on close or a failed open, and kept while a
  // failed cleanup may have left a process running.
  const releases = new Map<string, number>()
  const resolved: string[] = []
  const holding = { ...identityChecks, assertCurrent: async () => {}, resolve: async (_provider: string, binding: string): Promise<AccountLaunch> => {
    resolved.push(binding)
    return { ...launch("one"), hold: { provider: "hold-fixture", name: "one", release: () => releases.set(binding, (releases.get(binding) ?? 0) + 1) } }
  } }
  let buildHolds = 0
  let holdCleanupFails = false
  const held = withExecutionAdmission({ ...prototype, provider: "hold-fixture",
    start: async (_cwd, options) => {
      assert.equal(options.accountLaunch?.hold, undefined, "the adapter never receives the hold it could release")
      if (options.conversationId.startsWith("refused")) throw new Error("native handshake failed")
      return state("hold-fixture", options.conversationId)
    },
    close: async () => { if (holdCleanupFails) throw new Error("child still alive") },
  }, holding, undefined, undefined, () => {
    buildHolds++
    return () => { buildHolds-- }
  })
  await held.start(root, startOptions("ready"))
  assert.equal(buildHolds, 1)
  assert.deepEqual(resolved, ["ready"], "the hold names the binding that owns the process")
  assert.equal(releases.get("ready"), undefined, "a ready session keeps its account")
  await held.close("ready")
  assert.equal(buildHolds, 0)
  assert.equal(releases.get("ready"), 1)
  await assert.rejects(held.start(root, startOptions("refused-open")), /handshake failed/)
  await delay(0)
  assert.equal(releases.get("refused-open"), 1, "a failed open lets go once its cleanup succeeded")
  holdCleanupFails = true
  await assert.rejects(held.start(root, startOptions("refused-orphan")), /native handshake failed/)
  await delay(0)
  assert.equal(releases.get("refused-orphan"), undefined, "a process cleanup could not close keeps the account")
  assert.equal(buildHolds, 1, "a failed close still protects the download")
  holdCleanupFails = false
  await held.close("refused-orphan")
  assert.equal(buildHolds, 0)
  assert.equal(releases.get("refused-orphan"), 1)
  const refusedEnvironment = withExecutionAdmission({ ...prototype, provider: "hold-unavailable-fixture",
    launchEnvironment: { kind: "unavailable", reason: "Fixture cannot apply managed credentials" },
    start: async (_cwd, options) => state("hold-unavailable-fixture", options.conversationId),
  }, holding)
  await assert.rejects(refusedEnvironment.start(root, startOptions("unapplied")), /cannot apply/)
  await delay(0)
  assert.equal(releases.get("unapplied"), 1, "a launch refused after resolving still lets go")

  let observedRevision = "observed-one"
  const removeObserved = host.accountCapabilities.register({
    provider: "observed-admission-fixture", mode: "observed", label: "fixture", loginCommand: "fixture",
    listAccounts: async () => [], accountEnv: async (_selection, base) => ({ ...base }),
    selectedAccount: () => ({ name: "default" }), credentialRevision: async () => observedRevision,
    accountUsage: async () => ({ status: "unavailable" }),
  })
  try {
    const observed = await accounts.launch("observed-admission-fixture", {})
    assert.equal(observed.selection.kind, "observed")
    await accounts.assertLaunch("observed-admission-fixture", observed)
    observedRevision = "observed-two"
    await assert.rejects(accounts.assertLaunch("observed-admission-fixture", observed), /credentials changed/,
      "externally owned/default credentials are guarded without a managed account selection")
  } finally { removeObserved() }

  let unavailableStarts = 0
  const unavailable = withExecutionAdmission({ ...prototype, provider: "unavailable-environment-fixture",
    launchEnvironment: { kind: "unavailable", reason: "Fixture cannot apply managed credentials" },
    start: async (_cwd, options) => { unavailableStarts++; return state("unavailable-environment-fixture", options.conversationId) },
  }, { ...identityChecks, resolve: async () => launch("one"), assertCurrent: async () => {} })
  await assert.rejects(unavailable.start(root, startOptions("managed")), /cannot apply the selected account/)
  assert.equal(unavailableStarts, 0, "future adapters must refuse unsupported managed-account launches before starting")

  // A harness the runtime readings already place below its oldest version starts nothing and resolves no account; one that reports it once launched is closed.
  let floorStarts = 0
  let floorCloses = 0
  const floorResolved: string[] = []
  const tooOld = (provider: string, before: string | undefined, reported: string | undefined) => withExecutionAdmission({ ...prototype, provider,
    start: async (_cwd, options) => { floorStarts++; return state(provider, options.conversationId) },
    close: async () => { floorCloses++ },
  }, { ...identityChecks, resolve: async (_provider, binding) => { floorResolved.push(binding); return launch("one") }, assertCurrent: async () => {} }, undefined, {
    before: async () => before,
    refusal: () => reported,
    oldest: () => "2.0.0",
  })
  await assert.rejects(tooOld("floor-before-fixture", "Fixture 1.0.0 is older than Mako supports.", undefined).start(root, startOptions("known-old")), /older than Mako supports/)
  assert.deepEqual([floorStarts, floorCloses, floorResolved], [0, 0, []], "a known too-old runtime is refused before its process or account")
  await assert.rejects(tooOld("floor-after-fixture", undefined, "Fixture 1.0.0 is older than Mako supports.").start(root, startOptions("reported-old")), /older than Mako supports/)
  assert.deepEqual([floorStarts, floorCloses], [1, 1], "a runtime that reports a too-old version once launched is closed")

  // The identity the native process reports is compared with the launch
  // account's email. A different principal refuses input before it reaches
  // the driver; a missing email or identity stays unverified, never matched.
  for (const [reported, listed, verdict] of [
    ["Other@Example.com", "me@example.com", "differs"],
    ["ME@example.com", "me@example.com", "matches"],
    ["me@example.com", undefined, "unavailable"],
  ] as const) {
    let delivered = 0
    const sessions: LiveSessionState[] = []
    const checked = withExecutionAdmission({ ...prototype, provider: "identity-fixture",
      start: async (_cwd, options) => {
        const session: LiveSessionState = { ...state("identity-fixture", options.conversationId), executionContext: {
          transport: "fixture", runtime: { kind: "unavailable", reason: "fixture" }, account: { kind: "configured", name: "one", managed: true },
          identity: { kind: "pending" }, store: { kind: "unavailable", reason: "fixture" },
        } }
        setTimeout(() => options.emit?.({ type: "live-session", session: { ...session, executionContext: { ...session.executionContext!,
          identity: { kind: "reported", principal: reported, backend: "fixture", via: "fixture initialization" } } } }), 5)
        return session
      },
      prompt: async () => { delivered++ }, close: async () => {},
    }, { ...identityChecks, principal: async () => listed, resolve: async () => launch("one"), assertCurrent: async () => {} })
    await checked.start(root, { conversationId: "identity", emit: event => { if (event.type === "live-session") sessions.push(event.session) } })
    await delay(20)
    assert.equal(sessions.at(-1)?.executionContext?.confirmation?.kind, verdict, `${verdict}: the session says whether it runs as its account`)
    const input = checked.prompt("identity", "who am I", [], undefined, dispatch())
    if (verdict === "differs") {
      await assert.rejects(input, /signed in as Other@Example\.com, not me@example\.com/)
      assert.equal(evidence.at(-1), "not-accepted")
      assert.equal(delivered, 0, "a mismatched identity never receives input")
    } else {
      await input
      assert.equal(delivered, 1)
    }
    await checked.close("identity")
  }

  // The part of a credential revision that costs a process to read (Claude's sign-in, from the Keychain) is held a
  // few seconds where the adapter reads it through the hold it is given: concurrent prompts share one read, and an
  // account change in Mako ends the hold at once. What the adapter reads from files is read on every ask, so a file's
  // change is seen whatever its times say. The real facade over a fake adapter and clock; no Keychain is read, and
  // every "while a read is under way" is a read the test itself holds open, not a race.
  {
    const held = "held-revision-fixture"
    let reads = 0
    let principal = "first-principal"
    let file = "one"
    let captures = 0
    /** Holds the next store read open until the test lets it go; `entered` says it has begun. */
    let gate: { entered: PromiseWithResolvers<void>; go: PromiseWithResolvers<void> } | undefined
    const holdNextRead = () => (gate = { entered: Promise.withResolvers<void>(), go: Promise.withResolvers<void>() })
    let now = 1_000_000
    const facade = new HarnessAccounts(host.accountCapabilities, new AccountRoot(join(root, ".mako-held")), new CredentialRevisions(CREDENTIAL_HOLD_MS, () => now))
    const unregister = host.accountCapabilities.register({
      provider: held, mode: "selectable", label: held, loginCommand: "fixture", listAccounts: async () => [],
      accountEnv: async (name, base) => ({ ...base, FIXTURE_IDENTITY: name ?? "default" }),
      selectedAccount: name => ({ name: name ?? "default", dir: join(root, name ?? "default") }),
      credentialRevision: async (_name, _env, hold = unheld) => {
        const stored = await hold("store", async () => {
          reads++
          const read = principal
          const held = gate
          gate = undefined
          held?.entered.resolve()
          await held?.go.promise
          return read
        })
        return `${stored}|${file}`
      },
      accountUsage: async () => ({ status: "unavailable" }),
      captureAccount: async () => { principal = `captured-principal-${++captures}` }, removeAccount: async () => ({}),
    })
    try {
      const first = await facade.launch(held, process.env)
      assert.equal(reads, 1, "a launch's two reads of the store are one within the hold")
      await facade.assertLaunch(held, first)
      await facade.assertLaunch(held, first)
      assert.equal(reads, 1, "the checks before and after a start, and a warm prompt after them, read nothing more")
      // Concurrent prompts as the hold has aged out: one read between them, however long it takes.
      now += CREDENTIAL_HOLD_MS
      const shared = holdNextRead()
      const prompts = Array.from({ length: 8 }, () => facade.assertLaunch(held, first))
      await shared.entered.promise
      shared.go.resolve()
      await Promise.all(prompts)
      assert.equal(reads, 2, "eight concurrent prompts share one credential read")
      // A sign-in changed outside Mako in the held store alone is seen once the hold ends, and no later.
      principal = "changed-outside"
      now += CREDENTIAL_HOLD_MS - 1
      await facade.assertLaunch(held, first)
      now += 1
      await assert.rejects(facade.assertLaunch(held, first), /credentials changed/, "an outside change to the held store is caught within the hold time")
      // One in a file the revision reads is seen at once, with the hold standing and no time passed.
      const second = await facade.launch(held, process.env)
      const standing = reads
      file = "two"
      await assert.rejects(facade.assertLaunch(held, second), /credentials changed/, "a changed file is seen by the next prompt")
      assert.equal(reads, standing, "with the store's read still held")
      // An account change made in Mako ends the hold at once, with no time passed: a sign-in copied over the account
      // (`capture`), and a switch of account.
      const third = await facade.launch(held, process.env)
      const before = reads
      await facade.assertLaunch(held, third)
      assert.equal(reads, before, "held")
      await facade.capture(held, "captured")
      await assert.rejects(facade.assertLaunch(held, third), /credentials changed/, "a sign-in changed in Mako is seen by the next prompt")
      const fourth = await facade.launch(held, process.env)
      await facade.select(held, "captured")
      await assert.rejects(facade.assertLaunch(held, fourth), /selected account changed/, "a prompt never goes out under an account switched away from")
      const afterSwitch = reads
      const fifth = await facade.launch(held, process.env)
      assert.equal(fifth.account.name, "captured")
      assert.ok(reads > afterSwitch, "and the switch itself ended what was held")
      fifth.hold?.release()
      // A switch asked for while a prompt's read is under way: the prompt is decided only once the switch is over,
      // and refused. The read is held open until the switch has been asked for, so no timing decides the order.
      const sixth = await facade.launch(held, process.env)
      now += CREDENTIAL_HOLD_MS
      const spanned = holdNextRead()
      const waiting = facade.assertLaunch(held, sixth)
      await spanned.entered.promise
      const selecting = facade.select(held, null)
      spanned.go.resolve()
      await assert.rejects(waiting, /selected account changed/, "a read that spans an account change admits nothing")
      await selecting
      sixth.hold?.release()
      // The same for a change to the launch's own account, asked for as the prompt's read ends.
      const seventh = await facade.launch(held, process.env)
      now += CREDENTIAL_HOLD_MS
      const signedIn = holdNextRead()
      const admitted = facade.assertLaunch(held, seventh)
      await signedIn.entered.promise
      const capturing = facade.capture(held, "default")
      signedIn.go.resolve()
      await assert.rejects(admitted, /credentials changed/, "nor does one that spans a sign-in into its account")
      await capturing
      seventh.hold?.release()
      // A launch holds the accounts' lease only to read the selection: a switch isn't kept waiting behind its
      // credential read, and the launch that read the selection before it is refused where it is checked.
      now += CREDENTIAL_HOLD_MS
      const launchRead = holdNextRead()
      const launching = facade.launch(held, process.env)
      await launchRead.entered.promise
      await facade.select(held, "captured")
      launchRead.go.resolve()
      const raced = await launching
      await assert.rejects(facade.assertLaunch(held, raced), /selected account changed/, "a launch a switch overtook is refused before anything is sent")
      raced.hold?.release()
    } finally {
      unregister()
    }
  }

  // Exercise production Claude SDK configuration, not a copied environment
  // builder. It must retain the supplied account despite host defaults.
  const prepared = launch("isolated")
  const configured = await traceProviderLaunch("claude", "fixture-config", trace => claudeSdkOptions(root, {
    conversationId: randomUUID(), accountLaunch: prepared,
    mcpSnapshot: async () => ({ cwd: root, generatedAt: Date.now(), servers: [], providers: [] }),
    conversationTools: { token: "t", computerUrl: "http://127.0.0.1:43123/computer", makoUrl: "http://127.0.0.1:43123/mako" },
  }, trace))
  assert.equal(configured.account.name, "isolated")
  assert.equal(configured.options.env?.FIXTURE_IDENTITY, "isolated")
  assert.deepEqual(Object.fromEntries(Object.entries(configured.options.mcpServers ?? {}).map(([name, server]) => [name, "timeout" in server ? server.timeout : undefined])), { "mako-computer": 900_000, mako: 900_000 }, "Claude Code ends an MCP call after 60 s unless the server's entry gives it longer, and app_check waits up to ten minutes")
  console.log("Execution admission: real selection files, warm refusal, preserved approvals/Stop, shared reopen, all-six/future startup cancellation, late-owner fences, failed cleanup kept and closed again until gone, starts waiting for it, and reported-identity confirmation (mismatch refused, unverified never matched) verified")
} finally {
  for (const child of children) child.kill("SIGKILL")
  mock.restoreAll()
  syncBuiltinESMExports()
  await rm(root, { recursive: true, force: true })
}
