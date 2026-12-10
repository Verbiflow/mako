import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AgentsListResult } from "@mako/host/contracts/agent-tools"
import { FROM_AGENTS } from "@mako/host/contracts/children"
import { AgentsWorld, type Script } from "./lib/agents-world.ts"

/**
 * The two ways an Apex and its Fins can talk themselves into the ground (`npm run test:comms-storm`), on a scratch host
 * with every harness a scripted model:
 *
 * - **Interruption.** An Apex busy on a long turn while 30 Fins finish around it. How often is it steered while it
 *   works, how much of its turn runs uninterrupted, how many turns does it take once free, and how long does the
 *   longest result wait to reach it?
 * - **Backlog.** A Fin busy on a long turn while its Apex, the person and Mako each leave it something. How many turns
 *   does it take to hear all of it once free, and does each message arrive exactly once?
 * - **Inbox.** An Apex busy on a turn while the person writes to it and a Fin finishes. How many turns does it take to
 *   hear both once free?
 * - **Check-in.** An Apex with 30 Fins checks in twice, one Fin having reported between: what share of the first
 *   check-in's characters does the second cost, in `agents_list` and in the front door's note?
 *
 * Each measure is held to a target (`INVARIANTS`). Where Mako doesn't meet one yet, `EXPECTED_FAILING` says so, and the
 * test fails if a target's result differs from what's expected, either way: a change that meets one flips it here.
 * Every number goes to `BENCH {…}` on stdout and to `$COMMS_STORM_OUT` when set, so a PR can quote before and after.
 */

const FINS = 30
/** How long the Apex's own turn runs while its Fins finish: the storm happens inside it. */
const APEX_TURN_MS = 45_000
/** The Fins finish spread over this much of the Apex's turn. */
const SPREAD_MS = 30_000
/** After the Apex's turn ends, how long the bench watches it take what waited. */
const AFTER_MS = 20_000
/** The shortest stretch of a turn that counts as time to think, uninterrupted. */
const THINK_MS = 10_000

type Invariant = "apexSteersPerMinute" | "apexThinkShare" | "apexTurnsAfter" | "resultWaitMaxMs" | "finBacklogTurnsNoPerson" | "finBacklogTurns" | "apexInboxTurns" |
  "neededResultWaitMs" | "paceTurns" | "paceTurnsMaxMinute" | "unneededHeld" | "waitedOneTurn" | "allWaitHeldFirst" | "afterStartMs" | "afterResultHeld" | "checkInListShare" | "checkInNoteShare"
type Bound = { max: number } | { min: number }
interface Measure { name: Invariant; value: number; target: string; ok: boolean }

const INVARIANTS = {
  /** Unrequested steers into the Apex's running turn per minute of it. */
  apexSteersPerMinute: { max: 1 },
  /** The share of the Apex's running turn spent in uninterrupted stretches of at least `THINK_MS`. */
  apexThinkShare: { min: 0.8 },
  /**
   * Turns the Apex takes in the `AFTER_MS` once its own turn ends: the storm's results should be one digest, one turn.
   * Two leaves room for a straggler a slow runner finishes after the turn ends, which goes as a digest of its own; a
   * rate over 20 s read one turn as 3 a minute, at its limit (CI, 2026-11-16).
   */
  apexTurnsAfter: { max: 2 },
  /** The longest any Fin's result waits between its report and the Apex hearing it, in ms. */
  resultWaitMaxMs: { max: APEX_TURN_MS + 5_000 },
  /** Turns a Fin takes, once its long turn ends, to hear what its Apex and Mako left it meanwhile. */
  finBacklogTurnsNoPerson: { max: 1 },
  /** And with the person's message among them. */
  finBacklogTurns: { max: 1 },
  /** Turns an Apex takes, once its turn ends, to hear the person's message and a Fin's result that came meanwhile. */
  apexInboxTurns: { max: 1 },
  /**
   * The longest a result its Apex needs now waits for it, in ms, while other results are held for the Fins still at
   * work: one a wait names, the last of an all-wait, one answering the Apex's message, one the person watches arrive.
   * Within the burst's window and a turn's start, never the hold.
   */
  neededResultWaitMs: { max: 5_000 },
  /**
   * The Apex's turns while its eight Fins finish around it: one for the first result, one for each result it needed
   * (the waited one, the all-wait's last, the answer, the watched one) and one for the last Fin's. Each needed result
   * carries what was held before it, so none is a turn of its own.
   */
  paceTurns: { max: 6 },
  /** The most of those turns in any minute: within the minute's budget (`WAKES_PER_MINUTE`). */
  paceTurnsMaxMinute: { max: 6 },
  /** 1 when the results it didn't need were still held for the others, and went together with the last one's. */
  unneededHeld: { min: 1 },
  /** 1 when a waited-for result, the wait's note and what was held reached the Apex as one turn. */
  waitedOneTurn: { min: 1 },
  /** 1 when the first result of an all-wait was held for the wait, and went with the result that ended it. */
  allWaitHeldFirst: { min: 1 },
  /** From a Fin's result to the first turn of the Fin started `after` it, in ms: Mako's to start, never the digest's. */
  afterStartMs: { max: 2_000 },
  /** 1 when that result, which asks its Apex nothing, stayed held for the Fins still at work meanwhile. */
  afterResultHeld: { min: 1 },
  /** A second `agents_list` (with the first's mark) as a share of the first's characters, one Fin of 30 changed. */
  checkInListShare: { max: 0.25 },
  /** The front door's second note as a share of the first's characters, one Fin of 30 changed. */
  checkInNoteShare: { max: 0.5 },
} satisfies Record<Invariant, Bound>

/**
 * What Mako doesn't meet yet, each with a ceiling it mustn't get worse than: each later PR that meets a target removes
 * it, or tightens its ceiling, and the test then holds it there.
 */
const EXPECTED_FAILING = new Map<Invariant, Bound>()

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(what: string, done: () => boolean, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await delay(20)
  }
}

const root = mkdtempSync(join(tmpdir(), "mako-comms-storm-"))
const measures: Measure[] = []
const record = (name: Invariant, value: number) => {
  const bound: Bound = INVARIANTS[name]
  const ok = "max" in bound ? value <= bound.max : value >= bound.min
  measures.push({ name, value: Math.round(value * 1000) / 1000, target: "max" in bound ? `≤ ${bound.max}` : `≥ ${bound.min}`, ok })
}

/** An Apex on a harness that takes steers at a step, busy for `APEX_TURN_MS` while 30 Fins report done, spread out. */
async function interruption(): Promise<void> {
  const finished = new Map<string, number>()
  const fins = new Set<string>()
  // The Fins' finishes start together when the bench releases them, once the Apex's long turn runs: a Fin finishing
  // early would wake an idle Apex and measure nothing.
  let release: () => void = () => {}
  const released = new Promise<void>((resolve) => { release = resolve })
  const script: Script = async (turn) => {
    if (fins.has(turn.conversation) || turn.text.includes("You're fin:")) {
      fins.add(turn.conversation)
      const part = /Part (\d+)/.exec(turn.text)?.[1]
      if (!part) return "ok"
      await released
      await delay((Number(part) / FINS) * SPREAD_MS)
      finished.set(part, Date.now())
      return `Done: part ${part} checked.`
    }
    if (turn.text.includes("Long work")) await turn.world.hold(turn.conversation)
    return "Noted."
  }
  const world = new AgentsWorld({ root: join(root, "interruption"), script, finLimit: () => 64, steering: { claude: { lands: "step", hears: "at its next step" } } })
  try {
    const apex = await world.apex("claude", "full")
    for (let index = 1; index <= FINS; index += 1) {
      const started = await world.agents.start(apex.caller, { brief: { objective: `Part ${index}: check it.` }, harness: "codex", name: `part-${index}`, clientKey: `p${index}`, cwd: world.root })
      assert.ok(!("refused" in started), JSON.stringify(started))
    }
    world.say(apex.conversation, "Long work: plan the release.")
    await until("the Apex's long turn", () => world.live.session(apex.conversation)?.status === "running")
    const running = world.live.snapshot(apex.conversation)?.requests.filter((request) => request.status === "dispatching") ?? []
    assert.ok(running.length === 1 && running[0]!.text.includes("Long work"), `the Apex's running turn is its long work: ${JSON.stringify(running.map((request) => request.text.slice(0, 80)))}`)
    const began = Date.now()
    release()
    await delay(APEX_TURN_MS)
    const ended = Date.now()
    world.release(apex.conversation)
    await delay(AFTER_MS)
    await world.settle(500, 60_000, "ignore")

    const steers = world.steers.filter((steer) => steer.conversation === apex.conversation && steer.at >= began && steer.at <= ended).map((steer) => steer.at)
    record("apexSteersPerMinute", steers.length / ((ended - began) / 60_000))
    // The turn split at each steer: the share spent in stretches long enough to think in.
    const cuts = [began, ...steers, ended]
    let thinking = 0
    for (let index = 1; index < cuts.length; index += 1) if (cuts[index]! - cuts[index - 1]! >= THINK_MS) thinking += cuts[index]! - cuts[index - 1]!
    record("apexThinkShare", thinking / (ended - began))
    const apexTurns = world.prompts.filter((prompt) => prompt.conversation === apex.conversation && prompt.at > ended && prompt.at <= ended + AFTER_MS)
    record("apexTurnsAfter", apexTurns.length)
    // Each part's result: when the Apex first heard it, by a turn or a steer.
    const heard = [...world.prompts.filter((prompt) => prompt.conversation === apex.conversation), ...world.steers.filter((steer) => steer.conversation === apex.conversation)]
      .filter((entry) => entry.text.includes(FROM_AGENTS))
    let longest = 0
    for (const [part, at] of finished) {
      const first = heard.filter((entry) => entry.text.includes(`"part-${part}"`)).map((entry) => entry.at).sort((left, right) => left - right)[0]
      assert.ok(first !== undefined, `part ${part}'s result reached its Apex`)
      longest = Math.max(longest, first - at)
    }
    assert.equal(finished.size, FINS, "every Fin finished")
    record("resultWaitMaxMs", longest)
  } finally {
    await world.close()
  }
}

/** A Fin busy on a long turn while its Apex sends three messages, the person writes in its Thread and Mako leaves a note. */
async function backlog(): Promise<void> {
  const fins = new Set<string>()
  const script: Script = async (turn) => {
    if (fins.has(turn.conversation) && turn.text.includes("Long work")) await turn.world.hold(turn.conversation)
    return "ok"
  }
  const world = new AgentsWorld({ root: join(root, "backlog"), script })
  try {
    const apex = await world.apex("claude", "full")
    /** A Fin on a long turn, left three messages by its Apex, maybe one by the person, and Mako's note; its turns after. */
    const run = async (name: string, person: boolean) => {
      const started = await world.agents.start(apex.caller, { brief: { objective: "Build the thing." }, harness: "codex", name, clientKey: name, cwd: world.root })
      assert.ok(!("refused" in started) && started.conversation)
      const fin = started.conversation!
      fins.add(fin)
      await world.settle(300, 20_000, "ignore")
      world.say(fin, "Long work: the migration.")
      await until("the Fin's long turn", () => world.live.session(fin)?.status === "running")
      const words = ["Apex one: also the docs.", "Apex two: skip the changelog.", "Apex three: land after #12."]
      for (const [index, text] of words.entries()) {
        const sent = await world.agents.send(apex.caller, { to: name, text, clientKey: `${name}-${index}` })
        assert.ok(!("refused" in sent), JSON.stringify(sent))
      }
      if (person) world.say(fin, "Person: use the staging database.")
      world.live.submit(fin, randomUUID(), "Mako: your wait on fin:docs ended: it finished.", [], undefined, undefined, undefined, { kind: "service", name: "turn-wait" })
      const before = world.prompts.filter((prompt) => prompt.conversation === fin).length
      world.release(fin)
      await world.settle(500, 30_000, "ignore")
      const turns = world.prompts.filter((prompt) => prompt.conversation === fin).slice(before)
      for (const text of [...words, ...person ? ["Person: use the staging database."] : [], "Mako: your wait on fin:docs ended"])
        assert.equal(turns.filter((turn) => turn.text.includes(text)).length, 1, `${text} reached ${name} exactly once`)
      return turns.length
    }
    record("finBacklogTurnsNoPerson", await run("builder", false))
    record("finBacklogTurns", await run("tester", true))
  } finally {
    await world.close()
  }
}

/** An Apex on a turn while the person writes to it and one of its Fins finishes: its turns once free. */
async function inbox(): Promise<void> {
  let release: () => void = () => {}
  const released = new Promise<void>((resolve) => { release = resolve })
  let finished = false
  const script: Script = async (turn) => {
    if (turn.text.includes("You're fin:")) {
      await released
      finished = true
      return "Done: the schema checked."
    }
    if (turn.text.includes("Long work")) await turn.world.hold(turn.conversation)
    return "Noted."
  }
  const world = new AgentsWorld({ root: join(root, "inbox"), script })
  try {
    const apex = await world.apex("claude", "full")
    const started = await world.agents.start(apex.caller, { brief: { objective: "Check the schema." }, harness: "codex", name: "schema", clientKey: "schema", cwd: world.root })
    assert.ok(!("refused" in started), JSON.stringify(started))
    world.say(apex.conversation, "Long work: plan the release.")
    await until("the Apex's long turn", () => world.live.session(apex.conversation)?.status === "running")
    const person = "Person: ship it after the review."
    world.say(apex.conversation, person)
    release()
    await until("the Fin's result in its Apex's queue", () => finished && Boolean(world.live.snapshot(apex.conversation)?.requests.some((request) => request.digest && request.text.includes("the schema checked"))))
    const before = world.prompts.filter((prompt) => prompt.conversation === apex.conversation).length
    world.release(apex.conversation)
    await world.settle(500, 30_000, "ignore")
    const turns = world.prompts.filter((prompt) => prompt.conversation === apex.conversation).slice(before)
    // The Fin's result by its digest's header: the person's turn also carries the roster, which quotes its last report.
    for (const text of [person, FROM_AGENTS]) assert.equal(turns.filter((turn) => turn.text.includes(text)).length, 1, `${text} reached the Apex exactly once`)
    assert.ok(turns.some((turn) => turn.text.includes(FROM_AGENTS) && turn.text.includes("the schema checked")), "the digest carried the Fin's result")
    record("apexInboxTurns", turns.length)
  } finally {
    await world.close()
  }
}

/** How long results that ask nothing are held in `needed`: the five minutes scaled down, so a held result shows as one. */
const NEEDED_HOLD_MS = 60_000
/** How long `needed` watches for a result it expects held, to say it wasn't heard. */
const HELD_LOOK_MS = 3_000

/**
 * An idle Apex with eight Fins finishing a few seconds apart, the results that ask nothing held for the others
 * (`HOLD_RESULTS_MS`, here `NEEDED_HOLD_MS`). Some of them its Apex needs now: one it waits on, the last of two it
 * waits on together, one answering the message it sent, one finishing while the person looks at its Thread. Each of
 * those should reach it within seconds; the rest should stay held and go together. Measured: the longest a needed
 * result waits, the Apex's turns over the run and in its busiest minute, and whether the ones it didn't need were
 * still held.
 */
async function needed(): Promise<void> {
  const PACE = 8
  const finished = new Map<string, number>()
  const gates = new Map<string, () => void>()
  const opened = new Map<string, Promise<void>>()
  const gate = (key: string) => {
    if (!opened.has(key)) opened.set(key, new Promise<void>((resolve) => gates.set(key, resolve)))
    return opened.get(key)!
  }
  const open = (key: string) => {
    gate(key)
    gates.get(key)!()
  }
  const fins = new Set<string>()
  const script: Script = async (turn) => {
    if (fins.has(turn.conversation) || turn.text.includes("You're fin:")) {
      fins.add(turn.conversation)
      if (turn.text.includes("Second pass")) {
        await gate("1b")
        finished.set("1b", Date.now())
        return "Done: part 1 second pass, the cache key fixed."
      }
      const part = /Part (\d+)/.exec(turn.text)?.[1]
      if (!part) return "ok"
      await gate(part)
      finished.set(part, Date.now())
      return `Done: part ${part} checked.`
    }
    return "Noted."
  }
  const world = new AgentsWorld({ root: join(root, "needed"), script, finLimit: () => 64, holdMs: NEEDED_HOLD_MS })
  try {
    const apex = await world.apex("claude", "full")
    for (let index = 1; index <= PACE; index += 1) {
      const started = await world.agents.start(apex.caller, { brief: { objective: `Part ${index}: check it.` }, harness: "codex", name: `pace-${index}`, clientKey: `n${index}`, cwd: world.root })
      assert.ok(!("refused" in started), JSON.stringify(started))
    }
    await until("every Fin at work", () => fins.size === PACE)
    /** The Apex's turn, if one runs, is over and nothing waits to start its next: its Fins stay at work meanwhile. */
    const apexAtRest = async () => {
      await delay(300)
      await until("the Apex at rest", () => world.live.session(apex.conversation)?.status !== "running" && !world.live.snapshot(apex.conversation)?.requests.some((request) => request.status === "dispatching"))
    }
    await apexAtRest()
    const began = Date.now()
    const apexTurns = () => world.prompts.filter((prompt) => prompt.conversation === apex.conversation && prompt.at >= began)
    /** When the Apex first took a turn whose words name `label`, after `since`. */
    const heardAt = (label: string, since: number) => apexTurns().find((prompt) => prompt.at >= since && prompt.text.includes(label))
    const latencies: Record<string, number> = {}
    /** Opens `key`'s gate and waits for the Apex to hear `label`: how long that took from the Fin's result. */
    const neededResult = async (name: string, key: string, label: string): Promise<string> => {
      const since = Date.now()
      open(key)
      await until(`the Apex hearing ${label}`, () => heardAt(label, since) !== undefined, NEEDED_HOLD_MS + 30_000)
      const turn = heardAt(label, since)!
      latencies[name] = turn.at - finished.get(key)!
      return turn.text
    }
    /** Opens `key`'s gate and checks the Apex doesn't hear `label` for `HELD_LOOK_MS`: held for the others. */
    const heldResult = async (key: string, label: string): Promise<boolean> => {
      const since = Date.now()
      open(key)
      await until(`part ${key}'s result`, () => finished.has(key))
      await delay(HELD_LOOK_MS)
      return heardAt(label, since) === undefined
    }
    // The first result of a run wakes the Apex at once; the next, asking nothing, is held for the six still at work.
    await neededResult("first", "1", `"pace-1"`)
    await apexAtRest()
    const heldSecond = await heldResult("2", `"pace-2"`)
    // A wait on one Fin: its result reaches the Apex at once, with what was held and the wait's note, as one turn.
    const armed = await world.agents.turnWait(apex.caller, { on: [{ fin: "pace-3" }], description: "Waiting for pace 3", clientKey: "w3" })
    assert.ok("outcome" in armed && armed.outcome === "armed", JSON.stringify(armed))
    const waitedTurn = await neededResult("waited", "3", `"pace-3"`)
    const waitTurns = apexTurns().filter((prompt) => prompt.text.includes(`"pace-3"`) || prompt.text.includes("Waiting for pace 3")).length
    await apexAtRest()
    // A wait on two together: the first of them isn't what it waits for, the second is.
    const both = await world.agents.turnWait(apex.caller, { on: [{ fin: "pace-4" }, { fin: "pace-5" }], returnWhen: "all", description: "Waiting for pace 4 and 5", clientKey: "w45" })
    assert.ok("outcome" in both && both.outcome === "armed", JSON.stringify(both))
    const heldFirstOfAll = await heldResult("4", `"pace-4"`)
    const allTurn = await neededResult("allWait", "5", `"pace-5"`)
    await apexAtRest()
    // The Apex sends a Fin that finished more work, expecting an answer: that answer is what it waits for.
    const sent = await world.agents.send(apex.caller, { to: "pace-1", text: "Second pass: recheck the cache key.", clientKey: "again", expects: "answer" })
    assert.ok(!("refused" in sent), JSON.stringify(sent))
    await until("pace-1's second pass under way", () => world.prompts.some((prompt) => prompt.text.includes("Second pass")))
    await neededResult("answer", "1b", "second pass")
    await apexAtRest()
    // The person looks at the Apex's Thread: a result reaches it within the burst's window.
    world.agents.threadWatched("window-1", apex.conversation, true)
    await neededResult("watched", "6", `"pace-6"`)
    world.agents.threadWatched("window-1", apex.conversation, false)
    await apexAtRest()
    // Nobody looks and nothing waits: the next is held again, and goes with the last Fin's.
    const heldSeventh = await heldResult("7", `"pace-7"`)
    const lastTurn = await neededResult("last", "8", `"pace-8"`)
    const ended = Date.now()
    await world.settle(500, 30_000, "ignore")
    const times = apexTurns().filter((prompt) => prompt.at <= ended).map((prompt) => prompt.at)
    const turns = times.length
    const minutes = (ended - began) / 60_000
    const busiestMinute = Math.max(0, ...times.map((at) => times.filter((other) => other >= at && other < at + 60_000).length))
    const needs = ["waited", "allWait", "answer", "watched"].map((name) => latencies[name] ?? Infinity)
    const summary = {
      latencies, turns, busiestMinute, minutes: Math.round(minutes * 100) / 100,
      heldSecond, heldFirstOfAll, heldSeventh,
      waitedCarriesHeld: waitedTurn.includes(`"pace-2"`), waitTurns,
      allCarriesFirst: allTurn.includes(`"pace-4"`), lastCarriesHeld: lastTurn.includes(`"pace-7"`),
    }
    console.log(`NEEDED ${JSON.stringify(summary)}`)
    record("neededResultWaitMs", Math.max(...needs))
    record("paceTurns", turns)
    record("paceTurnsMaxMinute", busiestMinute)
    record("unneededHeld", Number(heldSecond && heldSeventh && summary.lastCarriesHeld))
    record("waitedOneTurn", Number(waitTurns === 1 && summary.waitedCarriesHeld))
    record("allWaitHeldFirst", Number(heldFirstOfAll && summary.allCarriesFirst))
  } finally {
    await world.close()
  }
}

/**
 * A Fin started `after` another: Mako starts it the moment the one before finishes, whatever its Apex hears when. That
 * result asks the Apex nothing (the next step started by itself), so it stays held for the Fins still at work like any
 * other. Measured: how long from the result to the next Fin's first turn, and that the result was still held then.
 */
async function afterChain(): Promise<void> {
  const gates = new Map<string, () => void>()
  const opened = new Map<string, Promise<void>>()
  const gate = (key: string) => {
    if (!opened.has(key)) opened.set(key, new Promise<void>((resolve) => gates.set(key, resolve)))
    return opened.get(key)!
  }
  const open = (key: string) => {
    gate(key)
    gates.get(key)!()
  }
  const finished = new Map<string, number>()
  const started = new Map<string, number>()
  const script: Script = async (turn) => {
    const part = /Step (\w+)/.exec(turn.text)?.[1]
    if (!part) return "Noted."
    if (!started.has(part)) started.set(part, Date.now())
    await gate(part)
    finished.set(part, Date.now())
    return `Done: step ${part} finished.`
  }
  const world = new AgentsWorld({ root: join(root, "after"), script, finLimit: () => 64, holdMs: NEEDED_HOLD_MS })
  try {
    const apex = await world.apex("claude", "full")
    for (const [name, after] of [["slow"], ["first"], ["base"], ["next", "base"]] as const) {
      const begun = await world.agents.start(apex.caller, { brief: { objective: `Step ${name}: do it.` }, harness: "codex", name, clientKey: name, cwd: world.root, ...(after && { after: [after] }) })
      assert.ok(!("refused" in begun), JSON.stringify(begun))
    }
    await until("three Fins at work", () => started.size === 3)
    const atRest = async () => {
      await delay(300)
      await until("the Apex at rest", () => world.live.session(apex.conversation)?.status !== "running" && !world.live.snapshot(apex.conversation)?.requests.some((request) => request.status === "dispatching"))
    }
    open("first")
    await until("the first result heard", () => world.prompts.some((prompt) => prompt.conversation === apex.conversation && prompt.text.includes(`"first"`)))
    await atRest()
    const since = Date.now()
    open("base")
    await until("the next Fin started", () => started.has("next"), 20_000)
    const startMs = started.get("next")! - finished.get("base")!
    await delay(HELD_LOOK_MS)
    const held = !world.prompts.some((prompt) => prompt.conversation === apex.conversation && prompt.at >= since && prompt.text.includes(`"base"`))
    console.log(`AFTER ${JSON.stringify({ startMs, held })}`)
    record("afterStartMs", startMs)
    record("afterResultHeld", Number(held))
    open("next")
    open("slow")
    await world.settle(500, 60_000, "ignore")
  } finally {
    await world.close()
  }
}

/** An Apex with 30 Fins checks in twice, one Fin reporting between: what the second check-in costs against the first. */
async function checkIn(): Promise<void> {
  const world = new AgentsWorld({ root: join(root, "check-in"), script: (turn) => (turn.text.includes("You're fin:") ? "Done: checked, nothing to fix." : "ok"), finLimit: () => 64 })
  try {
    const apex = await world.apex("claude", "full")
    const conversations: string[] = []
    for (let index = 1; index <= FINS; index += 1) {
      const started = await world.agents.start(apex.caller, { brief: { objective: `Part ${index}: check the module and report what you find.` }, harness: "codex", name: `part-${index}`, clientKey: `c${index}`, cwd: world.root })
      assert.ok(!("refused" in started) && started.conversation, JSON.stringify(started))
      conversations.push(started.conversation!)
    }
    await world.settle(500, 60_000, "ignore")
    const chars = (listed: AgentsListResult) => JSON.stringify(listed).length
    const lines = (note: readonly string[]) => note.reduce((sum, line) => sum + line.length + 1, 0)
    const first = await world.agents.list(apex.caller, {})
    assert.ok("children" in first)
    const door = lines(world.agents.frontDoor(apex.conversation, {}, false))
    await delay(10)
    const reported = await world.agents.report(world.caller(conversations[0]!), { status: "done", summary: "Part 1 needs a fix after all: the cache key drops the tenant.", clientKey: "again" })
    assert.ok(!("refused" in reported), JSON.stringify(reported))
    await world.settle(300, 30_000, "ignore")
    // An older build's answer has no mark: its second list is then a full one, which is what the share measures.
    const mark = "mark" in first ? first.mark : undefined
    const second = await world.agents.list(apex.caller, mark === undefined ? {} : { since: mark })
    assert.ok("children" in second)
    assert.ok(second.children.some((strip) => strip.name === "part-1"), "the Fin that reported is listed")
    record("checkInListShare", chars(second) / chars(first))
    record("checkInNoteShare", lines(world.agents.frontDoor(apex.conversation, {}, false)) / door)
  } finally {
    await world.close()
  }
}

try {
  // `COMMS_STORM_ONLY=needed` runs one scenario, to measure it alone before and after a change.
  const only = process.env.COMMS_STORM_ONLY
  for (const [name, scenario] of Object.entries({ interruption, backlog, inbox, needed, afterChain, checkIn }))
    if (!only || only === name) await scenario()
  const out = { fins: FINS, apexTurnMs: APEX_TURN_MS, spreadMs: SPREAD_MS, afterMs: AFTER_MS, thinkMs: THINK_MS, measures }
  console.log(`BENCH ${JSON.stringify(out)}`)
  if (process.env.COMMS_STORM_OUT) writeFileSync(process.env.COMMS_STORM_OUT, `${JSON.stringify(out, null, 2)}\n`)
  for (const measure of measures) console.log(`${measure.ok ? "meets" : "misses"} ${measure.name}: ${measure.value} (target ${measure.target})`)
  const within = (value: number, bound: Bound) => ("max" in bound ? value <= bound.max : value >= bound.min)
  const surprises = measures.flatMap((measure) => {
    const ceiling = EXPECTED_FAILING.get(measure.name)
    if (!ceiling) return measure.ok ? [] : [`${measure.name} misses its target`]
    if (measure.ok) return [`${measure.name} now meets its target: take it out of EXPECTED_FAILING`]
    return within(measure.value, ceiling) ? [] : [`${measure.name} got worse than its baseline ceiling (${"max" in ceiling ? `≤ ${ceiling.max}` : `≥ ${ceiling.min}`})`]
  })
  assert.deepEqual(surprises, [], "every target is where it's expected")
  console.log("comms storm: ok")
} finally {
  rmSync(root, { recursive: true, force: true })
}
