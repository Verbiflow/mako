import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { RemoteCallerSchema, RemoteControl, RemoteControlHost, type RemoteSessions } from "@mako/host/control/remote-control"
import { AgentAskGate } from "@mako/host/conversations/agent-ask-gate"
import { agentAskWords } from "@mako/host/contracts/agent-ask-words"
import { accessModeId, type AccessTier } from "@mako/host/contracts/access"
import { personOnlyAsk } from "@mako/host/contracts/agent-asks"
import type { TurnWaitInput, TurnWaitResult } from "@mako/host/contracts/thread-tools"
import { WaitRuns } from "@mako/host/workspaces/wait-runs"
import { AgentsWorld } from "./lib/agents-world.ts"
import { waitStep } from "./lib/wait-step.ts"

/*
 * `wait` on a command and on a condition, through the agents engine on real processes (`npm run test:turn-waits`): each
 * wakes its Thread once with what happened, alone or beside other things; a restart, Stop, archive and move; an access
 * that asks first, allowed, refused or changed; and a command on another device, two hosts in memory.
 */

const root = mkdtempSync(join(tmpdir(), "mako-wait-scripts-"))
const holding = setInterval(() => {}, 1_000)
const step = waitStep(root)
const windows = process.platform === "win32"
const at = (name: string) => join(root, name)
const count = (name: string) => existsSync(at(name)) ? readFileSync(at(name), "utf8").length : 0
const openRuns = () => new WaitRuns({ root: at("wait-commands"), environment: async () => undefined, stopGraceMs: 500, tryMs: 2_000 })
const jobs = { every: () => {} }
let runs = openRuns()
let offset = 0
let gate: AgentAskGate

// Another of the person's devices: its host in memory, which runs what a Thread here asks of it.
const sessions: RemoteSessions = { running: () => true, start: async () => {}, stop: async () => {}, call: async () => assert.fail("no apps") }
const CommandSchema = z.record(z.string(), z.json())
let studio = new RemoteControlHost(sessions, () => "studio")
const remote = new RemoteControl({
  devices: async () => ({ current: "here", devices: [{ id: "studio-id", name: "studio", kind: "desktop", platform: "mac", lastSeenAt: new Date().toISOString(), createdAt: "2026-01-01T00:00:00Z" }] }),
  call: async (_device, _channel, args, signal) => studio.run("desktop:here", RemoteCallerSchema.parse(args[0]), CommandSchema.parse(args[1]), signal),
  caller: () => ({ thread: "thread-1", label: "Test", tier: "full" }),
  dataDir: () => root,
})

const heard = new Map<string, { text: string; at: number }[]>()
const world = new AgentsWorld({
  root,
  now: () => Date.now() + offset,
  script: async (turn) => {
    heard.set(turn.conversation, [...(heard.get(turn.conversation) ?? []), { text: turn.text, at: Date.now() }])
    return "ok"
  },
  saysMode: true,
  waitRuns: () => runs,
  deviceCall: (conversation, device, command, signal) => remote.call(conversation, device, command, signal),
  commandAsk: {
    raise: (conversation, want) => gate.ask(conversation, want).id,
    retire: (conversation) => gate.retire(conversation, "command"),
  },
})
const openGate = () => {
  gate = new AgentAskGate(world.live.asks)
  gate.runs = { command: (conversation, want, ask) => world.agents.waitAllowed(conversation, ask, want.wait) }
  gate.declined = async (conversation, want, ask) => {
    if (want.kind === "command") await world.agents.waitDeclined(conversation, ask, want.commands.map(({ command }) => command))
  }
}
openGate()
await runs.open(jobs)

type Thread = Awaited<ReturnType<AgentsWorld["apex"]>>
/** A Thread at `access`, once its harness says so: until then its access isn't known, and a wait's command is asked for. */
async function threadAt(access: AccessTier): Promise<Thread> {
  const thread = await world.apex("claude", access)
  await until("its access", () => world.live.session(thread.conversation)?.currentMode)
  return thread
}
let keys = 0
const wait = (thread: Thread, input: TurnWaitInput) => world.agents.turnWait(thread.caller, { clientKey: `key-${keys++}`, ...input })
function outcome<Of extends "armed" | "already-done" | "asked" | "cancelled">(result: TurnWaitResult, of: Of): Extract<TurnWaitResult, { outcome: Of }> {
  assert.ok("outcome" in result && result.outcome === of, JSON.stringify(result))
  // SAFETY: the outcome was just matched, which is what tells these apart.
  return result as Extract<TurnWaitResult, { outcome: Of }>
}
const refused = (result: TurnWaitResult) => {
  assert.ok("refused" in result, JSON.stringify(result))
  return result
}
async function until<T>(what: string, look: () => T | undefined | false, ms = 15_000): Promise<T> {
  const ends = Date.now() + ms
  for (;;) {
    const found = look()
    if (found) return found
    if (Date.now() > ends) throw new Error(`never: ${what}\n${JSON.stringify([...heard.values()].flat(), undefined, 1).slice(-3_000)}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}
/** The note a Thread hears of a wait, and that it hears it once. */
const note = (thread: Thread, description: string) => until(`the note of ${description}`, () => heard.get(thread.conversation)?.find(({ text }) => text.includes(`"${description}"`)))
const notes = (thread: Thread, description: string) => (heard.get(thread.conversation) ?? []).filter(({ text }) => text.includes(`"${description}"`)).length
const quiet = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const LONG = 2_000

/** Each case is a Thread of its own, so they run side by side: most of their time is a command's. */
const cases = {
  "commands and predicates follow the same routes before any item starts": async () => {
    const thread = await threadAt("full")
    // Use absent executables so even a broken gate cannot launch a real tool.
    const delegate = "./absent/codex exec check"
    const install = "./absent/crontab jobs"
    const worktree = "./absent/git worktree add ../test-routing"
    await assert.rejects(remote.call(thread.conversation, "studio", { action: "exec", cmd: delegate, cwd: root }, new AbortController().signal), /agents_start/)
    for (const on of [
      { run: worktree },
      { passes: worktree },
      { run: delegate, device: "studio" },
      { passes: install, device: "studio" },
    ]) {
      const result = refused(await wait(thread, { description: "Route", on: [{ run: step([`touch ${at("never-started")}`]) }, on] }))
      assert.match(result.why, /worktree_move|agents_start|automation/)
      assert.equal(existsSync(at("never-started")), false)
    }
  },
  "a command that ends in the turn is answered in it": async () => {
    const thread = await threadAt("full")
    const done = outcome(await wait(thread, { description: "Quick", on: [{ run: step(["say 12 passed"]) }] }), "already-done")
    assert.match(done.met[0]!, /finished, exit 0, after .*Log: .*\n {4}12 passed/)
    assert.equal(notes(thread, "Quick"), 0)
  },
  "a command wakes its Thread as it ends, with its code and output, once": async () => {
    const thread = await threadAt("full")
    const armed = outcome(await wait(thread, { description: "The tests", on: [{ run: step([`sleep ${LONG}`, "say 2 failed", `touch ${at("ended")}`, "exit 3"]) }] }), "armed")
    assert.equal(armed.endsBy, undefined, "no guessed time")
    const ended = await until("it ends", () => count("ended") && Date.now())
    const { text, at: woke } = await note(thread, "The tests")
    assert.match(text, /failed, exit 3, after \d+s\. Log: /)
    assert.match(text, /\n {4}2 failed/)
    assert.ok(woke - ended < 3_000, `woken ${woke - ended} ms after it ended`)
    process.stdout.write(`  command: woken ${woke - ended} ms after it ended\n`)
    await quiet(300)
    assert.equal(notes(thread, "The tests"), 1)
  },
  "a command something killed says so": async () => {
    if (windows) return
    const thread = await threadAt("full")
    outcome(await wait(thread, { description: "Killed", on: [{ run: `sleep 2; kill -9 $$` }] }), "armed")
    assert.match((await note(thread, "Killed")).text, /killed/)
  },
  "a condition true at once is answered in the turn": async () => {
    const thread = await threadAt("full")
    const done = outcome(await wait(thread, { description: "Now", on: [{ passes: step(["say ready"]) }] }), "already-done")
    assert.match(done.met[0]!, /passes: it passes already\n {4}ready/)
  },
  "a condition wakes its Thread once it's true": async () => {
    const thread = await threadAt("full")
    const armed = outcome(await wait(thread, { description: "The file", on: [{ passes: step([`until ${at("appears")}`]), every: 1 }] }), "armed")
    assert.ok(armed.endsBy, "one with no time of its own ends within a day")
    await quiet(1_500)
    writeFileSync(at("appears"), "")
    const appeared = Date.now()
    const { text, at: woke } = await note(thread, "The file")
    assert.match(text, /passed after/)
    assert.ok(woke - appeared < 4_000, `woken ${woke - appeared} ms after it was true`)
    process.stdout.write(`  condition: woken ${woke - appeared} ms after it came true, tried every second\n`)
  },
  "a script that can't run is refused, and one that stops running wakes its Thread": async () => {
    const thread = await threadAt("full")
    assert.match(refused(await wait(thread, { description: "Typo", on: [{ passes: "no-such-program-here" }] })).why, /couldn't run/)
    if (!windows) assert.match(refused(await wait(thread, { description: "Syntax", on: [{ run: "if then" }] })).why, /can't read/)
    if (windows) return
    // Beside a command that goes on, and all of them asked for: the error still wakes it.
    outcome(await wait(thread, { description: "Breaks", returnWhen: "all", on: [{ passes: `test -f ${at("breaks")} && exit 127; exit 1`, every: 1 }, { run: step(["sleep 60000"]) }] }), "armed")
    writeFileSync(at("breaks"), "")
    const { text } = await note(thread, "Breaks")
    assert.match(text, /it couldn't run 3 times in a row, so Mako stopped trying: exit 127/)
    assert.match(text, /Still pending: .*still running; \{job: "/)
    await runs.stopOf(thread.conversation, "the test is done with it")
  },
  "any wakes on the first and names what's still running; all waits for the last": async () => {
    const thread = await threadAt("full")
    outcome(await wait(thread, { description: "Either", on: [{ run: step([`sleep ${LONG}`, "say first"]) }, { run: step(["sleep 5000", "say second"]) }] }), "armed")
    const { text } = await note(thread, "Either")
    assert.match(text, /finished, exit 0/)
    const job = /\{job: "([^"]+)"\}/.exec(text)?.[1]
    assert.ok(job, "the other is named, to wait on again")
    outcome(await wait(thread, { description: "The other", on: [{ job }] }), "armed")
    assert.match((await note(thread, "The other")).text, /second/)
    const both = outcome(await wait(thread, { description: "Both", returnWhen: "all", on: [{ run: step([`sleep ${LONG}`, "say one"]) }, { passes: step([`until ${at("both")}`]), every: 1 }] }), "armed")
    assert.equal(both.waitsOn.length, 2)
    await quiet(LONG + 700)
    assert.equal(notes(thread, "Both"), 0, "one of two")
    writeFileSync(at("both"), "")
    assert.match((await note(thread, "Both")).text, /one[^]*passed after/)
  },
  "the same call again runs its command once": async () => {
    const thread = await threadAt("full")
    const input: TurnWaitInput = { clientKey: "again", description: "Once", on: [{ run: step([`touch ${at("once")}`, "sleep 60000"]) }] }
    const [first, second] = await Promise.all([world.agents.turnWait(thread.caller, input), world.agents.turnWait(thread.caller, input)])
    assert.equal(outcome(first, "armed").wait, outcome(second, "armed").wait)
    assert.equal(outcome(await world.agents.turnWait(thread.caller, input), "armed").wait, outcome(first, "armed").wait)
    assert.equal(count("once"), 1)
    const cancelled = outcome(await world.agents.turnWait(thread.caller, { action: "cancel" }), "cancelled")
    assert.equal(cancelled.stopped?.length, 1, "a cancel says what it stopped")
    await until("it's stopped", () => !runs.left(thread.conversation).length)
    assert.equal(outcome(await world.agents.turnWait(thread.caller, input), "cancelled").wait, cancelled.wait)
    assert.equal(count("once"), 1, "a retry after cancellation neither restarts the command nor promises a wake")
    assert.equal(notes(thread, "Once"), 0, "a cancelled wait wakes no one")
  },
  "Stop waiting, Stop and archive end the command with the wait": async () => {
    for (const end of ["person", "stop", "archive"] as const) {
      const thread = await threadAt("full")
      const armed = outcome(await wait(thread, { description: `Ended by ${end}`, on: [{ run: step(["sleep 4000", `touch ${at(end)}`]) }, { passes: step([`touch ${at(`${end}-tries`)}`, "exit 1"]), every: 1 }] }), "armed")
      if (end === "person") assert.ok(world.agents.stopWaiting(thread.conversation, armed.wait))
      else if (end === "stop") world.agents.threadStopped(thread.conversation, "stop")
      else await world.agents.archived(thread.conversation)
      await until("it's stopped", () => !runs.left(thread.conversation).length)
      const tries = count(`${end}-tries`)
      await quiet(1_500)
      assert.ok(count(`${end}-tries`) <= tries + 1, "the condition is tried no more")
      assert.equal(notes(thread, `Ended by ${end}`), 0)
    }
    await quiet(1_500)
    for (const end of ["person", "stop", "archive"]) assert.equal(count(end), 0, `${end}: the command ended with its wait`)
  },
  "a move ends it, and one that didn't happen goes on": async () => {
    const thread = await threadAt("full")
    const input: TurnWaitInput = { description: "Moving", returnWhen: "all", on: [{ run: step(["sleep 60000"]) }, { passes: step([`until ${at("moved")}`]), every: 1 }] }
    outcome(await wait(thread, input), "armed")
    const since = Date.now() - 1
    assert.match(world.agents.waitsDeparting(thread.conversation, since)[0]!, /ended when this Thread moved here/)
    await until("it's stopped", () => !runs.left(thread.conversation).length)
    world.agents.waitsStayed(thread.conversation, since)
    writeFileSync(at("moved"), "")
    assert.match((await note(thread, "Moving")).text, /its Thread moved to another device[^]*passed after/)
  },
  "an access that asks: nothing runs until the person allows it": async () => {
    const thread = await threadAt("ask")
    const command = step([`touch ${at("asked")}`, `sleep ${LONG}`, "say allowed"])
    const asked = outcome(await wait(thread, { description: "With leave", on: [{ run: command }] }), "asked")
    const [ask] = gate.open(thread.conversation)
    assert.equal(ask?.id, asked.ask)
    assert.ok(agentAskWords(ask!.want, "Claude").detail.includes(command), "its card shows the command whole")
    assert.ok(command.length > 100 && personOnlyAsk(ask!.want), "one a line cuts short is the person's alone")
    await quiet(300)
    assert.equal(count("asked"), 0)
    await gate.answer(thread.conversation, asked.ask, true)
    assert.equal(count("asked"), 1)
    assert.match((await note(thread, "With leave")).text, /exit 0[^]*allowed/)
    // One over as soon as it's allowed has no wait to wake from: it's told.
    const quick = outcome(await wait(thread, { description: "Quick leave", on: [{ passes: step(["say yes"]) }] }), "asked")
    await gate.answer(thread.conversation, quick.ask, true)
    assert.match((await note(thread, "Quick leave")).text, /over already[^]*yes/)
  },
  "declined, retired, or an access that runs nothing": async () => {
    const thread = await threadAt("edits")
    const asked = outcome(await wait(thread, { description: "Without leave", on: [{ run: step([`touch ${at("declined")}`]) }] }), "asked")
    await gate.answer(thread.conversation, asked.ask, false)
    await until("the refusal", () => heard.get(thread.conversation)?.some(({ text }) => text.includes("didn't allow")))
    assert.equal(count("declined"), 0)
    outcome(await wait(thread, { description: "Stopped first", on: [{ run: step([`touch ${at("declined")}`]) }] }), "asked")
    world.agents.threadStopped(thread.conversation, "stop")
    assert.deepEqual(gate.open(thread.conversation), [], "a stopped Thread asks for nothing")
    for (const access of ["plan", "chat"] as const) {
      const none = await threadAt(access)
      assert.equal(refused(await wait(none, { description: "No", on: [{ run: step([`touch ${at("declined")}`]) }] })).refused, "access")
      assert.equal(refused(await wait(none, { description: "No", on: [{ passes: step([`touch ${at("declined")}`]) }] })).refused, "access")
    }
    assert.equal(count("declined"), 0)
    assert.equal(refused(await world.agents.turnWait({ kind: "person" }, { conversation: thread.conversation, description: "No", on: [{ run: step([]) }] })).refused, "access")
  },
  "an access lowered meanwhile ends a condition it no longer allows": async () => {
    const thread = await threadAt("full")
    outcome(await wait(thread, { description: "Lowered", on: [{ passes: step([`touch ${at("lowered")}`, "exit 1"]), every: 1 }] }), "armed")
    await world.live.setMode(thread.conversation, accessModeId("ask"))
    assert.match((await note(thread, "Lowered")).text, /access changed to ask, which doesn't let it run/)
    assert.equal(count("lowered"), 1, "tried at full access alone")
    // One the person allowed goes on while their Thread still may run commands.
    const allowed = outcome(await wait(thread, { description: "Allowed", on: [{ passes: step([`until ${at("allowed")}`]), every: 1 }] }), "asked")
    await gate.answer(thread.conversation, allowed.ask, true)
    writeFileSync(at("allowed"), "")
    assert.match((await note(thread, "Allowed")).text, /passed after/)
  },
  "a time alone that guesses at work is told of both": async () => {
    const thread = await threadAt("full")
    assert.match(outcome(await wait(thread, { description: "Waiting for the build", seconds: 300 }), "armed").next, /\{run: "npm test"\}/)
    assert.doesNotMatch(outcome(await wait(thread, { description: "Until tomorrow morning", seconds: 300 }), "armed").next, /run:/)
    // Bounds, checked before anything runs.
    const touch = step([`touch ${at("bounds")}`])
    for (const bad of [{ seconds: 0 }, { at: "2001-01-01T00:00:00Z" }, { seconds: 8 * 24 * 60 * 60 }])
      refused(await wait(thread, { description: "Bad time", on: [{ run: touch }], ...bad }))
    refused(await wait(thread, { description: "Too often", on: [{ passes: touch, every: 0.1 }] }))
    refused(await wait(thread, { description: "Too long", on: [{ run: "x".repeat(5_000) }] }))
    refused(await wait(thread, { description: "No folder", on: [{ run: touch, cwd: "nowhere" }] }))
    refused(await wait(thread, { description: "No Fin", on: [{ run: touch }, { fin: "ghost" }] }))
    refused(await wait(thread, { description: "No job", on: [{ job: "11111111-1111-4111-8111-111111111111" }] }))
    assert.equal(count("bounds"), 0)
  },
  "a time guessed for the harness's own command ends as that command wakes its agent": async () => {
    const own = (thread: Thread, kind: "working" | "completed") =>
      world.live.observe({ type: "live-agent", id: thread.conversation, agent: { nativeId: "own-tests", title: "npm test", work: "command", background: true, stoppable: true, state: { kind } } })
    const starts = (thread: Thread, status: "running" | "ready") =>
      world.live.observe({ type: "live-session", session: { ...world.live.snapshot(thread.conversation)!.session, status } })
    const armedAfterOwnTurn = async (input: Omit<TurnWaitInput, "action">, ends = true) => {
      const thread = await threadAt("full")
      own(thread, "working")
      const armed = outcome(await wait(thread, input), "armed")
      if (ends) own(thread, "completed")
      starts(thread, "running")
      const stands = world.store.armedTurnWaitOf(thread.conversation)?.id === armed.wait
      starts(thread, "ready")
      return stands
    }
    assert.equal(await armedAfterOwnTurn({ description: "Waiting for the tests", seconds: 300 }), false, "one finished command, one wake")
    assert.equal(await armedAfterOwnTurn({ description: "Waiting for the tests", seconds: 300 }, false), true, "it still runs, so something else woke the agent")
    assert.equal(await armedAfterOwnTurn({ description: "Until tomorrow morning", seconds: 300 }), true, "a time that names no work")
    assert.equal(await armedAfterOwnTurn({ description: "Waiting for the tests", on: [{ passes: step([`until ${at("own-never")}`]) }] }), true, "something of its own to wait on")
  },
  "a command its agent's own shell runs already isn't started again": async () => {
    const command = step([`touch ${at("twice")}`])
    const running = await threadAt("full")
    const block = async (status: "running" | "completed") => {
      world.live.observe({ type: "live-update", id: running.conversation, update: { kind: "tool", id: "own-shell", title: "Run it", name: "Bash", status, input: JSON.stringify({ command }) } })
      await until("its call shows", () => world.live.snapshot(running.conversation)?.blocks.some((each) => each.type === "tool" && each.id === "own-shell" && each.status === status))
    }
    await block("running")
    assert.match(refused(await wait(running, { description: "Twice", on: [{ run: command }] })).why, /is running already, started in your shell/)
    await block("completed")
    const kept = await threadAt("full")
    world.live.observe({ type: "live-agent", id: kept.conversation, agent: { nativeId: "kept", title: "Run it", detail: command, work: "command", background: true, stoppable: true, state: { kind: "working" } } })
    assert.match(refused(await wait(kept, { description: "Twice", on: [{ run: command }] })).why, /is running already/)
    assert.equal(count("twice"), 0)
    // Over, it may run again.
    assert.ok("outcome" in await wait(running, { description: "Again", on: [{ run: command }] }))
    // One a wait of its own runs is waited on, never run beside itself.
    const slow = step(["sleep 3000", `touch ${at("beside")}`])
    const [first, second] = [outcome(await wait(running, { description: "First", on: [{ run: slow }] }), "armed"), outcome(await wait(running, { description: "Second", on: [{ run: slow }] }), "armed")]
    const jobOf = (id: string) => world.store.turnWait(id)?.items.map((item) => (item.kind === "process" ? item.job : undefined))
    assert.deepEqual(jobOf(second.wait), jobOf(first.wait))
    await note(running, "Second")
    assert.equal(count("beside"), 1)
  },
  "a command and a condition on another device": async () => {
    if (windows) return
    const thread = await threadAt("full")
    const armed = outcome(await wait(thread, { description: "The other Mac", on: [{ run: `sleep 2; echo built; touch ${at("built")}; exit 5`, device: "studio", cwd: root }] }), "armed")
    assert.match(armed.waitsOn[0]!, / on studio$/)
    const built = await until("it's built", () => count("built") === 0 && existsSync(at("built")) && Date.now())
    const { text, at: woke } = await note(thread, "The other Mac")
    assert.match(text, /failed, exit 5, after \d+s\n {4}built/)
    process.stdout.write(`  another device: woken ${woke - built} ms after it ended\n`)
    // Below full access, each command there is asked of the person there: one tried over and over isn't.
    const asks = await threadAt("ask")
    assert.match(refused(await wait(asks, { description: "No", on: [{ passes: "true", device: "studio" }] })).why, /Below full access/)
    const cancelled = outcome(await wait(thread, { description: "Stopped there", on: [{ run: `sleep 3; touch ${at("there")}`, device: "studio", cwd: root }] }), "armed")
    assert.ok(cancelled.wait)
    await world.agents.turnWait(thread.caller, { action: "cancel" })
    await quiet(3_500)
    assert.equal(existsSync(at("there")), false, "a cancel ends it there too")
    outcome(await wait(thread, { description: "Seen there", on: [{ passes: "echo up", device: "studio", cwd: root }] }), "already-done")
  },
} satisfies Record<string, () => Promise<void>>

try {
  let failed = 0
  await Promise.all(Object.entries(cases).map(([name, run]) => run().then(() => process.stdout.write(`${name}\n`), (error: Error) => {
    failed += 1
    process.stdout.write(`FAILED ${name}\n${error.stack}\n`)
  })))
  assert.equal(failed, 0)

  // The host stops mid-wait: the command goes on, the condition is tried again, and each wakes its Thread once.
  const [command, condition, over] = [await threadAt("full"), await threadAt("full"), await threadAt("full")]
  outcome(await wait(command, { description: "Across a restart", on: [{ run: step(["sleep 6000", "say survived", "exit 2"]) }] }), "armed")
  outcome(await wait(condition, { description: "True after it", on: [{ passes: step([`until ${at("after")}`]), every: 1 }] }), "armed")
  outcome(await wait(over, { description: "Ended meanwhile", on: [{ run: step([`sleep ${LONG}`, "say meanwhile"]) }] }), "armed")
  runs.close()
  await world.close()
  await quiet(1_500)
  runs = openRuns()
  world.open()
  openGate()
  await runs.open(jobs)
  writeFileSync(at("after"), "")
  assert.match((await note(over, "Ended meanwhile")).text, /exit 0[^]*meanwhile/)
  assert.match((await note(condition, "True after it")).text, /passed after/)
  assert.match((await note(command, "Across a restart")).text, /failed, exit 2[^]*survived/)
  process.stdout.write("a restart: the command goes on, the condition is tried again, one that ended meanwhile is told\n")

  // The other device's Mako starts again: its commands are gone, and the wait says so rather than waiting for good.
  if (!windows) {
    const gone = await threadAt("full")
    assert.match(refused(await wait(gone, { description: "None", on: [{ job: "none", device: "studio" }] })).why, /No such command/)
    outcome(await wait(gone, { description: "Lost there", on: [{ run: "sleep 5", device: "studio", cwd: root }] }), "armed")
    studio.close()
    studio = new RemoteControlHost(sessions, () => "studio")
    assert.match((await note(gone, "Lost there")).text, /studio no longer has its exit code or output/)
  }

  // A condition's time runs out with its last try.
  const never = await threadAt("full")
  outcome(await wait(never, { description: "Never true", seconds: 3, on: [{ passes: step(["say 7 left", "exit 1"]), every: 1 }] }), "armed")
  assert.match((await note(never, "Never true")).text, /its time ran out[^]*last try: exit 1, 7 left/)
  await quiet(300)
  assert.equal(notes(never, "Never true"), 1)
} finally {
  await world.close().catch(() => undefined)
  runs.close()
  studio.close()
  clearInterval(holding)
  rmSync(root, { recursive: true, force: true })
}
