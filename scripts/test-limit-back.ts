import assert from "node:assert/strict"
import { RESET_MARGIN_MS } from "@mako/host/contracts/delivery-retry"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { RunOut } from "@mako/host/contracts/fin-tuning"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { AgentsWorld, type ScriptedTurn, type WorldAccount } from "./lib/agents-world.ts"

/**
 * When a plan runs out mid-work (`RunOut`), for a Thread with no Fins and for a Fin (`npm run test:fin-fallback`):
 * Mako never moves work by itself, whatever the setting says, an older build's continue included
 * (`docs/multiple-accounts.md`). The work waits; the person's click takes it to another account of its harness first
 * ("Continued on work"), or another harness; once the place it left has room, "Back to personal" is offered between
 * turns, never taken by itself. A Fin's tree gets one notice, quiet under wait, from which one Fin or all go. The way
 * back goes if the person moved it meanwhile or the Fin finished, and waits if the plan it left is at its limit again.
 */

const root = mkdtempSync(join(tmpdir(), "mako-limit-back-"))
const LIMIT = "You've hit your usage limit"
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(what: string, done: () => boolean | Promise<boolean>, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!(await done())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await pause(10)
  }
}
const CATALOGS = Object.fromEntries(["claude", "codex", "grok"].map((harness) => [harness, [{ id: `${harness}-model`, label: `${harness} model`, options: [] }]]))

/** One of the person's accounts, with room until a test spends it. */
const account = (name: string): WorldAccount => ({ name })
let ids = 0
const id = () => `b0b0b0b0-0000-4000-8000-${String(++ids).padStart(12, "0")}`

/** A world whose Claude accounts are personal (selected) and work, with Codex and Grok after it. */
function world(name: string, runOut: RunOut, reply: (turn: ScriptedTurn, n: number) => string | Promise<string>) {
  const accounts = { claude: [account("personal"), account("work")], codex: [account("default")], grok: [account("default")] }
  const turns = new Map<string, number>()
  const made = new AgentsWorld({
    root: join(root, name),
    catalogs: CATALOGS,
    order: ["claude", "codex", "grok"],
    accounts,
    selected: { claude: "personal" },
    runOut: () => runOut,
    script: (turn) => {
      const n = (turns.get(turn.conversation) ?? 0) + 1
      turns.set(turn.conversation, n)
      return reply(turn, n)
    },
  })
  return { world: made, accounts }
}
const events = (w: AgentsWorld, conversation: string) => (w.live.snapshot(conversation)?.blocks ?? []).flatMap((block) => block.type === "event" ? [block.label] : [])
/** What a transcript line of Mako's says under its label: why it moved. */
const detailOf = (w: AgentsWorld, conversation: string, label: string) => (w.live.snapshot(conversation)?.blocks ?? []).flatMap((block) => block.type === "event" && block.label === label ? [block.detail] : []).at(-1)
const harnessOf = (w: AgentsWorld, conversation: string) => w.live.session(conversation)?.harness
const prompts = (w: AgentsWorld, conversation: string) => w.prompts.filter((prompt) => prompt.conversation === conversation).map((prompt) => prompt.harness)
const accountOf = (w: AgentsWorld, conversation: string) => w.launches.filter((launch) => launch.conversation === conversation).at(-1)?.account
const held = (w: AgentsWorld, conversation: string, reset?: number) => w.live.snapshot(conversation)?.requests.some((request) => request.status === "held" && request.retry?.cause === "rate-limited" && (reset === undefined || request.retry.until === reset)) === true

try {
  // The composer can move just this Thread between turns, even when both accounts have room.
  for (const kind of ["resumes", "handoff"] as const) {
    const logins = [account("personal"), account("work")]
    const w = new AgentsWorld({
      root: join(root, kind), catalogs: CATALOGS,
      accounts: { claude: logins },
      selected: { claude: "personal" },
      continuation: { claude: kind === "resumes" ? { kind, via: "Shared store" } : { kind, reason: "Separate stores" } },
      script: async ({ world, conversation }) => {
        assert.equal(await world.agents.limitMoves.switchAccount(conversation, id(), "work"), false, "busy")
        return "Remember the blue door."
      },
    })
    try {
      const { conversation } = await w.apex("claude")
      const other = await w.apex("claude")
      const move = (name: string) => w.agents.limitMoves.switchAccount(conversation, id(), name)
      w.say(conversation, "Which door?")
      await w.settle()
      assert.equal(accountOf(w, conversation), "personal")
      assert.equal(await move("missing"), false)
      assert.equal(await move("work"), true)
      await w.settle()
      assert.equal(w.live.pinnedAccount(conversation, "claude"), "work")
      assert.equal(await move("work"), false)
      assert.equal(prompts(w, conversation).length, 1, "switching sends nothing")
      w.say(conversation, "Open it")
      await w.settle()
      assert.equal(prompts(w, conversation).length, 2)
      assert.equal(accountOf(w, conversation), "work")
      assert.equal(accountOf(w, other.conversation), "personal")
      const launch = w.launches.filter(each => each.conversation === conversation).at(-1)
      assert.equal(Boolean(launch?.resume), kind === "resumes")
      if (kind === "handoff") {
        const file = / is in (.+transcript\.md)\./.exec(w.prompts.at(-1)!.text)?.[1]
        assert.ok(file)
        assert.match(readFileSync(file, "utf8"), /blue door/)
      }
      const stopped = id()
      w.live.submit(conversation, stopped, "Leave this paused", [], undefined, undefined, undefined, undefined, { pause: "stop" })
      logins.pop()
      assert.equal(await move("personal"), true, "a withdrawn pin can move to the sole remaining default")
      await w.settle()
      assert.equal(w.live.pinnedAccount(conversation, "claude"), "personal")
      assert.equal(prompts(w, conversation).length, 2)
      const kept = w.live.snapshot(conversation)?.requests.filter((row) => row.id === stopped)
      assert.deepEqual(kept?.map((row) => [row.status, row.pause, row.text]), [["held", "stop", "Leave this paused"]])
    } finally {
      await w.close()
    }
  }

  // Every setting, an older build's continue included: a Thread with no Fins waits, and the person's click moves it.
  // The window personal hit, where its reading or cooldown names one, is said the same on the line and the move.
  const WINDOWS = { continue: undefined, ask: "5-hour limit", wait: "Opus limit" } as const
  for (const choice of ["continue", "ask", "wait"] as const) {
    let reset = 0
    const window = WINDOWS[choice]
    const { world: w, accounts } = world(`thread-${choice}`, choice, (turn, n) => {
      if (n === 1) {
        reset = Date.now() + 1_000
        accounts.claude[0]!.spentUntil = reset
        if (window) accounts.claude[0]!.window = window
        turn.world.endWith(turn.conversation, { limit: { resetsAt: reset }, fail: LIMIT })
        return "Half of it."
      }
      return `Turn ${n} on ${turn.harness}.`
    })
    const thread = await w.apex("claude")
    w.say(thread.conversation, "Fix the flaky test")
    await until("its wait", () => held(w, thread.conversation, reset))
    await pause(400)
    assert.deepEqual(prompts(w, thread.conversation), ["claude"], `${choice}: nothing moves by itself`)
    assert.ok(!w.continued.some((move) => move.by === "service"), `${choice}: Mako made no move`)
    // The places the person can click to: the other account first, then the next harnesses.
    const places = await w.agents.limitMoves.limitPlaces(thread.conversation)
    assert.deepEqual(places?.places.map((place) => place.place), ["claude:work", "codex", "grok"], JSON.stringify(places))
    assert.deepEqual(places?.places[0], { place: "claude:work", label: "work", why: "account", harness: "claude", account: "work" })
    assert.equal(places?.from, "personal")
    assert.equal(places?.until, reset)
    assert.equal(places?.window, window, `${choice}: the composer's line gets the window from the host`)
    // "Wait ▾": the person's own time moves the held message, never before the reset its limit named.
    const waiting = w.live.snapshot(thread.conversation)!.requests.find((request) => request.status === "held" && request.retry?.cause === "rate-limited")!
    w.live.editQueued(thread.conversation, { requestId: waiting.id, expectedText: waiting.text, change: { kind: "at", at: reset - 500 } })
    assert.equal(w.live.snapshot(thread.conversation)!.requests.find((request) => request.id === waiting.id)?.retry?.at, reset + RESET_MARGIN_MS, `${choice}: a time before the reset waits for the reset`)
    const later = Date.now() + 3 * 60 * 60_000
    w.live.editQueued(thread.conversation, { requestId: waiting.id, expectedText: waiting.text, change: { kind: "at", at: later } })
    const moved = w.live.snapshot(thread.conversation)!.requests.find((request) => request.id === waiting.id)
    assert.deepEqual([moved?.status, moved?.retry?.at, moved?.retry?.chosen, moved?.retry?.until], ["held", later, later, reset], `${choice}: a later time is the person's, kept as their choice, the reset still known`)
    // An early reset never sends it before the person's time, through the composer's edit as through the tree's notice.
    assert.deepEqual(w.live.roomBack("claude", "personal", undefined), [], `${choice}: an early reset leaves the person's time`)
    assert.equal(w.live.snapshot(thread.conversation)!.requests.find((request) => request.id === waiting.id)?.retry?.at, later)
    assert.deepEqual(prompts(w, thread.conversation), ["claude"], `${choice}: nothing went before it`)
    // "Continue on work": the same harness, the other account, the message that waited goes now.
    assert.ok(await w.agents.limitMoves.continueAt(thread.conversation, id(), "claude:work"), "the person continues on work")
    await until("its turn on work", () => prompts(w, thread.conversation).length === 2)
    assert.equal(harnessOf(w, thread.conversation), "claude")
    assert.equal(accountOf(w, thread.conversation), "work", "it runs on work")
    assert.equal(w.live.pinnedAccount(thread.conversation, "claude"), "work", "and stays there")
    assert.ok(events(w, thread.conversation).includes("Continued on work"), JSON.stringify(events(w, thread.conversation)))
    const why = detailOf(w, thread.conversation, "Continued on work")
    if (window) assert.equal(why, `you chose it when personal hit its ${window}`, `${choice}: the transcript names the window`)
    else assert.match(why ?? "", /^you chose it when personal ran out, until /, `${choice}: with no window named, when it's back`)
    // The way back: offered once personal has room, never taken by itself.
    assert.deepEqual(await w.agents.limitMoves.backPlace(thread.conversation), { label: "personal", at: reset }, "offered at the reset, which is ahead")
    delete accounts.claude[0]!.spentUntil
    await pause(1_200)
    assert.equal(accountOf(w, thread.conversation), "work", `${choice}: Mako doesn't take it back by itself`)
    assert.deepEqual(await w.agents.limitMoves.backPlace(thread.conversation), { label: "personal", at: reset })
    assert.ok(await w.agents.limitMoves.goBackNow(thread.conversation), "Back to personal")
    assert.ok(events(w, thread.conversation).includes("Back on personal"), JSON.stringify(events(w, thread.conversation)))
    assert.equal(w.live.pinnedAccount(thread.conversation, "claude"), "personal")
    assert.equal(await w.agents.limitMoves.backPlace(thread.conversation), undefined, "nothing more to offer")
    w.say(thread.conversation, "And the other one")
    await until("its next turn", () => prompts(w, thread.conversation).length === 3)
    assert.equal(accountOf(w, thread.conversation), "personal", "the next turn runs on personal again")
    await w.close()
  }
  console.log("every setting: a Thread waits; the person's click switches it to work, and Back to personal is theirs to press")

  // The limit card's Wait menu on a Thread, through the retiming its queued message's "at" edit makes
  // (`retimeLimitWait`): the person's time replaces Mako's, never before the reset, survives a restart, isn't beaten by
  // an early reset, and "at the reset" puts Mako's own back.
  {
    let reset = 0
    const { world: w, accounts } = world("thread-wait-until", "ask", (turn, n) => {
      if (n === 1) {
        reset = Date.now() + 60 * 60_000
        accounts.claude[0]!.spentUntil = reset
        turn.world.endWith(turn.conversation, { limit: { resetsAt: reset }, fail: LIMIT })
        return "Half of it."
      }
      return `Turn ${n}.`
    })
    const thread = await w.apex("claude")
    w.say(thread.conversation, "Fix the flaky test")
    await until("its wait", () => held(w, thread.conversation, reset))
    const waitOf = () => w.live.snapshot(thread.conversation)!.requests.find((request) => request.status === "held" && request.retry?.cause === "rate-limited")!.retry!
    const mako = waitOf().at
    assert.equal(mako, reset + 30_000, "Mako's own time: the reset, with its margin")
    assert.ok(w.live.retimeLimitWait(thread.conversation, { kind: "at", at: Date.now() + 60_000 }).length, "in a minute")
    assert.equal(waitOf().at, mako, "never before the reset its limit named")
    const later = reset + 3 * 60 * 60_000
    assert.ok(w.live.retimeLimitWait(thread.conversation, { kind: "at", at: later }).length, "tomorrow morning")
    assert.deepEqual([waitOf().at, waitOf().chosen], [later, later], "the person's time replaces Mako's")
    w.live.wakeDue(reset + 31_000)
    delete accounts.claude[0]!.spentUntil
    assert.deepEqual(w.live.roomBack("claude", "personal", undefined), [], "an early reset leaves the person's time")
    await pause(300)
    assert.deepEqual(prompts(w, thread.conversation), ["claude"], "nothing goes before the person's time")
    await w.restart()
    assert.equal(waitOf().chosen, later, "the choice is kept in the journal")
    assert.ok(w.live.retimeLimitWait(thread.conversation, { kind: "reset" }).length)
    assert.deepEqual([waitOf().at, waitOf().chosen], [mako, undefined], "at the reset: Mako's own time, with no choice left")
    await w.close()
  }
  console.log("Wait menu: a Thread's wait goes at the person's time, never before the reset nor sooner than chosen, kept through a restart; at the reset puts Mako's back")

  // The switch rule: work's provider refuses the history personal's session made, so the message goes on once in a new
  // session on work with the conversation handed over, by itself, rather than dead-ending.
  {
    const REFUSED = "400 invalid_request_error: reasoning encrypted_content was not issued to this caller"
    const { world: w, accounts } = world("refused-history", "ask", (turn, n) => {
      if (n === 1) {
        accounts.claude[0]!.spentUntil = Date.now() + 60_000
        turn.world.endWith(turn.conversation, { limit: { resetsAt: Date.now() + 60_000 }, fail: LIMIT })
        return "Half."
      }
      if (n === 2) {
        turn.world.endWith(turn.conversation, { fail: REFUSED })
        return ""
      }
      return `Turn ${n}, fresh session.`
    })
    const thread = await w.apex("claude")
    w.say(thread.conversation, "Tidy the imports")
    await until("its wait", () => held(w, thread.conversation))
    assert.ok(await w.agents.limitMoves.continueAt(thread.conversation, id(), "claude:work"))
    await until("the new session's turn", () => prompts(w, thread.conversation).length === 3, 20_000)
    const launches = w.launches.filter((launch) => launch.conversation === thread.conversation)
    assert.equal(launches.at(-1)?.account, "work", "still on work")
    assert.equal(launches.at(-1)?.resume, undefined, "in a session of its own")
    assert.ok(events(w, thread.conversation).includes("Started a new session on work with this conversation"), JSON.stringify(events(w, thread.conversation)))
    assert.ok(w.prompts.filter((prompt) => prompt.conversation === thread.conversation).at(-1)!.text.length > 0)
    await w.close()
  }
  console.log("the switch rule: a history work's provider refuses goes on once in a new session with the conversation")

  // No reset known: the way back is offered at the first reading with room.
  {
    const { world: w, accounts } = world("no-reset", "ask", (turn, n) => {
      if (n === 1) {
        accounts.claude[0]!.spentUntil = null
        turn.world.endWith(turn.conversation, { limit: {}, fail: LIMIT })
        return "Half."
      }
      return "ok"
    })
    const thread = await w.apex("claude")
    w.say(thread.conversation, "Count the warnings")
    await until("its wait", () => held(w, thread.conversation))
    assert.ok(await w.agents.limitMoves.continueAt(thread.conversation, id(), "claude:work"))
    await until("work", () => prompts(w, thread.conversation).length === 2)
    assert.equal(await w.agents.limitMoves.backPlace(thread.conversation), undefined, "personal names no reset and has no room: nothing yet")
    delete accounts.claude[0]!.spentUntil
    assert.equal((await w.agents.limitMoves.backPlace(thread.conversation))?.label, "personal", "a reading with room offers it")
    await w.close()
  }
  console.log("no reset known: Back to personal comes with the first reading that has room")

  // Mid-turn: the way back waits for the turn's end.
  {
    let reset = 0
    let release = () => {}
    const holding = new Promise<void>((done) => { release = done })
    const { world: w, accounts } = world("mid-turn", "ask", async (turn, n) => {
      if (n === 1) {
        reset = Date.now() + 500
        accounts.claude[0]!.spentUntil = reset
        turn.world.endWith(turn.conversation, { limit: { resetsAt: reset }, fail: LIMIT })
        return "Half."
      }
      if (n === 2) {
        await holding
        return "Long turn on work."
      }
      return "ok"
    })
    const thread = await w.apex("claude")
    w.say(thread.conversation, "Refactor the parser")
    await until("its wait", () => held(w, thread.conversation, reset))
    assert.ok(await w.agents.limitMoves.continueAt(thread.conversation, id(), "claude:work"))
    await until("its turn on work", () => prompts(w, thread.conversation).length === 2)
    delete accounts.claude[0]!.spentUntil
    await pause(800)
    assert.equal(await w.agents.limitMoves.goBackNow(thread.conversation), false, "never mid-turn")
    release()
    await until("the turn's end", async () => (await w.agents.limitMoves.backPlace(thread.conversation)) !== undefined)
    assert.ok(await w.agents.limitMoves.goBackNow(thread.conversation))
    await w.close()
  }
  console.log("a reset during a turn: Back to personal waits for that turn's end")

  // The plan it left at its limit again: it waits for that reset; the person moved it meanwhile: the way back goes.
  {
    let reset = 0
    const { world: w, accounts } = world("person-moved", "ask", (turn, n) => {
      if (n === 1) {
        reset = Date.now() + 300
        accounts.claude[0]!.spentUntil = reset
        turn.world.endWith(turn.conversation, { limit: { resetsAt: reset }, fail: LIMIT })
      }
      return "ok"
    })
    const thread = await w.apex("claude")
    w.say(thread.conversation, "Look at the logs")
    await until("its wait", () => held(w, thread.conversation, reset))
    assert.ok(await w.agents.limitMoves.continueAt(thread.conversation, id(), "codex"), "the person continues on Codex")
    await until("Codex", () => harnessOf(w, thread.conversation) === "codex" && prompts(w, thread.conversation).length === 2)
    assert.ok(events(w, thread.conversation).includes("Continued on Codex"), JSON.stringify(events(w, thread.conversation)))
    const later = Date.now() + 60_000
    accounts.claude[0]!.spentUntil = later
    await pause(500)
    const placed = w.store.journalPlacement(thread.conversation)!.thread
    assert.equal(await w.agents.limitMoves.backPlace(thread.conversation), undefined, "at its limit again: nothing offered")
    assert.equal(w.store.finTurn(placed)?.back?.until, later, "it waits for that plan's next reset")
    await w.continueOn(thread.conversation, { kind: "move", move: { id: id(), to: { harness: "grok" } } })
    await until("the person's move", () => harnessOf(w, thread.conversation) === "grok")
    delete accounts.claude[0]!.spentUntil
    w.store.setFinBack(placed, { ...w.store.finTurn(placed)!.back!, until: Date.now() - 1 })
    assert.equal(await w.agents.limitMoves.backPlace(thread.conversation), undefined)
    assert.equal(w.store.finTurn(placed)?.back, undefined, "the person's own move stands: the way back goes")
    await w.close()
  }
  console.log("the plan it left at its limit again waits for that reset; the person's own move drops the way back")

  // A Fin under ask or wait: it holds; its tree's one notice offers each Fin's click, quiet under wait.
  for (const choice of ["ask", "wait"] as const) {
    let reset = 0
    let fin = ""
    const { world: w, accounts } = world(`fin-${choice}`, choice, (turn, n) => {
      if (!turn.text.includes("You're fin:") && turn.conversation !== fin) return "ok"
      fin = turn.conversation
      if (n === 1) {
        reset = Date.now() + 60_000
        accounts.claude[0]!.spentUntil = reset
        accounts.claude[0]!.window = "weekly limit"
        turn.world.endWith(turn.conversation, { limit: { resetsAt: reset }, fail: LIMIT })
        return "Half."
      }
      return "Done."
    })
    const apex = await w.apex("claude")
    const started = await w.agents.start(apex.caller, { brief: { objective: "Label the snippets" }, name: "labels", clientKey: "labels", cwd: w.root })
    assert.ok(!("refused" in started), JSON.stringify(started))
    await until("its reset wait", () => fin !== "" && held(w, fin, reset))
    await pause(1_000)
    assert.deepEqual(prompts(w, fin), ["claude"], `${choice}: the Fin stays`)
    const tree = w.store.journalPlacement(apex.conversation)!.thread
    await until("the episode's notice, once gathered", () => w.store.limitNotice(tree) !== undefined, 10_000)
    const notice = w.store.limitNotice(tree)!
    // The tree's notice as its row reads: who is out until when, the window it hit, and the Fins its rows list.
    assert.match(notice.line, /^personal is out until .+ · it hit its weekly limit · 1 Fin waits$/, `${choice}: ${notice.line}`)
    assert.equal(w.agents.personAsk(apex.conversation), undefined, `${choice}: no question in the row's line`)
    const shown = w.agents.roster(apex.conversation).find((agent) => agent.child?.limitNotice?.waiting)?.child?.limitNotice
    assert.ok(shown, `${choice}: the notice stands, waiting, for its card`)
    assert.equal(shown.quiet, choice === "wait" ? true : undefined, `${choice}: quiet only under wait`)
    const places = await w.agents.limitMoves.limitPlaces(apex.conversation, notice.id)
    assert.equal(places?.places[0]?.place, "claude:work")
    assert.deepEqual(places?.waits?.map((wait) => wait.name), ["labels"], "each Fin waiting, by name, for its own click")
    // The Wait menu for this Fin: its own time, then the reset again.
    const exact = places!.waits!.map(({ thread, request }) => ({ thread, request }))
    const finWait = () => w.live.snapshot(fin)!.requests.find((request) => request.status === "held" && request.retry?.cause === "rate-limited")!.retry!
    const inAnHour = Date.now() + 60 * 60_000
    const press = id()
    assert.equal(w.agents.limitMoves.waitUntil(apex.conversation, press, { kind: "at", at: inAnHour }, { notice: notice.id, waits: exact }), true, `${choice}: in 1 hour`)
    assert.deepEqual([finWait().at, finWait().chosen], [inAnHour, inAnHour])
    assert.equal(w.agents.limitMoves.waitUntil(apex.conversation, press, { kind: "at", at: inAnHour + 1 }, { notice: notice.id, waits: exact }), true, "the same press again answers as before")
    assert.equal(finWait().at, inAnHour, "and changes nothing")
    assert.equal(w.agents.limitMoves.waitUntil(apex.conversation, id(), { kind: "at", at: inAnHour }, { notice: notice.id, waits: [{ thread: exact[0]!.thread, request: "c0c0c0c0-0000-4000-8000-000000000000" }] }), false, "a wait it didn't show is never retimed")
    assert.equal(w.agents.limitMoves.waitUntil(apex.conversation, id(), { kind: "reset" }, { notice: notice.id, waits: exact }), true)
    assert.equal(finWait().at, reset + 30_000, "back to the reset")
    // One Fin's "Continue on work".
    assert.ok(await w.agents.limitMoves.continueNext(apex.conversation, id(), { notice: notice.id, place: "claude:work", waits: places!.waits!.map(({ thread, request }) => ({ thread, request })) }))
    await until("the Fin's turn on work", () => prompts(w, fin).length === 2)
    assert.equal(accountOf(w, fin), "work")
    assert.ok(events(w, fin).includes("Continued on work"), JSON.stringify(events(w, fin)))
    // The window, the same in the Fin's transcript, its row and its Apex's transcript.
    assert.equal(detailOf(w, fin, "Continued on work"), "you chose it when personal hit its weekly limit", `${choice}: the Fin's line`)
    assert.equal(w.agents.roster(apex.conversation).find((agent) => agent.child)?.child?.moved, "Continued on work: you chose it when personal hit its weekly limit", `${choice}: its row`)
    assert.ok((w.live.snapshot(apex.conversation)?.blocks ?? []).some((block) => block.type === "event" && block.label.endsWith("continued on work") && block.detail === "you chose it when personal hit its weekly limit"), `${choice}: its Apex's line`)
    await w.close()
  }
  console.log("a Fin: ask and wait both hold it, one notice (quiet under wait) offers its own click, and it goes on work")

  // A Fin started on an account that's out starts there and waits: Mako picks no other account or harness for it.
  {
    const { world: w, accounts } = world("fin-start-out", "ask", () => "ok")
    accounts.claude[0]!.spentUntil = Date.now() + 60_000
    const apex = await w.apex("claude")
    const started = await w.agents.start(apex.caller, { brief: { objective: "Label the snippets" }, name: "labels", clientKey: "labels", cwd: w.root })
    assert.ok(!("refused" in started), JSON.stringify(started))
    await until("its launch", () => w.launches.some((launch) => launch.conversation !== apex.conversation))
    assert.deepEqual(w.launches.filter((launch) => launch.conversation !== apex.conversation).map((launch) => `${launch.harness}:${launch.account}`), ["claude:personal"], "it starts where it was asked")
    assert.ok(!w.continued.some((move) => move.by === "service"), "no move of Mako's")
    await w.close()
  }
  console.log("a Fin's start on an account that's out stays on it and waits")

  // A Fin that finished stays where it ended: its way back goes.
  {
    let reset = 0
    let fin = ""
    const { world: w, accounts } = world("fin-finished", "ask", (turn, n) => {
      if (!turn.text.includes("You're fin:") && turn.conversation !== fin) return "ok"
      fin = turn.conversation
      if (n === 1) {
        reset = Date.now() + 60_000
        accounts.claude[0]!.spentUntil = reset
        turn.world.endWith(turn.conversation, { limit: { resetsAt: reset }, fail: LIMIT })
        return "Half."
      }
      return "Done."
    })
    const apex = await w.apex("claude")
    await w.agents.start(apex.caller, { brief: { objective: "Label the snippets" }, name: "labels", clientKey: "labels", cwd: w.root })
    await until("its reset wait", () => fin !== "" && held(w, fin, reset))
    const tree = w.store.journalPlacement(apex.conversation)!.thread
    await until("the notice", () => w.store.limitNotice(tree) !== undefined, 10_000)
    const notice = w.store.limitNotice(tree)!
    const places = await w.agents.limitMoves.limitPlaces(apex.conversation, notice.id)
    assert.ok(await w.agents.limitMoves.continueNext(apex.conversation, id(), { notice: notice.id, place: "codex", waits: places!.waits!.map(({ thread, request }) => ({ thread, request })) }))
    await until("it to finish on Codex", () => prompts(w, fin).length === 2 && w.agents.roster(apex.conversation)[0]?.child?.state?.kind === "ended")
    const child = ThreadIdSchema.parse(w.agents.roster(apex.conversation)[0]!.child!.thread)
    assert.equal(w.store.finTurn(child)?.back?.harness, "claude")
    await w.agents.stop(apex.caller, { child: "labels" })
    await until("it closed", () => w.store.edges().of(child)?.closedAt !== undefined)
    delete accounts.claude[0]!.spentUntil
    w.store.setFinBack(child, { ...w.store.finTurn(child)!.back!, until: Date.now() - 1 })
    assert.equal(await w.agents.limitMoves.backPlace(fin), undefined)
    assert.equal(w.store.finTurn(child)?.back, undefined, "a finished Fin's way back goes")
    assert.equal(harnessOf(w, fin), "codex", "a finished Fin stays where it ended")
    await w.close()
  }
  console.log("a Fin that finished stays where it ended")
} finally {
  rmSync(root, { recursive: true, force: true })
}
