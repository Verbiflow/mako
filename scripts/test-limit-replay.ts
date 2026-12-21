import { providerTextEvidence } from "@mako/host/contracts/provider-failure"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { mock } from "node:test"
import { join } from "node:path"
import { FROM_AGENTS } from "@mako/host/contracts/children"
import type { LiveRequest } from "@mako/host/contracts/live-conversations"
import { AgentsWorld, HARNESSES, type Script, type WorldAccount, type WorldOptions } from "./lib/agents-world.ts"

/**
 * The outage of 2026-11-05, replayed on each of the six harnesses (`npm run test:limit-replay`): a plan runs out mid-turn
 * under a tree. Mako moves nothing by itself (`docs/multiple-accounts.md`). Somewhere to go: the Fins wait on their
 * tree's notice, the person's Switch all moves each with what was queued for it, the idle one stays, the person's click
 * moves the Apex and their next message goes there, every report reaches the Apex once, nothing knocks at the harness
 * that ran out more than once, and the person is told once. Nowhere to go: the reports wait as one digest with no failing
 * try per report, and the first turn after the limit clears carries each of them once. A Stop outlasts all of it.
 */

const root = mkdtempSync(join(tmpdir(), "mako-limit-replay-"))
const LIMIT = "You've hit your usage limit."
/** Cursor's and Claude's refusals as they read on the day, word for word. */
const REFUSALS = new Map([
  ["cursor", "Your team has reached its usage limit Please reach out to an admin to increase your limit, or return on 11/8/2026 when your usage resets."],
  ["claude", "You've hit your weekly limit · resets 1pm (America/Los_Angeles)"],
])
const CATALOGS = Object.fromEntries(["claude", "codex", "cursor", "grok", "opencode", "devin"].map((harness) => [harness, [{ id: `${harness}-model`, label: `${harness} model`, options: [] }]]))
const NAMES = ["working", "queued", "idle"] as const

async function until(what: string, ready: () => boolean, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms
  while (!ready()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

/** One account on each harness, with room until a case spends it. */
function everyAccount(): Record<string, WorldAccount[]> {
  return Object.fromEntries(HARNESSES.map((each) => [each, [{ name: "default" }]]))
}

const rows = (world: AgentsWorld, conversation: string): readonly LiveRequest[] => world.live.snapshot(conversation)?.requests ?? []
const heardBy = (world: AgentsWorld, conversation: string) => world.prompts.filter((prompt) => prompt.conversation === conversation)

/** A tree on `harness`: an Apex at rest over Fins, two at work and one that took its turn. */
async function tree(name: string, harness: string, accounts: Record<string, WorldAccount[]>, reset: number, refusal = LIMIT, moveOnLimit = true, readingAccounts?: WorldOptions["readingAccounts"]) {
  const knocks: string[] = []
  const state = { out: false, knocks, holdMoved: false }
  const script: Script = async (turn) => {
    if (turn.text.includes("Keep working.")) return turn.world.hold(turn.conversation).then(() => "Stopped.")
    if (state.holdMoved && turn.text.includes("[mako · moved after a usage limit]")) return turn.world.hold(turn.conversation).then(() => "Done.")
    const fin = NAMES.find((each) => turn.text.includes(`${each}: Report`))
    if (!fin || !turn.text.includes("You're fin:") || turn.harness !== harness) return `Done on ${turn.harness}.`
    // A Fin that said where it stands and rests, its work not finished: idle, not done. It waits on something Mako
    // watches (a pull request); progress naming nothing watched would end its turn as its result.
    if (fin === "idle") {
      await turn.world.agents.report(turn.caller, { status: "progress", summary: "Waiting for the next part.", waitingOn: [{ kind: "pull-request", ref: "acme/app#9", until: "merge" }], clientKey: "idle" })
      return "Standing by."
    }
    await turn.world.hold(turn.conversation)
    turn.world.endWith(turn.conversation, { limit: { resetsAt: reset }, fail: LIMIT })
    return "Partial work."
  }
  const order = [harness, ...HARNESSES.filter((each) => each !== harness)]
  const world = new AgentsWorld({
    root: join(root, name),
    script,
    readPull: async () => null,
    accounts,
    selected: {},
    catalogs: CATALOGS,
    order,
    runOut: () => moveOnLimit ? "continue" : "wait",
    ...(readingAccounts && { readingAccounts }),
    refusePrompt: (conversation, on) => {
      if (!state.out || on !== harness) return undefined
      state.knocks.push(conversation)
      return refusal
    },
  })
  const apex = await world.apex(harness, "full")
  world.say(apex.conversation, "Start the Fins.")
  await until("the Apex's turn", () => rows(world, apex.conversation).at(-1)?.status === "completed")
  const fins: Record<string, string> = {}
  for (const each of NAMES) {
    const started = await world.agents.start(apex.caller, { brief: { objective: `${each}: Report when told.` }, harness, name: each, clientKey: each, cwd: world.root, wake: "finish" })
    assert.ok(!("refused" in started) && started.conversation, JSON.stringify(started))
    fins[each] = started.conversation!
    await until(`${each} to work`, () => heardBy(world, started.conversation!).length > 0)
  }
  await until("the idle Fin to rest", () => world.live.session(fins.idle!)?.status === "ready")
  return { world, apex, fins, state }
}

/** How often a report reached the Apex, as a turn or a step of one. */
const reached = (world: AgentsWorld, conversation: string, name: string) => [...heardBy(world, conversation), ...world.steers.filter((steer) => steer.conversation === conversation)].filter((heard) => heard.text.includes(FROM_AGENTS) && heard.text.includes(`"${name}"`)).length

/** The person's Switch all on the tree's notice: every Fin waiting on it, to its first place. */
async function switchAll(world: AgentsWorld, apex: string): Promise<void> {
  let went = false
  let pressing = false
  await until("the person's Switch all", () => {
    const tree = world.store.journalPlacement(apex)?.thread
    const notice = tree ? world.store.limitNotice(tree) : undefined
    if (notice && !pressing && !went) {
      pressing = true
      void world.agents.limitMoves.limitPlaces(apex, notice.id).then(async (places) => {
        const place = places?.places[0]?.place
        if (place && places.waits?.length) went = await world.agents.limitMoves.continueNext(apex, randomUUID(), { notice: notice.id, place, waits: places.waits.map(({ thread, request }) => ({ thread, request })) })
      }).catch(() => undefined).finally(() => { pressing = false })
    }
    return went
  })
}

/** The person's click on a Thread a limit holds: its first place. */
async function clickOn(world: AgentsWorld, conversation: string): Promise<void> {
  await until("its wait", () => rows(world, conversation).some((request) => request.status === "held" && request.retry?.cause === "rate-limited"))
  let went = false
  let pressing = false
  await until("the person's click", () => {
    if (!pressing && !went) {
      pressing = true
      void world.agents.limitMoves.continueAt(conversation, randomUUID()).then((done) => { went = done }).catch(() => undefined).finally(() => { pressing = false })
    }
    return went
  })
}

const said = (world: AgentsWorld, conversation: string, words: string) => heardBy(world, conversation).filter((prompt) => prompt.text.includes(words))

async function somewhereToGo(harness: string): Promise<void> {
  const next = HARNESSES.find((each) => each !== harness)!
  const accounts = everyAccount()
  const reset = Date.now() + 3 * 3_600_000
  const { world, apex, fins, state } = await tree(`${harness}-moves`, harness, accounts, reset, REFUSALS.get(harness))
  try {
    const [working, queued, idle] = [fins.working!, fins.queued!, fins.idle!]
    const actor = { kind: "agent" as const, session: world.store.journalPlacement(apex.conversation)!.session }
    world.live.submit(queued, randomUUID(), "row-one", [], undefined, undefined, undefined, actor)
    world.live.submit(queued, randomUUID(), "row-two", [], undefined, undefined, undefined, actor)
    accounts[harness]![0]!.spentUntil = reset
    state.out = true
    world.release(working)
    await switchAll(world, apex.conversation)
    await until(`${harness}: the Fin at work on ${next}`, () => world.live.session(working)?.harness === next && heardBy(world, working).some((prompt) => prompt.harness === next))
    assert.ok(heardBy(world, working).at(-1)!.text.includes("[mako · moved after a usage limit]"), `${harness}: it's told it moved`)
    assert.equal(world.live.session(idle)?.harness, harness, `${harness}: the idle Fin stays where it is: nothing moves by itself`)
    world.release(queued)
    await switchAll(world, apex.conversation)
    await until(`${harness}: what was queued for it`, () => ["row-one", "row-two"].every((words) => said(world, queued, words).length > 0))
    await world.settle(40, 20_000, "ignore")
    assert.equal(said(world, queued, "row-one").length, 1, `${harness}: a queued message goes once`)
    assert.equal(said(world, queued, "row-two").length, 1, `${harness}: and so does the next`)
    assert.ok(said(world, queued, "row-one").every((prompt) => prompt.harness !== harness), `${harness}: not on the harness that ran out`)
    const person = world.say(apex.conversation, "Then this.")
    await clickOn(world, apex.conversation)
    await until(`${harness}: the person's message`, () => rows(world, apex.conversation).find((request) => request.id === person)?.status === "completed")
    assert.notEqual(heardBy(world, apex.conversation).at(-1)!.harness, harness, `${harness}: their message went on`)
    // Its gathering window over, the digest goes.
    world.live.wakeDue(Date.now() + 60 * 60_000)
    await until(`${harness}: the digest`, () => !rows(world, apex.conversation).some((request) => request.digest && (request.status === "held" || request.status === "queued" || request.status === "dispatching")))
    await world.settle(40, 20_000, "ignore")
    assert.ok(state.knocks.filter((conversation) => conversation === apex.conversation).length <= 1, `${harness}: the Apex knocked at most once, with the person's message`)
    for (const name of ["working", "queued"]) assert.equal(reached(world, apex.conversation, name), 1, `${harness}: ${name}'s report reached the Apex once`)
    // The tree's notice is a line of the Apex's transcript, said once, and asks the person nothing.
    const told = () => (world.live.snapshot(apex.conversation)?.blocks ?? []).flatMap((block) => (block.type === "event" && block.label.includes(" is out") ? [`${block.label} · ${block.detail}`] : []))
    await until(`${harness}: the notice`, () => told().length > 0)
    assert.equal(told().length, 1, `${harness}: the person is told once`)
    assert.match(told()[0]!, / is out until .* · \d+ Fins? waits?( ·|$)/, `${harness}: and what happened: ${told()[0]}`)
    assert.equal(world.agents.personAsk(apex.conversation), undefined, `${harness}: and nothing asks them`)
    assert.equal(world.agents.roster(apex.conversation).filter((agent) => agent.child?.limitNotice).length, 0, `${harness}: no card`)
    const left = world.store.finTurn(world.store.journalPlacement(apex.conversation)!.thread)
    assert.deepEqual([left?.visited ?? [], left?.moving], [[], undefined], `${harness}: a turn that finished leaves nowhere closed to the next one, so the harness that ran out can have it back`)
    assert.equal(left?.back?.harness, harness, `${harness}: and keeps the way back for the reset`)
  } finally {
    await world.close()
  }
}

async function nowhereToGo(harness: string): Promise<void> {
  const reset = Date.now() + 3 * 3_600_000
  const accounts = everyAccount()
  for (const each of HARNESSES) if (each !== harness) accounts[each]![0]!.spentUntil = reset
  const { world, apex, fins, state } = await tree(`${harness}-out`, harness, accounts, reset)
  let passed = 0
  const clock = Date.now.bind(Date)
  const time = mock.method(Date, "now", () => clock() + passed)
  try {
    accounts[harness]![0]!.spentUntil = reset
    state.out = true
    world.release(fins.working!)
    world.release(fins.queued!)
    await until(`${harness}: the Fins retain their usage waits`, () => NAMES.slice(0, 2).every((name) => rows(world, fins[name]!).some(request => request.status === "held" && request.retry?.until === reset)))
    await world.settle(30, 20_000, "ignore")
    for (const name of ["working", "queued"]) {
      assert.equal(world.agents.roster(apex.conversation).find(agent => agent.child?.name === name)?.child?.state?.kind, "working", `${harness}: ${name} is pending, not stopped`)
      assert.equal(reached(world, apex.conversation, name), 0, `${harness}: ${name} has no premature terminal report`)
    }
    assert.equal(world.live.session(apex.conversation)?.harness, harness, `${harness}: the Apex has nowhere to go, and stays`)
    assert.ok(state.knocks.filter((conversation) => conversation === apex.conversation).length <= 1, `${harness}: no failing try per report: ${state.knocks.length}`)
    assert.equal(world.agents.personAsk(apex.conversation), undefined, `${harness}: reset recovery needs no question`)
    state.out = false
    accounts[harness]![0]!.spentUntil = undefined
    passed = reset - clock() + 60_000
    world.live.wakeDue(Date.now() + 60 * 60_000)
    // Reset first releases the Fins. An idle Apex hears the first new result at once; the other waits in a digest
    // held under its own saved deadline, which the clock here only reaches when told.
    await until(`${harness}: both completed results heard`, () => {
      world.live.wakeDue(Date.now() + 60 * 60_000)
      return NAMES.slice(0, 2).every((name) => reached(world, apex.conversation, name) > 0)
    })
    assert.ok(heardBy(world, apex.conversation).some((prompt) => prompt.text.includes(FROM_AGENTS) && prompt.harness === harness), `${harness}: on its own harness, once it reset`)
    await world.settle(40, 20_000, "ignore")
    for (const name of ["working", "queued"]) assert.equal(reached(world, apex.conversation, name), 1, `${harness}: ${name} was heard once`)
  } finally {
    time.mock.restore()
    await world.close()
  }
}

/** The Apex's own digest fails at the limit with nothing done, its Fins elsewhere: it moves, and every report goes with it, word for word. */
async function digestFirst(harness: string): Promise<void> {
  const elsewhere = HARNESSES.find((each) => each !== harness)!
  const next = HARNESSES.find((each) => each !== harness && each !== elsewhere)!
  const accounts = everyAccount()
  const heard: string[] = []
  let failing = false
  const script: Script = async (turn) => {
    if (turn.text.includes(FROM_AGENTS) && turn.harness === harness && failing) {
      const session = turn.world.live.snapshot(turn.conversation)!.session
      turn.world.live.observe({ type: "live-session", session: { ...session, status: "failed", error: LIMIT, failureEvidence: providerTextEvidence(LIMIT) } })
      return new Promise<string>(() => {})
    }
    if (turn.text.includes(FROM_AGENTS)) heard.push(turn.text)
    if (turn.text.includes("You're fin:")) return turn.world.hold(turn.conversation).then(() => "Report: all labelled.")
    return "Done."
  }
  const world = new AgentsWorld({ root: join(root, `${harness}-digest`), script, accounts, selected: {}, catalogs: CATALOGS, order: [harness, elsewhere, next] })
  try {
    const apex = await world.apex(harness, "full")
    world.say(apex.conversation, "Start the Fins.")
    await until("the Apex's turn", () => rows(world, apex.conversation).at(-1)?.status === "completed")
    const started = await world.agents.start(apex.caller, { brief: { objective: "Label it." }, harness: elsewhere, name: "labels", clientKey: "labels", cwd: world.root, wake: "finish" })
    assert.ok(!("refused" in started) && started.conversation, JSON.stringify(started))
    await until(`${harness}: the Fin at work`, () => heardBy(world, started.conversation!).length > 0)
    accounts[harness]![0]!.spentUntil = Date.now() + 3 * 3_600_000
    failing = true
    world.release(started.conversation!)
    world.live.wakeDue(Date.now() + 60 * 60_000)
    await clickOn(world, apex.conversation)
    await until(`${harness}: the Apex gone on`, () => world.live.session(apex.conversation)?.harness !== harness, 20_000)
    await until(`${harness}: the report heard`, () => heard.length > 0, 20_000)
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.equal(heard.length, 1, `${harness}: once`)
    assert.ok(heard[0]!.includes('"labels"') && heard[0]!.includes("all labelled"), `${harness}: its report whole, not the move's words in its place: ${heard[0]!.slice(-200)}`)
  } finally {
    await world.close()
  }
}

/** The person's own message meets the limit first, in an Apex over a Fin at rest, and in a Thread with no Fins: each waits, and the person's click takes it on. */
async function personFirst(harness: string): Promise<void> {
  const refusal = REFUSALS.get(harness)
  const accounts = everyAccount()
  const reset = Date.now() + 3 * 3_600_000
  const { world, apex, fins, state } = await tree(`${harness}-person`, harness, accounts, reset, refusal)
  try {
    state.out = true
    const said = world.say(apex.conversation, "The person's words.")
    await clickOn(world, apex.conversation)
    await until(`${harness}: their message on the next place`, () => rows(world, apex.conversation).find((request) => request.id === said)?.status === "completed")
    assert.notEqual(world.live.session(apex.conversation)?.harness, harness, `${harness}: the person's click moved the Apex`)
    assert.equal(heardBy(world, apex.conversation).filter((prompt) => prompt.text.includes("The person's words.")).length, 1, `${harness}: their words, once and as they wrote them`)
    assert.equal(await world.agents.limitMoves.nextPlace(apex.conversation), undefined, `${harness}: no card: nothing is waiting`)
    const alone = await world.apex(harness, "full")
    const words = world.say(alone.conversation, "No Fins here.")
    await clickOn(world, alone.conversation)
    await until(`${harness}: their message there`, () => rows(world, alone.conversation).find((request) => request.id === words)?.status === "completed")
    assert.notEqual(world.live.session(alone.conversation)?.harness, harness, `${harness}: a Thread with no Fins went on where the person clicked`)
    assert.equal(await world.agents.limitMoves.nextPlace(alone.conversation), undefined, `${harness}: no card: nothing is waiting`)
    assert.notEqual(heardBy(world, alone.conversation).at(-1)!.harness, harness)
  } finally {
    world.release(fins.working!)
    world.release(fins.queued!)
    await world.close()
  }
}

/** Wait: nothing moves by itself, the Apex included, and the person has the card. */
async function switchOff(harness: string): Promise<void> {
  const accounts = everyAccount()
  const reset = Date.now() + 3 * 3_600_000
  const { world, apex, fins, state } = await tree(`${harness}-off`, harness, accounts, reset, LIMIT, false)
  try {
    accounts[harness]![0]!.spentUntil = reset
    state.out = true
    const said = world.say(apex.conversation, "The person's words.")
    await until(`${harness}: it to wait`, () => rows(world, apex.conversation).some((request) => request.id === said && request.retry?.cause === "rate-limited"))
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.equal(world.live.session(apex.conversation)?.harness, harness, `${harness}: the switch off, it stays`)
    assert.ok(await world.agents.limitMoves.nextPlace(apex.conversation), `${harness}: and the card offers the next place`)
    assert.equal(await world.agents.limitMoves.continueNext(apex.conversation, randomUUID()), true)
    await until(`${harness}: their message there`, () => rows(world, apex.conversation).find((request) => request.id === said)?.status === "completed")
    assert.notEqual(heardBy(world, apex.conversation).at(-1)!.harness, harness)
  } finally {
    world.release(fins.working!)
    world.release(fins.queued!)
    await world.close()
  }
}

/** A Stop with no row to pause, while the card reads the accounts: the card yields to it. */
async function stopInTheRead(harness: string): Promise<void> {
  let reachedCard = false
  let releaseCard!: () => void
  const gateCard = new Promise<void>((resolve) => (releaseCard = resolve))
  let gating = false
  const single = new AgentsWorld({
    root: join(root, `${harness}-card`),
    script: () => "Done.",
    // The card is the way on under wait or ask: under continue the Thread goes by itself.
    runOut: () => "wait",
    accounts: everyAccount(),
    selected: {},
    catalogs: CATALOGS,
    order: [harness, ...HARNESSES.filter((each) => each !== harness)],
    refusePrompt: (_conversation, on) => (on === harness ? LIMIT : undefined),
    readingAccounts: async (_harness, all) => {
      if (!all || !gating) return
      reachedCard = true
      await gateCard
    },
  })
  try {
    const alone = await single.apex(harness, "full")
    const row = single.say(alone.conversation, "Keep this.")
    await until(`${harness}: it to wait`, () => rows(single, alone.conversation).some((request) => request.id === row && request.retry))
    gating = true
    const pressed = single.agents.limitMoves.continueAt(alone.conversation, randomUUID())
    await until(`${harness}: the card at the accounts`, () => reachedCard)
    single.live.stopHolds(alone.conversation)
    releaseCard()
    assert.equal(await pressed, false, `${harness}: a Stop in the card's read wins`)
    await new Promise((resolve) => setTimeout(resolve, 200))
    assert.equal(single.live.session(alone.conversation)?.harness, harness, `${harness}: and it stays`)
  } finally {
    releaseCard()
    await single.close()
  }
}

async function stopWins(harness: string): Promise<void> {
  const accounts = everyAccount()
  const reset = Date.now() + 3 * 3_600_000
  const { world, apex, fins, state } = await tree(`${harness}-stop`, harness, accounts, reset)
  try {
    world.say(apex.conversation, "Keep working.")
    await until(`${harness}: the Apex at work`, () => world.live.session(apex.conversation)?.status === "running")
    const held = randomUUID()
    world.live.submit(apex.conversation, held, "Held by the Stop.", [])
    await world.live.cancel(apex.conversation)
    world.release(apex.conversation)
    await until(`${harness}: the Stop to hold it`, () => rows(world, apex.conversation).some((request) => request.id === held && request.pause === "stop"))
    accounts[harness]![0]!.spentUntil = reset
    state.out = true
    world.release(fins.working!)
    await switchAll(world, apex.conversation)
    await until(`${harness}: the Fin moved`, () => world.live.session(fins.working!)?.harness !== harness)
    // Time for whatever would have moved it: its Fins' reports.
    await new Promise((resolve) => setTimeout(resolve, 400))
    assert.equal(world.live.session(apex.conversation)?.harness, harness, `${harness}: a stopped Apex stays`)
    assert.equal(rows(world, apex.conversation).find((request) => request.id === held)?.pause, "stop", `${harness}: and what it holds waits for its Resume`)
    assert.equal(heardBy(world, apex.conversation).filter((prompt) => prompt.text.includes("Held by the Stop.")).length, 0, `${harness}: nothing went`)
  } finally {
    world.release(fins.queued!)
    await world.close()
  }
}

try {
  for (const harness of HARNESSES) {
    await somewhereToGo(harness)
    await nowhereToGo(harness)
    await digestFirst(harness)
    await personFirst(harness)
    await switchOff(harness)
    await stopInTheRead(harness)
    await stopWins(harness)
    console.log(`${harness}: the person's clicks took the tree on, every report heard once and nothing knocking; with nowhere to go one digest waited and went once; the person's message went on, or their card took it; a Stop held`)
  }
  console.log("limit replay: ok")
} finally {
  rmSync(root, { recursive: true, force: true })
}
