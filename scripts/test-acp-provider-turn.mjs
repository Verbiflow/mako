import "./lib/harness-launch-guard.mjs"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { readFile, rm, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { setTimeout as delay } from "node:timers/promises"
import { fixtureResume, noAcpCapabilities } from "./fixtures/driver-capabilities.ts"
import { admitted } from "./fixtures/admitted-start.ts"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { testScratch } from "./lib/test-scratch.mjs"

const nativeStores = new NativeStores(false)

if (!process.versions.electron) {
  const root = testScratch("mako-provider-turn-test-")
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-provider-turn-test", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_PROVIDER_TURN_ROOT: root, MAKO_REPO: resolve(".") }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
  const deadline = setTimeout(() => child.kill("SIGTERM"), 30_000)
  const [code] = await once(child, "exit")
  clearTimeout(deadline)
  await rm(root, { recursive: true, force: true })
  process.exitCode = code ?? 1
} else {
  const { app } = await import("electron")
  void check().then(() => app.exit(0), (error) => {
    console.error(error)
    app.exit(1)
  })
}

async function check() {
  const { app } = await import("electron")
  const root = process.env.MAKO_PROVIDER_TURN_ROOT
  const repo = process.env.MAKO_REPO
  app.setPath("userData", join(root, "profile"))
  await app.whenReady()
  const { createHarnessHost, detachedHarnessContext } = await import(join(repo, "packages/host/dist/harnesses/harness-host.js"))
  const providerHost = createHarnessHost(detachedHarnessContext(nativeStores))
  const { createGrokAcpSource } = await import(join(repo, "packages/host/dist/harnesses/grok/acp.js"))
  const { createDevinAcpSource } = await import(join(repo, "packages/host/dist/harnesses/devin/acp.js"))
  const { createAcpEngine } = await import(join(repo, "packages/host/dist/harnesses/acp.js"))
  const grokAcpSource = createGrokAcpSource()
  const { advancePromptDelivery } = await import(join(repo, "packages/host/dist/contracts/prompt-delivery.js"))
  const { installHostLog } = await import(join(repo, "packages/host/dist/base/host-log.js"))
  const hostLogFile = join(root, "host.log")
  const hostLog = installHostLog(hostLogFile)
  const { NativeUnknown } = await import(join(repo, "packages/host/dist/base/native-unknown.js"))
  const unknown = new NativeUnknown(root)
  unknown.follow()
  // Sessions the agent has written to; a new session is not on disk until its first turn.
  const written = new Set()
  const engines = new Map()
  const fixture = (provider, source, declared = {}) => engines.set(provider, createAcpEngine({
    ...noAcpCapabilities,
    ...declared,
    provider,
    resume: { ...fixtureResume(), locate: ({ nativeId }) => (written.has(nativeId) ? join(root, "located", nativeId) : undefined) },
    available: () => true,
    providerTurns: source.providerTurns,
    decodeNotification: source.decodeNotification,
    childSpend: source.childSpend,
    mcpStartup: source.mcpStartup,
    agents: source.agents,
    compaction: source.compaction,
    steering: source.steering,
    clientCapabilities: source.clientCapabilities,
    launch: async () => ({
      command: process.execPath,
      args: [join(repo, "scripts/fixtures/acp-provider-turn-agent.mjs")],
      configureEnvironment(env) {
        env.ELECTRON_RUN_AS_NODE = "1"
        env.FIXTURE_PROVIDER = provider
      },
    }),
  }, { processes: providerHost.discovery, servesMcp: () => false, appRoot: repo, approvalRoot: join(root, "approval-evidence") }))
  fixture("provider-turn-grok", grokAcpSource)
  fixture("provider-turn-devin", createDevinAcpSource(nativeStores))
  fixture("provider-turn-modes", grokAcpSource)
  fixture("provider-turn-grok-load", grokAcpSource, { access: grokAcpSource.access })
  // A store's account of the agent's own turns (`AcpStoredTurns`, agy's `antigravityOwnTurns`), played by the test.
  const store = { opened: 0, causes: [], ends: [] }
  fixture("provider-turn-stored", { providerTurns: () => ({ cause: () => undefined, ended: () => undefined, stored: {
    opened: () => { store.opened += 1 },
    unannounced: async () => { await delay(60); return store.causes.shift() },
    watch: (ended) => { store.ends.push(ended); return () => {} },
  } }) })

  async function conversation(provider, start = {}) {
    const id = randomUUID()
    const events = []
    const acp = engines.get(provider)
    await acp.start(root, admitted(provider, {
      ...start,
      conversationId: id,
      emit: (event) => events.push(event),
      mcpSnapshot: async () => ({ cwd: root, generatedAt: Date.now(), servers: [], providers: [] }),
    }))
    const session = () => events.findLast((event) => event.type === "live-session")?.session
    const updates = () => events.flatMap((event) =>
      event.type === "live-update" ? [event.update] : event.type === "live-updates" ? event.updates : [])
    const until = async (label, predicate) => {
      for (let waited = 0; !predicate(); waited += 10) {
        if (waited > 5000) throw new Error(`Timed out waiting for ${label}; last status ${session()?.status}`)
        await delay(10)
      }
    }
    return {
      id, acp, events, session, updates, until,
      mode: (modeId) => acp.setMode(id, modeId),
      markers: (label) => updates().filter((update) => update.kind === "event" && update.label === label).map((update) => update.detail),
      opened: () => updates().filter((update) => update.kind === "provider-turn"),
      statusesSince: (seen) => events.slice(seen).flatMap((event) => event.type === "live-session" ? [event.session.status] : []),
      async prompt(text) {
        await acp.prompt(id, text, [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })
        await until(`${text} to end`, () => session()?.status === "ready")
      },
      cancel: () => acp.cancel(id),
      close: () => acp.close(id),
      compact: (actionId) => acp.compact(id, actionId),
    }
  }

  // An agent that sends the prompt back as it starts the turn draws it once: the prompt Mako sent.
  const echoing = await conversation("provider-turn-grok")
  await echoing.prompt("echoes-prompt")
  assert.deepEqual(echoing.updates().filter((update) => update.kind === "user").map((update) => update.text), ["echoes-prompt"], "an echoed prompt draws once")
  await echoing.close()
  console.log("PASS: a prompt the agent sends back is drawn once")

  // A subagent's spend counts once, as Grok's own ledger counts it: inside its parent's turn when the parent waited on it,
  // and with the turn it wakes when it finished while the parent was idle.
  const foreground = await conversation("provider-turn-grok")
  await foreground.prompt("grok-subagent-foreground")
  assert.deepEqual(foreground.session()?.usage?.tokens, { input: 24194, cacheRead: 18432, cacheWrite: 0, output: 220 }, "a subagent its parent waited on is counted in the parent's turn alone")
  await foreground.close()
  const woken = await conversation("provider-turn-grok")
  await woken.prompt("grok-subagent-wakes")
  await woken.until("the woken turn's spend", () => woken.session()?.usage?.tokens?.output === 610)
  assert.deepEqual(woken.session()?.usage?.tokens, { input: 24523, cacheRead: 33152, cacheWrite: 0, output: 610 }, "a subagent that woke its parent is counted with the turn it woke")
  await woken.close()
  console.log("PASS: Grok subagent spend counted once, in its parent's turn or the turn it woke")

  // Output while no turn runs waits for the store to say whose run it is: one of the agent's own opens a turn before it,
  // the output after it taken in order behind it, and the turn ends, its spend counted, when the store says so.
  const stored = await conversation("provider-turn-stored")
  assert.equal(store.opened, 1, "the store is told the session opened")
  store.causes.push({ reason: "cron (every minute): Cron trigger #1", cause: { kind: "task", outcome: "progress", name: "cron (every minute): Cron trigger #1" }, body: "Check the build now. (iteration 1)" })
  await stored.prompt("stored-own-turn")
  await stored.until("the store's turn to open", () => stored.opened().length === 1)
  await stored.until("its words", () => stored.updates().filter((update) => update.kind === "text").map((update) => update.text).join("").includes("two."))
  const ownDrawn = stored.updates()
  const ownOpener = ownDrawn.findIndex((update) => update.kind === "provider-turn")
  assert.equal(ownDrawn[ownOpener].reason, "cron (every minute): Cron trigger #1")
  assert.deepEqual(ownDrawn.slice(ownOpener + 1).filter((update) => update.kind === "text").map((update) => update.text), ["Own words one.", " Own words two."], "both chunks after the turn it opened, in order")
  assert.equal(stored.session()?.status, "running", "the turn runs until the store says it ended")
  const ownBefore = stored.session()?.usage?.tokens?.output ?? 0
  store.ends.shift()({ interrupted: false, spent: [{ input: 1200, output: 40, cacheRead: 0, cacheWrite: 0 }] })
  await stored.until("the turn to end", () => stored.session()?.status === "ready")
  assert.equal(stored.session()?.lastStop, "completed")
  assert.equal((stored.session()?.usage?.tokens?.output ?? 0) - ownBefore, 40, "its spend is counted")
  // Output the store names no run of the agent's own for stays with the turn before it.
  await stored.prompt("stored-trailing")
  await stored.until("the trailing words", () => stored.updates().some((update) => update.kind === "text" && update.text === " Trailing."))
  assert.equal(stored.opened().length, 1, "no turn opens without the store's cause")
  assert.equal(stored.session()?.status, "ready")
  await stored.close()
  console.log("PASS: a turn the agent's store says it started opens, holds its output in order and ends when the store says so")

  await assert.rejects(engines.get("provider-turn-modes").setMode("missing-session", "plan"), /no longer connected/)
  const modes = await conversation("provider-turn-modes")
  assert.equal(modes.session().currentMode, "default")
  await assert.rejects(modes.mode("invented-mode"), /does not offer that mode/)
  await assert.rejects(modes.mode("refused"), /Native mode refused/)
  assert.equal(modes.session().currentMode, "default", "a refusal leaves the acknowledged mode unchanged")
  await modes.mode("plan")
  assert.equal(modes.session().currentMode, "plan", "only a successful native acknowledgment changes the observed mode")
  const pendingMode = modes.mode("slow")
  const pendingResult = pendingMode.then(() => ({ succeeded: true }), (error) => ({ error }))
  await assert.rejects(modes.mode("default"), /already waiting/)
  assert.equal(modes.session().currentMode, "plan", "a pending native request is not applied optimistically")
  await modes.close()
  const closedEvents = modes.events.length
  const lateResult = await pendingResult
  assert.ok(lateResult.error, "closing the session rejects its pending mode change")
  assert.equal(modes.events.length, closedEvents, "a late result cannot publish mode state into a closed session")
  await assert.rejects(modes.mode("default"), /no longer connected/)
  console.log("PASS: Native mode acknowledgment, refusal, missing/closed session, overlapping request and close-during-request fencing")

  const loaded = await conversation("provider-turn-grok-load", { resume: "provider-turn-fixture", modeId: "access:full" })
  assert.equal(loaded.session().currentMode, "access:full")
  await loaded.prompt("native-mode")
  assert.ok(loaded.updates().some((update) => update.kind === "text" && update.text.includes("Native mode default.")),
    "a session Grok reloads in plan is returned to the launch tier the desk reports, not left planning")
  await loaded.close()
  console.log("PASS: a Grok session reloaded in plan returns to its launch tier")

  const steered = await conversation("provider-turn-grok")
  const steer = (text, attachments = []) => steered.acp.steer(steered.id, { id: randomUUID(), expectedRunId: steered.session().nativeRunId, text, attachments })
  await steered.acp.prompt(steered.id, "steered", [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })
  await steered.until("the turn to run", () => steered.updates().some((update) => update.kind === "text" && update.text.includes("Started steered")))
  assert.equal((await steer("look", [{ name: "a.png", mimeType: "image/png", data: "AA==" }])).kind, "not-accepted", "Grok steers with text only")
  assert.deepEqual(await steer("Use the other parser"), { kind: "accepted" })
  await steered.until("the steered turn to end", () => steered.session()?.status === "ready")
  assert.ok(steered.updates().some((update) => update.kind === "text" && update.text.includes("Steered: Use the other parser")), "the running turn reads the steered message")
  // Lines reach the file in their own queue: read it once every line so far is there.
  await hostLog.flush()
  assert.doesNotMatch(await readFile(hostLogFile, "utf8"), /native event not handled.*interjection/, "Grok's echo of the message is known")
  assert.equal((await steer("too late")).kind, "not-accepted", "a finished turn takes no steering")
  await steered.close()
  console.log("PASS: Steering Grok sends _x.ai/interject into the running turn, text only")

  const grok = await conversation("provider-turn-grok")
  assert.deepEqual(grok.markers("MCP server failed"), ["crashes · could not connect"],
    "a server Grok reports failing before the session's id arrives is shown once the session opens")
  console.log("PASS: Grok's MCP startup failures said while the session opens reach it")
  await grok.prompt("self-started")
  const seen = grok.events.length
  await grok.until("the self-started turn", () => grok.opened().length === 1)
  await grok.until("the self-started turn to end", () => grok.session()?.status === "ready")
  const stamp = ({ at, ...update }) => (assert.ok(at > 0 && at <= Date.now(), "the host stamps when it saw the turn open"), update)
  assert.deepEqual(grok.opened().map(stamp), [{ kind: "provider-turn", reason: 'Background command "Sleep briefly then print BG-DONE" completed (exit code 0)',
    cause: { kind: "command", outcome: "finished", name: "Sleep briefly then print BG-DONE", exitCode: 0, durationMs: 8200 }, body: "```output\nBG-DONE\n```" }],
    "what ran, how long, and the end of its output, from Grok's snapshot")
  assert.ok(grok.statusesSince(seen).includes("running"), "the turn Grok started itself shows as running")
  assert.equal(grok.session()?.lastStop, "completed")
  const turn = grok.updates().findIndex((update) => update.kind === "provider-turn")
  assert.ok(grok.updates().slice(turn).some((update) => update.kind === "text" && update.text.includes("BG-DONE")),
    "the reply belongs to the turn it opened")
  console.log("PASS: A turn Grok starts after a background command opens with its cause, runs, and ends on turn_completed")

  await grok.prompt("subagent-woke")
  await grok.until("the turn a subagent woke", () => grok.opened().length === 2)
  await grok.until("that turn to end", () => grok.session()?.status === "ready")
  assert.deepEqual(stamp(grok.opened()[1]), { kind: "provider-turn", reason: 'Subagent "Sleep 20 then reply" completed',
    cause: { kind: "agent", outcome: "finished", name: "Sleep 20 then reply", agentId: "01a0c67b", durationMs: 32944 }, body: "CHILD_DONE_GROK_A" },
    "named by what spawned it, with how long it ran and what it reported")
  console.log("PASS: A turn a finished Grok subagent wakes opens with its name, duration and report")

  const raced = grok.opened().length
  await grok.prompt("grok-wake-race")
  await grok.until("the wake after the turn the subagent finished in", () => grok.opened().length === raced + 1)
  await grok.until("the wake to end", () => grok.session()?.status === "ready")
  assert.deepEqual(stamp(grok.opened().at(-1)), { kind: "provider-turn", reason: 'Subagent "Sleep 20 then reply" completed',
    cause: { kind: "agent", outcome: "finished", name: "Sleep 20 then reply", agentId: "01a0c67b", durationMs: 32944 }, body: "CHILD_DONE_GROK_A" },
    "a finish Grok reports while the turn that spawned it still runs opens the wake it runs after")
  const wake = grok.updates().findLastIndex((update) => update.kind === "provider-turn")
  assert.ok(grok.updates().slice(wake).some((update) => update.kind === "text" && update.text.includes("CHILD_DONE_GROK_A")), "and the wake's reply is in it")
  console.log("PASS: A Grok subagent that finishes just before its parent's turn ends still opens the turn it wakes")

  await grok.prompt("cancelled")
  await grok.until("the cancellable turn", () => grok.opened().length === 4 && grok.session()?.status === "running")
  await grok.cancel()
  await grok.until("the cancelled turn to end", () => grok.session()?.status === "ready")
  await delay(150)
  assert.equal(grok.opened().length, 4, "the thought chunk trailing a cancel opens no turn")
  assert.equal(grok.session()?.status, "ready")
  assert.equal(grok.session()?.lastStop, "interrupted")
  console.log("PASS: Stop ends a turn Grok started itself, and the chunk trailing the cancel stays with it")

  await grok.prompt("unannounced")
  await delay(150)
  assert.equal(grok.opened().length, 4, "output without an announced turn opens nothing")
  assert.equal(grok.session()?.status, "ready")
  console.log("PASS: Output Grok did not announce as a new turn opens nothing")

  const beforeCompact = grok.events.length
  const actionId = randomUUID()
  await grok.compact(actionId)
  const settled = () => grok.events.slice(beforeCompact).find((event) => event.type === "live-action-result" && event.actionId === actionId)
  await grok.until("the compaction to settle", () => settled() && grok.session()?.status === "ready")
  assert.deepEqual(settled().result, { kind: "completed" }, "Grok's own compaction notice confirms the /compact Mako sent")
  assert.deepEqual(grok.events.slice(beforeCompact).flatMap((event) => event.type === "live-update" && event.update.kind === "event" ? [event.update.detail] : []),
    ["Manual · 23.3K → 9.1K tokens"], "a compaction Mako asked for is labelled manual")
  assert.equal(grok.session()?.lastStop, "completed")
  console.log("PASS: Compact on Grok sends /compact and settles on Grok's own completion notice, marked manual")

  const beforeNative = grok.events.length
  await grok.prompt("native-grok")
  const since = (from) => grok.events.slice(from)
  assert.deepEqual(since(beforeNative).flatMap((event) => event.type === "live-activity" ? [event.activity] : []), [{ kind: "compacting" }, null],
    "Grok's auto-compaction shows while it runs and ends with its marker; another session's does not")
  assert.deepEqual(since(beforeNative).flatMap((event) => event.type === "live-update" && event.update.kind === "event" ? [event.update] : []),
    [{ kind: "event", label: "Context compacted", detail: "Automatic · 404K → 21.3K tokens · took 1m 34s" }])
  const titles = since(beforeNative).flatMap((event) => event.type === "live-session" && event.session.title ? [event.session.title] : [])
  // The SDK dispatches vendor notifications through more handlers than session
  // updates, so the two channels are not ordered against each other.
  assert.ok(titles.includes("Compacted fixture"), "Grok's generated title names the thread")
  assert.ok(titles.includes("Renamed by the agent"), "ACP's session_info_update names the thread")
  console.log("PASS: Grok's vendor notifications reach the conversation as activity, a marker and a title")

  const beforeRefused = grok.events.length
  await grok.prompt("refused-updates")
  await grok.until("the text after the refused updates", () => grok.updates().some((update) => update.kind === "text" && update.text === "Still streaming."))
  const refusedActivity = since(beforeRefused).flatMap((event) => event.type === "live-activity" ? [event.activity] : [])
  // The replayed completion ends compacting again; the host publishes a repeated report once.
  assert.deepEqual(refusedActivity, [{ kind: "compacting" }, null, null],
    "Grok's kinds on ACP's own method reach its decoder instead of being dropped by the SDK")
  assert.deepEqual(since(beforeRefused).flatMap((event) => event.type === "live-update" && event.update.kind === "event" ? [event.update] : []),
    [{ kind: "event", id: "fixture-2", source: { harness: "provider-turn-grok", record: "fixture-2" }, label: "Context compacted", detail: "Automatic · 1K → 200 tokens · took 4s" }],
    "the replayed completion, named by Grok's event id, is drawn once")
  await hostLog.flush()
  const logged = await readFile(hostLogFile, "utf8")
  assert.match(logged, /native event not handled.*kind=session\/update\/mystery_update/, "an undeclared kind is on record")
  assert.match(logged, /native event unreadable.*kind=session\/update\/tool_call\/invalid/, "a malformed known kind is on record under its own name")
  await unknown.flush()
  const retained = (await readFile(join(root, "native-unknown.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line))
  const mystery = retained.find(record => record.kind === "session/update/mystery_update")
  assert.deepEqual(mystery?.record.params.update, { sessionUpdate: "mystery_update", value: 1 }, "an unknown subkind of a recognized vendor envelope retains its payload")
  const vendor = retained.find(record => record.kind.includes("future_vendor_kind"))
  assert.deepEqual(vendor?.record.params.update.value, { evidence: 42 }, "recognized vendor envelopes retain unknown subkind data")
  const lost = retained.find(record => record.kind === "session/update/agent_message_chunk/lost/discardedNativeField")
  assert.deepEqual(lost?.record.params.update.discardedNativeField, { evidence: 43 }, "SDK-discarded values retain original raw params")
  const invalid = retained.find(record => record.kind === "session/update/tool_call/invalid")
  assert.equal(invalid?.record.params.update.toolCallId, "no-title", "malformed known updates retain the original field values")
  assert.ok(!retained.some(record => record.kind.includes("scheduled_task")), "a loop's firing on its own method is known, not unknown")
  assert.doesNotMatch(logged, /Error handling notification/, "the SDK never sees, or prints, an update it would refuse")
  console.log("PASS: session/update the ACP SDK would refuse reaches the provider's decoder or the unknown-event log, and a replayed marker is drawn once")
  await grok.close()

  const devin = await conversation("provider-turn-devin")
  assert.deepEqual(devin.markers("MCP server failed"), ["missing · could not be launched", "crashes · could not connect"],
    "lines with no session yet and Devin's second copy of each failure leave one marker per server")
  assert.deepEqual(devin.markers("Warning"), [], "no generic warnings beside them")
  console.log("PASS: Devin's MCP startup failures said while the session opens reach it once per server")
  await devin.prompt("devin-self-started")
  const devinSeen = devin.events.length
  await devin.until("the turn Devin starts on the finished subagent", () => devin.opened().length === 1)
  await devin.until("that turn to end", () => devin.session()?.status === "ready")
  const [devinOpened] = devin.opened()
  assert.ok(devinOpened.at > 0 && devinOpened.cause.durationMs >= 0, "stamped, and how long the subagent ran as this host saw it")
  assert.deepEqual({ ...devinOpened, at: 0, cause: { ...devinOpened.cause, durationMs: 0 } }, { kind: "provider-turn", reason: 'Subagent "Run the checks" completed',
    cause: { kind: "agent", outcome: "finished", name: "Run the checks", agentId: "ag1", durationMs: 0 }, body: "All checks passed.", at: 0 }, "the subagent's report is what its turn opens onto")
  assert.ok(devin.statusesSince(devinSeen).includes("running"), "the turn Devin started itself shows as running")
  assert.equal(devin.session()?.lastStop, "completed")
  const opener = devin.updates().findIndex((update) => update.kind === "provider-turn")
  const texts = (from, to) => devin.updates().slice(from, to).filter((update) => update.kind === "text").map((update) => update.text).join("")
  assert.ok(texts(opener).includes("The checks passed."), "the reply belongs to the turn it opened")
  assert.ok(!texts(0).includes("All checks passed."), "the subagent's own text stays out of the parent's turns")
  console.log("PASS: A turn Devin starts after a background subagent opens with its cause, runs, and ends on agent_stopped")

  const turnsBefore = devin.opened().length
  const updatesBefore = devin.updates().length
  await devin.prompt("devin-midturn-completion")
  await delay(150)
  assert.equal(devin.opened().length, turnsBefore, "a completion taken into the running turn opens no turn")
  const midTurn = devin.updates().slice(updatesBefore).filter((update) => update.kind === "event" && update.cause?.kind === "agent")
  assert.deepEqual(midTurn.map(({ label, cause, body }) => ({ label, cause: { ...cause, durationMs: 0 }, body })), [{ label: 'Subagent "Run the checks" completed',
    cause: { kind: "agent", outcome: "finished", name: "Run the checks", agentId: "ag1", durationMs: 0 }, body: "All checks passed." }],
    "it is the marker saved history draws for the completion Devin wrote into the turn, with the report")
  const all = devin.updates().slice(updatesBefore)
  const marked = all.findIndex((update) => update.kind === "event" && update.cause?.kind === "agent")
  const textAt = (text) => all.findIndex((update) => update.kind === "text" && update.text.includes(text))
  assert.ok(textAt("started") < marked && marked < textAt("The checks passed."), "drawn where it arrived: after what the turn said before it, before the answer to it")
  console.log("PASS: A Devin subagent that finishes while its parent's turn runs is drawn as a marker in that turn, where Devin wrote it")

  await devin.prompt("devin-self-cancelled")
  await devin.until("the cancellable turn", () => devin.opened().length === 2 && devin.session()?.status === "running")
  await devin.cancel()
  await devin.until("the cancelled turn to end", () => devin.session()?.status === "ready")
  assert.equal(devin.session()?.lastStop, "interrupted")
  console.log("PASS: Stop ends a turn Devin started itself")

  await devin.prompt("devin-subagent-stopped")
  await devin.cancel()
  await delay(200)
  assert.equal(devin.opened().length, 2, "a subagent Stop ended opens no turn")
  assert.equal(devin.session()?.status, "ready")
  await devin.prompt("unannounced")
  await delay(150)
  assert.equal(devin.opened().length, 2, "the ended announcement does not open a later turn")
  console.log("PASS: Stopping Devin's background subagent opens no turn, and leaves no announcement behind")

  /** A turn's retry and quota stop: the retry is activity while it runs, and draws no marker once it ends. */
  const retriedTurn = async (prompt) => {
    const before = devin.events.length
    await devin.prompt(prompt)
    const since = devin.events.slice(before)
    assert.deepEqual(since.flatMap((event) => event.type === "live-activity" ? [event.activity] : []),
      [{ kind: "retrying", attempt: 1, maxAttempts: 5, reason: "Stream interrupted" }])
    assert.deepEqual(since.flatMap((event) => event.type === "live-update" && event.update.kind === "event" ? [event.update] : []), [
      // Devin's quota is a usage limit, as every harness's is, with nothing more it says of the window.
      { kind: "event", label: "Turn failed", detail: "Quota exhausted", body: "You have used all of your credits.", tone: "error", limit: {} },
    ], "the failure alone is a marker; the retry that came before is the host's log's")
    return since
  }
  // On the wire: the retry, a reply, then the stop. Events in wire order say so.
  const recovered = await retriedTurn("native-devin")
  const shown = recovered.flatMap((event) => event.type === "live-activity" ? ["retry"] : event.type === "live-update" && event.update.kind === "text" && event.update.text === "Reconnected." ? ["reply"] : [])
  assert.deepEqual(shown, ["retry", "reply"], "an extension notification and the update after it reach the engine in wire order")
  // The retry, then the stop, with no reply between.
  await retriedTurn("native-devin-gave-up")
  assert.equal(devin.opened().length, 2, "a failed prompted turn opens no provider turn")
  console.log("PASS: Devin's connection retry and quota stop reach the conversation as activity and one failure marker, the retry drawing nothing once it ends")
  await devin.close()

  // The agent's first output is the prompt's receipt, and a process that dies
  // before answering reports the turn failed and disconnected in one update,
  // so the host continues it rather than recording a provider failure.
  const exiting = await conversation("provider-turn-grok")
  assert.equal(exiting.session().nativePath, undefined, "a new session has no source yet")
  written.add(exiting.session().nativeId)
  const reports = []
  const before = exiting.events.length
  await exiting.acp.prompt(exiting.session().id, "exits-mid-turn", [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: (evidence) => reports.push(evidence) })
  await exiting.until("the process exit", () => exiting.session()?.connection === "disconnected")
  assert.deepEqual(reports.slice(0, 2).map((evidence) => evidence.kind), ["submitted", "accepted"], "the first output accepted the prompt")
  assert.equal(reports[1].source, "native-echo")
  assert.equal(reports.reduce(advancePromptDelivery, { kind: "prepared" }).kind, "accepted", "the dead connection's late error cannot undo the receipt")
  const ended = exiting.events.slice(before).flatMap((event) => event.type === "live-session" && event.session.status !== "running" ? [event.session] : [])
  assert.equal(ended[0]?.status, "failed")
  assert.equal(ended[0]?.connection, "disconnected", "the turn ends with the disconnect, not as a failure of a connected provider")
  assert.equal(ended[0]?.nativePath, join(root, "located", exiting.session().nativeId),
    "the same update names the session's source, so the host can resume it before the thread list has indexed it")
  console.log("PASS: An ACP agent's first output accepts the prompt, and its process dying mid-turn ends the turn disconnected in one update that locates the session")
  written.delete(exiting.session().nativeId)
  const persisted = await conversation("provider-turn-grok")
  assert.equal(persisted.session().nativePath, undefined)
  written.add(persisted.session().nativeId)
  await persisted.prompt("unannounced")
  assert.equal(persisted.session().nativePath, join(root, "located", persisted.session().nativeId),
    "normal turn completion refreshes the admitted native source without waiting for catalog discovery or process exit")
  await persisted.close()
  console.log("PASS: ACP completion locates a source persisted after startup")
}
