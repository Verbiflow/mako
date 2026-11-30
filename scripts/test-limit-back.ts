import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { RunOut } from "@mako/host/contracts/fin-tuning"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { AgentsWorld, type ScriptedTurn, type WorldAccount } from "./lib/agents-world.ts"

/**
 * When a plan runs out mid-work (`RunOut`), for a Thread with no Fins and for a Fin (`npm run test:fin-fallback`):
 * continue moves it on by itself and back at the reset, at a turn boundary and never mid-turn; wait holds it and asks
 * nothing; ask holds a Fin and asks once for the episode. It doesn't go back if the person moved it meanwhile, if the
 * plan it left is at its limit again, or if the Fin finished.
 */

const root = mkdtempSync(join(tmpdir(), "mako-limit-back-"))
const LIMIT = "You've hit your usage limit"
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(what: string, done: () => boolean, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await pause(10)
  }
}
const CATALOGS = Object.fromEntries(["claude", "codex", "grok"].map((harness) => [harness, [{ id: `${harness}-model`, label: `${harness} model`, options: [] }]]))

/** One of the person's accounts, with room until a test spends it. */
const account = (name: string): WorldAccount => ({ name })

/** A world whose Claude account runs out on the first turn of `limited`, until `reset` ms from now. */
function world(name: string, runOut: RunOut, reply: (turn: ScriptedTurn, n: number) => string | Promise<string>) {
  const accounts = { claude: [account("personal")], codex: [account("default")], grok: [account("default")] }
  const turns = new Map<string, number>()
  let choice = runOut
  const made = new AgentsWorld({
    root: join(root, name),
    catalogs: CATALOGS,
    order: ["claude", "codex", "grok"],
    accounts,
    selected: { claude: "personal" },
    runOut: () => choice,
    script: (turn) => {
      const n = (turns.get(turn.conversation) ?? 0) + 1
      turns.set(turn.conversation, n)
      return reply(turn, n)
    },
  })
  return { world: made, accounts, choose: (next: RunOut) => { choice = next } }
}
const events = (w: AgentsWorld, conversation: string) => (w.live.snapshot(conversation)?.blocks ?? []).flatMap((block) => block.type === "event" ? [block.label] : [])
const harnessOf = (w: AgentsWorld, conversation: string) => w.live.session(conversation)?.harness
const prompts = (w: AgentsWorld, conversation: string) => w.prompts.filter((prompt) => prompt.conversation === conversation).map((prompt) => prompt.harness)

try {
  // Continue, a Thread with no Fins: it goes on with the next harness by itself, and back once the plan resets.
  {
    let reset = 0
    const { world: w, accounts } = world("continue-thread", "continue", (turn, n) => {
      if (n === 1) {
        reset = Date.now() + 1_500
        accounts.claude[0]!.spentUntil = reset
        turn.world.endWith(turn.conversation, { limit: { resetsAt: reset }, fail: LIMIT })
        return "Half of it."
      }
      return `Turn ${n} on ${turn.harness}.`
    })
    const thread = await w.apex("claude")
    w.say(thread.conversation, "Fix the flaky test")
    await until("it to go on with Codex", () => prompts(w, thread.conversation).length === 2)
    assert.deepEqual(prompts(w, thread.conversation), ["claude", "codex"], "a Thread with no Fins goes on by itself under continue")
    assert.ok(events(w, thread.conversation).includes("Moved to Codex"), JSON.stringify(events(w, thread.conversation)))
    const placed = w.store.journalPlacement(thread.conversation)!.thread
    assert.equal(w.store.finTurn(placed)?.back?.harness, "claude", "it keeps where it came from")
    assert.equal(await w.agents.backPlace(thread.conversation), undefined, "under continue nothing is offered: it goes by itself")
    // The plan resets: back at the boundary it's at (idle), with a line in its transcript.
    delete accounts.claude[0]!.spentUntil
    await until("it to go back to Claude", () => harnessOf(w, thread.conversation) === "claude", 10_000)
    assert.ok(events(w, thread.conversation).includes("Back on Claude"), JSON.stringify(events(w, thread.conversation)))
    assert.equal(w.store.finTurn(placed)?.back, undefined, "the way back is used once")
    assert.ok(w.continued.some((move) => move.conversation === thread.conversation && move.to === "claude" && move.by === "service"))
    w.say(thread.conversation, "And the other one")
    await until("its next turn", () => prompts(w, thread.conversation).length === 3)
    assert.equal(prompts(w, thread.conversation)[2], "claude", "the next turn runs on Claude again")
    await w.close()
  }
  console.log("continue: a Thread with no Fins goes on with the next harness, and back once its plan resets")

  // Continue, a reset that passes mid-turn: it goes back only once that turn has ended.
  {
    let reset = 0
    let release = () => {}
    const holding = new Promise<void>((done) => { release = done })
    const { world: w, accounts } = world("continue-mid-turn", "continue", async (turn, n) => {
      if (n === 1) {
        reset = Date.now() + 1_000
        accounts.claude[0]!.spentUntil = reset
        turn.world.endWith(turn.conversation, { limit: { resetsAt: reset }, fail: LIMIT })
        return "Half."
      }
      if (n === 2) {
        await holding
        return "Long turn on Codex."
      }
      return "ok"
    })
    const thread = await w.apex("claude")
    w.say(thread.conversation, "Refactor the parser")
    await until("its Codex turn", () => prompts(w, thread.conversation).length === 2)
    delete accounts.claude[0]!.spentUntil
    await pause(1_600)
    assert.equal(harnessOf(w, thread.conversation), "codex", "never mid-turn")
    release()
    await until("it to go back after the turn", () => harnessOf(w, thread.conversation) === "claude", 10_000)
    await w.close()
  }
  console.log("continue: a reset during a turn goes back at that turn's end, never mid-turn")

  // The person moved it meanwhile: it stays where they put it.
  {
    let reset = 0
    const { world: w, accounts } = world("person-moved", "continue", (turn, n) => {
      if (n === 1) {
        reset = Date.now() + 1_000
        accounts.claude[0]!.spentUntil = reset
        turn.world.endWith(turn.conversation, { limit: { resetsAt: reset }, fail: LIMIT })
      }
      return "ok"
    })
    const thread = await w.apex("claude")
    w.say(thread.conversation, "Look at the logs")
    await until("Codex", () => harnessOf(w, thread.conversation) === "codex" && prompts(w, thread.conversation).length === 2)
    await w.continueOn(thread.conversation, { kind: "move", move: { id: "b0b0b0b0-0000-4000-8000-000000000001", to: { harness: "grok" } } })
    await until("the person's move", () => harnessOf(w, thread.conversation) === "grok")
    delete accounts.claude[0]!.spentUntil
    const placed = w.store.journalPlacement(thread.conversation)!.thread
    await until("the way back to go", () => w.store.finTurn(placed)?.back === undefined, 10_000)
    assert.equal(harnessOf(w, thread.conversation), "grok", "the person's own move stands")
    await w.close()
  }
  console.log("the person moved it since: it stays where they put it")

  // The plan it left is at its limit again at the reset: it waits for the next reset instead.
  {
    let reset = 0
    const { world: w, accounts } = world("limit-again", "continue", (turn, n) => {
      if (n === 1) {
        reset = Date.now() + 1_000
        accounts.claude[0]!.spentUntil = reset
        turn.world.endWith(turn.conversation, { limit: { resetsAt: reset }, fail: LIMIT })
      }
      return "ok"
    })
    const thread = await w.apex("claude")
    w.say(thread.conversation, "Count the warnings")
    await until("Codex", () => prompts(w, thread.conversation).length === 2)
    const later = Date.now() + 60_000
    accounts.claude[0]!.spentUntil = later
    await pause(1_600)
    const placed = w.store.journalPlacement(thread.conversation)!.thread
    assert.equal(harnessOf(w, thread.conversation), "codex", "still at its limit: it doesn't go back")
    assert.equal(w.store.finTurn(placed)?.back?.until, later, "it waits for that plan's next reset")
    await w.close()
  }
  console.log("the plan it left is at its limit again: it stays, and waits for that reset")

  // Wait: it never leaves, and nothing asks; the person's own "Use Codex now" is offered back at the reset.
  {
    let reset = 0
    const { world: w, accounts } = world("wait-thread", "wait", (turn, n) => {
      if (n === 1) {
        reset = Date.now() + 1_000
        accounts.claude[0]!.spentUntil = reset
        turn.world.endWith(turn.conversation, { limit: { resetsAt: reset }, fail: LIMIT })
      }
      return "ok"
    })
    const thread = await w.apex("claude")
    w.say(thread.conversation, "Rename the module")
    await until("its wait", () => w.live.snapshot(thread.conversation)?.requests.some((request) => request.status === "held" && request.retry?.until === reset) === true)
    await pause(300)
    assert.deepEqual(prompts(w, thread.conversation), ["claude"], "wait: nothing moves by itself")
    const next = await w.agents.nextPlace(thread.conversation)
    assert.equal(next?.label, "Codex", "its line offers the next tool")
    assert.ok(await w.agents.continueNext(thread.conversation, "b0b0b0b0-0000-4000-8000-000000000002"), "the person continues on Codex")
    await until("Codex", () => harnessOf(w, thread.conversation) === "codex")
    assert.deepEqual(await w.agents.backPlace(thread.conversation), { label: "Claude", at: reset }, "offered back at the reset, which is ahead")
    delete accounts.claude[0]!.spentUntil
    await pause(1_400)
    assert.equal(harnessOf(w, thread.conversation), "codex", "under wait, Mako doesn't take it back by itself")
    assert.deepEqual(await w.agents.backPlace(thread.conversation), { label: "Claude", at: reset })
    assert.ok(await w.agents.goBackNow(thread.conversation), "Back to Claude")
    await until("Claude", () => harnessOf(w, thread.conversation) === "claude")
    assert.equal(await w.agents.backPlace(thread.conversation), undefined, "nothing more to offer")
    await w.close()
  }
  console.log("wait: nothing moves or asks; a move the person made is offered back at the reset")

  // A Fin under ask: it holds, and its tree's one notice asks; under wait it holds and nothing asks.
  for (const choice of ["ask", "wait"] as const) {
    let reset = 0
    let fin = ""
    const { world: w, accounts } = world(`fin-${choice}`, choice, (turn, n) => {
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
    const started = await w.agents.start(apex.caller, { brief: { objective: "Label the snippets" }, name: "labels", clientKey: "labels", cwd: w.root })
    assert.ok(!("refused" in started), JSON.stringify(started))
    await until("its reset wait", () => fin !== "" && w.live.snapshot(fin)?.requests.some((request) => request.status === "held" && request.retry?.until === reset) === true)
    await pause(1_500)
    assert.deepEqual(prompts(w, fin), ["claude"], `${choice}: the Fin stays`)
    const root = w.store.journalPlacement(apex.conversation)!.thread
    if (choice === "ask") await until("the episode's notice, once gathered", () => w.store.limitNotice(root) !== undefined, 10_000)
    else await pause(3_500)
    const notice = w.store.limitNotice(root)
    if (choice === "ask") {
      assert.ok(notice, "ask: one notice for the episode")
      assert.match(notice.line, /1 Fin waits for you or the reset/, notice.line)
      // Its Fin waits for the reset by itself: the notice's own card offers the next place, and the row's ask line says
      // no question, as the desk's rail line does (`finAskLine`).
      assert.equal(w.agents.personAsk(apex.conversation), undefined, "no question in the row's line")
      assert.ok(w.agents.roster(apex.conversation).some((agent) => agent.child?.limitNotice?.waiting), "the notice stands, waiting, for its card")
      assert.equal((await w.agents.nextPlace(apex.conversation, notice.id))?.label, "Codex", "with the next tool to continue on")
    } else assert.equal(notice, undefined, "wait: nothing asks")
    await w.close()
  }
  console.log("a Fin: ask holds it and asks once in Needs you; wait holds it and asks nothing")

  // A Fin that finished before the reset stays where it ended.
  {
    let reset = 0
    let fin = ""
    const { world: w, accounts } = world("fin-finished", "continue", (turn, n) => {
      if (!turn.text.includes("You're fin:") && turn.conversation !== fin) return "ok"
      fin = turn.conversation
      if (n === 1) {
        reset = Date.now() + 1_500
        accounts.claude[0]!.spentUntil = reset
        turn.world.endWith(turn.conversation, { limit: { resetsAt: reset }, fail: LIMIT })
        return "Half."
      }
      return "Done."
    })
    const apex = await w.apex("claude")
    await w.agents.start(apex.caller, { brief: { objective: "Label the snippets" }, name: "labels", clientKey: "labels", cwd: w.root })
    await until("it to finish on Codex", () => prompts(w, fin).length === 2 && w.agents.roster(apex.conversation)[0]?.child?.state?.kind === "ended")
    const child = ThreadIdSchema.parse(w.agents.roster(apex.conversation)[0]!.child!.thread)
    assert.equal(w.store.finTurn(child)?.back?.harness, "claude")
    await w.agents.stop(apex.caller, { child: "labels" })
    await until("it closed", () => w.store.edges().of(child)?.closedAt !== undefined)
    delete accounts.claude[0]!.spentUntil
    await until("the way back to go", () => w.store.finTurn(child)?.back === undefined, 10_000)
    assert.equal(harnessOf(w, fin), "codex", "a finished Fin stays where it ended")
    await w.close()
  }
  console.log("a Fin that finished stays where it ended")
} finally {
  rmSync(root, { recursive: true, force: true })
}
